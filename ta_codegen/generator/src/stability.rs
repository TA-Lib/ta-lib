//! Numerical-stability classification, derived rather than declared.
//!
//! The YAML `unstable_period` flag answers the ABI question — *does this function own a
//! tunable unstable period?* — which is what `TA_FUNC_FLG_UNST_PER` has always meant. The
//! documentation asks a different question: *can I compare this value across
//! different-length windows?* Those answers diverge, and the divergence is invisible in the
//! YAML:
//!
//! * `DEMA` declares nothing, but its lookback is `ema_lookback(period) * 2` — raise EMA's
//!   unstable period and DEMA's output moves. Same for TEMA, TRIX, MACD, MACDFIX, ADOSC
//!   (all through EMA), ADXR (through ADX) and STOCHRSI (through RSI).
//! * `BBANDS` is stable with one MA type and unstable with another, because `ma()`
//!   dispatches at run time. No static flag can express that.
//!
//! So stability is computed here from the call graph the parser already produces, and the
//! `ma()` dispatcher is treated as a *barrier*: reaching it means "depends on the MA type
//! selected", not "unstable", because which arm runs is the caller's choice.
//!
//! The walkers below deliberately match every `Statement`/`Expr` variant with no catch-all.
//! A missed variant would silently hide a call and publish "Start-Independent" for a
//! function that is not — so adding an IR variant must break this build, not this claim.

use std::collections::{BTreeSet, HashMap, HashSet};

use crate::backends::builtins::SpecialBuiltin;
use crate::ir::{Expr, FuncDef, LookbackExpr, ParamType, Statement};

/// The dynamic moving-average dispatcher. Calls into it are MA-type-conditional.
const MA_DISPATCHER: &str = "ma";

/// Why a function's output depends on how much history precedes it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Stability {
    /// Declares `unstable_period`: it owns a `TA_FUNC_UNST_*` id of its own.
    pub intrinsic: bool,
    /// Reaches an intrinsically-unstable function through hard-coded calls, or reads its
    /// id directly. Names are upper-case function names (`EMA`), sorted; empty when there is
    /// no such path.
    pub inherited_from: Vec<String>,
    /// Takes an MAType parameter, or reaches `ma()`: some MA types carry an unstable
    /// period, so stability is the caller's choice.
    pub matype_dependent: bool,
    /// Declares `path_dependent`: may never converge (a running accumulation).
    pub path_dependent: bool,
}

impl Stability {
    /// True when the output is unstable whatever the caller passes.
    #[must_use]
    pub fn unconditional(&self) -> bool {
        self.intrinsic || !self.inherited_from.is_empty()
    }
}

/// Classify every function. Keyed by upper-case function name.
#[must_use]
pub fn classify(funcs: &[FuncDef]) -> HashMap<String, Stability> {
    let intrinsic: HashSet<String> = funcs
        .iter()
        .filter(|f| f.flags.iter().any(|x| x == "unstable_period"))
        .map(|f| f.name.to_lowercase())
        .collect();
    let known: HashSet<String> = funcs.iter().map(|f| f.name.to_lowercase()).collect();
    let analysed: HashMap<String, (BTreeSet<String>, bool)> =
        funcs.iter().map(|f| (f.name.to_lowercase(), lookback_callees(f, &known))).collect();
    let callees: HashMap<String, BTreeSet<String>> =
        analysed.iter().map(|(k, v)| (k.clone(), v.0.clone())).collect();

    let mut out = HashMap::new();
    for f in funcs {
        let me = f.name.to_lowercase();
        let mut st = Stability {
            intrinsic: intrinsic.contains(&me),
            path_dependent: f.flags.iter().any(|x| x == "path_dependent"),
            matype_dependent: takes_matype(f)
                || analysed.get(&f.name.to_lowercase()).is_some_and(|(_, c)| *c),
            inherited_from: Vec::new(),
        };

        // Breadth-first over hard-coded calls. `ma()` is a barrier: it is reached, not
        // entered, because its arms are selected by the caller's MAType argument.
        let mut seen: HashSet<String> = HashSet::from([me.clone()]);
        let mut queue: Vec<String> = callees.get(&me).into_iter().flatten().cloned().collect();
        let mut found: BTreeSet<String> = BTreeSet::new();
        while let Some(next) = queue.pop() {
            if next == MA_DISPATCHER {
                st.matype_dependent = true;
                continue;
            }
            if !seen.insert(next.clone()) {
                continue;
            }
            if intrinsic.contains(&next) {
                found.insert(next.to_uppercase());
                continue; // Naming the nearest cause is enough; do not walk past it.
            }
            queue.extend(callees.get(&next).into_iter().flatten().cloned());
        }
        st.inherited_from = found.into_iter().collect();
        out.insert(f.name.clone(), st);
    }
    out
}

