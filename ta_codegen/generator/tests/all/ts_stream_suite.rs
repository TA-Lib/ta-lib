//! Render pins for the TypeScript stream emitter (`backends/ts_stream.rs`):
//! the Open family's stride mechanics, the handle's field visibility and deep
//! copy, the fused sites, and the frames' allocation shape.

use crate::common;
use std::collections::{BTreeSet, HashMap};
use std::path::PathBuf;
use ta_codegen_lib::{backends, ir, parser};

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
    let mut out: Vec<String> = common::discover_indicators()
        .into_iter()
        .filter(|n| load(n).0.streaming)
        .collect();
    out.sort();
    assert!(
        common::sweep_filtered() || out.len() >= 200,
        "the corpus sweep found only {} functions",
        out.len()
    );
    out
}

fn section_of(full: &str) -> Option<String> {
    full.find("/**** Streaming API *****/").map(|at| full[at..].to_string())
}

fn section(name: &str) -> String {
    let (func, enums) = load(name);
    let full = backends::ts::generate(&func, &enums, common::make_registry(), common::make_helpers());
    section_of(&full).unwrap_or_else(|| panic!("{name}: stream section missing"))
}

/// The brace-balanced body of the first definition whose text contains
/// `needle`, from the first brace that ends its line: an inline object type in
/// the signature is passed over.
fn body_of(src: &str, needle: &str) -> String {
    let i = src.find(needle).unwrap_or_else(|| panic!("no definition matching {needle:?}"));
    let j = src[i..].find("{\n").expect("definition has a body") + i;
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

/// The parameter list of the first definition whose text contains `needle`.
fn signature_of<'a>(src: &'a str, needle: &str) -> &'a str {
    let at = src.find(needle).unwrap_or_else(|| panic!("no definition matching {needle:?}"));
    &src[at..at + src[at..].find(')').expect("signature closes")]
}

#[test]
fn every_stream_flagged_function_emits_a_ts_stream() {
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    let mut n = 0usize;
    for name in streaming_funcs() {
        let (func, enums) = load(&name);
        let full = backends::ts::generate(&func, &enums, registry, helpers);
        assert!(section_of(&full).is_some(), "{name}: declared streamable but no TS stream section");
        n += 1;
    }
    assert!(common::sweep_filtered() || n >= 200, "only {n} streams swept");
}

#[test]
fn ts_open_family_is_one_core_with_four_entries() {
    let s = section("cdlhammer");
    assert_eq!(s.matches("\nfunction cdlhammerOpenImpl(").count(), 1, "the numerics are emitted exactly once");
    assert!(signature_of(&s, "\nfunction cdlhammerOpenImpl(").contains("outStride: number"), "the numerics take a stride");
    for (entry, callee) in [
        ("export function cdlhammerOpenInternal(", "cdlhammerOpenSinkFrame("),
        ("export function cdlhammerOpenAndFillInternal(", "cdlhammerOpenImpl("),
        ("export function cdlhammerOpenAndFillPositional(", "cdlhammerOpenAndFillInternal("),
        ("export function cdlhammerOpenPositional(", "cdlhammerOpenInternal("),
        ("export function cdlhammerOpenAndFill(", "cdlhammerOpenAndFillPositional("),
        ("export function cdlhammerOpen(", "cdlhammerOpenPositional("),
    ] {
        let body = body_of(&s, entry);
        assert!(body.contains(callee), "{entry} delegates to {callee}:\n{body}");
        assert!(!body.contains("BodyPeriodTotal"), "{entry} must not re-transcribe the algorithm");
    }
    assert!(!s.contains("cdlhammerOpenAndFillImpl("), "a merged function has no second body");
    let open = body_of(&s, "export function cdlhammerOpenPositional(");
    assert!(open.contains("float64(inOpen)"), "the positional open copies a non-Float64Array input once:\n{open}");
}

#[test]
fn ts_plain_open_uses_a_one_element_sink_at_stride_zero() {
    let s = section("cdlhikkake");
    assert!(!s.contains("\nfunction cdlhikkakeOpenSinkFrame("), "the pin needs an opener that keeps one body");
    let body = body_of(&s, "export function cdlhikkakeOpenInternal(");
    assert!(body.contains("new Int32Array(1)"), "an int output sinks into a 1-element array:\n{body}");
    assert!(body.contains(", 0);"), "the plain open passes stride 0:\n{body}");
    let fill = body_of(&s, "export function cdlhikkakeOpenAndFillInternal(");
    assert!(fill.contains(", 1);"), "the anchored fill passes stride 1:\n{fill}");
}

#[test]
fn ts_output_writes_are_stride_scaled() {
    let s = section("cdlhikkake");
    assert!(!s.contains("\nfunction cdlhikkakeOpenSinkFrame("), "the pin needs an opener that keeps one body");
    assert!(s.contains("outInteger[((outIdx++ * outStride) | 0)] = 0;"), "per-bar output writes scale by the stride");
}

// ---------------------------------------------------------------------------
// Split openers
// ---------------------------------------------------------------------------

/// Every streaming candlestick: its module's camelCase base and stream section.
fn candlestick_sections() -> Vec<(String, String)> {
    streaming_funcs()
        .into_iter()
        .filter(|name| load(name).0.is_candlestick())
        .map(|name| {
            let s = section(&name);
            (name, s)
        })
        .collect()
}

