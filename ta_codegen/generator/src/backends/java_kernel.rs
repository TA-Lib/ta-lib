//! A run loop's bar loop ([`super::select_rule::run_loop`]) in a Java batch
//! body, rendered as a call to a private static method of its own. Inline,
//! C2 compiles the bar loop with the run loop's other code around it, and
//! the profile of that code decides the bar loop's layout and registers.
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

struct Kernel {
    name: String,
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
}

impl Kernel {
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
/// call but a math builtin, no address taken, no ring.
fn portable(s: &Statement) -> bool {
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
            Expr::FuncCall(f, _) => ok &= MathFn::from_name(f).is_some() || f == UNLIKELY,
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
pub(crate) fn begin(body: &[Statement], types: &HashMap<String, String>, method: &str) {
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
    let k = (!by_body.is_empty()).then(|| Rc::new(Kernels { by_body, runs: run_info, out: RefCell::new(Vec::new()), active: Cell::new(false) }));
    KERNELS.with(|c| *c.borrow_mut() = k);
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
    if !holds_loop(loop_body(bar)?) || !run_floor(bar, far, FLOOR) || !portable(bar) {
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
    let after = after_bar(body, run_stmt, bar)?;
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
        // In: the bar loop reads the value it finds. Out: what runs after it
        // reads the value it leaves.
        let read_in = !assigned || head.contains(n) || reads_before_store(pass, n);
        let out = assigned && reads_before_store(&after, n);
        if read_in {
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
    Some(Kernel { name: String::new(), run, params, carried, locals, ret })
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
    let mut params: Vec<String> = kernel.params.iter().map(|(n, t)| format!("{t} {n}")).collect();
    let mut args: Vec<String> = kernel.params.iter().map(|(n, _)| n.clone()).collect();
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