/// Does this function expose an MAType parameter the caller can set?
pub(crate) fn takes_matype(func: &FuncDef) -> bool {
    func.optional_inputs
        .iter()
        .any(|o| matches!(&o.param_type, ParamType::Enum(e) if e == "MAType"))
}

/// The functions this one's **lookback** calls, split into unconditional calls and calls
/// predicated on an MAType parameter.
///
/// The lookback, not the body, is what matters: an unstable period manifests as lookback
/// growth (`ema_lookback` = `period - 1 + TA_UNSTABLE(TA_FUNC_UNST_EMA, ...)`), so a
/// function inherits instability exactly when its own lookback defers to another's. Two
/// consequences this gets right that a body scan does not:
///
/// * `SAR` calls `minus_dm(..., 1, ...)` in its body, but `minus_dm_lookback` short-circuits
///   to 1 for `period <= 1` without consulting the unstable period — and SAR's lookback
///   never calls it. No inheritance, which is what measuring the library confirms.
/// * `MACDEXT` delegates to `macd` only when all three MA types are EMA, and `MA` reaches
///   its arms through `switch(optInMAType)`. Both are the caller's choice, so they land in
///   the conditional bucket instead of being reported as hard-coded.
fn lookback_callees(func: &FuncDef, known: &HashSet<String>) -> (BTreeSet<String>, bool) {
    let matype_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|o| matches!(&o.param_type, ParamType::Enum(e) if e == "MAType"))
        .map(|o| o.name.clone())
        .collect();
    let mut names = BTreeSet::new();
    let mut conditional = BTreeSet::new();
    if let Some(LookbackExpr::Code(stmts)) = &func.lookback {
        for s in stmts {
            walk_stmt_predicated(s, &matype_params, false, &mut names, &mut conditional);
        }
    }
    let resolve = |set: &BTreeSet<String>| -> BTreeSet<String> {
        set.iter()
            .filter_map(|raw| {
                let base = raw
                    .strip_suffix("_lookback")
                    .or_else(|| raw.strip_suffix("_private"))
                    .unwrap_or(raw);
                known.contains(base).then(|| base.to_string())
            })
            .collect()
    };
    let unconditional = resolve(&names);
    let has_conditional = !resolve(&conditional).is_empty();
    (unconditional, has_conditional)
}

/// Walk a lookback statement, routing calls into `plain` or `predicated` depending on
/// whether they sit under a condition that tests an MAType parameter.
fn walk_stmt_predicated(
    stmt: &Statement,
    matype_params: &[String],
    under_matype: bool,
    plain: &mut BTreeSet<String>,
    predicated: &mut BTreeSet<String>,
) {
    let mentions_matype = |e: &Expr| {
        let mut vars = BTreeSet::new();
        collect_vars(e, &mut vars);
        matype_params.iter().any(|p| vars.contains(p))
    };
    match stmt {
        Statement::Switch { expr, cases, default } => {
            let cond = under_matype || mentions_matype(expr);
            for s in cases.iter().flat_map(|(_, b)| b).chain(default) {
                walk_stmt_predicated(s, matype_params, cond, plain, predicated);
            }
        }
        Statement::If { condition, then_body, else_body, .. } => {
            let cond = under_matype || mentions_matype(condition);
            for s in then_body.iter().chain(else_body.iter()) {
                walk_stmt_predicated(s, matype_params, cond, plain, predicated);
            }
        }
        other => {
            let mut found = BTreeSet::new();
            walk_stmt(other, &mut found);
            if under_matype {
                predicated.extend(found);
            } else {
                plain.extend(found);
            }
        }
    }
}

