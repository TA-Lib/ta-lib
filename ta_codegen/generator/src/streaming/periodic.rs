//! Countdowns that fire every K steps, carried as masks on the handle's output
//! count.
//!
//! The steady loop opens with one or more `c--; if( c <= 0 ) { c = K; <event> }`,
//! K a local that is a literal power of two only ever doubled. The event then
//! runs before output `n` exactly when `n % K` equals the countdown's residue,
//! so the stream keeps `K - 1` and tests the count less the bars `advance`
//! counted without a step: an `advance` moves no schedule. The residue is 0
//! when Open's prologue sets `c = K` once, right after its first output;
//! otherwise Open captures it from where its replay left `c`.

use std::collections::BTreeSet;

use super::{for_each_stmt, own_writes, stmt_var_names};
use crate::backends::builtins::UNLIKELY;
use crate::ir::{BinOp, Expr, Statement, VarType};

/// The handle's output count, as the rewritten steady statements read it.
pub const OUT_COUNT: &str = "outRangeCount";

/// Synthetic `int` state field: the bars `advance` counted, which every due
/// test takes off the count.
pub const ADVANCED: &str = "advancedCount";

#[derive(Debug, Clone)]
pub struct PeriodicSpec {
    /// Synthetic `int` state field holding `K - 1`.
    pub mask: String,
    /// The batch local holding K at the end of Open's replay.
    pub period: String,
    /// The batch's countdown local.
    pub counter: String,
    /// Synthetic `int` state field holding the count's residue mod K at which
    /// the event runs; `None` when that residue is proved 0.
    pub residue: Option<String>,
    /// The batch's output index, which Open's residue capture reads.
    pub out_idx: String,
}

impl PeriodicSpec {
    /// What Open stores into [`Self::mask`].
    #[must_use]
    pub fn capture(&self) -> Expr {
        Expr::BinOp(
            Box::new(Expr::Var(self.period.clone())),
            BinOp::Sub,
            Box::new(Expr::IntLiteral(1)),
        )
    }

    /// `((count - advanced) & mask) == residue` over the names a frame reads
    /// them by.
    #[must_use]
    pub fn due(&self, count: Expr, advanced: Expr, mask: Expr, residue: Option<Expr>) -> Expr {
        let stepped = Expr::BinOp(Box::new(count), BinOp::Sub, Box::new(advanced));
        Expr::BinOp(
            Box::new(Expr::BinOp(Box::new(stepped), BinOp::BitwiseAnd, Box::new(mask))),
            BinOp::Eq,
            Box::new(residue.unwrap_or(Expr::IntLiteral(0))),
        )
    }
}

/// What a handle's synthetic field `name` opens at, if `name` is a mask or a
/// residue of the periodic model: text every backend spells alike over Open's
/// own locals.
#[must_use]
pub fn mask_seed(model: &super::StreamModel, name: &str) -> Option<String> {
    if name == ADVANCED && !model.periodic.is_empty() {
        return Some("0".to_string());
    }
    model.periodic.iter().find_map(|p| {
        if p.mask == name {
            Some(format!("{} - 1", p.period))
        } else if p.residue.as_deref() == Some(name) {
            Some(format!("({} + {} - 1) & ({} - 1)", p.out_idx, p.counter, p.period))
        } else {
            None
        }
    })
}

/// What a synthetic field `name` opens at, where every backend spells it
/// alike: a parity field the NEXT bar's parity, a mask or residue [`mask_seed`].
#[must_use]
pub fn synthetic_seed(model: &super::StreamModel, name: &str) -> Option<String> {
    if model.parity.as_ref().is_some_and(|p| p.field == name) {
        return Some("historyLen % 2".to_string());
    }
    mask_seed(model, name)
}

/// The synthetic `int` state fields the periodic model adds, each once.
#[must_use]
pub fn state_fields(specs: &[PeriodicSpec]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for p in specs {
        for f in std::iter::once(&p.mask).chain(p.residue.iter()) {
            if !out.contains(f) {
                out.push(f.clone());
            }
        }
    }
    if !specs.is_empty() {
        out.push(ADVANCED.to_string());
    }
    out
}

