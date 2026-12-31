//! A stream handle's `peek`, rewritten to compute the same values from less bytecode.
//!
//! V8 inlines no function over 460 bytes of bytecode, whatever the optimised code
//! would come to, and its bytecode compiler shares nothing: each repeated field
//! load, ring index or copy is paid for again. This pass runs on the rendered
//! text, once every helper is inlined and every `a*b+c` has been fused or not, so
//! what it shares is computed by the very operations it replaces.
//!
//! It relies on `peek` committing nothing: no handle field and no element reached
//! through one changes during the call. A step does store its fields, so there each
//! `sp.<field>` is a name like a local's: every load and store stays where it is,
//! but for a load of what a local already holds and a store no later read sees.

use std::cell::Cell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt::Write;

#[derive(Clone, PartialEq, Debug)]
enum E {
    Num(String),
    Str(String),
    Name(String),
    Member(Box<E>, String),
    Index(Box<E>, Box<E>),
    Call(Box<E>, Vec<E>),
    New(Box<E>, Vec<E>),
    Un(String, Box<E>),
    Post(String, Box<E>),
    Bin(String, Box<E>, Box<E>),
    Tern(Box<E>, Box<E>, Box<E>),
    Set(String, Box<E>, Box<E>),
    As(Box<E>, String),
}

