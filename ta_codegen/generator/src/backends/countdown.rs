//! A handle that counts down to its range's end.
//!
//! The backends emit a rare-arm stream ([`crate::streaming::periodic::RareArm`]) with the count,
//! the range's start and the limit `update` tests. This pass spells the count and
//! the limit as one field that runs down: the low 31 bits of `left` are the bars
//! before the ceiling, and its sign says that a period of 1 leaves the step. An
//! ordinary bar then loads one integer.
//!
//! In C, over a [`LagPair`], the last two values take turns in two slots, by the parity
//! of `left`, instead of moving from one field to the other on every bar. A bar
//! that `TA_*_Advance` counts swaps them. In Go and Rust every `peek` would wait for the
//! count that picks its slot, so there they are fields.

use crate::backends::handle_trim;
use crate::ir::{BinOp, Expr, Statement, VarType};
use crate::streaming::{assigned_in, count_writes, StreamModel, StreamPlan};
use regex::{Captures, Regex};
use std::collections::BTreeSet;
use std::fmt::Write as _;

/// A step's `older = newer; newer = v` where `newer` is also the output.
#[derive(Debug, Clone)]
pub struct LagPair {
    pub older: String,
    /// C's name for the slots, after the local the output is merged with.
    pub slots: String,
    pub out: String,
    /// The output's field.
    pub cur: String,
    /// The other reals the step writes.
    pub written: Vec<String>,
}

/// `e` in full parentheses, `None` outside plain arithmetic.
fn spelled(e: &Expr) -> Option<String> {
    Some(match e {
        Expr::Var(name) => name.clone(),
        Expr::Literal(v) => v.to_string(),
        Expr::BinOp(l, op, r) => {
            let op = match op {
                BinOp::Add => '+',
                BinOp::Sub => '-',
                BinOp::Mul => '*',
                BinOp::Div => '/',
                _ => return None,
            };
            format!("({} {op} {})", spelled(l)?, spelled(r)?)
        }
        _ => return None,
    })
}

/// Whether `model` is the EMA of ema.c over any one bar, at one period: what the
/// opens store at a period of 1 and the coefficient a handle leaves out are right
/// for these statements alone, so another step keeps the ordinary handle.
fn is_ema(model: &StreamModel, newer: &str) -> bool {
    let (mut bars, mut steps, mut split) = (0, Vec::new(), Vec::new());
    let ours = ["tempReal", "tempK", "newMA", "held", "backMA", newer];
    for s in &model.steady_stmts {
        match s {
            Statement::Assign { target: Expr::Var(to), .. } if to == "tempReal" && steps.is_empty() => bars += 1,
            Statement::Assign { target: Expr::Var(to), value, .. } if ours.contains(&to.as_str()) => steps.push(format!("{to} = {}", spelled(value).unwrap_or_default())),
            _ if ours.iter().any(|n| assigned_in(std::slice::from_ref(s)).contains(*n)) => return false,
            _ => {}
        }
    }
    let coefficient = |n: &str| ["emaBeta2", "emaK", "emaBackK"].contains(&n);
    for s in model.body {
        if let Statement::Assign { target: Expr::Var(to), value, .. } = s {
            if coefficient(to) {
                split.push(format!("{to} = {}", spelled(value).unwrap_or_default()));
            }
        }
    }
    model.func.optional_inputs.len() == 1
        && bars == 1
        && steps
            == [
                "tempK = (emaK * tempReal)",
                "newMA = (held + tempK)",
                "held = (emaBackK * tempReal)",
                "newMA = ((emaBeta2 * backMA) + newMA)",
                &format!("backMA = {newer}"),
                &format!("{newer} = newMA"),
            ]
        && split == ["emaBeta2 = (emaBeta * emaBeta)", "emaBackK = (1 - emaBeta2)", "emaK = (emaBackK / (1 + emaBeta))", "emaBackK = (emaBackK - emaK)"]
        && count_writes(model.body, &|t| matches!(t, Expr::Var(n) if coefficient(n))) == split.len()
}

/// The pair `model`'s step ends by moving, if it is an EMA's.
#[must_use]
pub fn lag_pair(model: &StreamModel) -> Option<LagPair> {
    let merged = model.merged.as_ref()?;
    let newer = merged.field();
    let moved = |s: &Statement| match s {
        Statement::Assign { target: Expr::Var(to), value: Expr::Var(from), .. } if *from == newer => Some(to.clone()),
        _ => None,
    };
    let mut hits = model.steady_stmts.iter().filter_map(moved);
    let (older, None) = (hits.next()?, hits.next()) else { return None };
    if !is_ema(model, &newer) {
        return None;
    }
    let assigned = assigned_in(&model.steady_stmts);
    let mut written: Vec<String> = model.state.iter().filter(|(n, t)| *t == VarType::Real && assigned.contains(n)).map(|(n, _)| n.clone()).collect();
    let at = written.iter().position(|n| *n == older)?;
    written.remove(at);
    Some(LagPair { older, slots: format!("{}Slots", merged.local), out: merged.output.clone(), cur: format!("cur_{}", merged.output), written })
}

/// [`lag_pair`] of the step a period above 1 takes.
#[must_use]
pub fn lag_pair_of(plan: &StreamPlan) -> Option<LagPair> {
    match plan {
        StreamPlan::Loop(m) => lag_pair(m),
        StreamPlan::DualMode(d) => lag_pair(&d.mode_b),
        _ => None,
    }
}

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a fixed pattern")
}

/// `text` with every match of `pattern` replaced, which must be `at_least` some.
fn swap(text: &str, name: &str, pattern: &str, to: &str, at_least: usize) -> String {
    let pattern = re(pattern);
    let found = pattern.find_iter(text).count();
    assert!(found >= at_least, "{name}: {found} of {at_least} matches of {pattern}");
    pattern.replace_all(text, to).into_owned()
}

/// The parameter whose value of 1 leaves the step, by the open's test for it:
/// another parameter's test must stay as it is.
fn leaf_parameter(text: &str, name: &str) -> String {
    let opened = re(r"\b[Nn]ext_?[Ee]vent = (?:if )?(?:\w+(?:->|\.))?(\w+) == 1 (?:\?|\{)");
    let found: std::collections::BTreeSet<_> = opened.captures_iter(text).map(|c| c[1].to_string()).collect();
    assert!(found.len() == 1, "{name}: the periods {found:?} leave the step");
    found.into_iter().next().unwrap()
}

/// The end of the block that opens at `open`, past its closing brace.
fn block_end(text: &str, open: usize) -> usize {
    let mut depth = 0;
    for (i, b) in text[open..].bytes().enumerate() {
        match b {
            b'{' => depth += 1,
            b'}' if depth == 1 => return open + i + 1,
            b'}' => depth -= 1,
            _ => {}
        }
    }
    panic!("a block without an end")
}

/// `text` without the arms that `guard` tests for, where the bar an arm returns is the
/// one the ordinary step averages: the coefficients of [`unit`] make that average
/// return it. `None` where the ordinary step takes another bar, as ZLEMA's
/// `2x - x`, which loses the sign of a zero.
fn without_leaf(text: &str, guard: &str) -> Option<String> {
    let arm = re(&format!(r"(?m)^ *{}\s*\{{", regex::escape(guard)));
    let input = re(r"\btempReal = ([^;]+);");
    let mut o = text.to_string();
    let mut found = false;
    while let Some(m) = arm.find(&o) {
        let end = block_end(&o, m.end() - 1);
        let found_bar = input.captures_at(&o, end)?;
        let bar = found_bar[1].to_string();
        if !returns_bar(&o[m.end()..end], &bar) || steps_a_name_of(&o[end..found_bar.get(0).unwrap().start()], &bar) {
            return None;
        }
        let rest = o[end..].trim_start();
        let from = match rest.strip_prefix("else") {
            Some(general) => o.len() - general.trim_start().len(),
            None => end + 1,
        };
        let pad = if from == end + 1 { String::new() } else { m.as_str().chars().take_while(|c| *c == ' ').collect() };
        o.replace_range(m.start()..from, &pad);
        found = true;
    }
    found.then_some(o)
}

/// Whether `text`, ahead of `bar`, writes a name `bar` reads: the same words then
/// stand for another value than in the arm. Loading a field into its local is not that.
fn steps_a_name_of(text: &str, bar: &str) -> bool {
    re(r"[A-Za-z_]\w*").find_iter(bar).any(|w| {
        let w = w.as_str();
        let write = re(&format!(r"\b{w}\s*(?:=[^=]|[-+*/]=|\+\+|--)|(?:\+\+|--)\s*{w}\b"));
        let load = re(&format!(r"\b{w} = sp(?:->|\.){w};"));
        write.find_iter(text).count() > load.find_iter(text).count()
    })
}

/// Whether all that `arm` stores to its output is `bar`, at most through one local.
fn returns_bar(arm: &str, bar: &str) -> bool {
    let set = re(r"^(?:double |let mut )?(\(?\*?\w+\)?)(?:: f64)? ?= (.+)$");
    let plain = re(r"^(?:double \w+|return\b.*|\}|)$");
    let mut sets: Vec<(String, String)> = Vec::new();
    for s in arm.split(';').map(str::trim) {
        match set.captures(s) {
            Some(c) => sets.push((c[1].to_string(), c[2].to_string())),
            None if plain.is_match(s) => {}
            None => return false,
        }
    }
    // Ahead of the bar an arm only loads a field into the local of its name.
    let carried = |(to, v): &(String, String)| v == "0.0_f64" || *v == format!("sp->{to}") || *v == format!("sp.{to}");
    let Some((out, value)) = sets.pop() else { return false };
    if sets.iter().any(|(to, _)| *to == out) {
        return false;
    }
    if value == bar {
        return sets.is_empty();
    }
    let Some(at) = sets.iter().position(|(_, v)| v == bar) else { return false };
    let (before, after) = (&sets[..at], &sets[at + 1..]);
    sets[at].0 == value && before.iter().all(carried) && after.iter().all(|(to, _)| *to != value)
}

