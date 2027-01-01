//! Streaming dispatch emission (composed-tier fusion, dual-mode, Hilbert
//! transform state, CIRCBUF plumbing) and scratch-buffer election (#146).
//! Split out of the former `backend_suite.rs`.

use crate::common;

use common::{
    discover_indicators, generate_all, load_indicator, load_indicator_with_source,
    make_helpers, make_registry,
};
use std::path::Path;
use ta_codegen_lib::backends;
use ta_codegen_lib::helper_registry::HelperRegistry;
use ta_codegen_lib::ir;
use ta_codegen_lib::parser;
use ta_codegen_lib::streaming;

// Streaming dispatch emission (TC composed tier: MA)
// ---------------------------------------------------------------------------

/// Pin the generated MA dispatch stream section: tagged handle over the
/// callees' PUBLIC streams, batch-order case arms, identity fast path, and
/// the MAMA arm forwarding the MAMA line while FAMA goes to a scratch sink.
#[test]
fn test_c_ma_dispatch_stream_section() {
    let (mut func, enums) = load_indicator("ma");
    func.streaming = true; // the YAML flag flips with this milestone
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);

    // Handle: params + a single tagged sub pointer, no StepImpl.
    assert!(c.contains("struct TA_MA_Stream {"), "state struct");
    assert!(c.contains("void *sub;"), "tagged sub-stream pointer");
    // Paired with the control below, because on its own this is an assertion
    // about a word: rename the transition tier and the negative goes true for
    // all 176 at once. SMA is generated here only to prove the name is still
    // the one the emitter writes, so MA's silence means something.
    assert!(!c.contains("TA_MA_StepImpl"), "dispatch has no transition fn");
    {
        let (mut sma, sma_enums) = load_indicator("sma");
        sma.streaming = true;
        let sma_c = backends::c::generate(&sma, &sma_enums, registry, &helpers);
        assert!(
            sma_c.contains("TA_SMA_StepImpl( struct"),
            "control: a non-dispatch tier still spells its transition fn _StepImpl"
        );
    }

    // Open: identity path first (mirrors batch order), then the dispatch. The
    // anchor is resolved once per mode and the range is reported from it.
    //
    // The ORDER of the clamp and the history re-check — the property 96d1052f8
    // is about — is pinned in open_core_suite's
    // `dispatch_open_modes_differ_only_where_intended`, per mode, on a sliced
    // body. It cannot be pinned here: `c` is the whole file, the three lines are
    // emitted byte-identically by the scalar open and the anchored fill, and a
    // `contains` over both is satisfied by whichever arm is still correct.
    // Measured — reordering the scalar arm alone left every generator test green.
    assert!(
        c.contains(concat!(
            "      sp->outRangeBegIdx = fillLb;\n",
            "      sp->outRangeCount = historyLen - fillLb;\n",
        )),
        "the identity arm reports the anchor it actually used"
    );
    for (label, callee) in [
        ("Sma", "TA_SMA"),
        ("Ema", "TA_EMA"),
        ("Wma", "TA_WMA"),
        ("Dema", "TA_DEMA"),
        ("Tema", "TA_TEMA"),
        ("Kama", "TA_KAMA"),
        ("T3", "TA_T3"),
        ("Trima", "TA_TRIMA"), // dual-mode stream (M6c): auto-promoted from reject
        ("Mama", "TA_MAMA"),
    ] {
        assert!(
            c.contains(&format!("case TA_MAType_{}:", label.to_uppercase())),
            "supported arm case label for {label}"
        );
        assert!(c.contains(&format!("{callee}_OpenInternal(")), "sub open for {callee}");
        assert!(c.contains(&format!("{callee}_Update(")), "sub update for {callee}");
        assert!(c.contains(&format!("{callee}_Peek(")), "sub peek for {callee}");
        assert!(c.contains(&format!("{callee}_Close(")), "sub close for {callee}");
    }
    // T3's fixed vfactor literal forwards positionally; the dispatch threads
    // its own startIdx into the arm's internal open.
    assert!(
        c.contains("TA_T3_OpenInternal( &sub, inReal, startIdx, historyLen, optInTimePeriod, 0.7"),
        "T3 arm forwards the 0.7 vfactor literal + startIdx"
    );
    // MA's MAMA arm forwards the MAMA line to outReal and hands FAMA a scratch
    // in every verb: a local where the sink is scalar, a historyLen buffer
    // where it fills. A per-bar verb's local lives in an out-of-line frame: an
    // escaping local in the dispatcher costs every arm a stack-protector canary.
    assert!(
        c.contains(
            "TA_MAMA_OpenInternal( &sub, inReal, startIdx, historyLen, 0.5, 0.05, outReal, &famaScratch )"
        ),
        "MAMA arm forwards outReal + a scalar scratch at Open"
    );
    for (verb, handle) in [
        ("Update", "TA_MAMA_Stream *sub, "),
        ("Peek", "const TA_MAMA_Stream *sub, "),
        ("StepTape", "struct TA_MAMA_Stream *sub, const double tape[], int tapeBase, int tapeMask, "),
        ("PeekTape", "const struct TA_MAMA_Stream *sub, const double tape[], int tapeBase, int tapeMask, "),
    ] {
        let ret = if verb.ends_with("Tape") { "void" } else { "TA_RetCode" };
        let kw = if verb.ends_with("Tape") { "" } else { "return " };
        let ta = if verb.ends_with("Tape") { "tape, tapeBase, tapeMask, " } else { "" };
        assert!(
            c.contains(&format!(
                "static TA_NOINLINE {ret} TA_MA_{verb}_MAMA( {handle}double inReal, double *outReal )\n{{\n   double famaScratch;\n\n   {kw}TA_MAMA_{verb}( sub, {ta}inReal, outReal, &famaScratch );\n}}\n"
            )),
            "MAMA {verb} scratch lives in its own frame"
        );
        assert!(c.contains(&format!(" TA_MA_{verb}_MAMA( (")), "MA {verb} calls the MAMA frame");
    }
    assert!(
        c.contains(concat!(
            "         famaScratch = (double *)TA_Malloc( historyLen * sizeof(double) );\n",
            "         if( !famaScratch )\n",
            "         {\n",
            "            TA_Free( sp );\n",
            "            return TA_ALLOC_ERR;\n",
            "         }\n",
            "         retCode = TA_MAMA_OpenAndFill( &sub, inReal, historyLen, 0.5, 0.05, outBegIdx, outNBElement, outReal, famaScratch );\n",
            "         TA_Free( famaScratch );\n",
        )),
        "MAMA OpenAndFill fills a historyLen scratch and frees it"
    );
    assert!(!c.contains(", NULL )"), "no callee output is handed NULL");
    assert!(!c.contains("/* no mama stream */"), "no MAMA reject arm remains");
    // Update/Peek identity short-circuit reads the handle's params; the guard
    // also covers the period-independent TA_MAType_DISABLED identity (issue #93).
    assert!(
        c.contains(
            "if( stream->optInTimePeriod == 1 || stream->optInMAType == TA_MAType_DISABLED )"
        ),
        "identity short-circuit on the handle (period 1 or DISABLED)"
    );
    // Peek keeps the handle logically const (const sub cast, no state copy).
    assert!(
        c.contains("(const TA_SMA_Stream *)stream->sub"),
        "const sub cast in Peek"
    );
}

/// `cond ? 1 : 0` collapses to the bare condition in Java and C#, and that is
/// only valid where a boolean is wanted. C has no booleans, so the destination
/// of an assignment never is — `outInteger[i] = a > b;` and `n += a > b;` do
/// not compile in either language.
///
/// The control below matters as much as the assertions: the collapse must still
/// happen in boolean position, or this would churn every candlestick into
/// `(x) != 0`.
#[test]
fn test_a_stored_bool_ternary_keeps_its_int_form() {
    let (func, enums) = load_indicator("minmaxindex");
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let out = func.outputs[0].name.clone();

    let flag = || {
        ir::Expr::Ternary(
            Box::new(ir::Expr::BinOp(
                Box::new(ir::Expr::Var("today".to_string())),
                ir::BinOp::Greater,
                Box::new(ir::Expr::IntLiteral(0)),
            )),
            Box::new(ir::Expr::IntLiteral(1)),
            Box::new(ir::Expr::IntLiteral(0)),
        )
    };

    // Stored into an integer output: the ternary has to survive.
    // Streaming off on the mutated copies: appending a statement is not a shape
    // the stream planner is asked to understand, and the batch emitters are the
    // subject here.
    let mut stored = func.clone();
    stored.streaming = false;
    stored.body.push(ir::Statement::Assign {
        target: ir::Expr::ArrayAccess(
            out.clone(),
            Box::new(ir::Expr::Var("outIdx".to_string())),
        ),
        value: flag(),
        compound: false,
    });
    // Added to an integer through a compound assignment: same rule.
    stored.body.push(ir::Statement::Assign {
        target: ir::Expr::Var("outIdx".to_string()),
        value: ir::Expr::BinOp(
            Box::new(ir::Expr::Var("outIdx".to_string())),
            ir::BinOp::Add,
            Box::new(flag()),
        ),
        compound: true,
    });
    for (lang, text) in [
        ("Java", backends::java::generate(&stored, &enums, registry, &helpers)),
        ("C#", backends::csharp::generate(&stored, &enums, registry, &helpers)),
    ] {
        assert!(
            text.contains(&format!("{out}[outIdx] = (today > 0) ? 1 : 0;")),
            "{lang}: a flag stored into an integer output must keep `? 1 : 0`"
        );
        assert!(
            !text.contains(&format!("{out}[outIdx] = today > 0;")),
            "{lang}: the collapsed form does not compile — the destination is an int"
        );
        assert!(
            text.contains("outIdx += (today > 0) ? 1 : 0;"),
            "{lang}: a flag added to an integer must keep `? 1 : 0`"
        );
        assert!(
            !text.contains("outIdx += today > 0;"),
            "{lang}: the collapsed operand does not compile, since it is added to an int"
        );
    }

    // Control: in boolean position the collapse must still happen.
    let mut tested = func.clone();
    tested.streaming = false;
    tested.body.push(ir::Statement::If {
        condition: flag(),
        // A body, because `ir_cleanup::drop_inert_guards` removes a guard that
        // does nothing — which is the point of that pass, not a problem here.
        // The subject is the condition's rendering, and it needs the `if` to
        // survive to be seen.
        then_body: vec![ir::Statement::Break],
        else_body: vec![],
        cond_comments: vec![],
    });
    for (lang, text) in [
        ("Java", backends::java::generate(&tested, &enums, registry, &helpers)),
        ("C#", backends::csharp::generate(&tested, &enums, registry, &helpers)),
    ] {
        assert!(
            text.contains("if( today > 0 )"),
            "{lang}: a ternary in boolean position must still collapse"
        );
    }
}

/// The two frame emitters subscript `outReal[]` / `outInteger[]` by the output's
/// DECLARATION position, and describe each output's type in a per-output
/// `TA_VOutIsInt_<N>[]`.
///
/// MINMAXINDEX is the vehicle: two integer outputs, one of them re-typed here,
/// which is the mixed shape the property needs. SYNTH12 carries that shape too,
/// but it lives outside `input/` and only runs under the nightly synth gate, so
/// re-typing here is what puts the pin on the PR gate.
///
/// Nothing else there can see it: on a type-homogeneous corpus the declaration
/// index and a per-kind packed counter emit byte-identical text, so
/// `regen-check` is blind to a revert, and the harnesses that would mis-read the
/// table are the nightly ones.
#[test]
fn test_frames_index_outputs_by_declaration_position() {
    let (mut func, enums) = load_indicator("minmaxindex");
    assert_eq!(func.outputs.len(), 2, "MINMAXINDEX declares two outputs");
    // [integer, real]: the real output sits at declaration index 1, where a
    // per-kind counter would have called it outReal[0].
    func.outputs[1].param_type = ir::ParamType::Real;
    let (a, b) = (func.outputs[0].name.clone(), func.outputs[1].name.clone());

    let rendered = backends::variant_frame::render(std::slice::from_ref(&func), &enums);
    assert!(
        rendered.contains(&format!("outInteger[0] /* {a} */")),
        "output 0 is integer and must be outInteger[0]"
    );
    assert!(
        rendered.contains(&format!("outReal[1] /* {b} */")),
        "output 1 is real and must be outReal[1] — a per-kind counter would emit \
         outReal[0], which the harnesses read as output 0's buffer"
    );
    assert!(
        !rendered.contains(&format!("outReal[0] /* {b} */")),
        "the packed spelling must not come back"
    );
    assert!(
        rendered.contains("static const int TA_VOutIsInt_MINMAXINDEX[] = { 1, 0 };"),
        "the per-output type vector must describe each output, in order"
    );

    // The stream table reuses that same vector rather than emitting a second one.
    func.streaming = true;
    let streamed = backends::stream_frame::render(std::slice::from_ref(&func), make_registry());
    assert!(
        streamed.contains("TA_VOutIsInt_MINMAXINDEX"),
        "the stream row must point at ta_variant_frame.h's vector"
    );
    assert!(
        streamed.contains(&format!("outReal[1] /* {b} */")),
        "the stream thunks must use the same declaration-position subscript"
    );
}

/// The flag picks the functions ta_regtest adds range-minimum vectors for and
/// floors, so a 0 in every row disarms both with nothing failing. A SYNTH29 tap is 0 bars
/// deep at some shifts; ADXR's one tap is at least 1 deep at every period.
#[test]
fn stream_rows_flag_only_a_tap_that_may_be_zero_deep() {
    let funcs = [crate::common::load_synth("synth29").0, load_indicator("adxr").0];
    let streamed = backends::stream_frame::render(&funcs, make_registry());
    assert!(streamed.contains("TA_VOutIsInt_SYNTH29, 1, {"), "SYNTH29's row must carry nonGe1Tap 1");
    assert!(streamed.contains("TA_VOutIsInt_ADXR, 0, {"), "ADXR's row must carry nonGe1Tap 0");
}