#[derive(Clone, PartialEq, Debug)]
enum S {
    Let { name: String, ty: Option<String>, init: E },
    Do(E),
    If(E, Vec<S>, Vec<S>),
    While(E, Vec<S>),
    DoWhile(Vec<S>, E),
    For(Option<E>, Option<E>, Option<E>, Vec<S>),
    Switch(E, Vec<(Option<E>, Vec<S>)>),
    Return(Option<E>),
    Throw(E),
    Block(Vec<S>),
    Break,
    Continue,
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

fn tokens(text: &str) -> Vec<String> {
    const OPS: [&str; 33] = [
        ">>>=", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "++", "--", "+=",
        "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**", "?.", "...",
    ];
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(c) = text[at..].chars().next() {
        let rest = &text[at..];
        let len = if c.is_whitespace() {
            at += c.len_utf8();
            continue;
        } else if rest.starts_with("//") {
            at += rest.find('\n').unwrap_or(rest.len());
            continue;
        } else if rest.starts_with("/*") {
            at += rest.find("*/").expect("a comment's end") + 2;
            continue;
        } else if c.is_alphabetic() || c == '_' || c == '$' {
            rest.find(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$')).unwrap_or(rest.len())
        } else if c.is_ascii_digit() {
            let mut prev = ' ';
            rest.find(|c: char| {
                let part = c.is_ascii_alphanumeric() || c == '.' || (matches!(c, '-' | '+') && matches!(prev, 'e' | 'E'));
                prev = c;
                !part
            })
            .unwrap_or(rest.len())
        } else if c == '\'' {
            rest[1..].find('\'').expect("a string's end") + 2
        } else {
            OPS.iter().find(|op| rest.starts_with(**op)).map_or(c.len_utf8(), |op| op.len())
        };
        out.push(text[at..at + len].to_string());
        at += len;
    }
    out
}

/// What a declaration without a value holds.
fn no_value() -> E {
    E::Name(String::new())
}

struct Reader {
    toks: Vec<String>,
    at: usize,
}

fn is_name(t: &str) -> bool {
    t.starts_with(|c: char| c.is_alphabetic() || c == '_' || c == '$')
}

fn precedence(op: &str) -> u8 {
    match op {
        "??" | "||" => 1,
        "&&" => 2,
        "|" => 3,
        "^" => 4,
        "&" => 5,
        "===" | "!==" => 6,
        "<" | ">" | "<=" | ">=" => 7,
        "<<" | ">>" | ">>>" => 8,
        "+" | "-" => 9,
        "*" | "/" | "%" => 10,
        "**" => 11,
        _ => 0,
    }
}

const UNARY: u8 = 12;
const POSTFIX: u8 = 13;

impl Reader {
    fn peek(&self) -> &str {
        self.toks.get(self.at).map_or("", String::as_str)
    }

    fn next(&mut self) -> String {
        self.at += 1;
        self.toks[self.at - 1].clone()
    }

    fn eat(&mut self, t: &str) -> bool {
        let hit = self.peek() == t;
        self.at += usize::from(hit);
        hit
    }

    fn expect(&mut self, t: &str) {
        assert!(self.eat(t), "expected `{t}`, found `{}` after `{}`", self.peek(), self.toks[self.at.saturating_sub(12)..self.at].join(" "));
    }

    fn list_to(&mut self, end: &str) -> Vec<S> {
        let mut out = Vec::new();
        while self.peek() != end {
            self.stmt(&mut out);
        }
        self.expect(end);
        out
    }

    fn body(&mut self) -> Vec<S> {
        let mut out = Vec::new();
        self.stmt(&mut out);
        match out.pop() {
            Some(S::Block(b)) if out.is_empty() => b,
            last => out.into_iter().chain(last).collect(),
        }
    }

    fn paren(&mut self) -> E {
        self.expect("(");
        let e = self.expr();
        self.expect(")");
        e
    }

    #[allow(clippy::too_many_lines)]
    fn stmt(&mut self, out: &mut Vec<S>) {
        match self.peek() {
            "let" | "const" => {
                self.next();
                loop {
                    let name = self.next();
                    let mut ty = None;
                    if self.eat(":") {
                        let from = self.at;
                        while !matches!(self.peek(), "=" | ";") {
                            self.next();
                        }
                        ty = Some(self.toks[from..self.at].join(" "));
                    }
                    let init = if self.eat("=") { self.assignment() } else { no_value() };
                    out.push(S::Let { name, ty, init });
                    if !self.eat(",") {
                        break;
                    }
                }
                self.expect(";");
            }
            "if" => {
                self.next();
                let c = self.paren();
                let then = self.body();
                let other = if self.eat("else") { self.body() } else { Vec::new() };
                out.push(S::If(c, then, other));
            }
            "while" => {
                self.next();
                let c = self.paren();
                let b = self.body();
                out.push(S::While(c, b));
            }
            "do" => {
                self.next();
                let b = self.body();
                self.expect("while");
                let c = self.paren();
                self.expect(";");
                out.push(S::DoWhile(b, c));
            }
            "for" => {
                self.next();
                self.expect("(");
                assert!(!matches!(self.peek(), "let" | "const"), "a peek's loop declares nothing in its head");
                let mut part = |end: &str| {
                    let e = (self.peek() != end).then(|| self.expr());
                    self.expect(end);
                    e
                };
                let (init, cond, step) = (part(";"), part(";"), part(")"));
                let b = self.body();
                out.push(S::For(init, cond, step, b));
            }
            "switch" => {
                self.next();
                let on = self.paren();
                self.expect("{");
                let mut arms = Vec::new();
                while !self.eat("}") {
                    let label = if self.eat("default") {
                        None
                    } else {
                        self.expect("case");
                        Some(self.expr())
                    };
                    self.expect(":");
                    let mut b = Vec::new();
                    while !matches!(self.peek(), "case" | "default" | "}") {
                        self.stmt(&mut b);
                    }
                    arms.push((label, b));
                }
                out.push(S::Switch(on, arms));
            }
            "return" => {
                self.next();
                let e = (self.peek() != ";").then(|| self.expr());
                self.expect(";");
                out.push(S::Return(e));
            }
            "throw" => {
                self.next();
                let e = self.expr();
                self.expect(";");
                out.push(S::Throw(e));
            }
            "break" | "continue" => {
                let s = if self.next() == "break" { S::Break } else { S::Continue };
                self.expect(";");
                out.push(s);
            }
            "{" => {
                self.next();
                let b = self.list_to("}");
                out.push(S::Block(b));
            }
            ";" => {
                self.next();
            }
            _ => {
                let e = self.expr();
                self.expect(";");
                out.push(S::Do(e));
            }
        }
    }

    fn expr(&mut self) -> E {
        let e = self.assignment();
        assert!(self.peek() != ",", "a comma expression");
        e
    }

    fn assignment(&mut self) -> E {
        let left = self.ternary();
        let op = self.peek().to_string();
        if op.ends_with('=') && !matches!(op.as_str(), "===" | "!==" | "==" | "!=" | "<=" | ">=") {
            assert!(matches!(left, E::Name(_) | E::Member(..) | E::Index(..)), "an assignment to {left:?}");
            self.next();
            return E::Set(op, Box::new(left), Box::new(self.assignment()));
        }
        left
    }

    fn ternary(&mut self) -> E {
        let c = self.binary(1);
        if !self.eat("?") {
            return c;
        }
        let a = self.assignment();
        self.expect(":");
        E::Tern(Box::new(c), Box::new(a), Box::new(self.assignment()))
    }

    fn binary(&mut self, least: u8) -> E {
        let mut left = self.unary();
        loop {
            if self.eat("as") {
                left = E::As(Box::new(left), self.next());
                continue;
            }
            let op = self.peek().to_string();
            let p = precedence(&op);
            if p == 0 || p < least {
                return left;
            }
            self.next();
            let right = self.binary(if op == "**" { p } else { p + 1 });
            left = E::Bin(op, Box::new(left), Box::new(right));
        }
    }

    fn unary(&mut self) -> E {
        if matches!(self.peek(), "-" | "+" | "!" | "~" | "typeof" | "++" | "--") {
            let op = self.next();
            return E::Un(op, Box::new(self.unary()));
        }
        let mut e = self.primary();
        loop {
            e = match self.peek() {
                "." => {
                    self.next();
                    E::Member(Box::new(e), self.next())
                }
                "[" => {
                    self.next();
                    let i = self.expr();
                    self.expect("]");
                    E::Index(Box::new(e), Box::new(i))
                }
                "(" => E::Call(Box::new(e), self.args()),
                "++" | "--" => E::Post(self.next(), Box::new(e)),
                _ => return e,
            };
        }
    }

    fn args(&mut self) -> Vec<E> {
        self.expect("(");
        let mut out = Vec::new();
        while !self.eat(")") {
            out.push(self.assignment());
            assert!(self.eat(",") || self.peek() == ")", "an argument list at `{}`", self.peek());
        }
        out
    }

    fn primary(&mut self) -> E {
        let t = self.next();
        if t == "(" {
            let e = self.expr();
            self.expect(")");
            return e;
        }
        if t == "new" {
            let class = E::Name(self.next());
            return E::New(Box::new(class), self.args());
        }
        if t.starts_with('\'') {
            return E::Str(t);
        }
        if t.starts_with(|c: char| c.is_ascii_digit()) {
            return E::Num(t);
        }
        assert!(is_name(&t), "`{t}` is no expression");
        E::Name(t)
    }
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

fn level(e: &E) -> u8 {
    match e {
        E::Set(..) | E::Tern(..) => 0,
        E::Bin(op, ..) => precedence(op),
        E::As(..) => 7,
        E::Un(..) => UNARY,
        _ => POSTFIX,
    }
}

fn wrapped(e: &E, least: u8) -> String {
    let s = show(e);
    if level(e) < least { format!("({s})") } else { s }
}

fn show_args(args: &[E]) -> String {
    args.iter().map(show).collect::<Vec<_>>().join(", ")
}

#[allow(clippy::many_single_char_names)]
fn show(e: &E) -> String {
    match e {
        E::Num(s) | E::Str(s) | E::Name(s) => s.clone(),
        E::Member(o, f) => format!("{}.{f}", wrapped(o, POSTFIX)),
        E::Index(o, i) => format!("{}[{}]", wrapped(o, POSTFIX), show(i)),
        E::Call(f, args) => format!("{}({})", wrapped(f, POSTFIX), show_args(args)),
        E::New(c, args) => format!("new {}({})", show(c), show_args(args)),
        E::Un(op, a) if op == "typeof" => format!("typeof {}", wrapped(a, UNARY)),
        // `- -x`, never `--x`.
        E::Un(op, a) => format!("{op}{}", wrapped(a, if matches!(**a, E::Un(..)) { POSTFIX } else { UNARY })),
        E::Post(op, a) => format!("{}{op}", wrapped(a, POSTFIX)),
        E::Bin(op, a, b) => {
            let p = precedence(op);
            // Mixed bitwise and logical operators read, and for `??` parse, only in parentheses.
            let least = |side: &E, own: u8| if matches!(side, E::Bin(o, ..) if o != op) && (p <= 5 || p == 8) { POSTFIX.min(if p <= 2 { 3 } else { POSTFIX }) } else { own };
            let (l, r) = if op == "**" { (UNARY + 1, p) } else { (p, p + 1) };
            format!("{} {op} {}", wrapped(a, least(a, l)), wrapped(b, least(b, r)))
        }
        E::Tern(c, a, b) => format!("{} ? {} : {}", wrapped(c, 1), wrapped(a, 1), if matches!(**b, E::Tern(..)) { show(b) } else { wrapped(b, 1) }),
        E::Set(op, t, v) => format!("{} {op} {}", show(t), show(v)),
        E::As(a, ty) => format!("{} as {ty}", wrapped(a, 8)),
    }
}

#[allow(clippy::many_single_char_names)]
fn print(list: &[S], pad: &str, set: &HashSet<String>, o: &mut String) {
    let inner = format!("{pad}  ");
    for s in list {
        let _ = match s {
            S::Let { name, ty, init } => {
                let kind = if set.contains(name) { "let" } else { "const" };
                // The literal types of its arms would refuse a comparison with another number.
                let ty = ty.clone().or_else(|| (kind == "const" && numeric_arms(init)).then(|| "number".to_string()));
                let value = if *init == no_value() { String::new() } else { format!(" = {}", if matches!(init, E::Set(..)) { format!("({})", show(init)) } else { show(init) }) };
                writeln!(o, "{pad}{kind} {name}{}{value};", ty.map_or(String::new(), |t| format!(": {t}")))
            }
            S::Do(e) => writeln!(o, "{pad}{};", show(e)),
            S::Return(None) => writeln!(o, "{pad}return;"),
            S::Return(Some(e)) => writeln!(o, "{pad}return {};", show(e)),
            S::Throw(e) => writeln!(o, "{pad}throw {};", show(e)),
            S::Break => writeln!(o, "{pad}break;"),
            S::Continue => writeln!(o, "{pad}continue;"),
            S::Block(b) => {
                let _ = writeln!(o, "{pad}{{");
                print(b, &inner, set, o);
                writeln!(o, "{pad}}}")
            }
            S::If(..) => {
                let _ = write!(o, "{pad}");
                print_if(s, pad, set, o);
                writeln!(o)
            }
            S::While(c, b) => {
                let _ = writeln!(o, "{pad}while ({}) {{", show(c));
                print(b, &inner, set, o);
                writeln!(o, "{pad}}}")
            }
            S::DoWhile(b, c) => {
                let _ = writeln!(o, "{pad}do {{");
                print(b, &inner, set, o);
                writeln!(o, "{pad}}} while ({});", show(c))
            }
            S::For(i, c, u, b) => {
                let part = |e: &Option<E>| e.as_ref().map(show).unwrap_or_default();
                let _ = writeln!(o, "{pad}for ({}; {}; {}) {{", part(i), part(c), part(u));
                print(b, &inner, set, o);
                writeln!(o, "{pad}}}")
            }
            S::Switch(on, arms) => {
                let _ = writeln!(o, "{pad}switch ({}) {{", show(on));
                for (label, b) in arms {
                    let _ = match label {
                        Some(l) => writeln!(o, "{inner}case {}:", show(l)),
                        None => writeln!(o, "{inner}default:"),
                    };
                    print(b, &format!("{inner}  "), set, o);
                }
                writeln!(o, "{pad}}}")
            }
        };
    }
}

fn print_if(s: &S, pad: &str, set: &HashSet<String>, o: &mut String) {
    let S::If(c, then, other) = s else { unreachable!("an if") };
    let inner = format!("{pad}  ");
    let _ = writeln!(o, "if ({}) {{", show(c));
    print(then, &inner, set, o);
    let _ = write!(o, "{pad}}}");
    match other.as_slice() {
        [] => {}
        [next @ S::If(..)] => {
            o.push_str(" else ");
            print_if(next, pad, set, o);
        }
        _ => {
            o.push_str(" else {\n");
            print(other, &inner, set, o);
            let _ = write!(o, "{pad}}}");
        }
    }
}

fn numeric_arms(e: &E) -> bool {
    match e {
        E::Tern(_, a, b) => numeric_arms(a) || numeric_arms(b),
        E::Num(_) => true,
        E::Un(op, a) => op == "-" && numeric_arms(a),
        _ => false,
    }
}

// ---------------------------------------------------------------------------
// Walking
// ---------------------------------------------------------------------------

fn kids(e: &E) -> Vec<&E> {
    match e {
        E::Num(_) | E::Str(_) | E::Name(_) => vec![],
        E::Member(a, _) | E::Un(_, a) | E::Post(_, a) | E::As(a, _) => vec![a],
        E::Index(a, b) | E::Bin(_, a, b) | E::Set(_, a, b) => vec![a, b],
        E::Call(f, args) | E::New(f, args) => std::iter::once(&**f).chain(args).collect(),
        E::Tern(a, b, c) => vec![a, b, c],
    }
}

fn kids_mut(e: &mut E) -> Vec<&mut E> {
    match e {
        E::Num(_) | E::Str(_) | E::Name(_) => vec![],
        E::Member(a, _) | E::Un(_, a) | E::Post(_, a) | E::As(a, _) => vec![a],
        E::Index(a, b) | E::Bin(_, a, b) | E::Set(_, a, b) => vec![a, b],
        E::Call(f, args) | E::New(f, args) => std::iter::once(&mut **f).chain(args).collect(),
        E::Tern(a, b, c) => vec![a, b, c],
    }
}

fn each<'e>(e: &'e E, f: &mut dyn FnMut(&'e E)) {
    f(e);
    for k in kids(e) {
        each(k, f);
    }
}

/// A statement's own expressions, then its lists.
fn exprs(s: &S) -> Vec<&E> {
    match s {
        S::Let { init: e, .. } | S::Do(e) | S::If(e, ..) | S::While(e, _) | S::DoWhile(_, e) | S::Switch(e, _) | S::Throw(e) | S::Return(Some(e)) => vec![e],
        S::For(a, b, c, _) => [a, b, c].into_iter().flatten().collect(),
        S::Return(None) | S::Block(_) | S::Break | S::Continue => vec![],
    }
}

fn exprs_mut(s: &mut S) -> Vec<&mut E> {
    match s {
        S::Let { init: e, .. } | S::Do(e) | S::If(e, ..) | S::While(e, _) | S::DoWhile(_, e) | S::Switch(e, _) | S::Throw(e) | S::Return(Some(e)) => vec![e],
        S::For(a, b, c, _) => [a, b, c].into_iter().flatten().collect(),
        S::Return(None) | S::Block(_) | S::Break | S::Continue => vec![],
    }
}

fn lists(s: &S) -> Vec<&Vec<S>> {
    match s {
        S::If(_, a, b) => vec![a, b],
        S::While(_, b) | S::DoWhile(b, _) | S::For(_, _, _, b) | S::Block(b) => vec![b],
        S::Switch(_, arms) => arms.iter().map(|(_, b)| b).collect(),
        _ => vec![],
    }
}

fn lists_mut(s: &mut S) -> Vec<&mut Vec<S>> {
    match s {
        S::If(_, a, b) => vec![a, b],
        S::While(_, b) | S::DoWhile(b, _) | S::For(_, _, _, b) | S::Block(b) => vec![b],
        S::Switch(_, arms) => arms.iter_mut().map(|(_, b)| b).collect(),
        _ => vec![],
    }
}

fn each_in<'s>(list: &'s [S], f: &mut dyn FnMut(&'s E)) {
    for s in list {
        for e in exprs(s) {
            each(e, f);
        }
        for l in lists(s) {
            each_in(l, f);
        }
    }
}

fn each_stmt<'s>(list: &'s [S], f: &mut dyn FnMut(&'s S)) {
    for s in list {
        f(s);
        for l in lists(s) {
            each_stmt(l, f);
        }
    }
}

/// The name an expression node writes, its element or member writes left out.
fn written(e: &E) -> Option<&str> {
    match e {
        E::Set(_, t, _) => match &**t {
            E::Name(n) => Some(n),
            _ => None,
        },
        E::Un(op, t) | E::Post(op, t) if op == "++" || op == "--" => match &**t {
            E::Name(n) => Some(n),
            _ => None,
        },
        _ => None,
    }
}

fn writes(list: &[S]) -> HashSet<String> {
    let mut out = HashSet::new();
    each_in(list, &mut |e| out.extend(written(e).map(str::to_string)));
    out
}

fn writes_of(s: &S) -> HashSet<String> {
    writes(std::slice::from_ref(s))
}

fn mentions(e: &E, name: &str) -> bool {
    let mut hit = false;
    each(e, &mut |x| hit |= matches!(x, E::Name(n) if n == name));
    hit
}

fn mentions_in(list: &[S], name: &str) -> bool {
    let mut hit = false;
    each_in(list, &mut |x| hit |= matches!(x, E::Name(n) if n == name));
    hit
}

fn ends(list: &[S]) -> bool {
    match list.last() {
        Some(S::Return(_) | S::Throw(_) | S::Break | S::Continue) => true,
        Some(S::If(_, a, b)) => !b.is_empty() && ends(a) && ends(b),
        _ => false,
    }
}

fn is_loop(s: &S) -> bool {
    matches!(s, S::While(..) | S::DoWhile(..) | S::For(..))
}

// ---------------------------------------------------------------------------
// The rewrites
// ---------------------------------------------------------------------------

/// A step's `sp.<field>`, held as a name so that a store ends what is known of it.
fn is_field(name: &str) -> bool {
    name.starts_with("sp.")
}

fn is_local_or_number(e: &E) -> bool {
    matches!(e, E::Num(_)) || matches!(e, E::Name(n) if !is_field(n))
}

struct Pass {
    taken: HashSet<String>,
    /// The name each new one was made from.
    base: HashMap<String, String>,
}

impl Pass {
    fn fresh(&mut self, base: &str) -> String {
        let name = if self.taken.contains(base) {
            (2..=u32::MAX).map(|k| format!("{base}{}{k}", if base.ends_with(|c: char| c.is_ascii_digit()) { "_" } else { "" })).find(|n| !self.taken.contains(n)).expect("a free name")
        } else {
            base.to_string()
        };
        self.taken.insert(name.clone());
        self.base.entry(name.clone()).or_insert_with(|| base.to_string());
        name
    }

    /// Every local under the name it came from, or the nearest one free.
    fn settle(&mut self, list: &mut [S]) {
        let mut declared = Vec::new();
        each_stmt(list, &mut |s| {
            if let S::Let { name, .. } = s {
                declared.push(name.clone());
            }
        });
        for n in &declared {
            self.taken.remove(n);
        }
        self.taken.retain(|n| !self.base.contains_key(n));
        let mut names = HashMap::new();
        for n in declared {
            #[allow(clippy::map_entry)] // naming one borrows the pass
            if !names.contains_key(&n) {
                let base = self.base.get(&n).cloned().expect("a local's base");
                let new = self.fresh(&base);
                names.insert(n, new);
            }
        }
        renamed(list, &names);
    }

    /// Each declaration under a name of its own, so no block is needed for scope,
    /// and an assignment in the block that declares its variable a new one: it is
    /// all that any later read can see.
    fn distinct(&mut self, list: Vec<S>, names: &HashMap<String, String>, own: &HashSet<String>) -> Vec<S> {
        let mut names = names.clone();
        let mut own = own.clone();
        let mut out = Vec::new();
        for s in list {
            self.distinct_one(s, &mut names, &mut own, &mut out);
        }
        out
    }

    fn distinct_one(&mut self, s: S, names: &mut HashMap<String, String>, own: &mut HashSet<String>, out: &mut Vec<S>) {
        let rename = |e: &mut E, names: &HashMap<String, String>| rename(e, names);
        match s {
            S::Let { name, ty, mut init } => {
                rename(&mut init, names);
                let new = self.fresh(&name);
                names.insert(name.clone(), new.clone());
                own.insert(name);
                out.push(S::Let { name: new, ty, init });
            }
            S::Do(E::Set(op, target, mut value)) if matches!(&*target, E::Name(n) if own.contains(n)) => {
                let E::Name(name) = *target else { unreachable!("a name") };
                rename(&mut value, names);
                let init = if op == "=" {
                    *value
                } else {
                    E::Bin(op.trim_end_matches('=').to_string(), Box::new(E::Name(names[&name].clone())), value)
                };
                let new = self.fresh(&name);
                names.insert(name, new.clone());
                out.push(S::Let { name: new, ty: None, init });
            }
            // Only for its scope, which a name of its own replaces.
            S::Block(b) => {
                let shadowed: Vec<(String, Option<String>)> = b.iter().filter_map(|s| match s {
                    S::Let { name, .. } => Some((name.clone(), names.get(name).cloned())),
                    _ => None,
                }).collect();
                let outer = own.clone();
                for s in b {
                    self.distinct_one(s, names, own, out);
                }
                for (name, old) in shadowed {
                    match old {
                        Some(old) => names.insert(name, old),
                        None => names.remove(&name),
                    };
                }
                *own = outer;
            }
            mut s => {
                for e in exprs_mut(&mut s) {
                    rename(e, names);
                }
                for l in lists_mut(&mut s) {
                    *l = self.distinct(std::mem::take(l), names, &HashSet::new());
                }
                out.push(s);
            }
        }
    }
}

fn rename(e: &mut E, names: &HashMap<String, String>) {
    if let E::Name(n) = e {
        if let Some(new) = names.get(n) {
            n.clone_from(new);
        }
    }
    for k in kids_mut(e) {
        rename(k, names);
    }
}

fn renamed(list: &mut [S], names: &HashMap<String, String>) {
    for s in list {
        if let S::Let { name, .. } = s {
            name.clone_from(&names[name]);
        }
        for e in exprs_mut(s) {
            rename(e, names);
        }
        for l in lists_mut(s) {
            renamed(l, names);
        }
    }
}

/// What a variable is known to hold: another name, or a number.
type Known = HashMap<String, E>;

fn forget(known: &mut Known, name: &str) {
    known.remove(name);
    known.retain(|_, v| !matches!(v, E::Name(n) if n == name));
}

fn same_value(a: &E, b: &E) -> bool {
    match (a, b) {
        (E::Num(x), E::Num(y)) => x == y || matches!((x.parse::<f64>(), y.parse::<f64>()), (Ok(x), Ok(y)) if x.to_bits() == y.to_bits()),
        _ => a == b,
    }
}

fn substitute(e: &mut E, known: &Known) {
    match e {
        E::Name(n) => {
            if let Some(v) = known.get(n) {
                *e = v.clone();
            }
        }
        E::Set(_, t, v) => {
            // The target keeps its name; an element's index does not.
            if !matches!(**t, E::Name(_)) {
                substitute(t, known);
            }
            substitute(v, known);
        }
        E::Un(op, _) | E::Post(op, _) if op == "++" || op == "--" => {}
        _ => kids_mut(e).into_iter().for_each(|k| substitute(k, known)),
    }
}

/// Copies read at their source, and a store of what its variable holds already dropped.
fn propagate(list: &mut Vec<S>, known: &mut Known) {
    let mut out = Vec::with_capacity(list.len());
    for mut s in std::mem::take(list) {
        // A later part of an expression can read what an earlier part wrote.
        let inline = |s: &S| {
            let mut w = HashSet::new();
            let plain = matches!(s, S::Do(E::Set(_, t, _)) if matches!(**t, E::Name(_)));
            for e in exprs(s) {
                each(e, &mut |x| w.extend(written(x).map(str::to_string)));
                if plain {
                    if let E::Set(_, _, v) = e {
                        w.clear();
                        each(v, &mut |x| w.extend(written(x).map(str::to_string)));
                    }
                }
            }
            w
        };
        if is_loop(&s) || matches!(s, S::Switch(..)) {
            for n in writes_of(&s) {
                forget(known, &n);
            }
        } else {
            for n in inline(&s) {
                forget(known, &n);
            }
        }
        for e in exprs_mut(&mut s) {
            substitute(e, known);
        }
        match &mut s {
            S::Let { name, init, .. } => {
                if matches!(init, E::Num(_)) || matches!(init, E::Name(n) if n != "this" && !n.is_empty() && !is_field(n)) {
                    known.insert(name.clone(), init.clone());
                }
            }
            S::Do(E::Set(op, t, v)) if matches!(**t, E::Name(_)) => {
                let E::Name(n) = &**t else { unreachable!("a name") };
                let plain = op == "=" && (matches!(**v, E::Num(_)) || matches!(&**v, E::Name(v) if !is_field(v)));
                if op == "=" && (**v == **t || known.get(n).is_some_and(|k| same_value(k, v))) {
                    continue;
                }
                forget(known, n);
                if plain {
                    known.insert(n.clone(), (**v).clone());
                }
            }
            S::If(_, a, b) => {
                let (mut ka, mut kb) = (known.clone(), known.clone());
                propagate(a, &mut ka);
                propagate(b, &mut kb);
                *known = match (ends(a), ends(b)) {
                    (true, false) => kb,
                    (false, true) => ka,
                    _ => ka.into_iter().filter(|(n, v)| kb.get(n).is_some_and(|w| same_value(v, w))).collect(),
                };
                let mut inner = HashSet::new();
                for l in [&*a, &*b] {
                    inner.extend(l.iter().filter_map(|s| if let S::Let { name, .. } = s { Some(name.clone()) } else { None }));
                }
                known.retain(|n, v| !inner.contains(n) && !matches!(v, E::Name(v) if inner.contains(v)));
            }
            _ => lists_mut(&mut s).into_iter().for_each(|l| propagate(l, &mut known.clone())),
        }
        out.push(s);
    }
    *list = out;
}

fn truth(e: &E) -> Option<bool> {
    match e {
        E::Name(n) if n == "true" => Some(true),
        E::Name(n) if n == "false" => Some(false),
        _ => None,
    }
}

/// A test of two numbers answered, and what it decides taken.
#[allow(clippy::many_single_char_names)]
fn fold(e: &mut E) {
    kids_mut(e).into_iter().for_each(fold);
    let answer = |b: bool| E::Name(b.to_string());
    let new = match &*e {
        E::Bin(op, a, b) if op == "===" || op == "!==" => match (&**a, &**b) {
            (E::Num(x), E::Num(y)) => match (x.parse::<f64>(), y.parse::<f64>()) {
                #[allow(clippy::float_cmp)]
                (Ok(x), Ok(y)) => Some(answer((x == y) == (op == "==="))),
                _ => None,
            },
            _ => None,
        },
        E::Bin(op, a, b) if op == "||" || op == "&&" => truth(a).map(|t| if t == (op == "||") { answer(t) } else { (**b).clone() }),
        E::Un(op, a) if op == "!" => truth(a).map(|t| answer(!t)),
        E::Tern(c, a, b) => truth(c).map(|t| if t { (**a).clone() } else { (**b).clone() }),
        _ => None,
    };
    if let Some(new) = new {
        *e = new;
    }
}

/// The names read at a jump's target.
#[derive(Clone, Default)]
struct Targets {
    out: HashSet<String>,
    again: HashSet<String>,
}

fn read_names(e: &E, live: &mut HashSet<String>) {
    match e {
        E::Set(op, t, v) if op == "=" && matches!(**t, E::Name(_)) => read_names(v, live),
        E::Name(n) => {
            live.insert(n.clone());
        }
        _ => kids(e).into_iter().for_each(|k| read_names(k, live)),
    }
}

fn has_effect(e: &E) -> bool {
    let mut hit = false;
    each(e, &mut |x| {
        hit |= match x {
            E::Set(..) | E::Post(..) | E::New(..) => true,
            E::Un(op, _) => op == "++" || op == "--",
            E::Call(f, _) => !is_pure_callee(f),
            _ => false,
        };
    });
    hit
}

/// Drops every store no later read can see; `live` is what is read after the list,
/// and on return what is read before it.
fn drop_dead(list: &mut Vec<S>, live: &mut HashSet<String>, at: &Targets) {
    let mut out = Vec::with_capacity(list.len());
    for mut s in std::mem::take(list).into_iter().rev() {
        match &mut s {
            S::Let { name, ty, init } => {
                let used = live.remove(name);
                if !used && !has_effect(init) {
                    if mentions_in(&out, name) {
                        out.push(S::Let { name: name.clone(), ty: ty.clone(), init: if matches!(init, E::Num(_)) || *init == no_value() { init.clone() } else { E::Num("0".into()) } });
                    }
                    continue;
                }
                read_names(init, live);
                // `tsc` refuses a local nothing reads; what fills it still runs.
                if !used && !mentions_in(&out, name) {
                    s = S::Do(init.clone());
                }
            }
            S::Do(E::Set(op, t, v)) if matches!(**t, E::Name(_)) => {
                let E::Name(n) = &**t else { unreachable!("a name") };
                let was_live = live.contains(n);
                if !was_live && !has_effect(v) {
                    continue;
                }
                if op == "=" {
                    live.remove(n);
                }
                read_names(v, live);
                if !was_live {
                    s = S::Do((**v).clone());
                }
            }
            S::Do(e) => read_names(e, live),
            S::Return(e) => {
                live.clear();
                if let Some(e) = e {
                    read_names(e, live);
                }
            }
            S::Throw(e) => {
                live.clear();
                read_names(e, live);
            }
            S::Break => live.clone_from(&at.out),
            S::Continue => live.clone_from(&at.again),
            S::If(c, a, b) => {
                let mut other = live.clone();
                drop_dead(a, live, at);
                drop_dead(b, &mut other, at);
                live.extend(other);
                if a.is_empty() && b.is_empty() && !has_effect(c) {
                    continue;
                }
                if a.is_empty() && !b.is_empty() {
                    std::mem::swap(a, b);
                    *c = negated(c);
                }
                read_names(c, live);
            }
            S::Switch(on, arms) => {
                let after = Targets { out: live.clone(), again: at.again.clone() };
                let mut entered = live.clone();
                for (_, b) in arms.iter_mut().rev() {
                    drop_dead(b, live, &after);
                    entered.extend(live.iter().cloned());
                }
                *live = entered;
                read_names(on, live);
            }
            S::Block(b) => drop_dead(b, live, at),
            S::While(..) | S::DoWhile(..) | S::For(..) => {
                // Whatever the loop reads anywhere, its next pass may read, unless a
                // pass always sets it first.
                let mut within = live.clone();
                each_in(std::slice::from_ref(&s), &mut |e| {
                    if let E::Name(n) = e {
                        within.insert(n.clone());
                    }
                });
                let again = Targets { out: within.clone(), again: within.clone() };
                for l in lists_mut(&mut s) {
                    drop_dead(l, &mut within.clone(), &again);
                }
                let head: Vec<&E> = exprs(&s);
                within.retain(|n| live.contains(n) || head.iter().any(|e| mentions(e, n)) || !lists(&s).iter().all(|l| set_first(l, n)));
                *live = within;
            }
        }
        out.push(s);
    }
    out.reverse();
    *list = out;
}

/// `!c`, by the opposite operator only where a NaN answers both alike.
fn negated(c: &E) -> E {
    match c {
        E::Un(op, a) if op == "!" => (**a).clone(),
        E::Bin(op, a, b) if op == "===" => E::Bin("!==".into(), a.clone(), b.clone()),
        E::Bin(op, a, b) if op == "!==" => E::Bin("===".into(), a.clone(), b.clone()),
        _ => E::Un("!".into(), Box::new(c.clone())),
    }
}

fn is_blank(init: &E) -> bool {
    matches!(init, E::Num(_)) || *init == no_value()
}

/// Each `let x = <number>` moved into the block that uses it, or into every block
/// that does where each sets it before reading it.
fn sink(list: &mut Vec<S>) {
    let mut at = 0;
    while at < list.len() {
        let S::Let { name, init, .. } = &list[at] else {
            at += 1;
            continue;
        };
        let name = name.clone();
        let mut holders = Vec::new();
        let mut own = !is_blank(init);
        for (j, s) in list.iter().enumerate().skip(at + 1) {
            own |= exprs(s).iter().any(|e| mentions(e, &name));
            for (k, l) in lists(s).into_iter().enumerate() {
                if mentions_in(l, &name) {
                    own |= matches!(s, S::Switch(..));
                    holders.push((j, k, set_first(l, &name), is_loop(s)));
                }
            }
        }
        let fits = match holders[..] {
            [(_, _, sets, looped)] => sets || !looped,
            _ => holders.iter().all(|h| h.2),
        };
        if own || holders.is_empty() || !fits {
            at += 1;
            continue;
        }
        let decl = list.remove(at);
        for (j, k, ..) in holders {
            let mut inside = lists_mut(&mut list[j - 1]);
            let first = inside[k].iter().position(|s| mentions_in(std::slice::from_ref(s), &name)).expect("a use");
            inside[k].insert(first, decl.clone());
        }
    }
    for s in list.iter_mut() {
        lists_mut(s).into_iter().for_each(sink);
    }
    // `let x = 0;` right before `x = v;`, or before both arms of an `if` set it.
    let mut k = 0;
    while k + 1 < list.len() {
        let next = |name: &str| list[k + 1..].iter().position(|s| mentions_in(std::slice::from_ref(s), name));
        let far = match &list[k] {
            S::Let { name, init, .. } if is_blank(init) => next(name).filter(|&j| list[k + 1..=k + j].iter().any(|s| !matches!(s, S::Let { init, .. } if is_blank(init)))),
            _ => None,
        };
        match far {
            Some(j) => {
                let decl = list.remove(k);
                list.insert(k + j, decl);
            }
            None => k += 1,
        }
    }
    k = 0;
    while k + 1 < list.len() {
        let joined = match (&list[k], &list[k + 1]) {
            (S::Let { name, ty, init }, S::Do(E::Set(op, t, v))) if op == "=" && is_blank(init) && **t == E::Name(name.clone()) && !mentions(v, name) => {
                Some(S::Let { name: name.clone(), ty: ty.clone(), init: (**v).clone() })
            }
            (S::Let { name, ty, init }, S::If(c, a, b)) if is_blank(init) && !mentions(c, name) => match (sole_store(a, name), sole_store(b, name)) {
                (Some(a), Some(b)) => Some(S::Let {
                    name: name.clone(),
                    ty: ty.clone(),
                    init: E::Tern(Box::new(c.clone()), Box::new(a.clone()), Box::new(b.clone())),
                }),
                _ => None,
            },
            _ => None,
        };
        if let Some(s) = joined {
            list.splice(k..k + 2, [s]);
        }
        k += 1;
    }
}

/// The value of a list that is one store to `name`.
fn sole_store<'s>(list: &'s [S], name: &str) -> Option<&'s E> {
    match list {
        [S::Do(E::Set(op, t, v))] if op == "=" && **t == E::Name(name.to_string()) && !mentions(v, name) => Some(v),
        _ => None,
    }
}

fn set_first(list: &[S], name: &str) -> bool {
    let first = list.iter().find(|s| mentions_in(std::slice::from_ref(s), name));
    matches!(first, Some(S::Do(E::Set(op, t, v))) if op == "=" && **t == E::Name(name.to_string()) && !mentions(v, name))
}

/// A candle range spelled inline, and the call that answers the same.
fn ranges_called(e: &mut E) {
    if let Some(call) = range_call(e) {
        *e = call;
    }
    kids_mut(e).into_iter().for_each(ranges_called);
}

#[allow(clippy::many_single_char_names)]
fn range_call(e: &E) -> Option<E> {
    let arm = |e: &E, kind: &str| match e {
        E::Tern(c, a, rest) => match &**c {
            E::Bin(op, t, n) if op == "===" && **n == E::Num(kind.into()) => Some(((**t).clone(), (**a).clone(), (**rest).clone())),
            _ => None,
        },
        _ => None,
    };
    let bin = |op: &str, a: &E, b: &E| E::Bin(op.into(), Box::new(a.clone()), Box::new(b.clone()));
    let (kind, body, rest) = arm(e, "0")?;
    let (_, span, rest) = arm(&rest, "1")?;
    arm(&rest, "2")?;
    let none = E::Num("0.0".into());
    let E::Call(_, args) = &body else { return None };
    let ([E::Bin(_, close, open)], E::Bin(_, high, low)) = (args.as_slice(), &span) else { return None };
    let pick = |a: &E, b: &E| E::Tern(Box::new(bin(">=", close, open)), Box::new(a.clone()), Box::new(b.clone()));
    let spelled = bin("+", &bin("-", high, &pick(close, open)), &bin("-", &pick(open, close), low));
    let test = |n: &str| Box::new(bin("===", &kind, &E::Num(n.into())));
    let abs = E::Call(Box::new(E::Member(Box::new(E::Name("Math".into())), "abs".into())), vec![bin("-", close, open)]);
    let whole = E::Tern(test("0"), Box::new(abs), Box::new(E::Tern(test("1"), Box::new(bin("-", high, low)), Box::new(E::Tern(test("2"), Box::new(spelled), Box::new(none))))));
    assert!(*e == whole, "a candle range of another shape: {}", show(e));
    Some(E::Call(Box::new(E::Name("candleRange".into())), vec![kind, (**open).clone(), (**high).clone(), (**low).clone(), (**close).clone()]))
}

/// `nonFiniteBar`'s choice of a name among several, left to `nonFiniteBars`.
fn bars_handed(e: &mut E) {
    let E::Call(f, args) = &*e else { return };
    let [label, E::Tern(..)] = args.as_slice() else { return };
    if **f != E::Name("nonFiniteBar".into()) {
        return;
    }
    let (mut names, mut rest) = (Vec::new(), &args[1]);
    while let E::Tern(_, name, next) = rest {
        names.push(show(name));
        rest = next;
    }
    names.push(show(rest));
    let bars: Vec<&str> = names.iter().map(|n| n.trim_matches('\'')).collect();
    let mut handed = vec![label.clone(), E::Str(format!("'{}'", bars.join(" ")))];
    handed.extend(bars.iter().map(|b| E::Name((*b).to_string())));
    *e = E::Call(Box::new(E::Name("nonFiniteBars".into())), handed);
}

fn each_expr_mut(list: &mut [S], f: &mut dyn FnMut(&mut E)) {
    for s in list {
        exprs_mut(s).into_iter().for_each(&mut *f);
        for l in lists_mut(s) {
            each_expr_mut(l, f);
        }
    }
}

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

/// A global's function: `Math.abs`, `Number.isFinite`.
fn is_global_function(e: &E) -> bool {
    matches!(e, E::Member(o, _) if matches!(&**o, E::Name(n) if n == "Math" || n == "Number"))
}

const PURE: [&str; 3] = ["fma", "fmaSlow", "candleRange"];

fn is_pure_callee(f: &E) -> bool {
    is_global_function(f) || matches!(f, E::Name(n) if PURE.contains(&n.as_str()) || SHARED.iter().any(|(_, s)| s == n))
}

/// The locals a shared global function is held in.
const SHARED: [(&str, &str); 3] = [("Number.isFinite", "finite"), ("Math.abs", "abs"), ("Math.sqrt", "sqrt")];

/// Whether `e` always answers the same while the names it reads keep their values.
fn is_steady(e: &E) -> bool {
    match e {
        E::Num(_) => true,
        E::Name(n) => n != "out" && truth(e).is_none() && n != "this" && n != "undefined" && n != "null",
        E::Str(_) | E::New(..) | E::Post(..) | E::Set(..) | E::As(..) => false,
        // A field of the handle, never of a sink or a sub-stream's.
        E::Member(o, f) => is_global_function(e) || (matches!(&**o, E::Name(n) if n == "sp") && !f.is_empty()),
        E::Index(o, i) => !STORES_ELEMENTS.get() && (matches!(&**o, E::Member(..)) || matches!(&**o, E::Name(n) if is_field(n))) && is_steady(o) && is_steady(i),
        E::Un(op, a) => matches!(op.as_str(), "-" | "+" | "!" | "~") && is_steady(a),
        E::Bin(_, a, b) => is_steady(a) && is_steady(b),
        E::Tern(a, b, c) => is_steady(a) && is_steady(b) && is_steady(c),
        E::Call(f, args) => is_pure_callee(f) && args.iter().all(is_steady),
    }
}

/// How an operand reaches its operation: through the accumulator, or in a register,
/// which a computed value must first be stored to and a local already has.
#[derive(Clone, Copy, PartialEq)]
enum Way {
    Acc,
    Reg,
}

/// Half bytes of bytecode, near enough to tell a gain from a loss.
const STORE: i32 = 3;
const LOAD: i32 = 4;

#[allow(clippy::many_single_char_names)]
fn cost(e: &E, way: Way) -> i32 {
    let plain = match e {
        E::Name(n) if is_field(n) => 8,
        E::Name(_) => return if way == Way::Reg { 0 } else { LOAD },
        E::Num(n) => if n == "0" { 2 } else { 4 },
        E::Str(_) => 4,
        E::Member(o, _) if matches!(&**o, E::Name(n) if n == "Math" || n == "Number") => 6 + STORE + 8,
        E::Member(o, _) => cost(o, Way::Reg) + 8,
        E::Index(o, i) => cost(o, Way::Reg) + cost(i, Way::Acc) + 6,
        // A test jumps on the opposite answer.
        E::Un(op, a) if op == "!" => cost(a, Way::Acc),
        E::Un(_, a) | E::Post(_, a) => cost(a, Way::Acc) + 4,
        E::As(a, _) => return cost(a, way),
        E::Bin(op, a, b) if op == "&&" || op == "||" || op == "??" => cost(a, Way::Acc) + 4 + cost(b, Way::Acc),
        E::Bin(op, a, b) if matches!(&**b, E::Num(n) if n.parse::<i8>().is_ok()) && precedence(op) != 6 && precedence(op) != 7 => cost(a, Way::Acc) + 6,
        E::Bin(_, a, b) => cost(a, Way::Reg) + cost(b, Way::Acc) + 6,
        E::Tern(c, a, b) => cost(c, Way::Acc) + 4 + cost(a, Way::Acc) + 4 + cost(b, Way::Acc),
        E::Call(f, args) | E::New(f, args) => {
            let receiver = if matches!(**f, E::Member(..)) { STORE + 2 } else { 0 };
            // Three arguments or more go in registers of their own, a local copied to one.
            let copies = if args.len() > 2 { args.iter().filter(|a| matches!(a, E::Name(_))).count() } else { 0 };
            cost(f, Way::Reg) + receiver + args.iter().map(|a| cost(a, Way::Reg)).sum::<i32>() + 6 * i32::try_from(copies).expect("a few") + 10
        }
        E::Set(_, t, v) => {
            cost(v, Way::Acc)
                + match &**t {
                    E::Name(n) if is_field(n) => 8,
                    E::Index(o, i) => cost(o, Way::Reg) + cost(i, Way::Reg) + 6,
                    _ => STORE,
                }
        }
    };
    plain + if way == Way::Reg { STORE } else { 0 }
}

/// `list` in half bytes of bytecode.
fn size(list: &[S]) -> i32 {
    let of = |e: &E| cost(e, Way::Acc);
    list.iter()
        .map(|s| match s {
            S::Let { init, .. } => if *init == no_value() { 0 } else { cost(init, Way::Reg) },
            S::Do(e) | S::Throw(e) => of(e) + 2,
            S::If(c, then, other) => of(c) + 4 + size(then) + size(other) + if other.is_empty() { 0 } else { 4 },
            S::While(c, b) | S::DoWhile(b, c) => of(c) + 10 + size(b),
            S::For(i, c, u, b) => [i, c, u].into_iter().flatten().map(of).sum::<i32>() + 10 + size(b),
            S::Switch(on, arms) => cost(on, Way::Reg) + arms.iter().map(|(l, b)| 8 + l.as_ref().map_or(0, of) + size(b)).sum::<i32>(),
            S::Return(e) => e.as_ref().map_or(0, of) + 2,
            S::Break | S::Continue => 4,
            S::Block(b) => size(b),
        })
        .sum()
}

/// Visits `e` with the way each part is reached and whether it is always evaluated.
#[allow(clippy::many_single_char_names)]
fn reach<'e>(e: &'e E, way: Way, always: bool, f: &mut dyn FnMut(&'e E, Way, bool)) {
    f(e, way, always);
    match e {
        E::Num(_) | E::Str(_) | E::Name(_) => {}
        E::Member(a, _) => reach(a, Way::Reg, always, f),
        E::Un(_, a) | E::Post(_, a) | E::As(a, _) => reach(a, Way::Acc, always, f),
        E::Index(a, b) => {
            reach(a, Way::Reg, always, f);
            reach(b, Way::Acc, always, f);
        }
        E::Bin(op, a, b) => {
            let short = matches!(op.as_str(), "&&" | "||" | "??");
            reach(a, if short { Way::Acc } else { Way::Reg }, always, f);
            reach(b, Way::Acc, always && !short, f);
        }
        E::Set(op, t, v) => {
            if !matches!(**t, E::Name(_)) {
                for k in kids(t) {
                    reach(k, Way::Reg, always, f);
                }
            }
            reach(v, Way::Acc, always && op != "??=", f);
        }
        E::Tern(c, a, b) => {
            reach(c, Way::Acc, always, f);
            reach(a, Way::Acc, false, f);
            reach(b, Way::Acc, false, f);
        }
        E::Call(c, args) | E::New(c, args) => {
            reach(c, Way::Reg, always, f);
            for a in args {
                reach(a, Way::Reg, always, f);
            }
        }
    }
}

/// Each local computed once and read once computed where it is read instead, but
/// arithmetic never past a branch, which would start it later, and a step's choice
/// between two values not at all, for the same reason.
fn inline_once(list: &mut Vec<S>, step: bool) {
    let mut at = 0;
    while at < list.len() {
        let one = match &list[at] {
            S::Let { name, init, .. } if is_steady(init) && !is_blank(init) => {
                let rest = &list[at + 1..];
                let (whole, head) = extent(rest, init);
                let mut uses = 0;
                each_in(rest, &mut |e| uses += usize::from(matches!(e, E::Name(n) if n == name)));
                let mut computes = false;
                let mut chooses = false;
                each(init, &mut |e| {
                    computes |= matches!(e, E::Bin(..) | E::Call(..));
                    chooses |= matches!(e, E::Tern(..));
                });
                let branch = |s: &S| !lists(s).is_empty();
                let at_use = rest.iter().position(|s| mentions_in(std::slice::from_ref(s), name));
                at_use.filter(|&j| {
                    let late = (step && chooses) || (computes && rest[..j].iter().any(branch));
                    uses == 1 && !late && !writes(rest).contains(name) && !in_loop(&rest[j], name) && (j < whole || (j == whole && head && mentions(head_expr(&rest[j]), name)))
                })
            }
            _ => None,
        };
        let Some(j) = one else {
            at += 1;
            continue;
        };
        let S::Let { name, init, .. } = list.remove(at) else { unreachable!("a declaration") };
        put(&mut list[at + j], &name, &init);
    }
    for s in list.iter_mut() {
        for l in lists_mut(s) {
            inline_once(l, step);
        }
    }
}

fn in_loop(s: &S, name: &str) -> bool {
    (is_loop(s) && mentions_in(std::slice::from_ref(s), name)) || lists(s).into_iter().flatten().any(|s| in_loop(s, name))
}

fn put(s: &mut S, name: &str, value: &E) {
    let known = Known::from([(name.to_string(), value.clone())]);
    for e in exprs_mut(s) {
        substitute(e, &known);
    }
    for l in lists_mut(s) {
        for s in &mut *l {
            put(s, name, value);
        }
    }
}

/// What a statement evaluates before anything else can happen.
fn first_expr(s: &S) -> Option<&E> {
    match s {
        S::Let { init: e, .. } | S::Do(e) | S::If(e, ..) | S::While(e, _) | S::Switch(e, _) | S::Throw(e) | S::Return(Some(e)) => Some(e),
        S::For(a, b, ..) => a.as_ref().or(b.as_ref()),
        _ => None,
    }
}

/// How much of `list` can read one value of `wanted`: whole statements, and whether
/// the next one can in what it evaluates first.
fn extent(list: &[S], wanted: &E) -> (usize, bool) {
    let mut names = HashSet::new();
    each(wanted, &mut |x| {
        if let E::Name(n) = x {
            names.insert(n.as_str());
        }
    });
    for (k, s) in list.iter().enumerate() {
        if writes_of(s).iter().all(|n| !names.contains(n.as_str())) {
            continue;
        }
        let head = match s {
            S::Do(E::Set(_, t, v)) => matches!(**t, E::Name(_)) && !has_effect(v),
            S::If(c, ..) => !has_effect(c),
            _ => false,
        };
        return (k, head);
    }
    (list.len(), false)
}

fn head_expr(s: &S) -> &E {
    match s {
        S::Do(E::Set(_, _, v)) => v,
        S::If(c, ..) => c,
        _ => unreachable!("a head"),
    }
}

fn head_expr_mut(s: &mut S) -> &mut E {
    match s {
        S::Do(E::Set(_, _, v)) => v,
        S::If(c, ..) => c,
        _ => unreachable!("a head"),
    }
}

fn saving(list: &[S], wanted: &E) -> i32 {
    let (whole, head) = extent(list, wanted);
    let mut total = 0;
    let mut count = |e: &E| {
        reach(e, Way::Acc, true, &mut |x, way, _| {
            if x == wanted {
                total += cost(x, way) - cost(&E::Name(String::new()), way);
            }
        });
    };
    each_stmt(&list[..whole], &mut |s| exprs(s).into_iter().for_each(&mut count));
    if head {
        count(head_expr(&list[whole]));
    }
    total - cost(wanted, Way::Acc) - STORE
}

fn replace(e: &mut E, wanted: &E, by: &str) {
    if e == wanted {
        *e = E::Name(by.to_string());
        return;
    }
    for k in kids_mut(e) {
        replace(k, wanted, by);
    }
}

fn replace_in(s: &mut S, wanted: &E, by: &str) {
    for e in exprs_mut(s) {
        replace(e, wanted, by);
    }
    for l in lists_mut(s) {
        for s in &mut *l {
            replace_in(s, wanted, by);
        }
    }
}

fn share_from(list: &mut [S], wanted: &E, by: &str) {
    let (whole, head) = extent(list, wanted);
    for s in &mut list[..whole] {
        replace_in(s, wanted, by);
    }
    if head {
        replace(head_expr_mut(&mut list[whole]), wanted, by);
    }
}

impl Pass {
    /// Each expression a statement always evaluates and later code evaluates again
    /// held in a local, where that is fewer bytes.
    fn share(&mut self, list: &mut Vec<S>) {
        let mut at = 0;
        while at < list.len() {
            // The value a declaration computes is already in a local.
            if let S::Let { name, init, .. } = &list[at] {
                let (name, init) = (name.clone(), init.clone());
                let kept = !writes(&list[at + 1..]).contains(&name);
                if kept && is_steady(&init) && !is_local_or_number(&init) {
                    share_from(&mut list[at + 1..], &init, &name);
                }
            }
            loop {
                let mut found: Vec<&E> = Vec::new();
                if let Some(e) = first_expr(&list[at]) {
                    reach(e, Way::Acc, true, &mut |x, _, always| {
                        if always && !is_local_or_number(x) && !matches!(x, E::Un(op, _) if op == "!") && is_steady(x) && !found.contains(&x) {
                            found.push(x);
                        }
                    });
                }
                let best = found.into_iter().map(|e| (saving(&list[at..], e), e)).filter(|(s, _)| *s > 0).max_by_key(|(s, e)| (*s, cost(e, Way::Acc)));
                let Some((_, wanted)) = best else { break };
                let wanted = wanted.clone();
                let name = self.fresh(&base_name(&wanted));
                share_from(&mut list[at..], &wanted, &name);
                list.insert(at, S::Let { name, ty: None, init: wanted });
            }
            at += 1;
        }
        for s in list.iter_mut() {
            for l in lists_mut(s) {
                self.share(l);
            }
        }
    }
}

fn base_name(e: &E) -> String {
    let spelled = show(e);
    if let Some((_, s)) = SHARED.iter().find(|(f, _)| *f == spelled) {
        return (*s).to_string();
    }
    match e {
        E::Member(_, f) => f.clone(),
        E::Name(n) => n.trim_start_matches("sp.").to_string(),
        E::Index(..) => "elem".to_string(),
        E::Bin(op, ..) if matches!(precedence(op), 1 | 2 | 6 | 7) => "test".to_string(),
        _ => "term".to_string(),
    }
}

thread_local!(static AS_RENDERED: Cell<bool> = const { Cell::new(false) });

/// What `f` generates with every `peek` as its frame renders it, for a test of
/// what the frames say, which another backend's can be compared with.
pub fn as_rendered<T>(f: impl FnOnce() -> T) -> T {
    let before = AS_RENDERED.replace(true);
    let out = f();
    AS_RENDERED.set(before);
    out
}

/// The most [`size`] gives a `peek` that V8 still inlines, at 460 bytes: as its frame
/// renders it, with `candleRange` called, and with `nonFiniteBars` called too.
const RENDERED: i32 = 480;
const RANGED: i32 = 460;
const HANDED: i32 = 472;

thread_local!(static STORES_ELEMENTS: Cell<bool> = const { Cell::new(false) });

/// The body `list` shortened, calling `candleRange` for each range if `ranges` and
/// leaving the bar that is not finite for the thrower to find if `bars`. `stored` is
/// what is read after it: a step's fields.
fn rewritten(mut list: Vec<S>, signature: &str, ranges: bool, bars: bool, stored: &HashSet<String>) -> Vec<S> {
    // What the body names beyond its own locals, the parameters first.
    let mut taken: HashSet<String> = tokens(signature).into_iter().filter(|t| is_name(t)).collect();
    let mut declared = HashSet::new();
    each_stmt(&list, &mut |s| {
        if let S::Let { name, .. } = s {
            declared.insert(name.clone());
        }
    });
    each_in(&list, &mut |e| {
        if let E::Name(n) = e {
            if !declared.contains(n) {
                taken.insert(n.clone());
            }
        }
    });
    if ranges {
        each_expr_mut(&mut list, &mut ranges_called);
    }
    if bars {
        each_expr_mut(&mut list, &mut bars_handed);
    }
    each_in(&list, &mut |e| {
        if let E::Call(f, _) = e {
            if let E::Name(n) = &**f {
                if !declared.contains(n) {
                    taken.insert(n.clone());
                }
            }
        }
    });
    let mut pass = Pass { taken, base: HashMap::new() };
    let mut list = pass.distinct(list, &HashMap::new(), &HashSet::new());
    each_in(&list, &mut |e| {
        if let E::Set(_, t, _) | E::Un(_, t) | E::Post(_, t) = e {
            let writes = matches!(e, E::Set(..) | E::Post(..)) || matches!(e, E::Un(op, _) if op == "++" || op == "--");
            assert!(!writes || !show(t).starts_with("sp.") || !stored.is_empty() || STORES_ELEMENTS.get(), "a peek writes its handle: {}", show(e));
        }
    });
    let tidy = |list: &mut Vec<S>| loop {
        let before = list.clone();
        propagate(list, &mut HashMap::new());
        each_expr_mut(list, &mut fold);
        drop_dead(list, &mut stored.clone(), &Targets::default());
        inline_once(list, !stored.is_empty());
        sink(list);
        if *list == before {
            break;
        }
    };
    tidy(&mut list);
    loop {
        let before = list.clone();
        pass.share(&mut list);
        tidy(&mut list);
        if list == before {
            break;
        }
    }
    pass.settle(&mut list);
    list
}

/// `text`, a stream section, with its handle's `peek` in fewer bytes of bytecode,
/// unless it is short enough to be inlined already.
#[must_use]
pub fn shorten(text: &str) -> String {
    shortened(text, RENDERED)
}

/// A `peek` not inlined either way is rewritten only where that saves this share of it:
/// less rearranges it, and may slow it.
const SAVED: f64 = 0.06;

fn shortened(text: &str, inlined: i32) -> String {
    if AS_RENDERED.get() {
        return text.to_string();
    }
    let head = text.find("\n  peek(").expect("a peek") + 1;
    let from = head + text[head..].find("{\n").expect("peek's body") + 2;
    let to = from + text[from..].find("\n  }\n").expect("peek's end") + 1;
    let mut reader = Reader { toks: tokens(&text[from..to]), at: 0 };
    let count = reader.toks.len();
    let mut list = Vec::new();
    while reader.at < count {
        reader.stmt(&mut list);
    }
    // One V8 inlines as it stands gains nothing from being shorter, and may lose.
    if size(&list) <= 2 * inlined {
        return text.to_string();
    }
    let signature = &text[head..from];
    // Either call costs time, so each only where the `peek` is then inlined.
    let list = [(false, RANGED), (true, HANDED)]
        .into_iter()
        .map(|(bars, most)| (rewritten(list.clone(), signature, true, bars, &HashSet::new()), most))
        .find_map(|(l, most)| (size(&l) <= 2 * most).then_some(l))
        .or_else(|| {
            let shorter = rewritten(list.clone(), signature, false, false, &HashSet::new());
            (f64::from(size(&shorter)) <= f64::from(size(&list)) * (1.0 - SAVED)).then_some(shorter)
        });
    let Some(list) = list else { return text.to_string() };
    let mut body = String::new();
    print(&list, "    ", &writes(&list), &mut body);
    format!("{}{body}{}", &text[..from], &text[to..])
}

const MANY_LOOPS: usize = 10;

/// `text`, a stream section, with each `StepImpl` in fewer bytes of bytecode.
#[must_use]
pub fn shorten_steps(text: &str) -> String {
    if AS_RENDERED.get() {
        return text.to_string();
    }
    let mut out = String::new();
    let mut rest = text;
    while let Some(head) = rest.find("StepImpl(sp: ").and_then(|at| rest[..at].rfind('\n').map(|n| n + 1)) {
        let from = head + rest[head..].find("{\n").expect("the step's body") + 2;
        let to = from + rest[from..].find("\n}\n").map_or(0, |n| n + 1);
        out.push_str(&rest[..from]);
        out.push_str(&step_body(&rest[head..from], &rest[from..to]).unwrap_or_else(|| rest[from..to].to_string()));
        rest = &rest[to..];
    }
    out + rest
}

fn step_body(signature: &str, body: &str) -> Option<String> {
    if !signature.starts_with("function ") {
        return None;
    }
    let toks = tokens(body);
    if toks.windows(3).any(|t| t[0] == "for" && t[2] == "let") {
        return None;
    }
    // Held across that many loops, the values cost more than the loads they
    // replace: PERCENTILE's update ran 5% slower.
    if toks.iter().filter(|t| matches!(t.as_str(), "while" | "for" | "do")).count() > MANY_LOOPS {
        return None;
    }
    let mut reader = Reader { toks, at: 0 };
    let count = reader.toks.len();
    let mut list = Vec::new();
    while reader.at < count {
        reader.stmt(&mut list);
    }
    let (before, touched) = (size(&list), field_accesses(&list));
    let loops = list.iter().any(has_loop);
    let list = stored_once(without_early_exit(list), signature)?;
    // Small enough to be inlined either way: then what it runs counts, not its bytes.
    let lighter = !loops && size(&list) <= FOLDED && field_accesses(&list) < touched;
    if size(&list) >= before && !lighter {
        return None;
    }
    let mut out = String::new();
    print(&list, "  ", &writes(&list), &mut out);
    Some(out)
}

fn has_loop(s: &S) -> bool {
    is_loop(s) || lists(s).into_iter().flatten().any(has_loop)
}

/// The loads and stores of the handle's fields `list` spells.
fn field_accesses(list: &[S]) -> usize {
    let field = |e: &E| matches!(e, E::Name(n) if is_field(n)) || matches!(e, E::Member(o, _) if **o == E::Name("sp".into()));
    let mut n = 0;
    each_in(list, &mut |e| {
        n += usize::from(field(e));
        n += match e {
            E::Set(op, t, _) => usize::from(op != "=" && field(t)),
            E::Post(_, t) => usize::from(field(t)),
            E::Un(op, t) => usize::from((op == "++" || op == "--") && field(t)),
            _ => 0,
        };
    });
    n
}

/// The most [`size`] gives an `update` with its step inside. V8 also bounds what it
/// inlines into one caller, so a caller of several streams gains from each call that
/// is gone, and loses if one `update` nears the limit of 460 bytes for itself.
const FOLDED: i32 = 640;

/// `text`, a stream section, with the step `update` and `step` call written inside
/// each, where it has no loop and the whole stays well under what V8 inlines.
#[must_use]
pub fn fold_step(text: &str) -> String {
    if AS_RENDERED.get() {
        return text.to_string();
    }
    let text = folded(text, "update").unwrap_or_else(|| text.to_string());
    // V8 inlines a function of under 28 bytes whatever its order, and the step it calls
    // then waits behind the caller's other streams: held inside, the two go in as one.
    folded(&text, "step").unwrap_or(text)
}

fn folded(text: &str, name: &str) -> Option<String> {
    let method = text.find(&format!("\n  {name}("))? + 1;
    let head = method + text[method..].find("{\n")? + 2;
    let end = head + text[head..].find("\n  }\n")? + 1;
    // The test that leaves, then the call, the count and the answer. An unscheduled
    // `step` has neither test nor count.
    let from = text[head..end].find("\n    }\n").map_or(head, |i| head + i + "\n    }\n".len());
    let lines: Vec<&str> = text[from..end].lines().map(|l| l.trim().trim_end_matches(';')).collect();
    let (call, count, answer) = match lines[..] {
        [call, count, answer] => (call, Some(count), answer),
        [call, answer] if from == head => (call, None, answer),
        _ => return None,
    };
    let (step, args) = call.strip_suffix(')')?.split_once("(this, ")?;
    let count = match count {
        Some(c) => format!("sp.{};", c.strip_prefix("this.")?),
        None => String::new(),
    };
    let answer = answer.strip_prefix("return this.")?;

    let at = text.find(&format!("\nfunction {step}(sp: "))? + 1;
    let open = at + text[at..].find(" {\n")? + 3;
    let close = open + text[open..].find("\n}\n")? + 1;
    let params: Vec<&str> = text[at..open].split_once(", ")?.1.split(", ").map(|p| p.split(':').next().expect("a name")).collect();
    let args: Vec<&str> = args.split(", ").collect();
    let toks = tokens(&text[open..close]);
    if params.len() != args.len() || toks.iter().any(|t| matches!(t.as_str(), "while" | "for" | "do" | "return" | "throw") || args.contains(&t.as_str())) {
        return None;
    }
    let mut reader = Reader { toks, at: 0 };
    let mut list = Vec::new();
    while reader.at < reader.toks.len() {
        reader.stmt(&mut list);
    }
    let bars = params.iter().zip(&args).map(|(p, a)| ((*p).to_string(), (*a).to_string())).collect();
    each_expr_mut(&mut list, &mut |e| rename(e, &bars));
    let ended = |mut list: Vec<S>, by: &str| {
        let mut tail = Reader { toks: tokens(&format!("{by} {count} {ANSWER}(sp.{answer});")), at: 0 };
        while tail.at < tail.toks.len() {
            tail.stmt(&mut list);
        }
        stored_once(list, &text[method..from])
    };
    let mut merged = ended(list.clone(), "")?;
    // Two arms that each store the answer leave it to be loaded again: held in a local
    // through them it is stored once. A cold block reads and writes the field itself.
    let loaded = matches!(merged.last(), Some(S::Do(E::Call(_, v))) if matches!(&v[..], [E::Name(n)] if is_field(n)));
    if loaded && !each_expr_mut_any(&mut list, &mut |e| cold_calls(e, &|_| {})) {
        let field = E::Member(Box::new(E::Name("sp".into())), answer.to_string());
        each_expr_mut(&mut list, &mut |e| replace(e, &field, ANSWER));
        list.insert(0, S::Let { name: ANSWER.into(), ty: None, init: field });
        merged = ended(list, &format!("sp.{answer} = {ANSWER};"))?;
    }
    let mut list = merged;
    let Some(S::Do(E::Call(_, value))) = list.pop() else { unreachable!("the answer") };
    list.push(S::Return(value.into_iter().next()));
    let leaving = &text[head..from];
    // The test, a load of the count before it and the call it guards.
    let tested = i32::try_from(leaving.matches("finite(").count()).expect("a few bars") * 14 + 60;
    if size(&list) + tested > FOLDED {
        return None;
    }
    let mut body = String::new();
    print(&list, "    ", &writes(&list), &mut body);
    let body = regex::Regex::new(r"\bsp\b").expect("a pattern").replace_all(&body, "this");
    let mut o = format!("{}{body}{}", &text[..from], &text[end..]);
    // A step nothing else calls goes with the call.
    if o.matches(&format!("{step}(")).count() == 1 {
        let at = o.find(&format!("\nfunction {step}(")).expect("the step");
        let close = at + o[at..].find("\n}\n").expect("its end") + 3;
        o.replace_range(at..close, "");
    }
    Some(o)
}

const ANSWER: &str = "answer";

fn each_expr_mut_any(list: &mut [S], f: &mut dyn FnMut(&mut E) -> bool) -> bool {
    let mut any = false;
    each_expr_mut(list, &mut |e| any |= f(e));
    any
}

/// `if (c) { a; return; } b` as `if (c) { a } else { b }`.
fn without_early_exit(mut list: Vec<S>) -> Vec<S> {
    let exits = |s: &S| matches!(s, S::If(_, a, b) if b.is_empty() && matches!(a.last(), Some(S::Return(None))));
    if let Some(at) = list.iter().position(exits) {
        let rest = without_early_exit(list.split_off(at + 1));
        let Some(S::If(_, a, b)) = list.last_mut() else { unreachable!("the exit") };
        a.pop();
        *b = rest;
    }
    list
}

/// The step `list` without the loads and stores it repeats, or `None` where its
/// fields can change under it: it hands the handle on, or leaves early.
fn stored_once(mut list: Vec<S>, signature: &str) -> Option<Vec<S>> {
    each_expr_mut(&mut list, &mut fields_as_names);
    let mut fields = BTreeSet::new();
    each_in(&list, &mut |e| {
        if let E::Name(n) = e {
            fields.extend(is_field(n).then(|| n.clone()));
        }
    });
    let cold = each_expr_mut_any(&mut list, &mut |e| cold_calls(e, &|args| {
        args[0] = no_value();
        args.extend(fields.iter().map(|f| E::Post("++".into(), Box::new(E::Name(f.clone())))));
    }));
    let (mut opaque, mut elements) = (false, cold);
    let mut stored = HashSet::new();
    each_in(&list, &mut |e| {
        opaque |= *e == E::Name("sp".into());
        elements |= matches!(e, E::Call(f, _) if matches!(&**f, E::Member(_, m) if matches!(m.as_str(), "set" | "fill" | "copyWithin")));
        if let E::Set(_, t, _) | E::Un(_, t) | E::Post(_, t) = e {
            elements |= matches!(&**t, E::Index(..)) && !matches!(e, E::Un(op, _) if op != "++" && op != "--");
        }
        stored.extend(written(e).filter(|n| is_field(n)).map(str::to_string));
    });
    each_stmt(&list, &mut |s| opaque |= matches!(s, S::Return(_) | S::Throw(_)));
    if opaque {
        return None;
    }
    let mut names: HashSet<String> = tokens(signature).into_iter().filter(|t| is_name(t)).collect();
    each_in(&list, &mut |e| {
        if let E::Name(n) = e {
            names.insert(n.clone());
        }
    });
    values_held(&mut list, &mut names);
    let before = STORES_ELEMENTS.replace(elements);
    let mut list = rewritten(list, signature, false, false, &stored);
    STORES_ELEMENTS.set(before);
    each_expr_mut(&mut list, &mut |e| {
        cold_calls(e, &|args| {
            args[0] = E::Name("sp".into());
            args.truncate(args.len() - fields.len());
        });
    });
    Some(list)
}

/// Has `f` edit the arguments of each call in `e` of a step's cold block, which takes
/// the handle first. As an argument that reads and writes it, each field the step
/// names is stored before the call and loaded again after it.
fn cold_calls(e: &mut E, f: &dyn Fn(&mut Vec<E>)) -> bool {
    let mut any = false;
    for k in kids_mut(e) {
        any |= cold_calls(k, f);
    }
    if let E::Call(callee, args) = e {
        if matches!(&**callee, E::Name(n) if n.trim_end_matches(|c: char| c.is_ascii_digit()).ends_with("Cold")) {
            f(args);
            any = true;
        }
    }
    any
}

fn fields_as_names(e: &mut E) {
    kids_mut(e).into_iter().for_each(fields_as_names);
    if let E::Member(o, f) = e {
        if **o == E::Name("sp".into()) {
            *e = E::Name(format!("sp.{f}"));
        }
    }
}

/// Each value a statement stores to a field held in a local first, for what reads
/// the field next.
fn values_held(list: &mut Vec<S>, names: &mut HashSet<String>) {
    let mut out = Vec::with_capacity(list.len());
    for mut s in std::mem::take(list) {
        for l in lists_mut(&mut s) {
            values_held(l, names);
        }
        match s {
            S::Do(E::Set(op, t, v)) if matches!(&*t, E::Name(n) if is_field(n)) && !(op == "=" && is_local_or_number(&v)) => {
                let mut name = base_name(&t);
                while !names.insert(name.clone()) {
                    name.push('_');
                }
                let value = if op == "=" { *v } else { E::Bin(op.trim_end_matches('=').to_string(), t.clone(), v) };
                out.push(S::Let { name: name.clone(), ty: None, init: value });
                out.push(S::Do(E::Set("=".into(), t, Box::new(E::Name(name)))));
            }
            s => out.push(s),
        }
    }
    *list = out;
}

#[cfg(test)]
mod tests {
    use super::shortened;