/// `text` with each arm that `guard` tests for moved into the test for an empty ring
/// right after it, so that an ordinary bar makes one test: a period of 1 leaves an
/// open before it builds a ring.
fn leaf_under_empty_ring(text: &str, guard: &str, indent: &str) -> String {
    let arm = re(&format!(r"(?m)^([ \t]*){}\s*\{{", regex::escape(guard)));
    let empty = re(r"^\n[ \t]*if[ (]+sp(?:->|\.)ringCap_\w+ == 0(?: \))?\s*\{\n");
    let mut o = text.to_string();
    let mut from = 0;
    while let Some(m) = arm.find_at(&o, from) {
        let end = block_end(&o, m.end() - 1);
        from = end;
        if let Some(ring) = empty.find(&o[end..]) {
            let inner = o[m.start()..end].lines().fold(String::new(), |s, l| s + indent + l + "\n");
            let opened = ring.as_str()[1..].to_string();
            o.replace_range(m.start()..end + ring.end(), &(opened + &inner));
        }
    }
    o
}

/// What an open stores at a period of 1 where [`without_leaf`] took the test out,
/// so that `fma(emaBeta2, older, held + emaK*x)` is `x`, the sign of a zero
/// included: only a negative zero leaves every sum as it is.
fn unit(pad: &str, sp: &str, remark: [&str; 2]) -> String {
    let [open, close] = remark;
    let why = format!("{pad}{open}With these an ordinary bar returns its input, the sign of a zero included.{close}\n");
    ["emaBeta2 = -0.0", "held = -0.0", "emaK = 1.0"].iter().fold(why, |s, set| s + &format!("{pad}{sp}{set};\n"))
}

/// C's stream section `text` of `TA_<n>`.
#[must_use]
pub fn c(text: &str, n: &str, lag: Option<&LagPair>) -> String {
    let count = |t: &str, pattern: &str, to: &str, at_least: usize| swap(t, n, pattern, to, at_least);
    let mut o = count(text, r"(sp|stream)->outRangeBegIdx \+ (?:sp|stream)->outRangeCount > TA_INDEX_MAX", "(${1}->left & 0x7FFFFFFF) == 0", 2);
    o = count(&o, r"stream->outRangeCount >= stream->nextEvent", "stream->left <= 0", 1);
    o = count(&o, r"(sp|stream)->outRangeCount\+\+;", "${1}->left--;", 3);
    o = count(&o, r"= stream->outRangeCount;", "= TA_INDEX_MAX + 1 - stream->outRangeBegIdx - (stream->left & 0x7FFFFFFF);", 1);
    o = count(
        &o,
        r"(?m)^( +)sp->outRangeCount = \*outNBElement;\n +sp->nextEvent = (.+) \? 0 : TA_INDEX_MAX \+ 1 - sp->outRangeBegIdx;\n",
        "${1}sp->left = (${2} ? INT_MIN : 0) + TA_INDEX_MAX + 1 - *outBegIdx - *outNBElement;\n",
        1,
    );
    o = c_struct(&o, n, lag);
    if let Some(l) = lag {
        o = c_slots(&o, n, l, &leaf_parameter(text, n));
    }
    for gone in ["outRangeCount", "nextEvent"] {
        assert!(!o.contains(gone), "TA_{n}: {gone} is left over");
    }
    o
}

/// The handle's struct alone, which the C server's state comparison reads too.
#[must_use]
pub fn c_struct(text: &str, n: &str, lag: Option<&LagPair>) -> String {
    let head = format!("struct TA_{n}_Stream {{\n");
    let at = text.find(&head).expect("the handle's struct") + head.len();
    let end = at + text[at..].find("};\n").expect("a struct ends");
    let count = |t: &str, pattern: &str, to: &str, at_least: usize| swap(t, n, pattern, to, at_least);
    let mut body = count(
        &text[at..end],
        r"(?s)   /\* The bars this handle has an output for[^/]*\*/\n   int outRangeBegIdx;\n   int outRangeCount;\n   /\*[^/]*\*/\n   int nextEvent;\n",
        &format!("   /* The bars before the range ends at TA_INDEX_MAX (see TA_{n}_OutRange)\n      in the low 31 bits, below 0 at a period of 1: Update's fast path tests this\n      alone. */\n   int left;\n   int outRangeBegIdx;\n"),
        1,
    );
    if let Some(LagPair { older, slots, written, .. }) = lag {
        // A field loaded in a pair with one just stored waits for that store on
        // Apple's cores: the integers part what a bar stores from the rest, and
        // the pads the general rule set apart would only make the handle longer.
        body = count(&body, r"   double pad_\d+;\n", "", 0);
        body = count(&body, r"(?s)   /\* The value\(s\) at the last bar[^/]*\*/\n   double cur_\w+;\n", "", 1);
        body = count(&body, &format!(r"   double {older};\n"), "", 1);
        let mut stored = format!("   /* The outputs at the last two bars, the older one in slot left & 1. */\n   double {slots}[2];\n");
        for (i, name) in written.iter().enumerate() {
            let field = format!("   double {name};\n");
            body = body.replacen(&field, "", 1);
            match i {
                0 => stored.push_str(&field),
                1 => body = body.replacen("   int outRangeBegIdx;\n", &format!("   int outRangeBegIdx;\n{field}"), 1),
                _ => panic!("TA_{n}: no order for {written:?}"),
            }
        }
        // Where a second real is stored, the period parts it from the coefficients.
        if written.len() < 2 {
            body = count(&body, r"   int optIn\w+;\n", "", 1);
        }
        // With a ring to point at, one coefficient less makes the handle 64 bytes.
        if body.contains(" *ring_") {
            body = count(&body, r"   double emaBackK;\n", "", 1);
        }
        body.insert_str(0, &stored);
    }
    format!("{}{body}{}", &text[..at], &text[end..])
}

fn c_slots(text: &str, n: &str, l: &LagPair, period: &str) -> String {
    let LagPair { older, slots, out, .. } = l;
    let count = |t: &str, pattern: &str, to: &str, at_least: usize| swap(t, n, pattern, to, at_least);
    // Peeks first: they read both values into locals.
    let mut o = count(text, &format!(r" +cur_{out} = sp->cur_{out};\n"), "", 1);
    o = count(&o, &format!(r" +{older} = cur_{out};\n +cur_{out} = (\w+);\n( +)\*{out}= cur_{out};\n"), &format!("${{2}}*{out}= ${{1}};\n"), 1);
    o = count(&o, &format!(r" +double cur_{out};\n"), "", 1);
    o = count(&o, &format!(r"\b{older} = sp->{older};"), &format!("{older} = sp->{slots}[sp->left & 1];"), 1);
    o = count(&o, &format!(r"if\( sp->{period} == 1 \)"), "if( sp->left < 0 )", 1);
    let general = without_leaf(&o, "if( sp->left < 0 )");
    let units = general.is_some();
    o = general.unwrap_or_else(|| leaf_under_empty_ring(&o, "if( sp->left < 0 )", "   "));
    // Steps.
    o = count(
        &o,
        &format!(r" +sp->{older} = sp->cur_{out};\n( +)sp->cur_{out} = (\w+);\n +\*{out}= sp->cur_{out};\n"),
        &format!("${{1}}sp->{slots}[sp->left & 1] = ${{2}};\n${{1}}*{out}= ${{2}};\n"),
        1,
    );
    o = count(&o, &format!(r"sp->{older}, "), &format!("sp->{slots}[sp->left & 1], "), 1);
    o = count(&o, &format!(r"sp->cur_{out} = \*{out};"), &format!("sp->{slots}[sp->left & 1] = *{out};"), 1);
    // The opens, which know the older value before they know its slot.
    o = count(&o, &format!(r"(?s) +sp->{older} = {older};\n(.*?sp->left = [^\n]+\n)"), &format!("${{1}}      sp->{slots}[sp->left & 1] = {older};\n"), 1);
    o = count(&o, &format!(r"sp->cur_{out} = "), &format!("sp->{slots}[~sp->left & 1] = "), 2);
    // An open splits 1 - emaBeta2 in two exactly, so one part gives the other.
    if !o.contains("   double emaBackK;\n};") {
        o = count(&o, r"sp->emaBackK \*", "(1.0 - sp->emaBeta2 - sp->emaK) *", 1);
        o = count(&o, r" +sp->emaBackK = \w+;\n", "", 1);
    }
    if units {
        // The one open that stores no older value is the period of 1's.
        let slot = regex::escape(&format!("sp->{slots}"));
        let opened = re(&format!(r"( +{slot}\[sp->left & 1\] = {older};\n)?( +){slot}\[~sp->left & 1\] = [^\n]+\n"));
        o = opened
            .replace_all(&o, |c: &Captures| c[0].to_string() + &if c.get(1).is_some() { String::new() } else { unit(&c[2], "sp->", ["/* ", " */"]) })
            .into_owned();
    }
    o = count(&o, &format!(r"stream->cur_{out}\b"), &format!("stream->{slots}[~stream->left & 1]"), 1);
    let event = o.find(&format!("TA_{n}_UpdateEvent(")).expect("the rare arm");
    let tail = o.split_off(event);
    o.push_str(&tail.replacen("   sp->left--;\n", &format!("   sp->{slots}[~sp->left & 1] = 0.0;\n   sp->left--;\n"), 1));
    if l.written.len() < 2 {
        o = count(&o, r" +sp->optIn\w+ = \w+;\n", "", 1);
    }
    let turn = format!("   stream->left--;\n   {{\n      double older = stream->{slots}[0];\n      stream->{slots}[0] = stream->{slots}[1];\n      stream->{slots}[1] = older;\n   }}\n");
    let advance = o.find(&format!("TA_{n}_Advance( TA_{n}_Stream *stream )\n{{")).expect("Advance");
    let tail = o.split_off(advance);
    o.push_str(&tail.replacen("   stream->left--;\n", &turn, 1));

    assert!(!o.contains(&format!("cur_{out}")) && !o.contains(&format!("->{older}")), "TA_{n}: a slot is left over");
    o
}

