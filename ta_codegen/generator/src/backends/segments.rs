//! A long batch call computed as four parts side by side (#748).
//!
//! A recursive filter waits on its previous bar, so one bar at a time leaves
//! most of the CPU idle. The kernel this plans runs four stretches of the
//! output range in the lanes of one vector. A lane after the first starts
//! [`Plan::warm`] bars early from zero, and its output counts only if, where it
//! takes over, its state has the same bits as the lane before it ended on. At
//! the first seam where it does not, the kernel splits again from there: the
//! values are the loop's own by construction, never by the warm-up being long
//! enough.
//!
//! The kernel does the whole last loop, in a copy of the function made for it.
//! The function itself only asks, on the way in, whether the copy is faster:
//! compilers turned its branches into slower selects, or unpaired its totals,
//! when one of the loop's values had any other use.
//!
//! Every loop this cannot prove it reads completely is declined, and declining
//! is always right.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::builtins::{unstable_count_at, SpecialBuiltin};
use super::fma::{self, FmaVarSets};
use super::lockstep::{as_step, form, inline, linear, Facts, Form, Names};
use crate::helper_registry::{hoist_block_helpers, substitute_expr, try_inline_expr, HelperRegistry};
use crate::ir::{BinOp, Expr, FuncDef, LookbackExpr, ParamType, Statement, VarType};
use crate::streaming::{for_each_stmt, names_read, rewrite_expr, walk_expr, walk_stmt_exprs, CalleeLookup};

/// E-folds and digits at which two starts of a filter have the same bits: a
/// double carries 53 bits, 36.7 e-folds. Measured: a start needs 36 e-folds
/// half of the time and 47 at the 99.9th percentile. A shorter warm-up costs
/// seams, never a value.
const EFOLDS: i64 = 44;
const DIGITS: i64 = 19;
/// Bars a pass may look back at an input; the block holds four.
const MAX_BACK: usize = 4;
/// Functions this can plan whose kernel has not been timed on the benchmark hosts.
const UNTIMED: &[&str] = &["ALLIGATOR", "DEMA", "ERI", "TEMA", "TRIX", "TSI"];

pub type Id = usize;

/// One operation on four lanes. An operand is an earlier entry of
/// [`Plan::ops`]; a comparison and what combines them are masks.
#[derive(Clone, Debug, PartialEq)]
pub enum Op {
    /// Input `.0`, `.1` bars before the newest bar of it a pass reads.
    In(usize, usize),
    /// [`Plan::carried`] as the pass before left it.
    Carried(usize),
    /// [`Plan::invariants`].
    Inv(usize),
    /// [`Pass::tests`]: a mask no pass changes. No [`Plan`] holds one.
    Test(usize),
    Const(u64),
    Add(Id, Id),
    Sub(Id, Id),
    Mul(Id, Id),
    Div(Id, Id),
    Fma(Id, Id, Id),
    Neg(Id),
    Abs(Id),
    Less(Id, Id),
    LessEq(Id, Id),
    Equal(Id, Id),
    And(Id, Id),
    Or(Id, Id),
    Not(Id),
    /// `mask ? a : b`.
    Select(Id, Id, Id),
}

impl Op {
    pub fn operands(&self) -> Vec<Id> {
        match *self {
            Op::In(..) | Op::Carried(_) | Op::Inv(_) | Op::Test(_) | Op::Const(_) => vec![],
            Op::Neg(a) | Op::Abs(a) | Op::Not(a) => vec![a],
            Op::Add(a, b)
            | Op::Sub(a, b)
            | Op::Mul(a, b)
            | Op::Div(a, b)
            | Op::Less(a, b)
            | Op::LessEq(a, b)
            | Op::Equal(a, b)
            | Op::And(a, b)
            | Op::Or(a, b) => vec![a, b],
            Op::Fma(a, b, c) | Op::Select(a, b, c) => vec![a, b, c],
        }
    }

    fn remap(&self, to: &dyn Fn(Id) -> Id) -> Op {
        match *self {
            Op::Neg(a) => Op::Neg(to(a)),
            Op::Abs(a) => Op::Abs(to(a)),
            Op::Not(a) => Op::Not(to(a)),
            Op::Add(a, b) => Op::Add(to(a), to(b)),
            Op::Sub(a, b) => Op::Sub(to(a), to(b)),
            Op::Mul(a, b) => Op::Mul(to(a), to(b)),
            Op::Div(a, b) => Op::Div(to(a), to(b)),
            Op::Less(a, b) => Op::Less(to(a), to(b)),
            Op::LessEq(a, b) => Op::LessEq(to(a), to(b)),
            Op::Equal(a, b) => Op::Equal(to(a), to(b)),
            Op::And(a, b) => Op::And(to(a), to(b)),
            Op::Or(a, b) => Op::Or(to(a), to(b)),
            Op::Fma(a, b, c) => Op::Fma(to(a), to(b), to(c)),
            Op::Select(a, b, c) => Op::Select(to(a), to(b), to(c)),
            Op::In(..) | Op::Carried(_) | Op::Inv(_) | Op::Test(_) | Op::Const(_) => self.clone(),
        }
    }

    pub fn is_mask(&self) -> bool {
        matches!(self, Op::Less(..) | Op::LessEq(..) | Op::Equal(..) | Op::And(..) | Op::Or(..) | Op::Not(_) | Op::Test(_))
    }
}