    fn peek(body: &str) -> String {
        let text = format!("class X {{\n  peek(high: number, low: number): number {{\n{body}  }}\n}}\n");
        let out = shortened(&text, 0);
        let from = out.find("{\n  peek(").and_then(|i| out[i + 2..].find("{\n").map(|j| i + j + 4)).expect("the body");
        out[from..out.rfind("  }\n}\n").expect("the end")].to_string()
    }

    #[test]
    fn a_peek_that_is_inlined_already_stays_as_it_is() {
        let text = "class X {\n  peek(high: number): number {\n    const inHigh = high;\n    return inHigh;\n  }\n}\n";
        assert_eq!(super::shorten(text), text);
    }

    #[test]
    fn a_local_named_as_a_bar_keeps_its_own_value() {
        let out = peek("    const inHigh = high;\n    {\n      let high = 0;\n      high = sp.a * inHigh;\n      return high - inHigh;\n    }\n");
        assert_eq!(out, "    return sp.a * high - high;\n");
    }

    #[test]
    fn a_value_read_after_its_source_changes_is_kept() {
        let out = peek("    let a = sp.a;\n    let old = 0;\n    old = a;\n    if (high > low) {\n      a = low;\n    }\n    return a - old;\n");
        assert_eq!(out, "    let a = sp.a;\n    const old = a;\n    if (high > low) {\n      a = low;\n    }\n    return a - old;\n");
    }

