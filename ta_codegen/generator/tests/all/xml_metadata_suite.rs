//! `ta_func_api.xml` must agree with what the YAML declares (issue #207).
//!
//! Two metadata surfaces ship for every optional parameter: the C abstract
//! table, read at run time through `TA_GetOptInputParameterInfo()`, and the
//! generated `ta_func_api.xml`, which sits at the repo root and is embedded in
//! `src/ta_abstract/ta_func_api.c` and in the Rust crate. Both are generated
//! from the same YAML. Nothing compared them.
//!
//! They disagreed for every integer optional parameter across 71 of 171
//! functions: `write_integer_opt` emitted the range *maximum* three times in
//! place of the declared sweep triple, for bug-compatibility with `gen_code`,
//! which the v0.7.1 cutover removed. A consumer reading the XML to drive a
//! parameter sweep got a one-point sweep pinned at the top of the domain —
//! most visibly `TA_DEF_HorizontalShiftPeriod`, whose parameter runs over
//! [-200, 200] and whose XML said "start at 200, end at 200, step by 200".
//! The real-typed path (`write_real_opt`) had it right the whole time, which
//! is why the divergence was invisible: nothing sampled the integer path.
//!
//! This gate reads the **emitted XML text**, not the IR a second time. That
//! distinction is the whole point: a test that renders both surfaces from the
//! IR and compares them agrees with itself no matter what either emitter does.
//! Parsing the artifact means the check fails if either the XML writer or the
//! YAML parser drifts, in either direction.

use std::path::{Path, PathBuf};

use ta_codegen_lib::{ir::ParamType, parser};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn input_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../input")
}

/// One optional input as the YAML declares it: identifier, display name, type,
/// and the suggested (start, end, increment) triple where one is declared.
type DeclaredOpt = (String, String, ParamType, Option<(f64, f64, f64)>);

/// The declared metadata for every function: name -> (opt name, type, suggested).
fn declared() -> Vec<(String, Vec<DeclaredOpt>)> {
    let mut out = Vec::new();
    for n in crate::common::discover_indicators() {
        let f = parser::yaml::parse_yaml(&input_dir().join(&n).join(format!("{n}.yaml")));
        let opts = f
            .optional_inputs
            .iter()
            .map(|o| {
                // The XML carries the display name; the YAML's `name` is the
                // identifier the C API uses.
                let shown = o.display_name.clone().unwrap_or_else(|| o.name.clone());
                (o.name.clone(), shown, o.param_type.clone(), o.suggested)
            })
            .collect();
        out.push((f.name.clone(), opts));
    }
    assert!(
        crate::common::sweep_filtered() || out.len() >= 200,
        "expected the whole input tree, got {}",
        out.len()
    );
    out
}

/// One `<OptionalInputArgument>` block: its name, and the
/// (SuggestedStart, SuggestedEnd, SuggestedIncrement) triple as written — absent
/// when the block declares no `<Range>`.
type XmlOptBlock = (String, Option<(String, String, String)>);

/// One function's `<OptionalInputArgument>` blocks, in document order.
fn xml_opt_blocks(xml: &str, func: &str) -> Vec<XmlOptBlock> {
    // The function's own <FinancialFunction> element, delimited so a name that
    // is a prefix of another (MIN / MININDEX) cannot bleed across.
    let open = format!("<Abbreviation>{func}</Abbreviation>");
    let start = match xml.find(&open) {
        Some(i) => i,
        None => panic!("{func} missing from ta_func_api.xml"),
    };
    let end = xml[start..]
        .find("</FinancialFunction>")
        .map_or(xml.len(), |i| start + i);
    let body = &xml[start..end];

    let mut blocks = Vec::new();
    for chunk in body.split("<OptionalInputArgument>").skip(1) {
        let field = |tag: &str| -> Option<String> {
            let o = format!("<{tag}>");
            let c = format!("</{tag}>");
            let i = chunk.find(&o)? + o.len();
            let j = chunk[i..].find(&c)? + i;
            Some(chunk[i..j].to_string())
        };
        let name = field("Name").unwrap_or_default();
        let trio = match (
            field("SuggestedStart"),
            field("SuggestedEnd"),
            field("SuggestedIncrement"),
        ) {
            (Some(a), Some(b), Some(c)) => Some((a, b, c)),
            _ => None,
        };
        blocks.push((name, trio));
    }
    blocks
}