/// Where a value a pass leaves for the next one lives between passes.
#[derive(Clone, Debug, PartialEq)]
pub enum Slot {
    Local(String),
    /// The element of an output written by the pass before.
    LastOutput(usize),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Carried {
    pub slot: Slot,
    /// Its value when the pass ends.
    pub next: Id,
}

/// A local that a pass leaves holding a bar of an input: the kernel reads the
/// input instead, but for the first pass, which finds what the local was given.
#[derive(Clone, Debug, PartialEq)]
pub struct Copy {
    pub local: String,
    pub input: usize,
    /// Bars before the newest one the first pass reads.
    pub back: usize,
}

/// An array and the element of it a pass uses: `cursor + offset` at the values
/// the loop is entered with, plus one per pass.
#[derive(Clone, Debug, PartialEq)]
pub struct Stream {
    pub array: String,
    pub cursor: String,
    pub offset: i64,
    /// Bars before `offset` the passes read.
    pub back: usize,
}

#[derive(Clone, Debug)]
pub struct Plan {
    /// The loop, as an index into the body.
    pub at: usize,
    /// Whether the loop makes a pass at all, and then how many.
    pub guard: Expr,
    pub trip: Expr,
    /// Bars after which no bit of a start is left.
    pub warm: Expr,
    /// Whether the filter also carries the bar before last. Its two values must
    /// agree at once, which takes longer than `warm`: see `ta_lanes_warm`.
    pub delayed: bool,
    /// What moves by one per pass, and which way.
    pub steps: Vec<(String, i64)>,
    pub inputs: Vec<Stream>,
    pub outputs: Vec<Stream>,
    pub invariants: Vec<Expr>,
    pub carried: Vec<Carried>,
    pub copies: Vec<Copy>,
    pub ops: Vec<Op>,
    /// Per output, the value the pass writes.
    pub results: Vec<Id>,
}

/// The unstable counts of a lookback's own, at [`DIGITS`] and [`EFOLDS`].
fn own_counts(code: &[Statement]) -> Vec<Expr> {
    let mut counts: Vec<Expr> = Vec::new();
    for s in code {
        walk_stmt_exprs(s, &mut |top| {
            walk_expr(top, &mut |e| {
                if let Expr::FuncCall(name, args) = e {
                    if matches!(SpecialBuiltin::from_name(name), Some(SpecialBuiltin::UnstablePeriod)) {
                        // `TA_UNSTABLE(id, 0)` is the arm of a period that smooths nothing.
                        counts.extend(unstable_count_at(args, DIGITS, EFOLDS).filter(|c| *c != Expr::IntLiteral(0)));
                    }
                }
            });
        });
    }
    counts
}

/// The counts of the lookbacks that `code` calls, in the terms of its caller. A
/// local it gives one value is read through to it.
fn called_counts(code: &[Statement], callees: &dyn CalleeLookup) -> Option<Vec<Expr>> {
    let mut given: HashMap<String, Vec<Expr>> = HashMap::new();
    for_each_stmt(code, &mut |s| {
        if let Statement::Assign { target: Expr::Var(n), value, .. } = s {
            given.entry(n.clone()).or_default().push(value.clone());
        }
    });
    let given: HashMap<String, Expr> = given.into_iter().filter_map(|(n, mut v)| (v.len() == 1).then(|| (n, v.remove(0)))).collect();
    let mut counts: Vec<Expr> = Vec::new();
    let mut known = true;
    for s in code {
        walk_stmt_exprs(s, &mut |top| {
            walk_expr(top, &mut |e| {
                let Expr::FuncCall(name, args) = e else { return };
                let Some(callee) = name.strip_suffix("_lookback") else { return };
                let Some(callee) = callees.lookback(callee).filter(|c| c.params.len() == args.len()) else {
                    known = false;
                    return;
                };
                let subs = callee.params.iter().map(|p| p.name.clone()).zip(args.iter().map(|a| substitute_expr(a, &given))).collect();
                for count in own_counts(&callee.body) {
                    let count = substitute_expr(&count, &subs);
                    if !counts.contains(&count) {
                        counts.push(count);
                    }
                }
            });
        });
    }
    known.then_some(counts)
}

/// The bars the function's lookback lets its start fade over, at the e-folds
/// that leave no bit of it: the longest of the lookbacks it calls where it has
/// no count of its own.
pub fn warm_up(func: &FuncDef, helpers: &HelperRegistry, callees: &dyn CalleeLookup) -> Option<Expr> {
    let Some(LookbackExpr::Code(code)) = &func.lookback else { return None };
    let count = match own_counts(code).as_slice() {
        [count] => count.clone(),
        [] => called_counts(code, callees)?.into_iter().reduce(|a, b| Expr::FuncCall("max".into(), vec![a, b]))?,
        _ => return None,
    };
    let count = rewrite_expr(&count, &|e| match &e {
        Expr::FuncCall(name, args) => helpers.get(name).and_then(|h| try_inline_expr(h, args)).unwrap_or(e),
        _ => e,
    });
    // Only parameters: a local of the lookback does not exist in the body.
    let mut known = true;
    walk_expr(&count, &mut |e| match e {
        Expr::Var(n) => known &= func.optional_inputs.iter().any(|o| o.name == *n),
        Expr::FuncCall(name, _) => known &= name == "max",
        _ => {}
    });
    known.then_some(count)
}

type Env = HashMap<String, Id>;

struct Lower<'a> {
    func: &'a FuncDef,
    helpers: &'a HelperRegistry,
    sets: &'a FmaVarSets,
    facts: Facts,
    steps: BTreeMap<String, i64>,
    /// How far each cursor has moved since the pass began.
    moved: BTreeMap<String, i64>,
    ops: Vec<Op>,
    /// `(array, cursor, offset)` per raw input read; [`Op::In`]'s first field
    /// indexes it until [`plan`] numbers the inputs.
    reads: Vec<(String, String, i64)>,
    /// Whether every pass comes by here, and the reads of which that is true:
    /// the kernel makes them all, and one the loop skips can be out of bounds.
    sure: bool,
    sure_reads: BTreeSet<usize>,
    /// The reals declared inside the pass, inlined helpers' included.
    pass_reals: BTreeSet<String>,
    outputs: Vec<Stream>,
    invariants: Vec<Expr>,
    tests: Vec<Expr>,
    carried: Vec<Slot>,
    counter: usize,
}