    #[test]
    fn a_loop_keeps_what_its_next_pass_reads() {
        let body = "    let sum = 0;\n    let last = 0;\n    let i = 0;\n    while (++i < sp.n) {\n      sum = sum + last;\n      last = sp.ring[i];\n    }\n    return sum;\n";
        let out = peek(body);
        assert!(out.contains("last = sp.ring[i];") && out.contains("sum = sum + last;") && out.contains("let last = 0;"), "{out}");
    }

    #[test]
    fn only_what_always_runs_is_computed_ahead() {
        // Both reads of `sp.ring[sp.at]` are conditional: neither may move out.
        let out = peek("    return high > low ? sp.ring[sp.at] + 1.5 : low > 2.5 ? sp.ring[sp.at] - high : 0;\n");
        assert_eq!(out.matches("sp.ring[sp.at]").count(), 2, "{out}");
    }

    #[test]
    fn a_nested_peek_nothing_reads_still_runs() {
        let out = peek("    let a = 0;\n    let b = 0;\n    a = sp.sub0.peek(high);\n    b = sp.sub1.peek(low);\n    return b;\n");
        assert_eq!(out, "    sp.sub0.peek(high);\n    const b = sp.sub1.peek(low);\n    return b;\n");
    }

    #[test]
    fn arithmetic_stays_ahead_of_a_branch() {
        let out = peek("    let a = 0;\n    let b = 0;\n    a = sp.a * high;\n    b = low;\n    if (high > sp.b) {\n      b = sp.b;\n    }\n    return a - b;\n");
        assert!(out.find("sp.a * high").expect("the product") < out.find("if (").expect("the branch"), "{out}");
    }

