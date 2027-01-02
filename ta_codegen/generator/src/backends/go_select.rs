//! Which real picks the Go backend renders through `selF`, by the rule in
//! [`super::select_rule`]: in a stream frame, and in a batch or open body's bar
//! loops. A pick stored to a handle field is a select only when it is the
//! field's one pick on its path: the field carries the value to the next bar,
//! and selects chained on it put every bar on all of their latencies.
//!
//! A batch or open body applies the same rule to a pick in an outermost loop,
//! whose iterations are the bars; a deeper loop scans a window and keeps its
//! branches. There a value the next iteration reads stands for the handle
//! field, and is a select only in a loop that writes an output: a pick on the
//! carried value of a loop that writes none is a scan's or a seed's reduction.
//! A true range's raises (a local defined as a difference, raised to the
//! absolute value of a difference) and a true high or low (this bar's high or
//! low against the previous close, where a pass computes one bar) stay branches
//! there: the own-bar term almost always wins. So do a true range's raises, and the true high and low
//! it is the difference of, in a stream Update, which sees consecutive bars, but
//! not in a Peek, whose bar need not follow the handle's last one. Any other true
//! high or low is a select in an Update: a step as short as WAD's costs less
//! than the miss of one bar that gaps.
//!
//! An accumulation the rule admits selects its signed addend instead: `acc +
//! selF2(c1, a, c2, -b, -0.0)`. No select is on the accumulator's chain,
//! which takes one add, so the handle-field limit above does not apply. Only
//! a NaN can change: a subtracted one's sign, and a signaling one comes out
//! quiet.

use std::collections::{BTreeSet, HashMap};

use crate::ir::{BinOp, Expr, Statement};
use crate::streaming::{expr_var_names, walk_expr, walk_stmt_exprs};

use super::builtins::{strip_unlikely, MathFn};
use super::select_rule::{arounds, bare, definition, nested, Around};
pub(super) use super::select_rule::{accrual, addr, data_driven, loop_body, far_names, run_floor, run_loop, stores_output};

/// `if c { v = a } [else { v = b }]`: `v`, `a`, and `b` when there is an else.
fn if_pick<'s>(then_body: &'s [Statement], else_body: &'s [Statement]) -> Option<(&'s str, &'s Expr, Option<&'s Expr>)> {
    let one = |body: &'s [Statement]| -> Option<(&'s str, &'s Expr)> {
        let mut code = body.iter().filter(|s| !matches!(s, Statement::Comment(_)));
        match (code.next(), code.next()) {
            (Some(Statement::Assign { target: Expr::Var(v), value, compound: false }), None) => Some((v, value)),
            _ => None,
        }
    };
    let (v, a) = one(then_body)?;
    if else_body.is_empty() {
        return Some((v, a, None));
    }
    match one(else_body)? {
        (w, b) if w == v => Some((v, a, Some(b))),
        _ => None,
    }
}

fn is_pick_value(e: &Expr) -> bool {
    match bare(e) {
        Expr::Ternary(..) => true,
        Expr::FuncCall(n, args) => args.len() == 2 && matches!(MathFn::from_name(n), Some(MathFn::Max | MathFn::Min)),
        _ => false,
    }
}

fn has_pick(s: &Statement) -> bool {
    let mut found = matches!(s, Statement::If { .. });
    walk_stmt_exprs(s, &mut |e| walk_expr(e, &mut |x| found |= is_pick_value(x)));
    found
}

