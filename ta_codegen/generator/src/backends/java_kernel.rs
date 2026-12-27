//! A loop over the bars of a Java batch body, rendered as a call to a private
//! static method of its own. Inline, C2 compiles it with the rest of the body,
//! and code that never runs beside it decides its registers and whether its
//! range checks leave it.
//!
//! Two kinds: a run loop's bar loop ([`super::select_rule::run_loop`]), and a
//! candlestick pattern's loop, most of whose code is arms for range types not
//! set, once it is too long for C2 to inline back.
//!
//! The kernel returns one carried value; the others come back through a
//! scratch array the caller allocates once, before the run loop.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;
use std::rc::Rc;

use crate::ir::{Expr, Statement, VarType};
use crate::streaming::{walk_expr, walk_stmt_exprs};

use super::builtins::{MathFn, UNLIKELY};
use super::lockstep::{reads_before_store, Facts};
use super::select_rule::{counter_of, far_names, loop_body, nested, run_floor, run_loop};

/// The fewest bars apart a run loop's events must be for its bar loop to
/// become a kernel: each call stores and reloads what the run loop carries.
const FLOOR: i64 = 256;

/// C2 inlines no hot method whose bytecode is longer (`FreqInlineSize`). A
/// shorter kernel would be compiled into its caller again, only later.
const INLINED: usize = 325;

/// What [`begin`] asks of the renderer.
pub(crate) struct Bars<'a> {
    /// The candle settings the body unpacks, each with the object it reads.
    pub settings: &'a [(String, String)],
    pub outputs: &'a HashSet<String>,
    /// Whether a call is rendered from its arguments alone.
    pub pure: &'a dyn Fn(&str) -> bool,
    pub render: &'a dyn Fn(&Statement) -> String,
}

struct Kernel {
    name: String,
    /// The run loop it belongs to, which names its scratch; a candlestick loop
    /// hands back one value and has neither.
    run: usize,
    /// What it reads: the names it never assigns, and those it reads before
    /// it stores.
    params: Vec<(String, String)>,
    /// What it hands back: the names it assigns that are read after it.
    carried: Vec<(String, String)>,
    /// Its other assigned names, which its own pass stores before it reads.
    locals: Vec<(String, String)>,
    /// Index into `carried` of the value the kernel returns.
    ret: usize,
    /// The candle settings whose factor it reads off the object it is handed:
    /// C2 on ARM64 stores and reloads a factor passed as a double on every bar.
    settings: Vec<(String, String)>,
}

const FACTOR: &str = "_factor";

impl Kernel {
    /// The parameters in the four slots a one-byte instruction reaches.
    fn near(&self) -> HashSet<&str> {
        let mut slot = 0;
        let mut out = HashSet::new();
        for (n, t) in &self.params {
            if slot < 4 {
                out.insert(n.as_str());
            }
            slot += if t == "double" { 2 } else { 1 };
        }
        out
    }

    fn spilled(&self) -> impl Iterator<Item = (usize, &(String, String))> {
        self.carried.iter().enumerate().filter(move |(k, _)| *k != self.ret)
    }
}

pub(crate) struct Kernels {
    by_body: HashMap<usize, Kernel>,
    /// Per run loop (by body address): its number and scratch sizes.
    runs: HashMap<usize, (usize, usize, usize)>,
    out: RefCell<Vec<String>>,
    active: Cell<bool>,
}

thread_local! {
    static KERNELS: RefCell<Option<Rc<Kernels>>> = const { RefCell::new(None) };
}

fn key(body: &[Statement]) -> usize {
    body.as_ptr() as usize
}

fn names_in(s: &Statement, out: &mut BTreeSet<String>) {
    walk_stmt_exprs(s, &mut |top| {
        walk_expr(top, &mut |e| {
            if let Expr::Var(n) | Expr::ArrayAccess(n, _) | Expr::PointerDeref(n) = e {
                out.insert(n.clone());
            }
        });
    });
}