/// Rust's stream section `text` of the handle `<name>Stream`.
#[must_use]
pub fn rust(text: &str, name: &str, lag: Option<&LagPair>) -> String {
    let count = |t: &str, pattern: &str, to: &str, at_least: usize| swap(t, name, pattern, to, at_least);
    // A state split from its buffers keeps its scalars one place further in.
    let split = text.contains(&format!("    scalars: {name}StreamScalars,\n"));
    let (holder, at) = if split { ("Scalars", "scalars.") } else { ("State", "") };
    assert!(!split || lag.is_none(), "{name}: a pair in a split state");
    let mut o = count(text, r"(?s)    /// The bars this handle has an output for[^\n]*\n    out: OutRange,\n    /// The first `out\.count`.*?    next_event: usize,\n", "", 1);
    o = count(
        &o,
        &format!(r"(?s)(struct \w+Stream{holder} \{{\n[^}}]*?)(    optIn\w+: i32,\n)"),
        "${1}    /// The bars before the range ends at [`Core::INDEX_MAX`] in the low 31\n    /// bits, below 0 at a period of 1: `update`'s fast path tests this alone.\n    left: i32,\n    beg_idx: i32,\n${2}",
        1,
    );
    let head = if split { "scalars:" } else { "let state =" };
    o = count(&o, &format!(r"(?m)^( +){head} (\w+)Stream{holder} \{{\n"), &format!("${{1}}{head} ${{2}}Stream{holder} {{\n${{1}}    left: 0,\n${{1}}    beg_idx: 0,\n"), 1);
    // Unmarked, the rare arm's tail is merged into every bar's path, which then jumps.
    o = count(&o, r"(?m)^( +)if self\.out\.count >= self\.next_event \{\n", &format!("${{1}}if self.state.{at}left <= 0 {{\n${{1}}    unlikely_arm();\n"), 1);
    o = count(&o, r"self\.out\.beg_idx \+ self\.out\.count > Core::INDEX_MAX", &format!("self.state.{at}left & 0x7FFF_FFFF == 0"), 2);
    let advance = o.find("    pub fn advance(&mut self)").expect("advance");
    let tail = o.split_off(advance);
    o.push_str(&tail.replacen("        self.out.count += 1;\n", &format!("        self.state.{at}left -= 1;\n"), 1));
    o = count(&o, r"self\.out\.count \+= 1;", &format!("self.state.{at}left -= 1;"), 1);
    o = count(
        &o,
        r"(?m)^        self\.out\n",
        &format!("        let beg_idx = self.state.{at}beg_idx as usize;\n        OutRange {{ beg_idx, count: Core::INDEX_MAX + 1 - beg_idx - (self.state.{at}left & 0x7FFF_FFFF) as usize }}\n"),
        1,
    );
    o = count(
        &o,
        r"    fn with_next_event\(state: (\w+), out: OutRange\) -> (\w+) \{\n        let next_event = if (.+) \{ 0 \} else \{ .+ \};\n        \w+ \{ state, out, next_event \}\n",
        &format!(
            "    fn with_range(mut state: ${{1}}, out: OutRange) -> ${{2}} {{\n        state.{at}beg_idx = out.beg_idx as i32;\n        state.{at}left = (Core::INDEX_MAX + 1 - out.beg_idx - out.count) as i32;\n        if ${{3}} {{\n            state.{at}left |= i32::MIN;\n        }}\n        ${{2}} {{ state }}\n",
        ),
        1,
    );
    o = count(&o, r"::with_next_event\(", "::with_range(", 1);
    if let Some(l) = lag {
        o = rust_pair(&o, name, l, &leaf_parameter(text, name));
    }
    for gone in ["self.out.", "next_event"] {
        assert!(!o.contains(gone), "{name}: {gone} is left over");
    }
    o
}

/// Rust's handle of a pair, whose step moves the value from field to field.
fn rust_pair(text: &str, name: &str, l: &LagPair, period: &str) -> String {
    let LagPair { older, out, .. } = l;
    let count = |t: &str, pattern: &str, to: &str, at_least: usize| swap(t, name, pattern, to, at_least);
    let mut o = count(text, &format!(r" +let (mut )?cur_{out} = sp\.cur_{out};\n"), "", 1);
    o = count(&o, &format!(r"(?: +(?:let )?{older} = cur_{out};\n)? +cur_{out} = (\w+);\n( +)\(?\*{out}\)? = cur_{out};\n"), &format!("${{2}}*{out} = ${{1}};\n"), 1);
    o = count(&o, &format!(r"if sp\.{period} == 1 \{{"), "if sp.left < 0 {", 1);
    o = count(&o, r"(?m)^ +#\[cfg\(target_arch = \x22aarch64\x22\)\]\n +_pad\d+: 0,\n", "", 0);
    o = count(&o, r"state: (\w+), out: OutRange\)", "state: ${1}, out: OutRange, period_1: bool)", 1);
    o = count(&o, &format!(r"if state\.{period} == 1 \{{"), "if period_1 {", 1);
    o = count(&o, &format!(r"if self\.state\.{period} == 1 \{{"), "if self.state.left < 0 {", 0);
    o = count(&o, r"(::with_range\(state, .+)\)\)", &format!("${{1}}, {period} == 1))"), 1);
    o = count(&o, r"(?m)^ +optIn\w+(?:: optIn\w+)?,\n", "", 1);
    if let Some(general) = without_leaf(&o, "if sp.left < 0") {
        let units = unit("${1}", "state.", ["// ", ""]);
        o = count(&general, r"(?m)^( +)state\.left \|= i32::MIN;\n", &format!("${{0}}{units}${{1}}state.{older} = 0.0;\n"), 1);
    } else {
        o = leaf_under_empty_ring(&o, "if sp.left < 0", "    ");
    }
    // Both targets' declarations in an order of their own.
    let arm = re(r"(?s)#\[cfg\(target_arch = \x22aarch64\x22\)\]\n#\[repr\(C\)\]\n#\[derive\(Debug, Clone\)\]\nstruct .*?\n\}\n\n");
    o = arm.replace(&o, "").into_owned();
    o = o.replacen("#[cfg(not(target_arch = \"aarch64\"))]\n", "", 1);
    let head = format!("#[derive(Debug, Clone)]\nstruct {name}StreamState {{\n");
    let at = o.find(&head).expect("the state");
    let end = at + o[at..].find("}\n").expect("a struct ends") + 2;
    let fields = o[at + head.len()..end - 2].to_string();
    let ringed = fields.contains(" ring_");
    let declared = |target: &str, order: Vec<&str>| {
        let mut rest = fields.clone();
        let mut take = |pattern: &str| {
            let found = re(pattern).find(&rest).unwrap_or_else(|| panic!("{name}: no {pattern}")).range();
            let taken = rest[found.clone()].to_string();
            rest.replace_range(found, "");
            taken
        };
        let mut first = String::new();
        for field in order {
            first.push_str(&match field {
                RANGE => take(r"(?s)    /// The bars before.*?    beg_idx: i32,\n"),
                PAD => "    _pad0: u64,\n".to_string(),
                field if field.starts_with("ring") => take(&format!(r"    {field}_\w+: usize,\n")),
                field => take(&format!("    {field}: f64,\n")),
            });
        }
        take(r"    optIn\w+: i32,\n");
        format!("#[cfg({target})]\n#[repr(C)]\n{head}{first}{rest}}}\n")
    };
    assert!(!o.contains(&format!("sp.{period}")), "{name}: a step reads the period its handle leaves out");
    let aarch64 = declared("target_arch = \"aarch64\"", pair_order(l, false, ringed));
    // What `peek` reads comes first. A coefficient beside the output would be loaded in
    // one vector with it, which waits for the bar before to store it.
    let mut order = vec![older.as_str(), "held", "emaBeta2", "emaK", "emaBackK", RANGE];
    order.extend(l.written.iter().map(String::as_str).filter(|w| *w != "held"));
    order.push(l.cur.as_str());
    let others = declared("not(target_arch = \"aarch64\")", order);
    o.replace_range(at..end, &format!("{aarch64}\n{others}"));
    if aarch64.contains("    _pad0: ") {
        let pad = "${1}${2}\n${1}    #[cfg(target_arch = \"aarch64\")]\n${1}    _pad0: 0,\n";
        o = count(&o, &format!(r"(?m)^( +)(let state = {name}StreamState \{{)\n"), pad, 1);
    }
    o
}

/// What [`pair_order`] places that is no real of the step: the range's two integers,
/// and 8 bytes of nothing.
const RANGE: &str = "left";
const PAD: &str = "_";

