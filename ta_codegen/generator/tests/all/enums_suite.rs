//! C#/Rust enum emission, the enum-domain gate, bitwise operators (#157),
//! and the negative-cast-to-signed-local rule (#160). Split out of the
//! former `backend_suite.rs`.

use crate::common;

use common::{
    discover_indicators, generate_all, load_enums, load_indicator, load_indicator_with_source,
    make_helpers, make_registry,
};
use std::path::Path;
use ta_codegen_lib::backends;
use ta_codegen_lib::helper_registry::HelperRegistry;
use ta_codegen_lib::registry::Lang;

// C# enums (M1). These assert on EMITTED CONTENT, not merely that the emitter
// ran: a test that only checks "generate() did not panic" is the shape that has
// passed vacuously in this repo before.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Rust enum (#179). Same standard as the C# one below: assert on EMITTED
// CONTENT. Everything here is frozen public API the moment the crate publishes,
// and until now none of it was asserted anywhere.
// ---------------------------------------------------------------------------

/// The four enums the Rust crate takes from a template rather than from
/// `enums.yaml`. The attribute has no effect inside the crate and is invisible
/// at run time, so its loss compiles and passes everywhere while breaking every
/// downstream `match` the day a member is appended.
#[test]
fn rust_template_enums_are_non_exhaustive() {
    let src = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("templates/rust/types.rs"),
    )
    .expect("templates/rust/types.rs");
    let lines: Vec<&str> = src.lines().collect();
    for name in ["RetCode", "FuncUnstId", "RangeType", "CandleSettingType"] {
        let decl = format!("pub enum {name} {{");
        let at = lines
            .iter()
            .position(|l| l.trim_end() == decl)
            .unwrap_or_else(|| panic!("`{decl}` not found in the template"));
        let marked = lines[..at]
            .iter()
            .rev()
            .take_while(|l| l.starts_with("#[") || l.starts_with("///"))
            .any(|l| l.trim_end() == "#[non_exhaustive]");
        assert!(marked, "{name} lost #[non_exhaustive]");
    }
}

/// `NAME: 3,` members of a TS `export const <name> = Object.freeze({ ... } as const);` block,
/// comment lines skipped; a member without a number panics.
fn ts_const_members(text: &str, name: &str) -> Vec<(String, i64)> {
    let open = format!("export const {name} = Object.freeze({{");
    let at = text.find(&open).unwrap_or_else(|| panic!("no `{open}`"));
    let rest = &text[at + open.len()..];
    let body = &rest[..rest.find("} as const);").expect("the block closes")];
    body.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("/*") && !l.starts_with('*'))
        .map(|l| {
            let (n, v) = l.trim_end_matches(',').split_once(": ").unwrap_or_else(|| panic!("TS {name}: `{l}`"));
            assert!(n.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_'), "TS {name}: `{n}`");
            (n.to_string(), v.trim().parse::<i64>().unwrap_or_else(|_| panic!("TS {name}.{n}: `{v}` is not a number")))
        })
        .collect()
}

/// `RangeType` and `CandleSettingType` are in no YAML: C's header and each port
/// carry a copy written by hand. Nothing on the PR gate compares a Java or C#
/// candlestick value with C's, and no library reads the number of a Rust
/// `CandleSettingType` member at all, so a renumbered member is seen here or by
/// a nightly at best.
#[test]
fn every_backend_candle_enum_member_carries_c_s_number() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let read = |rel: &str| std::fs::read_to_string(root.join(rel)).expect(rel);
    let block = |text: &str, open: &str, close: &str| -> String {
        let at = text.find(open).unwrap_or_else(|| panic!("no `{open}`"));
        let rest = &text[at + open.len()..];
        rest[..rest.find(close).unwrap_or_else(|| panic!("no `{close}` after `{open}`"))].to_string()
    };
    let screaming = |pascal: &str| {
        let mut out = String::new();
        for (i, ch) in pascal.chars().enumerate() {
            if ch.is_ascii_uppercase() && i > 0 {
                out.push('_');
            }
            out.push(ch.to_ascii_uppercase());
        }
        out
    };
    // `Name = 3,` lines of a block, comments and attributes skipped.
    let numbered = |text: &str| -> Vec<(String, i64)> {
        text.lines()
            .filter_map(|l| {
                let l = l.trim().trim_end_matches(',');
                let (name, value) = l.split_once('=')?;
                let name = name.trim();
                let value = value.split("/*").next().unwrap().trim().trim_end_matches(',');
                (!name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
                    .then(|| (name.to_string(), value.parse::<i64>().expect("a number")))
            })
            .collect()
    };

    let header = read("include/ta_defs.h");
    for (c_typedef, c_prefix, name, java_file, floor) in [
        ("} TA_RangeType;", "TA_RangeType_", "RangeType", "RangeType.java", 3),
        ("} TA_CandleSettingType;", "TA_", "CandleSettingType", "CandleSettingType.java", 12),
    ] {
        let upto = &header[..header.find(c_typedef).expect(c_typedef)];
        let c_enum = &upto[upto.rfind("typedef enum").expect("typedef enum")..];
        let c: std::collections::HashMap<String, i64> = numbered(c_enum)
            .into_iter()
            .map(|(n, v)| (screaming(n.strip_prefix(c_prefix).expect("the C prefix")), v))
            .collect();
        assert_eq!(c.len(), floor, "parsed {} members of C's {name}", c.len());

        let mut members: Vec<(&str, String, i64)> = Vec::new();
        let rust = read("ta_codegen/generator/templates/rust/types.rs");
        for (n, v) in numbered(&block(&rust, &format!("pub enum {name} {{"), "\n}")) {
            members.push(("Rust", screaming(&n), v));
        }
        let csharp = read(&format!("ta_codegen/output/csharp/library/{name}.cs"));
        for (n, v) in numbered(&block(&csharp, &format!("public enum {name}"), "\n}")) {
            members.push(("C#", screaming(&n), v));
        }
        // Java's number is the ordinal: the position in the declaration.
        let mut java = read(&format!(
            "ta_codegen/output/java/library/src/main/java/io/github/talib/{java_file}"
        ));
        while let Some(at) = java.find("/*") {
            let end = java[at..].find("*/").expect("the comment closes") + at + 2;
            java.replace_range(at..end, "");
        }
        let constants = block(&java, &format!("public enum {name}"), "}");
        let constants = constants.split('{').nth(1).expect("the enum body");
        for (ordinal, n) in constants
            .split(',')
            .map(|t| t.trim().trim_end_matches(';').trim())
            .filter(|t| !t.is_empty())
            .enumerate()
        {
            assert!(
                n.chars().all(|c| c.is_ascii_uppercase() || c == '_'),
                "Java {name}: `{n}` is not a bare constant"
            );
            members.push(("Java", n.to_string(), ordinal as i64));
        }

        let ts = read("ta_codegen/output/ts/library/src/runtime/core.ts");
        for (n, v) in ts_const_members(&ts, name) {
            members.push(("TS", n, v));
        }

        for backend in ["Rust", "C#", "Java", "TS"] {
            let n = members.iter().filter(|m| m.0 == backend).count();
            assert_eq!(n, floor, "parsed {n} {backend} {name} members");
        }
        for (backend, member, value) in &members {
            assert_eq!(
                c.get(member),
                Some(value),
                "{backend} {name} {member} = {value} is not C's number"
            );
        }
    }
}