/// The key an output's element has in [`Env`].
fn element(output: usize) -> String {
    format!("{output}[]")
}

impl Lower<'_> {
    fn op(&mut self, op: Op) -> Id {
        if let Some(i) = self.ops.iter().position(|o| *o == op) {
            return i;
        }
        self.ops.push(op);
        self.ops.len() - 1
    }

    fn slot(&mut self, slot: Slot) -> Id {
        let k = self.carried.iter().position(|s| *s == slot).unwrap_or_else(|| {
            self.carried.push(slot);
            self.carried.len() - 1
        });
        self.op(Op::Carried(k))
    }

    fn place(&self, idx: &Expr) -> Option<(String, i64)> {
        let (v, inv, c) = linear(idx, &self.steps, &self.facts)?;
        (inv.is_empty() && self.steps.get(&v) == Some(&1)).then(|| {
            let moved = self.moved.get(&v).copied().unwrap_or(0);
            (v, c + moved)
        })
    }

    fn output_at(&self, array: &str, idx: &Expr) -> Option<(usize, i64)> {
        let k = self.func.outputs.iter().position(|o| o.name == array && o.param_type == ParamType::Real)?;
        let (v, at) = self.place(idx)?;
        let o = self.outputs.iter().find(|o| o.array == array);
        match o {
            Some(o) => (o.cursor == v).then_some((k, at - o.offset)),
            None => Some((k, 0)),
        }
    }

    fn real_local(&self, n: &str) -> bool {
        self.sets.real_vars.contains(n)
    }

    /// `e` as a real, or `None`.
    #[allow(clippy::many_single_char_names)] // operands
    fn real(&mut self, e: &Expr, env: &Env) -> Option<Id> {
        match e {
            Expr::Literal(v) => return Some(self.op(Op::Const(v.to_bits()))),
            #[allow(clippy::cast_precision_loss)]
            Expr::IntLiteral(v) => return Some(self.op(Op::Const((*v as f64).to_bits()))),
            _ => {}
        }
        if self.settled(e, env) {
            let k = self.invariants.iter().position(|x| x == e).unwrap_or_else(|| {
                self.invariants.push(e.clone());
                self.invariants.len() - 1
            });
            return Some(self.op(Op::Inv(k)));
        }
        match e {
            Expr::Var(n) => match env.get(n) {
                Some(i) => (!self.ops[*i].is_mask()).then_some(*i),
                None if self.real_local(n) && self.facts.assigned.contains(n) && !self.steps.contains_key(n) => {
                    Some(self.slot(Slot::Local(n.clone())))
                }
                None => None,
            },
            Expr::ArrayAccess(a, idx) => {
                if self.func.inputs.iter().any(|i| i.name == *a && i.param_type == ParamType::Real) {
                    let (v, at) = self.place(idx)?;
                    let read = (a.clone(), v, at);
                    let k = self.reads.iter().position(|r| *r == read).unwrap_or_else(|| {
                        self.reads.push(read);
                        self.reads.len() - 1
                    });
                    if self.sure {
                        self.sure_reads.insert(k);
                    }
                    return Some(self.op(Op::In(k, 0)));
                }
                let (k, back) = self.output_at(a, idx)?;
                match back {
                    0 => env.get(&element(k)).copied(),
                    -1 => Some(self.slot(Slot::LastOutput(k))),
                    _ => None,
                }
            }
            Expr::Cast(VarType::Real, x) => self.real(x, env),
            Expr::Neg(x) => {
                let x = self.real(x, env)?;
                Some(self.op(Op::Neg(x)))
            }
            Expr::Ternary(c, a, b) => {
                let c = self.mask(c, env)?;
                let sure = std::mem::replace(&mut self.sure, false);
                let (a, b) = (self.real(a, env), self.real(b, env));
                self.sure = sure;
                let (a, b) = (a?, b?);
                Some(self.select(c, a, b))
            }
            Expr::BinOp(l, op, r) => {
                if fma::EMIT_FMA {
                    if let Some((a, b, c)) = fma::fuse_operands(l, op, r, &self.sets.view()) {
                        let (a, b, c) = (self.real(a, env)?, self.real(b, env)?, self.real(c, env)?);
                        return Some(self.op(Op::Fma(a, b, c)));
                    }
                }
                let (l, r) = (self.real(l, env)?, self.real(r, env)?);
                self.arithmetic(op, l, r)
            }
            Expr::FuncCall(name, args) => {
                if let Some(helper) = self.helpers.get(name) {
                    let inlined = try_inline_expr(helper, args)?;
                    return self.real(&inlined, env);
                }
                match (name.as_str(), args.as_slice()) {
                    ("fabs", [x]) => {
                        let x = self.real(x, env)?;
                        Some(self.op(Op::Abs(x)))
                    }
                    _ => None,
                }
            }
            _ => None,
        }
    }

    fn select(&mut self, c: Id, a: Id, b: Id) -> Id {
        match self.ops[c] {
            Op::Not(m) => self.op(Op::Select(m, b, a)),
            _ => self.op(Op::Select(c, a, b)),
        }
    }

    fn arithmetic(&mut self, op: &BinOp, l: Id, r: Id) -> Option<Id> {
        let op = match op {
            BinOp::Add => Op::Add(l, r),
            BinOp::Sub => Op::Sub(l, r),
            BinOp::Mul => Op::Mul(l, r),
            BinOp::Div => Op::Div(l, r),
            _ => return None,
        };
        Some(self.op(op))
    }

    /// Reads nothing the pass stores (an inlined helper's locals are in `env`
    /// alone) and no array, so its value at entry is its
    /// value on every pass.
    fn settled(&self, e: &Expr, env: &Env) -> bool {
        self.settled_as(e, env, true)
    }

    /// `real`: whether an integer variable must be under a cast.
    fn settled_as(&self, e: &Expr, env: &Env, real: bool) -> bool {
        match e {
            Expr::Var(n) => {
                (!real || self.real_local(n)) && !env.contains_key(n) && !self.facts.assigned.contains(n) && !self.steps.contains_key(n)
            }
            Expr::Literal(_) | Expr::IntLiteral(_) => true,
            Expr::Neg(x) => self.settled_as(x, env, real),
            Expr::Cast(VarType::Real, x) => self.settled_as(x, env, false),
            // An integer division traps on zero, and a condition may keep it from running.
            Expr::BinOp(_, BinOp::Div, r) if !real && !matches!(r.as_ref(), Expr::IntLiteral(k) if *k > 0) => false,
            Expr::BinOp(l, BinOp::Add | BinOp::Sub | BinOp::Mul | BinOp::Div, r) => self.settled_as(l, env, real) && self.settled_as(r, env, real),
            _ => false,
        }
    }

    fn mask(&mut self, e: &Expr, env: &Env) -> Option<Id> {
        if let Expr::BinOp(l, BinOp::Eq | BinOp::NotEq | BinOp::Less | BinOp::LessEq | BinOp::Greater | BinOp::GreaterEq, r) = e {
            let whole = |x: &Expr| matches!(x, Expr::IntLiteral(_)) || matches!(x, Expr::Var(n) if !self.real_local(n));
            if whole(l) && whole(r) && self.settled_as(l, env, false) && self.settled_as(r, env, false) {
                let k = self.tests.iter().position(|x| x == e).unwrap_or_else(|| {
                    self.tests.push(e.clone());
                    self.tests.len() - 1
                });
                return Some(self.op(Op::Test(k)));
            }
        }
        match e {
            Expr::Not(x) => {
                let x = self.mask(x, env)?;
                Some(self.op(Op::Not(x)))
            }
            Expr::BinOp(l, op @ (BinOp::And | BinOp::Or), r) => {
                let l = self.mask(l, env)?;
                let sure = std::mem::replace(&mut self.sure, false);
                let r = self.mask(r, env);
                self.sure = sure;
                let r = r?;
                Some(self.op(if matches!(op, BinOp::And) { Op::And(l, r) } else { Op::Or(l, r) }))
            }
            Expr::BinOp(l, op, r) => {
                let (l, r) = (self.real(l, env)?, self.real(r, env)?);
                Some(match op {
                    BinOp::Less => self.op(Op::Less(l, r)),
                    BinOp::LessEq => self.op(Op::LessEq(l, r)),
                    BinOp::Greater => self.op(Op::Less(r, l)),
                    BinOp::GreaterEq => self.op(Op::LessEq(r, l)),
                    BinOp::Eq => self.op(Op::Equal(l, r)),
                    BinOp::NotEq => {
                        let e = self.op(Op::Equal(l, r));
                        self.op(Op::Not(e))
                    }
                    _ => return None,
                })
            }
            Expr::FuncCall(name, args) => match (SpecialBuiltin::from_name(name)?, args.as_slice()) {
                (SpecialBuiltin::Unlikely, [c]) => self.mask(c, env),
                // `(-TA_EPSILON < v) && (v < TA_EPSILON)`, as `ta_utility.h` spells it.
                (SpecialBuiltin::IsZero, [v]) => {
                    let v = self.real(v, env)?;
                    let (lo, hi) = (self.op(Op::Const((-1e-14f64).to_bits())), self.op(Op::Const(1e-14f64.to_bits())));
                    let (a, b) = (self.op(Op::Less(lo, v)), self.op(Op::Less(v, hi)));
                    Some(self.op(Op::And(a, b)))
                }
                _ => None,
            },
            _ => None,
        }
    }

    fn assign(&mut self, target: &Expr, value: &Expr, compound: bool, env: &mut Env, arm: bool) -> Option<()> {
        let mut hoisted = Vec::new();
        let mut counter = self.counter;
        let value = hoist_block_helpers(value, self.helpers, &mut hoisted, &mut counter, &[]);
        self.counter = counter;
        for (name, var_type, body) in &hoisted {
            if *var_type != VarType::Real {
                return None;
            }
            self.pass_reals.insert(name.clone());
            self.block(body, env, arm)?;
        }
        let value = if fma::EMIT_FMA { fma::canonicalize_accumulator_add(target, &value) } else { value };
        let folded = match (target, &value) {
            // The renderers write `t += x`, which rounds the product in `x`.
            (Expr::Var(t), Expr::BinOp(l, op, r)) if compound && matches!(l.as_ref(), Expr::Var(n) if n == t) => {
                let (l, r) = (self.real(l, env)?, self.real(r, env)?);
                self.arithmetic(op, l, r)?
            }
            _ => self.real(&value, env)?,
        };
        match target {
            // An integer would divide and truncate as a real here.
            Expr::Var(t) if !self.steps.contains_key(t) && (self.real_local(t) || self.pass_reals.contains(t)) => {
                env.insert(t.clone(), folded);
            }
            Expr::ArrayAccess(a, idx) => {
                if !self.outputs.iter().any(|o| o.array == *a) {
                    let (v, at) = self.place(idx)?;
                    self.func.outputs.iter().find(|o| o.name == *a && o.param_type == ParamType::Real)?;
                    self.outputs.push(Stream { array: a.clone(), cursor: v, offset: at, back: 0 });
                }
                let (k, 0) = self.output_at(a, idx)? else { return None };
                env.insert(element(k), folded);
            }
            _ => return None,
        }
        Some(())
    }

    /// `arm`: under a condition, where a step would not be taken on every pass.
    #[allow(clippy::many_single_char_names)] // operands
    fn block(&mut self, body: &[Statement], env: &mut Env, arm: bool) -> Option<()> {
        for s in body {
            if let Some((v, d)) = as_step(s) {
                if self.steps.contains_key(v) {
                    if arm {
                        return None;
                    }
                    *self.moved.entry(v.to_string()).or_insert(0) += d;
                    continue;
                }
            }
            match s {
                Statement::Comment(_) => {}
                // `env` has one scope, so a name of an inner one could be an outer local's.
                Statement::VarDecl { name, .. } if arm || self.carried.contains(&Slot::Local(name.clone())) => return None,
                Statement::VarDecl { name, init: None, var_type: VarType::Real } => {
                    self.pass_reals.insert(name.clone());
                }
                Statement::VarDecl { name, init: Some(init), var_type: VarType::Real } => {
                    self.pass_reals.insert(name.clone());
                    self.assign(&Expr::Var(name.clone()), init, false, env, arm)?;
                }
                Statement::Assign { target, value, compound } => self.assign(target, value, *compound, env, arm)?,
                Statement::Block { body } if body.iter().any(|s| matches!(s, Statement::VarDecl { .. })) => return None,
                Statement::Block { body } => self.block(body, env, arm)?,
                Statement::If { condition, then_body, else_body, .. } => {
                    let c = self.mask(condition, env)?;
                    let (mut a, mut b) = (env.clone(), env.clone());
                    let sure = std::mem::replace(&mut self.sure, false);
                    self.block(then_body, &mut a, true)?;
                    self.block(else_body, &mut b, true)?;
                    self.sure = sure;
                    let names: BTreeSet<String> = a.keys().chain(b.keys()).cloned().collect();
                    for n in names {
                        let (x, y) = match (a.get(&n).copied(), b.get(&n).copied()) {
                            (Some(x), Some(y)) => (x, y),
                            // One arm leaves the last pass's value standing.
                            (Some(x), None) => (x, self.untouched(&n)?),
                            (None, Some(y)) => (self.untouched(&n)?, y),
                            (None, None) => continue,
                        };
                        let v = if x == y { x } else { self.select(c, x, y) };
                        env.insert(n, v);
                    }
                }
                _ => return None,
            }
        }
        Some(())
    }

    fn untouched(&mut self, n: &str) -> Option<Id> {
        self.real_local(n).then(|| self.slot(Slot::Local(n.to_string())))
    }
}

