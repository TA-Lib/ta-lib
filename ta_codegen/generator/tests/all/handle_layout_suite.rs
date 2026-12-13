//! A stream handle's input copies, declared apart from its other reals.

use crate::common;
use std::collections::BTreeSet;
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
    let counts = at("outRangeBegIdx");
    assert_eq!(at("outRangeCount"), counts + 1, "{name}: {members:?}");
    assert!(members[..counts].iter().all(|(_, d)| *d), "{name}: a member ahead of the range head is not a double: {members:?}");
    members[..counts].iter().map(|(m, _)| m.clone()).collect()
}

const AARCH64: &str = "#[cfg(target_arch = \"aarch64\")]\n";
const NOT_AARCH64: &str = "#[cfg(not(target_arch = \"aarch64\"))]\n";

/// The name and `(name, type)` of each member, in order, of the struct
/// declared at the start of `decl`.
fn rust_struct(decl: &str) -> (String, Vec<(String, String)>) {
    let body = &decl[..decl.find("\n}\n").expect("a closing brace")];
    let name = body.lines().next().and_then(|l| l.strip_suffix(" {")).expect("struct <name> {");
    let members =
        body.lines().skip(1).filter_map(|l| l.trim().strip_suffix(',')?.split_once(": ")).map(|(n, t)| (n.to_string(), t.to_string()));
    (name.to_string(), members.collect())
}

/// `(name, type)` of each member of the aarch64 `#[repr(C)]` stream struct, in
/// order, after checking that the declaration for other targets holds the
/// same members but `_pad`.
fn rust_repr_c_members(name: &str, src: &str) -> Option<Vec<(String, String)>> {
    let head = format!("{AARCH64}#[repr(C)]\n#[derive(Debug, Clone)]\nstruct ");
    let Some(at) = src.find(&head) else {
        assert!(!src.contains("aarch64"), "{name}: a target_arch split without a #[repr(C)] struct");
        return None;
    };
    assert_eq!(src.matches("#[repr(C)]").count(), 1, "{name}: more than one #[repr(C)]");
    let (state, members) = rust_struct(&src[at + head.len()..]);
    let other = format!("{NOT_AARCH64}#[derive(Debug, Clone)]\nstruct ");
    assert_eq!(src.matches(NOT_AARCH64).count(), 1, "{name}: not one non-aarch64 struct");
    let at = src.find(&other).unwrap_or_else(|| panic!("{name}: no non-aarch64 {state}"));
    let (other_state, mut others) = rust_struct(&src[at + other.len()..]);
    assert_eq!(other_state, state, "{name}");
    if name == "kama" {
        // rustc keeps declaration order among members of one alignment, so this order is the x86-64 layout.
        let order: Vec<&str> = others.iter().map(|(m, _)| m.as_str()).collect();
        let want = [
            "optInTimePeriod", "constMax", "constDiff", "sumROC1", "prevKAMA", "nullRun", "trailingValue", "lag1_inReal",
            "ringPos_trailingIdx", "ringCap_trailingIdx", "ring_trailingIdx_inReal", "cur_outReal",
        ];
        assert_eq!(order, want, "{name}: member order off aarch64");
    }
    let mut same: Vec<(String, String)> = members.iter().filter(|(m, _)| m != "_pad").cloned().collect();
    same.sort();
    others.sort();
    assert_eq!(same, others, "{name}: the two declarations of {state} differ in members");
    Some(members)
}

fn rust_real(ty: &str) -> bool {
    ty == "f64" || ty.starts_with("[f64;")
}

/// The leading reals, and whether the member after them is not a real.
fn rust_lead(members: &[(String, String)]) -> (BTreeSet<String>, bool) {
    let n = members.iter().take_while(|(_, t)| t == "f64").count();
    (members[..n].iter().map(|(m, _)| m.clone()).collect(), members.get(n).is_some_and(|(_, t)| !rust_real(t)))
}

