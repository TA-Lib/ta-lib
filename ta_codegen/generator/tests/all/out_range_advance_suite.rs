//! Only an ACCEPTED bar advances the range, in all four backends (#384).
//!
//! `Update` refuses a non-finite bar, writes no state, and moves no count: the
//! rejection costs the caller nothing but the call. Counting a bar the caller
//! decided not to feed is the `advance` call's job — `TA_<N>_Advance`,
//! `advance()`, `advance()`, `Advance()` — which is what leaves the retry
//! expressible.
//!
//! `stream_verify` never feeds a non-finite bar, so it cannot see this at all.
//! The per-backend stream suites in C, Java and C# can. What this suite adds
//! over them is reach: one check, all four backends, every streaming function,
//! on the PR gate — where the Java and C# suites are nightly-only. Three things
//! are pinned here, and the last is the one most likely to regress silently:
//!
//! 1. No advance between a `Update`'s finite test and the rejection it guards —
//!    the window an advance would be re-added into.
//! 2. The accepted bar still advances, after the finite test. A "fix" that
//!    deleted the advance outright, or hoisted it above the presence guards,
//!    fails here.
//! 3. No `Peek` advances anything, anywhere. A peek that moved the count is a
//!    peek that wrote the handle, which is the whole guarantee of the receiver
//!    being `const`/`&self`.
//!
//! `advance` is emitted per handle in all four backends (#387) and swept here
//! in all four. `every_c_handle_answers_its_own_range` below covers what only C
//! has: a range READER whose two out-parameters can be paired the wrong way
//! round.

use crate::common;
use std::collections::HashMap;
use std::path::PathBuf;
use ta_codegen_lib::streaming;
use ta_codegen_lib::{backends, ir, parser};

const LANGS: [&str; 6] = ["c", "rust", "java", "csharp", "ts", "go"];

fn input_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../input")
}

fn load(name: &str) -> (ir::FuncDef, HashMap<String, ir::EnumDef>) {
    let dir = input_dir().join(name);
    let mut func = parser::yaml::parse_yaml(&dir.join(format!("{name}.yaml")));
    let parsed = parser::c_source::parse_c_source(&dir.join(format!("{name}.c")));
    parser::c_source::wire_parsed_source(&mut func, &parsed);
    let enums = parser::enums::load_enums(&input_dir().join("enums.yaml"));
    (func, enums)
}

fn streaming_funcs() -> Vec<String> {
    let out: Vec<String> = common::discover_indicators()
        .into_iter()
        .filter(|name| {
            parser::yaml::parse_yaml(&input_dir().join(name).join(format!("{name}.yaml"))).streaming
        })
        .collect();
    assert!(
        common::sweep_filtered() || out.len() >= 200,
        "the corpus sweep found only {} functions",
        out.len()
    );
    out
}

fn section(name: &str, lang: &str) -> String {
    common::as_counting_up(lang, &raw_section(name, lang))
}

fn raw_section(name: &str, lang: &str) -> String {
    let (func, enums) = load(name);
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    let full = match lang {
        "c" => backends::c_stream::generate(&func, &enums, registry, helpers),
        "rust" => backends::rust_lang::generate(&func, &enums, registry, helpers),
        "java" => backends::java::generate(&func, &enums, registry, helpers),
        "csharp" => backends::csharp::generate(&func, &enums, registry, helpers),
        "ts" => backends::ts::generate(&func, &enums, registry, helpers),
        "go" => backends::go::generate(&func, &enums, registry, helpers),
        other => panic!("unknown backend {other}"),
    };
    // Go's tier opens at the handle type's doc comment.
    let marker = full.find("/**** Streaming API *****/").or_else(|| {
        let ty = full.find("Stream struct {")?;
        full[..ty].rfind("\n//").map(|i| i + 1)
    });
    match marker {
        Some(at) => full[at..].to_string(),
        None => full,
    }
}

/// The brace-balanced body of the first DEFINITION whose signature line matches
/// `sig`. Matched on the trimmed line rather than on a bare substring, so a call
/// to the same-named entry point on a sub-handle cannot be mistaken for it.
fn body_of(src: &str, sig: impl Fn(&str) -> bool) -> String {
    let mut at = 0usize;
    let start = loop {
        let end = src[at..].find('\n').map(|i| at + i).unwrap_or(src.len());
        if sig(src[at..end].trim()) {
            break at;
        }
        assert!(end < src.len(), "no definition matched");
        at = end + 1;
    };
    let j = src[start..].find('{').expect("definition has a body") + start;
    let bytes = src.as_bytes();
    let (mut depth, mut k) = (0usize, j);
    loop {
        match bytes[k] {
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            _ => {}
        }
        k += 1;
    }
    src[j..=k].to_string()
}

