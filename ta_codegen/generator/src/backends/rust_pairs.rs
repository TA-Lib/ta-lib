//! Two bars a pass of a recursive loop, in the vectors of the npm package's WASM
//! engine.
//!
//! What waits on no bar before it is computed for both bars at once. An average
//! waits on its own last bar, so it goes a bar at a time, but shares a vector with
//! another average of the same step. Every operation is one the scalar loop makes,
//! on the same values: the bits are the loop's own.
//!
//! The kernel goes ahead of the loop and leaves it the last bar or two. The loop then
//! sets every local, as it does without. Declining a loop is always right.

use std::collections::{BTreeSet, HashMap};

use super::fma::FmaVarSets;
use super::segments::{self, Id, Op, Pass, Slot};
use crate::helper_registry::HelperRegistry;
use crate::ir::{Expr, FuncDef, Statement};

/// What a kernel computes next.
#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    /// An entry of [`Pass::ops`], at both bars.
    Bars(Id),
    /// The averages of two entries of [`Pass::carried`], a bar at a time, or one alone.
    Lines(usize, Option<usize>),
}

/// Functions whose kernel AArch64 runs slower than the loop behind it, which then
/// makes every pass there.
const X86_ONLY: [&str; 2] = ["ADX", "RSI"];

pub struct Kernel {
    /// The loop, among those in no other.
    at: usize,
    pub pass: Pass,
    pub steps: Vec<Step>,
    x86_only: bool,
}

/// The kernels of a batch `body`, its helpers not yet inlined.
#[must_use]
pub fn kernels(func: &FuncDef, body: &[Statement], sets: &FmaVarSets, helpers: &HelperRegistry) -> Vec<Kernel> {
    if super::local_init::names_in(body).iter().any(|n| is_taken(n)) {
        return Vec::new();
    }
    outer_loops(body)
        .into_iter()
        .enumerate()
        .filter_map(|(at, (condition, pass))| kernel(at, segments::pass(func, condition, pass, sets, helpers)?))
        .map(|k| Kernel { x86_only: X86_ONLY.contains(&func.name.as_str()), ..k })
        .collect()
}

/// Each kernel with the address of its loop's body in `body`, the same loops rewritten.
pub(crate) fn placed(kernels: Vec<Kernel>, body: &[Statement]) -> Vec<(usize, Kernel)> {
    let loops = outer_loops(body);
    kernels.into_iter().map(|k| (loops[k.at].1.as_ptr() as usize, k)).collect()
}

/// Whether the kernel's text would shadow the local `n`.
fn is_taken(n: &str) -> bool {
    let numbered = |p: &str| n.strip_prefix(p).is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()));
    n == "bars" || n == "passes" || ["v", "c", "from", "to"].into_iter().any(numbered)
}

/// The loops in no other loop, in order: the condition and the body of each.
fn outer_loops(body: &[Statement]) -> Vec<(&Expr, &[Statement])> {
    body.iter()
        .flat_map(|s| match s {
            Statement::While { condition, body } => vec![(condition, body.as_slice())],
            Statement::If { then_body, else_body, .. } => [outer_loops(then_body), outer_loops(else_body)].concat(),
            Statement::Block { body } => outer_loops(body),
            _ => Vec::new(),
        })
        .collect()
}

/// Per carried value that waits on its own last bar, the operations on the way from
/// the one to the other, the first and the last included. Empty for any other.
fn paths(pass: &Pass) -> Vec<BTreeSet<Id>> {
    (0..pass.carried.len())
        .map(|k| {
            let mut holds: Vec<bool> = Vec::with_capacity(pass.ops.len());
            for op in &pass.ops {
                holds.push(*op == Op::Carried(k) || op.operands().iter().any(|i| holds[*i]));
            }
            let mut path = BTreeSet::new();
            let mut stack = vec![pass.carried[k].next];
            while let Some(i) = stack.pop() {
                if holds[i] && path.insert(i) {
                    stack.extend(pass.ops[i].operands());
                }
            }
            path
        })
        .collect()
}