/// Every declaration in `list`, at any depth.
pub(crate) fn var_decls(list: &[Statement], f: &mut dyn FnMut(&VarType, &str)) {
    for s in list {
        if let Statement::VarDecl { var_type, name, .. } = s {
            f(var_type, name);
        }
        if let Statement::ForC { init, update, .. } = s {
            var_decls(std::slice::from_ref(init.as_ref()), f);
            var_decls(std::slice::from_ref(update.as_ref()), f);
        }
        for b in nested(s).into_iter().chain(loop_body(s)) {
            var_decls(b, f);
        }
    }
}

fn declared_in(list: &[Statement], out: &mut BTreeSet<String>) {
    for s in list {
        if let Statement::VarDecl { name, .. } = s {
            out.insert(name.clone());
        }
        if let Statement::ForC { init, update, .. } = s {
            declared_in(std::slice::from_ref(init.as_ref()), out);
            declared_in(std::slice::from_ref(update.as_ref()), out);
        }
        for b in nested(s).into_iter().chain(loop_body(s)) {
            declared_in(b, out);
        }
    }
}

/// Whether the loop holds only what a static method can run: no return, no
/// call but a math builtin or a `pure` one, no address taken, no ring.
fn portable(s: &Statement, pure: &dyn Fn(&str) -> bool) -> bool {
    fn stmts(list: &[Statement], ok: &mut bool) {
        for s in list {
            if matches!(s, Statement::Return { .. } | Statement::CircBuf(_) | Statement::Switch { .. } | Statement::Expr(Expr::FuncCall(..))) {
                *ok = false;
            }
            for b in nested(s).into_iter().chain(loop_body(s)) {
                stmts(b, ok);
            }
        }
    }
    let mut ok = true;
    stmts(std::slice::from_ref(s), &mut ok);
    walk_stmt_exprs(s, &mut |top| {
        walk_expr(top, &mut |e| match e {
            Expr::FuncCall(f, _) => ok &= MathFn::from_name(f).is_some() || f == UNLIKELY || pure(f),
            Expr::AddressOf(_) => ok = false,
            _ => {}
        });
    });
    ok
}

fn bar_loops(run: &Statement) -> Vec<&Statement> {
    fn loops<'b>(block: &'b [Statement], out: &mut Vec<&'b Statement>) {
        for st in block {
            if loop_body(st).is_some() {
                out.push(st);
            } else {
                for b in nested(st) {
                    loops(b, out);
                }
            }
        }
    }
    fn counter(s: &Statement) -> Option<&str> {
        match s {
            Statement::While { condition, .. } | Statement::DoWhile { condition, .. } | Statement::ForC { condition, .. } => counter_of(condition),
            _ => None,
        }
    }
    let mut inner = Vec::new();
    loops(loop_body(run).unwrap_or(&[]), &mut inner);
    inner.into_iter().filter(|b| counter(b).is_some() && counter(b) == counter(run)).collect()
}