/// The one spelling per backend of the advance and of a rU3 rejection. Rule rU4
/// answers the index bound ahead of the step, so what is matched is the increment
/// itself.
fn spellings(lang: &str) -> (&'static str, &'static str) {
    match lang {
        "c" => ("outRangeCount++", "return TA_BAD_PARAM;"),
        "rust" => ("out.count += 1", "return Err(RetCode::BadParam);"),
        "java" => ("outRangeCount++", "throw nonFiniteBar("),
        "csharp" => ("outRangeCount++", "throw Core.NonFiniteBar("),
        "ts" => ("outRangeCount++", "throw nonFiniteBar("),
        "go" => ("outRangeCount++", "BadParam\n"),
        other => panic!("unknown backend {other}"),
    }
}

/// Rule rU4's condition, per backend.
fn ceiling_needle(lang: &str) -> &'static str {
    match lang {
        "c" => "stream->outRangeBegIdx + stream->outRangeCount > TA_INDEX_MAX",
        "rust" => "if self.out.beg_idx + self.out.count > (Core::INDEX_MAX as u32) {",
        "java" => "if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )",
        "csharp" => "if( outRangeBegIdx + outRangeCount > Core.IndexMax )",
        "ts" => "if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {",
        "go" => "if sp.outRangeBegIdx+sp.outRangeCount > IndexMax {",
        other => panic!("unknown backend {other}"),
    }
}

/// Rule rU4's guard, in the ONE slot its table puts it in
/// (`https://ta-lib.org/spec/streaming/#ru4`): first, with only the
/// handle-presence check allowed in front of it — exactly as only `!stream` may
/// precede an opener's history bounds.
///
/// Position, not presence. C is matched as a substring including that check,
/// because a composed `Update` opens with `TA_RetCode retCode;` and so has no
/// "first statement"; the other three are matched on the body's leading
/// statements, trimmed, so the assertion cannot drift off a re-indent.
fn assert_ceiling_is_answered_first(what: &str, lang: &str, body: &str) {
    if lang == "c" {
        let want = concat!(
            "   if( !stream ) return TA_BAD_PARAM;\n",
            "   if( stream->outRangeBegIdx + stream->outRangeCount > TA_INDEX_MAX )\n",
            "      return TA_OUT_OF_RANGE_END_INDEX;\n"
        );
        assert!(
            body.contains(want),
            "{what}: rule rU4 is not answered right after the handle check:\n{body}"
        );
        return;
    }
    // (condition, how it rejects, the code it names). The code is a separate
    // needle from the throw: Java's `failure(...)` and C#'s `StreamFailure(...)`
    // render several codes, so matching the call alone would let rU4 answer any
    // of them -- and Java's own runtime probe cannot tell them apart either,
    // since `failure` maps both index codes to one exception type.
    let want: [&str; 3] = match lang {
        "rust" => [
            ceiling_needle("rust"),
            "return Err(",
            "RetCode::OutOfRangeEndIndex",
        ],
        "java" => [
            ceiling_needle("java"),
            "throw failure(",
            "RetCode.OUT_OF_RANGE_END_INDEX",
        ],
        "csharp" => [
            ceiling_needle("csharp"),
            "throw Core.StreamFailure(",
            "RetCode.OutOfRangeEndIndex",
        ],
        "ts" => [
            ceiling_needle("ts"),
            "throw streamFailure(",
            "RetCode.OUT_OF_RANGE_END_INDEX",
        ],
        "go" => [ceiling_needle("go"), "return ", "OutOfRangeEndIndex"],
        other => panic!("unknown backend {other}"),
    };
    let head: Vec<&str> = body
        .trim_start_matches(['{', '\n'])
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .take(2)
        .collect();
    assert_eq!(head.len(), 2, "{what}: body too short to carry rule rU4:\n{body}");
    assert_eq!(head[0], want[0], "{what}: rule rU4 is not the first thing answered:\n{body}");
    assert!(
        head[1].starts_with(want[1]),
        "{what}: rule rU4 does not reject:\n{body}"
    );
    assert!(
        head[1].contains(want[2]),
        "{what}: rule rU4 does not answer TA_OUT_OF_RANGE_END_INDEX:\n{body}"
    );
}

/// The bars past the event count where `Update` takes them inline, as the block
/// that count's test opens.
fn inline_event(lang: &str, hot: &str) -> Option<String> {
    let lines: Vec<&str> = hot.lines().collect();
    let at = lines.iter().position(|l| !matches!(l.trim(), "" | "{"))?;
    let counted = lines[at].contains("nextEvent") || lines[at].contains("next_event");
    if !counted || lines.get(at + 1)?.trim() != ceiling_needle(lang) {
        return None;
    }
    let pad = &lines[at][..lines[at].len() - lines[at].trim_start().len()];
    let end = lines.iter().skip(at).position(|l| *l == format!("{pad}}}")).expect("the block closes") + at;
    Some(lines[at + 1..end].join("\n"))
}