/// The order of a pair's fields in Rust on ARM64 (`go` false) and in Go, those of a ring
/// among them where `ringed`. ARM64 stores and loads two neighbours as one pair, and the output and
/// the older value are one chain from bar to bar: with either in a pair with another
/// field a bar stores, a bar takes up to twice the time on Apple's cores. So does a
/// second stored real beside `held` in Rust; Go does not pair those two.
fn pair_order(l: &LagPair, go: bool, ringed: bool) -> Vec<&str> {
    let (older, cur) = (l.older.as_str(), l.cur.as_str());
    let second = l.written.iter().map(String::as_str).find(|w| *w != "held");
    assert!(l.written.len() <= 2 && l.written.iter().any(|w| w == "held"), "no order for {:?}", l.written);
    match (second, ringed, go) {
        (None, false, _) => vec!["held", "emaBeta2", "emaK", "emaBackK", cur, RANGE, older],
        (None, true, false) => vec![older, RANGE, cur, "ringCap", "held", "emaBeta2", "emaK", "emaBackK"],
        (None, true, true) => vec![older, RANGE, cur, "ringPos", "ringCap", "held", "ring", "emaBeta2", "emaK"],
        (Some(second), false, false) => vec!["held", "emaBeta2", "emaK", "emaBackK", second, RANGE, cur, PAD, older],
        (Some(second), false, true) => vec![older, RANGE, cur, PAD, "held", second, "emaBeta2", "emaK"],
        (Some(_), true, _) => panic!("no order for a ring and {:?}", l.written),
    }
}

/// TypeScript's stream section `text`, whose `update` tests and moves one field:
/// `left` runs down to 0 at the count `nextEvent` names, which is itself 0 at a
/// period of 1, so the bars counted are `nextEvent - left` in every state. Neither
/// passes 31 bits, where V8 would box it.
#[must_use]
pub fn ts(text: &str, name: &str) -> String {
    let count = |t: &str, pattern: &str, to: &str, at_least: usize| swap(t, name, pattern, to, at_least);
    let mut o = count(text, r"  outRangeCount: number = 0;", "  left: number = 0;", 1);
    o = count(&o, r"c\.outRangeCount = this\.outRangeCount;", "c.left = this.left;", 1);
    // An event's `advance` moves the schedule a bar on with the count.
    o = count(
        &o,
        r"(?m)^    this\.outRangeCount\+\+;\n(    this\.advancedCount\+\+;\n    if \([^\n]+\) \{\n      this\.nextEvent\+\+;\n)    \}\n",
        "${1}    } else {\n      this.left--;\n    }\n",
        0,
    );
    let at = o.find("\n  update(").expect("an update");
    let end = at + o[at..].find("\n  }\n").expect("update's end");
    let mut update = count(&o[at..end], r"\n    if \(this\.outRangeCount >= this\.nextEvent", "\n    const left = this.left;\n    if (left <= 0", 1);
    update = count(&update, r"this\.outRangeCount\+\+;", "this.left = (left - 1) | 0;", 1);
    o.replace_range(at..end, &update);
    o = count(&o, r"\b(this|sp)\.outRangeCount\+\+;", "${1}.left--;", 1);
    o = count(&o, r"(?m)^( +)sp\.outRangeCount = ([\w.]+);\n +(sp\.nextEvent = [^\n]+;)$", "${1}${3}\n${1}sp.left = sp.nextEvent - ${2};", 0);
    o = count(&o, r"(?m)^( +)sp\.outRangeCount = ([^;\n]+);\n +(sp\.nextEvent = [^\n]+;)$", "${1}${3}\n${1}sp.left = sp.nextEvent - (${2});", 0);
    // With a schedule: `RunEvents` arms the handle from this count.
    o = count(&o, r"\bsp\.outRangeCount = ", "sp.nextEvent = ", 0);
    o = count(&o, r"\b(this|sp)\.outRangeBegIdx \+ (?:this|sp)\.outRangeCount > ", "${1}.outRangeBegIdx + ${1}.nextEvent - ${1}.left > ", 2);
    o = count(&o, r"(, |= )(\w+)\.outRangeCount(\)?;)", "${1}${2}.nextEvent - ${2}.left${3}", 1);
    o = count(&o, r"\b(\w+)\.outRangeCount\b", "(${1}.nextEvent - ${1}.left)", 0);
    assert!(!o.contains("outRangeCount"), "{name}: outRangeCount is left over");
    o
}

/// TypeScript's stream section `text` of a pair without the two fields others tell:
/// V8 boxes each real, so every one held is two more reads apart in memory, and a
/// `peek` over thousands of handles costs what it touches.
#[must_use]
pub fn ts_fields(text: &str, name: &str) -> String {
    let count = |t: &str, pattern: &str, to: &str, at_least: usize| swap(t, name, pattern, to, at_least);
    // An open splits 1 - emaBeta2 in two exactly, so one part gives the other.
    let mut o = count(text, r"\bsp\.emaBackK \*", "(1.0 - sp.emaBeta2 - sp.emaK) *", 1);
    // `nextEvent` is 0 at a period of 1 alone.
    let period = re(r"\bsp\.(optIn\w+) === 1 \? 0 : ").captures(text).expect("the first event")[1].to_string();
    o = count(&o, &format!(r"\bsp\.{period} === 1 \? 0 : "), &format!("{period} === 1 ? 0 : "), 2);
    o = count(&o, &format!(r"\bsp\.{period} === 1\b"), "sp.nextEvent === 0", 2);
    for gone in ["emaBackK", &period] {
        o = count(&o, &format!(r"(?m)^ +(?:sp|c)\.{gone} = [^\n]+;\n"), "", 2);
        o = count(&o, &format!(r"(?m)^  /\*\* @internal \*/\n  {gone}: number = 0;\n"), "", 1);
        assert!(!o.contains(&format!(".{gone}")), "{name}: {gone} is left over");
    }
    // Beside what `peek` reads.
    let event = re(r"(?m)(?:^  // [^\n]+\n)*^  /\*\* @internal \*/\n  nextEvent: number = 0;\n").find(&o).expect("the event's field").range();
    let declared = o[event.clone()].to_string();
    o.replace_range(event, "");
    let first = o.find("  /** @internal */\n  core: Core;\n").expect("the first field") + "  /** @internal */\n  core: Core;\n".len();
    o.insert_str(first, &declared);
    o
}

/// TypeScript's stream section `text` with the `peek` of a pair in fewer bytes of
/// bytecode. V8 inlines callees into a loop up to a sum of their sizes, and a loop
/// over the streams of a moving average type calls three of them a bar.
#[must_use]
pub fn ts_peek(text: &str) -> String {
    let at = text.find("\n  peek(").expect("a peek");
    let end = at + text[at..].find("\n  }\n").expect("peek's end") + 1;
    let mut o = text[at..end].to_string();
    // An empty ring's position is 0, where its one bar would go.
    let shadow = re(r"(?s)    let (pkSlot\d+) = -1;\n    let (pkVal\d+) = 0;\n(.*?)    if \((sp\.ringCap_\w+) === 0\) \{\n      \w+ = 0;\n      \w+ = (\w+);\n    \}\n(.*)$");
    if let Some(c) = shadow.captures(&o.clone()) {
        let read = re(&format!(r"\(sp\.ringPos_\w+ !== {}\) \? ([^:]+) : {}\b", &c[1], &c[2]));
        assert_eq!(read.find_iter(&c[6]).count(), 1, "one read of the ring");
        let rest = read.replace(&c[6], format!("({} !== 0) ? ${{1}} : {}", &c[4], &c[5])).into_owned();
        let from = c.get(0).unwrap().start();
        o.replace_range(from.., &format!("{}{rest}", &c[3]));
        assert!(!o.contains(&c[1]) && !o.contains(&c[2]), "a shadow slot is left over");
    }
    o = re(r"(?m)^( +)(\w+) = ([^;]+);\n +return (\w+);\n")
        .replace_all(&o, |c: &Captures| if c[2] == c[4] { format!("{}return {};\n", &c[1], &c[3]) } else { c[0].to_string() })
        .into_owned();
    // Declared where first set, or not at all.
    for c in re(r"(?m)^( +)let (\w+) = 0;\n").captures_iter(&o.clone()) {
        let (pad, name) = (&c[1], &c[2]);
        let from = o.find(&c[0]).expect("the declaration");
        let rest = o[from + c[0].len()..].to_string();
        let named = re(&format!(r"\b{name}\b"));
        let Some(first) = named.find(&rest) else {
            o.replace_range(from..from + c[0].len(), "");
            continue;
        };
        let line = rest[..first.start()].rfind('\n').map_or(0, |i| i + 1);
        let set = &rest[line..line + rest[line..].find('\n').expect("a line")];
        let sets = set.strip_prefix(&format!("{pad}{name} = ")).is_some_and(|value| !named.is_match(value));
        let same_block = rest[..line].lines().all(|l| l.starts_with(pad));
        if sets && same_block {
            o = format!("{}{}{pad}let {}", &o[..from], &rest[..line], &rest[line + pad.len()..]);
        }
    }
    format!("{}{o}{}", &text[..at], &text[end..])
}

/// What C#'s and Java's streams spell apart.
pub struct Managed {
    /// The last index of a range.
    pub max: &'static str,
    /// The least 32-bit integer.
    pub min: &'static str,
    pub field: &'static str,
    /// `Update`'s line that starts its bar.
    pub update: &'static str,
}

pub const CSHARP: Managed = Managed { max: "Core.IndexMax", min: "int.MinValue", field: "internal", update: "Update" };
pub const JAVA: Managed = Managed { max: "INDEX_MAX", min: "Integer.MIN_VALUE", field: "private", update: "update" };