/// The fields `<N>Stream` declares between `core` and the range counts,
/// which close a handle with none.
fn go_lead(name: &str, src: &str) -> BTreeSet<String> {
    let Some(at) = src.find("Stream struct {\n") else { return BTreeSet::new() };
    let fields: Vec<&str> = src[at..].lines().skip(1).take_while(|l| *l != "}").filter_map(|l| l.split_whitespace().next()).collect();
    let counts = fields.iter().position(|f| *f == "outRangeBegIdx").unwrap_or_else(|| panic!("{name}: {fields:?}"));
    if counts + 2 == fields.len() {
        return BTreeSet::new();
    }
    fields[1..counts].iter().map(|f| (*f).to_string()).collect()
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
        "sma" | "cdlengulfing" | "plus_dm" => lead.is_empty(),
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
        let Some(members) = c_members(&src) else { continue };
        let lead = c_lead(&name, &members);
        led += usize::from(!lead.is_empty());
        let all: Vec<&str> = members.iter().map(|(m, _)| m.as_str()).collect();
        pinned(&name, &lead, &all);
    }
    assert!(common::sweep_filtered() || led >= 80, "only {led} C handles lead with their input copies");
}

/// Whole orders after the lead members: an order that puts two computed
/// reals side by side here passes every other check in this file.
fn rest_pinned(name: &str) -> Option<&'static [&'static str]> {
    Some(match name {
        "kama" => &[
            "ring_trailingIdx_inReal", "constMax", "constDiff", "sumROC1", "prevKAMA", "nullRun", "trailingValue",
            "ringPos_trailingIdx", "ringCap_trailingIdx", "cur_outReal", "optInTimePeriod",
        ],
        "er" => &[
            "ring_trailingIdx_inReal", "nullRun", "sumROC1", "trailingValue", "ringPos_trailingIdx", "ringCap_trailingIdx",
            "cur_outReal", "optInTimePeriod",
        ],
        "emv" => &[
            "cb_rawBuffer", "optInVolumeDivisor", "periodTotal", "rawBuffer_Idx", "maxIdx_rawBuffer", "cur_outReal",
            "optInTimePeriod",
        ],
        "wad" => &["_pad", "sum", "cur_outReal"],
        _ => return None,
    })
}

/// On aarch64 the Rust state declares its input copies first under
/// `#[repr(C)]`, the others in rustc's own order behind them, and `_pad`
/// between only where that order starts with a real; a state without any
/// keeps rustc's layout.
#[test]
fn a_rust_state_declares_its_input_copies_first_and_apart() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let (mut led, mut padded, mut ordered) = (0usize, 0usize, 0usize);
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        let src = backends::rust_lang::generate(&func, &enums, registry, helpers);
        if !src.contains("Stream {\n") {
            continue;
        }
        let members = rust_repr_c_members(&name, &src).unwrap_or_default();
        let (lead, apart) = rust_lead(&members);
        assert!(members.is_empty() || (!lead.is_empty() && apart), "{name}: {members:?}");
        led += usize::from(!lead.is_empty());
        let pads = members.iter().filter(|(m, _)| m == "_pad").count();
        let at = members.iter().position(|(m, _)| m == "_pad");
        let needed = at.is_some_and(|p| p == lead.len() && members.get(p + 1).is_some_and(|(_, t)| rust_real(t)));
        assert!(pads == 0 || (pads == 1 && needed), "{name}: {members:?}");
        padded += pads;
        let rest: Vec<&str> = members[lead.len()..].iter().map(|(m, _)| m.as_str()).collect();
        if let Some(want) = rest_pinned(&name) {
            assert_eq!(rest, want, "{name}");
            ordered += 1;
        }
        let all: Vec<&str> = members.iter().map(|(m, _)| m.as_str()).collect();
        pinned(&name, &lead, &all);
    }
    assert!(
        common::sweep_filtered() || (led >= 80 && padded >= 20 && ordered == 4),
        "{led} Rust states lead with their input copies, {padded} padded, {ordered} orders pinned"
    );
}

/// Go, C and Rust keep the same fields apart.
#[test]
fn every_backend_keeps_the_same_input_copies_apart() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let mut compared = 0usize;
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        let c = backends::c::generate(&func, &enums, registry, helpers);
        let Some(members) = c_members(&c) else { continue };
        let lead = c_lead(&name, &members);
        let go = go_lead(&name, &backends::go::generate(&func, &enums, registry, helpers));
        let rust = rust_repr_c_members(&name, &backends::rust_lang::generate(&func, &enums, registry, helpers))
            .map(|m| rust_lead(&m).0)
            .unwrap_or_default();
        assert!(lead == go && lead == rust, "{name}: C {lead:?}, Go {go:?}, Rust {rust:?}");
        compared += usize::from(!lead.is_empty());
    }
    assert!(common::sweep_filtered() || compared >= 80, "only {compared} handles compared");
}