/// A cross-typed output pair is compared wherever it can actually alias, and
/// the guard goes wherever it cannot.
///
/// Three arms, because the corpus has three answers, not two:
///
/// - **C and C#** — the pair CAN be one buffer (a cast; `MemoryMarshal.Cast`),
///   so every site that compares a same-typed pair must compare a cross-typed
///   one, through the reinterpreting spelling and never the plain one.
/// - **Rust** — safe code cannot lay a `&mut [f64]` over a `&mut [i32]`, so the
///   term is dropped whole rather than left as an empty `if`.
/// - **Java** — a `double[]` and an `int[]` are never the same object, so the
///   term is likewise dropped, in both tiers.
///
/// Counted per SITE against the same-typed rendering of the same function, and
/// that is the whole strength of it: a backend can emit the pair at more than
/// one site, so a needle that only asks "is it compared somewhere" reads green
/// while one site silently drops it — which is what the check this replaced did
/// after C# learned the byte-range compare (#386). The same-typed pass is also
/// the non-vacuity floor: a backend that had stopped emitting the guard
/// entirely would otherwise satisfy every absence below.
#[test]
fn cross_typed_output_pairs_are_compared_where_the_language_can_express_it() {
    let (mut func, enums) = load_indicator("minmaxindex");
    assert_eq!(func.outputs.len(), 2, "MINMAXINDEX declares two outputs");
    assert!(
        func.outputs.iter().all(|o| o.param_type == ir::ParamType::Integer),
        "both are integer outputs, so the same-typed pass is a real control"
    );
    let (a, b) = (func.outputs[0].name.clone(), func.outputs[1].name.clone());
    let registry = make_registry();
    let helpers = common::make_helpers();
    let as_bytes = |x: &str| format!("System.Runtime.InteropServices.MemoryMarshal.AsBytes({x})");
    // Per backend, the plain spelling and — where the language has one — the
    // spelling a cross-typed pair takes instead.
    let plain = [
        format!("{a} == {b}"),
        format!("{a} == {b}"),
        format!("{a}.as_ptr() == {b}.as_ptr()"),
        format!("OutputsAlias({a}, {b})"),
    ];
    let cast = [
        Some(format!("(const void *){a} == (const void *){b}")),
        None,
        None,
        Some(format!("OutputsAlias({}, {})", as_bytes(&a), as_bytes(&b))),
    ];
    let render = |f: &ir::FuncDef| {
        [
            backends::c::generate(f, &enums, registry, helpers),
            backends::java::generate(f, &enums, registry, helpers),
            backends::rust_lang::generate(f, &enums, registry, helpers),
            backends::csharp::generate(f, &enums, registry, helpers),
        ]
    };
    let langs = ["C", "Java", "Rust", "C#"];
    // C's own streaming frames have always cast, so a site count is plain PLUS
    // cast in both passes — what must not move is the total.
    let sites = |out: &str, i: usize| {
        out.matches(&plain[i]).count()
            + cast[i].as_ref().map_or(0, |c| out.matches(c.as_str()).count())
    };

    let same = render(&func);
    func.outputs[1].param_type = ir::ParamType::Real;
    let cross = render(&func);

    for (i, lang) in langs.iter().enumerate() {
        let (n_same, n_cross) = (sites(&same[i], i), sites(&cross[i], i));
        assert!(n_same > 0, "{lang}: the same-typed pair is compared nowhere — the control is dead");
        match &cast[i] {
            Some(_) => {
                assert_eq!(
                    n_cross, n_same,
                    "{lang}: re-typing one output changed the pair at {} of {n_same} site(s); \
                     every site that compares a same-typed pair must compare a cross-typed one",
                    n_same.abs_diff(n_cross)
                );
                assert_eq!(
                    cross[i].matches(&plain[i]).count(),
                    0,
                    "{lang}: a cross-typed pair must go through the reinterpreting cast, \
                     never the plain spelling"
                );
            }
            None => {
                assert_eq!(
                    n_cross, 0,
                    "{lang}: the pair cannot alias, so the comparable term must go"
                );
                // And nothing is left behind: no empty `if( )` where the guard was.
                assert!(
                    !cross[i].contains("if(  )") && !cross[i].contains("if  {"),
                    "{lang}: dropping the only pair must drop the whole guard, not leave an \
                     empty one"
                );
            }
        }
    }

    // TS is the C/C# arm with no cast to spell: an Int32Array and a Float64Array
    // can view one buffer, so the batch body's same-start test and the fill's
    // `overlaps` must both survive the re-type, site for site.
    func.outputs[1].param_type = ir::ParamType::Integer;
    let ts_same = backends::ts::generate(&func, &enums, registry, helpers);
    func.outputs[1].param_type = ir::ParamType::Real;
    let ts_cross = backends::ts::generate(&func, &enums, registry, helpers);
    for needle in [
        format!("({a}.buffer === {b}.buffer && {a}.byteOffset === {b}.byteOffset)"),
        format!("overlaps({a}, {b})"),
    ] {
        let (n_same, n_cross) = (ts_same.matches(&needle).count(), ts_cross.matches(&needle).count());
        assert!(n_same > 0, "TS: the same-typed pair is compared nowhere as `{needle}` — the control is dead");
        assert_eq!(
            n_cross, n_same,
            "TS: re-typing one output changed `{needle}` at {} of {n_same} site(s)",
            n_same.abs_diff(n_cross)
        );
    }
}

/// The Java argument helpers exist TWICE — hand-written in the shipped
/// `Core.java`, and as string literals in `server_gen.rs` that the JSON-RPC
/// server's inlined `Core` gets — and nothing compared them until this.
///
/// Neither copy is reachable from the other's tests: the shipped one is what
/// `BatchApiTest` drives, the server one is what `--codegen` and `--xlang-hash`
/// drive, and every server request hands `OpenAndFill` a full-length output, so
/// a divergence in the bound itself is invisible to both. Compared on tokens,
/// not on text: the two are indented differently on purpose.
#[test]
fn the_java_argument_helpers_agree_between_the_library_and_the_server() {
    fn method(src: &str, sig: &str, what: &str) -> String {
        let at = src
            .find(sig)
            .unwrap_or_else(|| panic!("{what}: `{sig}` not found"));
        let mut depth = 0usize;
        let mut end = at;
        for (i, ch) in src[at..].char_indices() {
            match ch {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        end = at + i + 1;
                        break;
                    }
                }
                _ => {}
            }
        }
        assert!(end > at, "{what}: `{sig}` has no body");
        // Comments are not the contract: the shipped copy carries the prose,
        // the spliced one is deliberately bare. Only the code has to agree.
        let mut code = String::new();
        let mut rest = &src[at..end];
        while let Some(i) = [rest.find("//"), rest.find("/*")].into_iter().flatten().min() {
            code.push_str(&rest[..i]);
            rest = if rest[i..].starts_with("//") {
                rest[i..].find('\n').map_or("", |j| &rest[i + j..])
            } else {
                rest[i..].find("*/").map_or("", |j| &rest[i + j + 2..])
            };
        }
        code.push_str(rest);
        code.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let core = std::fs::read_to_string(
        root.join("ta_codegen/output/java/library/src/main/java/io/github/talib/Core.java"),
    )
    .expect("the shipped Core.java");
    let server =
        std::fs::read_to_string(root.join("ta_codegen/output/java/tools/TaCodegenServe.java"))
            .expect("the generated Java server");

    // Every helper both copies carry: `checkLength` is where rule rS5's
    // rejection actually happens, and `failure` is the whole RetCode ->
    // exception mapping. Adding one is a line (issue #271 item 3).
    for sig in [
        "static RuntimeException failure(String funcName, RetCode retCode) {",
        "static int clampedStart(String funcName, int startIdx, int lookback) {",
        "static void requireLength(String funcName, String argName, double[] array, int required) {",
        "static void requireLength(String funcName, String argName, float[] array, int required) {",
        "static void requireLength(String funcName, String argName, int[] array, int required) {",
        "static void checkLength(String funcName, String argName, int actual, int required) {",
        "static boolean keyable(double[] a, int from, int to) {",
        "static boolean keyable(float[] a, int from, int to) {",
        "static long keyMin(long a, long b) {",
        "static long keyMax(long a, long b) {",
        "static double candleRange(int rangeType, double open, double high, double low, double close) {",
        "static int openFillCount(String funcName, int historyLen, int lookback) {",
        "static void requireHistoryLength(String funcName, String argName, int actual, int historyLen) {",
        "static void requireHistory(String funcName, int historyLen) {",
        "static void requireIndexRange(String funcName, int startIdx, int endIdx) {",
        "static void requireArgument(String funcName, String argName, Object argument) {",
        "static RuntimeException streamFailure(String funcName, RetCode retCode) {",
        "static InsufficientHistoryException insufficientHistory(String funcName, int historyLen, int startIdx, int lookback) {",
        "static TALibArgumentException nonFiniteBar(String funcName, String argName) {",
    ] {
        assert_eq!(
            method(&core, sig, "Core.java"),
            method(&server, sig, "TaCodegenServe.java"),
            "the two copies of `{sig}` have drifted"
        );
    }
}

/// Every output is required in the batch C, and MA's MAMA arm hands FAMA a
/// scratch it allocates, checks and frees around the call.
#[test]
fn test_c_mama_batch_requires_fama() {
    let (func, enums) = load_indicator("mama");
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);
    assert!(c.contains("if( !outMAMA )") && c.contains("if( !outFAMA )"), "both outputs NULL-checked");
    assert!(c.contains("if( outMAMA == outFAMA )"), "bare distinctness check");
    assert!(c.contains("outFAMA[outIdx] = fama;"), "FAMA store unguarded");
    assert!(!c.contains("outFAMA != NULL"), "no store or check is conditional on FAMA");

    let (ma, ma_enums) = load_indicator("ma");
    let mac = backends::c::generate(&ma, &ma_enums, registry, &helpers);
    assert!(
        mac.contains(concat!(
            "      famaScratch = malloc((endIdx - startIdx + 1) * sizeof(double));\n",
            "      if( !famaScratch )\n",
            "      {\n",
            "         *outBegIdx= 0;\n",
            "         *outNBElement= 0;\n",
            "         return TA_ALLOC_ERR;\n",
            "      }\n",
            "      retCode = TA_MAMA(startIdx,endIdx,inReal,0.5,0.05,outBegIdx,outNBElement,outReal,famaScratch);\n",
            "      free(famaScratch);\n",
        )),
        "MA batch MAMA arm allocates, checks and frees the FAMA scratch"
    );
}

/// Pin where a dual-mode function's identity path is emitted. HMA is the only
/// dual-mode function carrying one, and its mode predicate (`period == 2 ||
/// period == 3`) EXCLUDES the identity value, so an arm-local copy of the
/// `period == 1` guard is unreachable — the defect this pins against. The guard
/// belongs above the predicate, once per step, the way Open already emits it.
///
/// Values cannot see this: an unreachable branch changes no output, so
/// ta_regtest, the bitwise stream/OpenAndFill gates, clippy and the C build are
/// all silent on a regression here. Only a render pin catches it.
#[test]
fn test_dual_mode_identity_guard_is_hoisted_above_the_predicate() {
    let (mut func, enums) = load_indicator("hma");
    func.streaming = true;
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);

    let step = c
        .split("static TA_STEP_INLINE void TA_HMA_StepImpl(")
        .nth(1)
        .and_then(|s| s.split("\n}\n").next())
        .expect("step body");
    assert_eq!(
        step.matches("sp->optInTimePeriod == 1").count(),
        1,
        "exactly one identity guard per step, not one per mode arm:\n{step}"
    );
    let guard = step.find("sp->optInTimePeriod == 1").expect("identity guard");
    let pred = step
        .find("sp->optInTimePeriod == 2 || sp->optInTimePeriod == 3")
        .expect("mode predicate");
    assert!(
        guard < pred,
        "the identity guard must precede the mode predicate, not sit inside an arm:\n{step}"
    );
}

/// Pin the generated MINUS_DM dual-mode stream section: ONE union state struct,
/// ONE StepImpl that branches on the stored (immutable) period param — no
/// separate mode tag — and an OpenInternal that selects the degenerate vs the
/// Wilder arm by the same predicate. The input `.c` is untouched: both arms are
/// transcribed verbatim, so the period<=1 raw-DM1 behavior (which ignores the
/// unstable period) is preserved by construction, not re-derived.
#[test]
fn test_c_minus_dm_dual_mode_stream_section() {
    let (mut func, enums) = load_indicator("minus_dm");
    func.streaming = true;
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);

    // Exactly one StepImpl (not one per mode), branching on the stored param.
    assert_eq!(c.matches("TA_MINUS_DM_StepImpl( struct").count(), 1, "one StepImpl def");
    assert!(
        c.contains("if( sp->optInTimePeriod <= 1 )"),
        "step selects the degenerate arm from the immutable stored param"
    );
    // Wilder smoothing lives in mode B only; the degenerate arm writes raw DM1.
    assert!(
        c.contains("heldMinusDM = sp->prevMinusDM * sp->kept") && c.contains("sp->prevMinusDM = heldMinusDM + minusDM1"),
        "Wilder recurrence in mode B"
    );
    // OpenInternal selects the arm on the bare predicate (param is a local there).
    assert!(c.contains("if( optInTimePeriod <= 1 )"), "open selects mode by bare predicate");
    // The union struct carries mode B's accumulator (mode A never touches it).
    let struct_sec = c
        .split("struct TA_MINUS_DM_Stream {")
        .nth(1)
        .and_then(|s| s.split("};").next())
        .expect("state struct");
    assert!(struct_sec.contains("double prevMinusDM;"), "union carries prevMinusDM");
}

/// Pin the generated HT_DCPERIOD stream section (M7c): the Hilbert-transform
/// family streams via two general steady-loop normalizations —
///   (1) CARRIED PARITY: the `today % 2` quadrature branch reads an int
///       `streamParity` field, seeded `historyLen % 2` in Open and flipped
///       `1 - streamParity` each step; and
///   (2) OUTPUT-GATE STRIP: the `if (today >= startIdx)` output gate is promoted
///       to an UNCONDITIONAL write in the step (Open's batch replay still
///       suppresses warm-up).
/// This render pin also neuter-checks build_transition: dropping either
/// recognizer makes `backends::c::generate` PANIC (the `today` cursor leaks into
/// the transition), so a clean render proves both fired.
#[test]
fn test_c_ht_dcperiod_parity_stream_section() {
    let (mut func, enums) = load_indicator("ht_dcperiod");
    func.streaming = true;
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);
    let stream = &c[c.find("/**** Streaming API *****/").expect("stream section")..];

    // (2) carried parity: int field, seeded in Open, flipped in the step.
    assert!(stream.contains("int streamParity;"), "streamParity int state field");
    assert!(
        stream.contains("sp->streamParity = historyLen % 2;"),
        "parity seeded to the next bar's parity in Open"
    );
    assert!(
        stream.contains("if( sp->streamParity == 0 )"),
        "the step branches on the carried parity, not `today % 2`"
    );
    assert!(
        stream.contains("sp->streamParity = 1 - sp->streamParity;"),
        "parity flips each step"
    );
    // (1) output-gate strip: the step writes outReal UNCONDITIONALLY (no
    // `today >= startIdx` gate survives in the per-bar transition).
    let step = stream
        .split("TA_HT_DCPERIOD_StepImpl")
        .nth(1)
        .expect("StepImpl emitted");
    let step_body = &step[..step.find("TA_HT_DCPERIOD_OpenImpl").unwrap_or(step.len())];
    assert!(
        step_body.contains("*outReal= sp->smoothPeriod;"),
        "unconditional smoothPeriod output in the step"
    );
    // No absolute-index leak: `startIdx` (the gate RHS) and the raw `% 2` parity
    // test are both gone — the gate was stripped and `today % 2` was carried.
    // (A `todayValue` temp legitimately survives; that is the bar input, not the
    // cursor.)
    assert!(
        !step_body.contains("startIdx") && !step_body.contains("% 2"),
        "no gate (`startIdx`) or raw parity (`% 2`) leaks into the step"
    );
    // WMA price smoother rides as a trailing ring; the 8 Hilbert double[3]
    // buffers ride as fixed-array carried state (memcpy capture).
    assert!(stream.contains("double *ring_trailingWMAIdx_inReal;"), "WMA trailing ring");
    assert!(stream.contains("double detrender_Even[3];"), "fixed Hilbert array state");
    assert!(
        stream.contains("memcpy( sp->detrender_Even, detrender_Even, sizeof( sp->detrender_Even ) );"),
        "fixed arrays captured by memcpy in Open"
    );
}