/// The path pairs of two averages whose steps are the same operations, first operand
/// to last, and the pairs of what the two read from outside.
type Twins = (Vec<(Id, Id)>, Vec<(Id, Id)>);

fn twins(pass: &Pass, paths: &[BTreeSet<Id>], a: usize, b: usize) -> Option<Twins> {
    let mut out = Twins::default();
    let mut stack = vec![(pass.carried[a].next, pass.carried[b].next)];
    while let Some((x, y)) = stack.pop() {
        let (p, q) = (&pass.ops[x], &pass.ops[y]);
        match (paths[a].contains(&x), paths[b].contains(&y)) {
            // Two selects are spelled by their operands, which the pair may not share.
            (true, true) if std::mem::discriminant(p) == std::mem::discriminant(q) && !matches!(p, Op::Select(..)) => {
                if !out.0.contains(&(x, y)) {
                    out.0.push((x, y));
                    stack.extend(p.operands().into_iter().zip(q.operands()));
                }
            }
            (false, false) if p.is_mask() == q.is_mask() => out.1.push((x, y)),
            _ => return None,
        }
    }
    out.0.sort_unstable();
    (out.0.len() == paths[a].len() && out.0.len() == paths[b].len()).then_some(out)
}

/// Cycles a pass waits on an average stepped from two bars back: a multiply and an
/// add on what the pass before left. The scalar loop makes two operations a cycle,
/// so one of this many or fewer a bar waits as long.
const CHAIN: usize = 8;

fn kernel(at: usize, pass: Pass) -> Option<Kernel> {
    let ops = &pass.ops;
    let next = |k: usize| pass.carried[k].next;
    // What a local was given two passes ago is as far back as a kernel looks.
    let far = |k: usize| matches!(ops[next(k)], Op::Carried(j) if matches!(ops[next(j)], Op::Carried(_)));
    if (0..pass.carried.len()).any(|k| far(k) || !matches!(pass.carried[k].slot, Slot::Local(_))) {
        return None;
    }
    let paths = paths(&pass);
    let mut on: Vec<Option<usize>> = vec![None; ops.len()];
    for (k, path) in paths.iter().enumerate() {
        for i in path {
            if on[*i].replace(k).is_some() {
                return None;
            }
        }
    }

    let mut known = vec![false; ops.len()];
    let mut left: Vec<usize> = (0..paths.len()).filter(|k| !paths[*k].is_empty()).collect();
    let mut steps = Vec::new();
    // The vector and lane an operation on a path is in.
    let mut home: HashMap<Id, (usize, usize)> = HashMap::new();
    loop {
        let mut moved = false;
        for (i, op) in ops.iter().enumerate() {
            if known[i] || on[i].is_some() {
                continue;
            }
            known[i] = match op {
                Op::Carried(k) => matches!(ops[next(*k)], Op::Carried(_)) || known[next(*k)],
                op => op.operands().iter().all(|x| known[*x]),
            };
            moved |= known[i];
            if known[i] && !op.operands().is_empty() {
                steps.push(Step::Bars(i));
            }
        }
        if moved {
            continue;
        }
        let ready = |k: usize| paths[k].iter().flat_map(|i| ops[*i].operands()).all(|x| known[x] || on[x] == Some(k));
        let Some(a) = left.iter().copied().find(|k| ready(*k)) else { break };
        left.retain(|k| *k != a);
        let twin = left.iter().copied().filter(|b| ready(*b)).find_map(|b| Some((b, twins(&pass, &paths, a, b)?)));
        let (mut a, mut b) = (a, twin.as_ref().map(|(b, _)| *b));
        if let Some((other, (path, outside))) = twin {
            // Read off an earlier vector in its own order, a pair needs no shuffle.
            let crossed = outside.iter().any(|(x, y)| matches!((home.get(x), home.get(y)), (Some((g, 1)), Some((h, 0))) if g == h));
            if crossed {
                (a, b) = (other, Some(a));
            }
            for (n, (x, y)) in path.into_iter().enumerate() {
                let group = steps.len() * ops.len() + n;
                home.insert(x, (group, usize::from(crossed)));
                home.insert(y, (group, usize::from(!crossed)));
            }
            left.retain(|k| *k != other);
        }
        for k in [Some(a), b].into_iter().flatten() {
            paths[k].iter().for_each(|i| known[*i] = true);
        }
        steps.push(Step::Lines(a, b));
    }
    let paired = steps.iter().any(|s| matches!(s, Step::Lines(_, Some(_))));
    let alone = steps.iter().any(|s| matches!(s, Step::Lines(_, None)));
    let two_back = (0..pass.carried.len()).any(|k| matches!(ops[next(k)], Op::Carried(_)));
    let work: usize = ops.iter().map(|op| if matches!(op, Op::Fma(..)) { 2 } else { usize::from(!op.operands().is_empty()) }).sum();
    // An average fills a vector with another, or with its own bar before. One left alone
    // takes as long as it does in the loop, so the rest must be what the pass gains on:
    // V8 makes a branch of a scalar select, and a miss on a bar's own test costs a chain.
    let cost = |s: &Step| match s {
        Step::Bars(i) if matches!(ops[*i], Op::Select(test, ..) if !matches!(ops[test], Op::Test(_))) => CHAIN,
        Step::Bars(_) => 1,
        Step::Lines(..) => 0,
    };
    let gains = if alone { steps.iter().map(cost).sum::<usize>() > CHAIN } else { paired || two_back && work > CHAIN };
    (known.iter().all(|k| *k) && gains).then_some(Kernel { at, pass, steps, x86_only: false })
}

