//! Batch loops as a counted `for` over slices cut once at entry
//! (#442), rendered by Rust and C#.
//!
//! C's loops advance several indices in lockstep (`today`, `trailingIdx`,
//! `outIdx`) and test only one of them, so the compiler keeps a bounds check
//! on every access. Here each access `a[inv + v + c]`, where `v` moves by one
//! per pass and `inv` not at all, becomes window `J` at offset `d` (`_wJ[_wk +
//! d]` in Rust) over a slice of `a` cut at loop entry, inside a loop of `_wn`
//! passes, and the checks go.
//!
//! Render-time: [`plan`] reads the loop as written and returns its body with
//! those accesses re-indexed. Every statement stays, the index updates
//! included, so each variable holds C's value inside and after the loop.
//!
//! A window spans only elements that some access reaches on every pass, so
//! cutting it panics only where the loop as written would. When a window must
//! also hold elements read only on some passes, every window is cut with
//! `get`, and the loop runs as written when one does not fit.

use std::collections::BTreeMap;

use super::builtins::MathFn;
pub(crate) use super::lockstep::Names;
use super::lockstep::{as_step, bin, each_access, flatten, form, int, invariant, shifted, signed_linear, step, step_of, substitute, trailing_step, var, Facts, Reach};
use crate::ir::{BinOp, CircBuf, Expr, Statement};

/// The pass count and the pass index in the emitted code.
pub(crate) const TRIP: &str = "_wn";
pub(crate) const PASS: &str = "_wk";

pub(crate) fn window_name(j: usize) -> String {
    format!("_w{j}")
}

const MARK: &str = "\u{1}w";

pub(crate) fn marker(j: usize, d: i64) -> Expr {
    Expr::Var(format!("{MARK}{j}:{d}"))
}

/// A re-indexed access's window and offset in it; `None` for any other index.
pub(crate) fn marker_of(idx: &Expr) -> Option<(usize, i64)> {
    let Expr::Var(n) = idx else { return None };
    let (j, d) = n.strip_prefix(MARK)?.split_once(':')?;
    Some((j.parse().ok()?, d.parse().ok()?))
}

const CHUNK_MARK: &str = "\u{1}c";

/// Element `m` of the chunk a chunked loop's pass reads (Rust's
/// `chunks_exact`), named [`CHUNK`].
pub(crate) fn chunk_marker(m: i64) -> Expr {
    Expr::Var(format!("{CHUNK_MARK}{m}"))
}

/// The chunk a chunked loop's pass reads.
pub(crate) const CHUNK: &str = "_rq";

/// A re-indexed access's rendering, window name included; `None` for any
/// other index.
pub(crate) fn render_marker(idx: &Expr) -> Option<String> {
    if let Expr::Var(n) = idx {
        if let Some(m) = n.strip_prefix(CHUNK_MARK) {
            return Some(format!("{CHUNK}[{m}]"));
        }
    }
    let (j, d) = marker_of(idx)?;
    let at = if d == 0 { PASS.to_string() } else { format!("{PASS} + {d}") };
    Some(format!("{}[{at}]", window_name(j)))
}

/// What one backend's compiler gains from a window, where the two differ.
pub(crate) struct Policy {
    /// The compiler already bounds an input read at the counter's own value,
    /// so a loop of nothing else is left alone (LLVM, against an input cut to
    /// `endIdx + 1`).
    pub counter_reads_bounded: bool,
    /// A window may hold an element that no access reaches on every pass, cut
    /// only when it fits with the loop as written as the fallback.
    pub checked: bool,
    /// A branch that makes no access does not count as one that varies.
    pub scalar_branches: bool,
    /// An index may be `inv - v + c` when every such access in the loop is,
    /// with one direction.
    pub negated_index: bool,
    /// A `for( ; v >= b; v-- )` header, its last step left to [`Plan::floor`].
    pub floor: bool,
    /// A branch arm may hold a loop of its own, run as written: no access in
    /// it is re-indexed, and no array it reaches is cut `&mut`. A loop run on
    /// every pass stays refused: it dominates the pass, and windowing around it
    /// measured slower.
    pub nested_loops: bool,
    /// A branch with a loop in an arm does not vary by its condition or that
    /// arm: no select can replace it, and the arm is taken as the rare one.
    /// Not when the condition reads a stepped index: it then tests a position
    /// the window moves past, taken every few passes on a random walk (a
    /// running extreme's rescan), and windowing around that measured slower.
    pub loop_arms_cold: bool,
}

pub(crate) const RUST: Policy =
    Policy { counter_reads_bounded: true, checked: true, scalar_branches: false, negated_index: true, floor: true, nested_loops: true, loop_arms_cold: true };

pub(crate) struct Window {
    pub array: String,
    pub mutable: bool,
    /// Evaluated at loop entry, where it may read [`TRIP`].
    pub start: Expr,
    /// The window is [`TRIP`]` + extra` elements long.
    pub extra: i64,
}

pub(crate) struct Plan {
    /// When true, the loop makes exactly `trip` passes, at least one.
    pub guard: Expr,
    pub trip: Expr,
    pub windows: Vec<Window>,
    pub reverse: bool,
    /// Opens with the condition's own step, when it takes one.
    pub body: Vec<Statement>,
    /// A counter the condition decrements on every test, the failing one
    /// included.
    pub cond_step: Option<String>,
    /// When `guard` fails the loop as written may still pass, so it runs in
    /// place of that failing test's step.
    pub may_pass_unguarded: bool,
    /// Some window holds an element that no access reaches on every pass: the
    /// windows are cut only if all of them fit, and the loop as written runs
    /// otherwise. Their starts may then be below zero, so they wrap.
    pub checked: bool,
    /// `(v, b)` for a `v >= b` header: `body` leaves out the pass's closing
    /// `v -= 1`, which the last pass takes below zero at `b == 0`, so it must
    /// wrap; after the last pass `v` is `b`, as in the unwindowed countdown.
    pub floor: Option<(String, Expr)>,
}


/// `while( cond ) body`, or with `update`, the rest of
/// `for( init; cond; update ) body` once `init` has run.
pub(crate) fn plan(cond: &Expr, body: &[Statement], update: Option<&Statement>, names: &Names, policy: &Policy) -> Option<Plan> {
    let form = form(cond, names)?;
    if form.floor && !(policy.floor && update.and_then(as_step) == Some((form.counter.as_str(), -1))) {
        return None;
    }
    // The condition's own step comes first in every pass.
    let mut pass: Vec<Statement> = form.cond_step.iter().map(|c| step(c, -1)).collect();
    pass.extend(body.iter().cloned());
    pass.extend(update.cloned());
    let pass = flat(&pass, policy.nested_loops, false)?;
    if mentions_reserved(cond, &pass) {
        return None;
    }

    let mut facts = Facts::of(&pass);
    // A ring's wrap reads its storage, which a `&mut` window would lock.
    let mut rings = Vec::new();
    each_statement(&pass, &mut |s| {
        if let Statement::CircBuf(CircBuf::Next { id }) = s {
            rings.push(id.clone());
        }
    });
    for id in &rings {
        facts.bare.extend((names.ring_storage)(id));
    }
    let steps: BTreeMap<String, i64> = facts.induction().into_iter().filter(|(v, _)| (names.index)(v)).collect();
    // A counter that moves once per pass, the condition's own step included,
    // against a bound that does not move.
    if steps.get(&form.counter) != Some(&form.step) || !invariant(&form.bound, &facts) {
        return None;
    }

    let branches = variant_branches(&pass, &facts, &steps, policy);
    let an = Analysis { steps: &steps, facts: &facts, names, policy, branches, nested: nested_arrays(&pass) };
    let occs = an.occurrences(&pass);
    let (windows, reverse, assign, checked) = an.windows(&occs, &form.counter)?;
    let mut body = rewrite(&pass, &assign, &mut 0);
    hide_steps_from_loop_arms(&mut body, &steps);
    let floor = form.floor.then(|| {
        body.pop();
        (form.counter, form.bound)
    });
    Some(Plan {
        guard: form.guard,
        trip: form.trip,
        windows,
        reverse,
        body,
        cond_step: form.cond_step,
        may_pass_unguarded: form.may_pass_unguarded,
        checked,
        floor,
    })
}

fn variant_branches(pass: &[Statement], facts: &Facts, steps: &BTreeMap<String, i64>, policy: &Policy) -> bool {
    let holds_loop = |arm: &[Statement]| {
        let mut found = false;
        each_statement(arm, &mut |s| found |= is_loop(s));
        found
    };
    pass.iter().any(|statement| match statement {
        Statement::If { condition, then_body, else_body, .. } => {
            // A branch that only counts is a compare and an add either way.
            let counts = |arm: &[Statement]| arm.iter().all(|s| as_step(s).is_some_and(|(v, _)| !steps.contains_key(v)));
            if counts(then_body) && counts(else_body) {
                return false;
            }
            let mut reads_step = false;
            crate::streaming::walk_expr(condition, &mut |e| reads_step |= matches!(e, Expr::Var(n) if steps.contains_key(n)));
            if policy.loop_arms_cold && !reads_step && (holds_loop(then_body) || holds_loop(else_body)) {
                return [then_body, else_body].iter().any(|arm| !holds_loop(arm) && variant_branches(arm, facts, steps, policy));
            }
            let mut accesses_array = false;
            each_access(statement, &mut |_, _, _| accesses_array = true);
            (!policy.scalar_branches && !invariant(condition, facts))
                || accesses_array
                || variant_branches(then_body, facts, steps, policy)
                || variant_branches(else_body, facts, steps, policy)
        }
        _ => false,
    })
}