/// Pin the generated HT_PHASOR stream section: the SECOND consumer of the two
/// general normalizations, and the one that stresses their nesting. Unlike
/// HT_DCPERIOD, HT_PHASOR writes its TWO outputs under an output gate NESTED
/// INSIDE each odd/even parity arm. This pins that (a) the gate strip reaches
/// nested gates (both outputs land UNCONDITIONALLY inside `if(streamParity==0)`
/// / else), (b) the carried-parity machinery is reused verbatim, and (c) both
/// outputs are written per bar in the arm that runs.
#[test]
fn test_c_ht_phasor_nested_gate_two_outputs_stream_section() {
    let (mut func, enums) = load_indicator("ht_phasor");
    func.streaming = true;
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);
    let stream = &c[c.find("/**** Streaming API *****/").expect("stream section")..];

    // Reused carried-parity machinery (same as HT_DCPERIOD).
    assert!(stream.contains("int streamParity;"), "streamParity int state field");
    assert!(stream.contains("sp->streamParity = historyLen % 2;"), "parity seeded in Open");
    assert!(stream.contains("sp->streamParity = 1 - sp->streamParity;"), "parity flips each step");

    let step = stream
        .split("TA_HT_PHASOR_StepImpl")
        .nth(1)
        .expect("StepImpl emitted");
    let step_body = &step[..step.find("TA_HT_PHASOR_OpenImpl").unwrap_or(step.len())];
    // The step branches on the carried parity, and BOTH outputs are written
    // unconditionally in each arm (the nested `today >= startIdx` gate stripped).
    assert!(step_body.contains("if( sp->streamParity == 0 )"), "parity branch in the step");
    assert_eq!(
        step_body.matches("*outQuadrature= Q1;").count(),
        2,
        "outQuadrature written unconditionally in BOTH parity arms (nested gate stripped)"
    );
    assert!(
        step_body.contains("*outInPhase= sp->I1ForEvenPrev3;")
            && step_body.contains("*outInPhase= sp->I1ForOddPrev3;"),
        "outInPhase written per-arm with the arm's own carried I1"
    );
    assert!(
        !step_body.contains("startIdx") && !step_body.contains("% 2"),
        "no gate (`startIdx`) or raw parity (`% 2`) leaks into the step"
    );
}

/// Small helper: the streaming section of a generated HT function.
fn ht_stream_section(name: &str) -> String {
    let (mut func, enums) = load_indicator(name);
    func.streaming = true;
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);
    let start = c.find("/**** Streaming API *****/").expect("stream section");
    c[start..].to_string()
}

/// Pin HT_DCPHASE: the first coexistence of a smoothPrice CIRCBUF, a WMA trailing
/// ring, and the eight fixed Hilbert arrays in ONE handle. The DCPhase backward
/// rescan reads the circbuf; DCPhase is carried across bars.
#[test]
fn test_c_ht_dcphase_circ_ring_fixed_coexist() {
    let s = ht_stream_section("ht_dcphase");
    assert!(s.contains("double *cb_smoothPrice;"), "smoothPrice circbuf");
    assert!(s.contains("double *ring_trailingWMAIdx_inReal;"), "WMA trailing ring");
    assert!(s.contains("double detrender_Even[3];"), "fixed Hilbert array");
    assert!(s.contains("double DCPhase;"), "DCPhase carried across bars");
    assert!(s.contains("sp->cb_smoothPrice[sp->smoothPrice_Idx] = smoothedValue;"), "circbuf write");
    assert!(s.contains("sp->cb_smoothPrice[idx]"), "circbuf backward rescan read");
    assert!(s.contains("memcpy( sp->cb_smoothPrice, smoothPrice"), "circbuf captured (contents+phase) in Open");
    assert!(s.contains("*outReal= sp->DCPhase;"), "unconditional DCPhase output (gate stripped)");
}

/// Pin HT_SINE: DCPHASE's circbuf/ring body with TWO sin() outputs.
#[test]
fn test_c_ht_sine_two_sin_outputs() {
    let s = ht_stream_section("ht_sine");
    assert!(s.contains("double *cb_smoothPrice;"), "shares DCPHASE's circbuf");
    let step = s.split("TA_HT_SINE_StepImpl").nth(1).unwrap();
    let step = &step[..step.find("TA_HT_SINE_OpenImpl").unwrap_or(step.len())];
    assert!(step.contains("*outSine="), "outSine written unconditionally");
    assert!(step.contains("*outLeadSine="), "outLeadSine written unconditionally");
    assert!(!step.contains("startIdx") && !step.contains("% 2"), "no cursor leak in the step");
}

/// Pin the ARITHMETIC of the #229 folded rescan-window read, not just the
/// election that produced it.
///
/// The election has unit tests in `streaming.rs`: which ring is chosen, which
/// shapes refuse, which slot the read is routed to. None of them sees the
/// emitted offset -- an adversarial review shifted it by one bar at the
/// generator and every one of those tests stayed green, every backend still
/// compiled, `regen-check` still passed, and `stream_verify` noticed on only
/// 3 of the 14 folded functions. So the expression itself is pinned here as
/// text, the way the window read it replaces already was (see
/// `test_c_ht_trendline_raw_price_window`).
///
/// Two things it must say, and the reason each is load-bearing:
///   * NO `ringLag_` term. A trailing read subtracts the runtime lag; this is
///     cursor-relative, and slot `pos` already holds the current bar.
///   * the conditional subtract, not `%`. `pos + cap - w` is in `[1, 2*cap)`
///     because `w <= back < cap`, so one compare is the exact modulo -- and a
///     `%` here would also hide an out-of-range offset that the compare form
///     turns into a read at exactly `cap`.
#[test]
fn test_c_folded_window_read_is_cursor_relative_and_de_moduloed() {
    // Over the pre-carry fixture: the shipped input no longer has the window.
    let (func, enums) = crate::common::load_rescan_fixture("cdl3blackcrows");
    let c = backends::c::generate(&func, &enums, make_registry(), &HelperRegistry::empty());
    let s = &c[c.find("/**** Streaming API *****/").expect("stream section")..];
    assert!(
        !s.contains("win_totIdx_"),
        "the rescan window keeps no buffer (#229)"
    );
    let step = s.split("TA_CDL3BLACKCROWS_StepImpl").nth(1).unwrap();
    let step = &step[..step.find("TA_CDL3BLACKCROWS_OpenImpl").unwrap_or(step.len())];
    let ring = "ring_ShadowVeryShortTrailingIdx_derived";
    let pos = "sp->ringPos_ShadowVeryShortTrailingIdx";
    let cap = "sp->ringCap_ShadowVeryShortTrailingIdx";
    let want = format!(
        "sp->{ring}[({pos} + {cap} - totIdx >= {cap}) ? \
         {pos} + {cap} - totIdx - {cap} : {pos} + {cap} - totIdx]"
    );
    assert!(
        step.contains(&want),
        "cursor-relative folded read, de-moduloed and with no lag term.\nwant: {want}\nstep: {step}"
    );
    // The trailing read in the SAME statement keeps its lag term and its `%`:
    // the two are different reads of one buffer and must not be conflated.
    assert!(
        step.contains(&format!(
            "sp->{ring}[({pos} + {cap} - sp->ringLag_ShadowVeryShortTrailingIdx - totIdx) % {cap}]"
        )),
        "the trailing read is unchanged"
    );
    // And the value the ring stores is the shape the window used to recompute.
    assert!(
        step.contains(&format!(
            "sp->{ring}[{pos}] = TA_STREAM_CANDLERANGE(ShadowVeryShort,inOpen,inHigh,inLow,inClose);"
        )),
        "one push per bar, from the same expression the fold matched"
    );
}

/// The C server's #240 state-equivalence comparators are generated by reading
/// `c_stream::state_struct_text` back and emitting one compare per declared
/// field. That is only drift-proof if the text is the very text the shipped
/// struct is emitted from — so pin the identity here, over the whole streaming
/// corpus.
///
/// Without this, a tier that grew a state field through some path
/// `state_struct_text` does not take would leave that field out of the compare
/// silently, and the leg would keep reporting `state_ok:1` while no longer
/// looking at the new state. The comparator's own generation already panics on
/// a pointer field it has no rule for; this covers the other direction, where
/// the field never reaches it at all.
#[test]
fn test_c_state_struct_text_is_the_emitted_struct() {
    let registry = make_registry();
    let helpers =
        common::make_helpers();
    let mut checked = 0usize;
    for name in discover_indicators() {
        let (func, enums) = load_indicator(&name);
        if !func.streaming {
            continue;
        }
        let c = backends::c::generate(&func, &enums, registry, helpers);
        let text = backends::c_stream::state_struct_text(&func, registry, &|callee| registry.tape_event(callee));
        assert!(
            text.contains(&format!("struct TA_{}_Stream {{", name.to_uppercase())),
            "{name}: state_struct_text produced no struct"
        );
        assert!(
            c.contains(&text),
            "{name}: the state struct the #240 comparators are built from is not \
             the one emitted into the shipped .c\n--- want ---\n{text}"
        );
        checked += 1;
    }
    assert!(
        common::sweep_filtered() || checked >= 200,
        "expected the streaming corpus, saw {checked}"
    );
}

/// The instruction-count bench cannot see a failed store forward, so a
/// constant double losing its separator from stepped state shows only as time.
/// CMO and RSI are where gcc 14 widened the constant's load; in DEMA the pad
/// also stops gcc packing the two stepped EMAs into one store.
#[test]
fn c_stream_constant_double_is_separated_from_stepped_state() {
    let registry = make_registry();
    let neighbours = |name: &str, field: &str| -> (String, String) {
        let (func, _enums) = load_indicator(name);
        let text = backends::c_stream::state_struct_text(&func, registry, &|callee| registry.tape_event(callee));
        let lines: Vec<&str> = text.lines().map(str::trim).collect();
        let at = lines
            .iter()
            .position(|l| *l == field)
            .unwrap_or_else(|| panic!("{name}: no `{field}` in\n{text}"));
        (lines[at - 1].to_string(), lines[at + 1].to_string())
    };
    for (name, field, before, after) in [
        ("cmo", "double kept;", true, false),
        ("rsi", "double kept;", true, false),
        ("dosc", "double kept;", true, true),
        ("dema", "double prevEMA2;", false, true),
    ] {
        let (prev, next) = neighbours(name, field);
        if before {
            assert!(prev.starts_with("double pad_"), "{name}: `{field}` follows `{prev}`");
        }
        if after {
            assert!(next.starts_with("double pad_"), "{name}: `{field}` is followed by `{next}`");
        }
    }
}

/// Every stream tier is represented in the shipped corpus.
///
/// The suites that reason per tier — this one, `peek_suite`, the four backends'
/// stream suites — each assume their tier is reachable, and a tier whose only
/// function stopped streaming would leave those checks passing over nothing.
///
/// This was the corpus half of a layout gate that pinned the range head's
/// position, back when a `const void *` accessor read it by object
/// representation. `TA_<N>_OutRange` reads the members by name, so the position
/// is the compiler's business now and only the census is worth keeping.
#[test]
fn c_stream_every_tier_is_in_the_corpus() {
    let mut checked = 0usize;
    let mut tiers: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    for name in discover_indicators() {
        let (func, _enums) = load_indicator(&name);
        if !func.streaming {
            continue;
        }
        let registry = make_registry();
        let resolved = func.resolved_for(ir::Lang::C);
        let plan = streaming::validate_streamable(&resolved, registry).expect("streamable");
        tiers.insert(format!("{:?}", std::mem::discriminant(&plan)));
        checked += 1;
    }
    assert!(
        common::sweep_filtered() || checked >= 200,
        "expected the streaming corpus, saw {checked}"
    );
    if !common::sweep_filtered() {
        assert_eq!(tiers.len(), 5, "all five stream tiers must be covered, saw {}", tiers.len());
    }
}