/// Plans the kernels of `body`, rendered as method `method`. `types` holds
/// the Java type of every name a kernel may take over.
pub(crate) fn begin(body: &[Statement], types: &HashMap<String, String>, method: &str, bars: &Bars) {
    fn runs<'b>(list: &'b [Statement], out: &mut Vec<&'b Statement>) {
        for s in list {
            if run_loop(s) {
                out.push(s);
            }
            for b in nested(s).into_iter().chain(loop_body(s)) {
                runs(b, out);
            }
        }
    }
    let mut found = Vec::new();
    runs(body, &mut found);
    let far: HashSet<String> = far_names(body, FLOOR);
    let mut by_body = HashMap::new();
    let mut run_info = HashMap::new();
    let mut count = 0;
    for (r, run) in found.iter().enumerate() {
        let (mut nd, mut ni) = (0, 0);
        for bar in bar_loops(run) {
            let Some(kernel) = plan(bar, run, body, types, &far, r) else { continue };
            count += 1;
            let kernel = Kernel { name: format!("{method}Run{count}"), ..kernel };
            let spilled: Vec<&str> = kernel.spilled().map(|(_, (_, t))| t.as_str()).collect();
            nd = nd.max(spilled.iter().filter(|t| **t == "double").count());
            ni = ni.max(spilled.iter().filter(|t| **t == "int").count());
            by_body.insert(key(loop_body(bar).unwrap_or(&[])), kernel);
        }
        run_info.insert(key(loop_body(run).unwrap_or(&[])), (r, nd, ni));
    }
    let mut tops = Vec::new();
    top_loops(body, &mut tops);
    let mut loops = 0;
    for l in tops {
        let Some(pass) = loop_body(l) else { continue };
        if run_loop(l) || !Facts::of(std::slice::from_ref(l)).written.iter().any(|a| bars.outputs.contains(a)) || !portable(l, bars.pure) {
            continue;
        }
        let Some(kernel) = after_loop(body, l).and_then(|after| fit(l, &after, types, 0)) else { continue };
        let reads = |c: &str| kernel.params.iter().any(|(n, _)| n.strip_prefix(c).is_some_and(|r| r.starts_with('_')));
        let settings: Vec<_> = bars.settings.iter().filter(|(c, _)| reads(c)).cloned().collect();
        let zeros = 3 * kernel.locals.len();
        if settings.is_empty() || kernel.carried.len() != 1 || zeros + bytecode(&(bars.render)(l), &kernel.near()) <= INLINED {
            continue;
        }
        loops += 1;
        by_body.insert(key(pass), Kernel { name: format!("{method}Loop{loops}"), settings, ..kernel });
    }
    let k = (!by_body.is_empty()).then(|| Rc::new(Kernels { by_body, runs: run_info, out: RefCell::new(Vec::new()), active: Cell::new(false) }));
    KERNELS.with(|c| *c.borrow_mut() = k);
}

/// The bytecode length of rendered `java`, within a tenth of javac's.
fn bytecode(java: &str, near: &HashSet<&str>) -> usize {
    let mut bytes = 0;
    let mut rest = java;
    // Whether an operand has just been read, so a `-` is a subtraction.
    let mut operand = false;
    while let Some(c) = rest.chars().next() {
        if let Some(end) = rest.strip_prefix("/*").and_then(|r| r.find("*/")) {
            rest = &rest[end + 4..];
            continue;
        }
        let word = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.')).unwrap_or(rest.len());
        if word > 0 {
            let (w, tail) = rest.split_at(word);
            let call = tail.starts_with('(');
            bytes += match w {
                "if" | "while" | "for" | "do" | "int" | "double" | "long" => 0,
                "return" | "0" | "1" | "2" | "3" | "4" | "5" | "0.0" | "1.0" => 1,
                "else" => 3,
                _ if c.is_ascii_digit() => 2 + usize::from(w.contains('.')),
                _ if call => 3,
                _ if near.contains(w) => 1,
                _ => 2,
            };
            operand = !matches!(w, "if" | "while" | "for" | "do" | "else" | "return");
            rest = tail;
            continue;
        }
        let two = rest.get(..2).unwrap_or("");
        let (cost, len) = match two {
            "<=" | ">=" | "==" | "!=" => (4, 2),
            "++" | "--" => (2, 2),
            "&&" | "||" => (0, 2),
            "+=" | "-=" | "*=" | "/=" => (3, 2),
            _ => match c {
                '-' if !operand => (0, 1),
                '[' | '+' | '-' | '*' | '/' | '%' | '&' | '|' | '^' => (1, 1),
                '<' | '>' => (4, 1),
                '?' => (3, 1),
                _ => (0, c.len_utf8()),
            },
        };
        bytes += cost;
        if !c.is_whitespace() {
            operand = matches!(c, ')' | ']') || matches!(two, "++" | "--");
        }
        rest = &rest[len..];
    }
    bytes
}