fn is_var(e: &Expr, v: &str) -> bool {
    matches!(e, Expr::Var(n) if n == v)
}

/// `v -= 1`, `v--` or `--v` as a statement: the decremented name.
fn decrement_of(s: &Statement) -> Option<&str> {
    match s {
        Statement::Assign {
            target: Expr::Var(v),
            value: Expr::BinOp(l, BinOp::Sub, r),
            compound: true,
        } if is_var(l, v) && matches!(r.as_ref(), Expr::IntLiteral(1)) => Some(v),
        Statement::Expr(Expr::PostDecrement(t) | Expr::PreDecrement(t)) => match t.as_ref() {
            Expr::Var(v) => Some(v),
            _ => None,
        },
        _ => None,
    }
}

/// `v = v + 1`, `v += 1`, `v++` or `++v` as a statement.
fn is_increment_of(s: &Statement, v: &str) -> bool {
    match s {
        Statement::Assign {
            target,
            value: Expr::BinOp(l, BinOp::Add, r),
            ..
        } => is_var(target, v) && is_var(l, v) && matches!(r.as_ref(), Expr::IntLiteral(1)),
        Statement::Expr(Expr::PostIncrement(t) | Expr::PreIncrement(t)) => is_var(t, v),
        _ => false,
    }
}

fn writes(stmts: &[Statement], v: &str) -> usize {
    let mut n = 0;
    for_each_stmt(stmts, &mut |s| {
        own_writes(s, &mut |t| {
            if is_var(t, v) {
                n += 1;
            }
        });
    });
    n
}

fn mentions(stmts: &[Statement], v: &str) -> bool {
    let mut names = BTreeSet::new();
    for s in stmts {
        stmt_var_names(s, &mut names);
    }
    names.contains(v)
}

/// `if( cond ) { ... return ...; }` with no else: an exit the fall-through
/// path never sees.
pub(super) fn is_exit_arm(s: &Statement) -> bool {
    matches!(
        s,
        Statement::If { then_body, else_body, .. }
            if else_body.is_empty() && matches!(then_body.last(), Some(Statement::Return { .. }))
    )
}

/// The value `v` holds after `stmts` on the fall-through path, when every
/// write to it is a literal store or a unit increment at the top level.
fn literal_value_after(stmts: &[Statement], v: &str) -> Option<i64> {
    let mut val: Option<i64> = None;
    for s in stmts {
        if is_exit_arm(s) {
            continue;
        }
        match s {
            Statement::Assign {
                target,
                value: Expr::IntLiteral(k),
                compound: false,
            } if is_var(target, v) => val = Some(*k),
            s if is_increment_of(s, v) => val = Some(val? + 1),
            s => {
                if writes(std::slice::from_ref(s), v) > 0 {
                    return None;
                }
            }
        }
    }
    val
}

/// True when every write to `k` in `prologue` is first a positive literal power
/// of two at the top level, then doublings inside top-level `while` loops.
fn power_of_two_local(prologue: &[Statement], k: &str) -> bool {
    let doubling = |s: &Statement| match s {
        Statement::Assign {
            target,
            value: Expr::BinOp(l, op, r),
            compound: true,
        } if is_var(target, k) && is_var(l, k) => matches!(
            (op, r.as_ref()),
            (BinOp::Shl, Expr::IntLiteral(1)) | (BinOp::Mul, Expr::IntLiteral(2))
        ),
        _ => false,
    };
    let mut seeded = false;
    for s in prologue {
        match s {
            Statement::Assign {
                target,
                value: Expr::IntLiteral(p),
                compound: false,
            } if is_var(target, k) => {
                if seeded || *p <= 0 || (*p & (*p - 1)) != 0 {
                    return false;
                }
                seeded = true;
            }
            Statement::While { body, .. } if writes(body, k) > 0 => {
                if !seeded || !matches!(body.as_slice(), [d] if doubling(d)) {
                    return false;
                }
            }
            s => {
                if writes(std::slice::from_ref(s), k) > 0 {
                    return false;
                }
            }
        }
    }
    seeded
}