/// The shipped XML must carry the declared sweep triple for every optional
/// parameter, integer and real alike.
///
/// Guarded against passing vacuously: the run asserts it actually reached
/// integer parameters, which is the path that was wrong. A refactor that
/// stopped emitting `<Range>` for integers, or a parse that silently matched
/// nothing, would otherwise leave this test green with nothing compared.
#[test]
fn xml_suggested_matches_the_declaration() {
    let xml_path = repo_root().join("ta_func_api.xml");
    let xml = std::fs::read_to_string(&xml_path)
        .unwrap_or_else(|e| panic!("read {}: {e}", xml_path.display()));

    let mut checked_int = 0usize;
    let mut checked_real = 0usize;
    let mut failures: Vec<String> = Vec::new();

    for (func, opts) in declared() {
        let blocks = xml_opt_blocks(&xml, &func);
        assert_eq!(
            blocks.len(),
            opts.len(),
            "{func}: YAML declares {} optional inputs, XML has {}",
            opts.len(),
            blocks.len()
        );

        for ((name, shown, ptype, suggested), (xml_name, trio)) in opts.into_iter().zip(blocks) {
            assert_eq!(shown, xml_name, "{func}: optional input order differs");
            let Some((sx, ex, ix)) = trio else {
                // No <Range> block: the parameter declares no range, so there
                // is no sweep to carry. Nothing to compare.
                continue;
            };
            let Some((s, e, i)) = suggested else {
                continue;
            };

            let (want, got) = match ptype {
                ParamType::Integer => {
                    checked_int += 1;
                    (
                        format!("{} {} {}", s as i32, e as i32, i as i32),
                        format!("{sx} {ex} {ix}"),
                    )
                }
                ParamType::Real => {
                    checked_real += 1;
                    // Compare numerically: the XML renders reals through
                    // double_to_str, so "0.5" and "0.500000" are the same value
                    // and only a value difference is a defect.
                    let parse = |v: &str| v.parse::<f64>().unwrap_or(f64::NAN);
                    let (ps, pe, pi) = (parse(&sx), parse(&ex), parse(&ix));
                    if (ps - s).abs() < 1e-12 && (pe - e).abs() < 1e-12 && (pi - i).abs() < 1e-12 {
                        continue;
                    }
                    (format!("{s} {e} {i}"), format!("{ps} {pe} {pi}"))
                }
                _ => continue,
            };

            if want != got {
                failures.push(format!(
                    "  {func}.{name}: YAML declares ({want}), XML emits ({got})"
                ));
            }
        }
    }

    assert!(
        crate::common::sweep_filtered() || checked_int > 50,
        "only {checked_int} integer parameters compared -- this gate exists for the \
         integer path (#207), so a run that barely reaches it is not testing it"
    );
    assert!(
        crate::common::sweep_filtered() || checked_real > 0,
        "no real parameters compared; the real path should still be sampled"
    );
    assert!(
        failures.is_empty(),
        "ta_func_api.xml disagrees with the YAML for {} parameter(s):\n{}",
        failures.len(),
        failures.join("\n")
    );
}

