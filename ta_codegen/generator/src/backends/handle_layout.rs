//! Which real fields of a plain or dual-mode stream handle Go, C, C# and Rust
//! declare apart from the rest. arm64 stores two adjacent reals as one pair,
//! and a pair waits for its later half: a field `Update` fills from the bar
//! alone, stored beside a value it computes last, makes the next bar's read of
//! that field wait for this bar's whole chain. Those backends keep a
//! [`lead_fields`] member from sitting next to a real `Update` stores that is not
//! one; the C# backend's `part_reals` names its two exceptions.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use crate::ir::{BinOp, Expr, FuncDef, ParamType, Statement, VarType};
use crate::streaming::{self, StreamModel};

use super::builtins::MathFn;
use super::select_rule;

/// State through `sp.`, bars bare, and each output as its `sp.cur_<name>`
/// field, so an output classifies like any other field.
struct Names;

impl streaming::NameMap for Names {
    fn state(&self, name: &str) -> String {
        format!("sp.{name}")
    }
    fn bar(&self, array: &str) -> String {
        array.to_string()
    }
    fn output(&self, name: &str) -> Expr {
        Expr::Var(format!("sp.cur_{name}"))
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        format!("sp.ring_{var}_{array}")
    }
    fn ring_pos(&self, var: &str) -> String {
        format!("sp.ringPos_{var}")
    }
    fn ring_lag(&self, var: &str) -> String {
        format!("sp.ringLag_{var}")
    }
    fn ring_cap(&self, var: &str) -> String {
        format!("sp.ringCap_{var}")
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        format!("sp.win_{var}_{array}")
    }
    fn win_pos(&self, var: &str) -> String {
        format!("sp.winPos_{var}")
    }
    fn win_cap(&self, var: &str) -> String {
        format!("sp.winCap_{var}")
    }
    fn circ_buf(&self, storage: &str) -> String {
        format!("sp.cb_{storage}")
    }
    fn extrema_buf(&self, array: &str) -> String {
        format!("sp.x_{array}")
    }
    fn extrema_mask(&self) -> String {
        "sp.xMask".to_string()
    }
}

/// The scalar real fields of the handle of a plain or dual-mode tier over
/// `models`, by the name Go, C and Rust declare them under.
fn real_fields(func: &FuncDef, models: &[&StreamModel]) -> BTreeSet<String> {
    let real_out = |name: &str| func.outputs.iter().any(|o| o.name == name && o.param_type != ParamType::Integer);
    let mut out: BTreeSet<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .chain(func.private_extra_params.iter().filter(|(_, t)| t == "double").map(|(n, _)| n.clone()))
        .chain(func.outputs.iter().filter(|o| real_out(&o.name)).map(|o| format!("cur_{}", o.name)))
        .collect();
    for m in models {
        out.extend(m.state.iter().filter(|(_, t)| *t == VarType::Real).map(|(n, _)| n.clone()));
        out.extend(m.out_feedback.iter().filter(|n| real_out(n)).map(|n| format!("lastOut_{n}")));
        out.extend(m.lags.iter().flat_map(|l| (1..=l.depth).map(|k| StreamModel::lag_field(&l.array, k))));
    }
    out
}

/// The real fields every store of which takes a value computed from the bar
/// alone, or the previous value of another such field, over the transitions of
/// `models` (both modes of a dual-mode tier). Arithmetic on a field's previous
/// value does not count, however short: its store is one link of a chain from
/// bar to bar. The condition a store sits under is not read. Empty when no
/// other real field is stored, as nothing is then left to keep apart.
#[must_use]
pub fn lead_fields(func: &FuncDef, models: &[&StreamModel]) -> BTreeSet<String> {
    fn defs<'s>(block: &'s [Statement], out: &mut HashMap<&'s str, Vec<Option<&'s Expr>>>) {
        for st in block {
            match st {
                Statement::Assign { target: Expr::Var(v), value, compound } => out.entry(v).or_default().push((!compound).then_some(value)),
                Statement::VarDecl { name, init: Some(e), .. } => out.entry(name).or_default().push(Some(e)),
                _ => {}
            }
            for b in select_rule::nested(st).into_iter().chain(select_rule::loop_body(st)) {
                defs(b, out);
            }
        }
    }
    fn of_bar(e: &Expr, known: &dyn Fn(&str) -> bool) -> bool {
        match e {
            Expr::Literal(_) | Expr::IntLiteral(_) => true,
            Expr::Var(n) => known(n),
            Expr::Cast(_, x) | Expr::Neg(x) => of_bar(x, known),
            Expr::BinOp(l, BinOp::Add | BinOp::Sub | BinOp::Mul | BinOp::Div, r) => of_bar(l, known) && of_bar(r, known),
            Expr::FuncCall(n, args) => MathFn::from_name(n).is_some() && args.iter().all(|a| of_bar(a, known)),
            _ => false,
        }
    }
    let transitions: Vec<Vec<Statement>> = models
        .iter()
        .map(|m| streaming::build_transition(m, &Names).unwrap_or_else(|e| panic!("streaming transition: {e}")))
        .collect();
    let mut all = HashMap::new();
    for t in &transitions {
        defs(t, &mut all);
    }
    let bars: BTreeSet<String> = streaming::input_array_names(func).into_iter().collect();
    // `bar`: locals computed from the bar alone. `held`: those, and every name
    // that only copies a held one.
    let (mut bar, mut held): (BTreeSet<&str>, BTreeSet<&str>) = (BTreeSet::new(), BTreeSet::new());
    loop {
        let fixed = |n: &str| n.starts_with("sp.") && !all.contains_key(n);
        let computed = |e: &Expr| of_bar(e, &|n| bars.contains(n) || bar.contains(n) || fixed(n));
        let copy = |e: &Expr| matches!(select_rule::bare(e), Expr::Var(n) if held.contains(n.as_str()));
        let more: Vec<(&str, bool)> = all
            .iter()
            .filter(|(name, _)| !held.contains(*name))
            .filter_map(|(name, values)| {
                let from_bar = values.iter().all(|v| v.is_some_and(computed));
                (from_bar || values.iter().all(|v| v.is_some_and(|e| computed(e) || copy(e)))).then_some((*name, from_bar))
            })
            .collect();
        if more.is_empty() {
            break;
        }
        for (name, from_bar) in more {
            held.insert(name);
            if from_bar && !name.starts_with("sp.") {
                bar.insert(name);
            }
        }
    }
    let (lead, rest): (Vec<String>, Vec<String>) =
        real_fields(func, models).into_iter().partition(|f| held.contains(format!("sp.{f}").as_str()));
    if !rest.iter().any(|f| all.contains_key(format!("sp.{f}").as_str())) {
        return BTreeSet::new();
    }
    lead.into_iter().collect()
}

