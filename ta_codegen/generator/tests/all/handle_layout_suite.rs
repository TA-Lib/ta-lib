//! A stream handle's input copies, declared apart from its other reals.

use crate::common;
use std::collections::{BTreeSet, HashMap};
use ta_codegen_lib::backends;

/// `(name, is a double)` of each member of `struct TA_<N>_Stream`, in order.
fn c_members(src: &str) -> Option<Vec<(String, bool)>> {
    let at = src.find("_Stream {\n")?;
    let body = &src[at..at + src[at..].find("\n};")?];
    let member = regex::Regex::new(r"^\s*([^/].*?)\b(\w+)\s*(\[[^\]]*\])?;$").unwrap();
    Some(
        body.lines()
            .skip(1)
            .filter_map(|l| member.captures(l))
            .map(|c| (c[2].to_string(), c[1].trim() == "double"))
            .collect(),
    )
}

/// The members ahead of the range head.
fn c_lead(name: &str, members: &[(String, bool)]) -> BTreeSet<String> {
    let at = |field: &str| members.iter().position(|(m, _)| m == field).unwrap_or_else(|| panic!("{name}: no `{field}` in {members:?}"));
    let counts = if members.iter().any(|(m, _)| m == "left") {
        assert_eq!(at("outRangeBegIdx"), at("left") + 1, "{name}: {members:?}");
        at("left")
    } else {
        assert_eq!(at("outRangeCount"), at("outRangeBegIdx") + 1, "{name}: {members:?}");
        at("outRangeBegIdx")
    };
    assert!(members[..counts].iter().all(|(_, d)| *d), "{name}: a member ahead of the range head is not a double: {members:?}");
    members[..counts].iter().map(|(m, _)| m.clone()).collect()
}

const AARCH64: &str = "#[cfg(target_arch = \"aarch64\")]\n";
const NOT_AARCH64: &str = "#[cfg(not(target_arch = \"aarch64\"))]\n";

/// The functions whose step moves its last two values along: one layout of
/// their own, held by [`a_lag_pair_handle_parts_what_a_bar_stores`].
const LAG_PAIRS: [&str; 3] = ["efi", "ema", "zlema"];

type Members = Vec<(String, String)>;

/// The name and `(name, type)` of each member, in order, of the struct
/// declared at the start of `decl`.
fn rust_struct(decl: &str) -> (String, Members) {
    let body = &decl[..decl.find("\n}\n").expect("a closing brace")];
    let name = body.lines().next().and_then(|l| l.strip_suffix(" {")).expect("struct <name> {");
    let members =
        body.lines().skip(1).filter_map(|l| l.trim().strip_suffix(',')?.split_once(": ")).map(|(n, t)| (n.to_string(), t.to_string()));
    (name.to_string(), members.collect())
}

fn rust_real(ty: &str) -> bool {
    ty == "f64" || ty.starts_with("[f64;")
}

fn rust_pad(name: &str, ty: &str) -> bool {
    ty == "u64" && name.starts_with("_pad")
}

fn rust_gap(name: &str, ty: &str) -> bool {
    ty == "u64" && name.starts_with("_gap")
}

/// The members of the aarch64 `#[repr(C)]` stream struct and of its one
/// declaration for other targets, in order, after checking that the two hold
/// the same members but the pads.
fn rust_repr_c_members(name: &str, src: &str) -> Option<(Members, Members)> {
    let head = format!("{AARCH64}#[repr(C)]\n#[derive(Debug, Clone)]\nstruct ");
    let Some(at) = src.find(&head) else {
        assert!(!src.contains("aarch64"), "{name}: a target_arch split without a #[repr(C)] struct");
        return None;
    };
    assert_eq!(src.matches("#[repr(C)]").count(), 1, "{name}: more than one #[repr(C)]");
    let (state, members) = rust_struct(&src[at + head.len()..]);
    let other = format!("{NOT_AARCH64}#[derive(Debug, Clone)]\nstruct ");
    assert_eq!(src.matches(&other).count(), 1, "{name}: not one non-aarch64 struct");
    let at = src.find(&other).unwrap_or_else(|| panic!("{name}: no non-aarch64 {state}"));
    let (other_state, others) = rust_struct(&src[at + other.len()..]);
    assert_eq!(other_state, state, "{name}");
    if name == "kama" {
        // rustc keeps declaration order among members of one alignment, so this order is the x86-64 layout.
        let order: Vec<&str> = others.iter().map(|(m, _)| m.as_str()).collect();
        let want = [
            "left", "beg_idx", "optInTimePeriod", "constMax", "constDiff", "sumROC1", "prevKAMA", "nullRun", "trailingValue", "lag1_inReal",
            "ringPos_trailingIdx", "ringCap_trailingIdx", "ring_trailingIdx_inReal", "cur_outReal",
        ];
        assert_eq!(order, want, "{name}: member order off aarch64");
    }
    let mut same: Members = members.iter().filter(|(m, t)| !rust_pad(m, t)).cloned().collect();
    let mut sorted: Members = others.iter().filter(|(m, t)| !rust_gap(m, t)).cloned().collect();
    same.sort();
    sorted.sort();
    assert_eq!(same, sorted, "{name}: the two declarations of {state} differ in members");
    Some((members, others))
}

/// For each literal of `state`: whether it is a `scalars:` field, and its
/// aarch64-only `_padN` entries in order.
fn rust_literal_pads(src: &str, state: &str) -> Vec<(bool, Vec<String>)> {
    let lines: Vec<&str> = src.lines().collect();
    let indent = |l: &str| l.len() - l.trim_start().len();
    let open = format!("{state} {{");
    let cfg = AARCH64.trim_end();
    let mut literals = Vec::new();
    for (j, l) in lines.iter().enumerate() {
        let opens = l.match_indices(&open).any(|(at, _)| !l[..at].ends_with(|c: char| c.is_alphanumeric() || c == '_'));
        if !opens || l.starts_with("struct ") {
            continue;
        }
        let inner = indent(l) + 4;
        let body: Vec<&str> = lines[j + 1..].iter().copied().take_while(|e| indent(e) >= inner || !e.trim_start().starts_with('}')).collect();
        let pads = body
            .windows(2)
            .filter(|w| indent(w[0]) == inner && w[0].trim() == cfg)
            .filter_map(|w| w[1].trim().strip_suffix(": 0,").filter(|n| n.starts_with("_pad")).map(str::to_string))
            .collect();
        literals.push((l.trim_start().starts_with("scalars: "), pads));
    }
    literals
}

