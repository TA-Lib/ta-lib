//! Small local arrays of a Java batch body as plain locals, and the constant
//! counts over them unrolled. A loop outlined by [`super::java_kernel`] is
//! handed its state as arguments: there C2 keeps an array in memory, where a
//! local gets a register. An inner loop left in place stops C2 from lifting
//! its range checks out of the bar loop.

use std::collections::{BTreeMap, BTreeSet};

use crate::ir::{BinOp, Expr, Statement, VarType};
use crate::streaming::{rewrite_stmts, walk_expr, walk_stmt_exprs};

use super::ir_cleanup::recurse;
use super::java_kernel::holds_ring;
use super::lockstep::{int, shifted};

/// The vector registers of the narrowest target: past them, a slot of the array
/// is as good as the spill a local would get.
const REGISTERS: usize = 16;

/// The most passes a constant count is unrolled into.
const PASSES: usize = 5;

pub(crate) fn run(body: &[Statement]) -> Vec<Statement> {
    // A ring names its index and size where no expression shows them.
    if holds_ring(body) {
        return body.to_vec();
    }
    let whole = body
        .iter()
        .filter_map(|s| match s {
            Statement::VarDecl { var_type: VarType::Integer | VarType::Index, name, .. } => Some(name.clone()),
            _ => None,
        })
        .collect();
    locals(&unroll(body, &counters(body), &whole))
}

fn literal(e: &Expr) -> Option<i64> {
    match e {
        Expr::IntLiteral(n) => Some(*n),
        _ => None,
    }
}

fn is_var(e: &Expr, v: &str) -> bool {
    matches!(e, Expr::Var(n) if n == v)
}

/// `v += 1`, `++v`, `v--`, ...
fn moves(s: &Statement, v: &str) -> Option<i64> {
    if let Some((n, d)) = super::lockstep::as_step(s) {
        return (n == v).then_some(d);
    }
    match s {
        Statement::Expr(Expr::PreIncrement(x) | Expr::PostIncrement(x)) if is_var(x, v) => Some(1),
        Statement::Expr(Expr::PreDecrement(x) | Expr::PostDecrement(x)) if is_var(x, v) => Some(-1),
        _ => None,
    }
}

/// The counter of `for( v = a; v <cmp> b; ++v )` with literal bounds, and the
/// values it takes. `None` when the body stores to it, leaves the loop or
/// declares a name, which would outlive its pass.
fn count(s: &Statement) -> Option<(&str, Vec<i64>)> {
    let Statement::ForC { init, condition, update, body } = s else { return None };
    let Statement::Assign { target: Expr::Var(v), value, compound: false } = init.as_ref() else { return None };
    let Expr::BinOp(l, op, r) = condition else { return None };
    let (mut at, end, by) = (literal(value)?, literal(r)?, moves(update, v)?);
    if !is_var(l, v) || super::lockstep::Facts::of(body).assigned.contains(v) || leaves(body) || declares(body) {
        return None;
    }
    let on = |x: i64| match op {
        BinOp::Less => x < end,
        BinOp::LessEq => x <= end,
        BinOp::Greater => x > end,
        BinOp::GreaterEq => x >= end,
        _ => false,
    };
    let mut values = Vec::new();
    while on(at) {
        if values.len() == PASSES {
            return None;
        }
        values.push(at);
        at += by;
    }
    Some((v, values))
}

fn declares(list: &[Statement]) -> bool {
    list.iter().any(|s| {
        matches!(s, Statement::VarDecl { .. })
            || super::select_rule::nested(s).into_iter().chain(super::select_rule::loop_body(s)).any(declares)
    })
}

fn leaves(list: &[Statement]) -> bool {
    list.iter().any(|s| {
        matches!(s, Statement::Break | Statement::Continue | Statement::Return { .. })
            || super::select_rule::nested(s).into_iter().chain(super::select_rule::loop_body(s)).any(leaves)
    })
}