#[test]
fn rust_matype_emits_every_yaml_variant_and_its_frozen_shape() {
    let enums = load_enums();
    let src = backends::rust_enums::render_matype(&enums);
    let ma = enums.get("MAType").expect("MAType in enums.yaml");

    for v in &ma.variants {
        let decl = format!("    {} = {},", v.name, v.value);
        assert!(
            src.contains(&decl),
            "Rust MAType is missing `{decl}` -- a dropped variant reorders the \
             optInMAType ABI:\n{src}"
        );
        // The conversion must accept every member, or a value that is legal at
        // the C ABI would be rejected by the Rust one.
        let arm = format!("            {} => Self::{},", v.value, v.name);
        assert!(
            src.contains(&arm),
            "TryFrom<i32> is missing `{arm}`:\n{src}"
        );
    }

    // An EXTRA emitted member fails too.
    let emitted = src
        .lines()
        .filter(|l| l.starts_with("    ") && l.contains(" = ") && l.trim_end().ends_with(','))
        .count();
    assert_eq!(emitted, ma.variants.len(), "emitted {emitted} members");

    // `#[non_exhaustive]` is what lets a member be appended without breaking
    // every downstream `match`; dropping it is a silent semver break.
    assert!(src.contains("#[non_exhaustive]"), "MAType lost #[non_exhaustive]");

    // No `#[repr]`: the crate has no FFI, so the layout is unobservable and the
    // explicit discriminants carry the ABI. Adding one would freeze a size we
    // deliberately did not promise.
    assert!(
        !src.contains("#[repr("),
        "MAType gained a #[repr]; the crate has no FFI to justify one:\n{src}"
    );

    // The sentinel arm is load-bearing: the abstract tier stores the bound int
    // verbatim as C's does, so TA_INTEGER_DEFAULT must still select the
    // parameter's declared default rather than being rejected (#162).
    assert!(
        src.contains("i32::MIN => Self::DEFAULT,"),
        "TryFrom lost the TA_INTEGER_DEFAULT arm; Rust would drop out of the \
         choice-list sentinel contract:\n{src}"
    );
    assert!(
        src.contains("_ => return Err(RetCode::BadParam),"),
        "TryFrom lost its reject arm -- out-of-domain values would not be \
         rejected by the library:\n{src}"
    );
}

// ---------------------------------------------------------------------------
// The enum domain gate. A choice-list parameter declares no `range:`, so before
// this the prologue emitted only the default substitution and each body decided
// for itself what an out-of-domain value meant -- which is how TA_MA_Lookback
// answered 0 for parameters TA_MA rejects. Both tiers now reject from one
// emitter with two failure literals, the construction that already made integer
// ranges immune. Asserted on emitted content, per this file's standard.
// ---------------------------------------------------------------------------

#[test]
fn enum_param_gets_a_domain_gate_in_both_tiers() {
    let enums = load_enums();
    let (func, _) = load_indicator("ma");
    let registry = make_registry();
    let helpers = make_helpers();

    // The gate names the generated limit constants rather than the numbers of
    // the day -- that is the whole point of them, so assert the spelling the
    // enum surface declares and never a literal.
    let ma = enums.get("MAType").expect("MAType");
    let (c_min, c_max) =
        backends::common::enum_limit_names_of(ma, Lang::C).expect("C declares MAType limits");

    let c = backends::c::generate(&func, &enums, registry, helpers);
    let gate = format!("(int)optInMAType < {c_min} || (int)optInMAType > {c_max}");
    // Both tiers: the lookback fails with -1, the guarded call with TA_BAD_PARAM.
    assert!(
        c.contains(&format!("{gate} )\n      return -1;")),
        "C lookback lost the enum domain gate:\n{c}"
    );
    assert!(
        c.contains(&format!("{gate} )\n      return TA_BAD_PARAM;")),
        "C guarded call lost the enum domain gate:\n{c}"
    );

    let (cs_min, cs_max) = backends::common::enum_limit_names_of(ma, Lang::CSharp)
        .expect("C# declares MAType limits");
    let cs = backends::csharp::generate(&func, &enums, registry, helpers);
    assert!(
        cs.contains(&format!("(int)optInMAType < {cs_min} || (int)optInMAType > {cs_max}")),
        "C# lost the enum domain gate:\n{cs}"
    );

    let (ts_min, ts_max) =
        backends::common::enum_limit_names_of(ma, Lang::Ts).expect("TS declares MAType limits");
    let ts = backends::ts::generate(&func, &enums, registry, helpers);
    let ts_gate = format!("optInMAType < {ts_min} || optInMAType > {ts_max}) {{");
    assert!(ts.contains(&format!("{ts_gate}\n    return -1;")), "TS lookback lost the enum domain gate:\n{ts}");
    assert!(
        ts.contains(&format!("{ts_gate}\n    return RetCode.BAD_PARAM;")),
        "TS body lost the enum domain gate:\n{ts}"
    );

    // And no tier carries the bound as a number any more: a reintroduced literal
    // is a value that has to be re-edited in every prologue when a member is
    // appended, which is the defect the constants exist to remove.
    let hi = ma.variants.iter().map(|v| v.value).max().expect("members");
    for (lang, src) in [("C", &c), ("C#", &cs), ("TS", &ts)] {
        assert!(
            !src.contains(&format!("optInMAType > {hi}")),
            "{lang} spelled the MAType bound as a literal again:\n{src}"
        );
    }
}