/// The signs each required input argument lists in `ta_func_api.xml` and on its
/// function page are the input's declared signs, except a bundle's volume, which
/// is never negative and admits zero whatever its bundle declares. The
/// expectation is derived here from the parsed inputs, not through the emitters'
/// shared helper, so a wrong helper fails both surfaces at once.
#[test]
fn listed_input_signs_match_the_declaration() {
    use ta_codegen_lib::ir::{PriceComponent, Signs};
    let read = |rel: &str| {
        std::fs::read_to_string(repo_root().join(rel)).unwrap_or_else(|e| panic!("read {rel}: {e}"))
    };
    let xml = read("ta_func_api.xml");
    let (mut volume, mut narrowed, mut all, mut pages) = (0usize, 0usize, 0usize, 0usize);
    let mut failures: Vec<String> = Vec::new();

    for func in crate::common::all_indicators() {
        let f = parser::yaml::parse_yaml(&input_dir().join(&func).join(format!("{func}.yaml")));
        let expected: Vec<(&str, Signs)> = f
            .inputs
            .iter()
            .filter(|i| matches!(i.param_type, ParamType::Real | ParamType::Integer))
            .map(|i| {
                let is_volume = i.price.is_some_and(|p| p.component == PriceComponent::Volume);
                let signs = if is_volume { Signs { positive: true, negative: false, zero: true } } else { i.signs };
                match (is_volume, signs == Signs::ALL) {
                    (true, _) => volume += 1,
                    (false, true) => all += 1,
                    (false, false) => narrowed += 1,
                }
                (i.name.as_str(), signs)
            })
            .collect();
        let words = |s: Signs, spell: [&'static str; 3]| -> Vec<&'static str> {
            [s.positive, s.negative, s.zero].into_iter().zip(spell).filter(|(on, _)| *on).map(|(_, w)| w).collect()
        };

        let name = &f.name;
        let open = format!("<Abbreviation>{name}</Abbreviation>");
        let start = xml.find(&open).unwrap_or_else(|| panic!("{name} missing from ta_func_api.xml"));
        let body = &xml[start..start + xml[start..].find("</FinancialFunction>").expect("an unclosed function")];
        let required = &body[..body.find("</RequiredInputArguments>").unwrap_or_else(|| panic!("{name}: no required inputs"))];
        let listed: Vec<Vec<&str>> = required
            .split("<RequiredInputArgument>")
            .skip(1)
            .map(|arg| {
                let flags = arg.split_once("<Flags>").map_or("", |(_, rest)| rest.split_once("</Flags>").map_or(rest, |(f, _)| f));
                flags.split("<Flag>").skip(1).map(|f| f.split_once("</Flag>").map_or(f, |(w, _)| w)).collect()
            })
            .collect();
        let want: Vec<Vec<&str>> = expected.iter().map(|(_, s)| words(*s, ["Positive", "Negative", "Zero"])).collect();
        if listed != want {
            failures.push(format!("  ta_func_api.xml {name}: lists {listed:?}, the YAML declares {want:?}"));
        }

        let page_rel = format!("website/src/functions/{}.md", func.to_lowercase());
        let page = read(&page_rel);
        // A function with no reference CSV yet has no chart, and so no list.
        if !page.contains("\n## Chart\n") {
            continue;
        }
        let inputs = page
            .split_once("**Inputs**\n")
            .and_then(|(_, rest)| rest.split_once("**Outputs**"))
            .map_or_else(|| panic!("{page_rel}: no Inputs list"), |(list, _)| list);
        let shown: Vec<String> = inputs.lines().filter(|l| l.starts_with("- ")).map(str::to_string).collect();
        let want: Vec<String> = expected
            .iter()
            .map(|(name, s)| {
                let tokens: Vec<String> = words(*s, ["positive", "negative", "zero"]).iter().map(|t| format!("`{t}`")).collect();
                format!("- `{name}`: {}", tokens.join(" · "))
            })
            .collect();
        if shown != want {
            failures.push(format!("  {page_rel}: shows {shown:?}, the YAML declares {want:?}"));
        }
        pages += 1;
    }

    assert!(
        volume > 0 && narrowed > 0 && all > 0,
        "{volume} volume, {narrowed} narrowed and {all} unrestricted arguments compared"
    );
    assert!(pages >= 200, "only {pages} function pages compared");
    assert!(
        failures.is_empty(),
        "the listed input signs disagree with the YAML for {} surface(s):\n{}",
        failures.len(),
        failures.join("\n")
    );
}