/// Every streaming function whose opener splits, by its camelCase base.
fn framed_sections() -> Vec<common::Framed> {
    streaming_funcs()
        .into_iter()
        .filter_map(|name| {
            let base = backends::common::camel_words(&name.to_uppercase());
            let s = section(&name);
            s.contains(&format!("\nfunction {base}OpenSinkFrame("))
                .then(|| common::Framed::new(&load(&name).0, base, s))
        })
        .collect()
}

fn opens_a_loop(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("while (") || t.starts_with("for (") || t == "do {"
}

#[test]
fn a_ts_split_open_internal_calls_its_sink_frame() {
    if common::sweep_filtered() {
        return;
    }
    let framed = framed_sections();
    for f in &framed {
        let (common::Framed { base: name, section: s, .. }, out) = (f, f.out());
        let sink = format!("\nfunction {name}OpenSinkFrame(");
        let open = body_of(s, &format!("\nfunction {name}OpenImpl("));
        assert!(!s.contains(&format!("{name}OpenFillFrame(")), "{name}: stride 1 runs the strided body, not a frame");
        assert!(open.contains(" * outStride) | 0)] = "), "{name}: the opener keeps its strided body");
        let internal = body_of(s, &format!("export function {name}OpenInternal("));
        assert!(
            internal.contains(&format!("{name}OpenSinkFrame(")) && !internal.contains(&format!("{name}OpenImpl(")),
            "{name}OpenInternal opens through the sink frame:\n{internal}"
        );
        assert!(!common::calls_an_opener(&open, name), "{name}OpenImpl calls another opener:\n{open}");
        assert!(common::stride_only_scales(&open), "{name}OpenImpl branches on its stride:\n{open}");
        let frame = body_of(s, &sink);
        let guard = frame.find("if (startIdx >= historyLen) {").unwrap_or_else(|| panic!("{name}: no anchor guard:\n{frame}"));
        assert!(!frame[..guard].lines().any(opens_a_loop), "{name}: the sink frame loops before its anchor guard:\n{frame}");
        let from = open.find("const historyLen").expect("history length");
        let at = open.find("if (startIdx >= historyLen) {").expect("anchor guard");
        let checks = &open[from..at + open[at..].find("}\n").expect("guard closes") + 2];
        assert!(frame.contains(checks), "{name}: the sink frame runs other checks than OpenImpl:\n{checks}");
        assert!(!s.contains(&format!("export function {name}OpenSinkFrame(")), "{name}: the sink frame is exported");
        assert!(!signature_of(s, &sink).contains("outStride"), "{name}: the sink frame takes a stride");
        assert!(!frame.contains("outStride"), "{name}: the sink frame has its stride built in");
        let regions = open.matches("outNBElement.value = outIdx;").count();
        assert!(regions > 0, "{name}: the opener has no region");
        assert_eq!(
            open.matches(&format!("sp.cur_{out} = {out}[(outNBElement.value - 1) * outStride];")).count(),
            regions,
            "{name}: every region's capture reads the caller's last element:\n{open}"
        );
    }
    common::assert_split_floor(&framed);
    let mut single = 0usize;
    for (name, s) in candlestick_sections() {
        if s.contains(&format!("\nfunction {name}OpenSinkFrame(")) {
            continue;
        }
        assert!(!s.contains(&format!("{name}OpenFillFrame(")), "{name}: stride 1 runs the strided body, not a frame");
        let open = body_of(&s, &format!("\nfunction {name}OpenImpl("));
        assert!(open.contains(" * outStride) | 0)] = "), "{name}: the opener keeps its strided body");
        single += 1;
    }
    // The misfits by construction: their decisions assign pattern state.
    assert_eq!(single, 2, "only CDLHIKKAKE and CDLHIKKAKEMOD keep one body");
}

/// Squeezed lines of `body` with each inlined fused site written as its
/// `fma(a,b,c)` call: a site inside a loop is inlined, outside every loop a
/// call, so a sink frame's last pass spells its opener's loop sites as calls.
fn fma_sites_as_calls(body: &str) -> Vec<String> {
    let temp = regex::Regex::new(r"^let(_fma\d+):number;$").unwrap();
    let mut out: Vec<String> = Vec::new();
    let mut sites: Vec<(regex::Regex, String)> = Vec::new();
    let mut lines = common::squeezed_lines(body).into_iter();
    while let Some(line) = lines.next() {
        let Some(rest) = line.strip_prefix("const_a:number=") else {
            out.push(sites.iter().fold(line, |l, (name, call)| name.replace_all(&l, call.as_str()).into_owned()));
            continue;
        };
        assert_eq!(out.pop().as_deref(), Some("{"), "an inlined site opens a block");
        let (a, rest) = rest.strip_suffix(';').and_then(|r| r.split_once(",_b:number=")).expect("_b follows _a");
        let (b, c) = rest.split_once(",_c:number=").expect("_c follows _b");
        let call = format!("fma({a},{b},{c})");
        let (mut depth, mut target) = (1isize, None);
        while depth > 0 {
            let l = lines.next().expect("an inlined site's block closes");
            depth += l.matches('{').count().cast_signed() - l.matches('}').count().cast_signed();
            target = target.or_else(|| l.split_once("=_n&&_pl===0?_th").map(|(t, _)| t.to_string()));
        }
        let target = target.expect("an inlined site assigns its result");
        match out.last().and_then(|l| temp.captures(l)).map(|t| t[1].to_string()) {
            Some(name) if name == target => {
                out.pop();
                sites.push((regex::Regex::new(&format!(r"{name}\b")).unwrap(), call));
            }
            _ => out.push(format!("{target}={call};")),
        }
    }
    out
}