/// Passes per trip of a loop over windows that carries no scalar, or `None`
/// for one. Values rest on the copies keeping pass order
/// ([`super::lockstep::unrollable`]); the rest is when four pay: every element
/// a lane at the counter, no index read as a value, every call one the JIT
/// compiles in the loop, and each array the pass stores to reached through
/// one lane, since a store a later pass loads paces the loop as a carried
/// scalar would.
pub(crate) fn unroll_width(pass: &[&Statement], steps: &BTreeMap<String, i64>) -> Option<usize> {
    use std::collections::BTreeSet;
    fn stores(list: &[Statement], out: &mut BTreeSet<String>) {
        for s in list {
            match s {
                Statement::Assign { target: Expr::ArrayAccess(a, _), .. } => {
                    out.insert(a.clone());
                }
                Statement::If { then_body, else_body, .. } => {
                    stores(then_body, out);
                    stores(else_body, out);
                }
                _ => {}
            }
        }
    }
    let mut ok = true;
    let mut offsets: BTreeMap<String, BTreeSet<(usize, i64)>> = BTreeMap::new();
    let mut written = BTreeSet::new();
    for s in pass {
        ok &= !as_step(s).is_some_and(|(v, _)| steps.contains_key(v));
        each_access(s, &mut |array, idx, _| match marker_of(idx) {
            Some(m) => {
                offsets.entry(array.to_string()).or_default().insert(m);
            }
            None => ok = false,
        });
        crate::streaming::walk_stmt_exprs(s, &mut |top| crate::streaming::walk_expr(top, &mut |e| ok &= !matches!(e, Expr::Var(n) if steps.contains_key(n))));
        stores(std::slice::from_ref(*s), &mut written);
    }
    ok &= written.iter().all(|a| offsets.get(a).is_none_or(|l| l.len() == 1));
    let inline = |m: MathFn| matches!(m, MathFn::Sqrt | MathFn::Abs | MathFn::Max | MathFn::Min | MathFn::Floor | MathFn::Ceil);
    super::lockstep::unrollable(pass, &inline).filter(|_| ok).map(|_| 4)
}

// ---------------------------------------------------------------------------
// The header
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// What a pass does
// ---------------------------------------------------------------------------

/// A pass with no exit but the condition, its blocks inlined and its short
/// countdowns unrolled; `None` for any other. With `nested`, any other loop
/// in a branch arm that cannot return stays whole, and nothing in it is ever
/// re-indexed.
fn flat(body: &[Statement], nested: bool, in_arm: bool) -> Option<Vec<Statement>> {
    let whole = nested && in_arm;
    let returns = |s: &Statement| {
        let mut found = false;
        each_statement(std::slice::from_ref(s), &mut |x| found |= matches!(x, Statement::Return { .. }));
        found
    };
    let mut out = Vec::new();
    for s in body {
        match s {
            Statement::Assign { .. }
            | Statement::Expr(_)
            | Statement::CircBuf(CircBuf::Next { .. })
            | Statement::Comment(_)
            | Statement::UnrollHint { .. } => out.push(s.clone()),
            Statement::Block { body } => out.extend(flat(body, nested, in_arm)?),
            Statement::If { condition, then_body, else_body, cond_comments } => out.push(Statement::If {
                condition: condition.clone(),
                then_body: flat(then_body, nested, true)?,
                else_body: flat(else_body, nested, true)?,
                cond_comments: cond_comments.clone(),
            }),
            Statement::ForC { init, condition, update, body } => match unrolled(init, condition, update, body) {
                Some(copies) => out.extend(copies),
                None if whole && !returns(s) => out.push(s.clone()),
                None => return None,
            },
            Statement::While { .. } | Statement::DoWhile { .. } | Statement::For { .. } if whole && !returns(s) => out.push(s.clone()),
            _ => return None,
        }
    }
    Some(out)
}

/// Opens each outermost arm that runs a loop with `TA_OPAQUE` of the stepped
/// indices it reads. Seen through, they let LLVM compute that loop's trip
/// count at the head of every pass, taken or not: where it vectorizes the loop
/// (aarch64), a chain of flag-setting ops per bar that outlasts the pass.
fn hide_steps_from_loop_arms(body: &mut [Statement], steps: &BTreeMap<String, i64>) {
    for s in body {
        let Statement::If { then_body, else_body, .. } = s else { continue };
        for arm in [then_body, else_body] {
            if !arm.iter().any(is_loop) {
                hide_steps_from_loop_arms(arm, steps);
                continue;
            }
            let mut read = std::collections::BTreeSet::new();
            for x in arm.iter() {
                crate::streaming::walk_stmt_exprs(x, &mut |top| {
                    crate::streaming::walk_expr(top, &mut |e| {
                        if let Expr::Var(n) = e {
                            if steps.contains_key(n) {
                                read.insert(n.clone());
                            }
                        }
                    });
                });
            }
            if !read.is_empty() {
                arm.insert(0, Statement::Expr(Expr::FuncCall(super::stmt_walk::OPAQUE.into(), read.into_iter().map(Expr::Var).collect())));
            }
        }
    }
}

fn is_loop(s: &Statement) -> bool {
    matches!(s, Statement::While { .. } | Statement::DoWhile { .. } | Statement::For { .. } | Statement::ForC { .. })
}

/// Every statement in `list`, those nested in it included.
fn each_statement(list: &[Statement], f: &mut dyn FnMut(&Statement)) {
    for s in list {
        f(s);
        match s {
            Statement::If { then_body, else_body, .. } => {
                each_statement(then_body, f);
                each_statement(else_body, f);
            }
            Statement::While { body, .. } | Statement::DoWhile { body, .. } | Statement::For { body, .. } | Statement::Block { body } => {
                each_statement(body, f);
            }
            Statement::ForC { init, update, body, .. } => {
                each_statement(std::slice::from_ref(init), f);
                each_statement(std::slice::from_ref(update), f);
                each_statement(body, f);
            }
            Statement::Switch { cases, default, .. } => {
                for (_, b) in cases {
                    each_statement(b, f);
                }
                each_statement(default, f);
            }
            _ => {}
        }
    }
}

/// Arrays some nested loop reaches: one cut `&mut` would lock them.
fn nested_arrays(pass: &[Statement]) -> std::collections::BTreeSet<String> {
    let mut out = std::collections::BTreeSet::new();
    each_statement(pass, &mut |s| {
        if is_loop(s) {
            crate::streaming::walk_stmt_exprs(s, &mut |top| {
                crate::streaming::walk_expr(top, &mut |e| {
                    if let Expr::ArrayAccess(a, _) = e {
                        out.insert(a.clone());
                    }
                });
            });
        }
    });
    out
}

/// `for( v = a; v >= b; v-- ) body`, literal `a` and `b` a few apart and a
/// body that leaves `v` alone, as one copy of the body per value, then
/// `v = b`: where the Rust countdown leaves `v`.
fn unrolled(init: &Statement, cond: &Expr, update: &Statement, body: &[Statement]) -> Option<Vec<Statement>> {
    const MAX_PASSES: i64 = 8;
    let Statement::Assign { target: Expr::Var(v), value: Expr::IntLiteral(a), compound: false } = init else {
        return None;
    };
    let Expr::BinOp(lhs, BinOp::GreaterEq, rhs) = cond else { return None };
    let (Expr::Var(tested), Expr::IntLiteral(b)) = (lhs.as_ref(), rhs.as_ref()) else { return None };
    let body = flat(body, false, false)?;
    if tested != v || as_step(update) != Some((v.as_str(), -1)) || a < b || a - b >= MAX_PASSES || Facts::of(&body).assigned.contains(v) {
        return None;
    }
    let mut out = Vec::new();
    for k in (*b..=*a).rev() {
        out.extend(body.iter().map(|s| substitute_stmt(s, v, &int(k))));
    }
    out.push(Statement::Assign { target: var(v), value: int(*b), compound: false });
    Some(out)
}

fn substitute_stmt(s: &Statement, v: &str, with: &Expr) -> Statement {
    let sub = |e: &Expr| substitute(e, v, with);
    let all = |b: &[Statement]| b.iter().map(|x| substitute_stmt(x, v, with)).collect();
    match s {
        Statement::Assign { target, value, compound } => {
            Statement::Assign { target: sub(target), value: sub(value), compound: *compound }
        }
        Statement::Expr(e) => Statement::Expr(sub(e)),
        Statement::If { condition, then_body, else_body, cond_comments } => Statement::If {
            condition: sub(condition),
            then_body: all(then_body),
            else_body: all(else_body),
            cond_comments: cond_comments.clone(),
        },
        other => other.clone(),
    }
}

/// A body naming one of the emitted names would read ours.
fn mentions_reserved(cond: &Expr, body: &[Statement]) -> bool {
    let emitted = |n: &str| {
        n == TRIP || n == PASS || n.strip_prefix("_w").is_some_and(|j| !j.is_empty() && j.bytes().all(|b| b.is_ascii_digit()))
    };
    let mut found = false;
    let mut check = |e: &Expr| {
        crate::streaming::walk_expr(e, &mut |x| {
            if let Expr::Var(n) | Expr::ArrayAccess(n, _) | Expr::PointerDeref(n) = x {
                found |= emitted(n);
            }
        });
    };
    check(cond);
    for s in body {
        crate::streaming::walk_stmt_exprs(s, &mut check);
    }
    found
}


// ---------------------------------------------------------------------------
// Accesses
// ---------------------------------------------------------------------------

/// An access `array[inv ± var + c]`, less `c`: what a window is cut by.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Debug)]
struct Group {
    array: String,
    var: String,
    negated: bool,
    /// The invariant terms with their signs, sorted, as `Debug` text.
    inv: Vec<String>,
}