/// One pass of a loop as operations on what the pass before left.
pub struct Pass {
    /// Whether the loop makes a pass at all, and then how many.
    pub guard: Expr,
    pub trip: Expr,
    /// What moves by one per pass, and which way.
    pub steps: Vec<(String, i64)>,
    /// The `(array, cursor, offset)` that [`Op::In`]'s first field indexes, its
    /// second being 0. Every pass makes every read.
    pub reads: Vec<(String, String, i64)>,
    pub outputs: Vec<Stream>,
    pub invariants: Vec<Expr>,
    pub tests: Vec<Expr>,
    pub carried: Vec<Carried>,
    pub ops: Vec<Op>,
    /// Per output, the value the pass writes.
    pub results: Vec<Id>,
}

/// The loop `while( condition ) body` a pass at a time, or `None` where one does
/// anything else than write an element of each output.
pub fn pass(func: &FuncDef, condition: &Expr, body: &[Statement], sets: &FmaVarSets, helpers: &HelperRegistry) -> Option<Pass> {
    let Lowered { l, form, steps, outputs, results, next } = lower(func, condition, body, sets, helpers)?;
    ((0..l.reads.len()).all(|k| l.sure_reads.contains(&k))).then(|| Pass {
        guard: form.guard,
        trip: form.trip,
        steps: steps.into_iter().collect(),
        reads: l.reads,
        outputs,
        invariants: l.invariants,
        tests: l.tests,
        carried: l.carried.into_iter().zip(next).map(|(slot, next)| Carried { slot, next }).collect(),
        ops: l.ops,
        results,
    })
}

