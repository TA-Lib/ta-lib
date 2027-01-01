//! Which locals need a value where they are declared, and which stores no read
//! can observe.
//!
//! Both answers are structural: a condition is never evaluated, and a loop body
//! may run zero times. That makes [`read_unassigned`] at least as strict as the
//! definite-assignment rules of javac, C#, rustc and tsc, so a local it clears
//! compiles undeclared-valued in all four. The IR has no `goto`, which is what
//! keeps a walk over nested statement lists sound.

use super::builtins::{MathFn, SpecialBuiltin};
use crate::ir::{CircBuf, Expr, Statement};
use crate::streaming::{walk_expr, walk_stmt_exprs};
use std::collections::BTreeSet;

/// The names some path through `stmts` may read before assigning them.
///
/// `read_at_end` names what the emitter reads when the list runs off its end
/// (a copy into the handle), `read_at_return` what it reads at every `return`
/// as well (a frame's outputs).
/// A name never assigned by a plain store or an initialised declaration is
/// read unassigned wherever it is read, so a caller asks only about its own
/// locals. Anything that may write through a call (`&x`, a macro argument)
/// counts as a read: the declared value then stays.
#[must_use]
pub(crate) fn read_unassigned(
    stmts: &[Statement],
    read_at_end: &BTreeSet<String>,
    read_at_return: &BTreeSet<String>,
) -> BTreeSet<String> {
    let mut walk = Walk { read_at_return, read_unassigned: BTreeSet::new() };
    if let Some(done) = walk.list(stmts, BTreeSet::new()) {
        walk.read_unassigned.extend(read_at_end.union(read_at_return).filter(|n| !done.contains(*n)).cloned());
    }
    walk.read_unassigned
}

struct Walk<'a> {
    read_at_return: &'a BTreeSet<String>,
    read_unassigned: BTreeSet<String>,
}

impl Walk<'_> {
    /// The names assigned after `stmts` completes normally, `None` when it
    /// never does.
    fn list(&mut self, stmts: &[Statement], mut done: BTreeSet<String>) -> Option<BTreeSet<String>> {
        for s in stmts {
            done = self.stmt(s, done)?;
        }
        Some(done)
    }

    fn reads(&mut self, e: &Expr, done: &BTreeSet<String>) {
        walk_expr(e, &mut |x| {
            if let Expr::Var(n) | Expr::PointerDeref(n) | Expr::ArrayAccess(n, _) = x {
                if !done.contains(n) {
                    self.read_unassigned.insert(n.clone());
                }
            }
        });
    }

    fn stmt(&mut self, s: &Statement, mut done: BTreeSet<String>) -> Option<BTreeSet<String>> {
        match s {
            Statement::VarDecl { name, init, .. } => {
                if let Some(e) = init {
                    self.reads(e, &done);
                    done.insert(name.clone());
                }
            }
            Statement::Assign { target: Expr::Var(name), value, compound: false } => {
                self.reads(value, &done);
                done.insert(name.clone());
            }
            Statement::Assign { target, value, .. } => {
                self.reads(value, &done);
                self.reads(target, &done);
            }
            Statement::If { condition, then_body, else_body, .. } => {
                self.reads(condition, &done);
                let then_done = self.list(then_body, done.clone());
                let else_done = self.list(else_body, done.clone());
                return match (then_done, else_done) {
                    (Some(t), Some(e)) => Some(t.intersection(&e).cloned().collect()),
                    (Some(one), None) | (None, Some(one)) => Some(one),
                    (None, None) => None,
                };
            }
            Statement::While { condition, body } => {
                self.reads(condition, &done);
                self.list(body, done.clone());
            }
            Statement::DoWhile { condition, body } => {
                self.list(body, done.clone());
                self.reads(condition, &done);
            }
            Statement::For { var, count, body } => {
                self.reads(count, &done);
                let mut inside = done.clone();
                inside.insert(var.clone());
                self.list(body, inside);
            }
            Statement::ForC { init, condition, update, body } => {
                let entered = self.stmt(init, done.clone())?;
                self.reads(condition, &entered);
                self.list(body, entered.clone());
                self.stmt(update, entered.clone());
                return Some(entered);
            }
            Statement::Switch { expr, cases, default } => {
                self.reads(expr, &done);
                for (_, body) in cases {
                    self.list(body, done.clone());
                }
                self.list(default, done.clone());
            }
            Statement::Block { body } => return self.list(body, done),
            Statement::Return { value } => {
                if let Some(e) = value {
                    self.reads(e, &done);
                }
                self.read_unassigned.extend(self.read_at_return.difference(&done).cloned());
                return None;
            }
            Statement::Break | Statement::Continue => return None,
            Statement::CircBuf(CircBuf::Init { size, .. }) => self.reads(size, &done),
            Statement::Expr(_) | Statement::CircBuf(_) | Statement::UnrollHint { .. } | Statement::Comment(_) => {
                walk_stmt_exprs(s, &mut |e| self.reads(e, &done));
            }
        }
        Some(done)
    }
}

