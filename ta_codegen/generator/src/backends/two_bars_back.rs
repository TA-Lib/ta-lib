//! `avg = k*x + b*avg` taken from two bars back, `b*b*avg[-2] + (b*k*x[-1] + k*x)`,
//! for TypeScript and the npm package's WASM engine. Each bar then waits on the bar
//! before last: with no fused multiply-add the wait on the last one is the whole cost
//! of a long batch call. Every tier must take it, since it rounds differently.

use std::collections::BTreeSet;

use crate::ir::{BinOp, Expr, FuncDef, Statement, VarType};
use crate::streaming::{for_each_stmt, walk_expr, walk_stmt_exprs, walk_stmt_targets};

/// The functions that take it. It costs an update some work and buys a batch call the
/// wait, so a function is here because both were timed.
const FUNCS: &[&str] = &["APO", "DEMA", "PPO", "PVO", "TEMA", "TRIX", "TSI"];

/// `body` of `func` with its averages stepped from two bars back, or `None` where
/// `func` is not listed or `body` holds none.
#[must_use]
pub(crate) fn rewrite(func: &FuncDef, body: &[Statement]) -> Option<Vec<Statement>> {
    FUNCS.contains(&func.name.as_str()).then(|| rewrite_body(&func.name, body))?
}

fn rewrite_body(name: &str, body: &[Statement]) -> Option<Vec<Statement>> {
    let mut avgs: Vec<Average> = Vec::new();
    for_each_stmt(body, &mut |s| {
        if let Some(a) = step(s).map(|(a, _)| a) {
            if !avgs.contains(&a) {
                avgs.push(a);
            }
        }
    });
    for (i, a) in avgs.iter().enumerate() {
        assert!(avgs[..i].iter().all(|b| b.var != a.var), "{name}: {} steps by two weights", a.var);
    }
    if avgs.is_empty() {
        return None;
    }
    let mut out = body.to_vec();
    let mut weighted: BTreeSet<String> = BTreeSet::new();
    let mut decls = Vec::new();
    for a in &avgs {
        out = reseed(&out, a);
        out = out.iter().map(|s| stepped(s, a)).collect::<Vec<_>>().concat();
        decls.extend([a.new(), a.held(), a.back(), a.input()]);
        if weighted.insert(a.beta.clone()) {
            let mut placed = false;
            out = weights(&out, a, &mut placed);
            assert!(placed, "{name}: {} is not set ahead of every step", a.beta);
            decls.push(a.beta2());
            if a.k.is_some() {
                decls.extend([a.now_k(), a.back_k()]);
            }
        }
    }
    let at = out.iter().take_while(|s| matches!(s, Statement::VarDecl { .. } | Statement::Comment(_))).count();
    let decls = decls.into_iter().map(|name| Statement::VarDecl { var_type: VarType::Real, name, init: None });
    out.splice(at..at, decls);
    Some(out)
}

/// One average: its variable, its weight and, unless its sum is left unscaled, the
/// input's.
#[derive(Clone, PartialEq, Eq)]
struct Average {
    var: String,
    beta: String,
    k: Option<String>,
}

impl Average {
    fn new(&self) -> String {
        format!("{}New", self.var)
    }
    fn held(&self) -> String {
        format!("{}Held", self.var)
    }
    fn back(&self) -> String {
        format!("{}Back", self.var)
    }
    fn input(&self) -> String {
        format!("{}In", self.var)
    }
    fn beta2(&self) -> String {
        format!("{}2", self.beta)
    }
    fn now_k(&self) -> String {
        format!("{}NowK", self.beta)
    }
    fn back_k(&self) -> String {
        format!("{}BackK", self.beta)
    }
}

fn var(n: impl Into<String>) -> Expr {
    Expr::Var(n.into())
}

fn bin(l: Expr, op: BinOp, r: Expr) -> Expr {
    Expr::BinOp(Box::new(l), op, Box::new(r))
}

fn set(target: String, value: Expr) -> Statement {
    Statement::Assign { target: var(target), value, compound: false }
}

fn name_of(e: &Expr) -> Option<&str> {
    match e {
        Expr::Var(n) => Some(n),
        _ => None,
    }
}

/// `avg = k*x + beta*avg` or `avg = beta*avg + x`, its operands in any order, and `x`.
fn step(s: &Statement) -> Option<(Average, Expr)> {
    let Statement::Assign { target, value: Expr::BinOp(l, BinOp::Add, r), compound: false } = s else { return None };
    let avg = name_of(target)?;
    let weight = |e: &Expr| match e {
        Expr::BinOp(a, BinOp::Mul, b) if name_of(a) == Some(avg) => name_of(b).map(str::to_string),
        Expr::BinOp(a, BinOp::Mul, b) if name_of(b) == Some(avg) => name_of(a).map(str::to_string),
        _ => None,
    };
    let (beta, rest) = match (weight(l), weight(r)) {
        (None, Some(b)) => (b, l),
        (Some(b), None) => (b, r),
        _ => return None,
    };
    let (k, x) = match &**rest {
        Expr::BinOp(k, BinOp::Mul, x) if name_of(k).is_some() => (name_of(k).map(str::to_string), (**x).clone()),
        x => (None, x.clone()),
    };
    Some((Average { var: avg.to_string(), beta, k }, x))
}