/// The Java handle that passes each bar to a sub-stream: one field to test and step
/// in place of two to add and compare. No sign bit, since its arm says when it has
/// no sub-stream. Not beside the count: 8 bytes more a handle is slower on Apple
/// with 1024 of them. Tested by `<=`: by `==`, C2 unrolls no loop over a long step
/// such as ZLEMA's.
pub fn java_dispatch(text: &str, class: &str) -> String {
    let count = |t: &str, pattern: &str, to: &str, n: usize| swap(t, class, pattern, to, n);
    let o = count(text, r"(this|sp)\.outRangeBegIdx \+ (?:this|sp)\.outRangeCount > INDEX_MAX", "${1}.left <= 0", 2);
    let o = count(&o, r"(this|sp)\.outRangeCount\+\+;", "${1}.left--;", 3);
    let o = count(&o, r"new OutRange\(outRangeBegIdx, outRangeCount\)", "new OutRange(outRangeBegIdx, INDEX_MAX + 1 - outRangeBegIdx - left)", 1);
    let o = count(&o, r"sp\.outRangeCount = ([\w.()]+);", "sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - ${1};", 1);
    let o = count(&o, r"sp\.outRangeCount = ([^;]+);", "sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - (${1});", 0);
    let o = count(&o, r"this\.outRangeCount = other\.outRangeCount;", "this.left = other.left;", 1);
    let o = count(&o, r"private int outRangeCount;", "private int left;", 1);
    assert!(!o.contains("outRangeCount"), "{class}: outRangeCount outlived the countdown");
    o
}

/// C#'s or Java's stream section `text` of the handle class `class`. `paired` is
/// whether the step ends in a [`LagPair`], `lead` what [`part_loads`] takes.
#[must_use]
pub fn managed(text: &str, class: &str, lang: &Managed, paired: bool, lead: &BTreeSet<String>) -> String {
    let Managed { max, min, field, update } = lang;
    let count = |t: &str, pattern: &str, to: &str, at_least: usize| swap(t, class, pattern, to, at_least);
    let o = handle_trim::without_core(text);
    let mut o = count(&o, r"(this\.|sp\.)?outRangeBegIdx \+ (?:this\.|sp\.)?outRangeCount > [\w.]+", "(${1}left & 0x7FFFFFFF) == 0", 1);

    // `left` is read once, and written after the step's own fields. C#'s Update is
    // written with it.
    if *field == JAVA.field {
        let at = re(&format!(r"      public \w+ {update}\( [^\n]*\n(?:      \{{\n)?")).find(&o).expect("the handle's update").end();
        let end = at + o[at..].find("\n      }\n").expect("update's end");
        let body = count(&o[at..end], r"if\( (?:this\.)?outRangeCount >= (?:this\.)?nextEvent \)", "int left = this.left;\n         if( left <= 0 )", 1);
        let body = count(&body, r"(?:this\.)?outRangeCount\+\+;", "this.left = left - 1;", 2);
        let body = count(&body, r"this\.left &", "left &", 0);
        o.replace_range(at..end, &body);
    }

    o = count(&o, r"((?:this\.|sp\.)?)outRangeCount\+\+;", "${1}left--;", 1);
    o = count(&o, r"new OutRange\(outRangeBegIdx, outRangeCount\)", &format!("new OutRange((int) outRangeBegIdx, {max} + 1 - (int) outRangeBegIdx - (left & 0x7FFFFFFF))"), 1);
    o = count(
        &o,
        r"(?m)^( +)sp\.outRangeCount = ([\w.]+);\n +sp\.nextEvent = sp\.(.+) \? 0 : ([\w.]+) \+ 1 - sp\.outRangeBegIdx;\n",
        &format!("${{1}}sp.left = (${{3}} ? {min} : 0) + ${{4}} + 1 - (int) sp.outRangeBegIdx - ${{2}};\n"),
        1,
    );
    o = count(&o, &format!(r"\bsp\.{} == 1\b", leaf_parameter(text, class)), "sp.left < 0", 1);
    if paired {
        if let Some(general) = without_leaf(&o, "if( sp.left < 0 )") {
            let units = unit("${1}   ", "sp.", ["/* ", " */"]);
            o = count(&general, r"(?m)^( +)sp\.left = .+\n", &format!("${{0}}${{1}}if( sp.left < 0 ) {{\n{units}${{1}}   sp.backMA = 0.0;\n${{1}}}}\n"), 1);
        } else {
            o = leaf_under_empty_ring(&o, "if( sp.left < 0 )", "   ");
        }
        if *field == CSHARP.field {
            o = read_in_place(&o);
        }
    }

    o = without_scaled_rest(&o, class, field);
    if *field == JAVA.field {
        o = for_hotspot(&o, class, paired);
    }

    o = handle_trim::unread(&o, if *field == JAVA.field { &handle_trim::JAVA } else { &handle_trim::CSHARP });

    // The fields, in an order of their own.
    let kept = "outRangeBegIdx";
    let decl = re(&format!(r"(?m)^      {field} (\S+) (\w+)(?: = [^;]+)?;\n"));
    let at = decl.find(&o).expect("the handle's first field").start();
    let end = o.find(&format!("      {field} {class}() ")).expect("the handle's constructor");
    let old = o[at..end].to_string();
    let mut fields: Vec<(String, String, String)> = Vec::new();
    for c in decl.captures_iter(&old) {
        let name = c[2].to_string();
        if name == kept {
            o = count(&o, &format!(r" +this\.{name} = other\.{name};\n"), "", 1);
        } else {
            fields.push((name, c[1].to_string(), c[0].to_string()));
        }
    }
    let at_copy = re(&format!(r"\n( +)this\.{}", fields.first().expect("a handle holds state").0)).find(&o).expect("the copying constructor").start() + 1;
    o.insert_str(at_copy, &format!("         this.left = other.left;\n         this.{kept} = other.{kept};\n"));

    let step = re(r"(?s)private static void \w+StepImpl\(.*?\n   \}\n").find(&o).expect("the step").as_str().to_string();
    // No bar reads the range's start: as wide as a real, it can part two. A CLR
    // object has room for that where its integers are odd in number. HotSpot
    // fills the header's gap with one, so a Java handle would grow instead.
    let mut wide: Vec<&str> = fields.iter().filter(|f| f.1 == "double").map(|f| f.0.as_str()).collect();
    let ints = 2 + fields.iter().filter(|f| f.1 == "int").count();
    let (mut order, near) = part_loads(&wide, &step, lead);
    if *field == CSHARP.field {
        wide.push(kept);
        let (parted, nearer) = part_loads(&wide, &step, lead);
        if ints % 2 == 1 || (near >= HARD && nearer < HARD) {
            order = parted;
        }
    }
    let parts = order.iter().any(|f| f == kept);
    let declared = declare(&order, &fields, lang, (*field == JAVA.field && paired).then_some(step.as_str()));
    if !parts {
        o = o.replace("(int) outRangeBegIdx", kept).replace("(int) sp.outRangeBegIdx", "sp.outRangeBegIdx");
    }
    let at = o.find(&old).expect("the fields");
    o.replace_range(at..at + old.len(), &declared);
    for gone in ["outRangeCount", "nextEvent"] {
        assert!(!o.contains(gone), "{class}: {gone} is left over");
    }
    if *field == CSHARP.field { steps_return(&o, class) } else { o }
}

/// Section `text` with a weight an open sets to `n * (1.0 - z)`, `z` a field too,
/// computed where a bar reads it instead of held: `peek` over thousands of handles
/// costs the cache lines it reads, more than two operations outside the recurrence.
fn without_scaled_rest(text: &str, class: &str, field: &str) -> String {
    let held = |f: &str| text.contains(&format!("      {field} double {f};\n"));
    let mut o = text.to_string();
    for c in re(r"(?m)^ +(\w+) = (\d+\.0) \* (\w+);$").captures_iter(text) {
        let (weight, factor) = (&c[1], &c[2]);
        let Some(rest) = re(&format!(r"(?m)^ +{} = 1\.0 - (\w+);$", &c[3])).captures(text) else { continue };
        let of = &rest[1];
        if !held(weight) || !held(of) {
            continue;
        }
        // A second value of any of the three would make the bars compute another weight.
        for name in [weight, &c[3], of] {
            let set = re(&format!(r"(?m)(?:^|[^.\w])({name} [-+*/]?= [^\n]+)$"));
            let first = set.captures(text).map(|s| s[1].to_string());
            assert!(set.captures_iter(text).all(|s| Some(&s[1]) == first.as_deref()), "{class}: {name} takes more than one value");
        }
        o = swap(&o, class, &format!(r"\bsp\.{weight} \*"), &format!("({factor} * (1.0 - sp.{of})) *"), 2);
        o = swap(&o, class, &format!(r"(?m)^ +(?:sp|this)\.{weight} = [^\n]+;\n"), "", 2);
        o = swap(&o, class, &format!(r"(?m)^ +{field} double {weight};\n"), "", 1);
        assert!(!o.contains(&format!(".{weight}")), "{class}: {weight} is left over");
    }
    o
}

/// The declarations of the reals in `order`, then of the other fields and the count.
///
/// `together` is the step of a Java handle that carries a pair, which stores one real
/// more a bar than one without. On Zen that costs up to 14% where the fields a bar
/// writes lie apart, so they lie side by side and its counts follow. An integer no
/// bar writes comes first: the first one fills the header's gap.
fn declare(order: &[String], fields: &[(String, String, String)], lang: &Managed, together: Option<&str>) -> String {
    let Managed { field, update, .. } = lang;
    let kept = "outRangeBegIdx";
    let writes = |f: &str| together.is_some_and(|step| re(&format!(r"\bsp\.{f} = ")).is_match(step));
    let mut order = order.to_vec();
    let mut declared = String::new();
    if together.is_some() {
        order.sort_by_key(|f| writes(f));
        let _ = writeln!(declared, "      {field} int {kept};");
        for f in fields.iter().filter(|f| f.1 == "int" && !writes(&f.0)) {
            declared.push_str(&f.2);
        }
    }
    for name in &order {
        match fields.iter().find(|f| f.0 == *name) {
            Some(f) => declared.push_str(&f.2),
            None => _ = writeln!(declared, "      {field} long {kept};"),
        }
    }
    let parts = order.iter().any(|f| f == kept);
    let mut last = String::new();
    for f in fields.iter().filter(|f| f.1 != "double") {
        match (together.is_some(), f.1 == "int") {
            (true, true) if !writes(&f.0) => {}
            (true, false) => last.push_str(&f.2),
            _ => declared.push_str(&f.2),
        }
    }
    let _ = write!(
        declared,
        "      /* The bars before the range ends at the last index in the low 31 bits, below 0 at a\n         period of 1: {update}'s fast path tests this alone. */\n      {field} int left;\n{}\n",
        if parts || together.is_some() { last } else { format!("      {field} int {kept};\n") }
    );
    declared
}