/// Every variable name appearing in an expression.
pub(crate) fn collect_vars(expr: &Expr, out: &mut BTreeSet<String>) {
    match expr {
        Expr::Var(v) | Expr::PointerDeref(v) => {
            out.insert(v.clone());
        }
        Expr::ArrayAccess(v, i) => {
            out.insert(v.clone());
            collect_vars(i, out);
        }
        Expr::FuncCall(_, args) => {
            for a in args {
                collect_vars(a, out);
            }
        }
        Expr::BinOp(a, _, b) => {
            collect_vars(a, out);
            collect_vars(b, out);
        }
        Expr::Ternary(a, b, c) => {
            collect_vars(a, out);
            collect_vars(b, out);
            collect_vars(c, out);
        }
        Expr::Cast(_, e)
        | Expr::Not(e)
        | Expr::Neg(e)
        | Expr::BitwiseNot(e)
        | Expr::AddressOf(e)
        | Expr::PostIncrement(e)
        | Expr::PostDecrement(e)
        | Expr::PreIncrement(e)
        | Expr::PreDecrement(e) => collect_vars(e, out),
        Expr::Literal(_) | Expr::IntLiteral(_) => {}
    }
}


/// Collect every `FuncCall` name reachable from a statement, as `walk_expr` does.
///
/// Exhaustive by construction — see the module note on why there is no `_` arm.
fn walk_stmt(stmt: &Statement, out: &mut BTreeSet<String>) {
    match stmt {
        Statement::VarDecl { init, .. } => {
            if let Some(e) = init {
                walk_expr(e, out);
            }
        }
        Statement::Assign { target, value, .. } => {
            walk_expr(target, out);
            walk_expr(value, out);
        }
        Statement::While { condition, body } | Statement::DoWhile { condition, body } => {
            walk_expr(condition, out);
            for s in body {
                walk_stmt(s, out);
            }
        }
        Statement::For { count, body, .. } => {
            walk_expr(count, out);
            for s in body {
                walk_stmt(s, out);
            }
        }
        Statement::ForC { init, condition, update, body } => {
            walk_stmt(init, out);
            walk_stmt(update, out);
            walk_expr(condition, out);
            for s in body {
                walk_stmt(s, out);
            }
        }
        Statement::If { condition, then_body, else_body, .. } => {
            walk_expr(condition, out);
            for s in then_body.iter().chain(else_body.iter()) {
                walk_stmt(s, out);
            }
        }
        Statement::Switch { expr, cases, default } => {
            walk_expr(expr, out);
            for (_, body) in cases {
                for s in body {
                    walk_stmt(s, out);
                }
            }
            for s in default {
                walk_stmt(s, out);
            }
        }
        Statement::Block { body } => {
            for s in body {
                walk_stmt(s, out);
            }
        }
        Statement::Return { value } => {
            if let Some(e) = value {
                walk_expr(e, out);
            }
        }
        Statement::Expr(e) => walk_expr(e, out),
        Statement::CircBuf(_)
        | Statement::UnrollHint { .. }
        | Statement::Comment(_)
        | Statement::Break
        | Statement::Continue => {}
    }
}

/// The function, upper-case, whose unstable-period id a `TA_UNSTABLE(...)` call
/// reads.
pub(crate) fn unstable_period_owner(expr: &Expr) -> Option<String> {
    let Expr::FuncCall(name, args) = expr else { return None };
    if !matches!(SpecialBuiltin::from_name(name), Some(SpecialBuiltin::UnstablePeriod)) {
        return None;
    }
    let Some(Expr::Var(id)) = args.first() else { return None };
    Some(id.strip_prefix("FUNC_UNST_").unwrap_or(id).to_uppercase())
}