/// The names nothing but constant counts mentions: no read sees the value such
/// a loop leaves.
fn counters(body: &[Statement]) -> BTreeSet<String> {
    fn all(list: &[Statement], inside: &BTreeSet<String>, only: &mut BTreeSet<String>, other: &mut BTreeSet<String>) {
        for s in list {
            if let Some((v, _)) = count(s) {
                only.insert(v.to_string());
                let mut inner = inside.clone();
                inner.insert(v.to_string());
                all(super::select_rule::loop_body(s).unwrap_or(&[]), &inner, only, other);
                continue;
            }
            let mut shell = |e: &Expr| {
                walk_expr(e, &mut |x| {
                    if let Expr::Var(n) | Expr::PointerDeref(n) | Expr::ArrayAccess(n, _) = x {
                        if !inside.contains(n) {
                            other.insert(n.clone());
                        }
                    }
                });
            };
            walk_stmt_exprs(&recurse(s, &|_| Vec::new()), &mut shell);
            for b in super::select_rule::nested(s).into_iter().chain(super::select_rule::loop_body(s)) {
                all(b, inside, only, other);
            }
        }
    }
    let (mut only, mut other) = (BTreeSet::new(), BTreeSet::new());
    all(body, &BTreeSet::new(), &mut only, &mut other);
    only.retain(|v| !other.contains(v));
    only
}

fn unroll(list: &[Statement], counters: &BTreeSet<String>, whole: &BTreeSet<String>) -> Vec<Statement> {
    let mut out = Vec::new();
    for s in list {
        if matches!(s, Statement::VarDecl { name, init: None, .. } if counters.contains(name)) {
            continue;
        }
        let Some((v, values)) = count(s).filter(|(v, _)| counters.contains(*v)) else {
            out.push(recurse(s, &|b| unroll(b, counters, whole)));
            continue;
        };
        let pass = unroll(super::select_rule::loop_body(s).unwrap_or(&[]), counters, whole);
        for k in values {
            out.extend(rewrite_stmts(&pass, &|e| folded(e, v, k, whole), &|s| Some(s)));
        }
    }
    out
}

/// `e` with `v` the constant `k`; `i + k` and `i - k` keep the shape the
/// inputs write them in, so range analysis reads them alike. Only a `whole`
/// `i`: a double plus 0 is not a copy, -0.0 becomes 0.0.
fn folded(e: Expr, v: &str, k: i64, whole: &BTreeSet<String>) -> Expr {
    if is_var(&e, v) {
        return int(k);
    }
    if let Expr::BinOp(left, op @ (BinOp::Add | BinOp::Sub), right) = &e {
        if let (Expr::Var(n), Some(by)) = (left.as_ref(), literal(right)) {
            if whole.contains(n) {
                return shifted(n, if matches!(op, BinOp::Add) { by } else { -by });
            }
        }
    }
    e
}

/// Drops from `sizes` each array `list` uses as anything but literal elements,
/// and collects the other names it mentions.
fn whole_uses(list: &[Statement], sizes: &mut BTreeMap<String, i64>, names: &mut BTreeSet<String>) {
    for s in list {
        walk_stmt_exprs(s, &mut |top| {
            walk_expr(top, &mut |e| match e {
                Expr::ArrayAccess(a, i) => {
                    let ok = matches!(i.as_ref(), Expr::IntLiteral(k) if sizes.get(a).is_some_and(|n| (0..*n).contains(k)));
                    if !ok {
                        sizes.remove(a);
                    }
                }
                Expr::Var(n) | Expr::PointerDeref(n) => {
                    names.insert(n.clone());
                    sizes.remove(n);
                }
                _ => {}
            });
        });
    }
}

/// Each local `double a[n]` read and stored only at literal indices becomes
/// `a_0`, `a_1`, ...
fn locals(body: &[Statement]) -> Vec<Statement> {
    let mut sizes: BTreeMap<String, i64> = BTreeMap::new();
    for s in body {
        if let Statement::VarDecl { var_type: VarType::RealArray(n), name, init: None } = s {
            if let Ok(n) = n.trim().parse::<i64>() {
                sizes.insert(name.clone(), n);
            }
        }
    }
    let mut names = BTreeSet::new();
    whole_uses(body, &mut sizes, &mut names);
    sizes.retain(|a, n| (0..*n).all(|k| !names.contains(&format!("{a}_{k}"))));
    let arrays: BTreeSet<String> = sizes.keys().cloned().collect();
    let split = scalars(body, &sizes);
    let crowded = crowded(&split);
    if crowded.is_empty() {
        return split;
    }
    sizes.retain(|a, n| !(0..*n).any(|k| crowded.contains(&format!("{a}_{k}"))));
    if sizes.len() == arrays.len() { split } else { scalars(body, &sizes) }
}