impl Around {
    /// A true range's raise: `target`, defined as a difference, takes the
    /// challenger it is compared with when that is defined as the absolute
    /// value of a difference.
    pub(super) fn true_range(&self, cond: &Expr, t: &Expr, f: &Expr, target: Option<&str>) -> bool {
        let Some(range) = target else { return false };
        let Expr::BinOp(lhs, _, rhs) = bare(strip_unlikely(cond).0) else { return false };
        let (lhs, rhs) = (bare(lhs), bare(rhs));
        if !((lhs == bare(t) && rhs == bare(f)) || (lhs == bare(f) && rhs == bare(t))) {
            return false;
        }
        let is_range = |e: &Expr| matches!(bare(e), Expr::Var(name) if name == range);
        let challenger = match (is_range(t), is_range(f)) {
            (false, true) => t,
            (true, false) => f,
            _ => return false,
        };
        let is_diff = |e: Option<&Expr>| matches!(e.map(bare), Some(Expr::BinOp(_, BinOp::Sub, _)));
        let gap = match bare(challenger) {
            Expr::Var(name) => self.defs.get(name).map(bare),
            _ => None,
        };
        let is_abs_diff = matches!(gap, Some(Expr::FuncCall(call, args)) if matches!(MathFn::from_name(call), Some(MathFn::Abs)) && is_diff(args.first()));
        is_abs_diff && is_diff(self.defs.get(range))
    }
}

/// A bar a body reads: the one at an index, or the one a stream is given.
#[derive(Clone, Copy, PartialEq)]
enum Bar<'e> {
    At(&'e Expr),
    Now,
}

/// The picks of a stream frame or of one iteration of a loop, keyed by the
/// address of the statement holding each.
#[derive(Default, Debug)]
pub(super) struct FrameScan {
    /// Per target, the most picks one pass through the body makes on it.
    pub(super) chains: HashMap<String, usize>,
    pub(super) around: HashMap<usize, Around>,
    /// The names read before they are written, which carry the previous
    /// iteration's or call's values.
    pub(super) live_in: BTreeSet<String>,
    /// Every definition of each name, at any depth.
    all_defs: HashMap<String, Vec<Expr>>,
}

pub(super) fn scan(body: &[Statement]) -> FrameScan {
    let mut s = FrameScan { chains: chains(body), around: arounds(body, &has_pick), ..FrameScan::default() };
    exposed(body, &mut BTreeSet::new(), &mut s.live_in);
    all_defs(body, &mut s.all_defs);
    s
}

fn all_defs(block: &[Statement], out: &mut HashMap<String, Vec<Expr>>) {
    for st in block {
        if let Some((v, e)) = definition(st) {
            out.entry(v.to_string()).or_default().push(e.clone());
        }
        for b in nested(st) {
            all_defs(b, out);
        }
    }
}

impl FrameScan {
    /// A true high or low: this bar's high or low against the previous bar's
    /// close. That close is loaded at the bar index minus one, or carried from
    /// the previous iteration or call, which sets it only from this bar's close.
    pub(super) fn true_extreme(&self, around: &Around, cond: &Expr, t: &Expr, f: &Expr) -> bool {
        let Expr::BinOp(lhs, _, rhs) = bare(strip_unlikely(cond).0) else { return false };
        let (lhs, rhs) = (bare(lhs), bare(rhs));
        if !((lhs == bare(t) && rhs == bare(f)) || (lhs == bare(f) && rhs == bare(t))) {
            return false;
        }
        let against = |extreme: &Expr, close: &Expr| {
            let Expr::Var(extreme) = extreme else { return false };
            let Some(bar) = around.defs.get(extreme).and_then(|e| self.bar_value(e, &["inHigh", "inLow"])) else { return false };
            self.previous_close(around, close, bar)
        };
        against(lhs, rhs) || against(rhs, lhs)
    }

    /// A pick into `target` is one end of a true range: the other end, a pick
    /// too, is subtracted from it, or it from the other.
    pub(super) fn range_end(&self, target: Option<&str>) -> bool {
        let Some(target) = target else { return false };
        let picked = |n: &str| self.chains.contains_key(n);
        self.all_defs.values().flatten().any(|e| {
            matches!(bare(e), Expr::BinOp(l, BinOp::Sub, r)
                if matches!((bare(l), bare(r)), (Expr::Var(l), Expr::Var(r)) if (l == target && picked(r)) || (r == target && picked(l))))
        })
    }