/// Java's section `text` in the shapes C2 compiles best.
fn for_hotspot(text: &str, class: &str, paired: bool) -> String {
    let mut o = text.to_string();
    // An open splits 1 - emaBeta2 in two exactly, so one part gives the other. With
    // it the handle would be a step larger than HotSpot's sizes allow for free,
    // which costs more over thousands of handles than two subtractions do.
    if paired {
        o = swap(&o, class, r"sp\.emaBackK \*", "(1.0 - sp.emaBeta2 - sp.emaK) *", 1);
        o = swap(&o, class, r"(?m)^ +(?:sp|this)\.emaBackK = .+;\n", "", 2);
        o = swap(&o, class, r"(?m)^ +private double emaBackK;\n", "", 1);
        assert!(!o.contains("sp.emaBackK"), "{class}: emaBackK is left over");
    }
    one_bar_test(&real_factor(&o, class), class)
}

/// Java's section `text` with an integer parameter the step multiplies a real by
/// held as a real. HotSpot converts one into a register that still holds a value
/// of the handle before, and the bars of a loop over many then run one by one.
fn real_factor(text: &str, class: &str) -> String {
    let step = re(r"(?s)private static void \w+StepImpl\(.*?\n   \}\n").find(text).expect("the step").as_str();
    let Some(c) = re(r" - tempReal \* sp\.(optIn\w+);").captures(step) else { return text.to_string() };
    let name = &c[1];
    let mut o = swap(text, class, &format!(r"private int {name};"), &format!("private double {name};"), 1);
    o = swap(&o, class, &format!(r"= (\d+) \* sp\.{name};"), &format!("= (int) (${{1}} * sp.{name});"), 0);
    let uses = re(&format!(r"\bsp\.{name}\b")).find_iter(&o).count();
    let known = re(&format!(r"(?: - tempReal \* |= \(int\) \(\d+ \* )sp\.{name}\b\)?;|\bsp\.{name} = {name};")).find_iter(&o).count();
    assert!(uses == known, "{class}: {name} is read as an integer");
    // The window's length gives the lookback, whose room the real then takes.
    let window = re(r"int cap_(\w+) = \(int\)\(lookbackTotal \+ 1\);").captures(&o).map(|c| c[1].to_string());
    if let Some(j) = window {
        o = swap(&o, class, r"(?m)^ +(?:private int |this\.|sp\.)lookbackTotal(?: = [\w.]+)?;\n", "", 3);
        o = swap(&o, class, r"= sp\.lookbackTotal;", &format!("= sp.winCap_{j} - 1;"), 1);
        assert!(!o.contains("sp.lookbackTotal"), "{class}: lookbackTotal is read in an expression");
    }
    o
}

/// Java's section `text` with a bar of two inputs tested by the product its step
/// starts with, which is finite for no bar that is not. A second branch would take
/// the loop of a caller past the size HotSpot unrolls, and only an unrolled loop
/// keeps the handle in registers.
fn one_bar_test(text: &str, class: &str) -> String {
    let start = re(r"(?s)(private static void (\w+)StepImpl\( \w+ sp, double (\w+), double (\w+) \)\n   \{\n(?:      double \w+;\n)*)(      (\w+) = \((\w+) - sp\.(\w+)\) \* (\w+);\n)");
    let Some(c) = start.captures(text) else { return text.to_string() };
    let (first, second) = (&c[3], &c[4]);
    if (first, second) != (&c[7], &c[9]) {
        return text.to_string();
    }
    let (base, product, last) = (&c[2], &c[6], &c[8]);
    let either = format!("if( !Double.isFinite({first}) || !Double.isFinite({second}) )");
    let refuse = |entry: &str| format!("throw nonFiniteBar(\"{} {entry}\", !Double.isFinite({first}) ? \"{first}\" : \"{second}\");", base.to_uppercase());
    let of_product = |pad: &str, entry: &str| format!("{pad}if( !Double.isFinite({product}) )\n{pad}   {base}RefuseBar(\"{} {entry}\", {first}, {second});\n", base.to_uppercase());
    let refusal = format!(
        "private static void {base}RefuseBar( String where, double {first}, double {second} )\n   {{\n      {either}\n         {}\n   }}\n   ",
        refuse("update").replace(&format!("\"{} update\"", base.to_uppercase()), "where")
    );
    let mut o = text.replacen(&c[0], &format!("{refusal}{}{}{}", &c[1], &c[5], of_product("      ", "update")), 1);
    let peek = &text[text.find(" peek( ").expect("the handle's peek")..];
    if peek[..peek.find("\n      }\n").expect("peek's end")].contains("sp.left") {
        // An arm of its own would answer a bar that nothing tests.
        return text.to_string();
    }
    let once = |t: &str, from: &str, to: &str| {
        assert!(t.matches(from).count() == 1, "{class}: {from}");
        t.replacen(from, to, 1)
    };
    o = once(&o, &format!("         {either}\n            {}\n         Core.{base}StepImpl(", refuse("update")), &format!("         Core.{base}StepImpl("));
    o = once(&o, &format!("         {either}\n            {}\n", refuse("peek")), "");
    let peeked = format!("            {product} = ({first} - {last}) * {second};\n");
    once(&o, &peeked, &format!("{peeked}{}", of_product("            ", "peek")))
}

/// C#'s section `text` with both steps returning the outputs they store. RyuJIT
/// reads a field back after its store where the two arms of `Update` meet.
fn steps_return(text: &str, class: &str) -> String {
    let update = re(r"(?s)(public (\w+) Update\( .*?)( +if\( left > 0 \)\n +)(.+?else if.+?\n +)(.+?this\.left = left - 1;\n +return )([^;]+);");
    let c = update.captures(text).unwrap_or_else(|| panic!("{class}: Update of another shape"));
    let (surface, returned) = (c[2].to_string(), c[6].to_string());
    let outs: Vec<String> = re(r"\bcur_\w+").find_iter(&returned).map(|m| m.as_str().to_string()).collect();
    assert!(!outs.is_empty(), "{class}: Update returns {returned}");
    let mut o = update
        .replace(text, |c: &Captures| format!("{}         {surface} value;\n{}value = {}value = {}value;", &c[1], &c[3], &c[4], &c[5]))
        .into_owned();
    let heads: Vec<String> = re(r"private static void \w+StepImpl\(").find_iter(&o).map(|m| m.as_str().to_string()).collect();
    assert!(heads.len() == 2, "{class}: the steps {heads:?}");
    for head in heads {
        let at = o.find(&head).unwrap();
        let end = at + o[at..].find("\n   }\n").expect("a step ends") + 1;
        let mut step = o[at..end].replacen(" void ", &format!(" {surface} "), 1);
        assert!(!step.contains("return;"), "{class}: a step returns early");
        let mut plain = returned.clone();
        for out in &outs {
            let set = re(&format!(r"(?m)^      sp\.{out} = ([^;]+);\n"));
            let c = set.captures(&step).unwrap_or_else(|| panic!("{class}: {head} does not store {out} at every bar"));
            let (line, value) = (c[0].to_string(), c[1].to_string());
            let after = &step[step.find(&line).unwrap() + line.len()..];
            assert!(re(&format!(r"\bsp\.{out} [-+*/]?= ")).find_iter(&step).count() == 1, "{class}: {head} stores {out} twice");
            // A local the rest of the step does not write is returned itself.
            let kept = re(r"^\w+$").is_match(&value) && !re(&format!(r"\b{value}(?: [-+*/]?= |\+\+|--)|(?:\+\+|--){value}\b")).is_match(after);
            if kept {
                plain = plain.replacen(out, &value, 1);
            } else {
                step = step.replacen(&line, &format!("      double {out} = {value};\n      sp.{out} = {out};\n"), 1);
            }
        }
        step.push_str(&format!("      return {plain};\n"));
        o.replace_range(at..end, &step);
    }
    o
}

/// C#'s section `text` with each field `Peek` reads once read where it is used:
/// RyuJIT folds that load into the arithmetic, but not one it kept in a local
/// past a branch.
fn read_in_place(text: &str) -> String {
    let at = text.find(" Peek( ").expect("the handle's Peek");
    let end = at + text[at..].find("\n      }\n").expect("Peek's end");
    let mut peek = text[at..end].to_string();
    let local = re(r"(?m)^ +double (\w+) = (sp\.\w+);\n");
    let locals: Vec<_> = local.captures_iter(&peek).map(|c| (c[0].to_string(), c[1].to_string(), c[2].to_string())).collect();
    for (line, name, read) in locals {
        let without = peek.replacen(&line, "", 1);
        let uses = re(&format!(r"([^.\w]){name}\b"));
        if format!("sp.{name}") == read && uses.find_iter(&without).count() == 1 && !peek.contains("for(") {
            peek = uses.replace(&without, |c: &Captures| format!("{}{read}", &c[1])).into_owned();
        }
    }
    format!("{}{peek}{}", &text[..at], &text[end..])
}

/// The cost [`part_loads`] puts on a pair that follows at once.
const HARD: u32 = 100 * 64;