/// Rewrites each countdown described in the module doc into
/// `if( (outRangeCount & mask) == residue ) { <event> }`. `prologue` is the
/// body ahead of the steady loop; `stmts` the loop's statements. A no-op past
/// the first countdown that does not hold every condition.
pub(super) fn carry_periodic_countdown(
    stmts: Vec<Statement>,
    prologue: &[Statement],
    out_index_vars: &BTreeSet<String>,
) -> (Vec<Statement>, Vec<PeriodicSpec>) {
    let found = match_countdowns(&stmts, prologue, out_index_vars);
    if found.is_empty() {
        return (stmts, Vec::new());
    }
    let mut it = stmts.into_iter();
    let mut out = Vec::new();
    let mut specs = Vec::new();
    for (c, k, hinted, cond_comments, proved) in found {
        it.next();
        let Some(Statement::If { then_body, .. }) = it.next() else {
            unreachable!("matched above")
        };
        let [out_idx] = out_index_vars.iter().collect::<Vec<_>>()[..] else { unreachable!("matched above") };
        let spec = PeriodicSpec {
            mask: format!("{k}Mask"),
            period: k.clone(),
            residue: (!proved).then(|| format!("{c}Residue")),
            counter: c.clone(),
            out_idx: out_idx.clone(),
        };
        let event: Vec<Statement> = then_body
            .into_iter()
            .filter(|s| !matches!(s, Statement::Assign { target, .. } if is_var(target, &c)))
            .collect();
        let due = spec.due(
            Expr::Var(OUT_COUNT.to_string()),
            Expr::Var(ADVANCED.to_string()),
            Expr::Var(spec.mask.clone()),
            spec.residue.clone().map(Expr::Var),
        );
        let condition = if hinted {
            Expr::FuncCall(UNLIKELY.to_string(), vec![due])
        } else {
            due
        };
        out.push(Statement::If {
            condition,
            then_body: event,
            else_body: Vec::new(),
            cond_comments,
        });
        specs.push(spec);
    }
    out.extend(it);
    (out, specs)
}

/// One countdown: its counter, its period local, the hint, the condition's
/// comments, and whether the prologue proves its residue 0.
type Countdown = (String, String, bool, Vec<Option<Vec<String>>>, bool);

/// A countdown's counter, its period local, the hint, the condition's comments
/// and the event, as they stand in the source.
type CountdownHead<'a> = (&'a str, &'a str, bool, &'a Vec<Option<Vec<String>>>, &'a [Statement]);

/// The countdown opening `stmts`: `c--` then `if( c <= 0 ) { c = K; ... }`.
fn countdown_at(stmts: &[Statement]) -> Option<CountdownHead<'_>> {
    let [first, Statement::If { condition, then_body, else_body, cond_comments }, ..] = stmts else {
        return None;
    };
    let counter = decrement_of(first)?;
    let (test, hinted) = crate::backends::builtins::strip_unlikely(condition);
    let Expr::BinOp(lhs, BinOp::LessEq | BinOp::Eq, rhs) = test else { return None };
    if !is_var(lhs, counter) || !matches!(rhs.as_ref(), Expr::IntLiteral(0)) || !else_body.is_empty() {
        return None;
    }
    let [Statement::Assign { target, value: Expr::Var(period), compound: false }, event @ ..] = then_body.as_slice()
    else {
        return None;
    };
    if !is_var(target, counter) || period == counter {
        return None;
    }
    Some((counter, period, hinted, cond_comments, event))
}

/// Whether every write to `c` in `stmts`, at any depth, is a reset `c = k`
/// or the decrement of a countdown on `c` and `k`, and the first top-level
/// write is a reset: `c` is then in `[1, k]` wherever the countdown tests it.
fn bounded_counter(stmts: &[Statement], c: &str, k: &str) -> bool {
    fn walk(list: &[Statement], counter: &str, period: &str) -> bool {
        let mut at = 0;
        while at < list.len() {
            let stmt = &list[at];
            if decrement_of(stmt) == Some(counter) {
                match countdown_at(&list[at..]) {
                    Some((cc, kk, _, _, event)) if cc == counter && kk == period && writes(event, counter) == 0 => {}
                    _ => return false,
                }
                at += 2;
                continue;
            }
            let reset = matches!(stmt, Statement::Assign { target, value: Expr::Var(name), compound: false }
                if is_var(target, counter) && name == period);
            if !reset {
                let mut own = 0;
                own_writes(stmt, &mut |t| {
                    if is_var(t, counter) {
                        own += 1;
                    }
                });
                if own > 0 {
                    return false;
                }
                let (bodies, _) = super::nested_bodies(stmt);
                if !bodies.iter().all(|b| walk(b, counter, period)) {
                    return false;
                }
            }
            at += 1;
        }
        true
    }
    let first = stmts.iter().find(|s| writes(std::slice::from_ref(s), c) > 0);
    matches!(first, Some(Statement::Assign { target, value: Expr::Var(v), compound: false }) if is_var(target, c) && v == k)
        && walk(stmts, c, k)
}