/// Each stream state struct declared once for every target.
fn rust_single_states(src: &str) -> Vec<(String, Members)> {
    let head = "#[derive(Debug, Clone)]\nstruct ";
    src.match_indices(head)
        .filter(|(at, _)| !src[..*at].ends_with(AARCH64) && !src[..*at].ends_with(NOT_AARCH64) && !src[..*at].ends_with("#[repr(C)]\n"))
        .map(|(at, _)| rust_struct(&src[at + head.len()..]))
        .filter(|(n, _)| n.ends_with("StreamState") || n.ends_with("StreamScalars"))
        .collect()
}

/// The first run of reals side by side in the aarch64 struct.
fn rust_first_run(arm: &Members) -> BTreeSet<String> {
    arm.iter().take_while(|(_, t)| rust_real(t)).map(|(m, _)| m.clone()).collect()
}

/// What the generated step does with a state field, read off its text: the
/// step functions and `update`, which stores the `cur_` outputs.
#[derive(Clone, Copy, PartialEq, Eq, Debug, PartialOrd, Ord)]
enum Role {
    Lead,
    Constant,
    Carried,
    Echo,
}

/// `constants` in declaration order, but those one store reads beside the previous
/// value of the field it stores follow the first of them.
fn rust_constants_by_recurrence(src: &str, constants: &[String]) -> Vec<String> {
    let store = regex::Regex::new(r"(?s)\bsp\.(\w+) ([-+*/]?)= ([^;]*);").expect("a pattern");
    let field = regex::Regex::new(r"\bsp\.(\w+)\b").expect("a pattern");
    let steps: String = src.split("\n    }\n").filter(|f| f.contains("_step_impl(\n") || f.contains("_step_impl(sp")).collect();
    let mut home: HashMap<String, usize> = HashMap::new();
    for (k, c) in store.captures_iter(&steps).enumerate() {
        let reads: Vec<String> = field.captures_iter(&c[3]).map(|f| f[1].to_string()).collect();
        if !c[2].is_empty() || reads.contains(&c[1].to_string()) {
            for m in reads {
                home.entry(m).or_insert(k);
            }
        }
    }
    let mut out: Vec<String> = Vec::new();
    for m in constants {
        let mates = constants.iter().filter(|n| *n == m || home.get(m).is_some_and(|k| home.get(*n) == Some(k)));
        for n in mates {
            if !out.contains(n) {
                out.push(n.clone());
            }
        }
    }
    out
}

/// `(stored, read)` field names over the step functions and `update` of `src`.
fn rust_step_access(src: &str) -> (BTreeSet<String>, BTreeSet<String>) {
    let head = regex::Regex::new(r"^(\s*)(?:pub(?:\(crate\))? )?fn (\w+)\(").unwrap();
    let field = r"\b(?:sp|self\.state(?:\.scalars)?)\.(\w+)";
    let store = regex::Regex::new(&format!(r"^\s*{field}(\[[^\]]*\])?\s*([-+*/%&|^]?)=\s")).unwrap();
    let mention = regex::Regex::new(field).unwrap();
    let inline = regex::Regex::new(&format!(r"let _v = [^;]*; {field} [-+]= ")).unwrap();
    let lines: Vec<&str> = src.lines().collect();
    let (mut stored, mut read) = (BTreeSet::new(), BTreeSet::new());
    let mut k = 0;
    while k < lines.len() {
        let Some(c) = head.captures(lines[k]).filter(|c| c[2].ends_with("_step_impl") || c[2].ends_with("_step_tape_impl") || matches!(&c[2], "update" | "update_sub")) else {
            k += 1;
            continue;
        };
        let close = format!("{}}}", &c[1]);
        let end = (k + 1..lines.len()).find(|&j| lines[j] == close).expect("a function end");
        for line in &lines[k + 1..end] {
            let mut rest = *line;
            if let Some(m) = store.captures(line) {
                stored.insert(m[1].to_string());
                if m.get(2).is_some() || !m[3].is_empty() {
                    read.insert(m[1].to_string());
                }
                rest = &line[m.get(0).unwrap().end()..];
            }
            read.extend(mention.captures_iter(rest).map(|m| m[1].to_string()));
            stored.extend(inline.captures_iter(line).map(|m| m[1].to_string()));
        }
        k = end;
    }
    (stored, read)
}

/// `(name, type)` of each field of every handle `src` declares in Go.
fn go_handles(src: &str) -> Vec<Members> {
    let open = "Stream struct {\n";
    let body = |at: usize| src[at + open.len()..].lines().take_while(|l| *l != "}");
    let field = |l: &str| l.trim().split_once(' ').map(|(n, t)| (n.to_string(), t.trim().to_string()));
    src.match_indices(open).map(|(at, _)| body(at).filter_map(field).collect()).collect()
}

fn go_real(ty: &str) -> bool {
    ty.ends_with("float64") && !ty.starts_with("[]")
}

/// The reals `<N>Stream` declares before the range counts, where others follow them.
fn go_lead(src: &str) -> BTreeSet<String> {
    let handles = go_handles(src);
    let Some(fields) = handles.first() else { return BTreeSet::new() };
    let counts = fields.iter().position(|(n, _)| n == "outRangeBegIdx").expect("a range");
    if !fields[counts..].iter().any(|(_, t)| go_real(t)) {
        return BTreeSet::new();
    }
    fields[..counts].iter().filter(|(_, t)| go_real(t)).map(|(n, _)| n.clone()).collect()
}

fn pinned(name: &str, lead: &BTreeSet<String>, all: &[&str]) {
    let is = |f: &str| {
        assert!(all.contains(&f), "{name}: no `{f}` in {all:?}");
        lead.contains(f)
    };
    let ok = match name {
        "wad" => is("prevClose") && !is("sum") && !is("cur_outReal"),
        "trange" => is("lag1_inClose") && !is("cur_outReal"),
        "obv" => is("prevReal") && !is("prevOBV"),
        "si" => is("prevClose") && is("prevBody") && !is("cur_outReal"),
        "plus_dm" => is("prevHigh") && is("prevLow") && !is("prevPlusDM"),
        "rsi" | "dosc" => is("prevValue") && !is("prevGain"),
        "sma" | "cdlengulfing" => lead.is_empty(),
        _ => true,
    };
    assert!(ok, "{name}: lead {lead:?} of {all:?}");
}

