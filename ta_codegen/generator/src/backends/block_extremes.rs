//! Java and Go streams that keep a window as a ring of block extremes: their
//! picks as the language's own max and min, which take no branch on the price.
//!
//! The values are C's but for the sign of a zero, as long as every pick is of a
//! finite value: the built-ins also keep a NaN, which C's comparison drops.

use std::collections::HashSet;

use crate::ir::{BinOp, Expr, FuncDef, Lang, Statement};
use crate::streaming::{exprs_equal, rewrite_stmts};

use super::select_rule::{loop_body, nested};
use super::wasm::is_transcendental;

/// How a stream body decides its window's extremes, which decides the zero a
/// tie of `+0.0` and `-0.0` leaves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Ties {
    /// By C's comparison, bar by bar.
    Bars,
    /// By C's comparison, over blocks.
    Blocks,
    /// By the language's max and min, over blocks.
    BuiltIn,
    /// As `BuiltIn`, but an output Java's own way: see [`rewrite`].
    Java,
}

/// The [`Ties`] of `body` in `lang`, before or after [`rewrite`].
#[must_use]
pub(crate) fn ties(lang: Lang, body: &[Statement]) -> Ties {
    match (keeps_blocks(body), applies(lang, body)) {
        (false, _) => Ties::Bars,
        (true, false) => Ties::Blocks,
        (true, true) if lang == Lang::Java => Ties::Java,
        (true, true) => Ties::BuiltIn,
    }
}

/// Whether `lang` renders the picks of the stream body `body` as built-ins.
#[must_use]
pub(crate) fn applies(lang: Lang, body: &[Statement]) -> bool {
    matches!(lang, Lang::Java | Lang::Go) && keeps_blocks(body)
}

/// Whether a loop of `body` empties a running extreme: a block ends there.
fn keeps_blocks(body: &[Statement]) -> bool {
    body.iter().any(|s| loop_body(s).map_or_else(|| nested(s).into_iter().any(keeps_blocks), empties))
}

fn empties(body: &[Statement]) -> bool {
    let extreme = |e: &Expr| {
        let e = if let Expr::Neg(x) = e { x } else { e };
        matches!(e, Expr::Literal(v) if v.abs() >= f64::MAX)
    };
    body.iter().any(|s| {
        matches!(s, Statement::Assign { value, compound: false, .. } if extreme(value)) || nested(s).into_iter().any(empties)
    })
}

/// The stream body of `func` with each `if( v > t ) t = v;` as `t = max(v, t);`,
/// and `<` as `min`. In Java the pick of an output also adds 0.0, which
/// [`compared`] needs, or stays a comparison beside a transcendental call, where
/// the step is faster with it on x86-64.
#[must_use]
pub(crate) fn rewrite(lang: Lang, func: &FuncDef) -> Vec<Statement> {
    let body = func.stream_source();
    let mut kept = HashSet::new();
    copied(body, false, &mut kept);
    let form = |t: &str| match lang {
        Lang::Java if kept.contains(t) => Form::BuiltIn,
        Lang::Java if is_transcendental(func) => Form::Comparison,
        Lang::Java => Form::PlusZero,
        _ => Form::BuiltIn,
    };
    rewrite_stmts(body, &|e| e, &|s| Some(pick(&s, &form).unwrap_or(s)))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Form {
    BuiltIn,
    PlusZero,
    Comparison,
}

/// A Java peek's `t = max(v, t) + 0.0;` as `if( v > t ) t = v; t = t + 0.0;`:
/// Java's max and min are slow on x86-64, where a peek gains by the branch and
/// a step does not. The 0.0 keeps the two bit-identical on a tie of zeros.
#[must_use]
pub(crate) fn compared(body: Vec<Statement>) -> Vec<Statement> {
    body.into_iter()
        .flat_map(|s| match unsigned_pick(&s) {
            Some((op, v, t)) => vec![
                Statement::If {
                    condition: Expr::BinOp(Box::new(v.clone()), op, Box::new(t.clone())),
                    then_body: vec![Statement::Assign { target: t.clone(), value: v.clone(), compound: false }],
                    else_body: Vec::new(),
                    cond_comments: Vec::new(),
                },
                Statement::Assign { target: t.clone(), value: plus_zero(t.clone()), compound: false },
            ],
            None => vec![s],
        })
        .collect()
}

fn plus_zero(e: Expr) -> Expr {
    Expr::BinOp(Box::new(e), BinOp::Add, Box::new(Expr::Literal(0.0)))
}

fn unsigned_pick(s: &Statement) -> Option<(BinOp, &Expr, &Expr)> {
    let Statement::Assign { target, value: Expr::BinOp(call, BinOp::Add, zero), compound: false } = s else { return None };
    let (Expr::FuncCall(name, args), Expr::Literal(z)) = (&**call, &**zero) else { return None };
    let [new, held] = args.as_slice() else { return None };
    let op = match name.as_str() {
        "max" => BinOp::Greater,
        "min" => BinOp::Less,
        _ => return None,
    };
    (z.to_bits() == 0 && exprs_equal(held, target)).then_some((op, new, held))
}

/// The names a loop of `body` copies whole into a name or a buffer that is no
/// output. Outside a loop a copy is an initialisation.
fn copied(body: &[Statement], looped: bool, out: &mut HashSet<String>) {
    for s in body {
        if let Statement::Assign { target: Expr::Var(to) | Expr::ArrayAccess(to, _), value: Expr::Var(from), compound: false } = s {
            if looped && !to.starts_with("out") {
                out.insert(from.clone());
            }
        }
        if let Some(b) = loop_body(s) {
            copied(b, true, out);
        }
        for b in nested(s) {
            copied(b, looped, out);
        }
    }
}

fn pick(s: &Statement, form: &dyn Fn(&str) -> Form) -> Option<Statement> {
    let Statement::If { condition: Expr::BinOp(l, op, r), then_body, else_body, .. } = s else { return None };
    let [Statement::Assign { target, value, compound: false }] = then_body.as_slice() else { return None };
    let name = match op {
        BinOp::Greater => "max",
        BinOp::Less => "min",
        _ => return None,
    };
    let Expr::Var(t) = target else { return None };
    let max = Expr::FuncCall(name.into(), vec![value.clone(), target.clone()]);
    let form = form(t);
    let picks = else_body.is_empty() && exprs_equal(l, value) && exprs_equal(r, target);
    (picks && form != Form::Comparison).then(|| Statement::Assign {
        target: target.clone(),
        value: if form == Form::PlusZero { plus_zero(max) } else { max },
        compound: false,
    })
}