/// The sink frame's history loop is the strided opener's pass with only its
/// carried statements kept, in order; its last pass decides the last bar once,
/// into slot 0, and runs the same carried statements.
#[test]
fn a_ts_sink_frame_decides_only_the_last_bar() {
    if common::sweep_filtered() {
        return;
    }
    let framed = framed_sections();
    let (mut loops, mut carried) = (0usize, 0usize);
    for f in &framed {
        let (common::Framed { base: name, section: s, .. }, out) = (f, f.out());
        let sink = body_of(s, &format!("\nfunction {name}OpenSinkFrame("));
        let fill = body_of(s, &format!("\nfunction {name}OpenImpl("));
        let found = common::history_loops(&fma_sites_as_calls(&sink));
        let passes = common::fill_carried(&fma_sites_as_calls(&fill), out);
        assert_eq!(
            found.len(),
            sink.matches("outNBElement.value = outIdx;").count(),
            "{name}: one loop over the history per region:\n{sink}"
        );
        assert_eq!(found.len(), passes.len(), "{name}: a history loop per storing loop of the opener");
        for ((history, after), pass) in found.iter().zip(&passes) {
            loops += 1;
            carried += pass.len();
            assert!(history.iter().any(|l| l == "outIdx+=1;"), "{name}: the history loop drops the output count:\n{history:#?}");
            assert_eq!(&common::without_cursor_steps(history), pass, "{name}: the history loop is not the opener's carried pass");
            common::assert_last_pass(name, after, pass, out);
        }
        assert_eq!(
            sink.matches(&format!("sp.cur_{out} = {out}[0];")).count(),
            found.len(),
            "{name}: every region's capture reads the sink"
        );
    }
    common::assert_split_floor(&framed);
    assert!(
        loops >= framed.len() && carried >= 2 * loops,
        "{} sink frames, {loops} history loops, {carried} carried lines",
        framed.len()
    );
}

#[test]
fn ts_public_fill_keeps_the_overlap_guards() {
    let s = section("accbands");
    let body = body_of(&s, "export function accbandsOpenAndFillPositional(");
    for (guard, names) in [
        ("overlaps(outRealUpperBand, inHighF64)", "'outUpperBand', 'prices.high'"),
        ("overlaps(outRealUpperBand, outRealMiddleBand)", "'outUpperBand', 'outMiddleBand'"),
    ] {
        let needle = format!("if (guardOutLen > 0 && {guard}) {{\n    throw sharedMemory('ACCBANDS openAndFill', {names});");
        assert!(body.contains(&needle), "{guard} survives on the public fill, naming its pair:\n{body}");
    }
    for seam in ["export function accbandsOpenInternal(", "export function accbandsOpenAndFillInternal("] {
        assert!(!body_of(&s, seam).contains("overlaps("), "{seam} must not carry the guard");
    }
}

#[test]
fn ts_exempt_tiers_keep_a_body_per_entry() {
    for name in ["ma", "mavp"] {
        let s = section(name);
        let sig = signature_of(&s, &format!("\nfunction {name}OpenImpl("));
        assert!(!sig.contains("outStride"), "{name}OpenImpl is exempt: its open body is not the strided numerics:\n{sig}");
        assert!(s.contains(&format!("\nfunction {name}OpenAndFillImpl(")), "{name} keeps a separate fill body");
    }
}

#[test]
fn ts_identity_fast_path_short_circuits_at_stride_zero() {
    let s = section("t3");
    assert!(s.contains("if (outStride === 0) {"), "identity arm short-circuits at stride 0");
    assert!(s.contains("outReal[0] = inReal[historyLen - 1];"), "stride-0 arm takes the last bar directly");
    assert!(s.contains("outReal[fillIdx] = inReal[fillLb + fillIdx];"), "fill arm indexes plainly");
}

/// A step that commits the bar before the window value exists breaks "a throw
/// changes nothing", and nothing provokes a failure inside the evaluation.
#[test]
fn ts_mavp_window_step_evaluates_before_it_commits() {
    let s = section("mavp");
    let step = body_of(&s, "\nfunction mavpStepImpl(");
    let eval = step.find("mavpEvalWindow(").expect("the step has a window arm");
    let commit = step.find("sp.tape[sp.tapePos] =").expect("the step commits the bar");
    assert!(eval < commit, "the window value is computed before the tape takes the bar:\n{step}");
    let mode = body_of(&s, "\nfunction mavpWindowMode(");
    assert!(mode.contains("case MAType.ALMA:"), "the window labels reach the TS switch:\n{mode}");
}