    #[test]
    fn a_grouping_that_sets_the_rounding_stays() {
        for e in ["high - (low - sp.a)", "high + (low + sp.a)", "high * (low * sp.a)", "high / (low / sp.a)", "-(high - low)", "(high - low) * sp.a"] {
            assert_eq!(peek(&format!("    return {e};\n")), format!("    return {e};\n"));
        }
    }

    #[test]
    fn a_store_that_only_one_path_repeats_stays() {
        let out = peek("    let x = 0;\n    if (high > low) {\n      x = sp.a;\n    }\n    if (low > sp.b) {\n      x = 0;\n    }\n    return x;\n");
        assert_eq!(out.matches("x = 0;").count(), 2, "{out}");
    }

    #[test]
    #[should_panic(expected = "a peek writes its handle")]
    fn a_store_to_the_handle_is_refused() {
        peek("    sp.a = high;\n    return high;\n");
    }

    fn step(fields: &str, body: &str) -> String {
        let class = fields.replace(' ', ": number = 0;\n  ");
        let head = "function xStepImpl(sp: X, inReal: number, inLow: number): void {\n";
        let text = format!("class X {{\n  {class}: number = 0;\n  ring: Float64Array = new Float64Array(1);\n}}\n{head}{body}}}\n");
        let out = super::shorten_steps(&text);
        let from = out.find(head).expect("the step") + head.len();
        out[from..out.rfind("}\n").expect("the end")].to_string()
    }