/// The loops no loop encloses.
pub(crate) fn top_loops<'b>(list: &'b [Statement], out: &mut Vec<&'b Statement>) {
    for s in list {
        if loop_body(s).is_some() {
            out.push(s);
        }
        for b in nested(s) {
            top_loops(b, out);
        }
    }
}

/// What can run after `l`, a loop no loop encloses, as one list.
fn after_loop(body: &[Statement], l: &Statement) -> Option<Vec<Statement>> {
    let mut path = Vec::new();
    path_to(body, l, &mut path).then(|| path.iter().rev().flat_map(|(b, k)| b[k + 1..].iter().cloned()).collect())
}

/// Ends the method begun by [`begin`]: the kernel methods it called.
pub(crate) fn end() -> String {
    KERNELS.with(|c| c.borrow_mut().take()).map(|k| k.out.borrow().concat()).unwrap_or_default()
}

/// The path from `list` down to `target`: each block and the index taken in it.
fn path_to<'b>(list: &'b [Statement], target: &Statement, out: &mut Vec<(&'b [Statement], usize)>) -> bool {
    for (k, s) in list.iter().enumerate() {
        out.push((list, k));
        if std::ptr::eq(s, target) {
            return true;
        }
        for b in nested(s).into_iter().chain(loop_body(s)) {
            if path_to(b, target, out) {
                return true;
            }
        }
        out.pop();
    }
    false
}

/// What can run after the bar loop `bar` of run loop `run`, its next run
/// included, as one list: a name it reads before it stores is live after the
/// bar loop. `None` unless the bar loop is a statement of the run loop's body
/// and no loop encloses the run loop.
fn after_bar(body: &[Statement], run: &Statement, bar: &Statement) -> Option<Vec<Statement>> {
    let pass = loop_body(run)?;
    let at = pass.iter().position(|s| std::ptr::eq(s, bar))?;
    let mut path = Vec::new();
    if !path_to(body, run, &mut path) || path[..path.len() - 1].iter().any(|(l, k)| loop_body(&l[*k]).is_some()) {
        return None;
    }
    let mut out: Vec<Statement> = pass[at + 1..].to_vec();
    match run {
        Statement::While { condition, .. } | Statement::DoWhile { condition, .. } => out.push(Statement::Expr(condition.clone())),
        Statement::ForC { condition, update, .. } => {
            out.push(update.as_ref().clone());
            out.push(Statement::Expr(condition.clone()));
        }
        _ => return None,
    }
    out.extend(pass[..=at].iter().cloned());
    out.extend(pass[at + 1..].iter().cloned());
    for (l, k) in path.iter().rev() {
        out.extend(l[k + 1..].iter().cloned());
    }
    Some(out)
}

fn holds_loop(list: &[Statement]) -> bool {
    list.iter().any(|s| loop_body(s).is_some() || nested(s).into_iter().any(holds_loop))
}

fn plan(bar: &Statement, run_stmt: &Statement, body: &[Statement], types: &HashMap<String, String>, far: &HashSet<String>, run: usize) -> Option<Kernel> {
    // A kernel C2 can inline only delays the method's final compile; one
    // holding a nested loop is too big to inline and compiles on its own.
    if !holds_loop(loop_body(bar)?) || !run_floor(bar, far, FLOOR) || !portable(bar, &|_| false) {
        return None;
    }
    fit(bar, &after_bar(body, run_stmt, bar)?, types, run)
}

/// Whether `list` allocates or steps a ring, whose names no expression shows.
pub(crate) fn holds_ring(list: &[Statement]) -> bool {
    list.iter().any(|s| matches!(s, Statement::CircBuf(_)) || nested(s).into_iter().chain(loop_body(s)).any(holds_ring))
}