struct Occ {
    array: String,
    /// The index as written, less any `v++`.
    index: Expr,
    /// Its group, and `c` plus (minus, negated) the variable's steps so far in
    /// the pass: the element it reaches, relative to the pass.
    elem: Option<(Group, i64)>,
    /// The variable's steps so far in the pass.
    offset: i64,
    /// Made on every pass: [`Reach::Every`].
    every: bool,
}

struct Analysis<'a> {
    steps: &'a BTreeMap<String, i64>,
    facts: &'a Facts,
    names: &'a Names<'a>,
    policy: &'a Policy,
    branches: bool,
    nested: std::collections::BTreeSet<String>,
}

impl Analysis<'_> {
    /// Which way the group's element moves per pass.
    fn dir(&self, g: &Group) -> i64 {
        if g.negated { -self.steps[&g.var] } else { self.steps[&g.var] }
    }

    /// Every element access, in the order [`rewrite`] meets them.
    fn occurrences(&self, pass: &[Statement]) -> Vec<Occ> {
        let mut out = Vec::new();
        let mut off: BTreeMap<String, i64> = BTreeMap::new();
        for s in pass {
            each_access(s, &mut |array, idx, reach| {
                let index = match idx {
                    Expr::PostIncrement(v) => v.as_ref().clone(),
                    other => other.clone(),
                };
                let usable = reach != Reach::Arm
                    && !array.contains('.')
                    && (self.names.sliceable)(array)
                    && !self.facts.assigned.contains(array)
                    && !self.facts.bare.contains(array);
                let lin = if usable { signed_linear(&index, self.steps, self.facts) } else { None };
                let offset = lin.as_ref().map_or(0, |(v, _, _, _)| off.get(v).copied().unwrap_or(0));
                let elem = lin.map(|(var, negated, inv, c)| {
                    let e = if negated { c - offset } else { c + offset };
                    (Group { array: array.to_string(), var, negated, inv }, e)
                });
                out.push(Occ { array: array.to_string(), index, elem, offset, every: reach == Reach::Every });
            });
            if let Some((v, d)) = step_of(s) {
                *off.entry(v.to_string()).or_default() += d;
            }
        }
        let kinds: std::collections::BTreeSet<(bool, i64)> = out.iter().filter_map(|o| o.elem.as_ref()).map(|(g, _)| (g.negated, self.dir(g))).collect();
        let negated_only = self.policy.negated_index && kinds.len() == 1 && kinds.iter().all(|k| k.0);
        if !negated_only {
            for o in &mut out {
                if o.elem.as_ref().is_some_and(|(g, _)| g.negated) {
                    o.elem = None;
                }
            }
        }
        out
    }

    /// The windows, the direction, per access its window and offset in it, and
    /// whether the windows are cut only when they fit. `None` when no window
    /// would lift a check.
    #[allow(clippy::type_complexity)]
    fn windows(&self, occs: &[Occ], counter: &str) -> Option<(Vec<Window>, bool, Vec<Option<(usize, i64)>>, bool)> {
        // Inputs of one length share their extents: an element one of them
        // reaches on every pass is in bounds in all of them.
        let pooled = |g: &Group| {
            let array = if (self.names.same_len)(&g.array) { String::new() } else { g.array.clone() };
            Group { array, ..g.clone() }
        };
        let extent = |every_only: bool| {
            let mut span: BTreeMap<Group, (i64, i64)> = BTreeMap::new();
            for (g, e) in occs.iter().filter(|o| o.every || !every_only).filter_map(|o| o.elem.as_ref()) {
                let s = span.entry(pooled(g)).or_insert((*e, *e));
                s.0 = s.0.min(*e);
                s.1 = s.1.max(*e);
            }
            span
        };
        let (mut sure, mut all) = (extent(true), extent(false));
        let led = if sure.is_empty() { &all } else { &sure };
        let dir = if led.keys().any(|g| self.dir(g) > 0) { 1 } else { -1 };
        sure.retain(|g, _| self.dir(g) == dir);
        all.retain(|g, _| self.dir(g) == dir);
        let fits = |span: &BTreeMap<Group, (i64, i64)>, o: &Occ| {
            o.elem.clone().filter(|(g, e)| span.get(&pooled(g)).is_some_and(|(lo, hi)| lo <= e && e <= hi))
        };

        // Each array's own extent within its pool's.
        let own_in = |span: &BTreeMap<Group, (i64, i64)>| {
            let mut own: BTreeMap<Group, (i64, i64)> = BTreeMap::new();
            for (g, e) in occs.iter().filter_map(|o| fits(span, o)) {
                let s = own.entry(g).or_insert((e, e));
                s.0 = s.0.min(e);
                s.1 = s.1.max(e);
            }
            // An array stored to takes one mutable window, holding every access.
            for a in &self.facts.written {
                let groups = own.keys().filter(|g| &g.array == a).count();
                if groups > 1 || self.nested.contains(a) || occs.iter().any(|o| &o.array == a && fits(span, o).is_none()) {
                    own.retain(|g, _| &g.array != a);
                }
            }
            own
        };
        let narrow = own_in(&sure);
        let wide = own_in(&all);
        let (mut span, mut own) = (sure, narrow);
        let checked = wide != own;
        if checked {
            if !self.policy.checked {
                return None;
            }
            (span, own) = (all, wide);
        }
        // An input read at the counter's own value is usually bounded already,
        // and windowing a loop of nothing else measured slower. In a body that
        // branches, so does one read at a fixed step behind the counter.
        let free = |g: &Group| {
            if !self.policy.counter_reads_bounded {
                return false;
            }
            let (lo, hi) = own[g];
            let reach = if self.branches { lo <= 0 && hi <= 0 } else { (lo, hi) == (0, 0) };
            (self.names.same_len)(&g.array) && g.var == counter && !g.negated && g.inv.is_empty() && reach
        };
        if own.keys().all(free) {
            return None;
        }
        // A body with varying branches is windowed only for reads some passes skip: for
        // every-pass reads alone, LLVM re-forms the branch once their checks go,
        // which measured slower.
        if self.branches && !checked {
            return None;
        }

        let order: Vec<&Group> = own.keys().collect();
        let mut windows = Vec::new();
        for g in &order {
            let (lo_own, hi_own) = own[*g];
            let key = pooled(g);
            let lo = span[&key].0;
            // An access reaching the pool's lowest element, on every pass unless
            // the windows are checked: the window starts a fixed step above what
            // it computes.
            let rep = occs
                .iter()
                .find(|o| (o.every || checked) && o.elem.as_ref().is_some_and(|(x, e)| pooled(x) == key && *e == lo))?;
            let at = if dir > 0 {
                shifted(&g.var, rep.offset)
            } else if self.steps[&g.var] < 0 {
                // The last pass, where a descending index is lowest: never below
                // a value the variable takes.
                match rep.offset + 1 {
                    0 => bin(var(&g.var), BinOp::Sub, var(TRIP)),
                    k => bin(var(&g.var), BinOp::Sub, bin(var(TRIP), BinOp::Sub, int(k))),
                }
            } else {
                // The last pass, where an ascending variable is highest: never
                // above a value it takes.
                bin(var(&g.var), BinOp::Add, shifted(TRIP, rep.offset - 1))
            };
            let first = substitute(&rep.index, &g.var, &at);
            // A checked start may come from an access the loop never makes, so
            // it must not be able to fault on its own: sums and differences of
            // names and literals only, which wrap.
            if checked && !wraps(&first) {
                return None;
            }
            windows.push(Window {
                array: g.array.clone(),
                mutable: self.facts.written.contains(&g.array),
                start: if lo_own == lo { first } else { bin(first, BinOp::Add, int(lo_own - lo)) },
                extra: hi_own - lo_own,
            });
        }
        let assign = occs
            .iter()
            .map(|o| {
                let (g, e) = fits(&span, o)?;
                let j = order.iter().position(|x| **x == g)?;
                Some((j, e - own[&g].0))
            })
            .collect();
        Some((windows, dir < 0, assign, checked))
    }
}

/// `pass` with each access `assign` places re-indexed into its window.
/// `next` counts the accesses already placed.
fn rewrite(pass: &[Statement], assign: &[Option<(usize, i64)>], next: &mut usize) -> Vec<Statement> {
    let mut out = Vec::new();
    for s in pass {
        if let Statement::If { condition, then_body, else_body, cond_comments } = s {
            let head = Statement::Expr(condition.clone());
            let Statement::Expr(condition) = rewrite(std::slice::from_ref(&head), assign, next).remove(0) else {
                unreachable!()
            };
            let then_body = rewrite(then_body, assign, next);
            let else_body = rewrite(else_body, assign, next);
            out.push(Statement::If { condition, then_body, else_body, cond_comments: cond_comments.clone() });
            continue;
        }
        let mapped = map_accesses(s, &mut |e| {
            let Expr::ArrayAccess(a, i) = e else { return e };
            let m = assign[*next].map(|(j, d)| marker(j, d));
            *next += 1;
            Expr::ArrayAccess(a, Box::new(m.unwrap_or(*i)))
        });
        // A `v++` whose access now reads a window leaves its step behind.
        let split = trailing_step(s).filter(|v| !mentions_post_increment(&mapped, v));
        out.push(mapped);
        if let Some(v) = split {
            out.push(step(v, 1));
        }
    }
    out
}