/// The per-bar transition tier is spelled `_StepImpl` in all four backends
/// (#250) — `_Impl` for the numerics, leaving `_Internal` to mean a variant of
/// an entry point. It was three different words before: `_StepInternal` in C,
/// `_step_internal` in Rust, `_StreamStep` in Java and C#.
///
/// A name pin rather than a behavioural one, because a name is all this is: the
/// tier is private in every backend, so no runtime gate can see the spelling —
/// measured, renaming the C# emitter's method left the whole generator suite
/// green, and only the C# compiler would have objected.
///
/// Both directions per backend, and on every call site the backend has, so a
/// half-applied rename (a definition the callers no longer name, or a Peek left
/// on the old word) fails rather than passing on the half that moved. Every
/// backend names exactly one call site, because their `peek` runs a frame inline
/// rather than the step on a copy.
#[test]
fn the_transition_tier_is_step_impl_in_every_backend() {
    // SMA's own `stream` flag, not one forced on here: a test that sets the flag
    // itself still renders a stream section after the flag is dropped from the
    // YAML, and would keep asserting names on output nothing ships.
    let (func, enums) = load_indicator("sma");
    assert!(func.streaming, "sma must carry the `stream` flag");
    let registry = make_registry();
    let helpers = HelperRegistry::empty();

    let c = backends::c::generate(&func, &enums, registry, &helpers);
    let rust = backends::rust_lang::generate(&func, &enums, registry, &helpers);
    let java = backends::java::generate(&func, &enums, registry, &helpers);
    let csharp = backends::csharp::generate(&func, &enums, registry, &helpers);
    let ts = backends::ts::generate(&func, &enums, registry, &helpers);
    let go = backends::go::generate(&func, &enums, registry, &helpers);

    // (backend, source, definition, call sites, the retired word)
    let cases: [(&str, &str, &str, &[&str], &str); 5] = [
        (
            "c",
            &c,
            "static void TA_SMA_StepImpl( struct TA_SMA_Stream *sp,",
            &["TA_SMA_StepImpl( stream, inReal, outReal );"],
            "StepInternal",
        ),
        (
            "rust",
            &rust,
            // No `&self`: SMA's step reads nothing from `Core`, and a step that
            // does reads only the `cs_<setting>` parameters its handle carries
            // (issue #274).
            "fn sma_step_impl(sp: &mut SmaStreamState,",
            &["Core::sma_step_impl(&mut self.state,"],
            "step_internal",
        ),
        (
            "java",
            &java,
            "void smaStepImpl( SmaStream sp,",
            &["Core.smaStepImpl(this,"],
            "StreamStep",
        ),
        (
            "csharp",
            &csharp,
            "private static void SmaStepImpl( SmaStream sp,",
            // Only `Update`'s. `Peek` runs a frame inline and calls no step.
            &["Core.SmaStepImpl(this,"],
            "StreamStep",
        ),
        (
            "ts",
            &ts,
            // Module-local: no tier is public, and a TS `private` member is out
            // of a module-level function's reach.
            "\nfunction smaStepImpl(sp: SmaStream,",
            // Only the cold update's: `update` and `step` hold the step themselves.
            &["  smaStepImpl(sp, real);"],
            "StreamStep",
        ),
    ];

    for (lang, src, def, calls, retired) in cases {
        assert_eq!(
            src.matches(def).count(),
            1,
            "{lang}: exactly one transition definition named `{def}`"
        );
        for call in calls {
            assert!(src.contains(call), "{lang}: a call site must name `{call}`");
        }
        // Paired with the positives above: this is the word the rename retired,
        // so it discriminates only while the positives hold.
        assert!(!src.contains(retired), "{lang}: `{retired}` is the retired spelling");
    }

    // Go is the stated exception: the step runs inside `Update`, so SMA has no
    // transition tier. A step another frame calls keeps it, under the same word.
    assert!(!go.contains("func smaStepImpl("), "go: a step only `Update` runs is not a function of its own");
    let update = &go[go.find("func (sp *SMAStream) Update(").expect("go: SMA's Update")..];
    let update = &update[..update.find("\n}\n").expect("go: Update closes")];
    assert!(update.contains("sp.periodTotal"), "go: SMA's transition runs inside Update:\n{update}");
    let (mavp, mavp_enums) = load_indicator("mavp");
    let go_mavp = backends::go::generate(&mavp, &mavp_enums, registry, &helpers);
    assert_eq!(go_mavp.matches("\nfunc mavpStepImpl(sp *MAVPStream,").count(), 1, "go: MAVP's fill calls its step");
    assert!(go_mavp.contains("err := mavpStepImpl(sp, inReal, inPeriods); err != nil"), "go: so its Update calls it too");
    assert!(!go.contains("StreamStep") && !go_mavp.contains("StreamStep"), "go: `StreamStep` is the retired spelling");
}

/// The clamp and its history re-check are ONE edit, in all four backends.
///
/// The identity arms resolve their own anchor — the lookback, moved up to
/// `startIdx` — and then have to test the history against the CLAMPED value.
/// Clamping and then testing the PRE-clamp anchor lets an anchor the history
/// does not reach through, and the count published is `historyLen - anchor`:
/// negative in C, Java and C#, a `usize` underflow in Rust. That is the defect
/// this branch shipped and 96d1052f8 fixed.
///
/// Pinned in the generator rather than behaviourally, because outside Rust the
/// guard is not reachable from the public API: the public openers pass
/// `startIdx = 0`, where the clamp is a no-op, and the only caller that anchors
/// is the `_OpenInternal` seam — contracted on `startIdx <= endIdx`, whose
/// transcribed bodies index before they check. Driving it out of contract is
/// undefined, not a rejection; measured, `TA_AD_OpenInternal(45, 40)` segfaults
/// under ASan. Rust's case IS publicly reachable (its MAVP has no own-lookback
/// precheck) and is covered behaviourally by
/// `an_anchor_past_the_history_is_insufficient_history`.
#[test]
fn identity_anchor_clamps_before_it_rechecks_in_every_backend() {
    let (func, enums) = load_indicator("ma");
    let registry = make_registry();
    let helpers =
        common::make_helpers();

    // (backend, emitted text, clamp needle, re-check needle)
    let c = backends::c::generate(&func, &enums, registry, helpers);
    let rust = backends::rust_lang::generate(&func, &enums, registry, helpers);
    let java = backends::java::generate(&func, &enums, registry, helpers);
    let csharp = backends::csharp::generate(&func, &enums, registry, helpers);
    let ts = backends::ts::generate(&func, &enums, registry, helpers);
    let go = backends::go::generate(&func, &enums, registry, helpers);
    let cases: [(&str, &str, &str, &str); 6] = [
        ("c", &c, "if( startIdx > fillLb ) fillLb = startIdx;", "if( historyLen < fillLb + 1 )"),
        (
            "rust",
            &rust,
            "let fillLb = if startIdx > fillLb { startIdx } else { fillLb };",
            "if historyLen < fillLb + 1 {",
        ),
        ("java", &java, "if( startIdx > fillLb ) fillLb = startIdx;", "if( historyLen < fillLb + 1 )"),
        ("csharp", &csharp, "if( startIdx > fillLb ) fillLb = startIdx;", "if( historyLen < fillLb + 1 )"),
        ("ts", &ts, "if (startIdx > fillLb) {\n      fillLb = startIdx;\n    }", "if (historyLen < fillLb + 1) {"),
        ("go", &go, "if startIdx > fillLb {", "if historyLen < fillLb+1 {"),
    ];
    // Every TS assignment of the anchor is the conditional clamp walked below.
    assert_eq!(
        ts.matches("fillLb = startIdx;").count(),
        ts.matches(cases[4].2).count(),
        "ts: an anchor assignment is not the conditional clamp"
    );

    let mut checked = 0usize;
    for (lang, src, clamp, recheck) in cases {
        // Every clamp in the file must be followed by its re-check before the
        // next clamp — walking them pairwise rather than taking the first of
        // each, because the same two lines are emitted by more than one arm and
        // a first-occurrence check is satisfied by whichever arm is still right.
        let mut from = 0usize;
        let mut seen = 0usize;
        while let Some(i) = src[from..].find(clamp) {
            let at = from + i;
            let rest = &src[at + clamp.len()..];
            let next_clamp = rest.find(clamp).unwrap_or(rest.len());
            let next_recheck = rest
                .find(recheck)
                .unwrap_or_else(|| panic!("{lang}: a clamp at byte {at} has no re-check after it"));
            assert!(
                next_recheck < next_clamp,
                "{lang}: the clamp at byte {at} is not followed by its history re-check before \
                 the next clamp — clamping and then testing the PRE-clamp anchor is the defect"
            );
            seen += 1;
            from = at + clamp.len();
        }
        assert!(seen >= 1, "{lang}: MA emits no startIdx clamp at all");
        checked += 1;
    }
    assert_eq!(checked, 6, "every backend must be covered");
}

/// The #241 range leg's per-site ratchet, pinned across every server at once.
///
/// Each server declares the SET of range-compare sites it has as
/// `range_sites_all`; the driver ORs what actually fired across the run and
/// requires exactly that set. Two drifts fail OPEN and are what this catches:
///
///   * a site emitted but left out of the declared set — the fired mask then
///     carries a bit the ratchet never demands, so the new site can die
///     unnoticed;
///   * a site that reuses an existing bit — its death is masked by the other.
///
/// Neither is visible at run time: both leave a mask that satisfies the driver.
/// So the check is on the emitted text — the set of bits a server actually ORs
/// in must be exactly the set it declares.
///
/// The sets differ, which is why the declaration is a mask and not a count (see
/// `SvRangeSite`): every server but Rust reaches the anchored `_OpenInternal`
/// seam, so Rust's set is a strict subset, and a count could not say WHICH sites
/// it has.
#[test]
fn sv_range_sites_mask_matches_the_declared_set() {
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
    let enums = parser::enums::load_enums(&base.join("enums.yaml"));
    let funcs: Vec<ir::FuncDef> =
        common::discover_indicators_with_callees().iter().map(|n| load_indicator(n).0).collect();

    // Fill = 1, Prefix = 2, Anchored = 4, Copy = 8, Advance = 16.
    let servers = [
        ("c", ta_codegen_lib::server_gen::generate_c_server(&funcs, &enums), 1 | 2 | 4 | 8 | 16u32),
        ("java", ta_codegen_lib::server_gen::generate_java_server(&funcs, &enums), 1 | 2 | 4 | 8 | 16),
        ("csharp", ta_codegen_lib::server_gen::generate_csharp_server(&funcs, &enums), 1 | 2 | 4 | 8 | 16),
        ("rust", ta_codegen_lib::server_gen::generate_rust_server(&funcs, &enums), 1 | 2 | 8 | 16),
        ("ts", ta_codegen_lib::server_gen::generate_ts_server(&funcs, &enums), 1 | 2 | 4 | 8 | 16),
        ("go", ta_codegen_lib::server_gen::generate_go_server(&funcs, &enums), 1 | 2 | 8 | 16),
    ];

    for (lang, src, want_all) in servers {
        // What the server tells the driver about itself.
        let decl = format!("\\\"range_sites_all\\\":{want_all}");
        let decl_plain = format!("\"range_sites_all\":{want_all}");
        assert!(
            src.contains(&decl) || src.contains(&decl_plain),
            "{lang}: server does not declare range_sites_all = {want_all}"
        );

        // What it actually ORs in. Collect every `rangeSites |= N` / `range_sites |= N`.
        let mut bits: std::collections::BTreeSet<u32> = std::collections::BTreeSet::new();
        for needle in ["rangeSites |= ", "range_sites |= "] {
            let mut from = 0usize;
            while let Some(i) = src[from..].find(needle) {
                let at = from + i + needle.len();
                let digits: String = src[at..].chars().take_while(char::is_ascii_digit).collect();
                assert!(!digits.is_empty(), "{lang}: unparsable site bit at byte {at}");
                bits.insert(digits.parse().expect("site bit is a number"));
                from = at;
            }
        }
        let want: std::collections::BTreeSet<u32> =
            (0..32u32).map(|b| 1u32 << b).filter(|b| want_all & b != 0).collect();
        assert_eq!(
            bits, want,
            "{lang}: the site bits the server sets do not match the set it declares. \
             A bit outside the set is a site the ratchet never demands; a missing bit is a site \
             whose death nothing would see."
        );
    }
}

/// The #240 state-equivalence leg, pinned where #229 taught us to pin: as the
/// EMITTED text of the comparison, not as the election that produced it.
///
/// Two properties, and both were false at some point while this was written:
///   * one comparator per streaming function — the set closes under a fixpoint
///     over sub-handles, so a callee losing its comparator silently drops every
///     caller's leg with it;
///   * the ring compare is LOGICAL (rotated by each handle's own cursor), not
///     slot-by-slot. Slot-by-slot failed 90 of 175 functions on nothing but the
///     rotation: the plain oldest-slot layout re-bases every open to phase 0
///     while an update just advances the cursor. A future "simplification" back
///     to `ring[k] == ring[k]` would turn the leg permanently red, and the
///     obvious fix for THAT is to delete the leg.
#[test]
fn test_c_server_state_equivalence_leg() {
    let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
    let enums = parser::enums::load_enums(&base.join("enums.yaml"));
    let funcs: Vec<ir::FuncDef> = common::discover_indicators_with_callees()
        .iter()
        .map(|n| load_indicator(n).0)
        .collect();
    let streaming: Vec<&ir::FuncDef> = funcs.iter().filter(|f| f.streaming).collect();
    assert!(
        common::sweep_filtered() || streaming.len() >= 200,
        "expected the streaming corpus, saw {}",
        streaming.len()
    );
    let srv = ta_codegen_lib::server_gen::generate_c_server(&funcs, &enums);

    for f in &streaming {
        let n = &f.name;
        assert!(
            srv.contains(&format!("static int sv_steq_TA_{n}( const struct TA_{n}_Stream *a,")),
            "{n}: no state-equivalence comparator — the fixpoint dropped it"
        );
        assert!(
            srv.contains(&format!("if( sv_steq_TA_{n}( st, stEq, &stateWhat, &svZsign ) ) stateOk = 0;")),
            "{n}: comparator emitted but the leg never calls it"
        );
    }

    if common::sweep_filtered() {
        return;
    }
    // CDLPIERCING: two shifted windows of ONE setting over one derived ring:
    // the #229 fold's own shape, and the reason the leg exists.
    let body = srv
        .split("static int sv_steq_TA_CDLPIERCING( const struct TA_CDLPIERCING_Stream *a, const struct TA_CDLPIERCING_Stream *b, const char **w, int *z )\n{")
        .nth(1)
        .expect("CDLPIERCING comparator body");
    let body = &body[..body.find("\n}").expect("comparator end")];
    for want in [
        // the running totals, both windows, bitwise
        "for( k = 0; k < 2; k++ ) if( sv_xtier_ne(a->BodyLongPeriodTotal[k], b->BodyLongPeriodTotal[k], z) )",
        // the ring, rotated by each handle's own cursor
        "ia = (a->ringPos_BodyLongTrailingIdx + k) % a->ringCap_BodyLongTrailingIdx;",
        "ib = (b->ringPos_BodyLongTrailingIdx + k) % b->ringCap_BodyLongTrailingIdx;",
        "if( sv_xtier_ne(a->ring_BodyLongTrailingIdx_derived[ia], b->ring_BodyLongTrailingIdx_derived[ib], z) )",
        // the produced-bar range (#241): a leading scalar, so the comparator
        // picks it up with no rule of its own — and Open(P)+k updates and
        // Open(P+k) must agree on it, which is what makes it worth comparing.
        "if( a->outRangeBegIdx != b->outRangeBegIdx )",
        "if( a->outRangeCount != b->outRangeCount )",
        // the carried bar, and the ring geometry
        "if( sv_xtier_ne(a->lag1_inClose, b->lag1_inClose, z) )",
        "if( a->ringCap_BodyLongTrailingIdx != b->ringCap_BodyLongTrailingIdx )",
    ] {
        assert!(body.contains(want), "CDLPIERCING comparator missing:\n  {want}\nbody:\n{body}");
    }
    // The previous bar's ranges carried in scalars beside the ring, compared bitwise.
    let cat = srv
        .split("static int sv_steq_TA_CDLCOUNTERATTACK( const struct TA_CDLCOUNTERATTACK_Stream *a, const struct TA_CDLCOUNTERATTACK_Stream *b, const char **w, int *z )\n{")
        .nth(1)
        .expect("CDLCOUNTERATTACK comparator body");
    let cat = &cat[..cat.find("\n}").expect("comparator end")];
    for want in [
        "if( sv_xtier_ne(a->BodyLongPeriodTotalRange1, b->BodyLongPeriodTotalRange1, z) )",
        "if( sv_xtier_ne(a->BodyLongPeriodTotalTrailRange1, b->BodyLongPeriodTotalTrailRange1, z) )",
    ] {
        assert!(cat.contains(want), "CDLCOUNTERATTACK comparator missing:\n  {want}\nbody:\n{cat}");
    }
    // A ring that lags its cursor carries the lag as geometry, compared like the cap.
    let dcc = srv
        .split("static int sv_steq_TA_CDLDARKCLOUDCOVER( const struct TA_CDLDARKCLOUDCOVER_Stream *a, const struct TA_CDLDARKCLOUDCOVER_Stream *b, const char **w, int *z )\n{")
        .nth(1)
        .expect("CDLDARKCLOUDCOVER comparator body");
    let dcc = &dcc[..dcc.find("\n}").expect("comparator end")];
    assert!(
        dcc.contains("if( a->ringLag_BodyLongTrailingIdx != b->ringLag_BodyLongTrailingIdx )"),
        "CDLDARKCLOUDCOVER comparator does not compare the ring's lag:\n{dcc}"
    );
    // The cursor itself is the ring's PHASE, absorbed by the rotation above.
    // Comparing it directly is the 90-of-175 mistake.
    assert!(
        !body.contains("if( a->ringPos_BodyLongTrailingIdx != b->ringPos_BodyLongTrailingIdx )"),
        "the ring cursor must not be compared directly — it is the phase the rotation absorbs"
    );
    // The Peek scratch mirror is not state: Peek is the only writer, so it holds
    // malloc leftovers on a handle Peek has not been called on.
    assert!(
        !body.contains("ringMirror_BodyLongTrailingIdx_derived["),
        "the Peek mirror must not be compared"
    );

    // AROON: the extrema automaton reads only the live window, never the
    // power-of-two slack above it (never written, so it is malloc leftovers).
    let ar = srv
        .split("static int sv_steq_TA_AROON( const struct TA_AROON_Stream *a, const struct TA_AROON_Stream *b, const char **w, int *z )\n{")
        .nth(1)
        .expect("AROON comparator body");
    assert!(
        ar.contains("for( k = 0; k < a->xCap; k++ )")
            && ar.contains("ix = (a->trailingIdx - 1 + a->xPhys + k) & a->xMask;"),
        "AROON must compare exactly the xCap live slots, not the xPhys allocation"
    );
}

