//! `avg = k*x + b*avg` taken from two bars back, `b*b*avg[-2] + (b*k*x[-1] + k*x)`,
//! for TypeScript and the npm package's WASM engine. Each bar then waits on the bar
//! before last: with no fused multiply-add the wait on the last one is the whole cost
//! of a long batch call. Every tier must take it, since it rounds differently.

use std::collections::{BTreeSet, HashMap};

use crate::helper_registry::{substitute_expr, substitute_statement};
use crate::ir::{BinOp, Expr, FuncDef, Statement, Tier, VarType};
use crate::streaming::{for_each_stmt, walk_expr, walk_stmt_exprs, walk_stmt_targets};

/// The functions that take it. It costs an update some work and buys a batch call the
/// wait, so a function is here because both were timed.
const FUNCS: &[&str] = &["APO", "CVI", "DEMA", "PPO", "PVO", "TEMA", "TRIX"];

/// `body` of `func` with its averages stepped from two bars back, or `None` where
/// `func` is not listed or `body` holds none. A batch body takes two bars a pass.
#[must_use]
pub(crate) fn rewrite(func: &FuncDef, body: &[Statement], tier: Tier) -> Option<Vec<Statement>> {
    FUNCS.contains(&func.name.as_str()).then(|| rewrite_body(func, body, tier))?
}