    #[test]
    fn a_step_reads_back_nothing_it_stored() {
        let out = step("a b", "  let t = inReal;\n  sp.a = t;\n  t = sp.a - inLow;\n  sp.b -= sp.b * t;\n  sp.b += sp.a;\n");
        assert_eq!(out, "  sp.a = inReal;\n  const b = sp.b;\n  sp.b = b - b * (inReal - inLow) + inReal;\n");
    }

    #[test]
    fn a_value_read_before_its_field_changes_is_kept() {
        let out = step("a b", "  let t = sp.a;\n  sp.a = sp.b;\n  sp.b = t;\n");
        assert_eq!(out, "  let t = sp.a;\n  sp.a = sp.b;\n  sp.b = t;\n");
        let out = step("a b", "  let t = sp.a;\n  sp.a = sp.b * inReal;\n  sp.b = t + sp.a * sp.a * sp.a;\n");
        assert_eq!(out, "  const t = sp.a;\n  const a = sp.b * inReal;\n  sp.a = a;\n  sp.b = t + a * a * a;\n");
    }

    #[test]
    fn a_field_one_arm_stores_is_read_again_after_it() {
        let out = step("a b", "  sp.a = inReal;\n  if (inReal > inLow) {\n    sp.a = inLow * inLow;\n  }\n  sp.b = sp.a;\n");
        assert_eq!(out, "  sp.a = inReal;\n  if (inReal > inLow) {\n    sp.a = inLow * inLow;\n  }\n  sp.b = sp.a;\n");
    }