/// The names `regtest_vmath_batch` answers for, read from the array its body
/// names.
fn harness_vmath_list(test_util: &str) -> Option<std::collections::BTreeSet<String>> {
    let (at, _) = test_util.match_indices("regtest_vmath_batch(").find(|(i, _)| {
        let rest = &test_util[*i..];
        rest.find(')').is_some_and(|close| rest[close + 1..].trim_start().starts_with('{'))
    })?;
    let body = &test_util[at..];
    let body = &body[..body.find("\n}").expect("regtest_vmath_batch closes")];
    let is_ident = |c: char| c.is_alphanumeric() || c == '_';
    let list = test_util.match_indices("[]").find_map(|(i, brackets)| {
        let init = test_util[i + brackets.len()..].trim_start().strip_prefix('=')?;
        let init = init.trim_start().strip_prefix('{')?;
        let name_at = test_util[..i].rfind(|c: char| !is_ident(c)).map_or(0, |p| p + 1);
        let name = &test_util[name_at..i];
        let read = body.match_indices(name).any(|(j, _)| {
            !body[..j].ends_with(is_ident) && !body[j + name.len()..].starts_with(is_ident)
        });
        (!name.is_empty() && read).then(|| &init[..init.find("};").expect("the array closes")])
    });
    let list = list.expect(
        "regtest_vmath_batch reads no `<name>[] = { .. };` array of names in test_util.c: \
         teach this test where the list now lives",
    );
    Some(list.split('"').skip(1).step_by(2).map(str::to_string).collect())
}

/// The functions whose committed Rust calls a kernel, and vForce's names for
/// the routines they ask for. Each has two such loops: batch and the opener.
fn rust_vmath_loops(dir: &Path) -> (std::collections::BTreeSet<String>, std::collections::BTreeSet<String>) {
    let (mut funcs, mut routines) = (std::collections::BTreeSet::new(), std::collections::BTreeSet::new());
    for entry in std::fs::read_dir(dir).expect("the Rust functions").flatten() {
        let text = std::fs::read_to_string(entry.path()).expect("readable");
        let calls: Vec<&str> = text.split("vmath::kernel(ta_lib_dispatch::vmath::Function::").skip(1).collect();
        if calls.is_empty() {
            continue;
        }
        let file = entry.file_name().to_string_lossy().into_owned();
        assert_eq!(calls.len(), 2, "{file}: the batch loop and the opener's each take the kernel");
        funcs.insert(file.trim_end_matches(".rs").to_uppercase());
        for call in calls {
            routines.insert(format!("vv{}", call.split(')').next().expect("the call closes").to_lowercase()));
        }
    }
    (funcs, routines)
}

/// The Rust server spells `sv_step_ne` where a step's value meets a batch
/// value, and nowhere else: see the C half below.
fn assert_rust_server_step_legs(srv: &str, funcs: &[ir::FuncDef], kernel: &std::collections::BTreeSet<String>) {
    let mut seen = std::collections::BTreeSet::new();
    for f in funcs.iter().filter(|f| f.streaming) {
        let sn = ta_codegen_lib::backends::common::snake_words(&f.name);
        let body = |head: String| {
            let at = srv.find(&head).unwrap_or_else(|| panic!("no `{head}` in the Rust server"));
            &srv[at..at + srv[at..].find("\n}\n").expect("the function closes")]
        };
        let steps = [body(format!("fn sv_{sn}(")), body(format!("fn ride_{sn}("))]
            .map(|b| b.matches("sv_step_ne(").count());
        if steps == [0, 0] {
            continue;
        }
        let reals = f.outputs.iter().filter(|o| o.param_type != ir::ParamType::Integer).count();
        assert_eq!(steps, [4 * reals, 2 * reals], "{sn}: the Update leg, the three fork compares and the ride's Update bars after each open");
        seen.insert(f.name.clone());
    }
    assert_eq!(&seen, kernel, "the Rust server's step lane is not the kernel functions'");
}

/// The functions whose batch loop is a vector kernel on one platform are one
/// set, held in four places: the kernel loops of the committed C and Rust, the
/// routines each of the two binds, the C and Rust server legs that spell
/// `sv_step_ne`, and the harness's list. Where there is no kernel all four are
/// inert, so a drift shows on no platform a PR runs on: a name too many loosens
/// that function's compares for nothing, a name too few is red there alone.
///
/// Which legs spell it is the other half. `sv_step_ne` is `sv_xtier_ne` where
/// there is no kernel, so moving the fill, Open or anchored compare onto it
/// changes no token there, and on the kernel platform drops the only check
/// that every element is one function of one value.
#[test]
fn the_vmath_class_is_one_set_and_only_its_step_legs_take_the_lane() {
    if common::sweep_filtered() {
        return;
    }
    use std::collections::BTreeSet;
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let read = |rel: &str| {
        std::fs::read_to_string(root.join(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
    };

    let (mut in_c, mut bound) = (BTreeSet::new(), BTreeSet::new());
    for entry in std::fs::read_dir(root.join("src/ta_func")).expect("src/ta_func").flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        let Some(name) = file.strip_prefix("ta_").and_then(|n| n.strip_suffix(".c")) else {
            continue;
        };
        let text = std::fs::read_to_string(entry.path()).expect("readable");
        for call in text.split("TA_VMATH_MAP(").skip(1) {
            in_c.insert(name.to_string());
            let kernel = call.split(',').next().expect("a first argument").trim();
            bound.insert(format!("vv{kernel}"));
        }
        // The batch loop, the float twin and the open tier each take the kernel. A
        // tier that renders a plain loop loses it where no run on this platform shows.
        let sites = text.matches("TA_VMATH_MAP(").count();
        assert!(sites == 0 || sites == 3, "{file}: {sites} TA_VMATH_MAP loop(s), want 3");
    }
    assert!(!in_c.is_empty(), "no committed src/ta_func/*.c renders TA_VMATH_MAP");

    // TA_GetRuntimeInfo reports the kernel as loaded when every routine in the library's
    // list is. A loop that binds a routine outside the list is never bound at all.
    let global = read("src/ta_common/ta_global.c");
    let (_, list) = global.split_once("vmathRoutine[] =").expect("ta_global.c holds vmathRoutine[]");
    let mut rest = &list[..list.find("};").expect("vmathRoutine[] ends")];
    let mut entries = String::new();
    while let Some((code, comment)) = rest.split_once("/*") {
        entries.push_str(code);
        rest = comment.split_once("*/").map_or("", |(_, after)| after);
    }
    entries.push_str(rest);
    let listed: BTreeSet<String> =
        entries.split('"').skip(1).step_by(2).map(str::to_string).collect();
    assert_eq!(
        bound, listed,
        "the routines the committed loops bind are not the ones TA_Initialize loads"
    );

    let (in_rust, bound_by_rust) = rust_vmath_loops(&root.join("ta_codegen/output/rust/library/src/ta_func"));
    assert_eq!(in_rust, in_c, "the functions whose Rust calls a kernel are not those whose C does");
    assert_eq!(bound_by_rust, bound, "Rust's loops ask for other routines than C's");
    let vmath = read("ta_codegen/output/rust/dispatch/src/vmath.rs");
    let between = |open: &str, close: &str| {
        let (_, rest) = vmath.split_once(open).unwrap_or_else(|| panic!("vmath.rs: no `{open}`"));
        rest[..rest.find(close).expect("the list ends")].to_string()
    };
    let variants: Vec<String> = between("pub enum Function {", "\n}")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("///"))
        .map(|l| format!("vv{}", l.trim_end_matches(',').to_lowercase()))
        .collect();
    let symbols: Vec<String> =
        between("const SYMBOLS", "];").split('"').skip(1).step_by(2).map(str::to_string).collect();
    assert_eq!(symbols, variants, "vmath.rs indexes SYMBOLS by Function: one order");
    assert_eq!(symbols.iter().cloned().collect::<BTreeSet<_>>(), bound, "Rust and C bind other routines");

    let fuzz_data = read("src/tools/ta_regtest/fuzz_data.h");
    let steps = fuzz_data
        .lines()
        .find_map(|l| l.strip_prefix("#define FUZZ_VMATH_MAX_STEPS "))
        .expect("fuzz_data.h states the bound");
    assert!(
        read("ta_codegen/generator/templates/rust/fuzz.rs").contains(&format!("abs_diff(b.to_bits()) <= {}\n", steps.trim())),
        "the Rust server's step lane is not held to C's FUZZ_VMATH_MAX_STEPS"
    );

    let base = root.join("ta_codegen/input");
    let enums = parser::enums::load_enums(&base.join("enums.yaml"));
    let funcs: Vec<ir::FuncDef> = discover_indicators().iter().map(|n| load_indicator(n).0).collect();
    let srv = ta_codegen_lib::server_gen::generate_c_server(&funcs, &enums);
    assert_rust_server_step_legs(&ta_codegen_lib::server_gen::generate_rust_server(&funcs, &enums), &funcs, &in_c);
    let body = |head: String| {
        let at = srv.find(&head).unwrap_or_else(|| panic!("no `{head}` in the C server"));
        &srv[at..at + srv[at..].find("\n}\n").expect("the function closes")]
    };
    let mut in_server = BTreeSet::new();
    for f in funcs.iter().filter(|f| f.streaming) {
        let n = &f.name;
        let verify = body(format!("static SV_NOINLINE void sv_verify_{n}("));
        let state = body(format!("static int sv_steq_TA_{n}( const struct TA_{n}_Stream *a, const struct TA_{n}_Stream *b, const char **w, int *z )\n{{"));
        let ride = body(format!("static void sr_{n}( "));
        let steps = [verify, state, ride].map(|b| b.matches("sv_step_ne(").count());
        if steps == [0, 0, 0] {
            assert!(!verify.contains("SV_STEP_EXACT"), "{n}: an exact window with no lane to close");
            continue;
        }
        in_server.insert(n.clone());

        let reals: Vec<usize> = (0..f.outputs.len())
            .filter(|&i| f.outputs[i].param_type != ir::ParamType::Integer)
            .collect();
        assert_eq!(
            steps,
            [4 * reals.len(), reals.len(), 2 * reals.len()],
            "{n}: per real output the lane is the Update leg and the three fork compares, the \
             `cur_` field, and the ride's Update bars after each open"
        );
        for (slot, i) in reals.iter().enumerate() {
            for (leg, kept) in [
                ("fill", format!("sv_xtier_ne(sv_f{slot}[ft], sv_b{slot}[ft], &svZsign)")),
                ("Open", format!("sv_xtier_ne(v{i}, sv_b{slot}[(P - 1) - svBeg], &svZsign)")),
                ("anchored", format!("sv_xtier_ne(v{i}, sv_b{slot}[(svN - 1) - svBegS], &svZsign)")),
            ] {
                assert!(verify.contains(&kept), "{n}: the {leg} leg must stay `{kept}`");
            }
            for (leg, kept) in [
                ("Open bar", format!("sv_xtier_ne(sr_b{slot}[srOpenH - 1 - srBeg], srO{i}, &srBenign)")),
                ("fill", format!("sv_xtier_ne(sr_b{slot}[srK], sr_f{slot}[srK], &srBenign)")),
            ] {
                assert!(ride.contains(&kept), "{n}: the ride's {leg} must stay `{kept}`");
            }
        }
        let peek = format!(
            "SV_STEP_EXACT(1)\n                if( sv_steq_TA_{n}( stPk, stEq, &pkWhat, &svZsign ) ) {{ peekAll = 0; peekBad = pkWhat; }}\n                SV_STEP_EXACT(0)\n"
        );
        assert!(
            verify.contains(&peek),
            "{n}: the peek leg compares two opener-seeded handles and must hold `cur_` to bits"
        );
    }
    assert_eq!(
        in_server, in_c,
        "the functions whose C server legs spell sv_step_ne are not the ones whose committed C \
         renders TA_VMATH_MAP"
    );

    match harness_vmath_list(&read("src/tools/ta_regtest/test_util.c")) {
        Some(listed) => assert_eq!(
            listed, in_c,
            "regtest_vmath_batch's list in test_util.c is not the functions whose committed C \
             renders TA_VMATH_MAP"
        ),
        None => panic!(
            "src/tools/ta_regtest/test_util.c defines no regtest_vmath_batch this test can find, \
             so the harness's list is not compared"
        ),
    }

    // A frozen release has neither the kernel macro nor the stream structs.
    let leaked = common::first_line_a_ref_serve_build_compiles(
        &srv,
        &["sv_step_ne", "g_svVmath", "g_svStepExact", "SV_STEP_EXACT", "fuzz_vmath_near", "vmath\\\":"],
    );
    assert!(leaked.is_none(), "emitted outside `#ifndef TA_REF_SERVE`: {leaked:?}");
}

