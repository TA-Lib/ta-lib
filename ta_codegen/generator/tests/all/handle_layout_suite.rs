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
    assert_eq!(src.matches(NOT_AARCH64).count(), 1, "{name}: not one non-aarch64 struct");
    let at = src.find(&other).unwrap_or_else(|| panic!("{name}: no non-aarch64 {state}"));
    let (other_state, others) = rust_struct(&src[at + other.len()..]);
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
    let mut same: Members = members.iter().filter(|(m, t)| !rust_pad(m, t)).cloned().collect();
    let mut sorted = others.clone();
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

/// `(stored, read)` field names over the step functions and `update` of `src`.
fn rust_step_access(src: &str) -> (BTreeSet<String>, BTreeSet<String>) {
    let head = regex::Regex::new(r"^(\s*)(?:pub(?:\(crate\))? )?fn (\w+)\(").unwrap();
    let field = r"\b(?:sp|self\.state(?:\.scalars)?)\.(\w+)";
    let store = regex::Regex::new(&format!(r"^\s*{field}(\[[^\]]*\])?\s*([-+*/%&|^]?)=\s")).unwrap();
    let mention = regex::Regex::new(field).unwrap();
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
        }
        k = end;
    }
    (stored, read)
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

/// Whole aarch64 orders: a lead with separators and pads, a composed state
/// whose nested handles separate nothing, and a run of constants.
fn order_pinned(name: &str) -> Option<&'static [&'static str]> {
    Some(match name {
        "kama" => &[
            "lag1_inReal", "nullRun", "constMax", "constDiff", "ringPos_trailingIdx", "sumROC1", "ringCap_trailingIdx", "prevKAMA",
            "ring_trailingIdx_inReal", "trailingValue", "_pad0", "cur_outReal", "optInTimePeriod",
        ],
        "kc" => &[
            "optInNbDev", "_pad0", "cur_outRealUpperBand", "cur_outRealMiddleBand", "cur_outRealLowerBand", "sub0", "sub1", "sub2",
        ],
        "t3" => &[
            "k", "one_minus_k", "c1", "c2", "c3", "c4", "_pad0", "e1", "_pad1", "e2", "_pad2", "e3", "_pad3", "e4", "_pad4", "e5",
            "_pad5", "e6", "_pad6", "cur_outReal", "optInTimePeriod",
        ],
        _ => return None,
    })
}

/// On aarch64 a Rust state whose reals the step treats in more than one way
/// declares them under `#[repr(C)]` in groups, a member between two groups:
/// its input copies first, then the reals the step never stores, then each
/// real it stores and reads alone, then the reals it only stores. Each gap
/// holds a `usize`, `u64` or `Vec` the state declares, in their declared
/// order, or a pad once those run out; `i32` members close the struct.
#[test]
fn a_rust_state_keeps_every_carried_real_apart_on_aarch64() {
    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let separator = |t: &str| matches!(t, "usize" | "u64") || t.starts_with("Vec<");
    let (mut twins, mut singles, mut led, mut carried, mut constant_pairs, mut echo_pairs) = (0usize, 0usize, 0usize, 0usize, 0usize, 0usize);
    let (mut padded, mut exhausted, mut ints, mut ordered, mut pinned_orders) = (0usize, 0usize, 0usize, 0usize, 0usize);
    let (mut padded_literals, mut padded_scalars) = (0usize, 0usize);
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        let src = backends::rust_lang::generate(&func, &enums, registry, helpers);
        if !src.contains("Stream {\n") {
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
        let gaps: Vec<usize> = (1..arm.len().saturating_sub(1)).filter(|&i| real(i).is_none() && real(i - 1).is_some() && real(i + 1).is_some()).collect();
        for (i, (m, t)) in arm.iter().enumerate() {
            if rust_pad(m, t) {
                let (a, b) = (real(i.wrapping_sub(1)), real(i + 1));
                assert!(a.zip(b).is_some_and(|(a, b)| !may_touch(a, b)), "{name}: {m} keeps apart nothing that may touch: {arm:?}");
            }
            assert!(!gaps.contains(&i) || separator(t), "{name}: {m}: {t} keeps two reals apart: {arm:?}");
        }
        let pads = arm.iter().filter(|(m, t)| rust_pad(m, t)).count();
        let seps: Vec<usize> = (0..arm.len()).filter(|&i| separator(&arm[i].1) && !rust_pad(&arm[i].0, &arm[i].1)).collect();
        assert!(pads == 0 || seps.iter().all(|i| gaps.contains(i)), "{name}: a pad where a member could stand: {arm:?}");
        padded += pads;
        exhausted += usize::from(pads > 0 && !seps.is_empty());
        let first_int = arm.iter().position(|(_, t)| t == "i32").unwrap_or(arm.len());
        assert!(arm[first_int..].iter().all(|(_, t)| t == "i32"), "{name}: an i32 before another member: {arm:?}");
        ints += usize::from(first_int > 0 && first_int < arm.len());
        let at = |m: &str| other.iter().position(|(o, _)| o == m);
        let ranks: Vec<(Role, Option<usize>)> = (0..arm.len()).filter_map(|i| real(i).map(|r| (r, at(&arm[i].0)))).collect();
        assert!(ranks.windows(2).all(|w| w[0] < w[1]), "{name}: reals out of role or declaration order: {arm:?}");
        let sep_order: Vec<&str> = arm.iter().filter(|(m, t)| separator(t) && !rust_pad(m, t)).map(|(m, _)| m.as_str()).collect();
        let sep_declared: Vec<&str> = other.iter().filter(|(_, t)| separator(t)).map(|(m, _)| m.as_str()).collect();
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
                && ints >= 100
                && ordered >= 150
                && pinned_orders == 3
                && padded_literals >= 1
                && padded_scalars >= 1),
        "{twins} aarch64 states, {singles} one-declaration states, {led} led, {carried} carried reals, {constant_pairs} \
         constant pairs, {echo_pairs} echo pairs, {padded} pads, {exhausted} states padding past their separators, {ints} \
         closing with an i32, {ordered} ordered, {pinned_orders} orders pinned, {padded_literals} padded literals, \
         {padded_scalars} of them `scalars:`"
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
        let rust = rust_repr_c_members(&name, &backends::rust_lang::generate(&func, &enums, registry, helpers)).map(|(arm, _)| rust_first_run(&arm));
        // With no lead the first run is another group.
        let rust_agrees = rust.as_ref().map_or(lead.is_empty(), |first| lead.is_empty() || *first == lead);
        assert!(lead == go && rust_agrees, "{name}: C {lead:?}, Go {go:?}, Rust {rust:?}");
        compared += usize::from(!lead.is_empty());
    }
    assert!(common::sweep_filtered() || compared >= 80, "only {compared} handles compared");
}