#[test]
fn the_enum_limit_macros_are_declared_next_to_the_enum() {
    // The declaration is where the number now lives, so it is what has to be
    // derived. A synthetic enum that ends somewhere other than MAType's 11 is
    // what separates a derived bound from a hard-coded one.
    use ta_codegen_lib::ir::{EnumDef, EnumVariant};
    let tri = EnumDef {
        name: "Tri".to_string(),
        c_prefix: "TA_Tri_".to_string(),
        members_are_function_names: false,
        variants: (0..3)
            .map(|v| EnumVariant {
                name: format!("V{v}"),
                c_name: format!("TA_Tri_V{v}"),
                value: v,
                reserved: false,
            })
            .collect(),
    };

    let c = backends::ta_defs::render_enum_limits(&tri, "TA_Tri");
    assert!(
        c.contains("#define TA_TRI_MIN 0") && c.contains("#define TA_TRI_MAX 2"),
        "the C limit macros must span the members and take the enum's own \
         c_prefix, upper-cased:\n{c}"
    );

    // C# reaches the same numbers through the shipped enum file. Swap MAType's
    // members for the synthetic three so a hard-coded 11 could not pass.
    let (func, _) = load_indicator("ma");
    let mut enums = load_enums();
    let ma = enums.get_mut("MAType").expect("MAType");
    ma.variants.truncate(3);
    let cs = backends::csharp_enums::render_matype(std::slice::from_ref(&func), &enums);
    assert!(
        cs.contains("public const int Min = 0;") && cs.contains("public const int Max = 2;"),
        "the C# limit companion must span the members:\n{cs}"
    );
    assert!(
        cs.contains("internal static class MATypes"),
        "the C# limits must live in an internal companion, or a consumer build bakes them in:\n{cs}"
    );
}

#[test]
fn an_enum_no_parameter_is_typed_with_gets_no_limits() {
    // FuncUnstId's pinned ALL = 65535 sits outside its member span, so limits
    // derived from the members would describe a domain its API does not have.
    // Nothing is typed with it, so nothing emits them -- assert that rule holds
    // rather than that FuncUnstId in particular is spelled out somewhere.
    let enums = load_enums();
    let (func, _) = load_indicator("ma");
    let param_enums = backends::common::param_enum_names(std::slice::from_ref(&func));
    assert!(param_enums.contains("MAType"), "MA takes an optInMAType");
    assert!(
        !param_enums.contains("FuncUnstId"),
        "no optional parameter is typed with FuncUnstId"
    );

    let cs = backends::csharp_enums::render_funcunstid(&enums);
    assert!(
        !cs.contains("Min =") && !cs.contains("Max ="),
        "FuncUnstId gained value limits its ALL wildcard falls outside of:\n{cs}"
    );
}

#[test]
fn the_gate_bound_follows_the_member_set() {
    // The bound is derived, never spelled. Asserting it against MAType's own max
    // cannot show that -- a hard-coded 11 and a derived one read identically
    // while the enum happens to end at 11. So span it against a synthetic enum
    // that ends somewhere else.
    use ta_codegen_lib::ir::{EnumDef, EnumVariant, OptInput, ParamType};
    // (What the prologue now emits is the constant's NAME; the number it
    // resolves to is asserted at the declaration, above.)
    let mut enums = load_enums();
    enums.insert(
        "Tri".to_string(),
        EnumDef {
            name: "Tri".to_string(),
            c_prefix: "TA_Tri_".to_string(),
            members_are_function_names: false,
            variants: (0..3)
                .map(|v| EnumVariant {
                    name: format!("V{v}"),
                    c_name: format!("TA_Tri_V{v}"),
                    value: v,
                    reserved: false,
                })
                .collect(),
        },
    );
    let opt = OptInput {
        name: "optInTri".to_string(),
        param_type: ParamType::Enum("Tri".to_string()),
        display_name: None,
        hint: None,
        range: None,
        default: Some(0.0),
        suggested: None,
        flags: Vec::new(),
        precision: None,
    };
    assert_eq!(
        backends::common::enum_value_bounds_of(enums.get("Tri").expect("Tri")),
        Some((0, 2)),
        "the domain must span the members, not a hard-coded bound"
    );
    assert_eq!(
        backends::common::int_bound_exprs(&opt, &enums, Lang::C),
        Some(("TA_TRI_MIN".to_string(), "TA_TRI_MAX".to_string())),
        "the prologue must name the enum's own limit macros, not MAType's"
    );
}

#[test]
fn a_declared_range_still_wins_over_the_member_span() {
    // The precedence branch in `int_bound_exprs`: an `enum:` parameter that DID
    // declare a range must keep it, or a narrower intent would be silently
    // widened to the whole enum. A declared range is per-parameter, so it stays
    // a literal -- the limit constants describe the TYPE's domain, which is not
    // the same thing. Nothing in the shipped input exercises this.
    use ta_codegen_lib::ir::{OptInput, ParamType};
    let enums = load_enums();
    let opt = OptInput {
        name: "optInMAType".to_string(),
        param_type: ParamType::Enum("MAType".to_string()),
        display_name: None,
        hint: None,
        range: Some((0.0, 2.0)),
        default: Some(0.0),
        suggested: None,
        flags: Vec::new(),
        precision: None,
    };
    assert_eq!(
        backends::common::int_bound_exprs(&opt, &enums, Lang::C),
        Some(("0".to_string(), "2".to_string())),
        "a declared range must win over the member span"
    );
}

#[test]
fn csharp_matype_emits_every_yaml_variant_with_its_value() {
    let enums = load_enums();
    let (func, _) = load_indicator("ma");
    let src = backends::csharp_enums::render_matype(std::slice::from_ref(&func), &enums);
    let ma = enums.get("MAType").expect("MAType in enums.yaml");

    for v in &ma.variants {
        let decl = format!("    {} = {},", v.name, v.value);
        assert!(
            src.contains(&decl),
            "MAType.cs is missing `{decl}` -- a variant silently dropped from the \
             emitted enum reorders the optInMAType ABI:\n{src}"
        );
    }
    // Count the members, so an EXTRA emitted variant fails too. Match the
    // member shape specifically -- the BSD header has comma-terminated prose.
    let emitted = src
        .lines()
        .filter(|l| l.starts_with("    ") && l.contains(" = ") && l.trim_end().ends_with(','))
        .count();
    assert_eq!(
        emitted,
        ma.variants.len(),
        "MAType.cs emitted {emitted} members for {} YAML variants",
        ma.variants.len()
    );
}

/// Rust's `FuncUnstId` is a template whose member names `generate` checks
/// against `enums.yaml`, not their numbers: the wildcard's is pinned here.
#[test]
fn rust_funcunstid_pins_the_all_sentinel() {
    let src = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("templates/rust/types.rs"),
    )
    .expect("templates/rust/types.rs");
    let at = src.find("pub enum FuncUnstId {").expect("FuncUnstId");
    let body = &src[at..at + src[at..].find("\n}").expect("the enum closes")];
    assert!(body.contains("    ALL = 65535,"), "FuncUnstId must pin `ALL = 65535`");
    assert_eq!(
        body.matches(" = ").count(),
        1,
        "only the wildcard carries a number; every other member takes its position"
    );
}