/// Which state fields the per-bar transition of a stream stores and reads.
#[derive(Debug, Default)]
pub struct StepAccess {
    /// The fields some store of the transition targets.
    pub stored: BTreeSet<String>,
    /// The fields the transition reads anywhere, a compound store's own target
    /// and an element store's array included.
    pub read: BTreeSet<String>,
    /// The real fields this analysis covers; a real outside it is unclassified.
    pub known: BTreeSet<String>,
    /// Each field a store of another field's next value reads beside its previous
    /// one, by the ordinal of the first such store.
    pub recurrence: BTreeMap<String, usize>,
    /// The fields that multiply two stored fields or more in one transition.
    pub shared_factor: BTreeSet<String>,
}

/// [`StepAccess`] over the transitions of `models` (both modes of a
/// dual-mode tier), by the name Go, C and Rust declare each field under.
#[must_use]
pub fn step_access(func: &FuncDef, models: &[&StreamModel]) -> StepAccess {
    fn field(n: &str) -> Option<String> {
        n.strip_prefix("sp.").map(str::to_string)
    }
    fn note(e: &Expr, acc: &mut StepAccess) {
        streaming::walk_expr(e, &mut |x| match x {
            Expr::Var(n) | Expr::PointerDeref(n) | Expr::ArrayAccess(n, _) => acc.read.extend(field(n)),
            Expr::PostIncrement(i) | Expr::PostDecrement(i) | Expr::PreIncrement(i) | Expr::PreDecrement(i) => {
                if let Expr::Var(n) | Expr::PointerDeref(n) | Expr::ArrayAccess(n, _) = i.as_ref() {
                    acc.stored.extend(field(n));
                }
            }
            _ => {}
        });
    }
    fn scan(block: &[Statement], acc: &mut StepAccess) {
        for st in block {
            match st {
                Statement::Assign { target, value, compound } => {
                    match target {
                        Expr::Var(n) | Expr::PointerDeref(n) => {
                            if let Some(own) = field(n) {
                                let mut reads = Vec::new();
                                streaming::walk_expr(value, &mut |x| if let Expr::Var(v) = x { reads.extend(field(v)) });
                                if *compound || reads.contains(&own) {
                                    let at = acc.recurrence.values().max().map_or(0, |k| k + 1);
                                    for v in reads.into_iter().filter(|v| *v != own) {
                                        acc.recurrence.entry(v).or_insert(at);
                                    }
                                }
                            }
                            acc.stored.extend(field(n));
                            if *compound {
                                acc.read.extend(field(n));
                            }
                        }
                        other => {
                            note(other, acc);
                            if let Expr::ArrayAccess(n, _) = other {
                                acc.stored.extend(field(n));
                            }
                        }
                    }
                    note(value, acc);
                }
                Statement::VarDecl { init: Some(e), .. } | Statement::Expr(e) | Statement::Return { value: Some(e) } => note(e, acc),
                Statement::While { condition, .. } | Statement::DoWhile { condition, .. } | Statement::If { condition, .. } => note(condition, acc),
                Statement::For { count, .. } => note(count, acc),
                Statement::Switch { expr, .. } => note(expr, acc),
                Statement::ForC { init, condition, update, .. } => {
                    scan(std::slice::from_ref(init.as_ref()), acc);
                    scan(std::slice::from_ref(update.as_ref()), acc);
                    note(condition, acc);
                }
                _ => {}
            }
            for b in select_rule::nested(st).into_iter().chain(select_rule::loop_body(st)) {
                scan(b, acc);
            }
        }
    }
    let mut acc = StepAccess { known: real_fields(func, models), ..StepAccess::default() };
    for m in models {
        let transition = streaming::build_transition(m, &Names).unwrap_or_else(|e| panic!("streaming transition: {e}"));
        scan(&transition, &mut acc);
        let mut totals: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for st in &transition {
            streaming::walk_stmt_exprs(st, &mut |e| {
                streaming::walk_expr(e, &mut |x| {
                    if let Expr::BinOp(l, BinOp::Mul, r) = x {
                        if let (Expr::Var(l), Expr::Var(r)) = (l.as_ref(), r.as_ref()) {
                            for (factor, total) in [(l, r), (r, l)] {
                                if let (Some(factor), Some(total)) = (field(factor), field(total)) {
                                    totals.entry(factor).or_default().insert(total);
                                }
                            }
                        }
                    }
                });
            });
        }
        let stored = &acc.stored;
        acc.shared_factor.extend(totals.into_iter().filter(|(_, t)| t.iter().filter(|n| stored.contains(*n)).count() > 1).map(|(f, _)| f));
    }
    acc
}