    /// The bar whose value of one of `series` `e` is, directly or through a name
    /// set from nothing else.
    fn bar_value<'e>(&'e self, e: &'e Expr, series: &[&str]) -> Option<Bar<'e>> {
        match bare(e) {
            Expr::ArrayAccess(arr, at) if series.contains(&arr.as_str()) => Some(Bar::At(bare(at))),
            Expr::Var(n) if series.contains(&n.as_str()) => Some(Bar::Now),
            Expr::Var(n) if self.live_in.contains(n) => None,
            Expr::Var(n) => {
                let mut bars = self.all_defs.get(n)?.iter().map(|d| match bare(d) {
                    Expr::Var(_) if !matches!(bare(d), Expr::Var(m) if series.contains(&m.as_str())) => None,
                    d => self.bar_value(d, series),
                });
                let first = bars.next()??;
                bars.all(|b| b == Some(first)).then_some(first)
            }
            _ => None,
        }
    }

    fn previous_close(&self, around: &Around, close: &Expr, bar: Bar) -> bool {
        let Expr::Var(close) = close else { return false };
        let back = |e: &Expr| matches!(bare(e), Expr::ArrayAccess(arr, at) if arr == "inClose" && matches!(bare(at), Expr::BinOp(base, BinOp::Sub, one) if Bar::At(bare(base)) == bar && matches!(bare(one), Expr::IntLiteral(1))));
        if around.defs.get(close).is_some_and(back) {
            return true;
        }
        self.live_in.contains(close) && self.all_defs.get(close).is_some_and(|d| !d.is_empty() && d.iter().all(|e| self.bar_value(e, &["inClose"]) == Some(bar)))
    }
}

/// The names `block` reads before writing them, a write in a branch killing
/// only inside that branch.
fn exposed(block: &[Statement], killed: &mut BTreeSet<String>, out: &mut BTreeSet<String>) {
    let read = |e: &Expr, killed: &BTreeSet<String>, out: &mut BTreeSet<String>| {
        let mut names = BTreeSet::new();
        expr_var_names(e, &mut names);
        out.extend(names.into_iter().filter(|n| !killed.contains(n)));
    };
    for st in block {
        match st {
            Statement::Assign { target, value, compound } => {
                read(value, killed, out);
                match target {
                    Expr::Var(v) if !compound => {
                        killed.insert(v.clone());
                    }
                    other => read(other, killed, out),
                }
            }
            Statement::VarDecl { name, init, .. } => {
                if let Some(e) = init {
                    read(e, killed, out);
                }
                killed.insert(name.clone());
            }
            Statement::Block { body } => exposed(body, killed, out),
            _ => {
                let mut own = Vec::new();
                match st {
                    Statement::If { condition, .. } | Statement::While { condition, .. } | Statement::DoWhile { condition, .. } => own.push(condition),
                    Statement::For { count, .. } => own.push(count),
                    Statement::Switch { expr, .. } => own.push(expr),
                    Statement::Return { value: Some(e) } | Statement::Expr(e) => own.push(e),
                    _ => {}
                }
                for e in own {
                    read(e, killed, out);
                }
                if matches!(st, Statement::ForC { .. }) {
                    walk_stmt_exprs(st, &mut |e| read(e, killed, out));
                }
                for b in nested(st).into_iter().chain(loop_body(st)) {
                    exposed(b, &mut killed.clone(), out);
                }
            }
        }
    }
}

fn chains(block: &[Statement]) -> HashMap<String, usize> {
    let mut acc: HashMap<String, usize> = HashMap::new();
    for st in block {
        if let Statement::If { then_body, else_body, .. } = st {
            if let Some((v, _, _)) = if_pick(then_body, else_body) {
                *acc.entry(v.to_string()).or_default() += 1;
                continue;
            }
        }
        if let Some((v, e)) = definition(st) {
            if is_pick_value(e) {
                *acc.entry(v.to_string()).or_default() += 1;
            }
        }
        let mut most: HashMap<String, usize> = HashMap::new();
        for b in nested(st) {
            for (k, n) in chains(b) {
                let m = most.entry(k).or_default();
                *m = (*m).max(n);
            }
        }
        for (k, n) in most {
            *acc.entry(k).or_default() += n;
        }
    }
    acc
}

#[cfg(test)]
mod tests {
    use super::scan;
    use crate::backends::lockstep::{bin, int, var};
    use crate::ir::{BinOp, Expr, Statement};

    fn set(target: &str, value: Expr) -> Statement {
        Statement::Assign { target: var(target), value, compound: false }
    }