/// A member that names a function is spelled as the function in every backend;
/// any other member takes the backend's own case, declared and referenced alike.
#[test]
fn enum_members_keep_function_names_and_otherwise_take_each_backend_s_case() {
    let enums = load_enums();
    let ma = &enums["MAType"];
    let fu = &enums["FuncUnstId"];
    let ev = &enums["EMAVariation"];
    for (lang, sma, ht, seed, path) in [
        (Lang::C, "TA_MAType_SMA", "TA_FUNC_UNST_HT_DCPERIOD", "TA_EMAVariation_FIRST_BAR_SEED", "TA_EMAVariation_FIRST_BAR_SEED"),
        (Lang::Rust, "SMA", "HT_DCPERIOD", "FirstBarSeed", "EMAVariation::FirstBarSeed"),
        (Lang::CSharp, "SMA", "HT_DCPERIOD", "FirstBarSeed", "EMAVariation.FirstBarSeed"),
        (Lang::Go, "SMA", "HT_DCPERIOD", "FirstBarSeed", "EMAVariationFirstBarSeed"),
        (Lang::Java, "SMA", "HT_DCPERIOD", "FIRST_BAR_SEED", "EMAVariation.FIRST_BAR_SEED"),
        (Lang::Ts, "SMA", "HT_DCPERIOD", "FIRST_BAR_SEED", "EMAVariation.FIRST_BAR_SEED"),
    ] {
        assert_eq!(ma.member_ident("SMA", lang), sma, "{lang:?}");
        assert_eq!(fu.member_ident("HT_DCPERIOD", lang), ht, "{lang:?}");
        assert_eq!(ev.member_ident("FIRST_BAR_SEED", lang), seed, "{lang:?}");
        assert_eq!(ev.member_path("FIRST_BAR_SEED", lang), path, "{lang:?}");
    }

    let rust = backends::rust_enums::render_ema_variation(&enums);
    assert!(rust.contains("    SmaSeed = 0,") && rust.contains("0 => Self::SmaSeed,"), "{rust}");
    assert!(!rust.contains("non_camel_case_types"), "{rust}");
    assert!(backends::rust_enums::render_matype(&enums).contains("    TRIMA = 5,"));
    let go = backends::go_enums::render(&[], &enums);
    assert!(go.contains("\tEMAVariationFirstBarSeed EMAVariation = 1\n"), "{go}");
    assert!(go.contains("\tMATypeSMA "), "{go}");
}

#[test]
fn csharp_funcunstid_pins_the_all_sentinel_and_the_count() {
    let enums = load_enums();
    let src = backends::csharp_enums::render_funcunstid(&enums);
    let fu = enums.get("FuncUnstId").expect("FuncUnstId in enums.yaml");

    // The ABI pin. C pins TA_FUNC_UNST_ALL at 65535; a renumber here silently
    // repoints every caller's set_unstable_period and nothing else catches it.
    assert!(
        src.contains("ALL = 65535,"),
        "FuncUnstId.cs must pin `ALL = 65535`:\n{src}"
    );
    assert!(
        src.contains(&format!("public const int Count = {};", fu.variants.len())),
        "FuncUnstIds.Count must equal the {} function ids (and must NOT be an \
         enum member -- that would make it an id):\n{src}",
        fu.variants.len()
    );
    for v in &fu.variants {
        let decl = format!("    {} = {},", v.name, v.value);
        assert!(
            src.contains(&decl),
            "FuncUnstId.cs is missing `{decl}`:\n{src}"
        );
    }
    assert!(
        src.contains("internal static class FuncUnstIds"),
        "a public const Count would be baked into consumer IL at their build:\n{src}"
    );
    // Count must not silently include the All sentinel.
    assert!(
        !src.contains(&format!("public const int Count = {};", fu.variants.len() + 1)),
        "Count must exclude the All sentinel"
    );
}

#[test]
fn csharp_resolve_call_agrees_with_the_emitted_method_names() {
    // If Registry::name_of and the emitter's method naming disagree, every
    // cross-indicator call targets a method that does not exist -- and that will
    // not surface until the backend emits bodies, as a wall of CS0103.
    let registry = make_registry();
    let enums = load_enums();
    let helpers = make_helpers();

    for name in discover_indicators() {
        let (func, _) = load_indicator(&name);
        let bare = registry.resolve_call(&name, ta_codegen_lib::registry::Lang::CSharp);
        let lookback = registry.resolve_call(
            &format!("{name}_lookback"),
            ta_codegen_lib::registry::Lang::CSharp,
        );
        assert!(
            !bare.ends_with("Unguarded"),
            "{name}: bare cross-indicator call must resolve to the guarded \
             entry point, got {bare}"
        );
        // The resolved name is the YAML `name:` folded to C#'s convention,
        // and the suffix rides on it without a separator.
        let folded = backends::common::pascal_words(&func.name);
        assert_eq!(bare, folded, "{name}: C# base must be the folded YAML name");
        assert_eq!(
            lookback,
            format!("{folded}Lookback"),
            "{name}: lookback and guarded names disagree on the base"
        );
        // What the resolver promises must be what the emitter actually writes —
        // the literal a caller in another indicator will be compiled against.
        // Since #236 step 5 the bare name is the PUBLIC overload -- the only tier
        // left that carries it -- which is what a cross-call has bound since
        // step 3 put the callee's argument checks on the composed path.
        let src = backends::csharp::generate(&func, &enums, registry, helpers);
        assert!(
            src.contains(&format!("OutRange {bare}(")),
            "{name}: emitter never defines the `{bare}` the resolver hands out"
        );
        assert!(
            src.contains(&format!("public int {lookback}(")),
            "{name}: emitter never defines the `{lookback}` the resolver hands out"
        );
    }
}