/// The cold event body a periodic `Update` leaves for, once its first test,
/// the handle check aside, is the event count. Java's hot path folds the finite
/// test into that one condition, so its accepted bar must sit behind it.
fn periodic_event(name: &str, lang: &str, upper: &str, src: &str, hot: &str) -> Option<String> {
    let first = hot
        .trim_start_matches(['{', '\n'])
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !matches!(*l, "if( !stream ) return TA_BAD_PARAM;" | "const isNumber = finite;"))?;
    if !first.contains("nextEvent") && !first.contains("next_event") {
        assert!(!hot.contains("nextEvent") && !hot.contains("next_event"), "{name}/{lang}: the event count is not tested first:\n{hot}");
        return None;
    }
    if lang == "java" {
        assert!(
            first.contains("&& Double.isFinite("),
            "{name}/java: the hot step is not behind the finite test:\n{hot}"
        );
    }
    let sig: Box<dyn Fn(&str) -> bool> = match lang {
        "c" => {
            let c = format!("TA_RetCode TA_{upper}_UpdateEvent( ");
            Box::new(move |l: &str| l.starts_with("static TA_COLD ") && l.contains(&c))
        }
        "rust" => Box::new(|l: &str| l.starts_with("fn update_event(")),
        "java" => Box::new(|l: &str| l.starts_with("private void updateEvent(")),
        "csharp" => Box::new(|l: &str| l.starts_with("private ") && l.contains(" UpdateEvent( ")),
        "ts" => Box::new(|l: &str| l.starts_with("function ") && l.contains("UpdateEvent(sp: ")),
        "go" => {
            let go = format!("func (sp *{upper}Stream) updateEvent(");
            Box::new(move |l: &str| l.starts_with(&go))
        }
        other => panic!("unknown backend {other}"),
    };
    Some(body_of(src, sig))
}

/// [`assert_ceiling_is_answered_first`] for an event body, which takes the
/// handle as `sp` and has no presence check of its own.
fn assert_event_answers_ceiling_first(what: &str, lang: &str, body: &str) {
    match lang {
        "c" => {
            let code: String = body
                .lines()
                .skip(1)
                .skip_while(|l| l.is_empty() || (l.starts_with("   double ") || l.starts_with("   int ")) && l.ends_with(';') && !l.contains('='))
                .map(|l| format!("{l}\n"))
                .collect();
            assert!(
                code.starts_with(concat!(
                    "   if( sp->outRangeBegIdx + sp->outRangeCount > TA_INDEX_MAX )\n",
                    "      return TA_OUT_OF_RANGE_END_INDEX;\n"
                )),
                "{what}: rule rU4 is not answered first:\n{body}"
            );
        }
        "ts" => assert_ceiling_is_answered_first(what, lang, &body.replace("sp.", "this.")),
        "rust" => {
            let head: Vec<&str> = body.trim_start_matches(['{', '\n']).lines().map(str::trim).take(2).collect();
            assert_eq!(head[0], ceiling_needle(lang), "{what}: rule rU4 is not the first thing answered:\n{body}");
            assert!(
                head[1].starts_with("return (") && head[1].ends_with(", RetCode::OutOfRangeEndIndex);"),
                "{what}: rule rU4 does not answer TA_OUT_OF_RANGE_END_INDEX:\n{body}"
            );
        }
        _ => assert_ceiling_is_answered_first(what, lang, body),
    }
}

/// The full non-finite test, as that backend spells it — every bar input, joined
/// exactly as the emitter joins them, so an anchor here cannot drift off a
/// renamed or re-ordered condition and start matching nothing.
fn finite_test(lang: &str, bars: &[String], src: &str) -> String {
    if lang == "go" {
        let terms: Vec<String> = bars.iter().map(|b| {
            let x = backends::go::go_ident(b);
            format!("{x}-{x}")
        }).collect();
        return match terms.as_slice() {
            [one] => format!("{one} != 0"),
            many => format!("{} != 0", many.iter().map(|t| format!("({t})")).collect::<Vec<_>>().join("+")),
        };
    }
    if lang == "c" && src.contains("TA_BAR") {
        let terms: Vec<String> = bars
            .chunks(2)
            .map(|p| if p.len() == 1 { format!("!TA_BAR_IS_FINITE( {} )", p[0]) } else { format!("!TA_BARS_ARE_FINITE( {} )", p.join(", ")) })
            .collect();
        return terms.join(" || ");
    }
    let terms: Vec<String> = bars
        .iter()
        .map(|b| match lang {
            "c" => format!("!TA_IS_FINITE( {b} )"),
            "rust" if src.contains(&format!("not_finite({b})")) => format!("not_finite({b})"),
            "rust" => format!("!{b}.is_finite()"),
            "java" => format!("!Double.isFinite({b})"),
            "csharp" => format!("!double.IsFinite({b})"),
            "ts" => format!("!Number.isFinite({})", backends::ts::input_param_name(b)),
            other => panic!("unknown backend {other}"),
        })
        .collect();
    terms.join(" || ")
}