/// Whether the prologue proves the event runs at counts `n % K == 0`: it sets
/// `c = K` once at the top level, right after its first output.
fn proves_zero_residue(prologue: &[Statement], c: &str, k: &str, out_idx: &str) -> bool {
    let resets: Vec<usize> = prologue
        .iter()
        .enumerate()
        .filter(|(_, s)| writes(std::slice::from_ref(s), c) > 0)
        .map(|(i, _)| i)
        .collect();
    let [at] = resets[..] else { return false };
    if !matches!(&prologue[at], Statement::Assign { target, value: Expr::Var(v), compound: false }
        if is_var(target, c) && v == k)
    {
        return false;
    }
    // The first event then falls on output K, as `n % K == 0` says.
    writes(&prologue[at..], k) == 0
        && power_of_two_local(&prologue[..at], k)
        && literal_value_after(&prologue[..at], out_idx) == Some(1)
}

fn match_countdowns(
    stmts: &[Statement],
    prologue: &[Statement],
    out_index_vars: &BTreeSet<String>,
) -> Vec<Countdown> {
    let [out_idx] = out_index_vars.iter().collect::<Vec<_>>()[..] else { return Vec::new() };
    let mut found: Vec<Countdown> = Vec::new();
    let mut at = 0;
    while let Some((counter, period, hinted, cond_comments, event)) = countdown_at(&stmts[at..]) {
        let others: Vec<Statement> =
            stmts.iter().enumerate().filter(|(i, _)| *i != at && *i != at + 1).map(|(_, s)| s.clone()).collect();
        if mentions(event, counter)
            || mentions(&others, counter)
            || writes(stmts, period) > 0
            || found.iter().any(|f| f.0 == counter)
        {
            break;
        }
        let proved = proves_zero_residue(prologue, counter, period, out_idx);
        if !(proved || power_of_two_local(prologue, period) && bounded_counter(prologue, counter, period)) {
            break;
        }
        found.push((counter.to_string(), period.to_string(), hinted, cond_comments.clone(), proved));
        at += 2;
    }
    if found.is_empty() {
        return found;
    }
    let bumps = stmts[at..].iter().filter(|s| is_increment_of(s, out_idx)).count();
    if bumps != 1 || writes(stmts, out_idx) != 1 {
        return Vec::new();
    }
    found
}

/// The suffix a backend appends to its refresh function's name for value `k`:
/// none for the first, then 2, 3, ...
#[must_use]
pub fn refresh_suffix(k: usize) -> String {
    if k == 0 {
        String::new()
    } else {
        (k + 1).to_string()
    }
}

/// Which part of a transition with a cut event a frame renders.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventFrame {
    /// The event inline: tape frames, and every model without a cut.
    Whole,
    /// Without the event: a stream runs it as its count reaches a due value,
    /// so neither its step nor its peek tests for it. Of a model without
    /// countdowns, a step without its [`RareArm`].
    Hot,
}

/// One countdown's event: statements writing only step temps, then one or
/// more assignments of a real state field, each value read from temps alone.
#[derive(Debug, Clone)]
pub struct Event {
    /// Index into the model's [`PeriodicSpec`]s.
    pub spec: usize,
    pub body: Vec<Statement>,
    /// `(target, value)`, each an out-of-line value of its own.
    pub assigns: Vec<(Expr, Expr)>,
}