/// The handle's state is public and `@internal` (D16): the frames are
/// module-level functions, which reach no `private` or `#` member, and the
/// tag is what keeps the fields out of the published types.
#[test]
fn every_handle_field_is_public_and_internal() {
    let mut fields = 0usize;
    for name in streaming_funcs() {
        let s = section(&name);
        let class_at = s.find("\nexport class ").expect("a stream class");
        let class = body_of(&s[class_at..], "export class ");
        // A constructor stripped as @internal leaves the published class an implicit public `new ()`.
        let ctor = class.find("\n\n  private constructor(").unwrap_or_else(|| panic!("{name}: no private constructor"));
        assert!(class.contains("\n  /** @internal */\n  static of("), "{name}: no @internal factory");
        let head = &class[..ctor];
        let lines: Vec<&str> = head.lines().collect();
        for (k, l) in lines.iter().enumerate() {
            if l.starts_with("  ") && !l.starts_with("   ") && l.trim_end().ends_with(';') {
                assert!(
                    k > 0 && lines[k - 1].trim() == "/** @internal */",
                    "{name}: field `{}` is not tagged @internal",
                    l.trim()
                );
                assert!(!l.contains("private ") && !l.trim_start().starts_with('#'), "{name}: `{}` is private", l.trim());
                fields += 1;
            }
        }
    }
    assert!(common::sweep_filtered() || fields >= 2000, "only {fields} handle fields seen");
}

/// `clone()` copies every typed-array field and clones every sub-stream; a
/// shared buffer is latent for one bar and wrong from the second.
#[test]
fn clone_deep_copies_every_buffer_and_sub_stream() {
    let (mut arrays, mut subs) = (0usize, 0usize);
    for name in streaming_funcs() {
        let s = section(&name);
        let class_at = s.find("\nexport class ").expect("a stream class");
        let class = body_of(&s[class_at..], "export class ");
        let clone = body_of(&class, "\n  clone(): ");
        for l in class.lines() {
            let l = l.trim();
            let Some((field, rest)) = l.split_once(": ") else { continue };
            if !field.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '!') {
                continue;
            }
            let field = field.trim_end_matches('!');
            if rest.starts_with("Float64Array = ") || rest.starts_with("Int32Array = ") {
                assert!(clone.contains(&format!("c.{field} = this.{field}.slice();")), "{name}: clone shares `{field}`");
                arrays += 1;
            } else if rest.contains("Stream") && rest.ends_with(';') {
                assert!(
                    clone.contains(&format!("this.{field}.clone()"))
                        || clone.contains(&format!("this.{field}[bankIdx].clone()"))
                        // A second name for a sub-stream, which the clone's own then has.
                        || clone.contains(&format!("c.{field} = this.{field} === null ? null : c.sub")),
                    "{name}: clone shares sub-stream `{field}`:\n{clone}"
                );
                subs += 1;
            }
        }
    }
    assert!(common::sweep_filtered() || arrays >= 300, "only {arrays} array fields seen");
    assert!(common::sweep_filtered() || subs >= 30, "only {subs} sub-stream fields seen");
}