/// Pin HT_TRENDLINE: a rescan window over the RAW input (the padded-loop source
/// rewrite of `inReal[idx--]`), no circbuf, single output.
#[test]
fn test_c_ht_trendline_raw_price_window() {
    let s = ht_stream_section("ht_trendline");
    assert!(s.contains("double *win_i_inReal;"), "rescan window over raw inReal");
    assert!(!s.contains("cb_smoothPrice"), "no smoothPrice circbuf (removed, issue #88)");
    let step = s.split("TA_HT_TRENDLINE_StepImpl").nth(1).unwrap();
    let step = &step[..step.find("TA_HT_TRENDLINE_OpenImpl").unwrap_or(step.len())];
    assert!(step.contains("sp->win_i_inReal[sp->winPos_i + sp->winCap_i - i]"), "straight window read of bar today-i");
    assert!(step.contains("i < min(50,DCPeriodInt)"), "stops after the first DCPeriodInt bars");
    assert!(step.contains("*outReal= tempReal2;"), "unconditional trendline output");
}

/// Pin HT_TRENDMODE: the full HT union — WMA ring + smoothPrice circbuf + a
/// raw-price rescan window (separate counter j) + an INTEGER output.
#[test]
fn test_c_ht_trendmode_full_union() {
    let s = ht_stream_section("ht_trendmode");
    assert!(s.contains("double *ring_trailingWMAIdx_inReal;"), "WMA ring");
    assert!(s.contains("double *cb_smoothPrice;"), "smoothPrice circbuf");
    assert!(s.contains("double *win_j_inReal;"), "raw-price rescan window (counter j)");
    let step = s.split("TA_HT_TRENDMODE_StepImpl").nth(1).unwrap();
    let step = &step[..step.find("TA_HT_TRENDMODE_OpenImpl").unwrap_or(step.len())];
    assert!(step.contains("*outInteger="), "integer trend-mode output, unconditional");
    assert!(step.contains("sp->cb_smoothPrice[idx]"), "circbuf DC-phase read");
    assert!(step.contains("sp->win_j_inReal[sp->winPos_j + sp->winCap_j - j]"), "straight window trendline read");
    assert!(!step.contains("startIdx") && !step.contains("% 2"), "no cursor leak in the step");
}

/// Pin MAMA — an ordinary HT function (WMA ring + parity) with two real optional
/// params and two coupled outputs (mama/fama) written in a top-level gate.
#[test]
fn test_c_mama_two_outputs_and_params() {
    let s = ht_stream_section("mama");
    assert!(s.contains("double optInFastLimit;") && s.contains("double optInSlowLimit;"), "real params carried in the handle");
    assert!(s.contains("double mama;") && s.contains("double fama;"), "coupled mama/fama carried");
    let step = s.split("TA_MAMA_StepImpl").nth(1).unwrap();
    let step = &step[..step.find("TA_MAMA_OpenImpl").unwrap_or(step.len())];
    assert!(step.contains("if( sp->streamParity == 0 )"), "parity branch");
    assert!(step.contains("*outMAMA= mama;"), "MAMA line written unconditionally");
    assert!(
        step.contains("*outFAMA= fama;") || step.contains("*outFAMA= sp->fama;"),
        "FAMA line written unconditionally"
    );
    assert!(!step.contains("outFAMA != NULL"), "no FAMA store is guarded");
    assert!(step.contains("sp->cur_outFAMA = *outFAMA;"), "the value retain reads the sink back");
    assert!(step.contains("sp->optInFastLimit") && step.contains("sp->optInSlowLimit"), "params drive the adaptive alpha");
    assert!(!step.contains("startIdx") && !step.contains("% 2"), "no cursor leak in the step");
}

/// Pin MAVP — the last function and the campaign's one genuinely-new tier: a
/// moving average whose period varies per bar, streamed as a BANK of sub-MA
/// streams. Open builds `maxPeriod - minPeriod + 1` sub-streams (each via the
/// callee's OpenInternal) and detaches each from its own copy of the prices;
/// Update writes the bar into the shared tape, advances the whole bank in
/// lockstep and indexes by the clamped period; Peek previews only the selected
/// slot; Close frees the bank and the tape.
#[test]
fn test_c_mavp_period_bank() {
    let s = ht_stream_section("mavp");
    // Bank of sub-MA streams + scratch, sized at Open.
    assert!(s.contains("struct TA_MA_Stream **bank;"), "bank of sub-MA handles");
    assert!(s.contains("double *scratch;"), "per-slot lockstep output scratch");
    assert!(s.contains("sp->nBank = optInMaxPeriod - optInMinPeriod + 1;"), "one slot per possible period");
    assert!(s.contains("if( optInMinPeriod > optInMaxPeriod ) return TA_BAD_PARAM;"), "inverted window rejected");
    // Every sub-MA is seeded at the SHARED max-period lookback (matching batch),
    // NOT at its own lookback — else period < maxPeriod diverges. This bug fooled
    // every objective gate (the fuzz period-selector always clamped to maxPeriod);
    // pin the anchor so it can never regress.
    assert!(s.contains("lookbackTotal = TA_MA_Lookback( optInMaxPeriod, optInMAType );"), "shared max-period lookback anchor");
    assert!(s.contains("subStart = startIdx < lookbackTotal ? lookbackTotal : startIdx;"), "clamp start to the shared anchor");
    // Open: bank loop opening each period's sub-stream at subStart, all-freed-so-far on OOM.
    assert!(s.contains("TA_MA_OpenInternal( &sp->bank[k], inReal, subStart, historyLen, optInMinPeriod + k, optInMAType,"), "sub-open per period at the shared anchor, MAType forwarded");
    assert!(s.contains("if( retCode != TA_SUCCESS ) { TA_MAVP_Close( sp ); return retCode; }"), "frees sub-streams opened so far on failure");
    // Each slot drops its own copy of the prices as soon as it is open, and the
    // tape is sized strictly above the deepest lag any slot reads (#445).
    assert!(s.contains("slotReach = TA_MA_TapeDetach( sp->bank[k] );"), "every slot is detached from its own history");
    assert!(s.contains("while( size <= reach ) size <<= 1;"), "the tape is longer than the deepest lag");
    // Update: lockstep advance + clamp-indexed output.
    let upd = s.split("TA_RetCode TA_MAVP_Update(").nth(1).unwrap();
    let upd = &upd[..upd.find("TA_MAVP_Peek").unwrap_or(upd.len())];
    assert!(upd.contains("stream->tape[stream->tapePos] = inReal;"), "the bar enters the tape before any slot steps");
    assert!(upd.contains("for( k = 0; k < stream->nBank; k++ )") && upd.contains("TA_MA_StepTape( stream->bank[k], stream->tape, tapeBase, stream->tapeMask, inReal, &stream->scratch[k] );"), "advances the whole bank in lockstep");
    // The clamp compares in the REAL domain and narrows only once inside the
    // window (35a35d4b4): `(int)cpReal` on a value already known to be within
    // [min, max] cannot overflow, where narrowing first and clamping after
    // turned a huge positive period into the minimum.
    assert!(upd.contains("if( !(cpReal >= stream->optInMinPeriod) ) cp = stream->optInMinPeriod;")
            && upd.contains("else if( cpReal > stream->optInMaxPeriod ) cp = stream->optInMaxPeriod;")
            && upd.contains("else cp = (int)cpReal;"),
            "clamps the per-bar period in the real domain, then narrows");
    assert!(upd.contains("*outReal = stream->scratch[cp - stream->optInMinPeriod];"), "outputs the selected slot");
    // Peek: only the selected slot (non-committing).
    let peek = s.split("TA_MAVP_Peek").nth(1).unwrap();
    // Bounded at the next entry point, so the negative below reads Peek's body
    // alone rather than everything to the end of the section.
    let peek = &peek[..peek.find("TA_MAVP_Close").unwrap_or(peek.len())];
    assert!(peek.contains("TA_MA_PeekTape( stream->bank[cp - stream->optInMinPeriod], stream->tape,"), "peeks only the selected slot");
    assert!(!peek.contains("TA_MA_Update") && !peek.contains("StepTape") && !peek.contains("tape[stream->"), "peek never advances the bank or writes the tape");
    // Close frees every sub-stream + the arrays.
    assert!(s.contains("if( stream->bank[k] ) TA_MA_Close( stream->bank[k] );"), "close frees each sub-stream");
    // Window mode: exactly the window-evaluable types, and a bank-less handle
    // routes Update and Peek to the window.
    let wm = s.split("static int TA_MAVP_WindowMode(").nth(1).expect("window mode emitted");
    let wm = &wm[..wm.find("\n}").unwrap()];
    assert_eq!(wm.matches("case ").count(), 2, "{wm}");
    assert!(wm.contains("case TA_MAType_ALMA:") && wm.contains("case TA_MAType_DISABLED:"), "{wm}");
    assert!(upd.contains("if( !stream->bank ) return TA_MAVP_UpdateWindow( stream, inReal, inPeriods, outReal );"));
    // Both opens decide the mode before any bank exists; a wide band is only
    // cheap if they do, and no value gate can tell the two paths apart.
    for open in ["TA_MAVP_OpenInternal(", "TA_RetCode TA_MAVP_OpenAndFill("] {
        let body = s.split(open).nth(1).unwrap();
        let body = &body[..body.find("\n}").unwrap()];
        let gate = body.find("window = TA_MAVP_WindowMode( optInMAType );").expect("mode chosen");
        assert!(
            body.contains(&format!("if( optInMaxPeriod - optInMinPeriod + 1 < {} ) window = 0;", ta_codegen_lib::streaming::WINDOW_MIN_BAND)),
            "{open}: a narrow band keeps the bank"
        );
        let tape = body.find("retCode = TA_MAVP_TapeOpen( sp, inReal, historyLen, lookbackTotal );").expect("window tape");
        let bank = body.find("sp->bank = (struct TA_MA_Stream **)TA_Malloc(").expect("bank path");
        assert!(gate < tape && tape < bank, "{open}: the window arm precedes the bank");
    }
    assert!(peek.contains("if( !stream->bank ) return TA_MAVP_EvalWindow( stream, inReal, cp, outReal );"));
    // The value exists before the tape takes the bar: a failed evaluation
    // (allocation) must leave the handle as it was, and nothing at run time
    // provokes one.
    let uw = s.split("static TA_RetCode TA_MAVP_UpdateWindow(").nth(1).expect("window update emitted");
    let uw = &uw[..uw.find("\n}").unwrap()];
    let eval = uw.find("retCode = TA_MAVP_EvalWindow(").expect("evaluates");
    let bail = uw.find("if( retCode != TA_SUCCESS ) return retCode;").expect("returns on failure");
    let commit = uw.find("stream->tape[stream->tapePos] = inReal;").expect("commits the bar");
    assert!(eval < bail && bail < commit, "{uw}");
}

/// Pin the generated TRIMA dual-mode (if/else) stream section: the odd/even arms
/// are genuinely different but share identical rings, so the handle carries ONE
/// ring set + one StepImpl branching on the stored parity; the ring buffers are
/// freed by ReleaseImpl and mirrored in Peek.
#[test]
fn test_c_trima_dual_mode_rings_stream_section() {
    let (mut func, enums) = load_indicator("trima");
    func.streaming = true;
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);

    // Union struct: shared triangular-sum scalars + the SHARED rings (one set).
    assert!(
        c.contains("double *ring_middleIdx_inReal;") && c.contains("double *ring_trailingIdx_inReal;"),
        "shared middleIdx/trailingIdx rings (one set, both arms)"
    );
    assert!(c.contains("double numerator;"), "shared triangular-sum accumulator");
    assert_eq!(c.matches("TA_TRIMA_StepImpl( struct").count(), 1, "one StepImpl");
    assert!(
        c.contains("if( sp->optInTimePeriod % 2 == 1 )"),
        "step branches on the stored parity"
    );
    assert!(c.contains("TA_TRIMA_ReleaseImpl"), "ReleaseImpl frees the rings");
    // Both modes' rings are shared, so the peek frame carries ONE shadow pair
    // per ring across the two arms rather than a per-arm copy of the buffer.
    assert!(!c.contains("Mirror"), "the peek frame replaced the per-handle ring mirror");
}

/// The body of `TA_<NAME>_StepImpl`, brace-balanced. Ring slots are also
/// written during Open, so the per-bar stores have to be counted here alone.
fn step_impl_body(c: &str) -> String {
    let i = c.find("_StepImpl( struct").expect("a StepImpl definition");
    let j = c[i..].find('{').expect("StepImpl has a body") + i;
    let bytes = c.as_bytes();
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
    c[j..=k].to_string()
}

/// Every `sp->ring_X[sp->ringPos_Y] = Z;` store in a step body, tagged with the
/// id of the enclosing brace block.
///
/// The block tag is what keeps a dual-mode step honest: HMA emits the same
/// store in both arms of `if (period == 2 || period == 3) ... else ...`, which
/// is one store per path, not two per bar. Only repeats within a single
/// straight-line block are dead.
fn ring_slot_stores(step: &str) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    let mut stack = vec![0usize];
    let mut next_id = 0usize;
    for line in step.lines() {
        let l = line.trim();
        // The push writes through the step local it loads the position into,
        // before advancing it: the same slot as `[sp->ringPos_..]`.
        let l = l.replace("[ringPosL_", "[sp->ringPos_");
        if l.starts_with("sp->ring_") && l.contains("[sp->ringPos_") && l.ends_with(';') {
            out.push((*stack.last().expect("block stack"), l.clone()));
        }
        for ch in l.chars() {
            match ch {
                '{' => {
                    next_id += 1;
                    stack.push(next_id);
                }
                '}' => {
                    stack.pop();
                }
                _ => {}
            }
        }
    }
    out
}