/// An FMA-dispatched Rust entry, or one a composed stream inlines, only
/// forwards; its `_scalar` or `_sub` body carries the rules.
fn entry_body(src: &str, lang: &str, upper: &str, verb: &str) -> String {
    if lang == "rust" {
        for inner in [format!("fn {verb}_scalar("), format!("pub(crate) fn {verb}_sub(")] {
            if src.contains(&inner) {
                return body_of(src, move |l: &str| l.starts_with(&inner));
            }
        }
    }
    body_of(src, entry_sig(lang, upper, verb))
}

fn entry_sig(lang: &str, upper: &str, verb: &str) -> Box<dyn Fn(&str) -> bool> {
    let (c, rust, java, csharp) = match verb {
        "update" => (
            format!("TA_RetCode TA_{upper}_Update( "),
            "pub fn update(".to_string(),
            " update( ".to_string(),
            " Update( ".to_string(),
        ),
        "peek" => (
            format!("TA_RetCode TA_{upper}_Peek( "),
            "pub fn peek(".to_string(),
            " peek( ".to_string(),
            " Peek( ".to_string(),
        ),
        other => panic!("unknown entry point {other}"),
    };
    match lang {
        "c" => Box::new(move |l: &str| l.starts_with("TA_LIB_API ") && l.contains(&c)),
        "rust" => Box::new(move |l: &str| l.starts_with(&rust)),
        "java" => Box::new(move |l: &str| l.starts_with("public ") && l.contains(&java)),
        "csharp" => Box::new(move |l: &str| l.starts_with("public ") && l.contains(&csharp)),
        "ts" => {
            let ts = format!("{verb}(");
            Box::new(move |l: &str| l.starts_with(&ts))
        }
        "go" => {
            let mut v = verb.to_string();
            v[..1].make_ascii_uppercase();
            let go = format!("func (sp *{upper}Stream) {v}(");
            Box::new(move |l: &str| l.starts_with(&go))
        }
        other => panic!("unknown backend {other}"),
    }
}

fn positions(hay: &str, needle: &str) -> Vec<usize> {
    hay.match_indices(needle).map(|(i, _)| i).collect()
}

/// Between each finite test and the rejection it guards there is no advance at
/// all. Searching forward from the test is what makes the window the reject
/// block itself — the one place an advance could be re-added and still be
/// reached only by a refused bar.
///
/// Both anchors are asserted present, because a window that matched nothing
/// would satisfy "no advance in it" for the wrong reason.
fn no_advance_on_any_reject(
    what: &str,
    body: &str,
    test: &str,
    guard: &str,
    reject: &str,
) -> usize {
    let sites = positions(body, test);
    assert!(
        !sites.is_empty(),
        "{what}: the emitted finite test {test:?} is gone, so this gate is measuring nothing:\n{body}"
    );
    for p in &sites {
        let r = body[*p..]
            .find(reject)
            .unwrap_or_else(|| panic!("{what}: no rejection follows the finite test:\n{body}"))
            + p;
        let window = &body[*p..r];
        assert_eq!(
            window.matches(guard).count(),
            0,
            "{what}: the refused bar is counted. A rejection changes nothing at all \
             (#384) — counting a bar the caller declined to feed is what \
             the advance call is for:\n{body}"
        );
    }
    sites.len()
}

/// The per-handle `advance`, in every backend, matched on its signature. Rust's
/// is fallible because rule rU4 gave it something to answer; the other three
/// carry the rejection as a throw or a returned code and keep their shape.
fn advance_entry_sig(lang: &str, upper: &str) -> Box<dyn Fn(&str) -> bool> {
    match lang {
        "c" => {
            let c = format!("TA_RetCode TA_{upper}_Advance( ");
            Box::new(move |l: &str| l.starts_with("TA_LIB_API ") && l.contains(&c))
        }
        "rust" => {
            Box::new(|l: &str| l.starts_with("pub fn advance(&mut self) -> Result<(), RetCode> {"))
        }
        "java" => Box::new(|l: &str| l.starts_with("public void advance() {")),
        "csharp" => Box::new(|l: &str| l.starts_with("public void Advance()")),
        "ts" => Box::new(|l: &str| l.starts_with("advance(): void {")),
        "go" => {
            let go = format!("func (sp *{upper}Stream) Advance() error {{");
            Box::new(move |l: &str| l.starts_with(&go))
        }
        other => panic!("unknown backend {other}"),
    }
}