/// `fields` in an order that keeps two that `step` loads, or stores, one after
/// the other from being neighbours, where it does both to either; with what is
/// left of that. RyuJIT and C2 make one instruction of such a pair on ARM64.
/// Apple's cores then hold the load until the store of the bar before has left
/// for the cache, and so they do for a load of half a stored pair. RyuJIT brings
/// stores together from further apart, so no `lead` field, known before the bar's
/// arithmetic, is a neighbour of a stored field that is not, however far apart.
fn part_loads(fields: &[&str], step: &str, lead: &BTreeSet<String>) -> (Vec<String>, u32) {
    let n = fields.len();
    assert!(n <= 16, "too many fields to order");
    // Every read counts: a compiler may load a field again after a store.
    let mut reads: Vec<(usize, usize)> = Vec::new();
    for (i, f) in fields.iter().enumerate() {
        let read = re(&format!(r"\bsp\.{f}\b(?: *(=)[^=])?"));
        reads.extend(read.captures_iter(step).filter(|c| c.get(1).is_none()).map(|c| (c.get(0).expect("a match").start(), i)));
    }
    reads.sort_unstable();
    let mut stores: Vec<(usize, usize)> = Vec::new();
    for (i, f) in fields.iter().enumerate() {
        stores.extend(re(&format!(r"\bsp\.{f} [-+*/]?= ")).find_iter(step).map(|m| (m.start(), i)));
    }
    stores.sort_unstable();
    let apart = |all: &[(usize, usize)], a: usize, b: usize| {
        let at = |f: usize| all.iter().enumerate().filter(move |(_, r)| r.1 == f).map(|(k, _)| k);
        at(a).flat_map(|x| at(b).map(move |y| x.abs_diff(y))).min().unwrap_or(usize::MAX)
    };
    let written = |f: usize| stores.iter().any(|s| s.1 == f);
    let carried = |f: usize| written(f) && reads.iter().any(|r| r.1 == f);
    // Among equals, the declared order.
    let cost = |a: usize, b: usize| {
        let mut nearest = usize::MAX;
        if written(a) || written(b) {
            nearest = apart(&reads, a, b);
        }
        if carried(a) || carried(b) {
            nearest = nearest.min(apart(&stores, a, b));
        }
        if written(a) && written(b) && lead.contains(fields[a]) != lead.contains(fields[b]) {
            nearest = 1;
        }
        let near = match nearest {
            1 => HARD / 64,
            2 => 10,
            3 => 1,
            _ => 0,
        };
        near * 64 + u32::from(b != a + 1)
    };
    // The cheapest way to have placed the set `s` with `last` at its end.
    let mut best = vec![vec![(u32::MAX, 0usize); n]; 1 << n];
    for i in 0..n {
        best[1 << i][i] = (0, i);
    }
    for s in 1..1usize << n {
        for last in 0..n {
            let (so_far, _) = best[s][last];
            if so_far == u32::MAX {
                continue;
            }
            for next in (0..n).filter(|next| s & (1 << next) == 0) {
                let with = so_far + cost(last, next);
                let slot = &mut best[s | (1 << next)][next];
                if with < slot.0 {
                    *slot = (with, last);
                }
            }
        }
    }
    let mut s = (1usize << n) - 1;
    let mut placed = Vec::new();
    let mut left = 0;
    if n > 0 {
        let mut last = (0..n).min_by_key(|&i| best[s][i].0).expect("a field");
        left = best[s][last].0;
        while s != 0 {
            placed.push(fields[last].to_string());
            let before = best[s][last].1;
            s &= !(1 << last);
            last = before;
        }
    }
    placed.reverse();
    (placed, left)
}

/// The function `name` of `text`: from its `func` line to its closing brace.
fn go_func_mut(text: &mut String, name: &str, edit: impl FnOnce(&str) -> String) {
    let head = re(&format!(r"(?m)^func (\(\w+ \*?\w+\) )?{name}\(")).find(text).unwrap_or_else(|| panic!("no function {name}")).start();
    let end = head + text[head..].find("\n}\n").expect("a function ends") + 3;
    let new = edit(&text[head..end]);
    text.replace_range(head..end, &new);
}

/// Go's handle `stream` in `text`, emitted with `nextEvent` right after the two
/// counts. `leaves` is the test over Open's parameters of the period that leaves
/// the step, `None` where the step itself tests it.
#[must_use]
pub fn go(text: &str, stream: &str, leaves: Option<&str>, lag: Option<&LagPair>) -> String {
    let count = |t: &str, pattern: &str, to: &str, n: usize| swap(t, stream, pattern, to, n);
    let mut o = text.replace(&format!("&{stream}{{core: c}}"), &format!("&{stream}{{}}"));
    o = count(&o, r" and share only\s(?:// )?the \[Core\]\.", ".", 0);
    go_func_mut(&mut o, "OutRange", |f| {
        let left = if leaves.is_some() { "int(sp.left&0x7FFFFFFF)" } else { "int(sp.left)" };
        f.replace(
            "OutRange{BegIdx: sp.outRangeBegIdx, NBElement: sp.outRangeCount}",
            &format!("OutRange{{BegIdx: int(sp.outRangeBegIdx), NBElement: IndexMax + 1 - int(sp.outRangeBegIdx) - {left}}}"),
        )
    });
    go_func_mut(&mut o, "Advance", |f| {
        let f = count(f, r"sp\.outRangeBegIdx\+sp\.outRangeCount > IndexMax", if leaves.is_some() { "sp.left&0x7FFFFFFF == 0" } else { "sp.left == 0" }, 1);
        count(&f, r"sp\.outRangeCount\+\+", "sp.left--", 1)
    });
    let mut apart = Vec::new();
    go_func_mut(&mut o, "Update", |f| {
        if leaves.is_none() {
            // Inlinable by a hair: a local would cost more than the second load.
            let f = count(f, r"sp\.outRangeCount >= sp\.nextEvent", "sp.left <= 0", 1);
            let (f, order) = go_input_first(&count(&f, r"sp\.outRangeCount\+\+", "sp.left--", 1));
            apart = order;
            return f;
        }
        let f = count(f, r"\tif sp\.outRangeCount >= sp\.nextEvent \{", "\tleft := sp.left\n\tif left <= 0 {", 1);
        let f = count(&f, r"sp\.outRangeBegIdx\+sp\.outRangeCount > IndexMax", "left&0x7FFFFFFF == 0", 0);
        let f = count(&f, r"sp\.outRangeCount\+\+", "sp.left = left - 1", 1);
        let Some(l) = lag else { return f };
        go_seeded(&go_returned(&f, stream, l), stream, l)
    });
    // What `leaves` tests, for the peeks and steps that test it too.
    let period = leaves.and_then(|l| l.strip_suffix(" == 1")).map_or("", |l| l.trim_start_matches("sp."));
    if let Some(l) = lag {
        let names = re(r"(?m)^func (?:\(\w+ \*?\w+\) )?(\w+)\(");
        let frames: Vec<String> = names.captures_iter(&o).map(|c| c[1].to_string()).collect();
        for name in frames.iter().filter(|n| *n != "Update") {
            go_func_mut(&mut o, name, |f| {
                if name.contains("Peek") {
                    // Each path that returns the output returns its value instead.
                    let cur = format!("cur_{}", l.out);
                    let returned = count(f, &format!(r"(\t+){cur} = (\w+)\n\t+return {cur}, nil\n"), "${1}return ${2}, nil\n", 0);
                    let returned = returned.replace(&format!("\tvar {cur} float64\n"), "");
                    if returned.contains(&cur) { f.to_string() } else { returned }
                } else if f.contains(&format!("sp.{} = sp.cur_{}\n", l.older, l.out)) {
                    go_returned(f, stream, l)
                } else {
                    f.to_string()
                }
            });
        }
        if !period.is_empty() {
            o = count(&o, r"\t+sp\.optIn\w+ = .+\n", "", 1);
            o = count(&o, &format!(r"\bsp\.{period} == 1\b"), "sp.left < 0", 0);
        }
    }
    o = leaf_under_empty_ring(&o, "if sp.left < 0", "\t");
    o = count(&o, r"sp\.outRangeCount\+\+", "sp.left--", 0);
    let set = r"(?m)^(\t+)sp\.outRangeBegIdx = int\((.+)\)\n\t+sp\.outRangeCount = int\((.+)\)\n(?:\t+if .+ \{\n)?\t+sp\.nextEvent = .+\n(?:\t+\}\n)?";
    let opened = re(set).replace_all(&o, |c: &Captures| {
        let (pad, beg, n) = (&c[1], &c[2], &c[3]);
        let mut s = format!("{pad}sp.outRangeBegIdx = {beg}\n{pad}sp.left = IndexMax + 1 - {beg} - {n}\n");
        if let Some(period) = leaves {
            let period = if lag.is_some() { period.replace("sp.", "") } else { period.to_string() };
            s.push_str(&format!("{pad}if {period} {{\n{pad}\tsp.left += -1 << 31\n{pad}}}\n"));
        }
        s
    });
    let mut o = go_struct(&opened, stream, lag, &apart);
    assert!(lag.is_none() || period.is_empty() || !o.contains(&format!("sp.{period}")), "{stream}: a step reads the period its handle leaves out");
    // An open splits 1 - emaBeta2 in two exactly, so one part gives the other: it keeps
    // the handle in Go's 80-byte size class with a ring, in the 64-byte one with a pad.
    if lag.is_some_and(|l| l.written.len() > 1 || o.contains("\tring_")) {
        o = count(&o, r"sp\.emaBackK \*", "(1.0 - sp.emaBeta2 - sp.emaK) *", 1);
        o = count(&o, r"\t+sp\.emaBackK = .+\n", "", 1);
        o = count(&o, r"\temaBackK +float64\n", "", 1);
        assert!(!o.contains("sp.emaBackK"), "{stream}: emaBackK is left over");
        // Go refuses a local that a period of 1 only declared to store it.
        let local = "\t\tvar emaBackK float64\n";
        if let Some(at) = o.find(local) {
            let block = at + o[at..].find("\n\t}").expect("the block ends");
            if !o[at + local.len()..block].contains("emaBackK") {
                o.replace_range(at..at + local.len(), "");
            }
        }
    }
    for gone in ["outRangeCount", "nextEvent", "sp.core"] {
        assert!(!o.contains(gone), "{stream}: {gone} is left over");
    }
    o
}