/// The kernel `bar` makes, given what runs `after` it.
fn fit(bar: &Statement, after: &[Statement], types: &HashMap<String, String>, run: usize) -> Option<Kernel> {
    if holds_ring(after) {
        return None;
    }
    let mut mentioned = BTreeSet::new();
    names_in(bar, &mut mentioned);
    let mut declared = BTreeSet::new();
    declared_in(loop_body(bar)?, &mut declared);
    let free: Vec<String> = mentioned.into_iter().filter(|n| !declared.contains(n)).collect();
    if free.iter().any(|n| !types.contains_key(n)) {
        return None;
    }
    let facts = Facts::of(std::slice::from_ref(bar));
    let mut head = BTreeSet::new();
    match bar {
        Statement::While { condition, .. } | Statement::DoWhile { condition, .. } => {
            walk_expr(condition, &mut |e| {
                if let Expr::Var(n) = e {
                    head.insert(n.clone());
                }
            });
        }
        Statement::ForC { init, condition, update, .. } => {
            names_in(init, &mut head);
            names_in(update, &mut head);
            walk_expr(condition, &mut |e| {
                if let Expr::Var(n) = e {
                    head.insert(n.clone());
                }
            });
        }
        _ => return None,
    }
    let pass = loop_body(bar)?;
    let java = |n: &String| (n.clone(), types[n].clone());
    let (mut params, mut carried, mut locals) = (Vec::new(), Vec::new(), Vec::new());
    for n in &free {
        let assigned = facts.assigned.contains(n);
        // Swapped inside, an array would keep its old name outside.
        if assigned && types[n].ends_with("[]") {
            return None;
        }
        // In: the bar loop reads the value it finds. Out: what runs after it
        // reads the value it leaves, which is the one it found when no pass
        // stores.
        let read_in = !assigned || head.contains(n) || reads_before_store(pass, n);
        let out = assigned && reads_before_store(after, n);
        if read_in || out {
            params.push(java(n));
        } else {
            locals.push(java(n));
        }
        if out {
            carried.push(java(n));
        }
    }
    // Only scalars come back.
    if carried.iter().any(|(_, t)| t != "double" && t != "int") || carried.is_empty() {
        return None;
    }
    let ret = carried.iter().position(|(_, t)| t == "double").unwrap_or(0);
    Some(Kernel { name: String::new(), run, params, carried, locals, ret, settings: Vec::new() })
}

fn current() -> Option<Rc<Kernels>> {
    KERNELS.with(|c| c.borrow().clone())
}

/// The scratch a run loop's kernels hand their carried values back in,
/// declared ahead of the run loop with body `body`.
pub(crate) fn before_run(body: &[Statement], indent: usize) -> String {
    let Some(k) = current() else { return String::new() };
    if k.active.get() {
        return String::new();
    }
    let Some(&(r, nd, ni)) = k.runs.get(&key(body)) else { return String::new() };
    let pad = " ".repeat(indent);
    let mut out = String::new();
    if nd > 0 {
        let _ = writeln!(out, "{pad}double[] _rkD{r} = new double[{nd}];");
    }
    if ni > 0 {
        let _ = writeln!(out, "{pad}int[] _rkI{r} = new int[{ni}];");
    }
    out
}