/// The stream fuses `a*b+c` exactly where Java's does but at an exact
/// product, which it leaves plain (H9, H10): the same analysis, and the `sp.` /
/// `cur_` prefixes `fma::stream_base` strips. Any other spelling moves a site by
/// an ulp with nothing else pointing at it. A site with `fma`'s body copied in
/// makes one `fmaSlow` call.
#[test]
fn the_stream_fuses_where_java_s_does() {
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    let fused_call = |s: &str, needle: &str| {
        s.match_indices(needle)
            .filter(|(i, _)| !s[..*i].chars().next_back().is_some_and(|c| c.is_alphanumeric() || c == '_'))
            .count()
    };
    // Java's sink frame repeats its opener's sites.
    let without_sink_frame = |s: String| {
        let is_call = |i: usize| s[i..].split('\n').next().is_some_and(|l| l.ends_with(';'));
        let Some(def) = s.match_indices("OpenSinkFrame(").map(|(i, _)| i).find(|&i| !is_call(i)) else {
            return s;
        };
        let start = s[..def].rfind('\n').map_or(0, |n| n + 1);
        let body = body_of(&s[start..], "OpenSinkFrame(");
        let end = start + s[start..].find(&body).expect("the body follows its definition") + body.len();
        format!("{}{}", &s[..start], &s[end..])
    };
    // A sink frame repeats its opener's sites, some of them twice: it is held
    // to the opener's set of fused expressions and left out of the count. A
    // site outside every loop is a call, inside one an inlined fast path: both
    // count as `fma(a, b, c)`.
    let fused_set = |s: &str| -> BTreeSet<String> {
        let mut out = BTreeSet::new();
        for line in s.lines() {
            let Some(rest) = line.trim_start().strip_prefix("const _a: number = ") else { continue };
            let rest = rest.strip_suffix(';').expect("an inlined site's operands end its line");
            let (a, rest) = rest.split_once(", _b: number = ").expect("_b follows _a");
            let (b, c) = rest.split_once(", _c: number = ").expect("_c follows _b");
            out.insert(format!("fma({a}, {b}, {c})"));
        }
        for (i, _) in s.match_indices("fma(") {
            if s[..i].chars().next_back().is_some_and(|c| c.is_alphanumeric() || c == '_') {
                continue;
            }
            let mut depth = 0usize;
            let end = s[i..]
                .char_indices()
                .find(|&(_, c)| {
                    depth += usize::from(c == '(');
                    depth -= usize::from(c == ')');
                    c == ')' && depth == 0
                })
                .expect("a call closes")
                .0;
            out.insert(s[i..=i + end].to_string());
        }
        out
    };
    let temp_number = regex::Regex::new(r"_fma\d+").unwrap();
    let (mut fusing, mut sinks_fusing) = (0usize, 0usize);
    for name in streaming_funcs() {
        let (func, enums) = load(&name);
        let mut ts = section_of(&backends::ts_peek::as_rendered(|| backends::ts::generate(&func, &enums, registry, helpers))).expect("ts stream");
        let java = section_of(&backends::java::generate(&func, &enums, registry, helpers)).expect("java stream");
        let mut java = without_sink_frame(java);
        // Java's step at a period of 1 repeats the whole step's sites, where it
        // is the whole step.
        let base = backends::common::camel_words(&name.to_uppercase());
        if let Some((at, _)) = java.match_indices(&format!("{base}RareStepImpl( ")).find(|(i, _)| java[..*i].ends_with(" void ")) {
            let rare = body_of(&java[at..], "RareStepImpl( ");
            java = java.replacen(&rare, "", 1);
        }
        let head = format!("\nfunction {name}OpenSinkFrame(");
        if ts.contains(&head) {
            let sink = body_of(&ts, &head);
            let open = body_of(&ts, &format!("\nfunction {name}OpenImpl("));
            assert_eq!(fused_set(&sink), fused_set(&open), "{name}: the sink frame fuses other expressions than the opener");
            sinks_fusing += usize::from(!fused_set(&sink).is_empty());
            ts = ts.replacen(&sink, "", 1);
        }
        // `update`'s own step repeats the whole step's sites.
        let head = format!("\nfunction {}FastStepImpl(", backends::common::camel_words(&name.to_uppercase()));
        if ts.contains(&head) {
            let fast = body_of(&ts, &head);
            let sites = |s: &str| -> BTreeSet<String> {
                fused_set(s).iter().map(|e| temp_number.replace_all(e, "_fma").into_owned()).collect()
            };
            assert_eq!(sites(&fast), sites(&body_of(&ts, &head.replace("Fast", ""))), "{name}: update's step fuses other expressions");
            ts = ts.replacen(&fast, "", 1);
        }
        let inexact = common::fma_factors(&java, "Math.fma(").iter().filter(|(a, b)| !common::exact_literal(a) && !common::exact_literal(b)).count();
        let (t, j) = (fused_call(&ts, "fma(") + fused_call(&ts, "fmaSlow("), inexact);
        assert_eq!(t, j, "{name}: the TS stream fuses {t} sites, Java's {j}");
        fusing += usize::from(t > 0);
    }
    assert!(common::sweep_filtered() || fusing >= 30, "only {fusing} streams fuse at all");
    assert!(common::sweep_filtered() || sinks_fusing > 0, "no sink frame fuses");
}

/// A call per candle range pays only where the `peek` is then short enough to be inlined.
#[test]
fn a_candle_range_is_a_call_only_where_the_peek_then_fits() {
    for (name, called) in [("cdltakuri", true), ("cdlonneck", true), ("cdlupsidegap2crows", true), ("cdlhammer", false), ("cdlrickshawman", false)] {
        assert_eq!(body_of(&section(name), "  peek(").contains("candleRange("), called, "{name}");
    }
}

/// V8 boxes each real a handle holds, so a field no bar reads costs more than its
/// slot, and no value tells it is there.
#[test]
fn a_handle_keeps_only_what_a_bar_reads() {
    let mut fields = 0usize;
    let mut cores = Vec::new();
    for name in streaming_funcs() {
        let s = section(&name);
        let class = body_of(&s[s.find("\nexport class ").expect("a stream class")..], "export class ");
        let methods = &class[class.find("  private constructor(").expect("a constructor")..];
        let bars = [&methods[..methods.find("\n  clone(").expect("a clone")], &s[s.find("\nfunction ").expect("a frame")..]].concat();
        for l in class.lines().take_while(|l| !l.contains("private constructor(")) {
            let Some((field, _)) = l.strip_prefix("  ").filter(|l| !l.starts_with('/')).and_then(|l| l.split_once(": ")) else { continue };
            let field = field.trim_end_matches('!');
            let store = [format!("sp.{field} = "), format!("this.{field} = ")];
            let read = bars.lines().map(str::trim_start).any(|l| {
                let rest = store.iter().find_map(|s| l.strip_prefix(s.as_str())).unwrap_or(l);
                rest.match_indices(&format!(".{field}")).any(|(i, m)| !rest[i + m.len()..].starts_with(|c: char| c.is_alphanumeric() || c == '_'))
            });
            assert!(read, "{name}: nothing reads `{field}`");
            fields += 1;
            if field == "core" {
                cores.push(name.clone());
            }
        }
    }
    assert!(common::sweep_filtered() || fields >= 1500, "only {fields} handle fields seen");
    assert!(common::sweep_filtered() || cores == ["mavp"], "{cores:?}");
}