/// The C handle declares its input copies first, so the range head's two
/// ints keep them from every other double.
#[test]
fn a_c_handle_declares_its_input_copies_ahead_of_its_range_head() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let mut led = 0usize;
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        let src = backends::c::generate(&func, &enums, registry, helpers);
        let Some(members) = c_members(&src).filter(|_| !LAG_PAIRS.contains(&name.as_str())) else { continue };
        let lead = c_lead(&name, &members);
        led += usize::from(!lead.is_empty());
        let all: Vec<&str> = members.iter().map(|(m, _)| m.as_str()).collect();
        pinned(&name, &lead, &all);
    }
    assert!(common::sweep_filtered() || led >= 80, "only {led} C handles lead with their input copies");
}

/// Apple's cores make a load wait for the bar before when it takes a field just
/// stored in one 16-byte pair with any other. In C the integers part what a bar stores
/// from the coefficients; in Rust on ARM64 and in Go the output and the older value, one
/// chain from bar to bar, are no neighbours of each other or of another real a bar stores.
#[test]
fn a_lag_pair_handle_parts_what_a_bar_stores() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    for name in LAG_PAIRS {
        let (func, enums) = common::load_indicator(name);
        let is = |lang: &str, members: &[String], want: [&[&str]; 3]| {
            let short = |m: &str| match m.split('_').next() {
                _ if m == "outRangeBegIdx" || m == "beg_idx" => "begIdx".to_string(),
                Some(ring) if ring.starts_with("ring") => ring.to_string(),
                // `cur_outReal`, and the pads: `_` and `_pad0`.
                Some(head) => head.to_string(),
                None => m.to_string(),
            };
            let members: Vec<String> = members.iter().map(|m| short(m)).collect();
            assert_eq!(members, want[LAG_PAIRS.iter().position(|n| *n == name).unwrap()], "{name}: {lang}");
        };
        let c = c_members(&backends::c::generate(&func, &enums, registry, helpers)).unwrap();
        let c: Vec<String> = c.into_iter().map(|(m, _)| m).collect();
        // C keeps EFI's period to part its second stored real from the coefficients.
        is("C", &c, [
            &["prevMASlots", "held", "left", "begIdx", "prevClose", "optInTimePeriod", "emaBeta2", "emaK", "emaBackK"],
            &["prevMASlots", "held", "left", "begIdx", "emaBeta2", "emaK", "emaBackK"],
            &["prevMASlots", "held", "left", "begIdx", "emaBeta2", "emaK", "ringPos", "ringCap", "ring"],
        ]);
        let go = backends::go::generate(&func, &enums, registry, helpers);
        let at = go.find("Stream struct {\n").unwrap() + "Stream struct {\n".len();
        let go: Vec<String> = go[at..at + go[at..].find("\n}").unwrap()].lines().map(|l| l.split_whitespace().next().unwrap().to_string()).collect();
        // Go's size classes: 64, 64 and 80 bytes.
        is("Go", &go, [
            &["backMA", "left", "begIdx", "cur", "", "held", "prevClose", "emaBeta2", "emaK"],
            &["held", "emaBeta2", "emaK", "emaBackK", "cur", "left", "begIdx", "backMA"],
            &["backMA", "left", "begIdx", "cur", "ringPos", "ringCap", "held", "ring", "emaBeta2", "emaK"],
        ]);
        let src = backends::rust_lang::generate(&func, &enums, registry, helpers);
        let rust = |target: &str| {
            let head = format!("{target}#[repr(C)]\n#[derive(Debug, Clone)]\nstruct ");
            assert_eq!(src.matches(&head).count(), 1, "{name}: {target}");
            let (_, members) = rust_struct(&src[src.find(&head).unwrap() + head.len()..]);
            members.into_iter().map(|(m, _)| m).collect::<Vec<String>>()
        };
        is("Rust, ARM64", &rust(AARCH64), [
            &["held", "emaBeta2", "emaK", "emaBackK", "prevClose", "left", "begIdx", "cur", "", "backMA"],
            &["held", "emaBeta2", "emaK", "emaBackK", "cur", "left", "begIdx", "backMA"],
            &["backMA", "left", "begIdx", "cur", "ringCap", "held", "emaBeta2", "emaK", "emaBackK", "ringPos", "ring"],
        ]);
        is("Rust, the others", &rust(NOT_AARCH64), [
            &["backMA", "held", "emaBeta2", "emaK", "emaBackK", "left", "begIdx", "prevClose", "cur"],
            &["backMA", "held", "emaBeta2", "emaK", "emaBackK", "left", "begIdx", "cur"],
            &["backMA", "held", "emaBeta2", "emaK", "emaBackK", "left", "begIdx", "cur", "ringPos", "ringCap", "ring"],
        ]);
    }
}

/// The CLR lays reals out as declared, whatever stands between them in the class, and
/// RyuJIT stores two neighbours as a pair wherever the step stores either.
#[test]
fn a_csharp_handle_keeps_an_input_copy_from_what_a_bar_computes() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let real = regex::Regex::new(r"(?m)^      internal double (\w+)(?: = 0\.0)?;$").unwrap();
    let store = regex::Regex::new(r"\bsp\.(\w+) [-+*/]?= ").unwrap();
    let (mut led, mut gaps) = (0usize, 0usize);
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        let lead: BTreeSet<String> = match name.as_str() {
            "efi" => ["held", "prevClose"].map(String::from).into(),
            "ema" | "zlema" => ["held".to_string()].into(),
            _ => {
                let Some(members) = c_members(&backends::c::generate(&func, &enums, registry, helpers)) else { continue };
                c_lead(&name, &members)
            }
        };
        // The next test pins these two, each with its reason.
        if lead.is_empty() || ["er", "uniosc"].contains(&name.as_str()) {
            continue;
        }
        let src = backends::csharp_stream::generate(&func, &enums, registry, helpers);
        let class = &src[src.find("   public sealed class ").expect("a handle")..];
        let reals: Vec<&str> = real.captures_iter(&class[..class.find("Stream(").expect("its constructor")]).map(|c| c.get(1).unwrap().as_str()).collect();
        let step = &src[src.find("StepImpl( ").expect("a step")..];
        let step = &step[..step.find("\n   }\n").expect("the step's end")];
        let stored: BTreeSet<&str> = store.captures_iter(step).map(|c| c.get(1).unwrap().as_str()).collect();
        for p in reals.windows(2) {
            let apart = lead.contains(p[0]) == lead.contains(p[1]) || !stored.contains(p[0]) || !stored.contains(p[1]);
            assert!(apart, "{name}: {p:?} are neighbours in {reals:?}");
        }
        led += usize::from(reals.iter().any(|r| lead.contains(*r)));
        gaps += usize::from(reals.contains(&"apart"));
    }
    assert!(common::sweep_filtered() || (led >= 80 && gaps > 0), "{led} C# handles hold input copies, {gaps} a gap");
}