fn rewrite_body(func: &FuncDef, body: &[Statement], tier: Tier) -> Option<Vec<Statement>> {
    let name = &func.name;
    let mut avgs: Vec<Average> = Vec::new();
    for_each_stmt(body, &mut |s| {
        if let Some(a) = step(s).map(|(a, _)| a) {
            if !avgs.contains(&a) {
                avgs.push(a);
            }
        }
    });
    for_each_stmt(body, &mut |s| {
        let seeded = matches!(s, Statement::VarDecl { name: v, init: Some(_), .. } if avgs.iter().any(|a| a.var == *v));
        assert!(!seeded, "{name}: an average seeded where it is declared");
    });
    // A body is resolved more than once, and a rewritten loop reads as a step again.
    let done = body.iter().any(|s| matches!(s, Statement::VarDecl { name, .. } if name.ends_with("Held")));
    if done || avgs.is_empty() {
        return None;
    }
    for (i, a) in avgs.iter().enumerate() {
        assert!(avgs[..i].iter().all(|b| b.var != a.var), "{name}: {} steps by two weights", a.var);
    }
    let mut out = body.to_vec();
    if tier == Tier::Batch {
        let outputs: Vec<String> = func.outputs.iter().map(|o| o.name.clone()).collect();
        out = paired(&out, &avgs, &outputs);
        assert!(out.iter().map(loops).sum::<usize>() > body.iter().map(loops).sum::<usize>(), "{name}: no loop to take two bars a pass");
    }
    let mut weighted: BTreeSet<String> = BTreeSet::new();
    let mut decls = Vec::new();
    for a in &avgs {
        out = reseed(&out, a);
        out = out.iter().map(|s| stepped(s, a)).collect::<Vec<_>>().concat();
        decls.extend([a.sum(), a.held(), a.back(), a.input()]);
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
    fn sum(&self) -> String {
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

    /// What the first step after a seed finds held, and two bars back.
    fn at_seed(&self) -> [Expr; 2] {
        let times = |k: String| bin(var(k), BinOp::Mul, var(&self.var));
        if self.k.is_some() {
            [times(self.back_k()), var(&self.var)]
        } else {
            [times(self.beta.clone()), Expr::Literal(0.0)]
        }
    }

    /// `into = beta^2 * back + (held + k*x)`, and what the next bar holds.
    fn step_into(&self, into: &str, back: &str, x: Expr) -> Vec<Statement> {
        let mut out = Vec::new();
        let x = if name_of(&x).is_some() {
            x
        } else {
            out.push(set(self.input(), x));
            var(self.input())
        };
        let times = |k: String| bin(var(k), BinOp::Mul, x.clone());
        let (now, held) = if self.k.is_some() { (times(self.now_k()), times(self.back_k())) } else { (x.clone(), times(self.beta.clone())) };
        out.extend([
            set(self.sum(), bin(var(self.held()), BinOp::Add, now)),
            set(self.held(), held),
            set(into.to_string(), bin(bin(var(self.beta2()), BinOp::Mul, var(back)), BinOp::Add, var(self.sum()))),
        ]);
        out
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
    let Statement::Assign { target, value: Expr::BinOp(left, BinOp::Add, right), compound: false } = s else { return None };
    let avg = name_of(target)?;
    let weight = |term: &Expr| match term {
        Expr::BinOp(one, BinOp::Mul, two) if name_of(one) == Some(avg) => name_of(two).map(str::to_string),
        Expr::BinOp(one, BinOp::Mul, two) if name_of(two) == Some(avg) => name_of(one).map(str::to_string),
        _ => None,
    };
    let (beta, rest) = match (weight(left), weight(right)) {
        (None, Some(beta)) => (beta, left),
        (Some(beta), None) => (beta, right),
        _ => return None,
    };
    let (k, input) = match &**rest {
        Expr::BinOp(k, BinOp::Mul, input) if name_of(k).is_some() => (name_of(k).map(str::to_string), (**input).clone()),
        input => (None, input.clone()),
    };
    Some((Average { var: avg.to_string(), beta, k }, input))
}

fn loops(s: &Statement) -> usize {
    let mut n = 0;
    for_each_stmt(std::slice::from_ref(s), &mut |s| n += usize::from(matches!(s, Statement::While { .. })));
    n
}

fn has_step(s: &Statement, a: &Average) -> bool {
    let mut hit = false;
    for_each_stmt(std::slice::from_ref(s), &mut |s| hit |= step(s).is_some_and(|(b, _)| b == *a));
    hit
}

fn reads(body: &[Statement], name: &str) -> bool {
    let mut hit = false;
    for_each_stmt(body, &mut |s| walk_stmt_exprs(s, &mut |e| walk_expr(e, &mut |e| hit |= name_of(e) == Some(name))));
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

/// A seed of a scaled average stands for one at rest: two bars back is the seed too, and
/// so is the last input. Over a flat input the odd and the even bars then settle on one
/// value; started apart they can settle one digit apart, and what reads both never
/// settles. A sum left unscaled has no such input: its first step is the one-bar form.
/// Of seeds in a row only the last counts.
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
            let [held, back] = a.at_seed();
            out.extend([set(a.held(), held), set(a.back(), back)]);
        }
    }
    out
}

fn stepped(s: &Statement, a: &Average) -> Vec<Statement> {
    let Some((_, x)) = step(s).filter(|(b, _)| b == a) else {
        return vec![super::ir_cleanup::recurse(s, &|b| b.iter().map(|s| stepped(s, a)).collect::<Vec<_>>().concat())];
    };
    let mut out = a.step_into(&a.sum(), &a.back(), x);
    out.extend([set(a.back(), var(&a.var)), set(a.var.clone(), var(a.sum()))]);
    out
}

/// How often one pass of `bar` moves the counter `at` by one, where nothing else moves it.
fn bars_taken(bar: &[Statement], at: &Expr) -> Option<usize> {
    let next = bin(at.clone(), BinOp::Add, Expr::IntLiteral(1));
    let (mut taken, mut other) = (0, false);
    for_each_stmt(bar, &mut |s| {
        if let Statement::Assign { target, value, .. } = s {
            taken += usize::from(target == at && *value == next);
            other |= target == at && *value != next;
        }
        walk_stmt_exprs(s, &mut |e| walk_expr(e, &mut |e| taken += usize::from(matches!(e, Expr::PostIncrement(v) if **v == *at))));
    });
    (!other).then_some(taken)
}

/// The loops of `body` that write an output, each behind one that takes two bars a pass
/// with the last two averages trading places. A copy in the carried path costs as much
/// as the wait it saves.
fn paired(body: &[Statement], avgs: &[Average], outputs: &[String]) -> Vec<Statement> {
    let mut out = Vec::with_capacity(body.len());
    for s in body {
        if let Statement::While { condition: Expr::BinOp(at, BinOp::LessEq, end), body: bar } = s {
            let mut writes = false;
            for_each_stmt(bar, &mut |s| writes |= matches!(s, Statement::Assign { target: Expr::ArrayAccess(n, _), .. } if outputs.contains(n)));
            if writes && bar.iter().any(|s| step(s).is_some()) {
                assert_eq!(bars_taken(bar, at), Some(1), "a paired loop takes one bar a pass");
                for s in bar.iter().filter(|s| step(s).is_none()) {
                    assert!(avgs.iter().all(|a| !seeds(s, a) && !has_step(s, a)), "a paired loop steps an average unconditionally");
                }
                for a in avgs {
                    let steps = bar.iter().filter(|s| step(s).is_some_and(|(b, _)| b == *a)).count();
                    assert!(steps == 1 || steps == 0 && !reads(bar, &a.var), "a paired loop steps each average it reads, once");
                }
                for_each_stmt(bar, &mut |s| assert!(!matches!(s, Statement::Break | Statement::Continue), "a paired loop leaves no bar half taken"));
                let mut two = Vec::new();
                for first in [true, false] {
                    let mut names: HashMap<String, Expr> = HashMap::new();
                    if !first {
                        names.extend(avgs.iter().map(|a| (a.var.clone(), var(a.back()))));
                    }
                    for s in bar {
                        let Some((a, x)) = step(s) else {
                            assert!(!matches!(s, Statement::VarDecl { .. } | Statement::For { .. }), "a declaration in a paired loop");
                            two.push(substitute_statement(s, &names, 0));
                            continue;
                        };
                        let into = if first { a.back() } else { a.var.clone() };
                        two.extend(a.step_into(&into, &into, substitute_expr(&x, &names)));
                        if first {
                            names.insert(a.var.clone(), var(into));
                        } else {
                            names.remove(&a.var);
                        }
                    }
                }
                out.push(Statement::While { condition: bin((**at).clone(), BinOp::Less, (**end).clone()), body: two });
            }
        }
        out.push(super::ir_cleanup::recurse(s, &|b| paired(b, avgs, outputs)));
    }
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
            walk_stmt_exprs(s, &mut |e| walk_expr(e, &mut |e| hit |= name_of(e).is_some_and(|n| n == a.beta2() || n == a.back_k())));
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