struct Lowered<'a> {
    l: Lower<'a>,
    form: Form,
    steps: BTreeMap<String, i64>,
    outputs: Vec<Stream>,
    results: Vec<Id>,
    /// Per carried slot, its value when the pass ends.
    next: Vec<Id>,
}

fn lower<'a>(func: &'a FuncDef, condition: &Expr, pass: &[Statement], sets: &'a FmaVarSets, helpers: &'a HelperRegistry) -> Option<Lowered<'a>> {
    let index = |n: &str| sets.index_vars.contains(n) || !sets.real_vars.contains(n);
    let whole = |e: &Expr| matches!(e, Expr::Var(n) if index(n)) || matches!(e, Expr::IntLiteral(_));
    let no = |_: &str| false;
    let names = Names { index: &index, usize_expr: &whole, castable: &|_| false, sliceable: &no, same_len: &no, ring_storage: &|_| None };
    let form = form(condition, &names)?;

    let mut flat = Vec::new();
    for s in pass {
        inline(s, &mut flat);
    }
    let facts = Facts::of(&flat);
    let mut steps = facts.induction();
    if let Some(c) = &form.cond_step {
        // The condition's own step; the pass must not take another.
        if facts.assigned.contains(c) {
            return None;
        }
        steps.insert(c.clone(), form.step);
    }
    if !steps.contains_key(&form.counter) || steps[&form.counter] != form.step {
        return None;
    }
    let mut fixed = true;
    for e in [&form.trip, &form.guard] {
        walk_expr(e, &mut |e| match e {
            Expr::Var(n) => fixed &= *n == form.counter || !(facts.assigned.contains(n) || steps.contains_key(n)),
            Expr::IntLiteral(_) | Expr::BinOp(..) | Expr::Cast(..) => {}
            _ => fixed = false,
        });
    }
    if !fixed {
        return None;
    }
    let mut moved = BTreeMap::new();
    if let Some(c) = &form.cond_step {
        moved.insert(c.clone(), form.step);
    }
    let mut l = Lower {
        func,
        helpers,
        sets,
        facts,
        steps: steps.clone(),
        moved,
        ops: Vec::new(),
        reads: Vec::new(),
        sure: true,
        sure_reads: BTreeSet::new(),
        pass_reals: BTreeSet::new(),
        outputs: Vec::new(),
        invariants: Vec::new(),
        tests: Vec::new(),
        carried: Vec::new(),
        counter: 0,
    };
    let mut env = Env::new();
    l.block(&flat, &mut env, false)?;
    // Written on every pass.
    if l.outputs.len() != func.outputs.len() {
        return None;
    }
    let mut outputs = Vec::new();
    let mut results = Vec::new();
    for (k, o) in func.outputs.iter().enumerate() {
        outputs.push(l.outputs.iter().find(|x| x.array == o.name)?.clone());
        results.push(*env.get(&element(k))?);
    }
    // A slot can be named for the first time while another's exit value is read.
    let mut next = Vec::new();
    let mut k = 0;
    while k < l.carried.len() {
        next.push(match l.carried[k].clone() {
            Slot::Local(n) => match env.get(&n) {
                Some(v) => *v,
                None => l.op(Op::Carried(k)),
            },
            Slot::LastOutput(o) => results[o],
        });
        k += 1;
    }
    Some(Lowered { l, form, steps, outputs, results, next })
}