/// The corpus sweep. One test rather than four so the four backends are
/// generated once, not four times over.
#[test]
fn only_an_accepted_bar_advances_the_range() {
    let (mut updates, mut peeks, mut guards) = (0usize, 0usize, 0usize);
    let mut advancers = 0usize;
    // Rule rU4's own counter, not a share of the others, so a sweep that stopped
    // reaching `advance` would still saturate theirs.
    let mut ceilings = 0usize;
    let mut no_bars = Vec::new();
    let (mut inlined, mut limits, mut seeded) = (0usize, 0usize, 0usize);
    // Go's EMA takes the ordinary step at a period of 1, on a state seeded with
    // the bar: ahead of its finite test, and harmless, since a period of 1 reads
    // that state only after seeding it again.
    let seeds = regex::Regex::new(r"\tif sp\.outRangeCount >= sp\.nextEvent \{\n\t\tif (.+) \{\n\t\t\treturn 0, OutOfRangeEndIndex\n\t\t\}\n\t\tsp\.held, sp\.backMA = inReal, inReal\n\t\}\n").unwrap();
    let once = regex::Regex::new(
        r#"^\{\n +int left = this\.left;\n +if\( (?P<bad>.+) \) throw Core\.RefusedBar\(left, "\w+", [^\n]+\);\n +\w+ value;\n +if\( left > 0 \)\n(?P<step> +value = Core\.\w+StepImpl\([^\n]+\n) +else if\( \(left & 0x7FFFFFFF\) != 0 \)\n(?P<rare> +value = Core\.\w+RareStepImpl\([^\n]+\n) +else\n +(?P<past>throw Core\.StreamFailure\([^\n]+RetCode\.OutOfRangeEndIndex\);)\n +outRangeCount\+\+;\n(?P<back> +return value;\n) +\}"#,
    )
    .unwrap();
    let whole_opens = regex::Regex::new(r"\bsp\.outRangeBegIdx = (?:fillLb;\n +sp\.left = INDEX_MAX \+ 1 - sp\.outRangeBegIdx - \(historyLen - fillLb\)|outBegIdx\.value;\n +sp\.left = INDEX_MAX \+ 1 - sp\.outRangeBegIdx - outNBElement\.value|sub\.outRange\(\)\.begIdx\(\);\n +sp\.left = INDEX_MAX \+ 1 - sp\.outRangeBegIdx - sub\.outRange\(\)\.count\(\));").unwrap();
    let (mut tested_once, mut signed, mut by_product, mut whole) = (0usize, 0usize, 0usize, 0usize);
    let mut left_whole = 0usize;
    for name in streaming_funcs() {
        let upper = name.to_uppercase();
        let (func, _) = load(&name);
        let bars = streaming::input_array_names(&func);
        if bars.is_empty() {
            // No bar input is no rU3: there is nothing to test for finiteness and
            // so no rejection that could count a bar.
            no_bars.push(name);
            continue;
        }
        for lang in LANGS {
            let s = section(&name, lang);
            let (advance, reject) = spellings(lang);

            let mut hot = entry_body(&s, lang, &upper, "update");
            // Where nothing else is scheduled, Go's count is the ceiling itself.
            let limit = "if sp.outRangeCount >= sp.nextEvent {";
            if lang == "go" && hot.contains(&format!("{limit}\n\t\treturn 0, OutOfRangeEndIndex\n")) {
                assert!(raw_section(&name, lang).contains("\n\tsp.left = IndexMax + 1 - outBegIdx - outNBElement\n") && s.contains("cl := *sp\n"), "{name}: go's limit");
                hot = hot.replacen(limit, ceiling_needle(lang), 1);
                limits += 1;
            }
            if lang == "go" {
                if let Some(c) = seeds.captures(&hot.clone()) {
                    hot = hot.replacen(&c[0], &format!("\tif {} {{\n\t\treturn 0, OutOfRangeEndIndex\n\t}}\n", &c[1]), 1);
                    seeded += 1;
                }
            }
            // C# tests its bar once, ahead of the count, and its refusal looks at
            // the ceiling: spelled here as the two paths the others have.
            if lang == "csharp" {
                if let Some(c) = once.captures(&hot.clone()) {
                    assert_eq!(&c["bad"], finite_test(lang, &bars, &s), "{name}: C#'s finite test");
                    let (count, back) = ("         outRangeCount++;\n", &c["back"]);
                    hot = format!(
                        "{{\n         if( outRangeCount >= nextEvent ) {{\n            if( {} )\n               {}\n            if( {} ) {reject}\"\");\n{}{count}{back}         }}\n         if( {} ) {reject}\"\");\n{}{count}{back}      }}\n",
                        ceiling_needle(lang).trim_start_matches("if( ").trim_end_matches(" )"), &c["past"], &c["bad"], &c["rare"], &c["bad"], &c["step"]
                    );
                    tested_once += 1;
                }
            }
            // Below 0 at a period of 1, Go's count reaches its limit under the sign.
            let raw = raw_section(&name, lang);
            // Tested whole, a Java count must carry no sign, and every open and the
            // clone must set it.
            if lang == "java" && raw.contains("this.left <= 0") {
                let opens = raw.matches("sp.left = INDEX_MAX + 1 - sp.outRangeBegIdx - ").count();
                assert_eq!(whole_opens.find_iter(&raw).count(), opens, "{name}: an open of java's miscounts its bars");
                assert!(raw.contains("return new OutRange(outRangeBegIdx, INDEX_MAX + 1 - outRangeBegIdx - left); }"), "{name}: java's outRange() is not what is left");
                let filled = raw.matches("outBegIdx.value = sub.outRange().begIdx();\n").count();
                assert!(filled > 0 && raw.matches("outBegIdx.value = sub.outRange()").count() == filled, "{name}: a fill of java's starts elsewhere than its sub-stream");
                assert!(!raw.contains("& 0x7FFFFFFF") && !raw.contains("MIN_VALUE : 0)"), "{name}: java tests a signed count whole");
                assert!(opens > 0 && raw.matches("sp.outRangeBegIdx = ").count() == opens && raw.matches("this.left = other.left;").count() == 1, "{name}: java's count is not opened, or not cloned");
                whole += 1;
            }
            // One test of the product the step starts with, before any store, stands
            // for the bar's own there: read as written out in `Update`.
            if lang == "java" && raw.contains("RefuseBar(\"") {
                let scalar_test = finite_test(lang, &bars, &s);
                assert_eq!(name, "efi", "another step starts with a product");
                let refuses = |pad: &str, close: &str, entry: &str| {
                    format!("{pad}tempReal = (inClose - {close}) * inVolume;\n{pad}if( !Double.isFinite(tempReal) )\n{pad}   efiRefuseBar(\"EFI {entry}\", inClose, inVolume);\n")
                };
                let helper = format!("efiRefuseBar( String where, double inClose, double inVolume )\n   {{\n      if( {scalar_test} )\n         throw nonFiniteBar(where, !Double.isFinite(inClose) ? \"inClose\" : \"inVolume\");\n   }}\n");
                for (what, text) in [("the step", refuses("      ", "sp.prevClose", "update") + "      sp.prevClose = inClose;\n"), ("peek", refuses("            ", "prevClose", "peek")), ("the helper", helper)] {
                    assert!(raw.matches(&text).count() == 1, "{name}: {what} does not refuse a bar by its product:\n{text}");
                }
                let step = hot.rfind("         Core.").expect("the ordinary step");
                hot.insert_str(step, &format!("         if( {scalar_test} )\n            {reject}\"{upper} update\", \"\");\n"));
                by_product += 1;
            }
            if lang == "go" && raw.contains("sp.left += -1 << 31") {
                assert!(raw.matches("left&0x7FFFFFFF == 0 {").count() == 2 && !raw.contains("left == 0"), "{name}: go's limit under the sign");
                signed += 1;
            }
            // A periodic event's `Update` tests one count first and leaves for
            // the event, which then answers every rule below.
            let inline = inline_event(lang, &hot);
            inlined += usize::from(inline.is_some());
            let event = if inline.is_some() { None } else { periodic_event(&name, lang, &upper, &s, &hot) };
            let upd = event.clone().unwrap_or_else(|| hot.clone());
            let scalar = finite_test(lang, &bars, &s);
            // TypeScript's one test sends a refused bar to the event too.
            let held = lang == "ts" && hot.contains("    const isNumber = finite;\n");
            let short = scalar.replace("Number.isFinite(", if held { "isNumber(" } else { "finite(" });
            let hot = if held { hot.replacen("    const isNumber = finite;\n", "", 1) } else { hot };
            let leaves = lang == "ts" && event.is_some() && hot.lines().nth(1).is_some_and(|l| l.contains(&short));
            if leaves {
                assert!(s.contains("\nconst finite = Number.isFinite;\n"), "{name}: ts names another test `finite`");
                let leave = hot.lines().nth(2).unwrap_or_default().trim();
                assert!(leave.starts_with("return ") && leave.contains("UpdateEvent(this, "), "{name}: ts keeps a refused bar:\n{hot}");
                assert!(hot.lines().nth(3).is_some_and(|l| l == "    }"), "{name}: ts does more for a refused bar than leave:\n{hot}");
                // A dispatcher counts it in each arm it steps itself; its step counts the others.
                let counts = if hot.contains("    switch (this.arm) {\n") {
                    let arms: Vec<&str> = hot.split("      case ").skip(1).collect();
                    let (last, default) = arms[arms.len() - 1].split_once("      default:\n").expect("ts dispatches every arm");
                    let own = |arm: &str| positions(arm, advance).len() == 1 && arm.trim_end().ends_with("break;");
                    assert!(arms[..arms.len() - 1].iter().chain([&last]).all(|arm| own(arm)), "{name}: a ts arm counts the bar other than once:\n{hot}");
                    assert!(default.contains("StepImpl(this);") && positions(default, advance).is_empty(), "{name}: {hot}");
                    arms.len()
                } else {
                    1
                };
                assert_eq!(positions(&hot, advance).len(), counts, "{name}: ts counts the accepted bar once:\n{hot}");
                left_whole += 1;
            }
            if event.is_some() && lang != "java" && !leaves {
                no_advance_on_any_reject(&format!("{name}/{lang} Update"), &hot, &scalar, advance, reject);
            }
            // Rust's event hands back its code beside the value.
            let ev_reject = if event.is_some() && lang == "rust" { "RetCode::BadParam);" } else { reject };
            updates += no_advance_on_any_reject(
                &format!("{name}/{lang} Update"),
                &upd,
                &scalar,
                advance,
                ev_reject,
            );
            // The accepted bar IS still counted, so deleting the advance
            // outright fails here rather than passing the check above.
            let advances = positions(&upd, advance);
            assert!(
                !advances.is_empty(),
                "{name}: {lang} Update no longer counts the accepted bar:\n{upd}"
            );
            if let Some(inline) = &inline {
                assert_eq!(positions(inline, advance).len(), 1, "{name}: {lang}'s inline event counts its bar once:\n{inline}");
                assert_eq!(advances.len(), 2, "{name}: {lang} Update counts a bar on each path:\n{upd}");
                assert_eq!(positions(&upd, &scalar).len(), 2, "{name}: {lang} Update tests the bar on each path:\n{upd}");
            }
            // rU1/rU2: the presence guards answer before any bar is looked at, and
            // a call that never reached the series must not move its count.
            let at_test = upd.find(&scalar).expect("the finite test");
            assert!(
                advances[0] > at_test,
                "{name}: {lang} Update advances before it has even tested the bar — a \
                 presence guard is counting a bar that was never handed over:\n{upd}"
            );

            guards += 1;

            // The call that DOES count a skipped bar, and the only one left that
            // moves the range without a bar.
            let adv = body_of(&s, advance_entry_sig(lang, &upper));
            assert!(
                adv.contains(advance),
                "{name}: {lang} advance() does not move the count:\n{adv}"
            );
            advancers += 1;

            if event.is_some() || inline.is_some() {
                let first = hot.lines().find(|l| l.contains("nextEvent") || l.contains("next_event")).expect("the count test");
                let want = match lang {
                    "c" => ">= stream->nextEvent",
                    "rust" => ">= self.next_event",
                    "java" if inline.is_some() => ">= this.nextEvent",
                    "java" => "< this.nextEvent",
                    "csharp" => ">= nextEvent",
                    "ts" => ">= this.nextEvent",
                    _ => ">= sp.nextEvent",
                };
                assert!(first.contains(want), "{name}: {lang} takes its fast path one bar past the count: {first}");
            }
            if lang == "ts" && event.is_some() {
                assert!(s.contains("    c.nextEvent = this.nextEvent;\n"), "{name}: ts's count is not cloned");
                // Left at 0 it changes no value: every bar takes the slow path.
                let (counts, events) = (s.matches("sp.left = ").count(), s.matches("sp.nextEvent = ").count());
                assert!(counts > 0 && events >= if leaves { counts } else { 1 }, "{name}: ts opens a handle without its first event");
                if let Some(sink) = upd.find("throw badSink(") {
                    assert!(sink < upd.find(&scalar).expect("the finite test"), "{name}: ts's event tests the bar before the sink:\n{upd}");
                }
            }
            if inline.is_some() {
                let opened: &[&str] = match lang {
                    "rust" => &["(Core::INDEX_MAX + 1 - out.beg_idx - out.count) as i32;\n        if ", "left |= i32::MIN;\n"],
                    "go" => &[" == 1 {\n\t\tsp.left += -1 << 31\n\t}\n", "cl := *sp\n"],
                    _ => &["sp.left = (", " : 0) + ", " + 1 - ", "sp.outRangeBegIdx - outNBElement", "this.left = other.left;"],
                };
                let s = raw_section(&name, lang);
                for l in opened {
                    assert!(s.contains(l), "{name}: {lang}'s count is not opened, or not cloned, by {l:?}");
                }
            }

            let peek = entry_body(&s, lang, &upper, "peek");
            assert!(
                !peek.contains(advance),
                "{name}: {lang} Peek moves the range. A peek that counts a bar is a peek \
                 that writes the handle, and the receiver being const/&self is the whole \
                 contract:\n{peek}"
            );
            peeks += 1;

            // Rule rU4, on the two entry points that count a bar. `Peek` is
            // exempt and must stay so.
            for (verb, body) in [("Update", inline.as_ref().unwrap_or(&upd)), ("Advance", &adv)] {
                if event.is_some() && verb == "Update" {
                    assert_event_answers_ceiling_first(&format!("{name}/{lang} UpdateEvent"), lang, body);
                    ceilings += 1;
                    continue;
                }
                assert_ceiling_is_answered_first(
                    &format!("{name}/{lang} {verb}"),
                    lang,
                    body,
                );
                ceilings += 1;
            }
            assert!(
                !peek.contains(ceiling_needle(lang)),
                "{name}: {lang} Peek answers rule rU4. It counts no bar, so it has no \
                 index to leave the domain, and the guard is a measurable share of a \
                 cheap peek:\n{peek}"
            );
        }
    }
    assert!(
        no_bars.is_empty(),
        "these streaming functions take no bar input, so the sweep silently skipped them \
         — decide what rU3 means for them and widen the sweep rather than leaving a hole: \
         {no_bars:?}"
    );
    assert!(common::sweep_filtered() || left_whole >= 200, "only {left_whole} TypeScript updates leave on one test");
    // Own counters: a refactor that stops reaching these entry points has to
    // fail here rather than pass by checking nothing.
    assert!(
        common::sweep_filtered() || updates >= 700,
        "only {updates} Update reject sites were checked"
    );
    assert!(common::sweep_filtered() || peeks >= 700, "only {peeks} Peek bodies were checked");
    assert!(
        common::sweep_filtered() || guards >= 700,
        "only {guards} non-advancing guard checks were made"
    );
    // Its own counter, not a share of the others: a sweep that stopped reaching
    // `advance` would still saturate the Update and Peek ones.
    assert!(
        common::sweep_filtered() || advancers >= 800,
        "only {advancers} advance() bodies were checked"
    );
    assert!(
        common::sweep_filtered() || ceilings >= 1600,
        "only {ceilings} rule-U4 guards were checked"
    );
    assert!(
        common::sweep_filtered() || inlined >= 48 && limits >= 2 && seeded == 1 && tested_once == 16 && signed == 12 && by_product == 1 && whole == 1,
        "only {inlined} inline events, {limits} limits, {seeded} seeded steps, {tested_once} bars tested once, {by_product} by its product, {signed} signed counts and {whole} counts tested whole were checked"
    );
    println!(
        "checked {updates} Update reject sites, {peeks} peeks, {guards} guards, \
         {advancers} advance() bodies, {ceilings} rU4 ceilings across {} backends",
        LANGS.len()
    );
}