/// The call that stands for the bar loop with body `body`, if it is a
/// kernel; `render` writes the loop itself at an indent.
pub(crate) fn call(body: &[Statement], indent: usize, render: &dyn Fn(usize) -> String) -> Option<String> {
    let k = current()?;
    if k.active.get() {
        return None;
    }
    let kernel = k.by_body.get(&key(body))?;
    k.active.set(true);
    let looped = render(6);
    k.active.set(false);

    let slot = |kernel: &Kernel, k: usize| {
        let t = &kernel.carried[k].1;
        let before = kernel.spilled().filter(|(j, (_, u))| *j < k && u == t).count();
        (if t == "double" { "D" } else { "I" }, before)
    };
    let (rn, rt) = &kernel.carried[kernel.ret];
    let of = |n: &str| kernel.settings.iter().find(|(c, _)| n.strip_suffix(FACTOR) == Some(c));
    let mut params: Vec<String> = kernel.params.iter().map(|(n, t)| of(n).map_or_else(|| format!("{t} {n}"), |(c, _)| format!("CandleSetting {c}"))).collect();
    let mut args: Vec<String> = kernel.params.iter().map(|(n, _)| of(n).map_or(n, |(_, object)| object).clone()).collect();
    let spills_d = kernel.spilled().any(|(_, (_, t))| t == "double");
    let spills_i = kernel.spilled().any(|(_, (_, t))| t == "int");
    if spills_d {
        params.push("double[] _rkD".into());
        args.push(format!("_rkD{}", kernel.run));
    }
    if spills_i {
        params.push("int[] _rkI".into());
        args.push(format!("_rkI{}", kernel.run));
    }
    let mut m = String::new();
    let _ = writeln!(m, "   private static {rt} {}( {} )\n   {{", kernel.name, params.join(", "));
    for (n, (c, _)) in kernel.params.iter().filter_map(|(n, _)| Some((n, of(n)?))) {
        let _ = writeln!(m, "      double {n} = {c}.factor;");
    }
    for (n, t) in &kernel.locals {
        let zero = if t == "double" || t == "int" { "0" } else { "null" };
        let _ = writeln!(m, "      {t} {n} = {zero};");
    }
    m.push_str(&looped);
    for (j, (n, _)) in kernel.spilled() {
        let (s, at) = slot(kernel, j);
        let _ = writeln!(m, "      _rk{s}[{at}] = {n};");
    }
    let _ = writeln!(m, "      return {rn};\n   }}");
    k.out.borrow_mut().push(m);

    let pad = " ".repeat(indent);
    let mut out = format!("{pad}{rn} = {}( {} );\n", kernel.name, args.join(", "));
    for (j, (n, _)) in kernel.spilled() {
        let (s, at) = slot(kernel, j);
        let _ = writeln!(out, "{pad}{n} = _rk{s}{}[{at}];", kernel.run);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::super::lockstep::int;
    use super::*;
    use crate::ir::{BinOp, CircBuf};

    fn var(n: &str) -> Expr {
        Expr::Var(n.into())
    }

    fn set(n: &str, e: Expr) -> Statement {
        Statement::Assign { target: var(n), value: e, compound: false }
    }

    /// The kernel of `while( i < n ) { <pass> }` with `after` behind it.
    fn kernel(pass: Vec<Statement>, after: &[Statement]) -> Option<Kernel> {
        let types = [("i", "int"), ("n", "int"), ("hit", "int"), ("a", "double[]"), ("b", "double[]")];
        let types = types.map(|(n, t)| (n.to_string(), t.to_string())).into();
        let l = Statement::While { condition: Expr::BinOp(Box::new(var("i")), BinOp::Less, Box::new(var("n"))), body: pass };
        fit(&l, after, &types, 0)
    }

    #[test]
    fn a_value_stored_on_some_passes_is_handed_in_too() {
        let store = Statement::If { condition: var("n"), then_body: vec![set("hit", int(1))], else_body: vec![], cond_comments: Vec::new() };
        let k = kernel(vec![store.clone()], &[set("n", var("hit"))]).expect("a kernel");
        assert!(k.params.iter().any(|(n, _)| n == "hit") && k.carried.len() == 1 && k.locals.is_empty());
        assert!(kernel(vec![store], &[]).is_none(), "nothing comes back");
    }

    #[test]
    fn a_loop_that_swaps_arrays_or_runs_ahead_of_a_ring_stays() {
        let after = [set("n", var("i"))];
        assert!(kernel(vec![set("i", int(1))], &after).is_some());
        assert!(kernel(vec![set("i", int(1)), set("a", var("b"))], &after).is_none());
        let ring = Statement::CircBuf(CircBuf::Next { id: "r".into() });
        assert!(kernel(vec![set("i", int(1))], &[after[0].clone(), ring]).is_none());
    }
}