/// `body` with every pure store to one of `locals` that no later read can
/// observe made an empty block, so the list keeps its length (the streaming
/// emitters address statements by index). `read_at_end` names the locals the
/// emitter reads once the body is done, at its end or at a `return` (a frame's
/// outputs); every other local dies with the frame.
#[must_use]
pub(crate) fn drop_dead_stores(body: &[Statement], locals: &BTreeSet<String>, read_at_end: &BTreeSet<String>) -> Vec<Statement> {
    let live = Live { locals, at_return: read_at_end };
    live.list(body, Reads::Some(read_at_end.clone())).0
}

/// A frame cut in two: `head` ends holding one local `rest` reads.
pub(crate) struct Cut {
    pub head: Vec<Statement>,
    pub result: String,
    /// Begins with the copies of `head` it reads.
    pub rest: Vec<Statement>,
}

/// `body` cut as late as one name carries everything `head` computes. A
/// top-level copy of a name `is_bar` accepts does not count: both halves make it.
/// `None` where no cut leaves a branch in `head`.
#[must_use]
pub(crate) fn single_result_cut(
    body: &[Statement],
    locals: &BTreeSet<String>,
    read_at_end: &BTreeSet<String>,
    is_bar: &dyn Fn(&str) -> bool,
) -> Option<Cut> {
    let live = Live { locals, at_return: read_at_end };
    let copy = |s: &Statement| match s {
        Statement::Assign { target: Expr::Var(x), value: Expr::Var(v), compound: false } if locals.contains(x) && is_bar(v) => Some(x.clone()),
        _ => None,
    };
    (1..=body.len()).rev().find_map(|at| {
        let (head, rest) = body.split_at(at);
        if head.iter().any(returns) || !head.iter().any(|s| matches!(s, Statement::If { .. })) {
            return None;
        }
        let Reads::Some(reads) = live.list(rest, Reads::Some(read_at_end.clone())).1 else { return None };
        let once = |x: &String| {
            let others: Vec<Statement> = body.iter().filter(|s| copy(s).as_ref() != Some(x)).cloned().collect();
            body.iter().filter(|s| copy(s).as_ref() == Some(x)).count() == 1 && !written(&others).contains(x)
        };
        let again: Vec<Statement> =
            head.iter().filter(|s| copy(s).is_some_and(|x| reads.contains(&x) && once(&x))).cloned().collect();
        let copied: BTreeSet<String> = again.iter().filter_map(copy).collect();
        let carried: Vec<String> = written(head).into_iter().filter(|x| reads.contains(x) && !copied.contains(x)).collect();
        let [result] = &carried[..] else { return None };
        let own = head.iter().rposition(|s| !matches!(s, Statement::Comment(_))).map_or(0, |k| k + 1);
        Some(Cut { head: head[..own].to_vec(), result: result.clone(), rest: [&again[..], &body[own..]].concat() })
    })
}

/// A top-level `if` arm that loops and leaves one local behind.
pub(crate) struct LoopArm {
    pub result: String,
    /// The arm, after the frame's plain stores that it reads.
    pub body: Vec<Statement>,
}