/// A total and what the step divides it into are a pair whose late half the next
/// bar's load of the total waits for. An output that is the total itself
/// is not late; RyuJIT pairs none that a branch or an element comes before, and AO's two
/// totals with each other. ER's copy of a ring slot sits with its input copy: beside the
/// output, `Update` took 60% longer on Apple silicon. UNIOSC's constants part its output
/// history: with `y1` and `y2` side by side, 35% longer.
#[test]
fn a_csharp_total_is_no_neighbour_of_the_output_divided_from_it() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let reals = |name: &str| {
        let (func, enums) = common::load_indicator(name);
        let src = backends::csharp_stream::generate(&func, &enums, registry, helpers);
        let class = &src[src.find("   public sealed class ").expect("a handle")..];
        let class = &class[..class.find("Stream(").expect("its constructor")];
        class.lines().filter_map(|l| l.strip_prefix("      internal double ")).map(|l| l.trim_end_matches(';').to_string()).collect::<Vec<_>>()
    };
    for (name, want) in [
        ("sma", &["periodTotal", "apartOut = 0.0", "cur_outReal"][..]),
        ("rsi", &["prevValue", "kept", "prevGain", "prevLoss", "cur_outReal"]),
        ("ao", &["sumFast", "sumSlow", "cur_outReal"]),
        ("cumsum", &["total", "cur_outReal"]),
        ("dpo", &["periodTotal", "cur_outReal"]),
        ("trange", &["lag1_inClose", "apart = 0.0", "cur_outReal"]),
        ("er", &["lag1_inReal", "trailingValue", "apart = 0.0", "sumROC1", "cur_outReal"]),
        ("uniosc", &["y1", "c2", "y2", "c3", "diff1", "c1q", "peak", "x1", "x2", "cur_outReal"]),
    ] {
        assert_eq!(reals(name), want, "{name}");
    }
}

/// HotSpot puts the first integer in the gap behind the header, then the reals. Some
/// builds reorder fields of one size, which loses the gain and nothing else.
#[test]
fn a_java_lag_pair_keeps_what_a_bar_writes_together() {
    let want: [(&str, &[&str]); 3] = [
        ("efi", &["outRangeBegIdx", "emaBeta2", "emaK", "held", "cur_outReal", "prevClose", "backMA", "left"]),
        ("ema", &["outRangeBegIdx", "emaBeta2", "emaK", "held", "cur_outReal", "backMA", "left"]),
        (
            "zlema",
            &["outRangeBegIdx", "ringCap_trailingIdx", "emaBeta2", "emaK", "held", "cur_outReal", "backMA", "ringPos_trailingIdx", "left", "ring_trailingIdx_inReal"],
        ),
    ];
    assert_eq!(want.map(|w| w.0), LAG_PAIRS);
    let field = regex::Regex::new(r"(?m)^      private [\w\[\]]+ (\w+);$").unwrap();
    for (name, want) in want {
        let (func, enums) = common::load_indicator(name);
        let text = backends::java_stream::generate(&func, &enums, common::make_registry(), common::make_helpers());
        let fields: Vec<&str> = field.captures_iter(&text).map(|c| c.get(1).unwrap().as_str()).collect();
        assert_eq!(fields, want, "{name}");
    }
}

/// What a lag-pair handle stores at a period of 1, and the coefficient some leave
/// out, are right for one step alone. With another the handle is the ordinary one.
#[test]
fn only_the_ema_step_is_kept_as_a_pair() {
    let source = include_str!("../../../input/ema/ema.c");
    let source = &source[..source.find("/* PRAGMA TA_ALT=").unwrap()];
    let derived = "(1.0 - sp.emaBeta2 - sp.emaK)";
    let edits: [(&str, &str); 8] = [
        ("", ""),
        ("newMA = held + tempK;", "newMA = held + tempK;\n      if( newMA < 0.0 ) newMA = 0.0;"),
        ("int optInTimePeriod,", "int optInTimePeriod, int optInOther,"),
        ("tempReal = inReal[today++];\n      tempK", "tempReal = inReal[today++];\n      tempReal = tempReal * 2.0;\n      tempK"),
        ("newMA = held + tempK;", "newMA = held + tempK + 0.25 * emaBeta2;"),
        ("emaBackK = emaBackK - emaK;", "emaBackK = emaBeta * emaK;"),
        ("emaBackK = emaBackK - emaK;", "emaBackK = emaBackK - emaK;\n   emaBeta2 = emaBeta2 * 0.5;"),
        ("emaBackK = emaBackK - emaK;", "emaBackK = emaBackK - emaK;\n   if( emaBeta < 0.5 ) emaBeta2 = emaBeta2 * 0.5;"),
    ];
    for (from, to) in edits {
        assert!(source.contains(from), "{from}");
        let (mut func, enums) = common::load_indicator_with_source("ema", &if from.is_empty() { source.to_string() } else { source.replace(from, to) });
        func.streaming = true;
        if to.contains("optInOther") {
            let mut other = func.optional_inputs[0].clone();
            other.name = "optInOther".to_string();
            func.optional_inputs.push(other);
        }
        let (registry, helpers) = (common::make_registry(), common::make_helpers());
        let pair = [
            backends::c::generate(&func, &enums, registry, helpers).contains("prevMASlots["),
            backends::rust_lang::generate(&func, &enums, registry, helpers).contains("period_1: bool"),
            backends::go::generate(&func, &enums, registry, helpers).contains("sp.held, sp.backMA, sp.cur_outReal = "),
            backends::java_stream::generate(&func, &enums, registry, helpers).contains(derived),
            backends::csharp_stream::generate(&func, &enums, registry, helpers).contains("emaBeta2 = -0.0"),
        ];
        assert_eq!(pair, [from.is_empty(); 5], "{to}");
    }
}