/// The TypeScript key rule on the names the design spells out: `optIn` and
/// `in` dropped, an acronym one word, `out` kept and the type word dropped
/// when other words follow.
#[test]
fn ts_keys_follow_the_naming_rule() {
    use backends::ts::{input_param_name, output_key, param_key};
    for (c, key) in [
        ("optInTimePeriod", "timePeriod"),
        ("optInMAType", "maType"),
        ("optInFastMAType", "fastMaType"),
        ("optInNbDevUp", "nbDevUp"),
        ("optInSlowK_MAType", "slowKMaType"),
        ("optInROCMAType", "rocMaType"),
        ("optInROC1Period", "roc1Period"),
        ("optInTimePeriod1", "timePeriod1"),
    ] {
        assert_eq!(param_key(c), key, "{c}");
    }
    for (c, key) in [
        ("outMACDSignal", "outMacdSignal"),
        ("outRealUpperBand", "outUpperBand"),
        ("outRealShort", "outShort"),
        ("outPlusVI", "outPlusVi"),
        ("outWT1", "outWt1"),
        ("outHAOpen", "outHaOpen"),
        ("outMAMA", "outMama"),
        ("outReal", "outReal"),
        ("outInteger", "outInteger"),
    ] {
        assert_eq!(output_key(c), key, "{c}");
    }
    for (c, name) in [("inReal", "real"), ("inReal0", "real0"), ("inPeriods", "periods")] {
        assert_eq!(input_param_name(c), name, "{c}");
    }
    let mut keys = 0usize;
    for name in discover_indicators() {
        let (func, _) = load_indicator(&name);
        backends::ts::assert_unique_keys(&func);
        keys += func.optional_inputs.len() + func.outputs.len();
    }
    assert!(common::sweep_filtered() || keys > 500, "only {keys} keys checked unique");
}

#[test]
fn ts_resolve_call_agrees_with_the_emitted_function_names() {
    // A cross-call imports `<symbol>` from `./<module>.ts`; a resolver and an
    // emitter that disagree fail only at tsc, as a missing export.
    let registry = make_registry();
    let enums = load_enums();
    let helpers = make_helpers();
    for name in discover_indicators() {
        let (func, _) = load_indicator(&name);
        let names = backends::ts::ts_names(&func.name);
        assert_eq!(registry.resolve_call(&name, Lang::Ts), names.positional, "{name}");
        assert_eq!(registry.resolve_call(&format!("{name}_lookback"), Lang::Ts), names.lookback_positional, "{name}");
        let src = backends::ts::generate(&func, &enums, registry, helpers);
        for sym in [
            &names.public,
            &names.positional,
            &names.lookback,
            &names.lookback_positional,
            &names.display_shift,
            &names.display_shift_positional,
            &names.body,
        ] {
            assert!(src.contains(&format!("export function {sym}(")), "{name}: no `{sym}` exported");
        }
        for ty in [&names.options_type, &names.result_type] {
            assert!(src.contains(&format!("export interface {ty} {{")), "{name}: no `{ty}` exported");
        }
        let mut barrel = backends::ts::public_exports(&func);
        barrel.sort();
        let mut want = vec![names.public.clone(), names.lookback.clone(), names.display_shift.clone()];
        if func.streaming {
            for sym in [
                &names.open,
                &names.open_positional,
                &names.open_and_fill,
                &names.open_and_fill_positional,
                &names.open_internal,
            ] {
                assert!(src.contains(&format!("export function {sym}(")), "{name}: no `{sym}` exported");
            }
            let seam = format!("export function {}(", names.open_and_fill_internal);
            assert_eq!(
                src.contains(&seam),
                ta_codegen_lib::streaming::emits_open_and_fill_internal(&func, registry),
                "{name}: the anchored fill seam exists exactly where the shared predicate says"
            );
            assert!(src.contains(&format!("export class {} {{", names.stream_class)), "{name}: no stream class");
            want.extend([names.open.clone(), names.open_and_fill.clone(), names.stream_class.clone()]);
            if func.outputs.len() > 1 {
                assert!(src.contains(&format!("export class {} {{", names.out_class)), "{name}: no out class");
                want.push(names.out_class.clone());
            }
        }
        want.sort();
        assert_eq!(barrel, want, "{name}: the barrel must list the public names and no @internal one");
        assert_eq!(
            backends::ts::public_type_exports(&func),
            vec![names.options_type.clone(), names.result_type.clone()],
            "{name}: the barrel's types"
        );
    }
}

/// WAVETREND alone divides by how far a price stands from its average, so it alone
/// holds the average there, and only where nothing fuses.
#[test]
fn ts_never_fuses_and_only_wavetrend_holds_its_average() {
    let registry = make_registry();
    let helpers = make_helpers();
    let mut held = Vec::new();
    for name in discover_indicators() {
        let (func, enums) = load_indicator(&name);
        let src = backends::ts::generate(&func, &enums, registry, helpers);
        assert!(!src.contains("fma(") && !src.contains("/fma"), "{name}: TS fuses");
        if src.contains("if (ap !== esa) {") {
            held.push(name);
        }
    }
    assert_eq!(held, ["wavetrend"].into_iter().filter(|n| common::swept(n)).collect::<Vec<_>>());
    let (func, enums) = load_indicator("wavetrend");
    assert!(!backends::c::generate(&func, &enums, registry, helpers).contains("ap != esa"));
}

/// A step from two bars back rounds differently, so it may reach no backend that
/// fuses, and TypeScript and the WASM engine have to take it together.
#[test]
fn only_ts_and_wasm_step_several_averages_from_two_bars_back() {
    let registry = make_registry();
    let helpers = make_helpers();
    let (mut ts, mut wasm) = (Vec::new(), Vec::new());
    let steps = |src: &str| {
        src.split(|c: char| !c.is_alphanumeric() && c != '_')
            .filter_map(|word| word.strip_suffix("Held"))
            .any(|avg| !avg.is_empty() && src.contains(&format!("{avg}Back")) && src.contains(&format!("{avg}New")))
    };
    for name in discover_indicators() {
        let (func, enums) = load_indicator(&name);
        let batch = backends::ts::generate(&func, &enums, registry, helpers);
        if steps(&batch) {
            ts.push(name.clone());
        }
        let rust = backends::rust_lang::generate(&func, &enums, registry, helpers);
        if steps(&rust) {
            assert!(rust.contains("#[cfg(ta_lib_npm)]"), "{name}: the crate steps from two bars back");
            wasm.push(name.clone());
        }
        let c = backends::c::generate(&func, &enums, registry, helpers);
        assert!(!steps(&c), "{name}: C steps from two bars back");
    }
    assert_eq!(ts, wasm);
    let listed = ["apo", "cvi", "dema", "ppo", "pvo", "tema", "trix"];
    assert_eq!(ts, listed.into_iter().filter(|n| common::swept(n)).collect::<Vec<_>>());
}