/// No per-bar allocation in a committing or peeking frame: a multi-output
/// sub-stream writes a module-level sink instead of a fresh `<N>Out`.
#[test]
fn no_step_or_peek_frame_allocates_a_sink() {
    let mut frames = 0usize;
    let mut omitted_sinks = 0usize;
    let mut scratch: BTreeSet<String> = BTreeSet::new();
    for name in streaming_funcs() {
        let s = section(&name);
        let base = backends::common::camel_words(&name.to_uppercase());
        let mut bodies = vec![body_of(&s, &format!("\nfunction {base}StepImpl(")), body_of(&s, "\n  peek(")];
        for tape in ["StepTape(", "PeekTape("] {
            let def = format!("export function {base}{tape}");
            if s.contains(&def) {
                bodies.push(body_of(&s, &def));
            }
        }
        for b in &bodies {
            // `??= new` allocates once per module, on first use; the public
            // peek allocates only the sink its caller did not pass.
            let allocates = b.match_indices("new ").any(|(i, _)| {
                let omitted = b[..i].ends_with("out = ")
                    && b[..i].trim_end_matches("out = ").trim_end().ends_with("if (out === undefined) {");
                if omitted {
                    omitted_sinks += 1;
                }
                !b[..i].ends_with("??= ") && !omitted && b[i + 4..].split('(').next().is_some_and(|t| t.ends_with("Out"))
            });
            assert!(!allocates, "{name}: a frame allocates a sink per bar:\n{b}");
            frames += 1;
        }
        if s.contains("??= new ") {
            scratch.insert(name);
        }
    }
    assert!(common::sweep_filtered() || frames >= 400, "only {frames} frames checked");
    assert!(
        common::sweep_filtered() || !scratch.is_empty(),
        "no frame drives a multi-output sub-stream, so the sweep checks nothing"
    );
    assert!(
        common::sweep_filtered() || omitted_sinks >= 20,
        "only {omitted_sinks} multi-output peeks allocate an omitted sink"
    );
}

/// Issue #205's fill-mode scratch aliases the caller's array, so no copy-back
/// survives. The negative alone would pass on any re-render of the copy, so it
/// is paired with the positive that replaces it.
#[test]
fn ts_composed_scratch_aliases_the_caller_at_stride_one() {
    for (name, out) in [("adxr", "outReal"), ("stoch", "outSlowK"), ("stoch", "outSlowD")] {
        let s = section(name);
        assert!(
            s.contains(&format!("const sc_{out} = outStride === 1 ? {out} : new Float64Array(historyLen);")),
            "{name}: fill mode aliases the scratch onto the caller's {out}"
        );
        assert!(
            !s.contains(&format!("{out}.set(sc_{out}")),
            "{name}: no copy-back into {out} survives; the scratch already IS {out} at stride 1"
        );
    }
}

/// The handle's fixed-size accumulator fields: a typed array the BATCH body
/// declares with a literal length. Off the emitted code, never a name list.
fn accumulator_fields(section: &str, batch: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for line in section.lines() {
        if !line.starts_with("  ") || line.starts_with("   ") {
            continue;
        }
        let Some((name, rest)) = line.trim().split_once(": ") else { continue };
        let Some(ty) = ["Float64Array", "Int32Array"].into_iter().find(|t| rest.starts_with(t)) else { continue };
        if !name.chars().all(|c| c.is_alphanumeric() || c == '_') {
            continue;
        }
        let literal = |decl: &str| {
            batch.match_indices(decl).any(|(i, _)| {
                batch[i + decl.len()..].split_once(')').is_some_and(|(n, _)| n.parse::<u32>().is_ok())
            })
        };
        if ["const", "let"].iter().any(|kw| literal(&format!("{kw} {name} = new {ty}("))) {
            out.insert(name.to_string());
        }
    }
    out
}