/// Beside the ring's test the period's own would run on every bar; the values are the same.
#[test]
fn a_zlema_peek_tests_the_period_only_under_an_empty_ring() {
    let (func, enums) = common::load_indicator("zlema");
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let nested = regex::Regex::new(r"ringCap_trailingIdx == 0(?: \))?\s*\{\s*if[ (]+sp(?:->|\.)left < 0").unwrap();
    for (lang, text) in [
        ("c", backends::c::generate(&func, &enums, registry, helpers)),
        ("rust", backends::rust_lang::generate(&func, &enums, registry, helpers)),
        ("go", backends::go::generate(&func, &enums, registry, helpers)),
        ("java", backends::java_stream::generate(&func, &enums, registry, helpers)),
        ("csharp", backends::csharp_stream::generate(&func, &enums, registry, helpers)),
    ] {
        assert_eq!((nested.find_iter(&text).count(), text.matches("left < 0").count()), (1, 1), "{lang}");
    }
}

/// Dropping the arm for a period of 1 from `Peek` needs its output to be the bar.
#[test]
fn an_efi_with_its_own_period_1_output_keeps_that_arm() {
    let source = include_str!("../../../input/efi/efi.c");
    let source = &source[..source.find("/* PRAGMA TA_ALT=").unwrap()];
    let store = "outReal[outIdx] = force;";
    for (to, kept) in [(store, false), ("outReal[outIdx] = force * 2.0;", true), ("if( force < 0.0 ) force = 0.0; outReal[outIdx] = force;", true)] {
        assert!(source.contains(store));
        let (mut func, enums) = common::load_indicator_with_source("efi", &source.replacen(store, to, 1));
        func.streaming = true;
        let (registry, helpers) = (common::make_registry(), common::make_helpers());
        let c = backends::c::generate(&func, &enums, registry, helpers);
        let peek = &c[c.find("TA_RetCode TA_EFI_Peek(").expect("the peek")..];
        let arms = [
            peek[..peek.find("\n}").unwrap()].contains("left < 0"),
            backends::java_stream::generate(&func, &enums, registry, helpers).contains("if( sp.left < 0 ) {\n            double force;"),
            backends::csharp_stream::generate(&func, &enums, registry, helpers).contains("if( sp.left < 0 ) {\n            double force;"),
        ];
        assert_eq!(arms, [kept; 3], "{to}");
        // Java's test of the product stands in the arm this one leaves out.
        assert_eq!(backends::java_stream::generate(&func, &enums, registry, helpers).contains("efiRefuseBar("), !kept, "{to}");
    }
}

/// Go's SSF loses this in silence: it runs either way, and only a caller that
/// inlines it, or one Apple core, pays for the other form.
#[test]
fn the_go_ssf_stores_its_input_first_and_parts_its_two_outputs() {
    let (func, enums) = common::load_indicator("ssf");
    let text = backends::go::generate(&func, &enums, common::make_registry(), common::make_helpers());
    let update = &text[text.find(") Update(").expect("the step")..];
    assert!(update[..update.find("\n}\n").unwrap()].contains("\tsp.x1, inReal = inReal, float64(sp.c1h*(inReal+sp.x1))\n"));
    let fields = &text[text.find("type SSFStream struct {").expect("the handle")..];
    let at = |n: &str| fields.find(&format!("\n\t{n} ")).unwrap_or_else(|| panic!("no field {n}"));
    let order = ["y1", "c2", "c3", "y2"].map(at);
    assert!(order.is_sorted(), "the two outputs are neighbours again");
}

/// Read after the store, a coefficient that is the stored input itself is the next
/// bar's; one used twice would be declared twice.
#[test]
fn a_go_ssf_whose_coefficients_are_not_its_own_keeps_its_order() {
    let source = include_str!("../../../input/ssf/ssf.c");
    let step = "c2 * y1 + (c3 * y2 + c1h * (x0 + x1))";
    assert!(source.contains(step));
    for to in ["x1 * y1 + (c3 * y2 + c1h * (x0 + x1))", "c2 * y1 + (x1 * y2 + c1h * (x0 + x1))", "c2 * y1 + (c2 * y2 + c1h * (x0 + x1))"] {
        let (mut func, enums) = common::load_indicator_with_source("ssf", &source.replace(step, to));
        func.streaming = true;
        let text = backends::go::generate(&func, &enums, common::make_registry(), common::make_helpers());
        let update = &text[text.find(") Update(").expect("the step")..];
        assert!(update[..update.find("\n}\n").unwrap()].contains("\ty := math.FMA("), "{to}");
    }
}

/// A returned local that a later statement steps would not be what is stored.
#[test]
fn a_csharp_step_returns_a_copy_of_a_local_it_steps_later() {
    let source = include_str!("../../../input/ssf/ssf.c");
    let store = "outReal[outIdx] = y;";
    for (to, returned) in [(store, "return y;"), ("outReal[outIdx] = y; c1h = c1h + 0.0 * (y++);", "return cur_outReal;")] {
        let (mut func, enums) = common::load_indicator_with_source("ssf", &source.replace(store, to));
        func.streaming = true;
        let text = backends::csharp_stream::generate(&func, &enums, common::make_registry(), common::make_helpers());
        let step = &text[text.find(" SsfStepImpl( ").unwrap()..];
        assert!(step[..step.find("\n   }\n").unwrap()].ends_with(returned), "{to}");
    }
}

/// Both paths spell the bar the same, but the ordinary one steps what it is made of
/// first: `peek` needs the arm to answer a period of 1.
#[test]
fn an_ema_that_steps_what_its_bar_reads_keeps_its_period_1_arm() {
    let source = include_str!("../../../input/ema/ema.c");
    let source = &source[..source.find("/* PRAGMA TA_ALT=").unwrap()];
    let edit = |text: &str, from: &str, to: &str| {
        assert!(text.contains(from), "{from}");
        text.replace(from, to)
    };
    // As in efi.c, after the arm: an open at a period of 1 then stores the weights
    // that pass the bar through.
    let from = source.rfind("   emaBeta  = ((double)").expect("the coefficients");
    let last = "   emaBackK = emaBackK - emaK;\n";
    let weights = &source[from..from + source[from..].find(last).unwrap() + last.len()];
    let lagged = |ahead: &str| {
        let s = edit(source, "int i, today, outIdx, lookbackTotal;", "int i, today, outIdx, lookbackTotal; double lag, force;");
        let s = edit(
            &s,
            "while( today <= endIdx )\n         outReal[outIdx++] = inReal[today++];",
            "lag = 0.0;\n while( today <= endIdx )\n {\n force = inReal[today] - lag;\n lag = inReal[today];\n outReal[outIdx] = force;\n outIdx = outIdx + 1;\n today = today + 1;\n }",
        );
        let s = edit(&s, weights, "");
        let s = edit(&s, "   /* The first-bar seed", &format!("{weights}   /* The first-bar seed"));
        let s = edit(&s, "backMA = emaBeta * 0.0;", "backMA = emaBeta * 0.0;\n lag = 0.0;");
        edit(&s, "tempReal = inReal[today++];", &format!("{ahead}tempReal = inReal[today] - lag;\n lag = inReal[today];\n today = today + 1;"))
    };
    for (ahead, kept) in [("", false), ("lag = lag * 0.5;\n ", true)] {
        let (mut func, enums) = common::load_indicator_with_source("ema", &lagged(ahead));
        func.streaming = true;
        let c = backends::c::generate(&func, &enums, common::make_registry(), common::make_helpers());
        let peek = &c[c.find("TA_RetCode TA_EMA_Peek(").expect("the peek")..];
        assert_eq!(peek[..peek.find("\n}").unwrap()].contains("left < 0"), kept, "{ahead}");
    }
}