/// `body` with every top-level `if` arm holding a loop replaced by a store of
/// `call`, where the arm leaves behind one local, and only plain stores come
/// between the frame's start and what it reads.
#[must_use]
pub(crate) fn outline_loop_arms(
    body: &[Statement],
    locals: &BTreeSet<String>,
    read_at_end: &BTreeSet<String>,
    call: &dyn Fn(&str) -> Expr,
) -> (Vec<Statement>, Vec<LoopArm>) {
    let live = Live { locals, at_return: read_at_end };
    let (mut out, mut arms) = (body.to_vec(), Vec::<LoopArm>::new());
    for (k, s) in body.iter().enumerate() {
        let Statement::If { condition, then_body, else_body, cond_comments } = s else { continue };
        let Reads::Some(after) = live.list(&body[k + 1..], Reads::Some(read_at_end.clone())).1 else { continue };
        let mut cut = |arm: &Vec<Statement>| {
            let moved = arm_method(&live, &body[..k], arm, &after).filter(|m| arms.iter().all(|a| a.result != m.result));
            let Some(m) = moved else { return arm.clone() };
            let store = Statement::Assign { target: Expr::Var(m.result.clone()), value: call(&m.result), compound: false };
            arms.push(m);
            vec![store]
        };
        out[k] = Statement::If {
            condition: condition.clone(),
            then_body: cut(then_body),
            else_body: cut(else_body),
            cond_comments: cond_comments.clone(),
        };
    }
    (out, arms)
}

fn arm_method(live: &Live, before: &[Statement], arm: &[Statement], after: &BTreeSet<String>) -> Option<LoopArm> {
    if !arm.iter().any(loops) || arm.iter().any(returns) {
        return None;
    }
    let stores = written(arm);
    let mut left = stores.intersection(after);
    let (Some(result), None) = (left.next(), left.next()) else { return None };
    let Reads::Some(mut needs) = live.list(arm, Reads::Some(BTreeSet::from([result.clone()]))).1 else { return None };
    let mut own = Vec::new();
    for s in flat(before).into_iter().rev() {
        match s {
            Statement::Assign { target: Expr::Var(x), value, compound: false } if live.locals.contains(x) && is_pure(value) => {
                if needs.remove(x) {
                    crate::streaming::expr_var_names(value, &mut needs);
                    own.push(s.clone());
                }
            }
            _ if written(std::slice::from_ref(s)).is_disjoint(&needs) => {}
            _ => return None,
        }
    }
    own.reverse();
    own.extend_from_slice(arm);
    Some(LoopArm { result: result.clone(), body: own })
}

/// `list` with its plain blocks opened up.
fn flat(list: &[Statement]) -> Vec<&Statement> {
    list.iter()
        .flat_map(|s| match s {
            Statement::Block { body } => flat(body),
            _ => vec![s],
        })
        .collect()
}

fn loops(s: &Statement) -> bool {
    matches!(s, Statement::While { .. } | Statement::DoWhile { .. } | Statement::For { .. } | Statement::ForC { .. })
        || crate::streaming::nested_bodies(s).0.iter().any(|b| b.iter().any(loops))
}

fn written(list: &[Statement]) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for s in list {
        crate::streaming::walk_stmt_targets(s, &mut out);
    }
    out
}

/// The locals some path may still read: `All` past a `break` or `continue`,
/// whose target this walk does not track.
#[derive(Clone)]
enum Reads {
    Some(BTreeSet<String>),
    All,
}

impl Reads {
    fn has(&self, n: &str) -> bool {
        match self {
            Reads::Some(s) => s.contains(n),
            Reads::All => true,
        }
    }
    fn add_all(&mut self, names: &BTreeSet<String>) {
        if let Reads::Some(s) = self {
            s.extend(names.iter().cloned());
        }
    }
    fn join(self, other: Reads) -> Reads {
        match (self, other) {
            (Reads::Some(mut a), Reads::Some(b)) => {
                a.extend(b);
                Reads::Some(a)
            }
            _ => Reads::All,
        }
    }
}