/// Issue #156: the runtime FMA dispatch trio (public dispatcher +
/// `#[target_feature(enable = "fma")]` clone + `#[inline(always)]` `_impl`)
/// must be emitted for exactly the functions whose rendered body fuses — this
/// is the exact-set half of the pair `fma_suite.rs` also lists — and never
/// elsewhere.
/// Guards both directions: the dispatch silently going dark, and accidental
/// dispatch of unfused functions.
#[test]
fn rust_fma_dispatch_fires_for_exactly_the_fusing_functions() {
    let fusing = backends::fma::FUSING_INVENTORY;
    let registry = make_registry();
    let helpers = make_helpers();
    let mut dispatched: Vec<String> = Vec::new();
    let mut checked = 0usize;
    for name in discover_indicators() {
        let (mut func, enums) = load_indicator(&name);
        // The engine's own body repeats the trio behind its `cfg`.
        for a in &mut func.alternates {
            a.claims.retain(|c| c.lang != ta_codegen_lib::ir::LangClaim::Wasm);
        }
        func.alternates.retain(|a| !a.claims.is_empty());
        let out = backends::rust_lang::generate(&func, &enums, registry, helpers);
        checked += 1;
        if out.contains("ta_lib_dispatch::dispatch_fma!") {
            // Every dispatcher must come with exactly one clone: the
            // dispatch-call count and target_feature-attribute count match.
            let calls = out.matches("ta_lib_dispatch::dispatch_fma!").count();
            let clones = out.matches("#[target_feature(enable = \"fma\")]").count();
            assert_eq!(calls, clones, "{name}: dispatcher/clone count mismatch");
            // The batch variant must carry its clone. Dispatch sits on the
            // C-shaped `_Impl` entry point, which is where the fused body
            // lives; the public `Result`-returning wrapper only forwards. (A
            // future private-delegating fused function would trip the
            // dispatcher/clone balance above on purpose.)
            assert!(
                out.contains(&format!(
                    "fn {}_impl_fma(",
                    backends::common::snake_words(&func.name)
                )),
                "{name}: guarded variant lost its FMA clone"
            );
            // The fused sites live on in the renamed portable arm. Named
            // `_scalar(`, not `_impl(`: the numerics tier is itself `<n>_impl`,
            // so the looser needle is satisfied by the dispatcher alone and
            // cannot fail.
            assert!(
                out.contains(&format!(
                    "fn {}_impl_scalar(",
                    backends::common::snake_words(&func.name)
                )) && out.contains("fmadd!("),
                "{name}: dispatch emitted but trio structure incomplete"
            );
            dispatched.push(name);
        } else {
            assert!(
                !out.contains("fmadd!("),
                "{name}: fused body without a dispatch trio"
            );
        }
    }
    dispatched.sort();
    assert_eq!(
        dispatched,
        fusing.iter().copied().filter(|n| common::swept(n)).collect::<Vec<_>>(),
        "FMA dispatch inventory drifted"
    );
    assert!(
        common::sweep_filtered() || checked >= 200,
        "expected the whole corpus, checked {checked}"
    );
}

// ---------------------------------------------------------------------------
// Bitwise operators (issue #157): every C bitwise form renders correctly in
// all four backends. C/Java/C# spell `~` as `~`; Rust spells it `!` and needs
// explicit `!= 0` for C's int-truthiness conditions. C's grouping must survive
// Rust's different precedence (`&`/`^`/`|` bind tighter than `==` in Rust).
// ---------------------------------------------------------------------------