/// Spells what a kernel takes from the function around it.
pub struct Spell<'a> {
    pub real: &'a dyn Fn(&Expr) -> String,
    pub index: &'a dyn Fn(&Expr) -> String,
    pub condition: &'a dyn Fn(&Expr) -> String,
}

/// Where one value of a bar is: a vector and the lane of it, or both lanes.
type Cell = (String, Option<usize>);
/// A name and what it is set to.
type Line = (String, String);

struct Text<'a> {
    pass: &'a Pass,
    spell: &'a Spell<'a>,
    /// Per operation on a path: the pair it is computed in, and its lane.
    lanes: HashMap<Id, ((Id, Id), Option<usize>)>,
    /// Per carried value on a path, the one its vector is named after.
    vector: HashMap<usize, usize>,
    /// What no pass changes.
    fixed: Vec<Line>,
    /// What the first pass finds, what a pass leaves, and the locals set from the last.
    begin: Vec<Line>,
    leave: Vec<Line>,
    done: Vec<String>,
    /// One pass.
    body: Vec<Line>,
}

impl Text<'_> {
    fn next(&self, k: usize) -> Id {
        self.pass.carried[k].next
    }

    fn local(&self, k: usize) -> &str {
        match &self.pass.carried[k].slot {
            Slot::Local(n) => n,
            Slot::LastOutput(_) => unreachable!("declined"),
        }
    }

    fn set(&mut self, name: String, value: String) -> String {
        if !self.body.iter().any(|(n, _)| *n == name) {
            self.body.push((name.clone(), value));
        }
        name
    }

    /// The value of `i`, the same on every pass.
    fn constant(&self, i: Id) -> Option<String> {
        match &self.pass.ops[i] {
            Op::Const(bits) => Some(format!("{:?}", f64::from_bits(*bits))),
            Op::Inv(k) => Some((self.spell.real)(&self.pass.invariants[*k])),
            _ => None,
        }
    }

    /// An operation on a path, at one of the two bars.
    fn on_path(&self, i: Id, bar: usize) -> Cell {
        let ((x, y), lane) = self.lanes[&i];
        match self.pass.ops[i] {
            Op::Carried(k) if bar == 1 => self.on_path(self.next(k), 0),
            Op::Carried(k) => (format!("c{}", self.vector[&k]), lane),
            _ if x == y => (format!("v{x}_{bar}"), lane),
            _ => (format!("v{x}_{y}_{bar}"), lane),
        }
    }

    /// `i` at one of the two bars.
    fn at_bar(&mut self, i: Id, bar: usize) -> Cell {
        match self.pass.ops[i] {
            _ if self.lanes.contains_key(&i) => self.on_path(i, bar),
            Op::Const(_) | Op::Inv(_) | Op::Test(_) => (format!("v{i}"), None),
            Op::Carried(k) if !matches!(self.pass.ops[self.next(k)], Op::Carried(_)) => {
                if bar == 0 { (format!("c{k}"), Some(1)) } else { self.at_bar(self.next(k), 0) }
            }
            _ => (self.at_both(i), Some(bar)),
        }
    }

    /// `i` at both bars.
    fn at_both(&mut self, i: Id) -> String {
        if self.lanes.contains_key(&i) {
            let value = shuffle(&self.on_path(i, 0), &self.on_path(i, 1));
            return self.set(format!("v{i}"), value);
        }
        match self.pass.ops[i] {
            Op::Carried(k) if matches!(self.pass.ops[self.next(k)], Op::Carried(_)) => format!("c{k}"),
            Op::Carried(k) => {
                let now = self.at_both(self.next(k));
                self.set(format!("v{i}"), shuffle(&(format!("c{k}"), Some(1)), &(now, Some(0))))
            }
            _ => format!("v{i}"),
        }
    }

    /// `x` and `y` at one bar.
    fn beside(&mut self, x: Id, y: Id, bar: usize) -> String {
        if let (true, Some(u), Some(w)) = (x != y, self.constant(x), self.constant(y)) {
            let name = format!("v{x}_{y}");
            if !self.fixed.iter().any(|(n, _)| *n == name) {
                self.fixed.push((name.clone(), format!("f64x2({u}, {w})")));
            }
            return name;
        }
        let (u, w) = (self.at_bar(x, bar), self.at_bar(y, bar));
        if u.0 == w.0 && u.1 != Some(1) && w.1 != Some(0) {
            return u.0;
        }
        shuffle(&u, &w)
    }

    fn operation(&self, i: Id, x: &[String]) -> String {
        let name = match self.pass.ops[i] {
            Op::Add(..) => "f64x2_add",
            Op::Sub(..) => "f64x2_sub",
            Op::Mul(..) => "f64x2_mul",
            Op::Div(..) => "f64x2_div",
            // The engine never fuses.
            Op::Fma(..) => return format!("f64x2_add(f64x2_mul({}, {}), {})", x[0], x[1], x[2]),
            Op::Neg(_) => "f64x2_neg",
            Op::Abs(_) => "f64x2_abs",
            Op::Less(..) => "f64x2_lt",
            Op::LessEq(..) => "f64x2_le",
            Op::Equal(..) => "f64x2_eq",
            Op::And(..) => "v128_and",
            Op::Or(..) => "v128_or",
            Op::Not(_) => "v128_not",
            Op::Select(test, yes, no) => {
                let zero = |i: Id| self.pass.ops[i] == Op::Const(0);
                return match self.pass.ops[test] {
                    // `pmin(p, q)` is `q < p ? q : p` and `pmax(p, q)` is `p < q ? q : p`.
                    Op::Less(l, r) if (l, r) == (yes, no) => format!("f64x2_pmin({}, {})", x[2], x[1]),
                    Op::Less(l, r) if (l, r) == (no, yes) => format!("f64x2_pmax({}, {})", x[2], x[1]),
                    _ if zero(no) => format!("v128_and({}, {})", x[0], x[1]),
                    _ if zero(yes) => format!("v128_andnot({}, {})", x[2], x[0]),
                    _ => format!("v128_bitselect({}, {}, {})", x[1], x[2], x[0]),
                };
            }
            Op::In(..) | Op::Carried(_) | Op::Inv(_) | Op::Test(_) | Op::Const(_) => unreachable!("no operation"),
        };
        format!("{name}({})", x.join(", "))
    }

    /// What needs no operation of a pass.
    fn leaves(&mut self) {
        for (i, op) in self.pass.ops.iter().enumerate() {
            let name = format!("v{i}");
            if let Some(value) = self.constant(i) {
                self.fixed.push((name, format!("f64x2_splat({value})")));
            } else if let Op::Test(k) = op {
                let test = (self.spell.condition)(&self.pass.tests[*k]);
                self.fixed.push((name, format!("u64x2_splat(if {test} {{ u64::MAX }} else {{ 0 }})")));
            } else if let Op::In(k, _) = op {
                self.body.push((name, format!("load2(&from{k}[i])")));
            }
        }
    }

    /// The averages `a` and `b`, whose operations are side by side in `path`.
    fn lines(&mut self, a: usize, b: Option<usize>, path: &[(Id, Id)]) {
        for (x, y) in path {
            self.lanes.insert(*x, ((*x, *y), b.map(|_| 0)));
            self.lanes.insert(*y, ((*x, *y), b.map(|_| 1)));
        }
        let ops = &self.pass.ops;
        self.vector.extend([Some(a), b].into_iter().flatten().map(|k| (k, a)));
        for bar in 0..2 {
            for (x, y) in path.iter().filter(|(x, _)| !ops[*x].operands().is_empty()) {
                let operands: Vec<String> = ops[*x].operands().into_iter().zip(ops[*y].operands()).map(|(p, q)| self.beside(p, q, bar)).collect();
                let value = self.operation(*x, &operands);
                self.set(self.on_path(*x, bar).0, value);
            }
        }
        let now = self.on_path(self.next(a), 1).0;
        let first = self.local(a).to_string();
        let start = b.map_or_else(|| format!("f64x2_splat({first})"), |b| format!("f64x2({first}, {})", self.local(b)));
        self.carry(a, start, now, &first, 0);
        if let Some(b) = b {
            self.done.push(format!("{} = f64x2_extract_lane::<1>(c{a});", self.local(b)));
        }
    }

    /// Carries a vector named after `k` from pass to pass, and the local in one lane out.
    fn carry(&mut self, k: usize, start: String, now: String, local: &str, lane: usize) {
        self.begin.push((format!("c{k}"), start));
        self.leave.push((format!("c{k}"), now));
        self.done.push(format!("{local} = f64x2_extract_lane::<{lane}>(c{k});"));
    }

    /// What is carried off a path: the last two bars of it.
    fn copies(&mut self) {
        for k in (0..self.pass.carried.len()).filter(|k| !self.vector.contains_key(k)).collect::<Vec<_>>() {
            let local = self.local(k).to_string();
            if let Op::Carried(j) = self.pass.ops[self.next(k)] {
                let now = self.at_both(self.next(j));
                self.carry(k, format!("f64x2({local}, {})", self.local(j)), now, &local, 0);
            } else {
                let now = self.at_both(self.next(k));
                self.carry(k, format!("f64x2_splat({local})"), now, &local, 1);
            }
        }
    }
}