/// The events of a step transition, when a stream can run them at the end of
/// the step before: one per countdown, in order, at `from`.
#[derive(Debug, Clone)]
pub struct EventCut {
    /// The first statement after the leading exit arms.
    pub at: usize,
    /// Where the events stand in the transition: after `at`, behind statements
    /// they neither read nor write.
    pub from: usize,
    pub events: Vec<Event>,
}

impl EventCut {
    /// The body, target and value of a cut with one event of one assignment,
    /// the only shape [`leaves_tape_event`] admits.
    ///
    /// # Panics
    /// On any other shape.
    #[must_use]
    pub fn single(&self) -> (&[Statement], &Expr, &Expr) {
        let [Event { body, assigns, .. }] = self.events.as_slice() else { panic!("a tape event is one event") };
        let [(target, value)] = assigns.as_slice() else { panic!("a tape event is one assignment") };
        (body, target, value)
    }

    /// Every out-of-line value, numbered over every assignment of every event
    /// in order: `(k, event, value)`.
    #[must_use]
    pub fn refreshes(&self) -> Vec<(usize, &Event, &Expr)> {
        let mut k = 0;
        let mut out = Vec::new();
        for ev in &self.events {
            for (_, value) in &ev.assigns {
                out.push((k, ev, value));
                k += 1;
            }
        }
        out
    }

    /// Per event: its due test over `names`, and each target with the number
    /// of its out-of-line value.
    #[must_use]
    pub fn calls(&self, model: &super::StreamModel, names: &dyn super::NameMap) -> Vec<(Expr, Vec<(Expr, usize)>)> {
        let mut k = 0;
        self.events
            .iter()
            .map(|ev| {
                let targets = ev
                    .assigns
                    .iter()
                    .map(|(t, _)| {
                        k += 1;
                        (t.clone(), k - 1)
                    })
                    .collect();
                (due_at(model, ev.spec, names), targets)
            })
            .collect()
    }
}

/// `!cond` of the identity exit, over the names a frame reads.
#[must_use]
pub fn live_guard(model: &super::StreamModel, names: &dyn super::NameMap) -> Option<Expr> {
    let Statement::If { condition, .. } = super::identity_peek_branch(model, names)? else {
        return None;
    };
    Some(match condition {
        Expr::BinOp(l, BinOp::Eq, r) => Expr::BinOp(l, BinOp::NotEq, r),
        other => Expr::Not(Box::new(other)),
    })
}

/// Countdown `k`'s due test over the names a frame reads.
#[must_use]
pub fn due_at(model: &super::StreamModel, k: usize, names: &dyn super::NameMap) -> Expr {
    let p = &model.periodic[k];
    p.due(
        Expr::Var(names.out_count()),
        Expr::Var(names.state(ADVANCED)),
        Expr::Var(names.state(&p.mask)),
        p.residue.as_ref().map(|r| Expr::Var(names.state(r))),
    )
}

/// The first countdown's due test over the names a frame reads.
#[must_use]
pub fn due(model: &super::StreamModel, names: &dyn super::NameMap) -> Option<Expr> {
    (!model.periodic.is_empty()).then(|| due_at(model, 0, names))
}

/// The last count before the next one past `count` at which a countdown is
/// due: the count `update` steps from to reach it. `at` is what the stepped
/// count's residue must be, [`due_residue_text`].
#[must_use]
pub fn next_event_text(count: &str, mask: &str, at: &str) -> String {
    format!("{count} + (({at} - {count} - 1) & {mask})")
}

/// What `count & mask` equals on a due count, over the texts a backend spells
/// the advanced bars and the residue with.
#[must_use]
pub fn due_residue_text(advanced: &str, residue: Option<&str>) -> String {
    match residue {
        None => advanced.to_string(),
        Some(r) => format!("{r} + {advanced}"),
    }
}

/// The steps from `next` to the next due count, over the same texts.
#[must_use]
pub fn steps_to_due_text(next: &str, mask: &str, advanced: &str) -> String {
    format!("({advanced} - {next}) & {mask}")
}