/// The last loop of `body` as a [`Plan`], or `None` to leave it as written.
/// `body` is the batch body the backend renders, helpers not yet inlined.
pub fn plan(func: &FuncDef, body: &[Statement], sets: &FmaVarSets, helpers: &HelperRegistry, callees: &dyn CalleeLookup) -> Option<Plan> {
    if func.has_explicit_private || UNTIMED.contains(&func.name.as_str()) || takes_a_name(func, body) {
        return None;
    }
    let warm = warm_up(func, helpers, callees)?;
    let at = body.iter().rposition(|s| matches!(s, Statement::While { .. }))?;
    let Statement::While { condition, body: pass } = &body[at] else { return None };
    let Lowered { l, form, steps, outputs, results, next } = lower(func, condition, pass, sets, helpers)?;
    if !l.tests.is_empty() {
        return None;
    }
    let delayed = next.iter().enumerate().any(|(k, i)| matches!(l.ops[*i], Op::Carried(j) if j != k));
    if l.carried.iter().any(|c| matches!(c, Slot::LastOutput(o) if !wrote_one(&body[..at], &outputs[*o]))) {
        return None;
    }
    finish(&l, warm, delayed, at, &form, steps, outputs, results, &next, &body[at + 1..])
}

/// Whether the function uses a name the kernel's call or its passes bring.
fn takes_a_name(func: &FuncDef, body: &[Statement]) -> bool {
    let mut names = super::local_init::names_in(body);
    names.extend(func.inputs.iter().map(|i| i.name.clone()));
    names.extend(func.outputs.iter().map(|o| o.name.clone()));
    names.extend(func.optional_inputs.iter().map(|o| o.name.clone()));
    let value = |n: &str| n.strip_prefix('v').is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()));
    names.iter().any(|n| matches!(n.as_str(), "bars" | "warm" | "nbBar") || value(n))
}

/// Whether the output has an element before the one the first pass writes.
fn wrote_one(before: &[Statement], out: &Stream) -> bool {
    let sets = |s: &Statement| matches!(s, Statement::Assign { target: Expr::Var(n), .. } if *n == out.cursor);
    let Some(k) = before.iter().rposition(|s| stmt_names(s).contains(&out.cursor)) else { return false };
    sets(&before[k]) && matches!(&before[k], Statement::Assign { value: Expr::IntLiteral(v), .. } if v + out.offset >= 1)
}