/// The names a loop mentions that carries more doubles than [`REGISTERS`].
fn crowded(body: &[Statement]) -> BTreeSet<String> {
    let real: BTreeSet<&str> = body
        .iter()
        .filter_map(|s| match s {
            Statement::VarDecl { var_type: VarType::Real, name, .. } => Some(name.as_str()),
            _ => None,
        })
        .collect();
    let mut loops = Vec::new();
    super::java_kernel::top_loops(body, &mut loops);
    let mut out = BTreeSet::new();
    for l in loops {
        let pass = super::select_rule::loop_body(l).unwrap_or(&[]);
        let assigned = super::lockstep::Facts::of(pass).assigned;
        let carried: Vec<&String> = assigned.iter().filter(|n| real.contains(n.as_str()) && super::lockstep::reads_before_store(pass, n)).collect();
        if carried.len() > REGISTERS {
            out.extend(carried.into_iter().cloned());
        }
    }
    out
}

fn scalars(body: &[Statement], sizes: &BTreeMap<String, i64>) -> Vec<Statement> {
    let mut out = Vec::new();
    for s in body {
        match s {
            Statement::VarDecl { name, .. } if sizes.contains_key(name) => {
                out.extend((0..sizes[name]).map(|k| Statement::VarDecl { var_type: VarType::Real, name: format!("{name}_{k}"), init: None }));
            }
            other => out.push(other.clone()),
        }
    }
    rewrite_stmts(
        &out,
        &|e| match &e {
            Expr::ArrayAccess(a, i) if sizes.contains_key(a) => Expr::Var(format!("{a}_{}", literal(i).unwrap_or(0))),
            _ => e,
        },
        &|s| Some(s),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn var(n: &str) -> Expr {
        Expr::Var(n.into())
    }

    fn set(n: &str, e: Expr) -> Statement {
        Statement::Assign { target: var(n), value: e, compound: false }
    }

    fn at(i: Expr) -> Expr {
        Expr::ArrayAccess("a".into(), Box::new(i))
    }

    /// `double a[2]; for( k = 1; k >= 0; --k ) { <body> } <after>`
    fn count_over(body: Vec<Statement>, after: Vec<Statement>) -> Vec<Statement> {
        let mut out = vec![
            Statement::VarDecl { var_type: VarType::RealArray("2".into()), name: "a".into(), init: None },
            Statement::ForC {
                init: Box::new(set("k", int(1))),
                condition: Expr::BinOp(Box::new(var("k")), BinOp::GreaterEq, Box::new(int(0))),
                update: Box::new(Statement::Expr(Expr::PreDecrement(Box::new(var("k"))))),
                body,
            },
        ];
        out.extend(after);
        out
    }

    fn holds(list: &[Statement], what: &str) -> bool {
        format!("{list:?}").contains(what)
    }

    #[test]
    fn a_constant_count_unrolls_into_locals() {
        let out = run(&count_over(vec![Statement::Assign { target: at(var("k")), value: int(0), compound: false }], vec![]));
        assert!(!holds(&out, "ForC") && !holds(&out, "ArrayAccess"), "{out:?}");
        let (one, zero) = (format!("{out:?}").rfind("a_1"), format!("{out:?}").rfind("a_0"));
        assert!(one < zero, "the passes keep their order: {out:?}");
    }

    #[test]
    fn a_count_that_is_left_early_stored_to_or_read_later_stays() {
        let store = Statement::Assign { target: at(var("k")), value: int(0), compound: false };
        for (body, after) in [
            (vec![store.clone(), Statement::Break], vec![]),
            (vec![store.clone(), set("k", int(0))], vec![]),
            (vec![store.clone(), Statement::VarDecl { var_type: VarType::Real, name: "x".into(), init: Some(var("k")) }], vec![]),
            (vec![store], vec![set("x", var("k"))]),
        ] {
            let out = run(&count_over(body, after));
            assert!(holds(&out, "ForC") && holds(&out, "ArrayAccess"), "{out:?}");
        }
    }

    #[test]
    fn a_double_plus_zero_stays_a_sum() {
        let sum = |n: &str| set("x", Expr::BinOp(Box::new(var(n)), BinOp::Add, Box::new(var("k"))));
        let mut body = count_over(vec![sum("d"), sum("i")], vec![]);
        body.push(Statement::VarDecl { var_type: VarType::Integer, name: "i".into(), init: None });
        let out = run(&body);
        assert!(holds(&out, "value: Var(\"i\")") && !holds(&out, "value: Var(\"d\")"), "{out:?}");
    }

    #[test]
    fn an_array_read_by_a_moving_index_or_handed_on_stays() {
        for after in [set("x", at(var("i"))), set("x", at(int(2))), Statement::Expr(Expr::FuncCall("f".into(), vec![var("a")]))] {
            let out = run(&count_over(vec![], vec![set("x", at(int(0))), after]));
            assert!(holds(&out, "ArrayAccess") && !holds(&out, "a_0"), "{out:?}");
        }
    }
}