struct Live<'a> {
    locals: &'a BTreeSet<String>,
    at_return: &'a BTreeSet<String>,
}

impl Live<'_> {
    /// Whether evaluating `e` changes nothing a later read can see: no call that
    /// may act, no address-taking, and an increment only of a local `after` never reads.
    fn effects_unread(&self, e: &Expr, after: &Reads) -> bool {
        let mut unread = true;
        walk_expr(e, &mut |x| match x {
            Expr::PostIncrement(t) | Expr::PostDecrement(t) | Expr::PreIncrement(t) | Expr::PreDecrement(t) => {
                unread &= matches!(t.as_ref(), Expr::Var(n) if self.locals.contains(n) && !after.has(n));
            }
            Expr::AddressOf(_) => unread = false,
            Expr::FuncCall(n, _) => unread &= is_pure_call(n),
            _ => {}
        });
        unread
    }

    /// `list` with its dead stores dropped, and what is live before it given
    /// `after`, what is live once it completes.
    fn list(&self, list: &[Statement], mut live: Reads) -> (Vec<Statement>, Reads) {
        let mut out = list.to_vec();
        for k in (0..list.len()).rev() {
            let (s, before) = self.stmt(&list[k], live);
            out[k] = s;
            live = before;
        }
        (out, live)
    }

    fn stmt(&self, s: &Statement, after: Reads) -> (Statement, Reads) {
        let reads = |s: &Statement| {
            let mut names = BTreeSet::new();
            walk_stmt_exprs(s, &mut |e| crate::streaming::expr_var_names(e, &mut names));
            if let Statement::CircBuf(CircBuf::Init { size, .. }) = s {
                crate::streaming::expr_var_names(size, &mut names);
            }
            names
        };
        match s {
            Statement::Assign { target: Expr::Var(x), value, compound: false } if self.locals.contains(x) => {
                if !after.has(x) && is_pure(value) {
                    return (Statement::Block { body: Vec::new() }, after);
                }
                let mut live = match after {
                    Reads::Some(mut l) => {
                        l.remove(x);
                        Reads::Some(l)
                    }
                    Reads::All => Reads::All,
                };
                let mut names = BTreeSet::new();
                crate::streaming::expr_var_names(value, &mut names);
                live.add_all(&names);
                (s.clone(), live)
            }
            Statement::If { condition, then_body, else_body, cond_comments } => {
                let (t, lt) = self.list(then_body, after.clone());
                let (e, le) = self.list(else_body, after.clone());
                if empty(&t) && empty(&e) && self.effects_unread(condition, &after) && !(empty(then_body) && empty(else_body)) {
                    return (Statement::Block { body: Vec::new() }, after);
                }
                let mut live = lt.join(le);
                let mut names = BTreeSet::new();
                crate::streaming::expr_var_names(condition, &mut names);
                live.add_all(&names);
                let s = Statement::If { condition: condition.clone(), then_body: t, else_body: e, cond_comments: cond_comments.clone() };
                (s, live)
            }
            Statement::Block { body } => {
                let (b, live) = self.list(body, after);
                (Statement::Block { body: if empty(&b) { Vec::new() } else { b } }, live)
            }
            Statement::Return { value } => {
                let mut live = Reads::Some(self.at_return.clone());
                if let Some(e) = value {
                    let mut names = BTreeSet::new();
                    crate::streaming::expr_var_names(e, &mut names);
                    live.add_all(&names);
                }
                (s.clone(), live)
            }
            Statement::Break | Statement::Continue => (s.clone(), Reads::All),
            // A loop, a switch: everything they mention stays live through
            // them, and nothing inside is dropped.
            _ => {
                let mut live = after;
                live.add_all(&reads(s));
                if returns(s) {
                    live.add_all(self.at_return);
                }
                (s.clone(), live)
            }
        }
    }
}

fn returns(s: &Statement) -> bool {
    matches!(s, Statement::Return { .. }) || crate::streaming::nested_bodies(s).0.iter().any(|b| b.iter().any(returns))
}