#[test]
fn bitwise_operators_render_in_all_backends() {
    let source = r#"
int max_lookback( int optInTimePeriod )
{
   return (optInTimePeriod-1);
}

TA_RetCode max( int    startIdx,
                int    endIdx,
                const double inReal[],
                int    optInTimePeriod,
                int   *outBegIdx,
                int   *outNBElement,
                double outReal[] )
{
   int outIdx, i, mask, neg;

   mask = (optInTimePeriod ^ 3) & ~1;
   mask |= 2;
   mask &= 15;
   mask ^= 1;
   mask <<= 1;
   mask >>= 1;
   mask = ((mask | 4) << 1) >> 1;
   mask = (mask << 2) + 1;
   neg = ~optInTimePeriod;
   if( (mask & 1) == 9999 )
      return TA_INTERNAL_ERROR;
   if( mask & 16 )
      return TA_INTERNAL_ERROR;
   if( (mask & 1) && (neg < 0) )
      return TA_BAD_PARAM;
   if( !(mask & 1) )
      return TA_INTERNAL_ERROR;
   while( mask & 1024 )
      mask = mask & ~1024;
   i = (mask & 2) ? 1 : 0;
   if( i == 9999 )
      return TA_INTERNAL_ERROR;
   outIdx = 0;
   for( i=startIdx; i <= endIdx; i++ )
      outReal[outIdx++] = inReal[i];
   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("max", source);
    let out = generate_all(&func, &enums);

    for needle in [
        "mask = (optInTimePeriod ^ 3) & ~1;",
        "mask |= 2;",
        "mask &= 15;",
        "mask ^= 1;",
        "mask <<= 1;",
        "mask >>= 1;",
        "mask = (mask | 4) << 1 >> 1;",
        "mask = (mask << 2) + 1;",
        "neg = ~optInTimePeriod;",
        "if( (mask & 1) == 9999 )",
        "if( mask & 16 )",
        "if( mask & 1 && neg < 0 )",
        "if( !(mask & 1) )",
        "while( mask & 1024 )",
        "i = (mask & 2) ? 1 : 0;",
    ] {
        assert!(out.c.contains(needle), "C output missing `{needle}`:\n{}", out.c);
    }

    for needle in [
        "mask = (optInTimePeriod ^ 3) & ~1;",
        "mask |= 2;",
        "mask &= 15;",
        "mask ^= 1;",
        "mask <<= 1;",
        "mask >>= 1;",
        "(mask & 1) == 9999",
        "(mask & 16) != 0",
        "(mask & 1) != 0 && neg < 0",
        "((mask & 1) == 0)",
        "while( (mask & 1024) != 0 )",
        "((mask & 2) != 0) ? 1 : 0",
    ] {
        assert!(out.java.contains(needle), "Java output missing `{needle}`:\n{}", out.java);
    }

    for needle in [
        "& !1",
        "mask |= 2;",
        "mask &= 15;",
        "mask ^= 1;",
        "mask <<= 1;",
        "mask >>= 1;",
        "mask & 1 == 9999",
        "(mask & 16) != 0",
        "(mask << 2) + 1",           // Rust shifts bind looser than + : parens required
        "let mut neg: i32",          // ~x can be negative: var must be signed
        "(mask & 1) != 0 && neg < 0",
        "(mask & 1) == 0",
        "while (mask & 1024) != 0 {",
        "if (mask & 2) != 0 {",
    ] {
        assert!(out.rust.contains(needle), "Rust output missing `{needle}`:\n{}", out.rust);
    }

    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let cs = backends::csharp::generate(&func, &enums, registry, &helpers);
    for needle in [
        "& ~1;",
        "(mask & 1) == 9999",
        "(mask & 16) != 0",
        "(mask & 1) != 0 && neg < 0",
        "((mask & 1) == 0)",
        "while( (mask & 1024) != 0 )",
        "((mask & 2) != 0) ? 1 : 0",
    ] {
        assert!(cs.contains(needle), "C# output missing `{needle}`:\n{cs}");
    }

    // JS bit operators are int32, as C's `int` ones are, so they render as written.
    let ts = backends::ts::generate(&func, &enums, registry, &helpers);
    for needle in [
        "mask = (optInTimePeriod ^ 3) & ~1;",
        "mask |= 2;",
        "mask &= 15;",
        "mask ^= 1;",
        "mask <<= 1;",
        "mask >>= 1;",
        "mask = (mask | 4) << 1 >> 1;",
        "neg = ~optInTimePeriod;",
        "if ((mask & 1) === 9999) {",
        "if ((mask & 16) !== 0) {",
        "if ((mask & 1) !== 0 && neg < 0) {",
        "if (!((mask & 1) !== 0)) {",
        "while ((mask & 1024) !== 0) {",
        "i = +((mask & 2) !== 0);",
    ] {
        assert!(ts.contains(needle), "TS output missing `{needle}`:\n{ts}");
    }
}

// ---------------------------------------------------------------------------
// Issue #160: a C `(int)` cast of a possibly-negative double must land in a
// SIGNED Rust local (the default f64→usize cast saturates negatives to 0).
// MAVP's period clamp is the shipped case; synth2 in input_synth/ is the
// end-to-end gate. This pins the rendering so a classifier regression is a
// test failure, not a silent semantic drift.
// ---------------------------------------------------------------------------

#[test]
fn rust_negative_capable_cast_gets_signed_local() {
    let (func, enums) = load_indicator("mavp");
    let out = generate_all(&func, &enums);
    for needle in [
        "let mut tempInt: i32",             // cast-fed local is signed
        // The clamp runs in the real domain, so the narrowing sees only values
        // inside [min, max]; a NaN fails the first comparison and takes the minimum.
        "tempPeriod = if tempPeriod > minPeriodReal { tempPeriod } else { minPeriodReal };",
        "tempInt = tempPeriod as i32;",
        // The running extremes compare signed and convert each arm.
        "minUsed = if tempInt < (minUsed as i32) { tempInt as usize } else { minUsed };",
    ] {
        assert!(out.rust.contains(needle), "MAVP Rust missing `{needle}`:\n{}", out.rust);
    }
    // sqrt-fed locals stay usize (provably non-negative allowlist): HMA's
    // sqrtPeriod = (int)(sqrt(...)) is the shipped case.
    let (hma, enums2) = load_indicator("hma");
    let hma_out = generate_all(&hma, &enums2);
    assert!(
        hma_out.rust.contains("let mut sqrtPeriod: usize"),
        "HMA sqrtPeriod must stay usize (allowlist regression):\n{}",
        hma_out.rust
    );
}

// Index-domain values must never narrow to i32: every runtime gate feeds
// <= 100k bars, so an i32-narrowed endIdx misbehaves only at >= 2^31 inputs —
// structurally invisible to value comparison. Pin it textually instead (the
// exact regression the #160 review caught in MAVP's dual-role temp).
#[test]
fn rust_index_domain_never_narrows_to_i32() {
    for name in discover_indicators() {
        let (func, enums) = load_indicator(&name);
        let out = generate_all(&func, &enums);
        for needle in ["(endIdx) as i32", "(startIdx) as i32", "endIdx as i32", "startIdx as i32"] {
            assert!(
                !out.rust.contains(needle),
                "{name}: generated Rust narrows an index-domain value (`{needle}`)"
            );
        }
        // The needles above are the bare forms; an arithmetic expression
        // narrows just as badly and matches none of them. A broader "any line
        // with `as i32` mentioning the range" rule is wrong — MAVP's
        // `(inPeriods[startIdx + i]) as i32` casts an i32 array element and
        // only uses the range as a subscript — so pin the arithmetic forms.
        for op in ['+', '-', '*'] {
            for needle in [
                format!("startIdx {op} "),
                format!("endIdx {op} "),
            ] {
                for line in out.rust.lines().filter(|l| l.contains("as i32")) {
                    assert!(
                        !(line.contains(&needle) && !line.contains('[')),
                        "{name}: generated Rust narrows an index-domain expression to i32: {line}"
                    );
                }
            }
        }
    }
}

#[test]
fn java_funcunstid_count_is_not_public() {
    let java = std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../output/java/library/src/main/java/io/github/talib/FuncUnstId.java"),
    )
    .expect("FuncUnstId.java");
    assert!(
        java.contains("\tstatic final int COUNT = ") && !java.contains("public static final int COUNT"),
        "a public COUNT is a constant javac copies into callers, stale after a jar upgrade:\n{java}"
    );
}