    fn at(series: &str, index: Expr) -> Expr {
        Expr::ArrayAccess(series.to_string(), Box::new(index))
    }

    fn pick(l: &str, op: BinOp, r: &str, t: &str, f: &str) -> Expr {
        Expr::Ternary(Box::new(bin(var(l), op, var(r))), Box::new(var(t)), Box::new(var(f)))
    }

    /// Whether the scan of `body` takes its pick into `target` for a true high or
    /// low, and for an end of a true range.
    fn verdict(body: &[Statement], target: &str) -> (bool, bool) {
        let s = scan(body);
        let st = body.iter().find(|st| matches!(st, Statement::Assign { target: Expr::Var(v), value: Expr::Ternary(..), .. } if v == target)).unwrap();
        let Statement::Assign { value: Expr::Ternary(c, t, f), .. } = st else { unreachable!() };
        (s.true_extreme(&s.around[&super::addr(st)], c, t, f), s.range_end(Some(target)))
    }

    #[test]
    fn a_true_high_is_this_bars_high_against_the_close_before_it() {
        let i = || var("i");
        let back = |n| bin(i(), BinOp::Sub, int(n));
        let high = || set("hi", at("inHigh", i()));
        let top = || set("top", pick("pc", BinOp::Greater, "hi", "pc", "hi"));
        let close = || set("pc", at("inClose", i()));
        let taken = |body: &[Statement]| verdict(body, "top").0;
        assert!(taken(&[high(), top(), close()]));
        assert!(taken(&[high(), set("top", pick("hi", BinOp::Less, "pc", "pc", "hi")), close()]), "the operands turned");
        assert!(taken(&[set("price", at("inHigh", i())), set("hi", var("price")), set("price", at("inLow", i())), top(), close()]), "through a name");
        assert!(taken(&[set("hi", var("inHigh")), top(), set("pc", var("inClose"))]), "a stream's bar");
        assert!(taken(&[high(), set("pc", at("inClose", back(1))), top()]), "a close loaded one bar back");

        for (why, body) in [
            ("another series", vec![set("hi", at("inReal", i())), top(), close()]),
            ("a pick of other values", vec![high(), set("top", pick("pc", BinOp::Greater, "hi", "pc", "x")), close()]),
            ("another bar's close", vec![high(), top(), set("pc", at("inClose", back(1)))]),
            ("a close loaded two bars back", vec![high(), set("pc", at("inClose", back(2))), top()]),
            ("a close one back from another bar", vec![high(), set("pc", at("inClose", bin(var("j"), BinOp::Sub, int(1)))), top()]),
            ("this bar's own close", vec![high(), close(), top()]),
            ("a name that held two bars", vec![set("price", at("inHigh", i())), set("price", at("inHigh", back(3))), set("hi", var("price")), top(), close()]),
            ("the high of the bar before", vec![set("hi", var("older")), top(), close(), set("older", at("inHigh", i()))]),
            ("the close two bars back", vec![high(), top(), set("pc", var("older")), set("older", at("inClose", i()))]),
        ] {
            assert!(!taken(&body), "{why}");
        }
    }

    #[test]
    fn an_end_of_a_true_range_is_one_of_two_picks_apart() {
        let ends = |low: Statement, apart: Expr| verdict(&[set("top", pick("pc", BinOp::Greater, "hi", "pc", "hi")), low, set("tr", apart)], "top").1;
        let low = || set("bottom", pick("pc", BinOp::Less, "lo", "pc", "lo"));
        let apart = |l: &str, r: &str| bin(var(l), BinOp::Sub, var(r));
        assert!(ends(low(), apart("top", "bottom")) && ends(low(), apart("bottom", "top")));
        let raised = Statement::If { condition: bin(var("pc"), BinOp::Less, var("bottom")), then_body: vec![set("bottom", var("pc"))], else_body: vec![], cond_comments: vec![] };
        assert!(ends(raised, apart("top", "bottom")), "the other end as a raise");
        assert!(!ends(low(), apart("top", "close")), "WAD's fall");
        assert!(!ends(set("bottom", var("lo")), apart("top", "bottom")));
    }
}