/// The value at `u`, then the one at `w`. Where only `w` is in its place the
/// operands swap: `scripts/build.py` respells a shuffle as two lane moves, and
/// those leave their result in the first operand.
fn shuffle(u: &Cell, w: &Cell) -> String {
    match (u.1.unwrap_or(0), w.1.unwrap_or(1)) {
        (1, 1) => format!("i64x2_shuffle::<3, 1>({}, {})", w.0, u.0),
        (a, b) => format!("i64x2_shuffle::<{a}, {}>({}, {})", b + 2, u.0, w.0),
    }
}

/// The lines that `roots` or a later line kept reads.
fn read(lines: Vec<Line>, roots: &[&str]) -> Vec<Line> {
    let words = |s: &str| s.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).map(str::to_string).collect::<Vec<_>>();
    let mut names: BTreeSet<String> = roots.iter().flat_map(|r| words(r)).collect();
    let mut kept = Vec::new();
    for (name, value) in lines.into_iter().rev() {
        if names.contains(&name) {
            names.extend(words(&value));
            kept.push((name, value));
        }
    }
    kept.reverse();
    kept
}

impl Kernel {
    /// The kernel's text, to go ahead of its loop.
    #[must_use]
    pub fn render(&self, spell: &Spell, indent: usize) -> String {
        let pass = &self.pass;
        let paths = paths(pass);
        let mut t = Text {
            pass,
            spell,
            lanes: HashMap::new(),
            vector: HashMap::new(),
            fixed: Vec::new(),
            begin: Vec::new(),
            leave: Vec::new(),
            done: Vec::new(),
            body: Vec::new(),
        };
        t.leaves();
        for step in &self.steps {
            match *step {
                Step::Bars(i) => {
                    let operands: Vec<String> = pass.ops[i].operands().into_iter().map(|x| t.at_both(x)).collect();
                    let value = t.operation(i, &operands);
                    t.set(format!("v{i}"), value);
                }
                Step::Lines(a, None) => t.lines(a, None, &paths[a].iter().map(|i| (*i, *i)).collect::<Vec<_>>()),
                Step::Lines(a, Some(b)) => t.lines(a, Some(b), &twins(pass, &paths, a, b).expect("two averages of one step").0),
            }
        }
        t.copies();
        let stores: Vec<String> = pass.results.iter().enumerate().map(|(k, r)| format!("store2(&mut to{k}[i], {});", t.at_both(*r))).collect();
        let Text { fixed, begin, leave, done, body, .. } = t;
        let ends: Vec<&str> = stores.iter().chain(leave.iter().map(|(_, now)| now)).map(String::as_str).collect();
        let body = read(body, &ends);
        let fixed = read(fixed, &body.iter().map(|(_, value)| value.as_str()).chain(ends).collect::<Vec<_>>());

        let cut = |array: &str, cursor: &str, offset: i64, as_chunks: &str| {
            let at = match offset {
                0 => cursor.to_string(),
                k if k > 0 => format!("{cursor} + {k}"),
                k => format!("{cursor} - {}", -k),
            };
            format!("{array}[{at}..][..2 * passes].{as_chunks}::<2>().0[..passes]")
        };
        let mut out = vec![
            format!("if {} {{", (spell.condition)(&pass.guard)),
            "    use core::arch::wasm32::*;".to_string(),
            "    use ta_lib_dispatch::{load2, store2};".to_string(),
            format!("    let bars: usize = {};", (spell.index)(&pass.trip)),
            if self.x86_only {
                "    let passes = if super::c_math::on_x86_64() { (bars - 1) / 2 } else { 0 };"
            } else {
                "    let passes = (bars - 1) / 2;"
            }
            .to_string(),
        ];
        for (k, (array, cursor, offset)) in pass.reads.iter().enumerate() {
            if body.iter().any(|(_, value)| value.contains(&format!("&from{k}["))) {
                out.push(format!("    let from{k} = &{};", cut(array, cursor, *offset, "as_chunks")));
            }
        }
        for (k, o) in pass.outputs.iter().enumerate() {
            out.push(format!("    let to{k} = &mut {};", cut(&o.array, &o.cursor, o.offset, "as_chunks_mut")));
        }
        out.extend(fixed.into_iter().map(|(name, value)| format!("    let {name} = {value};")));
        out.extend(begin.into_iter().map(|(name, value)| format!("    let mut {name} = {value};")));
        out.push("    for i in 0..passes {".to_string());
        out.extend(body.into_iter().map(|(name, value)| format!("        let {name} = {value};")));
        out.extend(stores.into_iter().map(|s| format!("        {s}")));
        out.extend(leave.into_iter().map(|(name, now)| format!("        {name} = {now};")));
        out.push("    }".to_string());
        out.extend(done.into_iter().map(|s| format!("    {s}")));
        out.extend(pass.steps.iter().map(|(v, by)| format!("    {v} {} 2 * passes;", if *by > 0 { "+=" } else { "-=" })));
        out.push("}\n".to_string());
        let pad = " ".repeat(indent);
        pad.clone() + &out.join(&format!("\n{pad}"))
    }
}