/// `s` with every element access passed through `f`, in [`each_access`]'s
/// order.
fn map_accesses(s: &Statement, f: &mut dyn FnMut(Expr) -> Expr) -> Statement {
    fn go(expr: &Expr, map: &mut dyn FnMut(Expr) -> Expr) -> Expr {
        let bx = Box::new;
        match expr {
            Expr::ArrayAccess(array, idx) => {
                let idx = go(idx, map);
                map(Expr::ArrayAccess(array.clone(), bx(idx)))
            }
            Expr::BinOp(lhs, op, rhs) => {
                let lhs = go(lhs, map);
                Expr::BinOp(bx(lhs), op.clone(), bx(go(rhs, map)))
            }
            Expr::Ternary(cond, then, other) => {
                let cond = go(cond, map);
                let then = go(then, map);
                Expr::Ternary(bx(cond), bx(then), bx(go(other, map)))
            }
            Expr::FuncCall(name, args) => Expr::FuncCall(name.clone(), args.iter().map(|arg| go(arg, map)).collect()),
            Expr::Cast(ty, inner) => Expr::Cast(ty.clone(), bx(go(inner, map))),
            Expr::Not(inner) => Expr::Not(bx(go(inner, map))),
            Expr::BitwiseNot(inner) => Expr::BitwiseNot(bx(go(inner, map))),
            Expr::Neg(inner) => Expr::Neg(bx(go(inner, map))),
            Expr::AddressOf(inner) => Expr::AddressOf(bx(go(inner, map))),
            Expr::PostIncrement(inner) => Expr::PostIncrement(bx(go(inner, map))),
            Expr::PostDecrement(inner) => Expr::PostDecrement(bx(go(inner, map))),
            Expr::PreIncrement(inner) => Expr::PreIncrement(bx(go(inner, map))),
            Expr::PreDecrement(inner) => Expr::PreDecrement(bx(go(inner, map))),
            Expr::Literal(_) | Expr::IntLiteral(_) | Expr::Var(_) | Expr::PointerDeref(_) => expr.clone(),
        }
    }
    match s {
        Statement::Assign { target, value, compound } => {
            let value = go(value, f);
            Statement::Assign { target: go(target, f), value, compound: *compound }
        }
        Statement::Expr(e) => Statement::Expr(go(e, f)),
        Statement::If { condition, then_body, else_body, cond_comments } => {
            let condition = go(condition, f);
            let then_body = then_body.iter().map(|x| map_accesses(x, f)).collect();
            let else_body = else_body.iter().map(|x| map_accesses(x, f)).collect();
            Statement::If { condition, then_body, else_body, cond_comments: cond_comments.clone() }
        }
        other => other.clone(),
    }
}

fn mentions_post_increment(s: &Statement, v: &str) -> bool {
    let mut found = false;
    if let Statement::Assign { target, value, .. } = s {
        for e in [target, value] {
            crate::streaming::walk_expr(e, &mut |x| {
                found |= matches!(x, Expr::PostIncrement(i) if matches!(i.as_ref(), Expr::Var(n) if n == v));
            });
        }
    }
    found
}