/// C#'s step returns what it stores, which a bar that stores nothing would not.
#[test]
#[should_panic(expected = "does not store cur_outReal at every bar")]
fn a_csharp_step_that_may_not_store_its_output_is_refused() {
    let source = include_str!("../../../input/ssf/ssf.c");
    let store = "outReal[outIdx] = y;";
    assert!(source.contains(store));
    let (mut func, enums) = common::load_indicator_with_source("ssf", &source.replace(store, "if( y > 100.0 ) outReal[outIdx] = y;"));
    func.streaming = true;
    backends::csharp_stream::generate(&func, &enums, common::make_registry(), common::make_helpers());
}

/// Whole aarch64 orders: a lead with every kind of separator, a composed state
/// whose nested handles separate nothing, and a run of constants.
fn order_pinned(name: &str) -> Option<&'static [&'static str]> {
    Some(match name {
        // The bar stores the ring's position and reads its last index with it.
        "beta" => &[
            "n", "cb_ret_x", "S_xx", "cb_ret_y", "S_xy", "ret_Idx", "maxIdx_ret", "S_x", "optInTimePeriod", "barsSinceReseed", "S_y", "_pad0",
            "last_price_x", "_pad1", "last_price_y", "_pad2", "shift_x", "_pad3", "shift_y", "_pad4", "leaving_xx", "_pad5",
            "leaving_yy", "_pad6", "S_yy", "_pad7", "cur_outReal",
        ],
        "kama" => &[
            "lag1_inReal", "ring_trailingIdx_inReal", "constMax", "constDiff", "optInTimePeriod", "nullRun", "sumROC1",
            "ringPos_trailingIdx", "ringCap_trailingIdx", "prevKAMA", "left", "beg_idx", "trailingValue", "_pad0", "cur_outReal",
        ],
        "kc" => &[
            "optInNbDev", "_pad0", "cur_outRealUpperBand", "cur_outRealMiddleBand", "cur_outRealLowerBand", "sub0", "sub1", "sub2",
        ],
        "t3" => &[
            "k", "one_minus_k", "c1", "c2", "c3", "c4", "left", "beg_idx", "e1", "optInTimePeriod", "e2", "_pad0", "e3", "_pad1", "e4",
            "_pad2", "e5", "_pad3", "e6", "_pad4", "cur_outReal",
        ],
        _ => return None,
    })
}