/// The function, upper-case, whose id a `TA_UNSTABLE_AUTO(...)` offset reads.
fn unstable_auto_id(expr: &Expr) -> Option<String> {
    let Expr::FuncCall(name, args) = expr else { return None };
    if !matches!(SpecialBuiltin::from_name(name), Some(SpecialBuiltin::UnstableAuto)) {
        return None;
    }
    match args.as_slice() {
        [Expr::Var(id), _] => Some(id.strip_prefix("FUNC_UNST_").unwrap_or(id).to_uppercase()),
        _ => Some(format!("<{} argument(s)>", args.len())),
    }
}

/// Collect every `FuncCall` name reachable from an expression, plus the owner of every
/// unstable-period id it reads.
fn walk_expr(expr: &Expr, out: &mut BTreeSet<String>) {
    match expr {
        Expr::FuncCall(name, args) => {
            out.insert(name.clone());
            if let Some(owner) = unstable_period_owner(expr) {
                out.insert(owner.to_lowercase());
            }
            for a in args {
                walk_expr(a, out);
            }
        }
        Expr::BinOp(a, _, b) => {
            walk_expr(a, out);
            walk_expr(b, out);
        }
        Expr::Ternary(a, b, c) => {
            walk_expr(a, out);
            walk_expr(b, out);
            walk_expr(c, out);
        }
        Expr::ArrayAccess(_, i) => walk_expr(i, out),
        Expr::Cast(_, e)
        | Expr::Not(e)
        | Expr::Neg(e)
        | Expr::BitwiseNot(e)
        | Expr::AddressOf(e)
        | Expr::PostIncrement(e)
        | Expr::PostDecrement(e)
        | Expr::PreIncrement(e)
        | Expr::PreDecrement(e) => walk_expr(e, out),
        Expr::Literal(_) | Expr::IntLiteral(_) | Expr::Var(_) | Expr::PointerDeref(_) => {}
    }
}

/// Refuse an Auto offset anywhere but the lookback of a function that inherits its id.
///
/// The offset is how a function sizes the Auto count for what it does with its source's
/// value; on an id its lookback does not already depend on, it would make that id change
/// a lookback the stability class says it cannot.
fn validate_auto_offsets(funcs: &[FuncDef], helpers: &crate::helper_registry::HelperRegistry) -> Vec<String> {
    // Counted in the debug text for the reason `validate_unstable_reads` gives.
    fn count<T: std::fmt::Debug>(tree: &T) -> usize {
        format!("{tree:?}").matches("FuncCall(\"UNSTABLE_AUTO\"").count()
    }
    let classes = classify(funcs);
    let mut errors = Vec::new();
    for f in funcs {
        let name = f.name.to_uppercase();
        let private = if f.has_explicit_private { count(&f.private_body) } else { 0 };
        for (place, n) in [
            ("the body", count(&f.body)),
            ("the private body", private),
            ("the display shift", count(&f.display_shift)),
            ("an alternate body", count(&f.alternates)),
            ("a private parameter initializer", count(&f.private_param_init)),
        ] {
            if n > 0 {
                errors.push(format!("{name}: {place} reads an Auto offset; only a lookback may"));
            }
        }
        let Some(LookbackExpr::Code(stmts)) = &f.lookback else { continue };
        let mut offsets = Vec::new();
        for s in stmts {
            crate::streaming::walk_stmt_exprs(s, &mut |top| {
                crate::streaming::walk_expr(top, &mut |e| offsets.extend(unstable_auto_id(e)));
            });
        }
        if offsets.len() != count(stmts) {
            errors.push(format!("{name}: the lookback reads an Auto offset where the gate cannot name it"));
        }
        // A call in the offset would itself count as inheriting the id it reaches.
        for s in stmts {
            crate::streaming::walk_stmt_exprs(s, &mut |top| {
                crate::streaming::walk_expr(top, &mut |e| {
                    let Expr::FuncCall(callee, args) = e else { return };
                    if callee != "UNSTABLE_AUTO" {
                        return;
                    }
                    if format!("{args:?}").contains("_lookback\"") {
                        errors.push(format!("{name}: an Auto offset calls a lookback; write it from the parameters"));
                    }
                    // The C backend computes it in a function that sees the parameters only.
                    // A name with a capital first is a constant: an enum value, a default.
                    for arg in args.iter().skip(1) {
                        crate::streaming::walk_expr(arg, &mut |inner| {
                            let (Expr::Var(var) | Expr::ArrayAccess(var, _) | Expr::PointerDeref(var)) = inner else {
                                return;
                            };
                            let constant = matches!(inner, Expr::Var(_)) && var.starts_with(|c: char| c.is_ascii_uppercase());
                            if !constant && !f.optional_inputs.iter().any(|o| &o.name == var) {
                                errors.push(format!(
                                    "{name}: an Auto offset reads `{var}`; write it from the parameters, K and X"
                                ));
                            }
                        });
                    }
                });
            });
        }
        let inherited = classes.get(&f.name).map(|c| c.inherited_from.as_slice()).unwrap_or_default();
        for id in offsets {
            if !inherited.contains(&id) {
                errors.push(format!(
                    "{name}: the lookback takes an Auto offset on TA_FUNC_UNST_{id}, an id it does not inherit; call the owner's lookback first"
                ));
            }
        }
    }
    for helper in helpers.iter() {
        if count(&helper.body) > 0 {
            errors.push(format!("helpers/{}: reads an Auto offset; only a lookback may", helper.name));
        }
    }
    errors
}