fn wraps(e: &Expr) -> bool {
    let mut terms = Vec::new();
    flatten(e, true, &mut terms);
    terms.iter().all(|(t, _)| match t {
        Expr::IntLiteral(_) | Expr::Var(_) | Expr::PointerDeref(_) => true,
        Expr::Cast(_, inner) => matches!(inner.as_ref(), Expr::Var(_) | Expr::PointerDeref(_)),
        _ => false,
    })
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::ir::VarType;

    fn v(n: &str) -> Expr {
        var(n)
    }
    fn at(a: &str, i: Expr) -> Expr {
        Expr::ArrayAccess(a.into(), Box::new(i))
    }
    fn set(t: Expr, x: Expr) -> Statement {
        Statement::Assign { target: t, value: x, compound: false }
    }
    fn inc(n: &str) -> Statement {
        step(n, 1)
    }
    fn dec(n: &str) -> Statement {
        step(n, -1)
    }
    fn plus(l: Expr, r: Expr) -> Expr {
        bin(l, BinOp::Add, r)
    }

    /// `i`, `j`, `k`, `n`, `e`, `b` are `usize`; `in`, `in2` inputs of one
    /// length; `out` an output; `ring` the storage of ring `r`.
    fn run_full(cond: &Expr, body: &[Statement], update: Option<&Statement>, same_len: bool) -> Option<Plan> {
        run_under(cond, body, update, same_len, &RUST)
    }
    fn run_under(cond: &Expr, body: &[Statement], update: Option<&Statement>, same_len: bool, policy: &Policy) -> Option<Plan> {
        let index = |n: &str| ["i", "j", "k", "n", "e", "b"].contains(&n);
        let usize_expr = |x: &Expr| {
            matches!(x, Expr::IntLiteral(_) | Expr::PointerDeref(_) | Expr::FuncCall(..))
                || matches!(x, Expr::Var(n) if index(n))
        };
        let castable = |x: &Expr| matches!(x, Expr::Var(n) if n == "p");
        let sliceable = |_: &str| true;
        let pool = |a: &str| same_len && (a == "in" || a == "in2");
        let ring = |id: &str| (id == "r").then(|| "ring".to_string());
        let names = Names {
            index: &index,
            usize_expr: &usize_expr,
            castable: &castable,
            sliceable: &sliceable,
            same_len: &pool,
            ring_storage: &ring,
        };
        plan(cond, body, update, &names, policy)
    }
    fn run_with(cond: &Expr, body: &[Statement], same_len: bool) -> Option<Plan> {
        run_full(cond, body, None, same_len)
    }
    fn run(cond: &Expr, body: &[Statement]) -> Option<Plan> {
        run_with(cond, body, false)
    }
    fn text(e: &Expr) -> String {
        format!("{e:?}")
    }
    /// Each rewritten access as `array[rendering]`, in order.
    fn accesses(p: &Plan) -> Vec<String> {
        let mut out = Vec::new();
        for s in &p.body {
            each_access(s, &mut |a, i, _| out.push(format!("{a}[{}]", render_marker(i).unwrap_or_else(|| text(i)))));
        }
        out
    }

    #[test]
    fn a_lockstep_loop_reads_and_writes_through_windows() {
        // while( i <= e ) { s += in[i]; out[k] = in[j]; i++; j++; k++; }
        let body = [
            Statement::Assign { target: v("s"), value: plus(v("s"), at("in", v("i"))), compound: true },
            set(at("out", v("k")), at("in", v("j"))),
            inc("i"),
            inc("j"),
            inc("k"),
        ];
        let p = run(&bin(v("i"), BinOp::LessEq, v("e")), &body).expect("windowed");
        assert_eq!(text(&p.trip), text(&plus(bin(v("e"), BinOp::Sub, v("i")), int(1))));
        assert!(!p.reverse);
        let cut: Vec<(String, bool, String)> = p.windows.iter().map(|w| (w.array.clone(), w.mutable, text(&w.start))).collect();
        assert_eq!(
            cut,
            vec![
                ("in".into(), false, text(&v("i"))),
                ("in".into(), false, text(&v("j"))),
                ("out".into(), true, text(&v("k"))),
            ]
        );
        assert_eq!(accesses(&p), ["in[_w0[_wk]]", "in[_w1[_wk]]", "out[_w2[_wk]]"]);
        // The updates stay: each variable still holds C's value.
        assert_eq!(p.body.len(), body.len());
    }

    #[test]
    fn an_invariant_scalar_branch_keeps_the_every_pass_windows() {
        let body = [
            set(v("x"), at("in", v("i"))),
            branch(bin(v("p"), BinOp::Eq, int(1)), vec![set(v("y"), v("x"))], vec![set(v("y"), plus(v("x"), v("y")))]),
            set(at("out", v("k")), v("y")),
            inc("i"), inc("k"),
        ];
        let cond = bin(v("i"), BinOp::Less, v("e"));
        let p = run(&cond, &body).expect("invariant scalar branch");
        assert!(!p.checked);
        assert_eq!(accesses(&p), ["in[_w0[_wk]]", "out[_w1[_wk]]"]);
        assert_eq!(p.body.len(), body.len());

        let mut changed = body.to_vec();
        changed.push(inc("p"));
        assert!(run(&cond, &changed).is_none());
        let mut escaped = body.to_vec();
        escaped.push(Statement::Expr(Expr::FuncCall("f".into(), vec![Expr::AddressOf(Box::new(v("p")))])));
        assert!(run(&cond, &escaped).is_none());
    }

    #[test]
    fn an_invariant_outer_branch_does_not_hide_a_varying_inner_one() {
        let body = [
            set(v("x"), at("in", v("i"))),
            branch(v("p"), vec![branch(v("x"), vec![set(v("y"), v("x"))], vec![])], vec![]),
            set(at("out", v("k")), v("y")),
            inc("i"), inc("k"),
        ];
        assert!(run(&bin(v("i"), BinOp::Less, v("e")), &body).is_none());
    }

    #[test]
    fn an_i32_bound_counts_through_its_cast_and_a_base_steps_beside_it() {
        // while( j < p ) { s += in[b]; s += in[b+3]; b++; j++; }, p an i32
        let body = [
            Statement::Assign { target: v("s"), value: plus(v("s"), at("in", v("b"))), compound: true },
            Statement::Assign { target: v("s"), value: plus(v("s"), at("in", plus(v("b"), int(3)))), compound: true },
            inc("b"),
            inc("j"),
        ];
        let p = run(&bin(v("j"), BinOp::Less, v("p")), &body).expect("windowed");
        assert_eq!(text(&p.trip), text(&bin(Expr::Cast(VarType::Index, Box::new(v("p"))), BinOp::Sub, v("j"))));
        let cut: Vec<(String, String, i64)> = p.windows.iter().map(|w| (w.array.clone(), text(&w.start), w.extra)).collect();
        assert_eq!(cut, vec![("in".into(), text(&v("b")), 3)]);
        assert_eq!(accesses(&p), ["in[_w0[_wk]]", "in[_w0[_wk + 3]]"]);
        // A bound that is neither a usize nor a castable i32 stays as written.
        assert!(run(&bin(v("j"), BinOp::Less, v("q")), &body).is_none());
    }

    #[test]
    fn an_access_after_its_step_starts_one_later() {
        // while( i < e ) { i++; x = in[i]; }
        let body = [inc("i"), set(v("x"), at("in", v("i")))];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("windowed");
        assert_eq!(text(&p.windows[0].start), text(&plus(v("i"), int(1))));
    }

    #[test]
    fn a_for_update_is_the_last_statement_of_every_pass() {
        // for( ; i < e; i++ ) { out[k] = in[i]; k++; }
        let body = [set(at("out", v("k")), at("in", v("i"))), inc("k")];
        let p = run_full(&bin(v("i"), BinOp::Less, v("e")), &body, Some(&inc("i")), false).expect("windowed");
        assert_eq!(p.body.len(), 3);
        assert_eq!(format!("{:?}", p.body[2]), format!("{:?}", inc("i")));
    }

    #[test]
    fn a_descending_read_before_its_step_starts_at_the_last_value() {
        // while( i > b ) { x = in[i]; i--; }: reads i0 down to b + 1.
        let body = [set(v("x"), at("in", v("i"))), set(at("out", v("i")), v("x")), dec("i")];
        let p = run(&bin(v("i"), BinOp::Greater, v("b")), &body).expect("windowed");
        let last = bin(v("i"), BinOp::Sub, bin(v(TRIP), BinOp::Sub, int(1)));
        assert!(p.windows.iter().all(|w| text(&w.start) == text(&last)), "{:?}", p.windows.iter().map(|w| text(&w.start)).collect::<Vec<_>>());
    }

    #[test]
    fn a_descending_loop_cuts_from_its_last_pass() {
        // while( i > b ) { i--; x = in[i]; out[i - b] = x; }
        let body = [dec("i"), set(v("x"), at("in", v("i"))), set(at("out", bin(v("i"), BinOp::Sub, v("b"))), v("x"))];
        let p = run(&bin(v("i"), BinOp::Greater, v("b")), &body).expect("windowed");
        assert!(p.reverse);
        assert_eq!(text(&p.trip), text(&bin(v("i"), BinOp::Sub, v("b"))));
        // `i` is `i0 - 1 - pass` at both reads; its last value is `i0 - _wn`.
        let last = bin(v("i"), BinOp::Sub, v(TRIP));
        assert_eq!(text(&p.windows[0].start), text(&last));
        assert_eq!(text(&p.windows[1].start), text(&bin(last, BinOp::Sub, v("b"))));
    }

    #[test]
    fn an_index_negating_its_variable_runs_its_window_the_other_way() {
        // while( i < p ) { s += in[b - i]; i++; }: reads b - i0 down to b - i0 - _wn + 1.
        let sum = |i: Expr| Statement::Assign { target: v("s"), value: plus(v("s"), at("in", i)), compound: true };
        let up = [sum(bin(v("b"), BinOp::Sub, v("i"))), inc("i")];
        let p = run_with(&bin(v("i"), BinOp::Less, v("p")), &up, true).expect("windowed");
        assert!(p.reverse);
        let last = plus(v("i"), bin(v(TRIP), BinOp::Sub, int(1)));
        assert_eq!((text(&p.windows[0].start), p.windows[0].extra), (text(&bin(v("b"), BinOp::Sub, last)), 0));
        assert_eq!(accesses(&p), ["in[_w0[_wk]]"]);
        // for( i = n; i-- != 0; ) { x = in[b - i]; s += i * x; }: reads b - n + 1 up to b.
        let down = [set(v("x"), at("in", bin(v("b"), BinOp::Sub, v("i")))), Statement::Assign { target: v("s"), value: bin(v("i"), BinOp::Mul, v("x")), compound: true }];
        let p = run(&bin(Expr::PostDecrement(Box::new(v("i"))), BinOp::NotEq, int(0)), &down).expect("windowed");
        assert!(!p.reverse);
        assert_eq!(text(&p.windows[0].start), text(&bin(v("b"), BinOp::Sub, bin(v("i"), BinOp::Sub, int(1)))));
        assert_eq!(accesses(&p), ["in[_w0[_wk]]"]);
    }

    #[test]
    fn a_negated_index_beside_another_kind_keeps_its_check() {
        let lt = bin(v("i"), BinOp::Less, v("p"));
        let back = |n: &str| at("in", bin(v("b"), BinOp::Sub, v(n)));
        // while( i < p ) { s += in[b - i]; out[i] = s; i++; }: the output still windows.
        let mixed = [Statement::Assign { target: v("s"), value: plus(v("s"), back("i")), compound: true }, set(at("out", v("i")), v("s")), inc("i")];
        let a = accesses(&run(&lt, &mixed).expect("out windows"));
        assert!(a[0].starts_with("in[BinOp") && a[1] == "out[_w0[_wk]]", "{a:?}");
        // in[b - i] and in[b - j] move opposite ways.
        let apart = [set(v("x"), back("i")), set(v("y"), back("j")), inc("i"), dec("j")];
        assert!(run(&lt, &apart).is_none());
        // Policies that do not take a negated index leave it as written.
        let off = Policy { negated_index: false, ..RUST };
        let alone = [Statement::Assign { target: v("s"), value: plus(v("s"), back("i")), compound: true }, inc("i")];
        assert!(run_under(&lt, &alone, None, false, &RUST).is_some());
        assert!(run_under(&lt, &alone, None, false, &off).is_none());
    }

    #[test]
    fn a_countdown_to_its_bound_windows_without_its_last_step() {
        // for( ; i >= 1; i-- ) { if( in[b - i] < c ) m++; }: reads b - i0 up to b - 1.
        let count = [branch(bin(at("in", bin(v("b"), BinOp::Sub, v("i"))), BinOp::Less, v("c")), vec![inc("m")], vec![])];
        let ge = |b: Expr| bin(v("i"), BinOp::GreaterEq, b);
        let p = run_full(&ge(int(1)), &count, Some(&dec("i")), false).expect("windowed");
        assert!(!p.reverse && !p.checked);
        assert_eq!((text(&p.trip), text(&p.windows[0].start)), (text(&v("i")), text(&bin(v("b"), BinOp::Sub, v("i")))));
        assert_eq!(p.floor.as_ref().map(|(c, b)| (c.as_str(), text(b))), Some(("i", text(&int(1)))));
        assert_eq!(p.body.len(), 1);
        assert_eq!(accesses(&p), ["in[_w0[_wk]]"]);
        assert_eq!(text(&run_full(&ge(int(0)), &count, Some(&dec("i")), false).expect("windowed").trip), text(&plus(v("i"), int(1))));
        let trip = text(&run_full(&ge(v("e")), &count, Some(&dec("i")), false).expect("windowed").trip);
        assert_eq!(trip, text(&plus(bin(v("i"), BinOp::Sub, v("e")), int(1))));
    }

    #[test]
    fn a_countdown_to_its_bound_keeps_its_loop_otherwise() {
        let ge = bin(v("i"), BinOp::GreaterEq, int(1));
        let back = at("in", bin(v("b"), BinOp::Sub, v("i")));
        let count = [branch(bin(back.clone(), BinOp::Less, v("c")), vec![inc("m")], vec![])];
        // Its step in the body, not the update, would leave the last pass's
        // step in `body`.
        assert!(run_full(&ge, &[count[0].clone(), dec("i")], None, false).is_none());
        let off = Policy { floor: false, ..RUST };
        assert!(run_under(&ge, &count, Some(&dec("i")), false, &RUST).is_some());
        assert!(run_under(&ge, &count, Some(&dec("i")), false, &off).is_none());
        // A branch that stores, not counts, still varies.
        let store = [branch(bin(back, BinOp::Less, v("c")), vec![set(v("m"), v("c"))], vec![])];
        assert!(run_full(&ge, &store, Some(&dec("i")), false).is_none());
    }

    #[test]
    fn offsets_of_one_group_share_a_window() {
        // while( i < e ) { out[i] = in[i + 1] - in[i - 1]; i++; }
        let body = [
            set(at("out", v("i")), bin(at("in", plus(v("i"), int(1))), BinOp::Sub, at("in", bin(v("i"), BinOp::Sub, int(1))))),
            inc("i"),
        ];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("windowed");
        let w = p.windows.iter().find(|w| w.array == "in").expect("input window");
        assert_eq!((text(&w.start), w.extra), (text(&bin(v("i"), BinOp::Sub, int(1))), 2));
        assert_eq!(accesses(&p)[..2], ["in[_w0[_wk + 2]]", "in[_w0[_wk]]"]);
    }

    #[test]
    fn a_conditional_read_outside_every_pass_extent_makes_the_windows_checked() {
        // while( i < e ) { x = in[i]; y = c ? in[i + 1] : 0; out[i] = x + y; i++; }
        let body = [
            set(v("x"), at("in", v("i"))),
            set(v("y"), Expr::Ternary(Box::new(v("c")), Box::new(at("in", plus(v("i"), int(1)))), Box::new(int(0)))),
            set(at("out", v("i")), plus(v("x"), v("y"))),
            inc("i"),
        ];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("windowed");
        assert!(p.checked);
        assert_eq!(accesses(&p)[..2], ["in[_w0[_wk]]", "in[_w0[_wk + 1]]"]);
        // Within the extent, a conditional read is windowed too, unchecked.
        let body2 = [
            set(v("x"), at("in", plus(v("i"), int(1)))),
            set(v("y"), Expr::Ternary(Box::new(v("c")), Box::new(at("in", v("i"))), Box::new(int(0)))),
            set(v("z"), at("in", v("i"))),
            set(at("out", v("i")), plus(v("x"), v("y"))),
            inc("i"),
        ];
        let p2 = run(&bin(v("i"), BinOp::Less, v("e")), &body2).expect("windowed");
        assert!(!p2.checked);
        assert_eq!(accesses(&p2)[1], "in[_w0[_wk]]");
    }

    #[test]
    fn a_window_with_no_every_pass_access_is_checked_and_starts_where_any_access_does() {
        // while( i < e ) { x = c ? in[i - 2] : 0; out[i] = x; i++; }
        let body = [
            set(v("x"), Expr::Ternary(Box::new(v("c")), Box::new(at("in", bin(v("i"), BinOp::Sub, int(2)))), Box::new(int(0)))),
            set(at("out", v("i")), v("x")),
            inc("i"),
        ];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("windowed");
        assert!(p.checked);
        let w = p.windows.iter().find(|w| w.array == "in").expect("in windows");
        assert_eq!(text(&w.start), text(&bin(v("i"), BinOp::Sub, int(2))));
    }

    #[test]
    fn one_input_bounds_another_of_its_length() {
        // while( i < e ) { x = in[i]; y = c ? in2[i] : 0; out[k] = x + y; i++; k++; }
        let body = [
            set(v("x"), at("in", v("i"))),
            set(v("y"), Expr::Ternary(Box::new(v("c")), Box::new(at("in2", v("i"))), Box::new(int(0)))),
            set(at("out", v("k")), plus(v("x"), v("y"))),
            inc("i"),
            inc("k"),
        ];
        let cond = bin(v("i"), BinOp::Less, v("e"));
        let pooled = run_with(&cond, &body, true).unwrap();
        assert!(accesses(&pooled)[1].starts_with("in2[_w") && !pooled.checked);
        let apart = run_with(&cond, &body, false).unwrap();
        assert!(accesses(&apart)[1].starts_with("in2[_w") && apart.checked);
    }

    #[test]
    fn an_array_stored_to_takes_one_window_or_none() {
        let lt = bin(v("i"), BinOp::Less, v("e"));
        // out[i] and out[k] are two groups: neither may be a window.
        let body = [set(at("out", v("i")), at("in", v("j"))), set(at("out", v("k")), int(0)), inc("i"), inc("j"), inc("k")];
        let p = run(&lt, &body).expect("the input still windows");
        assert!(p.windows.iter().all(|w| w.array != "out"));
        assert!(accesses(&p).iter().all(|a| !a.starts_with("out[_w")));
        // out[i + 5], read only conditionally: one checked window holds both.
        let beyond = [
            set(at("out", v("i")), at("in", v("i"))),
            set(v("y"), Expr::Ternary(Box::new(v("c")), Box::new(at("out", plus(v("i"), int(5)))), Box::new(int(0)))),
            inc("i"),
        ];
        let p = run(&lt, &beyond).expect("windowed");
        let outs: Vec<i64> = p.windows.iter().filter(|w| w.array == "out").map(|w| w.extra).collect();
        assert!(p.checked && outs == [5], "{outs:?}");
    }

    #[test]
    fn reads_the_counter_already_bounds_are_left_alone() {
        // while( i < e ) { s += in[i]; i++; }, `in` resliced to the range.
        let sum = |i: Expr| Statement::Assign { target: v("s"), value: plus(v("s"), at("in", i)), compound: true };
        let cond = bin(v("i"), BinOp::Less, v("e"));
        assert!(run_with(&cond, &[sum(v("i")), inc("i")], true).is_none());
        assert!(run_with(&cond, &[sum(v("i")), inc("i")], false).is_some());
        // One past the counter is not bounded by the test on it.
        assert!(run_with(&cond, &[sum(plus(v("i"), int(1))), inc("i")], true).is_some());
    }

    #[test]
    fn an_index_that_is_not_one_variable_plus_invariants_keeps_its_check() {
        let lt = bin(v("i"), BinOp::Less, v("e"));
        // in[i + k] moves by two per pass.
        let two = [set(at("out", v("k")), at("in", plus(v("i"), v("k")))), inc("i"), inc("k")];
        assert!(accesses(&run(&lt, &two).expect("out windows"))[0].starts_with("in[BinOp"));
        // in[j] descends in an ascending loop.
        let down = [set(at("out", v("k")), at("in", v("j"))), inc("i"), inc("k"), dec("j")];
        let p = run(&lt, &down).expect("out windows");
        assert!(!p.reverse && p.windows.iter().all(|w| w.array != "in"));
        // in[b + i] and in[i - b] are two elements, not one.
        let signs = [
            set(v("x"), at("in", plus(v("b"), v("i")))),
            set(v("y"), at("in", bin(v("i"), BinOp::Sub, v("b")))),
            set(at("out", v("i")), plus(v("x"), v("y"))),
            inc("i"),
        ];
        let a = accesses(&run(&lt, &signs).expect("windowed"));
        assert_ne!(a[0], a[1], "{a:?}");
    }

    #[test]
    fn a_short_circuit_operand_widens_a_window_only_checked() {
        // while( i < e ) { x = in[i]; y = c && in[i + 1]; out[i] = x + y; i++; }
        let body = [
            set(v("x"), at("in", v("i"))),
            set(v("y"), bin(v("c"), BinOp::And, at("in", plus(v("i"), int(1))))),
            set(at("out", v("i")), plus(v("x"), v("y"))),
            inc("i"),
        ];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("windowed");
        assert_eq!(p.windows.iter().find(|w| w.array == "in").map(|w| w.extra), Some(1));
        assert!(p.checked);
    }

    #[test]
    fn a_ring_the_loop_advances_is_not_windowed() {
        // while( i < e ) { ring[i] = in[i]; CIRCBUF_NEXT(r); i++; }: the wrap reads ring.len().
        let body = [set(at("ring", v("i")), at("in", v("i"))), Statement::CircBuf(CircBuf::Next { id: "r".into() }), inc("i")];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("in windows");
        assert!(p.windows.iter().all(|w| w.array != "ring"));
    }

    #[test]
    fn a_post_increment_index_leaves_its_step_behind() {
        // while( i < e ) { out[k++] = in[i]; i++; }
        let body = [set(at("out", Expr::PostIncrement(Box::new(v("k")))), at("in", v("i"))), inc("i")];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("windowed");
        assert_eq!(p.body.len(), 3);
        assert_eq!(format!("{:?}", p.body[1]), format!("{:?}", inc("k")));
        assert_eq!(accesses(&p)[1], "out[_w1[_wk]]");
    }

    #[test]
    fn condition_steps_run_every_pass_and_once_more() {
        let body = [set(at("out", v("k")), int(0)), inc("k")];
        // `n-- > 0`: `n` passes, each opening with the decrement.
        let p = run(&bin(Expr::PostDecrement(Box::new(v("n"))), BinOp::Greater, int(0)), &body).expect("windowed");
        assert_eq!((text(&p.trip), p.cond_step.clone(), p.may_pass_unguarded), (text(&v("n")), Some("n".into()), false));
        assert_eq!(format!("{:?}", p.body[0]), format!("{:?}", dec("n")));
        // `--n != 0` can pass on a wrapped `n`, so its unguarded path is the loop.
        let p = run(&bin(Expr::PreDecrement(Box::new(v("n"))), BinOp::NotEq, int(0)), &body).expect("windowed");
        assert_eq!(text(&p.trip), text(&bin(v("n"), BinOp::Sub, int(1))));
        assert!(p.may_pass_unguarded);
        // A body moving the counter as well has no fixed trip count.
        let twice = [set(at("out", v("k")), int(0)), inc("k"), dec("n")];
        assert!(run(&bin(Expr::PostDecrement(Box::new(v("n"))), BinOp::Greater, int(0)), &twice).is_none());
    }

    #[test]
    fn loops_without_a_fixed_trip_count_stay_as_written() {
        let body = [set(at("out", v("k")), at("in", v("i"))), inc("i"), inc("k")];
        let lt = bin(v("i"), BinOp::Less, v("e"));
        assert!(run(&lt, &body).is_some(), "the control must window");
        // The counter stepped twice, stepped the wrong way, or stepped and stored.
        assert!(run(&lt, &[body[0].clone(), inc("i"), inc("i"), inc("k")]).is_none());
        assert!(run(&lt, &[body[0].clone(), dec("i"), inc("k")]).is_none());
        assert!(run(&lt, &[body[0].clone(), inc("i"), inc("k"), set(v("i"), v("j"))]).is_none());
        // An index stepped and stored keeps its check.
        let p = run(&lt, &[body[0].clone(), inc("i"), inc("k"), set(v("k"), v("j"))]).expect("in windows");
        assert!(p.windows.iter().all(|w| w.array != "out"));
        // A bound that moves, by a step, a store through a pointer, or a call.
        assert!(run(&lt, &[body[0].clone(), inc("i"), inc("k"), inc("e")]).is_none());
        let deref = Expr::PointerDeref("n".into());
        let stored = [body[0].clone(), inc("i"), inc("k"), set(deref.clone(), v("j"))];
        assert!(run(&bin(v("i"), BinOp::Less, deref), &stored).is_none());
        let call = Expr::FuncCall("f".into(), vec![v("e")]);
        assert!(run(&bin(v("i"), BinOp::Less, call), &body).is_none());
        // `>=` would step a `usize` bound of 0 past zero.
        assert!(run(&bin(v("i"), BinOp::GreaterEq, v("b")), &[body[0].clone(), dec("i"), inc("k")]).is_none());
    }

    fn branch(c: Expr, then_body: Vec<Statement>, else_body: Vec<Statement>) -> Statement {
        Statement::If { condition: c, then_body, else_body, cond_comments: vec![] }
    }

    #[test]
    fn a_branch_is_windowed_but_its_arms_keep_their_checks() {
        // while( i < e ) { if( in[i] > 0 && in[j] > 0 ) out[k] = in[j]; else out[k] = 0; k++; i++; j++; }
        let body = [
            branch(
                bin(bin(at("in", v("i")), BinOp::Greater, int(0)), BinOp::And, bin(at("in", v("j")), BinOp::Greater, int(0))),
                vec![set(at("out", v("k")), at("in", v("j")))],
                vec![set(at("out", v("k")), int(0))],
            ),
            inc("k"),
            inc("i"),
            inc("j"),
        ];
        let p = run_with(&bin(v("i"), BinOp::Less, v("e")), &body, true).expect("windowed");
        let a = accesses(&p);
        assert!(a[0].starts_with("in[_w") && a[1].starts_with("in[_w"), "{a:?}");
        assert!(a[2].starts_with("in[Var") && a[3].starts_with("out[Var") && a[4].starts_with("out[Var"), "{a:?}");
        assert!(p.checked, "in[j] is read only past the `&&`");
        // Read only in an arm, it is no reason to window the loop.
        let arm_only = [
            branch(
                bin(at("in", v("i")), BinOp::Greater, int(0)),
                vec![set(at("out", v("k")), at("in", v("j")))],
                vec![set(at("out", v("k")), int(0))],
            ),
            inc("k"),
            inc("i"),
            inc("j"),
        ];
        assert!(run_with(&bin(v("i"), BinOp::Less, v("e")), &arm_only, true).is_none());
    }

    #[test]
    fn each_policy_switch_decides_alone() {
        let cond = bin(v("i"), BinOp::Less, v("e"));
        let bounded = Policy { counter_reads_bounded: false, ..RUST };
        let unchecked = Policy { checked: false, ..RUST };
        let scalar = Policy { scalar_branches: true, ..RUST };
        // while( i < e ) { s += in[i]; i++; }, `in` resliced to the range.
        let sum = [Statement::Assign { target: v("s"), value: plus(v("s"), at("in", v("i"))), compound: true }, inc("i")];
        assert!(run_under(&cond, &sum, None, true, &RUST).is_none());
        assert!(run_under(&cond, &sum, None, true, &bounded).is_some());
        // while( i < e ) { y = c ? in[i + 1] : 0; out[i] = in[i] + y; i++; }
        let reach = [
            set(v("y"), Expr::Ternary(Box::new(v("c")), Box::new(at("in", plus(v("i"), int(1)))), Box::new(int(0)))),
            set(at("out", v("i")), plus(at("in", v("i")), v("y"))),
            inc("i"),
        ];
        assert!(run_under(&cond, &reach, None, false, &RUST).is_some_and(|p| p.checked));
        assert!(run_under(&cond, &reach, None, false, &unchecked).is_none());
        // while( i < e ) { x = in[i]; if( x > m ) m = x; out[i] = m; i++; }
        let pick = [
            set(v("x"), at("in", v("i"))),
            branch(bin(v("x"), BinOp::Greater, v("m")), vec![set(v("m"), v("x"))], vec![]),
            set(at("out", v("i")), v("m")),
            inc("i"),
        ];
        assert!(run_under(&cond, &pick, None, false, &RUST).is_none());
        assert!(run_under(&cond, &pick, None, false, &scalar).is_some_and(|p| !p.checked));
        // A branch that makes an access still varies.
        let mut stored = pick.clone();
        stored[1] = branch(bin(v("x"), BinOp::Greater, v("m")), vec![set(at("out", v("i")), v("x"))], vec![]);
        assert!(run_under(&cond, &stored, None, false, &scalar).is_none());
    }

    #[test]
    fn a_branch_whose_windows_need_no_check_stays_as_written() {
        // while( i < e ) { x = in[j]; if( x > 0 ) n++; else n = 0; out[i] = x; i++; j++; }
        let body = [
            set(v("x"), at("in", v("j"))),
            branch(bin(v("x"), BinOp::Greater, int(0)), vec![inc("n")], vec![set(v("n"), int(0))]),
            set(at("out", v("i")), v("x")),
            inc("i"),
            inc("j"),
        ];
        assert!(run(&bin(v("i"), BinOp::Less, v("e")), &body).is_none());
        // Without the branch the same reads are windowed.
        let straight = [body[0].clone(), body[2].clone(), body[3].clone(), body[4].clone()];
        assert!(run(&bin(v("i"), BinOp::Less, v("e")), &straight).is_some());
    }

    #[test]
    fn a_branch_reading_only_at_or_behind_the_counter_stays_as_written() {
        // while( i < e ) { if( in[i] > in[i - 1] && c > in[i - 2] ) out[k] = 1; else out[k] = 0; k++; i++; }
        let at_i = |d: i64| {
            at(
                "in",
                match d.cmp(&0) {
                    std::cmp::Ordering::Equal => v("i"),
                    std::cmp::Ordering::Greater => plus(v("i"), int(d)),
                    std::cmp::Ordering::Less => bin(v("i"), BinOp::Sub, int(-d)),
                },
            )
        };
        let body = |far: i64| {
            [
                branch(
                    bin(bin(at_i(0), BinOp::Greater, at_i(-1)), BinOp::And, bin(v("c"), BinOp::Greater, at_i(far))),
                    vec![set(at("out", v("k")), int(1))],
                    vec![set(at("out", v("k")), int(0))],
                ),
                inc("k"),
                inc("i"),
            ]
        };
        let lt = bin(v("i"), BinOp::Less, v("e"));
        assert!(run_with(&lt, &body(-2), true).is_none());
        // One bar ahead is not bounded by the test on the counter.
        assert!(run_with(&lt, &body(1), true).is_some());
    }

    #[test]
    fn a_short_countdown_in_a_pass_is_unrolled() {
        // while( i < e ) { for( t = 2; t >= 0; t-- ) x += in[i - t]; out[i] = x; i++; }
        let countdown = Statement::ForC {
            init: Box::new(set(v("t"), int(2))),
            condition: bin(v("t"), BinOp::GreaterEq, int(0)),
            update: Box::new(dec("t")),
            body: vec![Statement::Assign { target: v("x"), value: at("in", bin(v("i"), BinOp::Sub, v("t"))), compound: true }],
        };
        let body = [countdown, set(at("out", v("i")), v("x")), inc("i")];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("windowed");
        assert_eq!(accesses(&p)[..3], ["in[_w0[_wk]]", "in[_w0[_wk + 1]]", "in[_w0[_wk + 2]]"]);
        assert_eq!(format!("{:?}", p.body[3]), format!("{:?}", set(v("t"), int(0))));
        // A countdown that moves its own counter stays a loop, its read indexed:
        // in a branch arm, as a loop run on every pass is refused.
        let Statement::ForC { init, condition, update, body: mut inner } = body[0].clone() else { unreachable!() };
        inner.push(dec("t"));
        let moved = Statement::ForC { init, condition, update, body: inner };
        let in_arm = [rare(vec![moved.clone()]), body[1].clone(), body[2].clone()];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &in_arm).expect("out windows");
        assert!(matches!(&p.body[0], Statement::If { then_body, .. } if matches!(then_body[..], [_, Statement::ForC { .. }])));
        assert!(p.windows.iter().all(|w| w.array != "in"));
        let flat_only = Policy { nested_loops: false, ..RUST };
        assert!(run_under(&bin(v("i"), BinOp::Less, v("e")), &in_arm, None, false, &flat_only).is_none());
        assert!(run(&bin(v("i"), BinOp::Less, v("e")), &[moved, body[1].clone(), body[2].clone()]).is_none());
    }

    fn countdown(v: &str, from: i64, body: Vec<Statement>) -> Statement {
        Statement::ForC {
            init: Box::new(set(var(v), int(from))),
            condition: bin(var(v), BinOp::GreaterEq, int(0)),
            update: Box::new(dec(v)),
            body,
        }
    }

    #[test]
    fn a_countdown_nested_in_a_countdown_substitutes_both_counters() {
        // while( i < e ) { for( a = 1; a >= 0; a-- ) for( b = 1; b >= 0; b-- ) x += in[i - a - b]; out[i] = x; i++; }
        let read = Statement::Assign {
            target: v("x"),
            value: at("in", bin(bin(v("i"), BinOp::Sub, v("a")), BinOp::Sub, v("b"))),
            compound: true,
        };
        let body = [countdown("a", 1, vec![countdown("b", 1, vec![read])]), set(at("out", v("i")), v("x")), inc("i")];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("windowed");
        assert_eq!(accesses(&p)[..4], ["in[_w0[_wk]]", "in[_w0[_wk + 1]]", "in[_w0[_wk + 1]]", "in[_w0[_wk + 2]]"]);
    }

    fn upto(j: &str, from: Expr, to: Expr, body: Vec<Statement>) -> Statement {
        Statement::ForC { init: Box::new(set(v(j), from)), condition: bin(v(j), BinOp::LessEq, to), update: Box::new(inc(j)), body }
    }

    /// `while( i <= e ) { s += in[i]; s -= in[k]; <extra>; out[n++] = s; i++; k++; }`
    fn sliding(extra: Vec<Statement>) -> Vec<Statement> {
        let mut body = vec![
            Statement::Assign { target: v("s"), value: plus(v("s"), at("in", v("i"))), compound: true },
            Statement::Assign { target: v("s"), value: bin(v("s"), BinOp::Sub, at("in", v("k"))), compound: true },
        ];
        body.extend(extra);
        body.extend([set(at("out", Expr::PostIncrement(Box::new(v("n")))), v("s")), inc("i"), inc("k")]);
        body
    }

    /// `if( s < c ) { <arm> }`
    fn rare(arm: Vec<Statement>) -> Statement {
        branch(bin(v("s"), BinOp::Less, v("c")), arm, vec![])
    }

    fn opaque(vars: &[&str]) -> Statement {
        Statement::Expr(Expr::FuncCall(super::super::stmt_walk::OPAQUE.into(), vars.iter().map(|n| v(n)).collect()))
    }

    #[test]
    fn a_nested_loop_runs_as_written_in_a_windowed_pass() {
        let le = bin(v("i"), BinOp::LessEq, v("e"));
        // if( s < c ) for( j = k; j <= i; j++ ) t += in[j];
        let rescan = upto("j", v("k"), v("i"), vec![Statement::Assign { target: v("t"), value: plus(v("t"), at("in", v("j"))), compound: true }]);
        let p = run(&le, &sliding(vec![rare(vec![rescan.clone()])])).expect("windowed");
        assert_eq!(accesses(&p), ["in[_w0[_wk]]", "in[_w1[_wk]]", "out[_w2[_wk]]"]);
        // The arm first hides the stepped indices it reads, and only those.
        assert_eq!(format!("{:?}", p.body[2]), format!("{:?}", rare(vec![opaque(&["i", "k"]), rescan.clone()])));
        assert!(run_under(&le, &sliding(vec![rare(vec![rescan.clone()])]), None, false, &Policy { nested_loops: false, ..RUST }).is_none());
        // Run on every pass, it is refused.
        assert!(run(&le, &sliding(vec![rescan])).is_none());
    }

    #[test]
    fn a_nested_loop_keeps_what_it_moves_or_reaches_as_written() {
        let le = bin(v("i"), BinOp::LessEq, v("e"));
        let over = |body: Vec<Statement>| rare(vec![upto("j", v("k"), v("i"), body)]);
        let sum = |a: &str| Statement::Assign { target: v("t"), value: plus(v("t"), at(a, v("j"))), compound: true };
        // It moves the counter: no trip count.
        assert!(run(&le, &sliding(vec![over(vec![sum("in"), inc("i")])])).is_none());
        // It moves the trailing index: that read keeps its check.
        let p = run(&le, &sliding(vec![over(vec![sum("in"), set(v("k"), v("j"))])])).expect("windowed");
        assert_eq!(accesses(&p)[..2], ["in[_w0[_wk]]".to_string(), format!("in[{}]", text(&v("k")))]);
        // It reads or stores the output: a `&mut` window would lock it.
        for touch in [sum("out"), set(at("out", v("j")), v("t"))] {
            let p = run(&le, &sliding(vec![over(vec![touch])])).expect("the input still windows");
            assert!(p.windows.iter().all(|w| w.array != "out"), "{:?}", accesses(&p));
        }
        // It advances a ring: its wrap reads the storage.
        let ring = [set(at("ring", v("i")), at("in", v("i"))), over(vec![Statement::CircBuf(CircBuf::Next { id: "r".into() })]), inc("i")];
        assert!(run(&le, &ring).expect("in windows").windows.iter().all(|w| w.array != "ring"));
        // It returns, or names an emitted name.
        assert!(run(&le, &sliding(vec![over(vec![Statement::Return { value: None }])])).is_none());
        assert!(run(&le, &sliding(vec![over(vec![set(v("t"), v(TRIP))])])).is_none());
    }

    #[test]
    fn a_branch_running_a_loop_varies_only_by_its_other_arm() {
        let le = bin(v("i"), BinOp::LessEq, v("e"));
        // if( s < c ) { for( j = k; j <= i; j++ ) t += in[j]; s = t - in[i]; }
        let rescan = upto("j", v("k"), v("i"), vec![Statement::Assign { target: v("t"), value: plus(v("t"), at("in", v("j"))), compound: true }]);
        let arm = vec![rescan, set(v("s"), bin(v("t"), BinOp::Sub, at("in", v("i"))))];
        let reseed = sliding(vec![branch(bin(v("s"), BinOp::Less, v("c")), arm.clone(), vec![])]);
        let p = run(&le, &reseed).expect("windowed");
        assert!(!p.checked);
        assert_eq!(accesses(&p), ["in[_w0[_wk]]", "in[_w1[_wk]]", format!("in[{}]", text(&v("i"))).as_str(), "out[_w2[_wk]]"]);
        assert!(run_under(&le, &reseed, None, false, &Policy { loop_arms_cold: false, ..RUST }).is_none());
        // else if( s > m ) m = s;
        let pick = branch(bin(v("s"), BinOp::Greater, v("m")), vec![set(v("m"), v("s"))], vec![]);
        assert!(run(&le, &sliding(vec![branch(bin(v("s"), BinOp::Less, v("c")), arm, vec![pick])])).is_none());
    }

    #[test]
    fn a_loop_arm_testing_a_stepped_index_is_not_cold() {
        let le = bin(v("i"), BinOp::LessEq, v("e"));
        let walk = upto("j", v("k"), v("i"), vec![Statement::Assign { target: v("t"), value: plus(v("t"), at("in", v("j"))), compound: true }]);
        // if( s < c ) { for( j = k; j <= i; j++ ) t += in[j]; }
        assert!(run(&le, &sliding(vec![rare(vec![walk.clone()])])).is_some());
        // if( m < k ) { m = i; for( j = k; j <= i; j++ ) t += in[j]; }
        let rescan = branch(bin(v("m"), BinOp::Less, v("k")), vec![set(v("m"), v("i")), walk], vec![]);
        assert!(run(&le, &sliding(vec![rescan])).is_none());
    }

    #[test]
    fn a_checked_start_that_could_fault_is_not_cut() {
        // while( i < e ) { x = in[i]; if( d != 0 ) y = in[i + n / d]; out[i] = x; i++; }
        let body = [
            set(v("x"), at("in", v("i"))),
            branch(
                bin(v("d"), BinOp::NotEq, int(0)),
                vec![set(v("y"), at("in", plus(v("i"), bin(v("n"), BinOp::Div, v("d")))))],
                vec![],
            ),
            set(at("out", v("i")), v("x")),
            inc("i"),
        ];
        assert!(run(&bin(v("i"), BinOp::Less, v("e")), &body).is_none());
    }

    #[test]
    fn a_step_taken_in_an_arm_is_no_induction() {
        // while( i < e ) { if( c && in[j] > 0 ) k++; out[k] = in[i]; i++; j++; }
        let body = [
            branch(bin(v("c"), BinOp::And, bin(at("in", v("j")), BinOp::Greater, int(0))), vec![inc("k")], vec![]),
            set(at("out", v("k")), at("in", v("i"))),
            inc("i"),
            inc("j"),
        ];
        let p = run(&bin(v("i"), BinOp::Less, v("e")), &body).expect("in windows");
        assert!(p.windows.iter().all(|w| w.array != "out"));
        // Nor may the counter step in one.
        let counter = [branch(v("c"), vec![inc("i")], vec![]), set(at("out", v("k")), at("in", v("i"))), inc("i"), inc("k")];
        assert!(run(&bin(v("i"), BinOp::Less, v("e")), &counter).is_none());
    }

    #[test]
    fn a_body_naming_an_emitted_name_stays_as_written() {
        let lt = bin(v("i"), BinOp::Less, v("e"));
        for name in ["_wn", "_wk", "_w0", "_w12"] {
            let body = [set(at("out", v("k")), v(name)), inc("i"), inc("k")];
            assert!(run(&lt, &body).is_none(), "{name}");
        }
        let body = [set(at("out", v("k")), v("_windowStart")), inc("i"), inc("k")];
        assert!(run(&lt, &body).is_some());
    }

    /// `out[k] = a[k] * b[k]` over windows runs four passes per trip; an
    /// element one pass leaves for the next, a call the JIT keeps a call, an
    /// access off the counter or an index read as a value keeps one.
    #[test]
    fn unroll_width_refuses_what_crosses_passes() {
        let at = |a: &str, j: usize, d: i64| Expr::ArrayAccess(a.to_string(), Box::new(marker(j, d)));
        let set = |t: Expr, v: Expr| Statement::Assign { target: t, value: v, compound: false };
        let call = |f: &str, a: Expr| Expr::FuncCall(f.to_string(), vec![a]);
        let width = |body: &[Statement]| {
            let facts = Facts::of(body);
            let pass: Vec<&Statement> = body.iter().collect();
            unroll_width(&pass, &facts.induction())
        };
        assert_eq!(width(&[set(at("out", 2, 0), bin(at("a", 0, 0), BinOp::Mul, at("b", 1, 0)))]), Some(4));
        assert_eq!(width(&[set(v("t"), at("a", 0, 0)), set(at("out", 1, 0), call("floor", v("t")))]), Some(4), "a scalar set before it is read");
        assert_eq!(width(&[set(at("out", 1, 0), call("exp", at("a", 0, 0)))]), None, "a library call");
        assert_eq!(width(&[set(at("b", 0, 1), bin(at("b", 0, 1), BinOp::Add, at("b", 0, 0)))]), None, "a running sum through memory");
        assert_eq!(width(&[set(at("out", 1, 0), Expr::ArrayAccess("a".to_string(), Box::new(v("j"))))]), None, "an access off the counter");
        let index = [set(at("out", 1, 0), v("i")), step("i", 1)];
        assert_eq!(width(&index), None, "an index read as a value");
    }
}
