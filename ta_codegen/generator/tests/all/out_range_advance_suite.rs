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
        "rust" => "if self.out.beg_idx + self.out.count > Core::INDEX_MAX {",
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

/// The cold event body a periodic `Update` leaves for, once its first test,
/// the handle check aside, is the event count. Java's hot path folds the finite
/// test into that one condition, so its accepted bar must sit behind it.
fn periodic_event(name: &str, lang: &str, upper: &str, src: &str, hot: &str) -> Option<String> {
    let first = hot
        .trim_start_matches(['{', '\n'])
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && *l != "if( !stream ) return TA_BAD_PARAM;")?;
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
        "c" => assert!(
            body.starts_with(concat!(
                "{\n   if( sp->outRangeBegIdx + sp->outRangeCount > TA_INDEX_MAX )\n",
                "      return TA_OUT_OF_RANGE_END_INDEX;\n"
            )),
            "{what}: rule rU4 is not answered first:\n{body}"
        ),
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
fn finite_test(lang: &str, bars: &[String]) -> String {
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
    let terms: Vec<String> = bars
        .iter()
        .map(|b| match lang {
            "c" => format!("!TA_IS_FINITE( {b} )"),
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

            let hot = entry_body(&s, lang, &upper, "update");
            // A periodic event's `Update` tests one count first and leaves for
            // the event, which then answers every rule below.
            let event = periodic_event(&name, lang, &upper, &s, &hot);
            let upd = event.clone().unwrap_or_else(|| hot.clone());
            let scalar = finite_test(lang, &bars);
            if event.is_some() && lang != "java" {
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
            for (verb, body) in [("Update", &upd), ("Advance", &adv)] {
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
                && body.contains("*outNBElement = stream->outRangeCount;"),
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