/// No peek copies its handle — swept over the whole corpus.
///
/// Structural, because no value gate can see it: a peek that copied and then
/// wrote the copy would still answer correctly. What it costs is the frame's
/// flat-in-period overhead, which is what the frame is for. Stores into the
/// handle are `no_managed_peek_writes_its_handle`'s.
#[test]
fn no_ts_peek_copies_the_handle() {
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    let mut swept = 0usize;
    let mut frames = 0usize;
    let mut handle_free = 0usize;
    let mut tapes = 0usize;
    let mut sink_sites: BTreeSet<String> = BTreeSet::new();
    let mut bounded: BTreeSet<String> = BTreeSet::new();
    let mut fixtures = 0usize;
    let mut fully_shadowed: BTreeSet<String> = BTreeSet::new();
    let mut offenders: Vec<String> = Vec::new();
    let mut omitted_sinks = 0usize;
    for name in streaming_funcs() {
        let (func, enums) = load(&name);
        let full = backends::ts::generate(&func, &enums, registry, helpers);
        let at = full.find("/**** Streaming API *****/").unwrap_or_else(|| panic!("{name}: stream section missing"));
        let (batch, s) = full.split_at(at);
        let peek = body_of(s, "\n  peek(");
        swept += 1;
        if peek.contains("\n    const sp = this;\n") {
            frames += 1;
        } else if !peek
            .lines()
            .map(str::trim)
            .filter(|l| !(l.starts_with("//") || l.starts_with("/*") || l.starts_with('*')))
            .flat_map(|l| l.split(|c: char| !(c.is_alphanumeric() || c == '_')))
            .any(|w| w == "this" || w == "sp")
        {
            // A peek that never touches its handle has nothing to copy.
            handle_free += 1;
        }
        // A tape peek reads the handle it is handed, so it is a frame as well.
        let base = backends::common::camel_words(&name.to_uppercase());
        let mut bodies = vec![peek.clone()];
        let tape = format!("export function {base}PeekTape(");
        if s.contains(&tape) {
            bodies.push(body_of(s, &tape));
            tapes += 1;
        }
        let accs = accumulator_fields(s, batch);
        // A `synth<n>` fixture is a construct probe copied into input/ by
        // scripts/synth_gate.py, never a shipped function.
        let fixture = name.starts_with("synth");
        fixtures += usize::from(fixture);
        let mut prev = "";
        for l in bodies.iter().flat_map(|b| b.lines()).map(str::trim) {
            if l.starts_with("//") || l.starts_with("/*") || l.starts_with('*') {
                continue;
            }
            // The sink a composed frame allocates once per module for a
            // multi-output sub-stream; pinned to an exact set below.
            let composed_sink = l.contains("Out ??= new ") && l.ends_with("Out());");
            if composed_sink {
                sink_sites.insert(name.clone());
            }
            // The sink a caller did not pass, which the peek returns.
            let omitted_sink = prev == "if (out === undefined) {" && l.starts_with("out = new ") && l.ends_with("Out();");
            omitted_sinks += usize::from(omitted_sink);
            prev = l;
            if omitted_sink {
                continue;
            }
            // ONE copy is contract-legal: a fixed-size accumulator, whose copy
            // cannot grow with the period. The emitter reaches it only where it
            // cannot shadow the write in place, and no shipped function is in
            // that position, so a shipped one that copies has regressed from the
            // shadow into the fallback.
            let copied = l.split_once(" = sp.").and_then(|(_, rhs)| rhs.strip_suffix(".slice();"));
            if let Some(f) = copied {
                if fixture && accs.contains(f) {
                    bounded.insert(format!("{name}.{f}"));
                } else if accs.contains(f) {
                    offenders.push(format!(
                        "{name}: a SHIPPED peek copies the accumulator {f} rather than shadowing the write: {l}"
                    ));
                } else {
                    offenders.push(format!("{name}: copies the handle's {f}: {l}"));
                }
                continue;
            }
            let allocates = (l.contains("new ") && !l.starts_with("throw new ") && !composed_sink)
                || [".slice(", ".subarray(", "Array.from(", ".concat(", "[...", "structuredClone(", ".clone()", "Object.assign("]
                    .iter()
                    .any(|c| l.contains(c));
            if allocates {
                offenders.push(format!("{name}: {l}"));
            }
        }
        // The frame must READ an accumulator: a field it never names is no
        // evidence about the copy either way.
        if accs.iter().any(|f| peek.contains(&format!("sp.{f}["))) {
            fully_shadowed.insert(name.clone());
        }
    }
    assert!(common::sweep_filtered() || swept >= 200, "only {swept} peek(s) swept");
    assert_eq!(frames + handle_free, swept, "{frames} of {swept} peek(s) run a frame against the handle, {handle_free} never touch it");
    assert!(common::sweep_filtered() || frames >= 200, "only {frames} peek(s) run a frame");
    assert!(common::sweep_filtered() || tapes >= 15, "only {tapes} tape peek(s) swept");
    assert!(
        common::sweep_filtered() || fully_shadowed.len() >= 21,
        "only {} handle(s) have a peek frame that reads an accumulator — the sweep is looking \
         for something that is not there",
        fully_shadowed.len()
    );
    assert!(offenders.is_empty(), "a peek copies:\n{}", offenders.join("\n"));
    assert!(
        common::sweep_filtered() || omitted_sinks >= 20,
        "only {omitted_sinks} multi-output peeks allocate an omitted sink"
    );
    // On the shipped corpus the exemption is reached by nothing; when the
    // fixtures are in the tree it must be, or the branch is dead.
    if fixtures > 0 {
        assert!(
            !bounded.is_empty(),
            "{fixtures} fixture(s) swept and none reached the bounded-accumulator copy — the \
             exemption is dead code and proves nothing"
        );
    }
    // EXACTLY these three, as in Java: the composed peeks over a multi-output
    // callee. A fourth is a new one nobody costed.
    let expected: BTreeSet<String> = ["kdj", "ma", "stochrsi"]
        .iter()
        .filter(|s| common::swept(s))
        .map(|s| (*s).to_string())
        .collect();
    assert_eq!(sink_sites, expected, "the set of composed peeks allocating a sub-stream sink moved");
}