#[test]
fn test_c_back_offset_ring_writes_the_current_bar_once() {
    // CDLONNECK's Equal average runs on the SHIFTED candle, so its ring uses the
    // absolute-mod (back > 0) layout: the transition prologue pre-writes the
    // current bar into slot `pos` so the runtime-lag-0 case reads it through the
    // same formula. Nothing between there and the end of the step moves
    // `ringPos`, so repeating that store before the advance is a dead store.
    //
    // `test_c_no_step_impl_stores_a_ring_slot_twice` sweeps the same
    // invariant over the whole streaming corpus; this one keeps a named witness
    // for the offset-ring layout, which is the shape that made the dead store
    // possible in the first place.
    let (mut func, enums) = load_indicator("cdlonneck");
    func.streaming = true;
    let c = backends::c::generate(&func, &enums, make_registry(), common::make_helpers());
    let step = step_impl_body(&c);

    // The ring is found by its POSITION variable, not by a hardcoded name. The
    // first version of this test spelled out `ring_EqualTrailingIdx_inOpen` and
    // friends; #229 then collapsed those four per-OHLC rings into one derived
    // ring holding the computed range, and the needle silently stopped matching
    // anything at all -- the assertion failed with a count of 0, not of 2. A
    // rename must not be able to turn this into a test of nothing, so the store
    // count is read off whatever the generator emits.
    let stores: Vec<String> = step
        .lines()
        .map(|l| l.trim().replace("[ringPosL_", "[sp->ringPos_"))
        .filter(|l| l.contains("[sp->ringPos_EqualTrailingIdx] ="))
        .collect();
    assert!(
        !stores.is_empty(),
        "no store into the Equal trailing ring: this test is looking at nothing"
    );
    let mut seen = std::collections::BTreeSet::new();
    for s in &stores {
        let ring = s.split('[').next().unwrap_or(s.as_str());
        assert!(
            seen.insert(ring),
            "stored twice per bar, with ringPos unmoved between: {s}"
        );
    }
}

#[test]
fn test_c_no_step_impl_stores_a_ring_slot_twice() {
    // Corpus sweep for the same invariant: one write per ring slot per block.
    let registry = make_registry();
    let helpers =
        common::make_helpers();
    let mut stepped = 0usize;
    let mut with_rings = 0usize;
    for name in discover_indicators() {
        let (func, enums) = load_indicator(&name);
        if !func.streaming {
            continue;
        }
        let c = backends::c::generate(&func, &enums, registry, helpers);
        if !c.contains("_StepImpl( struct") {
            continue;
        }
        let stores = ring_slot_stores(&step_impl_body(&c));
        let mut seen = std::collections::BTreeSet::new();
        for (block, s) in &stores {
            assert!(
                seen.insert((*block, s.clone())),
                "{name}: ring slot written twice in one straight-line block: {s}"
            );
        }
        stepped += 1;
        with_rings += usize::from(!stores.is_empty());
    }
    // Both floors matter: the first proves the sweep still walks the streaming
    // corpus, the second that it is actually looking at rings — a skip that
    // silently emptied `stores` would keep the first green on its own.
    assert!(
        common::sweep_filtered() || stepped >= 195,
        "expected the streaming corpus, saw {stepped}"
    );
    assert!(
        common::sweep_filtered() || with_rings >= 80,
        "expected the ring-carrying corpus, saw {with_rings}"
    );
}

/// Pin the generated MIDPRICE stream section: batch runs the block scan and the
/// stream runs `midprice_ALT1`'s T4 extrema automaton — one StepImpl, no
/// mode branch, and no trace of the block scan inside the Open.
///
/// Every check here asserts on a string the generator DOES produce, in both
/// directions — present in the batch tier, absent from the Open. An
/// absence-only assertion starts passing for free the day the generator stops
/// emitting the string it looks for, and says nothing from then on.
#[test]
fn test_c_midprice_stream_uses_the_declared_alternate() {
    let (mut func, enums) = load_indicator("midprice");
    func.streaming = true;
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);

    assert!(c.contains("struct TA_MIDPRICE_Stream {"), "state struct");
    assert!(
        c.contains("double *x_inHigh;") && c.contains("double *x_inLow;"),
        "T4 extrema rings for high/low"
    );
    assert_eq!(c.matches("TA_MIDPRICE_StepImpl( struct").count(), 1, "one StepImpl");
    assert!(
        c.contains("*outReal= (sp->highest + sp->lowest) / 2.0;"),
        "midprice combine in the extrema step"
    );
    // The generated section names the alternate it was built from.
    assert!(
        c.contains("/* Using midprice_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */"),
        "the stream section must name the alternate it resolved to"
    );

    // ...and the marker must be telling the truth. A marker is derived from the
    // resolution, so on its own it would agree with a resolver that picked the
    // wrong body; these check the emitted CODE. The block scan's scratch and
    // block cursor appear in the batch tier and nowhere in the Open.
    let (batch, open) = c
        .split_once("TA_MIDPRICE_OpenImpl")
        .expect("the merged open numerics emitted");
    for marker in ["sufHighest", "preHighest", "blockNext"] {
        assert!(
            batch.contains(marker),
            "batch tier lost the block scan (`{marker}` absent) — the BATCH cell should \
             resolve to the base body"
        );
        assert!(
            !open.contains(marker),
            "`{marker}` reached the Open: the STREAM cell resolved to the block scan, not to \
             midprice_ALT1"
        );
    }
    // The automaton's own state, conversely, must be there.
    assert!(open.contains("highestIdx"), "the alternate's cached-extremum index");
}

/// Pin the generated STOCH composed stream section: producer extrema state +
/// typed sub handles; Open opens each sub-stream on the materialized series
/// BEFORE the batch call that consumes it (in-place smoothing overwrites the
/// raw %K right there — order is the contract); the update frame pipelines
/// through sub-Update and the peek frame through sub-Peek.
#[test]
fn test_c_stoch_composed_stream_section() {
    let (mut func, enums) = load_indicator("stoch");
    func.streaming = true;
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);
    let stream = &c[c.find("/**** Streaming API *****/").expect("stream section")..];

    // Handle: producer extrema + typed subs (no routing flag: the frames are
    // separate functions, so `update` tests nothing per sub-call).
    assert!(!stream.contains("peekMode"));
    assert!(stream.contains("TA_MA_Stream *sub0;"));
    assert!(stream.contains("TA_MA_Stream *sub1;"));

    // STOCH is the one shipped function that exercises BOTH sides of the
    // issue-#192 fusion rule, which is why this assertion lives here:
    //
    //   sub0's %K smoothing is IN PLACE — `TA_MA( .., tempBuffer, .., tempBuffer )`
    //   — so it must stay UNFUSED. A fused open would write tempBuffer during
    //   the warm-up pass while the sub-MA's own capture epilogue still has to
    //   read its input tail out of it, corrupting the handle.
    //
    //   sub1's %D writes a distinct destination, so it fuses: one pass that
    //   both warms the handle and fills sc_outSlowD, instead of a warm pass
    //   plus a batch call recomputing the same numbers.
    let sub0 = stream.find("subRc = TA_MA_OpenInternal( &sub0, tempBuffer").expect("sub0 open (must stay unfused: in-place)");
    let ma1 = stream.find("retCode = TA_MA(slowKIdx,outIdx - 1,tempBuffer").expect("in-place smoothing");
    let sub1 = stream.find("subRc = TA_MA_OpenAndFillInternal( &sub1, tempBuffer").expect("sub1 open (must be fused)");
    assert!(sub0 < ma1 && ma1 < sub1, "sub-open ordering");
    // The fused sub1 replaced the %D batch call outright: nothing recomputes it.
    assert!(
        !stream.contains("optInSlowD_MAType,&dummyBegIdx,&dummyNBElement,sc_outSlowD"),
        "%D batch sub-call survived the fusion"
    );
    // Params trail the handle+history in the new Open order (input, optional, output).
    // The unfused sub0 still ends in the initial-output dummy; the fused sub1
    // carries the batch call's own out-meta and destination instead.
    assert!(stream.contains("optInSlowK_Period, optInSlowK_MAType, &subOpenDummy"), "slowK params forwarded to sub0 open");
    assert!(stream.contains("optInSlowD_Period, optInSlowD_MAType, &dummyBegIdx, &dummyNBElement, sc_outSlowD"), "slowD params + fill target forwarded to sub1 open");

    // Out-meta pointers mapped to the dummies in the transcription (the
    // Open signature has no outBegIdx/outNBElement).
    assert!(stream.contains("&dummyBegIdx,&dummyNBElement"));
    assert!(!stream.contains(",outBegIdx,"), "raw out-meta arg leaked");

    // Two bodies: the update frame drives sub-Update, the peek frame sub-Peek.
    assert!(stream.contains("TA_MA_Peek( (const TA_MA_Stream *)sp->sub0, cur_tempBuffer, &cur_tempBuffer );"));
    assert!(stream.contains("TA_MA_Update( sp->sub0, cur_tempBuffer, &cur_tempBuffer );"));
    assert!(stream.contains("TA_MA_Update( sp->sub1, cur_tempBuffer, &cur_outSlowD );"));
    assert!(stream.contains("*outSlowK = cur_tempBuffer;"), "memmove tail-align");
    assert!(stream.contains("*outSlowD = cur_outSlowD;"));

    // Peek runs the peek frame on the scratch copy; Close closes subs then frees.
    assert!(stream.contains("TA_MA_Peek( (const TA_MA_Stream *)sp->sub1,"));
    assert!(stream.contains("TA_MA_Close( stream->sub0 );"));
    assert!(stream.contains("TA_STOCH_ReleaseImpl( stream );"));
}

/// Every failure return a composed C Open inserts after a delay line's buffer
/// exists must free it, and the series the batch frees later: the
/// allocation-failure block and the handle-allocation failure free every line,
/// and Close frees every line too. Swept over every function with a line.
#[test]
fn test_c_composed_open_frees_every_delay_line_on_oom_paths() {
    let registry = make_registry();
    let helpers = common::make_helpers();
    let mut lined = Vec::new();
    for name in common::discover_indicators() {
        let (func, enums) = load_indicator(&name);
        if !func.streaming {
            continue;
        }
        let resolved = func.resolved_for(ir::Lang::C);
        let Ok(streaming::StreamPlan::Composed(cp)) = streaming::validate_streamable(&resolved, registry)
        else {
            continue;
        };
        if cp.lines.is_empty() {
            continue;
        }
        lined.push(name.clone());
        let n = name.to_uppercase();
        let c = backends::c::generate(&func, &enums, registry, helpers);
        let open = &c[c.find(&format!("TA_RetCode TA_{n}_OpenBody")).expect("Open body")..];
        let open = &open[..open.find(&format!("TA_{n}_OpenFillFrame")).expect("Open body end")];
        let frees_all = |text: &str| (0..cp.lines.len()).all(|k| text.contains(&format!("TA_Free( lagBuf{k} );")));
        for k in 0..cp.lines.len() {
            let at = open
                .find(&format!("if( TA_UNLIKELY(!lagBuf{k}) )"))
                .unwrap_or_else(|| panic!("{name}: line {k} allocation has no failure check"));
            let block = &open[at..at + open[at..].find("return TA_ALLOC_ERR;").expect("failure return")];
            assert!(frees_all(block), "{name}: line {k}'s allocation failure leaks a line:\n{block}");
            for (at, action) in &cp.open_actions {
                let streaming::OpenAction::Seed { line } = action else { continue };
                let streaming::OpenAt::BeforeStmt(seed_at) = at else { continue };
                if *line != k {
                    continue;
                }
                for sf in cp.series_frees.iter().filter(|sf| sf.tail_idx >= *seed_at) {
                    let series = cp.intermediates.iter().find(|s| {
                        let mut found = false;
                        streaming::walk_stmt_exprs(&sf.stmt, &mut |e| {
                            if let ir::Expr::FuncCall(f, args) = e {
                                found |= f == "free" && matches!(args.first(), Some(ir::Expr::Var(v)) if v == *s);
                            }
                        });
                        found
                    });
                    if let Some(series) = series {
                        assert!(
                            block.contains(&format!("free({series})")) || block.contains(&format!("free( {series} )")),
                            "{name}: line {k}'s allocation failure leaks `{series}`:\n{block}"
                        );
                    }
                }
            }
        }
        let sp_fail = &open[open.find("if( !sp )").expect("handle allocation check")..];
        let sp_fail = &sp_fail[..sp_fail.find('}').expect("one-line failure block")];
        assert!(frees_all(sp_fail), "{name}: the handle allocation failure leaks a line: {sp_fail}");
        let close = &c[c.find(&format!("TA_RetCode TA_{n}_Close")).expect("Close")..];
        let close = &close[..close.find("\n}").expect("Close end")];
        for k in 0..cp.lines.len() {
            assert!(close.contains(&format!("TA_Free( stream->lagBuf{k} );")), "{name}: Close leaks line {k}");
        }
    }
    assert!(!lined.is_empty(), "no function has a delay line: the sweep checked nothing");
}