/// A two-pole step that stores its input before the products instead of after.
/// Without hardware known to have it, Go's fused operation may be a call, and a
/// caller that inlines the step then saves the input at its own entry, on every
/// bar and for every step it holds.
///
/// Also the order its fields then need. ARM64 loads two neighbours as a pair, and
/// Apple's cores hold a pair back until the later of the two is stored: the two
/// outputs it carries have to stand apart, each beside a coefficient.
fn go_input_first(update: &str) -> (String, Vec<String>) {
    let shape = re(
        r"\t(\w+) := math\.FMA\((sp\.\w+), (sp\.\w+), math\.FMA\((sp\.\w+), (sp\.\w+), float64\((sp\.\w+)\*\((\w+)\+(sp\.\w+)\)\)\)\)\n\t(sp\.\w+) = (\w+)\n\t(sp\.\w+) = (sp\.\w+)\n\t(sp\.\w+) = (\w+)\n\t(sp\.cur_\w+) = (\w+)\n\treturn (\w+), nil\n",
    );
    let Some(c) = shape.captures(update) else { return (update.to_string(), Vec::new()) };
    let (y, b1, y1, b2, y2, a, x, x1) = (&c[1], &c[2], &c[3], &c[4], &c[5], &c[6], &c[7], &c[8]);
    let same = [&c[9], &c[10], &c[11], &c[12], &c[13], &c[14], &c[16], &c[17]] == [x1, x, y2, y1, y1, y, y, y];
    // A coefficient that is one of the stored fields would be read after its store.
    let mut fields = [y1, b1, y2, b2, a, x1];
    fields.sort_unstable();
    if !same || fields.windows(2).any(|w| w[0] == w[1]) {
        return (update.to_string(), Vec::new());
    }
    let new = format!(
        "\t{x1}, {x} = {x}, float64({a}*({x}+{x1}))\n\t{y1}, {y2} = math.FMA({b1}, {y1}, math.FMA({b2}, {y2}, {x})), {y1}\n\t{} = {y1}\n\treturn {y1}, nil\n",
        &c[15]
    );
    let order = [y1, b1, b2, y2, a].map(|f| f.trim_start_matches("sp.").to_string());
    (shape.replace(update, regex::NoExpand(&new)).into_owned(), order.to_vec())
}

/// A step that tests the period itself, in the one form that is cheap enough for
/// Go to inline: a period of 1 seeds the step instead, so that it returns the bar
/// (Open left its coefficients at zero, and `x + 0*x` is `x` down to the sign of a
/// zero).
fn go_seeded(update: &str, stream: &str, l: &LagPair) -> String {
    if !re(r"\n\tif sp\.\w+ == 1 \{").is_match(update) {
        return update.to_string();
    }
    let (back, cur) = (format!("sp.{}", l.older), format!("sp.cur_{}", l.out));
    let shape = re(&format!(
        r"(?s)left := sp\.left\n\tif left <= 0 \{{\n\t\t(?P<err>[^\n]+)\n\t\}}\n(?P<check>.+)\tsp\.left = left - 1\n\tif sp\.\w+ == 1 \{{\n\t\t{cur} = (?P<x>\w+)\n\t\treturn \w+, nil\n\t\}}\n\t(?P<v>\w+) := math\.FMA\((?P<b>sp\.\w+), {back}, (?P<h>sp\.\w+)\+float64\((?P<k>sp\.\w+)\*(?P<x1>\w+)\)\)\n\t(?P<h1>sp\.\w+) = float64\((?P<c>sp\.\w+) \* (?P<x2>\w+)\)\n\t{back} = {cur}\n\t{cur} = (?P<v1>\w+)\n\treturn (?P<v2>\w+), nil\n"
    ));
    let m = shape.captures(update).unwrap_or_else(|| panic!("{stream}: a step of another shape:\n{update}"));
    assert!(m["x"] == m["x1"] && m["x"] == m["x2"] && m["h"] == m["h1"] && m["v"] == m["v1"] && m["v"] == m["v2"], "{stream}: a step of another shape");
    let new = format!(
        "if sp.left <= 0 {{\n\t\tif sp.left&0x7FFFFFFF == 0 {{\n\t\t\t{}\n\t\t}}\n\t\t{h}, {back} = {x}, {x}\n\t}}\n{}\tsp.left--\n\t{h}, {back}, {cur} = {}*{x}, {cur}, math.FMA({}, {back}, {h}+float64({}*{x}))\n\treturn {cur}, nil\n",
        &m["err"], &m["check"], &m["c"], &m["b"], &m["k"], h = &m["h"], x = &m["x"],
    );
    shape.replace(update, regex::NoExpand(&new)).into_owned()
}

/// A step's frame whose paths return the value they stored, not the field.
fn go_returned(frame: &str, stream: &str, l: &LagPair) -> String {
    let cur = regex::escape(&format!("sp.cur_{}", l.out));
    let stored = re(&format!(r"(?m)^(\t+{cur} = (\w+)\n\t+return ){cur}(, nil)?$"));
    let f = stored.replace_all(frame, |c: &Captures| format!("{}{}{}", &c[1], &c[2], c.get(3).map_or("", |m| m.as_str())));
    let once = re(&format!(r"(?s)\n\t{cur} = (?P<v>\w+)\n(?P<then>.*\n\treturn ){cur}(?P<nil>, nil)?\n\}}"));
    once.replace(&f, |c: &Captures| {
        assert!(!c["then"].contains(&format!("\t{} = ", &c["v"])), "{stream}: {} is written after the output", &c["v"]);
        c[0].replacen(&format!("return sp.cur_{}", l.out), &format!("return {}", &c["v"]), usize::MAX)
    })
    .into_owned()
}

fn go_struct(text: &str, stream: &str, lag: Option<&LagPair>, apart: &[String]) -> String {
    let head = format!("type {stream} struct {{\n");
    let at = text.find(&head).expect("the handle's type") + head.len();
    let end = at + text[at..].find("}\n").expect("a type ends");
    let mut fields: Vec<(String, String)> = text[at..end]
        .lines()
        .map(|l| l.trim().split_once(' ').map(|(n, t)| (n.to_string(), t.trim().to_string())).expect("a field"))
        .collect();
    let has = |fields: &[(String, String)], name: &str| fields.iter().position(|(n, _)| n == name);
    // Beside the first parameter, an int32 as they are, they leave no gap.
    let after_lead = has(&fields, "outRangeBegIdx").unwrap();
    let first = if after_lead + 3 == fields.len() { 1 } else { after_lead };
    let range = ["left", "outRangeBegIdx"].map(|n| (n.to_string(), "int32".to_string()));
    fields.retain(|(n, _)| !["outRangeBegIdx", "outRangeCount", "nextEvent"].contains(&n.as_str()));
    fields.splice(first..first, range);
    fields.remove(has(&fields, "core").expect("core"));
    if let Some(l) = lag {
        let ringed = fields.iter().any(|(n, _)| n.starts_with("ring_"));
        let mut placed = Vec::new();
        for field in pair_order(l, true, ringed) {
            let mut take = |named: &dyn Fn(&str) -> bool| {
                let at = fields.iter().position(|(n, _)| named(n)).unwrap_or_else(|| panic!("{stream}: no {field}"));
                placed.push(fields.remove(at));
            };
            match field {
                PAD => placed.push((PAD.to_string(), "float64".to_string())),
                RANGE => ["left", "outRangeBegIdx"].iter().for_each(|f| take(&|n| n == *f)),
                field if field.starts_with("ring") => take(&|n| n.starts_with(&format!("{field}_"))),
                field => take(&|n| n == field),
            }
        }
        fields.retain(|(n, _)| !n.starts_with("optIn"));
        fields.splice(0..0, placed);
    }
    if !apart.is_empty() {
        let at = apart.iter().map(|n| has(&fields, n).expect("a field of the step")).min().unwrap();
        let moved: Vec<_> = apart.iter().map(|n| fields[has(&fields, n).unwrap()].clone()).collect();
        fields.retain(|(n, _)| !apart.contains(n));
        fields.splice(at..at, moved);
    }
    let w = fields.iter().map(|(n, _)| n.len()).max().unwrap_or(0);
    let decl = fields.iter().fold(String::new(), |s, (n, t)| s + &format!("\t{n:w$} {t}\n"));
    format!("{}{decl}{}", &text[..at], &text[end..])
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;

    use super::part_loads;

    /// A step that loads `a b c d` in turn and stores `b` and `c`.
    const STEP: &str = "sp.b = f(sp.a, sp.b);\n sp.c = f(sp.b, sp.c);\n sp.e = sp.d + sp.c;\n";

    #[test]
    fn a_stored_field_is_no_neighbour_of_the_one_loaded_before_or_after_it() {
        let (order, _) = part_loads(&["a", "b", "c", "d", "e"], STEP, &BTreeSet::new());
        let at = |f: &str| order.iter().position(|o| o == f).unwrap();
        for (x, y) in [("a", "b"), ("b", "c"), ("c", "d")] {
            assert!(at(x).abs_diff(at(y)) > 1, "{x} beside {y} in {order:?}");
        }
        assert_eq!(order.len(), 5);
    }

    #[test]
    fn fields_the_step_stores_none_of_keep_their_order() {
        assert_eq!(part_loads(&["x", "y", "z"], "sp.w = sp.x + sp.y + sp.z;", &BTreeSet::new()).0, ["x", "y", "z"]);
        assert!(part_loads(&[], STEP, &BTreeSet::new()).0.is_empty());
    }
}