/// On aarch64 a Rust state whose reals the step treats in more than one way
/// declares them under `#[repr(C)]` in groups, a member between two groups:
/// its input copies first, then the reals the step never stores, then each
/// real it stores and reads alone, then the reals it only stores. Each gap
/// holds a buffer or `u64` the state declares, in their declared order, else two
/// integers, not both of them stored where others are left, else a pad once those
/// run out; integers close the struct.
#[test]
fn a_rust_state_keeps_every_carried_real_apart_on_aarch64() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let int = |t: &str| matches!(t, "u32" | "i32");
    let wide = |t: &str| t == "u64" || t.starts_with("Box<[");
    let (mut twins, mut singles, mut led, mut carried, mut constant_pairs, mut echo_pairs) = (0usize, 0usize, 0usize, 0usize, 0usize, 0usize);
    let (mut padded, mut exhausted, mut ints, mut ordered, mut pinned_orders) = (0usize, 0usize, 0usize, 0usize, 0usize);
    let (mut doubled, mut regrouped) = (0usize, 0usize);
    let (mut padded_literals, mut padded_scalars) = (0usize, 0usize);
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        let src = backends::rust_lang::generate(&func, &enums, registry, helpers);
        if !src.contains("Stream {\n") || LAG_PAIRS.contains(&name.as_str()) {
            continue;
        }
        let (stored, read) = rust_step_access(&src);
        let lead = c_members(&backends::c::generate(&func, &enums, registry, helpers)).map(|m| c_lead(&name, &m)).unwrap_or_default();
        let role = |m: &str, t: &str| {
            if lead.contains(m) {
                Role::Lead
            } else if t.starts_with("[f64;") || (stored.contains(m) && read.contains(m)) {
                Role::Carried
            } else if stored.contains(m) {
                Role::Echo
            } else {
                Role::Constant
            }
        };
        for (state, members) in rust_single_states(&src) {
            let roles: BTreeSet<Role> = members.iter().filter(|(_, t)| rust_real(t)).map(|(m, t)| role(m, t)).collect();
            let reals = members.iter().filter(|(_, t)| rust_real(t)).count();
            assert!(reals < 2 || (roles.len() == 1 && !roles.contains(&Role::Carried)), "{name}: {state} declares reals to keep apart for every target: {members:?}");
            singles += usize::from(reals > 0);
        }
        let Some((arm, other)) = rust_repr_c_members(&name, &src) else { continue };
        let other: Members = other.into_iter().filter(|(m, t)| !rust_gap(m, t)).collect();
        twins += 1;
        let head = format!("{AARCH64}#[repr(C)]\n#[derive(Debug, Clone)]\nstruct ");
        let state = rust_struct(&src[src.find(&head).expect("the aarch64 declaration") + head.len()..]).0;
        let declared: Vec<String> = arm.iter().filter(|(m, t)| rust_pad(m, t)).map(|(m, _)| m.clone()).collect();
        for (scalars, pads) in rust_literal_pads(&src, &state) {
            assert_eq!(pads, declared, "{name}: a literal of {state} with other pads than its aarch64 declaration");
            padded_literals += usize::from(!pads.is_empty());
            padded_scalars += usize::from(scalars && !pads.is_empty());
        }
        let first = rust_first_run(&arm);
        assert!(lead.is_empty() || first == lead, "{name}: the lead {lead:?} is not the first run {first:?}");
        led += usize::from(!lead.is_empty());
        let real = |i: usize| arm.get(i).filter(|(_, t)| rust_real(t)).map(|(m, t)| role(m, t));
        let may_touch = |a: Role, b: Role| a == b && a != Role::Carried;
        for i in 0..arm.len() {
            let Some(r) = real(i) else { continue };
            for n in [i.checked_sub(1).and_then(real), real(i + 1)].into_iter().flatten() {
                assert!(may_touch(r, n), "{name}: {} ({r:?}) beside a {n:?} real: {arm:?}", arm[i].0);
            }
            carried += usize::from(r == Role::Carried);
            if let Some(n) = real(i + 1) {
                constant_pairs += usize::from(n == Role::Constant);
                echo_pairs += usize::from(n == Role::Echo);
            }
        }
        let last = (0..arm.len()).rev().find(|&i| real(i).is_some()).expect("a real");
        let gaps: Vec<&[(String, String)]> = arm[..last].split(|(_, t)| rust_real(t)).filter(|g| !g.is_empty()).collect();
        for gap in &gaps {
            let holds = if gap.len() == 1 { int(&gap[0].1) || wide(&gap[0].1) } else { gap.len() == 2 && gap.iter().all(|(_, t)| int(t)) };
            assert!(holds, "{name}: {gap:?} keeps two reals apart: {arm:?}");
        }
        for (i, (m, t)) in arm.iter().enumerate() {
            if rust_pad(m, t) {
                let (a, b) = (real(i.wrapping_sub(1)), real(i + 1));
                assert!(a.zip(b).is_some_and(|(a, b)| !may_touch(a, b)), "{name}: {m} keeps apart nothing that may touch: {arm:?}");
            }
        }
        let pads = arm.iter().filter(|(m, t)| rust_pad(m, t)).count();
        let tail = &arm[last + 1..];
        let spare = tail.iter().any(|(_, t)| int(t) || wide(t));
        assert!(pads == 0 || !spare, "{name}: a pad where a member could stand: {arm:?}");
        let alone: Vec<&str> = gaps.iter().filter(|g| g.len() == 1 && int(&g[0].1)).map(|g| g[0].0.as_str()).collect();
        assert!(alone.len() < 2 || alone.iter().filter(|m| !stored.contains(**m)).count() == 0, "{name}: {alone:?} could share a gap: {arm:?}");
        for gap in gaps.iter().filter(|g| g.len() == 2) {
            let forced = pads == 0 && alone.iter().all(|m| stored.contains(*m));
            assert!(forced || !gap.iter().all(|(m, _)| stored.contains(m)), "{name}: a bar stores both of {gap:?}: {arm:?}");
        }
        padded += pads;
        exhausted += usize::from(pads > 0 && pads < gaps.len());
        let first_int = tail.iter().position(|(_, t)| int(t)).unwrap_or(tail.len());
        assert!(tail[first_int..].iter().all(|(_, t)| int(t)), "{name}: an integer before another member: {arm:?}");
        ints += usize::from(first_int < tail.len());
        doubled += gaps.iter().filter(|g| g.len() == 2).count();
        let bare = gaps.iter().filter(|g| int(&g[0].1)).count();
        assert!(tail.iter().all(|(_, t)| !int(t)) || gaps.iter().filter(|g| g.len() == 2).count() == bare, "{name}: a hole an integer could fill: {arm:?}");
        let at = |m: &str| other.iter().position(|(o, _)| o == m);
        let ranks: Vec<(Role, Option<usize>)> = (0..arm.len()).filter_map(|i| real(i).map(|r| (r, at(&arm[i].0)))).collect();
        let sorted = ranks.windows(2).all(|w| w[0].0 < w[1].0 || (w[0].0 == w[1].0 && (w[0].0 == Role::Constant || w[0] < w[1])));
        assert!(sorted, "{name}: reals out of role or declaration order: {arm:?}");
        let constants = |of: &[(String, String)]| -> Vec<String> {
            of.iter().filter(|(m, t)| rust_real(t) && role(m, t) == Role::Constant).map(|(m, _)| m.clone()).collect()
        };
        let want = rust_constants_by_recurrence(&src, &constants(&other));
        assert_eq!(constants(&arm), want, "{name}: the constants of one average apart");
        regrouped += usize::from(want != constants(&other));
        let sep_order: Vec<&str> = arm.iter().filter(|(m, t)| wide(t) && !rust_pad(m, t)).map(|(m, _)| m.as_str()).collect();
        let sep_declared: Vec<&str> = other.iter().filter(|(_, t)| wide(t)).map(|(m, _)| m.as_str()).collect();
        assert_eq!(sep_order, sep_declared, "{name}: aarch64 reorders its separators");
        ordered += usize::from(ranks.len() > 2);
        if !lead.is_empty() {
            let all: Vec<&str> = arm.iter().map(|(m, _)| m.as_str()).collect();
            pinned(&name, &lead, &all);
        }
        if let Some(want) = order_pinned(&name) {
            let order: Vec<&str> = arm.iter().map(|(m, _)| m.as_str()).collect();
            assert_eq!(order, want, "{name}");
            pinned_orders += 1;
        }
    }
    assert!(
        common::sweep_filtered()
            || (twins >= 150
                && singles >= 30
                && led >= 80
                && carried >= 300
                && constant_pairs >= 50
                && echo_pairs >= 25
                && padded >= 300
                && exhausted >= 20
                && ints >= 60
                && doubled >= 60
                && ordered >= 150
                && regrouped >= 8
                && pinned_orders == 4
                && padded_literals >= 1
                && padded_scalars >= 1),
        "{twins} aarch64 states, {singles} one-declaration states, {led} led, {carried} carried reals, {constant_pairs} \
         constant pairs, {echo_pairs} echo pairs, {padded} pads, {exhausted} states padding past their separators, {ints} \
         closing with an integer, {doubled} gaps with two, {ordered} ordered, {regrouped} with constants regrouped, {pinned_orders} orders pinned, {padded_literals} padded literals, \
         {padded_scalars} of them `scalars:`"
    );
}