/// The public `update` and `peek` name the bar as the positional tier names the
/// series; the transcribed bodies and the `@internal` frames keep C's names.
#[test]
fn public_update_and_peek_name_the_bar_as_the_positional_tier_does() {
    let sma = backends::ts_peek::as_rendered(|| section("sma"));
    assert!(sma.contains("\n  update(real: number): number {\n"), "sma: {}", signature_of(&sma, "\n  update("));
    assert!(sma.contains("\n  peek(real: number): number {\n"), "sma: {}", signature_of(&sma, "\n  peek("));
    assert!(sma.contains("\n    const inReal = real;\n"), "the peek frame reads C's name through an alias");
    assert!(sma.contains("\nfunction smaStepImpl(sp: SmaStream, inReal: number): void {\n"), "the step body keeps C's name");
    assert!(sma.contains("\n    smaStepImpl(this, real);\n"));
    let atr = section("atr");
    assert!(atr.contains("\n  update(high: number, low: number, close: number): number {\n"), "atr: {}", signature_of(&atr, "\n  update("));
    // ad's body declares `high`, `low`, `close` and `volume` as locals: inside a
    // block they shadow the parameters, which the aliases ahead of it have read.
    let ad = backends::ts_peek::as_rendered(|| section("ad"));
    let peek = body_of(&ad, "  peek(high: number");
    let alias = peek.find("const inHigh = high;").expect("alias");
    let block = alias + peek[alias..].find("\n    {\n").expect("shadowing block");
    let local = peek.find("let high").expect("the body local");
    assert!(alias < block && block < local, "aliases, then the block, then the local:\n{peek}");

    let (registry, helpers) = (common::make_registry(), common::make_helpers());
    let mut methods = 0;
    for name in streaming_funcs() {
        let (func, enums) = load(&name);
        let src = section_of(&backends::ts::generate(&func, &enums, registry, helpers)).expect("stream section");
        for needle in ["\n  update(", "\n  peek("] {
            let sig = signature_of(&src, needle);
            let params = sig.split_once('(').map_or("", |(_, p)| p);
            let c_named = params.split(", ").any(|p| p.starts_with("in") && p[2..].starts_with(|c: char| c.is_ascii_uppercase()));
            assert!(!c_named, "{name}: C's input name in a public signature: {sig}");
            methods += 1;
        }
    }
    assert!(common::sweep_filtered() || methods >= 400, "swept {methods} public methods");
}

/// V8 inlines by the size of a callee's bytecode, which counts every store.
#[test]
fn a_lag_pairs_peek_stores_each_local_once() {
    for (name, kept) in [("ema", 0), ("efi", 1), ("zlema", 0)] {
        let s = section(name);
        let peek = body_of(&s, "  peek(");
        assert_eq!(peek.matches(" = 0;").count(), kept, "{name}: {peek}");
        assert!(!peek.contains("pkSlot"), "{name}: {peek}");
    }
    assert!(body_of(&section("zlema"), "  peek(").contains("(sp.ringCap_trailingIdx !== 0) ? sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx] : inReal"));
}

/// Neither is inlined either way: LINEARREG's `peek` is barely shorter rewritten, VAR's by a third.
#[test]
fn a_peek_rewritten_for_little_stays_as_rendered() {
    for (name, rewritten) in [("linearreg", false), ("var", true)] {
        let peek = |s: &str| body_of(s, "  peek(").to_string();
        let as_rendered = backends::ts_peek::as_rendered(|| section(name));
        assert_eq!(peek(&section(name)) != peek(&as_rendered), rewritten, "{name}");
    }
}

/// MA's `update` is too long for V8 to inline between a composed stream and the
/// average it selects, so the composed stream holds that average. MA stays in
/// between where it is not one: a period of 1, and MAMA, which has two outputs.
#[test]
fn a_composed_stream_holds_the_average_ma_selects() {
    let ma = section("ma");
    let target = body_of(&ma, "\nexport function maStepTarget(");
    assert!(target.contains("return handle.arm === -1 || handle.arm === 7 ? handle : handle.sub as unknown as MaStream;"), "{target}");
    let step = body_of(&ma, "\nfunction maStepImpl(");
    let mama = step.split("    case 7: {").nth(1).and_then(|s| s.split("    case ").next()).expect("the MAMA arm");
    assert!(mama.contains("subOut"), "arm 7 is not MAMA:\n{step}");
    assert_eq!(step.matches("subOut = ").count(), 1, "another arm has two outputs:\n{step}");

    let mut holders = 0;
    for name in streaming_funcs() {
        let s = section(&name);
        let subs = s.lines().filter(|l| l.starts_with("  sub") && l.ends_with("!: MaStream;")).count();
        if subs == 0 {
            continue;
        }
        let stores = |t: &str| s.lines().filter(|l| l.trim_start().starts_with("sp.sub") && l.contains(t)).count();
        assert!(stores(" = maStepTarget(sub") >= subs, "{name}: holds MA itself");
        holders += 1;
    }
    assert!(common::sweep_filtered() || holders >= 12, "only {holders} streams hold an MA");
}

/// ADX, +DI and -DI are often stepped together, and V8 inlines about 920 bytes of
/// bytecode into one function: a field a step reads twice counts twice.
#[test]
fn the_directional_steps_read_each_field_once() {
    for (name, step) in [("adx", "\nfunction adxStepImpl("), ("plus_di", "\n  update("), ("minus_di", "\n  update(")] {
        let body = body_of(&section(name), step).replace("this.", "sp.");
        assert!(body.contains("sp.prevTR = "), "{name}: no step in it:\n{body}");
        for field in ["prevHigh", "prevLow", "prevTR", "prevPlusDM", "prevMinusDM"] {
            let reads = body.matches(&format!("sp.{field}")).count() - body.matches(&format!("sp.{field} = ")).count();
            assert_eq!(reads, usize::from(body.contains(&format!("sp.{field}"))), "{name}: sp.{field}:\n{body}");
        }
    }
}