fn stmt_names(s: &Statement) -> BTreeSet<String> {
    super::local_init::names_in(std::slice::from_ref(s))
}

/// How many bars back the passes read input `j` themselves.
fn ops_back(ops: &[Op], read: &dyn Fn(usize) -> (usize, usize), j: usize) -> usize {
    ops.iter().filter_map(|o| if let Op::In(k, _) = o { Some(read(*k)) } else { None }).filter(|r| r.0 == j).map(|r| r.1).max().unwrap_or(0)
}

/// Number the inputs, turn copies of a bar into reads of it, and keep only what
/// the outputs need.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn finish(
    l: &Lower,
    warm: Expr,
    delayed: bool,
    at: usize,
    form: &Form,
    steps: BTreeMap<String, i64>,
    outputs: Vec<Stream>,
    mut results: Vec<Id>,
    next: &[Id],
    after: &[Statement],
) -> Option<Plan> {
    let mut inputs: Vec<Stream> = Vec::new();
    for (a, v, at) in &l.reads {
        match inputs.iter_mut().find(|s| s.array == *a) {
            Some(s) if s.cursor == *v => s.offset = s.offset.max(*at),
            Some(_) => return None,
            None => inputs.push(Stream { array: a.clone(), cursor: v.clone(), offset: *at, back: 0 }),
        }
    }
    let read = |k: usize| -> (usize, usize) {
        let (a, _, at) = &l.reads[k];
        let j = inputs.iter().position(|s| s.array == *a).unwrap_or_default();
        (j, usize::try_from(inputs[j].offset - at).unwrap_or(usize::MAX))
    };
    let mut ops: Vec<Op> = l.ops.iter().map(|o| if let Op::In(k, _) = o { let (j, b) = read(*k); Op::In(j, b) } else { o.clone() }).collect();

    if (0..l.reads.len()).any(|k| !l.sure_reads.contains(&k)) {
        return None;
    }
    let deepest = |j: usize| ops_back(&l.ops, &read, j);

    // A carried value whose exit value is a bar of an input is, on entry, that
    // input one bar further back. A chain of them resolves in as many rounds.
    let mut copies: Vec<Copy> = Vec::new();
    for _ in 0..MAX_BACK {
        for (k, slot) in l.carried.iter().enumerate() {
            let (Slot::Local(n), Op::In(j, b)) = (slot, ops[next[k]].clone()) else { continue };
            if copies.iter().any(|c| c.local == *n) {
                continue;
            }
            // Read both ways, the first passes could find two values for one bar.
            if deepest(j) > b {
                return None;
            }
            copies.push(Copy { local: n.clone(), input: j, back: b + 1 });
            for o in &mut ops {
                if *o == Op::Carried(k) {
                    *o = Op::In(j, b + 1);
                }
            }
        }
    }

    // What the outputs need, and what the next pass needs for that.
    let mut need = vec![false; ops.len()];
    let mut stack = results.clone();
    let mut kept: Vec<usize> = Vec::new();
    while let Some(i) = stack.pop() {
        if std::mem::replace(&mut need[i], true) {
            continue;
        }
        stack.extend(ops[i].operands());
        if let Op::Carried(k) = ops[i] {
            kept.push(k);
            stack.push(next[k]);
        }
    }
    kept.sort_unstable();
    // Nothing carried is no recursion: the compiler already vectorises that.
    if kept.is_empty() {
        return None;
    }
    // The kernel hands nothing on but its output and how far it got.
    let mut read_after = BTreeSet::new();
    names_read(after, &mut read_after);
    // The test that ends the loop moves its own counter once more.
    if l.facts.assigned.iter().any(|n| read_after.contains(n) && !steps.contains_key(n))
        || form.cond_step.as_ref().is_some_and(|c| read_after.contains(c))
    {
        return None;
    }

    let mut to = vec![0; ops.len()];
    let mut out = Vec::new();
    let mut used_inv: Vec<usize> = Vec::new();
    for (i, o) in ops.iter().enumerate() {
        if !need[i] {
            continue;
        }
        let o = match o {
            Op::Carried(k) => Op::Carried(kept.iter().position(|x| x == k)?),
            Op::Inv(k) => Op::Inv(used_inv.iter().position(|x| x == k).unwrap_or_else(|| {
                used_inv.push(*k);
                used_inv.len() - 1
            })),
            o => {
                // An operand is always an earlier entry, or the lowering is wrong.
                if o.operands().iter().any(|x| *x >= i) {
                    return None;
                }
                o.remap(&|x| to[x])
            }
        };
        to[i] = out.len();
        out.push(o);
    }
    for r in &mut results {
        *r = to[*r];
    }
    for o in &out {
        if let Op::In(j, b) = o {
            if *b > MAX_BACK {
                return None;
            }
            inputs[*j].back = inputs[*j].back.max(*b);
        }
    }
    for c in &copies {
        if c.back > MAX_BACK {
            return None;
        }
        inputs[c.input].back = inputs[c.input].back.max(c.back);
    }
    Some(Plan {
        at,
        guard: form.guard.clone(),
        trip: form.trip.clone(),
        warm,
        delayed,
        steps: steps.into_iter().collect(),
        inputs,
        outputs,
        invariants: used_inv.iter().map(|k| l.invariants[*k].clone()).collect(),
        carried: kept.iter().map(|k| Carried { slot: l.carried[*k].clone(), next: to[next[*k]] }).collect(),
        copies,
        ops: out,
        results,
    })
}