fn has_step(s: &Statement, a: &Average) -> bool {
    let mut hit = false;
    for_each_stmt(std::slice::from_ref(s), &mut |s| hit |= step(s).is_some_and(|(b, _)| b == *a));
    hit
}

/// Whether `s` gives the average a value no step does.
fn seeds(s: &Statement, a: &Average) -> bool {
    let mut hit = false;
    for_each_stmt(std::slice::from_ref(s), &mut |s| {
        let own = matches!(s, Statement::Assign { target, .. } if name_of(target) == Some(&a.var));
        hit |= own && step(s).is_none();
    });
    hit
}

/// The first step after a seed is the one-bar form: `held` is what a step from one bar
/// back adds, and nothing stands two bars back. Of seeds in a row only the last counts.
fn reseed(body: &[Statement], a: &Average) -> Vec<Statement> {
    let mut out = Vec::with_capacity(body.len());
    for (i, s) in body.iter().enumerate() {
        let looped = matches!(s, Statement::While { .. } | Statement::DoWhile { .. } | Statement::For { .. } | Statement::ForC { .. });
        let plain = matches!(s, Statement::Assign { .. }) || (looped && !has_step(s, a));
        if !plain {
            out.push(super::ir_cleanup::recurse(s, &|b| reseed(b, a)));
            continue;
        }
        out.push(s.clone());
        if !seeds(s, a) {
            continue;
        }
        let next = body[i + 1..].iter().find(|t| seeds(t, a) || has_step(t, a));
        let again = next.is_some_and(|t| {
            seeds(t, a) && !has_step(t, a) && !matches!(t, Statement::If { .. } | Statement::Switch { .. } | Statement::Block { .. })
        });
        if !again {
            out.push(set(a.held(), bin(var(&a.beta), BinOp::Mul, var(&a.var))));
            out.push(set(a.back(), Expr::Literal(0.0)));
        }
    }
    out
}

fn stepped(s: &Statement, a: &Average) -> Vec<Statement> {
    let Some((_, x)) = step(s).filter(|(b, _)| b == a) else {
        return vec![super::ir_cleanup::recurse(s, &|b| b.iter().map(|s| stepped(s, a)).collect::<Vec<_>>().concat())];
    };
    let mut out = Vec::new();
    let x = if name_of(&x).is_some() {
        x
    } else {
        out.push(set(a.input(), x));
        var(a.input())
    };
    let times = |k: String| bin(var(k), BinOp::Mul, x.clone());
    let (now, held) = if a.k.is_some() { (times(a.now_k()), times(a.back_k())) } else { (x.clone(), times(a.beta.clone())) };
    out.extend([
        set(a.new(), bin(var(a.held()), BinOp::Add, now)),
        set(a.held(), held),
        set(a.new(), bin(bin(var(a.beta2()), BinOp::Mul, var(a.back())), BinOp::Add, var(a.new()))),
        set(a.back(), var(&a.var)),
        set(a.var.clone(), var(a.new())),
    ]);
    out
}

/// The weights two bars back, after the last statement that sets the pair. `1 - b*b` as
/// rounded is split between the two inputs, one to `b`: a flat input shows a sum that is
/// off 1.
fn weights(body: &[Statement], a: &Average, placed: &mut bool) -> Vec<Statement> {
    let sets = |s: &Statement| {
        let mut t = BTreeSet::new();
        walk_stmt_targets(s, &mut t);
        t.contains(&a.beta) || a.k.as_ref().is_some_and(|k| t.contains(k))
    };
    let steps = |s: &Statement| {
        let mut hit = false;
        for_each_stmt(std::slice::from_ref(s), &mut |s| {
            walk_stmt_exprs(s, &mut |e| walk_expr(e, &mut |e| hit |= name_of(e).is_some_and(|n| n == a.beta2())));
        });
        hit
    };
    let Some(last) = body.iter().rposition(sets) else { return body.to_vec() };
    if steps(&body[last]) {
        return body.iter().map(|s| super::ir_cleanup::recurse(s, &|b| if b.iter().any(sets) { weights_in(b, a) } else { b.to_vec() })).inspect(|_| *placed = true).collect();
    }
    if body[..last].iter().any(steps) {
        return body.to_vec();
    }
    *placed = true;
    let mut out = body[..=last].to_vec();
    out.push(set(a.beta2(), bin(var(&a.beta), BinOp::Mul, var(&a.beta))));
    if a.k.is_some() {
        let one = || Expr::Literal(1.0);
        out.push(set(a.back_k(), bin(one(), BinOp::Sub, var(a.beta2()))));
        out.push(set(a.now_k(), bin(var(a.back_k()), BinOp::Div, bin(one(), BinOp::Add, var(&a.beta)))));
        out.push(set(a.back_k(), bin(var(a.back_k()), BinOp::Sub, var(a.now_k()))));
    }
    out.extend_from_slice(&body[last + 1..]);
    out
}

fn weights_in(body: &[Statement], a: &Average) -> Vec<Statement> {
    let mut placed = false;
    let out = weights(body, a, &mut placed);
    assert!(placed, "{} is not set ahead of every step", a.beta);
    out
}