fn event_of(s: &Statement, due: &Expr, spec: usize, model: &super::StreamModel, names: &dyn super::NameMap) -> Option<Event> {
    let Statement::If { condition, then_body, else_body, .. } = s else { return None };
    if !else_body.is_empty() || crate::backends::builtins::strip_unlikely(condition).0 != due {
        return None;
    }
    // Every backend's out-of-line value returns a real.
    let real_state = |e: &Expr| model.state.iter().any(|(n, t)| *t == VarType::Real && *e == Expr::Var(names.state(n)));
    let split = then_body
        .iter()
        .rposition(|st| !matches!(st, Statement::Assign { target, compound: false, .. } if real_state(target)))
        .map_or(0, |i| i + 1);
    let (body, tail) = then_body.split_at(split);
    if tail.is_empty() {
        return None;
    }
    let assigns: Vec<(Expr, Expr)> = tail
        .iter()
        .map(|st| match st {
            Statement::Assign { target, value, .. } => (target.clone(), value.clone()),
            _ => unreachable!("split above"),
        })
        .collect();
    let targets: Vec<&Expr> = assigns.iter().map(|(t, _)| t).collect();
    for (i, (_, value)) in assigns.iter().enumerate() {
        let mut reads_target = false;
        super::walk_expr(value, &mut |x| reads_target |= targets.contains(&x));
        if reads_target || targets[..i].contains(&targets[i]) {
            return None;
        }
    }
    let temps: BTreeSet<&str> = model.temps.iter().map(|(n, _)| n.as_str()).collect();
    let mut local_only = true;
    for_each_stmt(body, &mut |s| {
        own_writes(s, &mut |t| {
            if !matches!(t, Expr::Var(n) if temps.contains(n.as_str())) {
                local_only = false;
            }
        });
        if matches!(s, Statement::Return { .. } | Statement::Break | Statement::Continue) {
            local_only = false;
        }
    });
    local_only.then(|| Event { spec, body: body.to_vec(), assigns })
}

#[must_use]
pub fn cut(model: &super::StreamModel, transition: &[Statement], names: &dyn super::NameMap) -> Option<EventCut> {
    let first = due(model, names)?;
    let at = transition.iter().position(|s| {
        matches!(s, Statement::If { condition, else_body, .. }
            if else_body.is_empty() && crate::backends::builtins::strip_unlikely(condition).0 == &first)
    })?;
    let from = at;
    let at = transition[..from].iter().take_while(|s| is_exit_arm(s)).count();
    let mut events = Vec::new();
    for k in 0..model.periodic.len() {
        let due = due_at(model, k, names);
        events.push(event_of(transition.get(from + k)?, &due, k, model, names)?);
    }
    let passed = &transition[at..from];
    if !passed.is_empty() {
        let cut = &transition[from..from + events.len()];
        let mut jumps = false;
        for_each_stmt(passed, &mut |s| jumps |= matches!(s, Statement::Return { .. } | Statement::Break | Statement::Continue));
        let (mut passed_names, mut cut_names) = (BTreeSet::new(), BTreeSet::new());
        super::names_mentioned(passed, &|_| false, &mut passed_names);
        super::names_mentioned(cut, &|_| false, &mut cut_names);
        let crosses = |w: &BTreeSet<String>, m: &BTreeSet<String>| w.iter().any(|n| m.contains(n));
        if jumps || crosses(&super::assigned_in(passed), &cut_names) || crosses(&super::assigned_in(cut), &passed_names) {
            return None;
        }
    }
    Some(EventCut { at, from, events })
}

/// What a step does for one parameter value only, a period of 1. Such a
/// handle's `nextEvent` is 0, so `update` leaves its step for the arm, and the
/// step tests neither for it nor for the ceiling. `peek` tests no count and
/// keeps it.
#[derive(Debug, Clone)]
pub struct RareArm {
    /// The arm's test over Open's own parameters.
    pub guard: Expr,
    /// The arm over the names a frame reads, falling through. `None` where the
    /// test sits among the step's own statements: past `nextEvent`, `update` then
    /// runs the whole step, its test in place.
    pub body: Option<Vec<Statement>>,
}