/// Whether `body` renders nothing: empty blocks and comments only.
fn empty(body: &[Statement]) -> bool {
    body.iter().all(|s| match s {
        Statement::Block { body } => empty(body),
        Statement::Comment(_) => true,
        _ => false,
    })
}

/// Every name `body` mentions, nested bodies included.
#[must_use]
pub(crate) fn names_in(body: &[Statement]) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for s in body {
        crate::streaming::stmt_var_names(s, &mut out);
    }
    out
}

/// Free of increments, address-taking and calls that may act: evaluating it has no effect
/// to keep.
fn is_pure(e: &Expr) -> bool {
    let mut pure = true;
    walk_expr(e, &mut |x| {
        pure &= match x {
            Expr::FuncCall(n, _) => is_pure_call(n),
            _ => !matches!(
                x,
                Expr::AddressOf(_)
                    | Expr::PostIncrement(_)
                    | Expr::PostDecrement(_)
                    | Expr::PreIncrement(_)
                    | Expr::PreDecrement(_)
            ),
        };
    });
    pure
}

/// A call that only computes a value from its arguments.
fn is_pure_call(n: &str) -> bool {
    MathFn::from_name(n).is_some()
        || matches!(
            SpecialBuiltin::from_name(n),
            Some(
                SpecialBuiltin::IsZero
                    | SpecialBuiltin::IsZeroScaled
                    | SpecialBuiltin::IsZeroOrNeg
                    | SpecialBuiltin::IsFinite
                    | SpecialBuiltin::PerToK
                    | SpecialBuiltin::SignBit
                    | SpecialBuiltin::Unlikely
            )
        )
        || crate::streaming::is_pure_helper(n)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ir::BinOp;

    fn v(n: &str) -> Expr {
        Expr::Var(n.into())
    }
    fn set(n: &str, e: Expr) -> Statement {
        Statement::Assign { target: v(n), value: e, compound: false }
    }
    fn n(x: i64) -> Expr {
        Expr::IntLiteral(x)
    }
    fn use_(n: &str) -> Statement {
        set("out", v(n))
    }
    fn iff(then_body: Vec<Statement>, else_body: Vec<Statement>) -> Statement {
        Statement::If { condition: v("c"), then_body, else_body, cond_comments: Vec::new() }
    }
    fn wloop(body: Vec<Statement>) -> Statement {
        Statement::While { condition: v("c"), body }
    }
    fn needs(stmts: &[Statement], name: &str) -> bool {
        read_unassigned(stmts, &BTreeSet::new(), &BTreeSet::new()).contains(name)
    }
    fn needs_after(stmts: &[Statement], name: &str) -> bool {
        read_unassigned(stmts, &BTreeSet::new(), &BTreeSet::from([name.to_owned()])).contains(name)
    }
    fn dropped_with(before: &[Statement], k: usize, end: &[&str]) -> bool {
        let locals = BTreeSet::from(["x".to_owned(), "y".to_owned()]);
        let end = end.iter().map(|n| (*n).to_owned()).collect();
        matches!(&drop_dead_stores(before, &locals, &end)[k], Statement::Block { body } if body.is_empty())
    }
    fn dropped(before: &[Statement], k: usize) -> bool {
        dropped_with(before, k, &[])
    }

    #[test]
    fn a_local_stored_before_every_read_needs_no_declared_value() {
        assert!(!needs(&[iff(vec![Statement::Return { value: None }], vec![]), set("x", n(1)), use_("x")], "x"));
        assert!(!needs(&[iff(vec![set("x", n(1))], vec![set("x", n(2))]), use_("x")], "x"));
        assert!(!needs(&[iff(vec![set("x", n(1))], vec![Statement::Return { value: None }]), use_("x")], "x"));
        assert!(!needs(&[wloop(vec![set("x", n(1)), use_("x")])], "x"));
        let counted = Statement::ForC {
            init: Box::new(set("i", n(0))),
            condition: v("c"),
            update: Box::new(set("i", Expr::BinOp(Box::new(v("i")), BinOp::Add, Box::new(n(1))))),
            body: vec![],
        };
        assert!(!needs(&[counted, use_("i")], "i"));
    }

    #[test]
    fn a_local_some_path_reads_first_keeps_its_declared_value() {
        assert!(needs(&[iff(vec![set("x", n(1))], vec![]), use_("x")], "x"));
        assert!(needs(&[wloop(vec![set("x", n(1))]), use_("x")], "x"));
        assert!(needs(&[wloop(vec![use_("x"), set("x", n(1))])], "x"));
        assert!(needs(&[Statement::DoWhile { condition: v("c"), body: vec![set("x", n(1))] }, use_("x")], "x"));
        assert!(needs(&[Statement::Expr(Expr::FuncCall("f".into(), vec![Expr::AddressOf(Box::new(v("x")))])), use_("x")], "x"));
        assert!(needs(&[Statement::Assign { target: v("x"), value: Expr::BinOp(Box::new(v("x")), BinOp::Add, Box::new(n(1))), compound: true }], "x"));
    }

    #[test]
    fn a_local_the_emitter_reads_after_the_list_must_be_stored_on_every_way_out() {
        assert!(!needs_after(&[iff(vec![set("x", n(1)), Statement::Return { value: None }], vec![]), set("x", n(2))], "x"));
        assert!(needs_after(&[iff(vec![Statement::Return { value: None }], vec![]), set("x", n(2))], "x"));
        assert!(needs_after(&[iff(vec![set("x", n(1))], vec![])], "x"));
        assert!(needs_after(&[], "x"));
    }

    #[test]
    fn a_store_no_later_read_can_see_goes() {
        assert!(dropped(&[set("x", n(1)), use_("y"), set("x", n(2)), use_("x")], 0));
        assert!(dropped(&[set("x", n(1)), use_("y")], 0));
        let inner = drop_dead_stores(&[iff(vec![set("x", n(1))], vec![]), set("x", n(2)), use_("x")], &BTreeSet::from(["x".to_owned()]), &BTreeSet::new());
        assert!(matches!(&inner[0], Statement::Block { body } if body.is_empty()));
        assert!(dropped(&[set("x", n(1)), iff(vec![Statement::Return { value: None }], vec![])], 0));
        let bump = Statement::If {
            condition: Expr::BinOp(Box::new(Expr::PreIncrement(Box::new(v("x")))), BinOp::Eq, Box::new(n(3))),
            then_body: vec![set("x", n(0))],
            else_body: vec![],
            cond_comments: vec![],
        };
        assert!(dropped(std::slice::from_ref(&bump), 0));
        assert!(!dropped_with(&[bump], 0, &["x"]));
        assert_eq!(drop_dead_stores(&[set("x", n(1)), set("x", n(2))], &BTreeSet::from(["x".to_owned()]), &BTreeSet::new()).len(), 2);
    }

    fn iff_of(condition: Expr, then_body: Vec<Statement>) -> Statement {
        Statement::If { condition, then_body, else_body: Vec::new(), cond_comments: Vec::new() }
    }

    #[test]
    fn a_dead_store_goes_with_the_call_that_only_fed_it_or_guarded_it() {
        let call = |f: &str| Expr::FuncCall(f.into(), vec![v("y")]);
        for f in ["fabs", "sqrt", "IS_ZERO_SCALED", "IS_ZERO", "ta_true_range"] {
            assert!(dropped(&[set("x", call(f)), set("x", n(2)), use_("x")], 0), "{f}");
        }
        let guarded = [set("y", v("ring")), iff_of(Expr::Not(Box::new(call("IS_ZERO_SCALED"))), vec![set("x", n(1))])];
        assert!(dropped(&guarded, 0) && dropped(&guarded, 1));
    }

    #[test]
    fn a_frame_is_cut_where_one_name_carries_what_came_before() {
        let names = |l: &[&str]| l.iter().map(|n| (*n).to_owned()).collect::<BTreeSet<String>>();
        let cut = |body: &[Statement]| single_result_cut(body, &names(&["x", "y", "bar"]), &names(&["p", "q"]), &|v| v == "in");
        let add = |a: &str, b: &str| Expr::BinOp(Box::new(v(a)), BinOp::Add, Box::new(v(b)));
        let body = [
            set("bar", v("in")),
            set("y", v("bar")),
            iff(vec![set("x", v("y"))], vec![set("x", n(0))]),
            Statement::Comment(vec!["of p".into()]),
            set("p", add("x", "bar")),
            set("q", add("p", "x")),
        ];
        let got = cut(&body).expect("x alone crosses");
        assert_eq!((got.head.len(), got.result.as_str()), (3, "x"));
        assert_eq!(format!("{:?}", got.rest), format!("{:?}", [&body[..1], &body[3..]].concat()));

        // `bar` moves on, so a copy made again would be the wrong value.
        let mut moved = body.to_vec();
        moved.insert(2, set("bar", n(7)));
        assert!(cut(&moved).is_none());
        let mut two = body.to_vec();
        two[5] = set("q", add("y", "x"));
        assert!(cut(&two).is_none(), "y crosses too");
        let mut leaves = body.to_vec();
        leaves.insert(1, iff(vec![Statement::Return { value: None }], vec![]));
        assert!(cut(&leaves).is_none(), "a return leaves peek, not its head");
        assert!(cut(&[set("x", v("in")), set("p", v("x"))]).is_none(), "no branch to move");
    }

    #[test]
    fn a_loop_arm_moves_only_with_every_value_it_reads() {
        let names = |l: &[&str]| l.iter().map(|n| (*n).to_owned()).collect::<BTreeSet<String>>();
        let arms = |before: Statement| {
            let scan = wloop(vec![set("x", v("base"))]);
            let body = [set("x", n(0)), before, iff(vec![scan], vec![]), set("p", v("x"))];
            outline_loop_arms(&body, &names(&["x", "base"]), &names(&["p"]), &v).1
        };
        let moved = arms(set("base", v("in")));
        assert_eq!(moved.len(), 1);
        let scan = moved[0].body.iter().position(loops).expect("the scan");
        assert_eq!(written(&moved[0].body[..scan]), names(&["x", "base"]), "the arm sets what its scan reads");
        assert_eq!(arms(iff(vec![set("base", v("in"))], vec![])).len(), 0, "the arm would read an unset `base`");
    }

    #[test]
    fn a_store_some_path_can_read_stays() {
        assert!(!dropped(&[set("x", n(1)), use_("x"), set("x", n(2))], 0));
        assert!(!dropped(&[set("x", n(1)), iff(vec![set("x", n(2))], vec![]), use_("x")], 0));
        assert!(!dropped(&[set("x", n(1)), wloop(vec![set("x", n(2))]), use_("x")], 0));
        assert!(!dropped(&[set("x", n(1)), iff(vec![Statement::Break], vec![]), set("x", n(2))], 0));
        assert!(!dropped(&[wloop(vec![use_("x"), set("x", n(1))])], 0));
        assert!(!dropped(&[set("x", Expr::FuncCall("f".into(), vec![])), set("x", n(2))], 0));
        assert!(!dropped(&[iff_of(Expr::FuncCall("f".into(), vec![v("y")]), vec![set("x", n(1))])], 0));
        assert!(!dropped(&[set("x", n(1)), Statement::Expr(Expr::FuncCall("M".into(), vec![v("x")]))], 0));
        assert!(!dropped(&[set("out", n(1))], 0));
        assert!(!dropped_with(&[set("x", n(1))], 0, &["x"]));
        assert!(!dropped_with(&[set("x", n(1)), iff(vec![Statement::Return { value: None }], vec![]), set("x", n(2))], 0, &["x"]));
        assert!(!dropped_with(&[set("x", n(1)), wloop(vec![iff(vec![Statement::Return { value: None }], vec![])]), set("x", n(2))], 0, &["x"]));
    }
}