/// x86 LLVM loads a factor both lanes of a pair take as 16 bytes, and two price
/// copies as one pair. Over a field the bar before stored alone, either load
/// waits for the store: behind a call, Rust CMO took 11.4 ns a bar for 2.8.
/// Nothing but time shows it.
#[test]
fn a_rust_state_that_decays_its_totals_keeps_each_price_copy_apart_on_x86() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    for (name, factor) in [("rsi", "kept"), ("cmo", "kept"), ("dosc", "kept"), ("dx", "kept"), ("adx", "kept"), ("plus_di", "kept"), ("tsi", "betaFirst")] {
        let (func, enums) = common::load_indicator(name);
        let src = backends::rust_lang::generate(&func, &enums, registry, helpers);
        let (stored, _) = rust_step_access(&src);
        let lead = c_members(&backends::c::generate(&func, &enums, registry, helpers)).map(|m| c_lead(name, &m)).unwrap_or_default();
        assert!(!lead.is_empty(), "{name}: no price copy");
        let (_, other) = rust_repr_c_members(name, &src).expect("a state per target");
        // rustc orders members by alignment first.
        let wide: Vec<&str> = other.iter().filter(|(_, t)| rust_real(t) || rust_gap("_gap", t)).map(|(m, _)| m.as_str()).collect();
        for (k, m) in wide.iter().enumerate().filter(|(_, m)| **m == factor || lead.contains(**m)) {
            assert!(wide.get(k + 1).is_some_and(|n| !stored.contains(*n)), "{name}: a bar stores what follows {m}: {wide:?}");
        }
    }
}

/// ARM64 loads a ring's position and its size as one pair. Filling a hole with
/// either costs CORREL, VAR and STDDEV 5 to 8% a bar.
#[test]
fn a_go_handle_keeps_a_position_beside_its_size() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let pairs = [("ringPos_", "ringCap_"), ("winPos_", "winCap_"), ("today", "xMask"), ("i", "xMask"), ("lastSlot", "slot_Idx"), ("nextEvent", "outRangeCount"), ("outRangeBegIdx", "outRangeCount")];
    let mut kept = 0usize;
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        let src = backends::go::generate(&func, &enums, registry, helpers);
        for fields in go_handles(&src) {
            let at = |f: &str| fields.iter().position(|(n, _)| n == f);
            for (k, (f, _)) in fields.iter().enumerate() {
                for (pos, size) in pairs {
                    let Some(other) = f.strip_prefix(pos).and_then(|rest| at(&format!("{size}{rest}"))) else { continue };
                    if pos == "i" && !src.contains("[sp.i&sp.xMask]") {
                        continue;
                    }
                    // With an event a bar reads the count beside that alone.
                    if pos == "outRangeBegIdx" && at("nextEvent").is_some() {
                        continue;
                    }
                    assert_eq!(k.abs_diff(other), 1, "{name}: {f} away from {}: {fields:?}", fields[other].0);
                    kept += 1;
                }
            }
        }
    }
    assert!(common::sweep_filtered() || kept >= 400, "{kept}");
}

/// Each hole costs 8 bytes, and in 26 handles an allocation class. The integer
/// that alone parts two reals leaves one on purpose.
#[test]
fn a_go_handle_leaves_no_hole_an_integer_could_fill() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let (mut handles, mut parting) = (0usize, 0usize);
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        for fields in go_handles(&backends::go::generate(&func, &enums, registry, helpers)) {
            let int = |k: Option<usize>| k.and_then(|k| fields.get(k)).is_some_and(|(_, t)| t == "int32");
            let real = |k: Option<usize>| k.and_then(|k| fields.get(k)).is_some_and(|(_, t)| go_real(t));
            let mut holes = 0;
            for k in (0..fields.len()).filter(|&k| int(Some(k)) && !int(k.checked_sub(1))) {
                let end = (k..).find(|&e| !int(Some(e))).expect("an end");
                let parts = real(k.checked_sub(1)) && real(Some(end));
                parting += usize::from(parts);
                holes += usize::from((end - k) % 2 == 1 && !(parts && end == k + 1));
            }
            assert!(holes < 2, "{name}: {fields:?}");
            let mut at = 0;
            for (k, (_, t)) in fields.iter().enumerate() {
                let bytes = match t.as_str() {
                    "int32" => 4,
                    "any" => 16,
                    _ if t.starts_with("[]") => 24,
                    _ => 8 * t.strip_prefix('[').and_then(|t| t.split_once(']')).map_or(1, |(n, _)| n.parse().unwrap()),
                };
                at = usize::next_multiple_of(at, bytes.min(8));
                let split = t.starts_with("[]") && at % 64 == 56;
                assert!(!(split && k > 1 && int(Some(k - 1)) && int(Some(k - 2))), "{name}: a slice over two cache lines: {fields:?}");
                at += bytes;
            }
            handles += 1;
        }
    }
    assert!(common::sweep_filtered() || (handles >= 250 && parting >= 175), "{handles} handles, {parting} integers part reals");
}

/// Go, C and Rust keep the same fields apart.
#[test]
fn every_backend_keeps_the_same_input_copies_apart() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let (mut compared, mut unread) = (0usize, 0usize);
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        let c = backends::c::generate(&func, &enums, registry, helpers);
        let Some(members) = c_members(&c).filter(|_| !LAG_PAIRS.contains(&name.as_str())) else { continue };
        let lead = c_lead(&name, &members);
        let go_src = backends::go::generate(&func, &enums, registry, helpers);
        let go = go_lead(&go_src);
        // Go's handle leaves out a copy no step reads.
        let held: BTreeSet<String> = lead.iter().filter(|f| go_src.contains(&format!("sp.{f}"))).cloned().collect();
        unread += lead.len() - held.len();
        let rust = rust_repr_c_members(&name, &backends::rust_lang::generate(&func, &enums, registry, helpers)).map(|(arm, _)| rust_first_run(&arm));
        // With no lead the first run is another group.
        let rust_agrees = rust.as_ref().map_or(lead.is_empty(), |first| lead.is_empty() || *first == lead);
        assert!(held == go && rust_agrees, "{name}: C {lead:?}, Go {go:?}, Rust {rust:?}");
        compared += usize::from(!lead.is_empty());
    }
    assert!(common::sweep_filtered() || (compared >= 80 && unread <= 2), "{compared} handles compared, {unread} copies no Go step reads");
}