/// The rare arm of a plain loop without countdowns.
#[must_use]
pub fn rare_exit(m: &super::StreamModel, names: &dyn super::NameMap) -> Option<RareArm> {
    if !m.periodic.is_empty() || m.identity_hoisted {
        return None;
    }
    if m.identity.is_none() {
        let transition = super::build_transition(m, names).ok()?;
        let (_, param) = period_one_test(m, &transition, names)?;
        return Some(RareArm { guard: eq_one(param), body: None });
    }
    let Statement::If { mut then_body, .. } = super::identity_step_branch(m, names)? else { return None };
    assert!(matches!(then_body.pop(), Some(Statement::Return { value: None })), "an identity arm returns");
    Some(RareArm { guard: m.identity.as_ref()?.condition.clone(), body: Some(then_body) })
}

fn eq_one(name: String) -> Expr {
    Expr::BinOp(Box::new(Expr::Var(name)), BinOp::Eq, Box::new(Expr::IntLiteral(1)))
}

/// The one top-level `if( <period> == 1 )` of `transition`, by its position and
/// the parameter it tests, which Open must not write: `nextEvent` is set from
/// the parameter, the step reads the field.
fn period_one_test(m: &super::StreamModel, transition: &[Statement], names: &dyn super::NameMap) -> Option<(usize, String)> {
    let written = super::assigned_in(m.body);
    let mut hits = transition.iter().enumerate().filter_map(|(at, s)| {
        let Statement::If { condition, then_body, else_body, .. } = s else { return None };
        let mut returns = !else_body.is_empty();
        for_each_stmt(then_body, &mut |s| returns |= matches!(s, Statement::Return { .. }));
        if returns {
            return None;
        }
        let param = m.func.optional_inputs.iter().find(|p| *condition == eq_one(names.state(&p.name)))?;
        (!written.contains(&param.name)).then(|| (at, param.name.clone()))
    });
    match (hits.next(), hits.next()) {
        (Some(hit), None) => Some(hit),
        _ => None,
    }
}

/// The rare arm of a two-mode plan: its first mode, where that is a period of 1.
#[must_use]
pub fn rare_mode(d: &super::DualModePlan, names: &dyn super::NameMap) -> Option<RareArm> {
    matches!(d.predicate, Expr::BinOp(_, BinOp::Eq, _)).then(|| rare_mode_up_to_one(d, names))?
}

/// [`rare_mode`], a mode written `<period> <= 1` included.
#[must_use]
pub fn rare_mode_up_to_one(d: &super::DualModePlan, names: &dyn super::NameMap) -> Option<RareArm> {
    let Expr::BinOp(p, BinOp::Eq | BinOp::LessEq, one) = &d.predicate else { return None };
    let period_one = matches!((p.as_ref(), one.as_ref()), (Expr::Var(_), Expr::IntLiteral(1)));
    if !period_one || d.mode_a.identity.is_some() || !d.mode_a.periodic.is_empty() || !d.mode_b.periodic.is_empty() {
        return None;
    }
    let body = super::build_transition(&d.mode_a, names).ok()?;
    let mut returns = false;
    for_each_stmt(&body, &mut |s| returns |= matches!(s, Statement::Return { .. }));
    (!returns).then(|| RareArm { guard: d.predicate.clone(), body: Some(body) })
}

/// `transition` as `frame` renders it.
#[must_use]
pub fn frame_transition(
    model: &super::StreamModel,
    transition: Vec<Statement>,
    names: &dyn super::NameMap,
    frame: EventFrame,
) -> Vec<Statement> {
    if frame == EventFrame::Whole {
        return transition;
    }
    if model.periodic.is_empty() {
        if model.identity.is_none() {
            let (at, _) = period_one_test(model, &transition, names).expect("a hot frame without an event leaves out a period's test");
            let mut out = transition;
            out.remove(at);
            return out;
        }
        let Some(Statement::If { condition: guard, .. }) = super::identity_step_branch(model, names) else {
            panic!("a hot frame without an event leaves out the period-1 exit")
        };
        assert!(matches!(&transition[0], Statement::If { condition, .. } if *condition == guard), "the period-1 exit leads the step");
        return transition[1..].to_vec();
    }
    let ev = cut(model, &transition, names).expect("a hot frame renders a model whose event is cut");
    let n = ev.events.len();
    let mut out = transition;
    out.drain(ev.from..ev.from + n);
    out
}