    #[test]
    fn a_store_the_next_one_replaces_is_dropped_unless_read() {
        let out = step("a b", "  sp.a = inReal;\n  sp.a = inLow;\n");
        assert_eq!(out, "  sp.a = inLow;\n");
        let out = step("a b", "  sp.a = inReal;\n  while (sp.a > inLow) {\n    sp.a -= 1.5;\n  }\n  sp.a = inLow + sp.a;\n");
        assert!(out.contains("sp.a = inReal;") && out.contains("while (sp.a > inLow)") && out.contains("sp.a -= 1.5;") && out.contains("sp.a = inLow + sp.a;"), "{out}");
    }

    #[test]
    fn an_element_is_read_again_after_a_store_to_the_ring() {
        let body = "  let old = sp.ring[sp.at];\n  sp.ring[sp.at] = inReal;\n  sp.sum = sp.ring[sp.at] - old + sp.sum * old;\n  sp.at = sp.at + 1 + sp.at * sp.at;\n";
        let out = step("at sum", body);
        let (load, store) = (out.find("const old = ").expect("the old value"), out.find("[at] = inReal").expect("the store"));
        assert!(load < store && out[store + 8..].contains("[at]"), "{out}");
    }

    #[test]
    fn an_early_exit_becomes_the_other_arm() {
        let out = step("a b", "  if (sp.a === 1) {\n    sp.b = inReal;\n    return;\n  }\n  let t = inReal;\n  sp.b = sp.b + t * sp.b + sp.a * sp.a;\n");
        assert!(!out.contains("return") && out.contains("} else {") && out.matches("sp.b = ").count() == 2, "{out}");
    }