/// A step as nested expressions, with a value named where it is used again, is
/// one the pass leaves behind, or would make the line too long.
pub struct Step {
    /// The named values, as `(entry of ops, its expression)`.
    pub named: Vec<(Id, String)>,
    /// What to write for each entry of [`Plan::ops`].
    pub text: Vec<String>,
}

/// Spells one operation from its operands' text.
type Write<'a> = dyn Fn(&Op, &dyn Fn(Id) -> String) -> String + 'a;

pub fn nest(plan: &Plan, write: &Write) -> Step {
    const WIDTH: usize = 96;
    let mut uses = vec![0usize; plan.ops.len()];
    for i in plan.ops.iter().flat_map(Op::operands) {
        uses[i] += 1;
    }
    let mut ends = plan.carried.iter().map(|c| c.next).chain(plan.results.iter().copied()).collect::<Vec<_>>();
    ends.dedup();
    let mut step = Step { named: Vec::new(), text: Vec::with_capacity(plan.ops.len()) };
    for (i, op) in plan.ops.iter().enumerate() {
        let one = write(op, &|k| step.text[k].clone());
        if op.operands().is_empty() || (uses[i] <= 1 && !ends.contains(&i) && one.len() <= WIDTH) {
            step.text.push(one);
        } else {
            step.named.push((i, one));
            step.text.push(format!("v{i}"));
        }
    }
    step
}

impl Plan {
    /// The locals of the function the kernel's call reads or moves.
    pub fn locals(&self) -> BTreeSet<String> {
        let mut names: BTreeSet<String> = self.steps.iter().map(|(n, _)| n.clone()).collect();
        names.extend(self.inputs.iter().chain(&self.outputs).map(|s| s.cursor.clone()));
        names.extend(self.copies.iter().map(|c| c.local.clone()));
        names.extend(self.carried.iter().filter_map(|c| if let Slot::Local(n) = &c.slot { Some(n.clone()) } else { None }));
        for e in self.invariants.iter().chain([&self.trip, &self.guard]) {
            walk_expr(e, &mut |e| {
                if let Expr::Var(n) = e {
                    names.insert(n.clone());
                }
            });
        }
        names
    }

    /// The name of an input's bar `back` before the newest, in a step.
    pub fn input_name(&self, k: usize, back: usize) -> String {
        let name = &self.inputs[k].array;
        if back == 0 { name.clone() } else { format!("{name}_{back}") }
    }

    /// Per input and bar before the first pass, the local that holds it, if one
    /// does: input, bars back, local.
    pub fn before(&self) -> Vec<(usize, usize, Option<&str>)> {
        let held = |k: usize, b: usize| self.copies.iter().find(|c| (c.input, c.back) == (k, b)).map(|c| c.local.as_str());
        self.inputs.iter().enumerate().flat_map(|(k, s)| (1..=s.back).map(move |b| (k, b, held(k, b)))).collect()
    }

    /// The name of what a step finds carried.
    pub fn carried_name(&self, k: usize) -> String {
        match &self.carried[k].slot {
            Slot::Local(n) => n.clone(),
            Slot::LastOutput(o) => format!("{}_1", self.outputs[*o].array),
        }
    }
}

/// Bars below which the kernel would be slower than the loop, in halves of its
/// warm-up: half as many again as the estimated break-even. The estimate
/// was fitted on the CPU with the narrowest vectors (Apple M2: two doubles,
/// four pipes), where it is the latest.
#[must_use]
pub fn least(plan: &Plan) -> i64 {
    let chain = f64::from(chain(plan));
    // Loads and stores count too.
    let ops = plan.ops.iter().filter(|o| costs(o)).count() + plan.inputs.len() + plan.outputs.len();
    let ops = f64::from(u32::try_from(ops).unwrap_or(u32::MAX));
    let ratio = chain.max(ops / 2.0) / chain.max(ops / 4.0);
    #[allow(clippy::cast_possible_truncation)]
    let halves = (1.5 * 3.0 * ratio / (4.0 - ratio) * 2.0).ceil() as i64;
    halves
}

fn costs(op: &Op) -> bool {
    !matches!(op, Op::In(..) | Op::Carried(_) | Op::Inv(_) | Op::Const(_))
}

fn latency(op: &Op) -> u32 {
    match op {
        Op::Add(..) | Op::Sub(..) => 3,
        Op::Mul(..) | Op::Fma(..) => 4,
        Op::Div(..) => 10,
        Op::Less(..) | Op::LessEq(..) | Op::Equal(..) | Op::Select(..) | Op::Abs(_) | Op::Neg(_) => 2,
        _ => 0,
    }
}

/// The most cycles a pass must wait on the pass before it.
fn chain(plan: &Plan) -> u32 {
    let mut longest = 1;
    for k in 0..plan.carried.len() {
        // Longest path from each carried value to every exit value.
        let mut at: Vec<Option<u32>> = Vec::with_capacity(plan.ops.len());
        for op in &plan.ops {
            let here = if *op == Op::Carried(k) {
                Some(0)
            } else {
                op.operands().iter().filter_map(|i| at[*i]).max().map(|d| d + latency(op))
            };
            at.push(here);
        }
        longest = longest.max(at[plan.carried[k].next].unwrap_or(0));
    }
    longest
}