/// `text` with the state place `from` (as in `sp.`) read through `to`.
pub fn rebase_state(text: &str, from: &str, to: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(from) {
        let joined = rest[..at].chars().next_back().is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '.');
        out.push_str(&rest[..at]);
        out.push_str(if joined { from } else { to });
        rest = &rest[at + from.len()..];
    }
    out.push_str(rest);
    out
}

/// `text` with `add(indent)` after each line setting `sp.outRangeCount`, or
/// inside the `retCode` success test that follows it: a rejected open's state
/// is half built and must never be refreshed.
pub fn after_open_count(text: &str, add: &dyn Fn(&str) -> String) -> String {
    let mut out = String::new();
    let mut lines = text.lines().peekable();
    while let Some(line) = lines.next() {
        out.push_str(line);
        out.push('\n');
        let code = line.trim_start();
        if !code.starts_with("sp.outRangeCount = ") {
            continue;
        }
        let pad = &line[..line.len() - code.len()];
        let gated = lines.peek().is_some_and(|l| {
            let l = l.trim_start();
            l.starts_with("if( retCode == ") || l.starts_with("if (retCode === ")
        });
        if !gated {
            out.push_str(&add(pad));
            continue;
        }
        out.push_str(lines.next().unwrap());
        out.push('\n');
        if let Some(body) = lines.peek() {
            out.push_str(&add(&body[..body.len() - body.trim_start().len()]));
        }
    }
    if !text.ends_with('\n') {
        out.pop();
    }
    out
}

/// `text` with `add(indent)` after every statement line that opens with `lead`.
pub fn after_lines(text: &str, lead: &str, add: &dyn Fn(&str) -> String) -> String {
    let mut out = String::new();
    for line in text.lines() {
        out.push_str(line);
        out.push('\n');
        let code = line.trim_start();
        if code.starts_with(lead) {
            out.push_str(&add(&line[..line.len() - code.len()]));
        }
    }
    if !text.ends_with('\n') {
        out.pop();
    }
    out
}

/// State through `sp->`, the input's history through the tape: enough to find
/// a tape frame's event, which every backend's names find alike.
struct TapeProbe(super::TapeNames);

impl super::NameMap for TapeProbe {
    fn state(&self, name: &str) -> String {
        format!("sp->{name}")
    }
    fn bar(&self, array: &str) -> String {
        array.to_string()
    }
    fn output(&self, name: &str) -> Expr {
        Expr::PointerDeref(name.to_string())
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        format!("sp->ring_{var}_{array}")
    }
    fn ring_pos(&self, var: &str) -> String {
        format!("sp->ringPos_{var}")
    }
    fn ring_lag(&self, var: &str) -> String {
        format!("sp->ringLag_{var}")
    }
    fn ring_cap(&self, var: &str) -> String {
        format!("sp->ringCap_{var}")
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        format!("sp->win_{var}_{array}")
    }
    fn win_pos(&self, var: &str) -> String {
        format!("sp->winPos_{var}")
    }
    fn win_cap(&self, var: &str) -> String {
        format!("sp->winCap_{var}")
    }
    fn circ_buf(&self, storage: &str) -> String {
        format!("sp->cb_{storage}")
    }
    fn extrema_buf(&self, array: &str) -> String {
        format!("sp->x_{array}")
    }
    fn extrema_mask(&self) -> String {
        "sp->xMask".to_string()
    }
    fn tape(&self) -> Option<super::TapeNames> {
        Some(self.0.clone())
    }
}

/// Whether a period bank steps `model`'s tape frame without its event: the
/// frame is then the plain step, and the bank runs the member's tape event
/// after the step whenever its countdown runs out, which happens at least at
/// every step that lands the count on a multiple of the interval.
#[must_use]
pub fn leaves_tape_event(model: &super::StreamModel, input: &str) -> bool {
    let names = TapeProbe(super::TapeNames::new(input));
    single_value(model)
        && super::build_transition(model, &names).is_ok_and(|t| {
            cut(model, &t, &names).is_some_and(|ev| ev.events.len() == 1 && ev.events[0].assigns.len() == 1)
        })
}

/// One countdown at residue 0: the shape a tape frame and a bank countdown
/// render.
#[must_use]
pub fn single_value(model: &super::StreamModel) -> bool {
    model.periodic.len() == 1 && model.periodic[0].residue.is_none()
}