/// C's `TA_RetCode` holds every number; a backend declares only the codes it
/// uses, each with C's number.
#[test]
fn every_backend_retcode_member_carries_c_s_number() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let read = |rel: &str| std::fs::read_to_string(root.join(rel)).expect(rel);
    let block = |text: &str, open: &str, close: &str| -> String {
        let at = text.find(open).unwrap_or_else(|| panic!("no `{open}`"));
        let rest = &text[at + open.len()..];
        rest[..rest.find(close).unwrap_or_else(|| panic!("no `{close}` after `{open}`"))].to_string()
    };
    let screaming = |pascal: &str| {
        let mut out = String::new();
        for (i, ch) in pascal.chars().enumerate() {
            if ch.is_ascii_uppercase() && i > 0 {
                out.push('_');
            }
            out.push(ch.to_ascii_uppercase());
        }
        out
    };
    let number = |v: &str| {
        let v = v.trim();
        v.strip_prefix("0x")
            .map_or_else(|| v.parse::<i64>(), |h| i64::from_str_radix(h, 16))
            .unwrap_or_else(|_| panic!("not a number: {v}"))
    };

    let mut c = std::collections::HashMap::new();
    let c_text = read("include/ta_defs.h");
    let c_enum = &c_text[..c_text.find("} TA_RetCode;").expect("TA_RetCode")];
    let c_enum = &c_enum[c_enum.rfind("typedef enum").expect("typedef enum")..];
    for line in c_enum.lines() {
        if let Some((name, rest)) = line.trim().strip_prefix("TA_").and_then(|l| l.split_once('=')) {
            let value = rest.split([',', '/']).next().unwrap();
            c.insert(name.trim().to_string(), number(value));
        }
    }
    assert!(c.len() >= 17, "parsed only {} TA_RetCode members", c.len());

    fn member(line: &str) -> Option<(&str, &str)> {
        let line = line.trim().trim_end_matches(',');
        if !line.is_empty() && line.chars().all(|ch| ch.is_ascii_alphanumeric()) {
            panic!("RetCode {line} has no explicit value");
        }
        let (name, value) = line.split_once(" = ")?;
        name.chars().all(|ch| ch.is_ascii_alphanumeric()).then_some((name, value))
    }
    // (backend, member name as C spells it, value)
    let mut members: Vec<(&str, String, i64)> = Vec::new();
    let rust = read("ta_codegen/generator/templates/rust/types.rs");
    for (name, value) in block(&rust, "pub enum RetCode {", "\n}").lines().filter_map(member) {
        members.push(("Rust", screaming(name), number(value)));
    }
    let csharp = read("ta_codegen/output/csharp/library/RetCode.cs");
    for (name, value) in block(&csharp, "public enum RetCode", "\n}").lines().filter_map(member) {
        members.push(("C#", screaming(name), number(value)));
    }
    let java = read("ta_codegen/output/java/library/src/main/java/io/github/talib/RetCode.java");
    for line in block(&java, "public enum RetCode", ");").lines() {
        let line = line.trim().trim_end_matches(',').trim_end_matches(')');
        if let Some((name, value)) = line.split_once('(') {
            if name.chars().all(|ch| ch.is_ascii_uppercase() || ch == '_') {
                members.push(("Java", name.to_string(), number(value)));
            }
        }
    }
    let ts = read("ta_codegen/output/ts/library/src/runtime/errors.ts");
    for (name, value) in ts_const_members(&ts, "RetCode") {
        members.push(("TS", name, value));
    }
    for (backend, floor) in [("Rust", 11), ("C#", 10), ("Java", 11), ("TS", 11)] {
        let n = members.iter().filter(|m| m.0 == backend).count();
        assert!(n >= floor, "parsed only {n} {backend} RetCode members");
    }
    for (backend, name, value) in &members {
        assert_eq!(
            c.get(name),
            Some(value),
            "{backend} RetCode {name} = {value} is not C's TA_{name}"
        );
    }
}

// ---------------------------------------------------------------------------

/// A common key C answers and a managed backend rejects fails on no platform's
/// values: only a caller probing that key in that language sees it. A backend's
/// own key answered elsewhere is the same defect the other way round.
#[test]
fn runtime_info_keys_are_c_s() {
    use std::collections::BTreeSet;
    use ta_codegen_lib::backends::runtime_info::{self as ri, Scope, KEYS};
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/ta_common/ta_global.c");
    let global = std::fs::read_to_string(&path).expect("ta_global.c");
    let (_, rest) = global
        .split_once("TA_RetCode TA_GetRuntimeInfo(")
        .expect("ta_global.c defines TA_GetRuntimeInfo");
    let body = &rest[..rest.find("\n}\n").expect("the function closes")];
    let in_c: BTreeSet<&str> = body
        .split("strcmp( key, \"")
        .skip(1)
        .map(|s| s.split('"').next().expect("a closing quote"))
        .collect();
    let common: BTreeSet<&str> = ri::common().collect();
    assert!(common.len() < KEYS.len(), "no backend-specific key: the scope split below checks nothing");
    assert_eq!(body.matches("strcmp(").count(), in_c.len(), "a key compare this test cannot read");
    assert_eq!(in_c, common, "the keys TA_GetRuntimeInfo answers in C are not the common keys");

    // Each rendering answers exactly the keys its backend owns: every quoted key
    // it names, against the declaration.
    let named = |text: &str, quote: char| -> BTreeSet<&'static str> {
        KEYS.iter().map(|k| k.name).filter(|k| text.contains(&format!("{quote}{k}{quote}"))).collect()
    };
    let ts_keys: BTreeSet<&str> = KEYS
        .iter()
        .filter(|k| matches!(k.scope, Scope::Common | Scope::TypeScript { .. }))
        .map(|k| k.name)
        .collect();
    assert_eq!(named(&ri::rust_fn(), '"'), common, "Rust's get_runtime_info");
    assert_eq!(named(&ri::java_class(), '"'), common, "Java's RuntimeInfo");
    assert_eq!(named(&ri::csharp_class("TALib.Metadata"), '"'), common, "C#'s RuntimeInfo");
    let ts = ri::ts_fn();
    assert_eq!(named(&ts, '\''), ts_keys, "TypeScript's getRuntimeInfo");
    for k in KEYS {
        if let Scope::TypeScript { answer, .. } = k.scope {
            assert!(
                ts.contains(&format!("case '{}':\n      return {answer};", k.name)),
                "TypeScript's getRuntimeInfo does not answer {} with its own expression",
                k.name
            );
        }
    }
    let header = ri::regtest_header();
    for k in KEYS {
        let backend = if k.scope == Scope::Common { "" } else { "ts" };
        assert!(
            header.contains(&format!("{{ \"{}\", \"{backend}\", ", k.name)),
            "ta_runtime_info_keys.h does not give {} to backend \"{backend}\"",
            k.name
        );
    }

    let page = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../website/src/spec/abstract/README.md");
    let page = std::fs::read_to_string(&page).expect("the spec's abstract page");
    let (_, section) = page.split_once("{#runtime-info}").expect("the page has #runtime-info");
    let section = &section[..section.find("\n## ").expect("a section follows")];
    let rows: Vec<(&str, &str)> = section
        .lines()
        .filter(|l| l.starts_with('|') && !l.starts_with("|---") && !l.starts_with("| Key"))
        .map(|l| {
            let cell = l.split('|').nth(1).expect("a first cell").trim();
            let key = cell
                .strip_prefix('`')
                .and_then(|c| c.strip_suffix('`'))
                .unwrap_or_else(|| panic!("a row whose first cell is not one `key`: {l}"));
            (key, l)
        })
        .collect();
    let in_spec: BTreeSet<&str> = rows.iter().map(|(k, _)| *k).collect();
    let ours: BTreeSet<&str> = KEYS.iter().map(|k| k.name).collect();
    assert_eq!(in_spec, ours, "the spec's run-time information table does not list the keys");
    for (key, row) in rows {
        let common_row = common.contains(key);
        assert_eq!(
            !row.contains("TypeScript only"),
            common_row,
            "the spec row of {key} must say \"TypeScript only\" exactly when the key is TypeScript's: {row}"
        );
    }
}