/// A composed Open must emit ONE null-check block per allocated intermediate,
/// not two (issue #169). Every one of these inputs writes its own `if( !x )`
/// after the malloc, and the generator injects one as well — the injected one
/// carries the cascading `free()` of the prior intermediates, so it is the
/// keeper and the transcribed one is dropped. Nothing else in the suite would
/// notice the duplicate coming back: the OOM test below uses `find()`, which
/// matches the first copy either way, so a regression would show up only in a
/// `git diff` of the generated C.
#[test]
fn test_c_composed_open_emits_one_null_check_per_intermediate() {
    for (indicator, buffers) in [
        ("adxr", &["adx"][..]),
        ("apo", &["tempBuffer"]),
        ("bbands", &["tempMA"]),
        ("macdext", &["fastMABuffer", "slowMABuffer"]),
        ("ppo", &["tempBuffer"]),
        ("pvo", &["tempBuffer"]),
        ("stoch", &["tempBuffer"]),
        ("stochf", &["tempBuffer"]),
        ("stochrsi", &["tempRSIBuffer"]),
    ] {
        let (mut func, enums) = load_indicator(indicator);
        func.streaming = true;
        let registry = make_registry();
        let helpers = common::make_helpers();
        let c = backends::c::generate(&func, &enums, registry, helpers);
        let upper = indicator.to_uppercase();
        let open_at = c
            .find(&format!("TA_RetCode TA_{upper}_Open"))
            .unwrap_or_else(|| panic!("{upper} composed Open"));
        // One `_OpenImpl` transcribes the region for both entry points, so every
        // buffer is checked exactly once — never twice. (Before the Open family
        // was merged this read 2, one per transcription; the invariant being
        // pinned is unchanged: the source's own check must not be emitted
        // alongside the injected one.)
        let opens = &c[open_at..];
        for buf in buffers {
            let n = opens.matches(&format!("if( !{buf} )")).count();
            assert_eq!(
                n, 1,
                "{upper}: `{buf}` must be null-checked exactly once in the composed \
                 `_OpenImpl`, found {n} — the source's own check is being emitted \
                 alongside the injected one again"
            );
        }
    }
}

/// Pin the composed Open's allocation-failure cleanup. PERCENTB's stream
/// allocates TWO intermediates, `tempX` then `tempMA`: if `tempMA`'s malloc
/// fails, `tempX` must be freed or it leaks, so the auto-injected null-check must
/// free every intermediate allocated before it. BBANDS, with three outputs, pins
/// the scratch output arrays' progressive cleanup.
#[test]
fn test_c_composed_open_frees_prior_intermediate_on_oom() {
    let (mut pfunc, penums) = load_indicator("percentb");
    pfunc.streaming = true;
    let pc = backends::c::generate(&pfunc, &penums, make_registry(), &HelperRegistry::empty());
    let popen = &pc[pc.find("TA_RetCode TA_PERCENTB_Open").expect("PERCENTB Open")..];

    let second = &popen[popen.find("tempMA = malloc").expect("tempMA malloc")..];
    let check = second.find("if( !tempMA )").expect("tempMA null check");
    let ret = second[check..].find("return TA_ALLOC_ERR").expect("tempMA alloc-err return");
    assert!(
        second[check..check + ret].contains("free( tempX )"),
        "tempMA malloc-failure must free the prior intermediate tempX (else OOM leaks it)"
    );

    // The first one's malloc-failure block must NOT reference the not-yet-allocated
    // second (nothing prior is live at that point).
    let first = &popen[popen.find("tempX = malloc").expect("tempX malloc")..];
    let first_check = first.find("if( !tempX )").expect("tempX null check");
    let first_ret = first[first_check..].find("return TA_ALLOC_ERR").expect("tempX alloc-err return");
    assert!(
        !first[first_check..first_check + first_ret].contains("tempMA"),
        "tempX malloc-failure must not touch the not-yet-allocated tempMA"
    );

    let (mut func, enums) = load_indicator("bbands");
    func.streaming = true;
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let c = backends::c::generate(&func, &enums, registry, &helpers);
    let open = &c[c.find("TA_RetCode TA_BBANDS_Open").expect("BBANDS Open")..];

    // The scratch output arrays clean up progressively (each failure frees the
    // ones already allocated).
    assert!(
        open.contains(
            "if( !sc_outRealLowerBand ) { TA_Free( sc_outRealUpperBand ); \
             TA_Free( sc_outRealMiddleBand );"
        ),
        "scratch output arrays must clean up progressively on OOM"
    );
}

/// #142 regression: period-scaled dividers/sums must compute in floating point,
/// never a bare int32 product. The WMA/HMA triangular divider (n*(n+1)/2)
/// overflows int32 at period 46341; the linear-regression cubic
/// (n*(n-1)*(2n-1)/6) overflows at period 1025. Both silently returned garbage.
/// Widening the operands to double is the fix — pin the generated form across
/// C/Rust/Java so a revert to the int expression trips here instead of at a
/// period no test data reaches.
#[test]
fn test_period_scaled_arithmetic_is_double_not_int32() {
    // WMA/HMA triangular divider: double, no int32 `>> 1` shift.
    for name in ["wma", "hma"] {
        let (func, enums) = load_indicator(name);
        let out = generate_all(&func, &enums);
        assert!(
            !out.c.contains(">> 1"),
            "{name}: C divider still uses the int32 `>> 1` shift (#142 overflow at period 46341)"
        );
        assert!(
            out.c.contains("(double)optInTimePeriod * (optInTimePeriod + 1) / 2.0"),
            "{name}: C divider not widened to double (#142)"
        );
        assert!(
            !out.rust.contains(">> 1"),
            "{name}: Rust divider still forms the int32 product before the cast (#142)"
        );
        assert!(
            !out.java.contains(">> 1"),
            "{name}: Java divider still uses the int32 `>> 1` shift (#142)"
        );
    }
    // Linear-regression family SumXSqr cubic: double, no int32 `/ 6` division.
    for name in ["linearreg", "linearreg_slope", "linearreg_intercept", "linearreg_angle", "tsf"] {
        let (func, enums) = load_indicator(name);
        let out = generate_all(&func, &enums);
        assert!(
            !out.c.contains("/ 6;"),
            "{name}: C SumXSqr still uses int32 `/ 6` division (#142 cubic overflow at period 1025)"
        );
        assert!(
            out.c
                .contains("(double)optInTimePeriod * (optInTimePeriod - 1) * (2 * optInTimePeriod - 1) / 6.0"),
            "{name}: C SumXSqr not widened to double (#142)"
        );
        assert!(
            !out.rust.contains("/ 6) as f64"),
            "{name}: Rust SumXSqr still forms the int32 cubic before the cast (#142)"
        );
    }
}

// ---------------------------------------------------------------------------
// Scratch-buffer election (issue #146)
// ---------------------------------------------------------------------------

/// The scratch election must reach the SMA fast path and *only* the SMA fast path:
/// the calculation writes straight into the caller's slices, while the general MA
/// path below it keeps the moving average's genuine allocation.
#[test]
fn rust_bbands_elects_output_scratch_only_in_the_sma_fast_path() {
    let (func, enums) = load_indicator("bbands");
    let registry = make_registry();
    let helpers = make_helpers();
    let out = generate_all(&func, &enums);
    let rust_out = backends::rust_lang::generate(&func, &enums, registry, helpers);

    // No allocation-and-copy of an output slice survives anywhere.
    assert!(
        !rust_out.contains(".to_vec()"),
        "BBANDS Rust should not copy an output slice into a scratch Vec: {rust_out}"
    );
    // The SMA and the standard deviation are written into the outputs by name.
    assert!(
        rust_out.contains("outRealMiddleBand[_outIdx] = maTotal;"),
        "BBANDS Rust should write the SMA's sum straight into outRealMiddleBand: {rust_out}"
    );
    // Pinned on the DESTINATION, which is the property this test exists for --
    // the deviation lands in outRealUpperBand by name, with no scratch Vec --
    // and on the sqrt being what lands there. NOT on the exact right-hand side:
    // #243 wrapped it in an exact-zero skip (`if variance != 0.0`), and pinning
    // the whole expression as text made an unrelated numerical fix red this
    // test for a property it never changed. Matching the line rather than a
    // substring keeps it tight -- a redirect to a scratch, or something other
    // than the root of the variance, still fails.
    let dev_write = rust_out
        .lines()
        .map(str::trim)
        .find(|l| l.starts_with("outRealUpperBand[_outIdx] ="))
        .unwrap_or_else(|| {
            panic!("BBANDS Rust should write the standard deviation into outRealUpperBand: {rust_out}")
        });
    assert_eq!(
        dev_write, "outRealUpperBand[_outIdx] = variance;",
        "the variance should land in outRealUpperBand, rooted in the band pass: {rust_out}"
    );
    // The band loop may read it through a window cut from that slice.
    let lines: Vec<&str> = rust_out.lines().map(str::trim).collect();
    let read = lines
        .windows(2)
        .position(|w| w[0].starts_with("tempReal = ") && w[1].contains("tempReal.sqrt()"))
        .unwrap_or_else(|| panic!("BBANDS Rust should root a variance it reads back: {rust_out}"));
    let source = lines[read].trim_start_matches("tempReal = ").trim_end_matches(';');
    let from_upper = source == "outRealUpperBand[i]"
        || source.split_once('[').is_some_and(|(w, _)| {
            lines[..read]
                .iter()
                .rev()
                .find(|l| l.starts_with(&format!("let {w} = ")))
                .is_some_and(|l| l.contains("outRealUpperBand["))
        });
    assert!(from_upper, "the band loop should read its deviation back out of outRealUpperBand: {rust_out}");
    // The dead aliasing arms, the input-alias guard and the copy-back are gone.
    assert!(
        !rust_out.contains("inReal.as_ptr() == outRealUpperBand.as_ptr()"),
        "BBANDS Rust should not test inReal against an output: {rust_out}"
    );
    assert!(
        !rust_out.contains("tempBuffer1.as_ptr()"),
        "BBANDS Rust should have no pointer tests left on tempBuffer1: {rust_out}"
    );
    // The moving average that begins before the deviation keeps its real
    // buffer, tempBuffer1 in the batch variant and tempMA in the stream tier's;
    // the deviation is written into outRealUpperBand everywhere, so tempBuffer2
    // is never allocated.
    let allocs = rust_out.matches("tempBuffer1 = vec![0.0_f64;").count();
    assert!(
        allocs >= 1 && rust_out.contains("tempMA = vec![0.0_f64;"),
        "the general MA path must keep its moving average's allocation in every variant \
         (found {allocs} tempBuffer1): {rust_out}"
    );
    assert!(
        !rust_out.contains("tempBuffer2 = vec!["),
        "the deviation needs no buffer of its own: {rust_out}"
    );
    // Rust-only: the other backends assign the pointer/reference and keep C's
    // election chain verbatim.
    assert!(
        out.c.contains("tempBuffer1 = outRealMiddleBand;"),
        "the C backend must keep C's pointer election: {}",
        out.c
    );
    assert!(
        out.java.contains("tempBuffer1 = outRealMiddleBand;"),
        "the Java backend must keep C's reference election: {}",
        out.java
    );
}

/// Only the terminal `else` of an election chain runs in Rust. That elects `MAVP`
/// and `DISPARITY`, whose allocating arm is the in-place one Rust never takes, and declines `STOCH`
/// and `STOCHF`, whose terminal `else` allocates the buffer Rust needs.
#[test]
fn rust_scratch_election_takes_only_the_arm_rust_reaches() {
    let registry = make_registry();
    let helpers = make_helpers();

    for name in ["stoch", "stochf"] {
        let (func, enums) = load_indicator(name);
        let rust_out = backends::rust_lang::generate(&func, &enums, registry, helpers);
        assert!(
            rust_out.contains("tempBuffer = outSlowK.to_vec();")
                || rust_out.contains("tempBuffer = outFastK.to_vec();"),
            "{name}'s election arm must be untouched: {rust_out}"
        );
        assert!(
            rust_out.contains("tempBuffer = vec![0.0_f64;"),
            "{name} must keep the allocation on its other arm: {rust_out}"
        );
    }

    // `MAVP` elects: no staging copy in, none back, and its passes write the caller's slice.
    let (func, enums) = load_indicator("mavp");
    let rust_out = backends::rust_lang::generate(&func, &enums, registry, helpers);
    let code: String = rust_out.lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
    assert!(
        !code.contains(".to_vec()") && !code.contains("localFinalArray["),
        "MAVP must run in outReal, not in a copy of it: {rust_out}"
    );
    assert!(
        code.contains("optInMAType, outReal)"),
        "MAVP's single-period pass must write outReal directly: {rust_out}"
    );

    // The pass must not have fired for a function other than those three. The
    // election note is emitted exactly when an election is installed, so its
    // absence across the whole `input/` tree is the non-firing proof — and it is
    // proven over every indicator rather than a hand-picked list, so a widening of
    // the rule cannot slip past by naming a function this test forgot.
    const NOTE: &str = "C's pointer election here is a rename";
    let mut fired = Vec::new();
    for name in discover_indicators() {
        let (func, enums) = load_indicator(&name);
        if backends::rust_lang::generate(&func, &enums, registry, helpers).contains(NOTE) {
            fired.push(name);
        }
    }
    assert_eq!(
        fired,
        ["bbands", "disparity", "kc", "mavp"]
            .into_iter()
            .filter(|n| common::swept(n))
            .map(str::to_string)
            .collect::<Vec<_>>(),
        "the scratch election must fire for BBANDS, DISPARITY, KC and MAVP and nothing else"
    );
}

/// C's scratch local is *function*-scoped: a pointer elected inside a nested
/// block still points at that output after the block ends. The rename only
/// reaches the end of the electing block, so it is equivalent only when nothing
/// afterwards can observe the local. `BBANDS` satisfies that because its fast
/// path `return`s; this fixture does not, and the election must be declined
/// rather than leave a read of a `Vec` that is never assigned.
#[test]
fn rust_scratch_election_declines_an_election_that_escapes_its_block() {
    let src = r#"
int bbands_lookback( int optInTimePeriod, double optInNbDevUp, double optInNbDevDn, TA_MAType optInMAType )
{
   return optInTimePeriod - 1;
}

TA_RetCode bbands( int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   double optInNbDevUp, double optInNbDevDn,
   TA_MAType optInMAType,
   int *outBegIdx, int *outNBElement,
   double outRealUpperBand[], double outRealMiddleBand[], double outRealLowerBand[] )
{
   double *tempBuffer1;
   double *tempBuffer2;
   int i;

   if( optInMAType == TA_MAType_SMA )
   {
      if( inReal == outRealUpperBand )
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealLowerBand;
      }
      else
      {
         tempBuffer1 = outRealMiddleBand;
         tempBuffer2 = outRealUpperBand;
      }
      for( i=0; i < 10; i++ )
      {
         tempBuffer1[i] = inReal[i];
         tempBuffer2[i] = inReal[i];
      }
   }

   /* Control falls out of the electing block, and the local is read here. */
   for( i=0; i < 10; i++ )
   {
      outRealLowerBand[i] = tempBuffer1[i];
   }

   *outBegIdx = startIdx;
   *outNBElement = 10;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("bbands", src);
    let rust = generate_all(&func, &enums).rust;
    assert!(
        rust.contains("tempBuffer1 = outRealMiddleBand.to_vec()"),
        "an election whose local is still read after the electing block must fall \
         back to the copy; renaming it would leave that read pointing at a Vec \
         nothing ever assigns: {rust}"
    );
}

// ---------------------------------------------------------------------------