/// Refuse an EMA-variation read in a lookback, a display shift or a helper (which a
/// lookback may call): the setting may change values, never which bar is first.
fn validate_ema_variation_reads(funcs: &[FuncDef], helpers: &crate::helper_registry::HelperRegistry) -> Vec<String> {
    // Counted in the debug text for the reason `validate_unstable_reads` gives.
    fn count<T: std::fmt::Debug>(tree: &T) -> usize {
        format!("{tree:?}").matches(&format!("FuncCall(\"{}\"", crate::backends::builtins::EMA_VARIATION)).count()
    }
    let mut errors = Vec::new();
    for f in funcs {
        let name = f.name.to_uppercase();
        for (place, n) in [("the lookback", count(&f.lookback)), ("the display shift", count(&f.display_shift))] {
            if n > 0 {
                errors.push(format!("{name}: {place} reads the EMA variation; no lookback or shift may depend on it"));
            }
        }
    }
    for helper in helpers.iter() {
        if count(&helper.body) > 0 {
            errors.push(format!("helpers/{}: reads the EMA variation; only a function body may", helper.name));
        }
    }
    errors
}

/// Refuse an unstable-period read anywhere but the lookback of the function that owns
/// the id.
///
/// A count that depends on the call's parameters is one number only while it is read in
/// one place; a second site that disagrees with the lookback reads bars the lookback
/// did not reserve, with no error. `funcs` must be the whole corpus: the check that every
/// live id has a reader is wrong over a subset.
pub fn validate_unstable_reads<S: std::hash::BuildHasher>(
    funcs: &[FuncDef],
    helpers: &crate::helper_registry::HelperRegistry,
    enums: &HashMap<String, crate::ir::EnumDef, S>,
) -> Result<(), Vec<String>> {
    // Counted in the IR's debug text, not with a walker: a walker that skips one
    // statement kind would pass a read placed there.
    fn count<T: std::fmt::Debug>(tree: &T) -> usize {
        format!("{tree:?}").matches("FuncCall(\"UNSTABLE_PERIOD\"").count()
    }
    fn in_returns(stmts: &[Statement], count: &dyn Fn(&Statement) -> usize) -> usize {
        stmts
            .iter()
            .map(|s| match s {
                Statement::Return { .. } => count(s),
                _ => crate::streaming::nested_bodies(s).0.into_iter().map(|b| in_returns(b, count)).sum(),
            })
            .sum()
    }
    fn ids(e: &Expr, out: &mut Vec<String>) {
        let Expr::FuncCall(name, args) = e else { return };
        if matches!(SpecialBuiltin::from_name(name), Some(SpecialBuiltin::UnstablePeriod)) {
            // The second argument is the id's Auto rule: a read without one would
            // resolve an Auto level to nothing.
            out.push(match unstable_period_owner(e) {
                Some(id) if args.len() == 2 => id,
                _ => format!("<{} argument(s)>", args.len()),
            });
        }
    }

    let mut errors = validate_auto_offsets(funcs, helpers);
    errors.extend(validate_ema_variation_reads(funcs, helpers));
    let mut read_by_owner = BTreeSet::new();
    for f in funcs {
        let name = f.name.to_uppercase();
        let mut outside = vec![("the body", count(&f.body))];
        if f.has_explicit_private {
            outside.push(("the private body", count(&f.private_body)));
        }
        outside.push(("the display shift", count(&f.display_shift)));
        outside.push(("an alternate body", count(&f.alternates)));
        outside.push(("a private parameter initializer", count(&f.private_param_init)));
        for (place, n) in outside {
            if n > 0 {
                errors.push(format!(
                    "{name}: {place} reads an unstable period; take the count from the function's own lookback instead"
                ));
            }
        }

        let mut in_lookback = Vec::new();
        if let Some(LookbackExpr::Code(stmts)) = &f.lookback {
            for s in stmts {
                crate::streaming::walk_stmt_exprs(s, &mut |top| {
                    let before = in_lookback.len();
                    crate::streaming::walk_expr(top, &mut |e| ids(e, &mut in_lookback));
                    if in_lookback.len() - before > 1 {
                        errors.push(format!("{name}: one lookback expression reads an unstable id more than once"));
                    }
                });
            }
            if in_lookback.len() != count(stmts) {
                errors.push(format!("{name}: the lookback reads an unstable id where the gate cannot name it"));
            }
            // One read per path, held by shape: every read sits in its own return, or
            // there is one read and no return holds it.
            let returned = in_returns(stmts, &|s| count(s));
            let elsewhere = count(stmts) - returned;
            if elsewhere > 1 || (elsewhere == 1 && returned > 0) {
                errors.push(format!(
                    "{name}: the lookback reads an unstable id more than once on a path; read it once, or once in each return"
                ));
            }
        }
        for id in &in_lookback {
            if *id != name {
                errors.push(format!(
                    "{name}: the lookback reads TA_FUNC_UNST_{id}; write TA_UNSTABLE( TA_FUNC_UNST_{name}, <Auto count> ), or call the owner's lookback"
                ));
            }
        }
        let flagged = f.flags.iter().any(|x| x == "unstable_period");
        let owns = in_lookback.contains(&name);
        if owns {
            read_by_owner.insert(name.clone());
        }
        if flagged && !owns {
            errors.push(format!("{name}: flagged unstable_period, but its lookback does not read TA_FUNC_UNST_{name}"));
        }
        if owns && !flagged {
            errors.push(format!("{name}: its lookback reads TA_FUNC_UNST_{name}, but it is not flagged unstable_period"));
        }
    }
    for helper in helpers.iter() {
        if count(&helper.body) > 0 {
            errors.push(format!("helpers/{}: reads an unstable period; only a lookback may", helper.name));
        }
    }
    if let Some(def) = enums.get("FuncUnstId") {
        for v in &def.variants {
            if !v.reserved && !read_by_owner.contains(&v.name.to_uppercase()) {
                errors.push(format!("TA_FUNC_UNST_{}: no lookback reads this id", v.name));
            }
        }
    }
    errors.sort();
    if errors.is_empty() { Ok(()) } else { Err(errors) }
}