/// C's range READER, which the sweep above has no counterpart for in the other
/// three backends: `out_range()` hands back one value, while `TA_<N>_OutRange`
/// fills two out-parameters that a swapped pair would populate silently — the
/// count would read as a begIdx and every comparison would still be an int.
///
/// The whole prototype and the whole guard are matched, not a prefix and a bare
/// `return`: a body with only `if( !stream )` still returns `TA_BAD_PARAM` and
/// still assigns both fields, so a narrowed guard reads green against anything
/// weaker — and writing through a NULL out-parameter is the class the typed
/// accessors exist to make unreachable. `OUT_META` in `indicator_variants_suite`
/// pins the batch tier's pair the same way, for the same bug.
#[test]
fn every_c_handle_answers_its_own_range() {
    let mut readers = 0usize;
    for name in streaming_funcs() {
        let upper = name.to_uppercase();
        let s = section(&name, "c");
        assert!(
            !s.contains("TA_StreamOutRange") && !s.contains("TA_StreamAdvance"),
            "{name}: the void * accessor is still emitted"
        );

        let want = format!(
            "TA_LIB_API TA_RetCode TA_{upper}_OutRange( const TA_{upper}_Stream *stream, \
             int *outBegIdx, int *outNBElement )"
        );
        let body = body_of(&s, move |l: &str| l == want);
        assert!(
            body.contains("*outBegIdx = stream->outRangeBegIdx;")
                && (body.contains("*outNBElement = stream->outRangeCount;")
                    || body.contains("*outNBElement = TA_INDEX_MAX + 1 - stream->outRangeBegIdx - (stream->left & 0x7FFFFFFF);")),
            "{name}: OutRange does not answer the head in its declared order:\n{body}"
        );
        assert!(
            body.contains("if( !stream || !outBegIdx || !outNBElement ) return TA_BAD_PARAM;"),
            "{name}: OutRange does not reject all three NULLs:\n{body}"
        );

        let adv = body_of(&s, advance_entry_sig("c", &upper));
        assert!(
            adv.contains("if( !stream ) return TA_BAD_PARAM;"),
            "{name}: Advance takes a NULL handle:\n{adv}"
        );
        readers += 1;
    }
    // Its own counter, not a share of the sweep's: that one saturates on the
    // three backends this test cannot see.
    assert!(
        common::sweep_filtered() || readers >= 200,
        "only {readers} C range accessor pairs were checked"
    );
    println!("checked {readers} C OutRange/Advance pairs");
}