    #[test]
    fn a_step_that_hands_its_handle_on_stays() {
        for body in ["  let t = inReal;\n  sp.a = t;\n  xOther(sp);\n  sp.b = sp.a + sp.a;\n", "  sp.a = inReal;\n  if (sp.b > 0) {\n    throw sp.b;\n  }\n  sp.a = sp.b + sp.b;\n", "  let t = inReal;\n  sp.a = t;\n  while (sp.a > 0) {\n    if (sp.b > 0) {\n      return;\n    }\n    sp.a -= 1;\n  }\n"] {
            assert_eq!(step("a b", body), body);
        }
    }

    #[test]
    fn a_cold_block_finds_every_store_and_its_own_are_read_after_it() {
        let body = "  sp.a += inReal;\n  sp.b = sp.a * sp.a;\n  sp.a -= inLow * sp.a * sp.a * sp.a * sp.a;\n  let v = sp.b;\n  if (v > sp.a) {\n    v = +xCold0(sp, v);\n  }\n  sp.b = v + sp.a;\n  sp.a = sp.b * sp.b * sp.b * sp.b * sp.b;\n";
        let out = step("a b", body);
        assert_eq!(out, "  const a = sp.a + inReal;\n  const b = a * a;\n  sp.b = b;\n  const a_ = a - inLow * a * a * a * a;\n  sp.a = a_;\n  let v = b;\n  if (b > a_) {\n    v = +xCold0(sp, b);\n  }\n  const b_ = v + sp.a;\n  sp.b = b_;\n  sp.a = b_ * b_ * b_ * b_ * b_;\n");
    }

    #[test]
    fn an_element_is_read_again_after_a_whole_store() {
        for store in ["sp.ring.copyWithin(0, 1);", "sp.ring.fill(inReal);", "sp.ring.set(sp.ring.subarray(1));"] {
            let out = step("a b", &format!("  let t = sp.ring[0];\n  sp.a = t;\n  {store}\n  sp.b = sp.a * sp.a + sp.ring[0];\n"));
            let at = out.find(&store[8..12]).expect("the store");
            assert!(out[at + store.len() - 8..].contains("ring[0]"), "{out}");
        }
    }

    #[test]
    fn a_choice_in_a_step_is_made_where_it_was() {
        let out = step("a b", "  let k = inReal > inLow ? inReal : inLow;\n  sp.a = sp.b * inReal;\n  sp.b = sp.a * sp.a * sp.a * k;\n");
        assert!(out.starts_with("  const k = inReal > inLow ? inReal : inLow;\n"), "{out}");
    }
}
