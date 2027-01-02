//! Render pins for the Java stream emitter (`backends/java_stream.rs`) —
//! the Java twin of `rust_stream_suite.rs`.
//!
//! Pins are substring/count/ordering assertions over the generated fragment
//! (never full snapshots), one per tier/mechanism plus the design-review
//! obligations (copy-constructor deep-copy traps, exception typing, aliasing
//! guards, candle snapshot, cached Value). Every pin doubles as a neuter
//! check: the transition build panics on a cursor/startIdx leak, so a clean
//! render proves the analyzer normalizations fired.

use crate::common;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::PathBuf;
use ta_codegen_lib::{backends, ir, parser};

fn input_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../input")
}

fn load_indicator(name: &str) -> (ir::FuncDef, HashMap<String, ir::EnumDef>) {
    let dir = input_dir().join(name);
    let yaml = dir.join(format!("{name}.yaml"));
    let csrc = dir.join(format!("{name}.c"));
    let mut func = parser::yaml::parse_yaml(&yaml);
    let parsed = parser::c_source::parse_c_source(&csrc);
    parser::c_source::wire_parsed_source(&mut func, &parsed);
    let enums = parser::enums::load_enums(&input_dir().join("enums.yaml"));
    (func, enums)
}

/// Every indicator directory whose YAML declares a stream.
fn streaming_indicators() -> Vec<String> {
    common::discover_indicators()
        .into_iter()
        .filter(|name| {
            parser::yaml::parse_yaml(&input_dir().join(name).join(format!("{name}.yaml"))).streaming
        })
        .collect()
}

fn java_stream_section(name: &str) -> String {
    let (func, enums) = load_indicator(name);
    assert!(func.streaming, "{name}: yaml must carry the stream flag");
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    let full = backends::java::generate(&func, &enums, registry, helpers);
    let start = full
        .find("/**** Streaming API *****/")
        .unwrap_or_else(|| panic!("{name}: stream section missing"));
    full[start..].to_string()
}

// ---------------------------------------------------------------------------
// Loop tier
// ---------------------------------------------------------------------------

#[test]
fn test_java_sma_ring_stream_section() {
    let s = java_stream_section("sma");
    assert!(s.contains("public static final class SmaStream {"));
    assert!(!s.contains("Core core"), "the step needs no Core, so the handle holds none");
    assert!(s.contains("private double[] ring_trailingIdx_inReal;"));
    assert!(s.contains("private int ringPos_trailingIdx;"));
    // The re-sum window reads offsets the leaving-value ring holds: no second buffer.
    assert!(!s.contains("win_j_"), "one ring, no window buffer");
    assert!(s.contains(
        "sp.ring_trailingIdx_inReal[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? \
         sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]"
    ));
    assert!(s.contains("if( cap_trailingIdx < (int)((int)(optInTimePeriod - 1)) ) {"), "Open re-checks the window fits");
    assert!(!s.contains("public SmaStream("), "handle ctors stay non-public");
    // Deep-copy constructor clones the ring array.
    assert!(s.contains("this.ring_trailingIdx_inReal = other.ring_trailingIdx_inReal.clone();"));
    // ...and nothing else copies a handle: the in-place twin `copyFrom` existed
    // only to refresh peek's scratch, and there are no scratches.
    assert!(!s.contains("copyFrom"));
    // Peek copies nothing: it runs a frame against this handle, storing what
    // the step would commit in locals instead.
    assert!(!s.contains("PEEK_SCRATCH"));
    assert!(!s.contains("SmaStream scratch = new SmaStream(this);"));
    assert!(s.contains("SmaStream sp = this;"));
    // No backend carries a mirror or a routing flag any more, so these hold
    // everywhere rather than marking a difference.
    assert!(!s.contains("Mirror"), "no peek mirrors in the Java tier");
    assert!(!s.contains("peekMode"), "no peekMode in the Java tier");
    // Lifecycle surface.
    assert!(s.contains("public double update( double inReal ) {"));
    assert!(s.contains("public double peek( double inReal ) {"));
    assert!(s.contains("public double value() {"));
    assert!(s.contains("public SmaStream clone() {"));
    assert!(!s.contains("public SmaStream fork()"), "clone(), never fork()");
    // The override is what makes the name legal without the Cloneable protocol;
    // dropping it would compile but stop being an override the day the return
    // type or visibility drifts.
    assert!(s.contains("@Override\n      public SmaStream clone()"), "clone() is an @Override");
    assert!(!s.contains("implements Cloneable"), "no Cloneable: the body is a copy constructor");
    assert!(s.contains("private static void smaStepImpl( SmaStream sp, double inReal )"));
    assert!(s.contains("sp.cur_outReal ="));
    // Open body: the early-success no-data guard maps to InsufficientHistory,
    // which the wrapper types. It used to BORROW OutOfRangeEndIndex in band,
    // which also meant a history LONGER than INDEX_MAX + 1 -- the only other
    // producer of that code -- surfaced as "history shorter than lookback + 1".
    assert!(s.contains("return RetCode.INSUFFICIENT_HISTORY ;"));
    assert!(!s.contains("return RetCode.OUT_OF_RANGE_END_INDEX ;"),
            "the borrowed in-band code is gone from the open body");
    // The message names the function as the metadata registry spells it, with
    // no C `TA_` prefix (that is C's namespacing, meaningless on a classpath),
    // and carries the counts: the history's length and the bars the core tested.
    assert!(s.contains(
        "throw insufficientHistory(\"SMA open\", inReal.length, startIdx, smaLookback(optInTimePeriod));"
    ));
    // Every other code goes through the shared mapping, which is what makes it
    // recoverable from the thrown object on this ladder as on the batch one.
    assert!(s.contains("throw streamFailure(\"SMA open\", retCode);"));
    assert!(!s.contains("\"TA_SMA open:"), "no C-namespaced prefix survives");
    // OpenAndFill: aliasing guard (Java is the one managed backend where
    // out == in compiles) and the batch output tail.
    assert!(s.contains("if( outReal == inReal ) {"));
    assert!(s.contains("public SmaStream smaOpenAndFill( double inReal[], int optInTimePeriod, double outReal[] )"));
    // The range rides on the handle instead of a pair of out-params, and it is
    // the whole produced range, not one call's fill (#241): seeded by EVERY
    // opener — the plain one included, which wrote nothing before — and extended
    // by each committed bar. The accessor builds the record rather than the
    // handle holding one.
    assert!(s.contains("int outRangeBegIdx;") && s.contains("int outRangeCount;"));
    assert!(s.contains(
        "public OutRange outRange() { return new OutRange(outRangeBegIdx, outRangeCount); }"
    ));
    assert!(!s.contains("fillRange"), "fillRange is gone, not aliased");
    let scalar = s
        .split("SmaStream smaOpenInternal( double inReal[], int startIdx, int optInTimePeriod )")
        .nth(1)
        .expect("smaOpenInternal")
        .split("\n   }")
        .next()
        .unwrap()
        .to_string();
    assert!(
        scalar.contains("sp.outRangeBegIdx = outBegIdx.value;")
            && scalar.contains("sp.outRangeCount = outNBElement.value;"),
        "the plain open reads the range back off the numerics it just ran:\n{scalar}"
    );
    assert!(
        s.contains("this.outRangeCount++;"),
        "update advances the count"
    );
    // The copy constructor carries it — the one path left that copies a handle,
    // now that peek runs a frame instead of restoring a scratch.
    assert_eq!(s.matches("this.outRangeBegIdx = other.outRangeBegIdx;").count(), 1);
    assert_eq!(s.matches("this.outRangeCount = other.outRangeCount;").count(), 1);
    // Composition seam is package-private with a startIdx anchor.
    assert!(s.contains("SmaStream smaOpenInternal( double inReal[], int startIdx, int optInTimePeriod )"));
}

#[test]
fn test_java_ema_derived_state() {
    let s = java_stream_section("ema");
    // The weights are captured state, computed after default substitution.
    for weight in ["emaBeta2", "emaK"] {
        assert!(s.contains(&format!("double {weight};")) && s.contains(&format!("sp.{weight} = {weight};")), "{weight}");
    }
}

#[test]
fn a_java_peek_keeps_its_rescans_apart() {
    let mut apart = BTreeSet::new();
    for name in streaming_indicators() {
        let s = java_stream_section(&name);
        let base = common::make_registry();
        let held = base.is_tuple_sub(&name, ir::Lang::Java);
        let peek = body_of(&s, " peek( ");
        assert!(!held || !peek.contains("while("), "{name}: a scan is a method of its own");
        for (at, _) in s.match_indices(&format!("{}Peek", name.split('_').next().expect("a name"))) {
            let Some(method) = s[at..].split("( ").next().filter(|m| m.ends_with("PeekHead") || m.contains("PeekArm")) else { continue };
            if method.contains(['(', '.', ' ']) {
                continue;
            }
            assert!(held || method.contains("PeekArm"), "{name}: nothing holds it");
            let own = body_of(&s[at..], "( ");
            assert!(own.contains(if method.ends_with("Head") { "if( " } else { "while(" }), "{method}: {own}");
            assert!(method.ends_with("Head") || own.contains("\n      pkSlot0 = ") && own.contains("\n      pkVal"), "{method} sets the bar it reads: {own}");
            assert_eq!(peek.matches(&format!("Core.{method}(sp, ")).count(), 1, "peek calls {method} once");
            apart.insert(method.to_string());
        }
    }
    // PSO and SMI carry averages past the call.
    let price = ["stoch", "stochf"];
    let index = ["aroon", "aroonosc", "minmaxindex"];
    let expected: BTreeSet<String> = ["mamaPeekHead", "maxPeekArmHighest", "minPeekArmLowest", "maxindexPeekArmHighestIdx", "minindexPeekArmLowestIdx"]
        .iter()
        .map(|m| (*m).to_string())
        .chain(price.iter().flat_map(|f| ["Lowest", "Highest"].map(|r| format!("{f}PeekArm{r}"))))
        .chain(index.iter().flat_map(|f| ["LowestIdx", "HighestIdx"].map(|r| format!("{f}PeekArm{r}"))))
        .filter(|m| common::swept(m.split("Peek").next().expect("a name")))
        .collect();
    assert_eq!(apart, expected);
}

/// C2's conversion waits for the old value of its target register.
#[test]
fn no_java_step_or_peek_converts_an_integer_the_open_fixed() {
    let fixed = regex::Regex::new(r"\(double\)\(?(?:sp|this)\.(\w+)|\w [*/] (?:sp|this)\.(\w+)").expect("a pattern");
    let (mut seen, mut held, mut in_peek) = (0, 0, 0);
    let mut walks = std::collections::BTreeSet::new();
    for name in streaming_indicators() {
        let s = java_stream_section(&name);
        held += s.matches("Real;\n").count();
        for c in fixed.captures_iter(&s) {
            let f = c.get(1).or(c.get(2)).expect("a field").as_str();
            // A peek that tests the integer divides by it too.
            let at = c.get(0).expect("a match").start();
            let body = s[..at].rfind("\n      public ").map(|m| &s[m..at]);
            if body.is_some_and(|b| b.contains(" peek( ") && !b.contains("\n      }\n") && b.contains(&format!("sp.{f} == "))) {
                in_peek += 1;
                continue;
            }
            if !s.contains(&format!("private int {f};")) {
                continue;
            }
            seen += 1;
            let whole = c.get(0).expect("a match").as_str();
            let moves = regex::Regex::new(&format!(r"\bsp\.{f}(?:\+\+|--| [-+]= )|\bStepImpl[^\x00]*?\bsp\.{f} = ")).expect("a pattern");
            let walk = regex::Regex::new(&format!(r"(?s)StepImpl\( .*?\n      for\([^\n]*\bsp\.{f}\b")).expect("a pattern");
            if walk.is_match(&s) {
                walks.insert(name.clone());
                continue;
            }
            // An integer product, or a count that moves.
            assert!(!whole.starts_with("(double)") || moves.is_match(&s), "{name}: {whole}");
        }
    }
    assert!(common::sweep_filtered() || (held >= 25 && seen >= 5), "{held} fields, {seen} reads");
    assert!(common::sweep_filtered() || in_peek >= 6, "{in_peek}");
    assert!(common::sweep_filtered() || walks.iter().map(String::as_str).eq(["avgdev", "percentrank", "ulcer", "ulcer_roll"]), "{walks:?}");
}

#[test]
fn test_java_mama_value_class_protocol() {
    let s = java_stream_section("mama");
    // Multi-output => a caller-owned OUT class at Core level, fields named after
    // the outputs and in batch output order, mutable and with no value equality
    // (#310). Deliberately not a record: a reused instance as a map key would
    // break the hash invariant the moment its fields moved.
    assert!(s.contains("public static final class MamaOut {"));
    assert!(s.contains("public double mama;"));
    assert!(s.contains("public double fama;"));
    assert!(!s.contains("public record Value("), "the record is gone, not renamed");
    let out_body = {
        let b = s.find("public static final class MamaOut {").expect("MamaOut");
        let rest = &s[b..];
        &rest[..rest.find("\n   }").expect("MamaOut close")]
    };
    assert!(
        !out_body.contains("equals(") && !out_body.contains("hashCode("),
        "an Out carries no value equality"
    );
    // The object protocol is the record's, so what used to be three generated
    // methods is now the absence of them — assert they are gone rather than
    // leaving the check vacuous.
    assert!(!s.contains("@Override public String toString() {"));
    assert!(!s.contains("Double.doubleToLongBits(this.mama)"));
    assert!(!s.contains("@Override public int hashCode() {"));
    // Fields carry the batch method's own prose (java_doc::output_desc), so one
    // output reads the same in both tiers. A record documented its components
    // with @param; a class documents each field where the field is.
    for field in ["mama", "fama"] {
        let decl = s
            .find(&format!("public double {field};"))
            .unwrap_or_else(|| panic!("{field} is not a field of the Out class"));
        // The line immediately above carries the batch method's own prose, so a
        // silently undocumented field fails rather than passing on a doc comment
        // that happens to exist elsewhere in the section.
        let above = s[..decl].rfind('\n').and_then(|e| s[..e].rfind('\n').map(|b| &s[b + 1..e]));
        let above = above.unwrap_or("").trim();
        assert!(
            above.starts_with("/** ") && above.len() > 12,
            "{field} has no prose on the line above it, found: {above:?}"
        );
    }
    // No cache: update/peek/value write the caller's sink and store nothing.
    assert!(!s.contains("cachedValue"), "the cached instance is gone (#310)");
    assert!(s.contains("public void value( MamaOut out ) {"));
    assert!(s.contains("public void update( double inReal, MamaOut out ) {"));
    assert!(s.contains("public void peek( double inReal, MamaOut out ) {"));
}

#[test]
fn test_java_cdl_candle_snapshot() {
    let s = java_stream_section("cdl3blackcrows");
    // A candle handle owns a ring per price per averaged setting — the shape
    // that used to need the per-thread scratch (#201). The frame reads those
    // rings in place, so there is no scratch to hold.
    assert!(!s.contains("PEEK_SCRATCH"));
    assert!(s.contains("Cdl3blackcrowsStream sp = this;"));
    // Candle settings snapshot: primitive fields captured at open...
    assert!(s.contains("int cs_ShadowVeryShort_rangeType;"));
    assert!(s.contains("sp.cs_ShadowVeryShort_avgPeriod = ShadowVeryShort_avgPeriod;"));
    // ...and the step reads ONLY the snapshot, never the live objects.
    assert!(s.contains("int ShadowVeryShort_rangeType = sp.cs_ShadowVeryShort_rangeType;"));
    let step_start = s.find("void cdl3blackcrowsStepImpl").expect("step");
    let step_end = s[step_start..].find("private RetCode").expect("open follows") + step_start;
    assert!(
        !s[step_start..step_end].contains("this.candleSettings"),
        "the step must not read live candle settings (torn-read hazard)"
    );
}

// ---------------------------------------------------------------------------
// Dual-mode tier
// ---------------------------------------------------------------------------

#[test]
fn test_java_trima_dual_mode() {
    let s = java_stream_section("trima");
    // One step, the arm re-derived from the stored param (no mode tag).
    assert!(s.contains("void trimaStepImpl( TrimaStream sp, double inReal )"));
    assert!(s.contains("sp.optInTimePeriod % 2"));
    // Both open arms transcribe under one shared validation head.
    let opens = s.matches("private RetCode trimaOpenImpl").count();
    assert_eq!(opens, 1, "one Scalar open body");
}

#[test]
fn test_java_midprice_stream_uses_the_declared_alternate() {
    let s = java_stream_section("midprice");
    // The stream runs `midprice_ALT1`'s ring, one unconditional step — the
    // batch block scan never appears as a param-selected branch.
    assert!(s.contains("void midpriceStepImpl( MidpriceStream sp, double inHigh, double inLow )"));
    assert!(
        s.contains("/* Using midprice_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */"),
        "the stream section must name the alternate it resolved to"
    );
    for marker in ["sufHighest", "preHighest", "blockNext"] {
        assert!(
            !s.contains(marker),
            "`{marker}` reached the Java stream: it resolved to the block scan, not the alternate"
        );
    }
}

/// The comparison is the faster pick in a peek on x86-64, the built-in in a step.
#[test]
fn a_java_peek_compares_where_its_step_takes_the_built_ins() {
    let s = java_stream_section("midprice");
    let squeeze = |needle: &str| body_of(&s, needle).split_whitespace().collect::<Vec<_>>().join(" ");
    let peek = squeeze("double peek( double inHigh, double inLow )");
    assert!(peek.contains("if( tempHT > highest ) { highest = tempHT; } highest = highest + 0.0;"), "{peek}");
    assert!(peek.contains("if( tempLT < lowest ) { lowest = tempLT; } lowest = lowest + 0.0;"), "{peek}");
    let step = squeeze("void midpriceStepImpl(");
    assert!(step.contains("highest = Math.max(tempHT, highest) + 0.0;"), "{step}");
    assert!(step.contains("lowest = Math.min(tempLT, lowest) + 0.0;"), "{step}");
}

// ---------------------------------------------------------------------------
// Dispatch / period-bank tiers
// ---------------------------------------------------------------------------

#[test]
fn test_java_ma_dispatch() {
    let s = java_stream_section("ma");
    // Tagged handle: Object sub, null on the identity path.
    assert!(s.contains("private Object sub;"));
    // Open, the copy constructor and every per-bar frame derive from the SAME
    // arm table (design-review obligation): each MAType naming a function is
    // copied, every open mode stores one tag for it, and every frame routes
    // that tag to the MAType's own stream class.
    let routes = |tag: &str, needles: &[&str]| {
        s.match_indices(&format!("case {tag}:")).any(|(at, m)| {
            let arm = &s[at + m.len()..];
            let arm = &arm[..arm.find("case ").unwrap_or(arm.len()).min(240)];
            needles.iter().all(|n| arm.contains(n))
        })
    };
    for label in [
        "SMA", "EMA", "WMA", "DEMA", "TEMA", "TRIMA", "KAMA", "MAMA", "T3", "HMA", "ZLEMA",
        "RMA", "VIDYA", "ALMA", "SSF", "USF",
    ] {
        let cb = label.to_lowercase();
        let cls = format!("{}{}Stream", &label[..1], &cb[1..]);
        assert!(
            s.contains(&format!("case {label}:\n               this.sub = new {cls}(")),
            "the copy constructor does not copy the {label} arm"
        );
        let tags: Vec<&str> = s
            .match_indices(&format!("case {label}: {{"))
            .map(|(at, _)| {
                let (_, after) = s[at..].split_once("sp.arm = ").expect("an open arm stores a tag");
                after.split_once(';').expect("a tag statement").0
            })
            .collect();
        assert_eq!(tags.len(), 3, "{label}: expected one arm per open mode, found {tags:?}");
        assert!(tags.iter().all(|t| *t == tags[0]), "{label}: the open modes store different tags {tags:?}");
        let tag = tags[0];
        let sub = format!("(({cls}) sub)");
        let tape_sub = format!("({cls}) sp.sub");
        for (frame, needles) in [
            ("step", [format!("{sub}.update("), String::new()]),
            ("peek", [format!("{sub}.peek("), String::new()]),
            ("tape step", [format!("{cb}StepTape("), tape_sub.clone()]),
            ("tape peek", [format!("{cb}PeekTape("), tape_sub.clone()]),
            ("tape detach", [format!("{cb}TapeDetach("), tape_sub.clone()]),
        ] {
            let needles: Vec<&str> = needles.iter().map(String::as_str).filter(|n| !n.is_empty()).collect();
            assert!(routes(tag, &needles), "open tags {label} {tag}, but the {frame} does not route {tag} to {cls}");
        }
    }
    // MAMA arm routes OutSlot Forward(0) and discards FAMA, through the same
    // caller-owned sink the composed peek uses: Java has no out-params, so a
    // multi-output sub-handle's N values leave the call in an object whichever
    // verb asks for them (#310).
    assert!(s.contains("MamaOut subOut = new MamaOut();"));
    assert!(s.contains("((MamaStream) sub).update(inReal, subOut);"));
    assert!(s.contains("return subOut.mama;"));
    assert!(
        !s.contains("MamaStream.Value"),
        "the record is gone, not renamed"
    );
    // …and the fill hands the Discard slot a scratch array: every output is required.
    assert!(s.contains("mamaOpenAndFill(inReal, 0.5, 0.05, outReal, new double[historyLen])"));
    assert!(s.contains(
        "mamaOpenAndFillInternal(inReal, startIdx, 0.5, 0.05, outBegIdx, outNBElement, outReal, new double[historyLen])"
    ));
    assert!(!s.contains(", null)"));
    // The identity test runs once, at open, and also covers the
    // period-independent TA_MAType_DISABLED identity (issue #93); the per-bar
    // frames route on the tag it stores.
    assert!(s.contains("if( optInTimePeriod == 1 || optInMAType == MAType.DISABLED ) {"));
    assert!(s.contains("sp.arm = -1;"));
    assert!(s.contains("case -1:"));
}

#[test]
fn test_java_mavp_period_bank() {
    let s = java_stream_section("mavp");
    assert!(s.contains("private MaStream[] bank;"));
    // T1 deep-copy trap (design review): the bank must copy ELEMENT-WISE —
    // Object-array clone() would alias sub-streams and corrupt peek.
    assert!(s.contains("this.bank[bankIdx] = new MaStream(other.bank[bankIdx]);"));
    assert!(!s.contains("other.bank.clone()"), "bank.clone() is the aliasing trap");
    // Lockstep advance + clamp-select.
    assert!(s.contains("for( int bankIdx = 0; bankIdx < sp.bank.length; bankIdx++ ) {"));
    // Shared max-period seeding anchor.
    assert!(s.contains("maLookback(optInMaxPeriod, optInMAType)"));
    // Fill replays history (no per-bar array exists to un-discard), through
    // the very step `update` runs.
    assert!(s.contains("java.util.Arrays.copyOfRange(inReal, 0, lookbackTotal + 1)"));
    assert!(s.contains("mavpStepImpl(sp, inReal[t], inPeriods[t]);"));
    // #445: each slot drops its own copy of the prices as soon as it is open,
    // the tape is longer than the deepest lag any slot reads, the bar enters the
    // tape before any slot steps, and a copy owns its tape.
    assert!(s.contains("int slotReach = maTapeDetach(bank[bankIdx]);"));
    assert!(s.contains("while( size <= reach ) {"));
    let step = &s[s.find("private void mavpStepImpl(").unwrap()..];
    let step = &step[..step.find("private void mavpTapeOpen(").unwrap()];
    // The window arm writes the bar too; the bank arm's is the last one.
    let bank_write = step.rfind("sp.tape[sp.tapePos] = inReal;").expect("the step writes the bar into the tape");
    assert!(bank_write < step.find("maStepTape(sp.bank[bankIdx], sp.tape, tapeBase, sp.tapeMask, inReal)").unwrap());
    let write = step.find("sp.tape[sp.tapePos] = inReal;").unwrap();
    assert!(s.contains("this.tape = other.tape.clone();"));
    // Peek reads the selected slot through the tape and never writes it.
    let peek = &s[s.find("public double peek(").unwrap()..];
    let peek = &peek[..peek.find("public double value(").unwrap()];
    assert!(peek.contains("core.maPeekTape(sp.bank[slot], sp.tape,"));
    assert!(!peek.contains(".update(") && !peek.contains("StepTape") && !peek.contains("tape[sp."));
    // Window mode: nothing provokes a failure inside the evaluation, so a tape
    // committed before it would pass every runtime gate.
    let narrow = format!("if( optInMaxPeriod - optInMinPeriod + 1 < {} ) window = false;", ta_codegen_lib::streaming::WINDOW_MIN_BAND);
    assert_eq!(s.matches(&narrow).count(), 2, "both opens keep the bank for a narrow band");
    let eval = step.find("double v = mavpEvalWindow(sp, inReal, cp);").expect("the window step");
    assert!(eval < write, "the window step commits the bar only after evaluating it");
}

/// The arms' tape entries (#445): the step reads the history from the tape and
/// keeps no copy of it, the peek only reads the tape, shadowing the bar where
/// its read can reach it (ZLEMA at lag 0) and not where it lags (SMA), and an
/// arm with no history of its input delegates to its ordinary step.
#[test]
fn test_java_tape_entries() {
    let sma = java_stream_section("sma");
    let step = &sma[sma.find("private double smaStepTape(").unwrap()..];
    let step = &step[..step.find("private double smaPeekTape(").unwrap()];
    assert!(step.contains("tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask]"));
    // The re-sum window the ring serves reads the tape at its own offset.
    assert!(step.contains("tape[(tapeBase - j) & tapeMask]"));
    assert!(!step.contains("sp.ring_trailingIdx_inReal") && !step.contains("sp.ringPos_trailingIdx"));
    assert!(!step.contains("win_"), "no window buffer under the tape either");
    assert!(step.contains("sp.outRangeCount++;"));
    let peek = &sma[sma.find("private double smaPeekTape(").unwrap()..];
    let peek = &peek[..peek.find("private int smaTapeDetach(").unwrap()];
    assert!(!peek.contains("tape[tapeBase & tapeMask] ="), "the peek never stores the bar");
    assert!(!peek.contains("pkSlot"), "SMA's reads all lag a bar or more: nothing to shadow");
    assert!(!peek.contains("tape[(tapeBase - j) & tapeMask]"), "the step that lands on a re-sum ran it");
    let zlema = java_stream_section("zlema");
    let peek = &zlema[zlema.find("private double zlemaPeekTape(").unwrap()..];
    let peek = &peek[..peek.find("private int zlemaTapeDetach(").unwrap()];
    assert!(!peek.contains("tape[tapeBase & tapeMask] ="), "the peek shadows the bar instead of storing it");
    assert!(peek.contains("pkSlot0 = tapeBase & tapeMask;"));
    // Zero-length, never null: the copy constructor clones every array field.
    assert!(sma.contains("sp.ring_trailingIdx_inReal = new double[0];"));

    let ema = java_stream_section("ema");
    assert!(ema.contains("emaStepImpl(sp, inReal);\n      sp.left--;"));
    assert!(ema.contains("private int emaTapeDetach( EmaStream sp )\n   {\n      return 0;"));

    let ma = java_stream_section("ma");
    assert!(ma.contains("sp.cur_outReal = smaStepTape((SmaStream) sp.sub, tape, tapeBase, tapeMask, inReal);"));
    assert!(ma.contains("return maPeekTapeRest(sp, tape, tapeBase, tapeMask, inReal);"));
}

// ---------------------------------------------------------------------------
// Composed tier
// ---------------------------------------------------------------------------

#[test]
fn test_java_stoch_composed() {
    let s = java_stream_section("stoch");
    // Owned public sub-handles, deep-copied in the copy constructor.
    assert!(s.contains("MaStream sub0;"));
    assert!(s.contains("MaStream sub1;"));
    assert!(s.contains("this.sub0 = new MaStream(other.sub0);"));
    // Pipeline in batch tail order over per-bar scalars.
    assert!(s.contains("cur_tempBuffer = sp.sub0.update(cur_tempBuffer);"));
    // Open: scratch outputs + sub-opens spliced at the consumption points. At
    // stride 1 the scratch IS the caller's array, so the Fill tail has nothing
    // left to copy back (issue #205).
    assert!(s.contains("double[] sc_outSlowK = outStride == 1 ? outSlowK : new double[historyLen];"));
    assert!(s.contains("OpenInternal(java.util.Arrays.copyOfRange("));
    assert!(
        !s.contains("System.arraycopy(sc_outSlowK, 0, outSlowK, 0, outNBElement.value);"),
        "the stride-1 copy-back is elided: the scratch already IS outSlowK"
    );
    // Multi-output OUT class with the stripped field names (#310).
    assert!(s.contains("public static final class StochOut {"));
    assert!(s.contains("public double slowK;"));
    assert!(s.contains("public double slowD;"));
}

/// The sub-open range materialization (issue #203). Java has no slice type, so
/// the range the callee may read is conveyed by copying it out — except where
/// the range is already the whole array, which is decidable here: the source is
/// one of the function's own inputs (all `historyLen` long, checked by the open
/// validation) and the range ends at `endIdx`.
///
/// **No value gate can see this.** The callee reads the same numbers either
/// way, so the servers, `stream_verify` and the cross-language hashes all agree
/// whichever shape is emitted; the shape is the only observable. Both
/// directions are therefore pinned, and both can fail: restoring the copy fails
/// the elision half, and eliding unconditionally fails the retention half —
/// the latter would truncate nothing and hand `MA` a `tempBuffer` far longer
/// than the sub-call's own `endIdx`.
#[test]
fn test_java_composed_sub_open_elides_only_whole_array_copies() {
    // Elided: three own price inputs, each at `endIdx`.
    let adxr = java_stream_section("adxr");
    assert!(
        adxr.contains(
            "adxOpenAndFillInternal(inHigh, inLow, inClose, startIdx - (optInTimePeriod - 1)"
        ),
        "own inputs at endIdx pass straight through"
    );
    // Retained: an intermediate buffer at a computed sub-range, in the same
    // function family — the copy is what carries the length there. STOCH's
    // slow-K is also the one sub-call the #192 fusion declines (in place), so
    // this pins the unfused shape and the ADXR row above pins the fused one.
    let stoch = java_stream_section("stoch");
    assert!(
        stoch.contains("maOpenInternal(java.util.Arrays.copyOfRange(tempBuffer, 0, (outIdx - 1) + 1)"),
        "an intermediate sub-range keeps its copy"
    );
    // Both shapes inside ONE function, so the rule cannot be satisfied by a
    // per-function switch: STOCHRSI's RSI sub reads the whole input, its STOCHF
    // sub a prefix of the RSI series.
    let stochrsi = java_stream_section("stochrsi");
    assert!(
        stochrsi.contains("rsiOpenAndFillInternal(inReal, startIdx - lookbackSTOCHF"),
        "STOCHRSI's own input is elided"
    );
    assert!(
        stochrsi.contains(
            "stochfOpenAndFillInternal(java.util.Arrays.copyOfRange(tempRSIBuffer, 0, (tempArraySize - 1) + 1)"
        ),
        "STOCHRSI's intermediate prefix keeps its copy"
    );

    // Sweep: no whole-array copy of an own input survives anywhere, and the
    // genuine sub-ranges are still there (a blanket elision would pass the
    // first half alone).
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    let enums = parser::enums::load_enums(&input_dir().join("enums.yaml"));
    let mut retained = 0usize;
    for name in streaming_indicators() {
        let dir = input_dir().join(&name);
        let mut func = parser::yaml::parse_yaml(&dir.join(format!("{name}.yaml")));
        let parsed = parser::c_source::parse_c_source(&dir.join(format!("{name}.c")));
        parser::c_source::wire_parsed_source(&mut func, &parsed);
        let out = backends::java::generate(&func, &enums, registry, helpers);
        for input in ta_codegen_lib::streaming::input_array_names(&func) {
            assert!(
                !out.contains(&format!("copyOfRange({input}, 0, (endIdx) + 1)")),
                "{name}: whole-array copy of own input `{input}` — the array already says its length"
            );
        }
        // Both sub-open shapes: fused (#192) and the in-place one it declines.
        // Counted only when the line still carries the `, 0, (` the negative
        // needle above assumes, so a re-rendering of the copy cannot quietly
        // turn that assertion vacuous — it fails this floor instead.
        retained += out
            .lines()
            .filter(|l| l.contains("Internal(java.util.Arrays.copyOfRange(") && l.contains(", 0, ("))
            .count();
    }
    assert!(
        common::sweep_filtered() || retained >= 5,
        "the genuine sub-range copies vanished ({retained} left), or the copy is no longer \
         rendered as `copyOfRange(x, 0, (e) + 1)` — in which case the whole-array assertion \
         above is matching nothing and must be respelled"
    );
}

#[test]
fn test_java_adxr_delay_line() {
    let s = java_stream_section("adxr");
    let step = &s[s.find("void adxrStepImpl(").expect("step")..];
    let step = &step[..step.find("\n   }").expect("step end")];
    // The tap loads the oldest slot before the push overwrites it, and the
    // position wraps with a sign mask, not a `%`.
    let read = step.find("lagTap0_0 = sp.lagBuf0[sp.lagPos0];").expect("tap load");
    let push = step.find("sp.lagBuf0[lagPosL0] = lagIn0;").expect("push");
    assert!(read < push, "the combine reads the oldest slot before the push:\n{step}");
    assert!(step.contains("lagPosL0 = lagPosL0 & (lagPosL0 - lagCapL0 >> 31);"), "wrap by sign mask:\n{step}");
    assert!(!step.contains('%'), "no modulo in the step:\n{step}");
}

// ---------------------------------------------------------------------------
// Emit ratchet
// ---------------------------------------------------------------------------

/// Every stream-flagged function emits a Java stream section — the sweep names
/// the first that does not.
///
/// Two vacuities, and neither assertion closes the other's. The CORPUS axis is
/// a floor: a tree that lost most of its YAML must not pass by sweeping three
/// functions. The PARSER axis is an identity against a count taken WITHOUT
/// `parse_yaml`, because a regression that stopped setting the flag shrinks the
/// sweep and both sides of a floor together.
#[test]
fn test_java_stream_emit_ratchet() {
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    let enums = parser::enums::load_enums(&input_dir().join("enums.yaml"));
    let mut total = 0usize;
    for name in streaming_indicators() {
        let dir = input_dir().join(&name);
        let mut func = parser::yaml::parse_yaml(&dir.join(format!("{name}.yaml")));
        total += 1;
        let parsed = parser::c_source::parse_c_source(&dir.join(format!("{name}.c")));
        parser::c_source::wire_parsed_source(&mut func, &parsed);
        let out = backends::java::generate(&func, &enums, registry, helpers);
        assert!(
            out.contains("/**** Streaming API *****/"),
            "{name}: declared streamable but no Java stream section"
        );
    }

    let declared = stream_flagged_yaml_count();
    assert!(
        common::sweep_filtered() || declared >= 200,
        "only {declared} stream-flagged yaml(s) — the corpus shrank"
    );
    assert_eq!(
        total, declared,
        "sweep saw {total} stream-flagged function(s), the yaml declares {declared} — the \
         flag was dropped on the way through parse_yaml, leaving this suite over a smaller \
         corpus and calling it clean"
    );
}

/// The stream-flagged corpus counted without `parse_yaml`, so it cannot move
/// with the mapping it is checking. Untyped rather than scanned as text: the
/// flag list is valid YAML in several shapes, and recognising fewer would red
/// this suite on an indicator's authoring STYLE.
fn stream_flagged_yaml_count() -> usize {
    let mut n = 0usize;
    for name in common::discover_indicators() {
        let dir = input_dir().join(&name);
        let text = std::fs::read_to_string(dir.join(format!("{name}.yaml"))).expect("yaml");
        let doc: serde_yaml::Value = serde_yaml::from_str(&text)
            .unwrap_or_else(|e| panic!("{}: {e}", dir.display()));
        let flags = &doc["flags"];
        let flagged = flags.as_str() == Some("stream")
            || flags
                .as_sequence()
                .is_some_and(|v| v.iter().any(|f| f.as_str() == Some("stream")));
        if flagged {
            n += 1;
        }
    }
    n
}

// ---------------------------------------------------------------------------
// Merged Open family: three entry points over one `<base>_OpenImpl`
// ---------------------------------------------------------------------------
//
// The numerics are one emission, `<base>_OpenImpl(..., int outStride)`. The two
// filling entries pass stride 1 and the caller's arrays; `_OpenInternal` passes
// stride 0 and a one-element sink, so every write collapses onto slot 0 and that
// slot ends holding the last history value — which is also what makes the
// `sp.cur_*` capture resolve with no special case. A split opener's
// `_OpenInternal` hands that sink to its sink frame instead. The public
// `_OpenAndFill` is
// `_OpenAndFillInternal` at anchor 0 with the aliasing guard in front, mirroring
// `_Open` over `_OpenInternal`; that symmetry is what leaves no entry point
// emitted unreachable. `Dispatch` (MA) and `PeriodBank` (MAVP) are exempt and
// hand-roll a body per entry.

#[test]
fn java_open_family_is_one_core_with_three_entries() {
    let s = java_stream_section("cdlhammer");
    assert_eq!(
        s.matches("private RetCode cdlhammerOpenImpl(").count(),
        1,
        "the numerics are emitted exactly once"
    );
    assert!(s.contains("int outStride )"), "the numerics take a stride");
    // Each entry reaches the numerics, and none of them re-transcribes it.
    // The public fill goes through the anchored seam rather than straight down,
    // which is what keeps the seam reachable for every function.
    for (w, callee) in [
        ("CdlhammerStream cdlhammerOpenInternal(", "cdlhammerOpenSinkFrame("),
        ("CdlhammerStream cdlhammerOpenAndFillInternal(", "cdlhammerOpenImpl("),
        ("public CdlhammerStream cdlhammerOpenAndFill(", "cdlhammerOpenAndFillInternal("),
        ("public CdlhammerStream cdlhammerOpen(", "cdlhammerOpenInternal("),
    ] {
        let at = s.find(w).unwrap_or_else(|| panic!("missing {w}"));
        // Wide enough for the four price legs' presence checks to precede the
        // delegating call on a candlestick's public fill.
        let body = &s[at..at + 1600.min(s.len() - at)];
        assert!(body.contains(callee), "{w} delegates to {callee}:\n{body}");
        assert!(
            !body.contains("BodyPeriodTotal"),
            "{w} must not re-transcribe the algorithm"
        );
    }
    // No adapter tier survives between an entry point and the numerics.
    // Both names still EXIST in the corpus -- MA and MAVP keep them -- so these
    // are discriminators, not assertions about a word nothing emits.
    for gone in ["CDLHAMMER_OpenAndFillImpl(", "CDLHAMMER_OpenAndFillInternalImpl("] {
        assert!(!s.contains(gone), "{gone} is a retired tier on a merged function");
    }
}

#[test]
fn java_plain_open_uses_a_one_element_sink_at_stride_zero() {
    let s = java_stream_section("cdlhikkake");
    assert!(!s.contains("cdlhikkakeOpenSinkFrame("), "the pin needs an opener that keeps one body");
    let at = s
        .find("CdlhikkakeStream cdlhikkakeOpenInternal(")
        .expect("the anchored plain open");
    let body = &s[at..at + 800.min(s.len() - at)];
    assert!(body.contains("new int[1]"), "an int output sinks into a 1-element array:\n{body}");
    assert!(body.contains(", 0);"), "the plain open passes stride 0:\n{body}");
}

#[test]
fn java_output_writes_are_stride_scaled() {
    let s = java_stream_section("cdlhikkake");
    assert!(!s.contains("cdlhikkakeOpenSinkFrame("), "the pin needs an opener that keeps one body");
    assert!(
        s.contains("outInteger[outIdx++ * outStride] = 0;"),
        "per-bar output writes scale by the stride"
    );
}

// ---------------------------------------------------------------------------
// Split openers
// ---------------------------------------------------------------------------

/// The braced body of the definition `needle` starts.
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

/// Every streaming candlestick: `(camelCase base, stream section)`.
fn candlestick_sections() -> Vec<(String, String)> {
    streaming_indicators()
        .into_iter()
        .filter(|name| load_indicator(name).0.is_candlestick())
        .map(|name| (backends::common::camel_words(&name.to_uppercase()), java_stream_section(&name)))
        .collect()
}

/// Every streaming function whose opener splits, by its camelCase base.
fn framed_sections() -> Vec<common::Framed> {
    streaming_indicators()
        .into_iter()
        .filter_map(|name| {
            let base = backends::common::camel_words(&name.to_uppercase());
            let s = java_stream_section(&name);
            s.contains(&format!("private RetCode {base}OpenSinkFrame("))
                .then(|| common::Framed::new(&load_indicator(&name).0, base, s))
        })
        .collect()
}

/// `body` with every `candleRange(...)` call written as the range it stands
/// for. An opener over the JIT limit calls it in straight-line code, so its
/// sink frame's last pass and its opener's loop spell the same range two ways.
fn candle_ranges_inlined(body: &str) -> String {
    let call = "candleRange(";
    let mut out = String::new();
    let mut rest = body;
    while let Some(i) = rest.find(call) {
        let args = &rest[i + call.len()..];
        let end = args.find(')').expect("candleRange call closes");
        let a: Vec<&str> = args[..end].split(", ").collect();
        assert_eq!(a.len(), 5, "candleRange takes a range type and four prices: {}", &args[..end]);
        out.push_str(&rest[..i]);
        out.push_str(&backends::java::candle_range_inline(a[0], a[1], a[2], a[3], a[4]));
        rest = &args[end + 1..];
    }
    out.push_str(rest);
    out
}

fn is_loop_head(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("while(") || t.starts_with("for(") || t.starts_with("do {")
}

#[test]
fn a_java_split_open_internal_calls_its_sink_frame() {
    if common::sweep_filtered() {
        return;
    }
    let framed = framed_sections();
    for common::Framed { base, section: s, .. } in &framed {
        let open = body_of(s, &format!("private RetCode {base}OpenImpl("));
        let sink = format!("private RetCode {base}OpenSinkFrame(");
        assert!(!s.contains(&format!("{base}OpenFillFrame(")), "{base}: stride 1 runs the strided body, not a frame");
        assert!(open.contains("* outStride] = "), "{base}: the opener keeps its strided body");
        let internal = body_of(s, &format!("Stream {base}OpenInternal("));
        assert!(
            internal.contains(&format!("{base}OpenSinkFrame(")) && !internal.contains(&format!("{base}OpenImpl(")),
            "{base}OpenInternal opens through the sink frame:\n{internal}"
        );
        assert!(!common::calls_an_opener(&open, base), "{base}OpenImpl calls another opener:\n{open}");
        assert!(common::stride_only_scales(&open), "{base}OpenImpl branches on its stride:\n{open}");
        let frame = body_of(s, &sink);
        let guard = frame.find("if( startIdx >= historyLen ) {").unwrap_or_else(|| panic!("{base}: no anchor guard:\n{frame}"));
        assert!(!frame[..guard].lines().any(is_loop_head), "{base}: the sink frame loops before its anchor guard:\n{frame}");
        let from = open.find("int historyLen").expect("history length");
        let at = open.find("if( startIdx >= historyLen ) {").expect("anchor guard");
        let checks = &open[from..at + open[at..].find("}\n").expect("guard closes") + 2];
        assert!(frame.contains(checks), "{base}: the sink frame runs other checks than OpenImpl:\n{checks}");
        let sig = &s[s.find(&sink).expect("defined")..];
        assert!(!sig[..sig.find(')').expect("signature closes")].contains("outStride"), "{sink} takes a stride");
        assert!(!frame.contains("outStride"), "{sink} has its stride built in");
    }
    common::assert_split_floor(&framed);
    let mut single = 0usize;
    for (base, s) in candlestick_sections() {
        if s.contains(&format!("private RetCode {base}OpenSinkFrame(")) {
            continue;
        }
        assert!(!s.contains(&format!("{base}OpenFillFrame(")), "{base}: stride 1 runs the strided body, not a frame");
        let open = body_of(&s, &format!("private RetCode {base}OpenImpl("));
        assert!(open.contains("* outStride] = "), "{base}: the opener keeps its strided body");
        single += 1;
    }
    // The misfits by construction: their decisions assign pattern state.
    assert_eq!(single, 2, "only CDLHIKKAKE and CDLHIKKAKEMOD keep one body");
}

/// The sink frame's history loop is the strided opener's pass with only its
/// carried statements kept, in order; its last pass decides the last bar once,
/// into slot 0, and runs the same carried statements.
#[test]
fn a_java_sink_frame_decides_only_the_last_bar() {
    if common::sweep_filtered() {
        return;
    }
    let framed = framed_sections();
    let (mut loops, mut carried) = (0usize, 0usize);
    for f in &framed {
        let (common::Framed { base, section: s, .. }, out) = (f, f.out());
        let sink = candle_ranges_inlined(&body_of(s, &format!("private RetCode {base}OpenSinkFrame(")));
        let fill = candle_ranges_inlined(&body_of(s, &format!("private RetCode {base}OpenImpl(")));
        let found = common::history_loops(&common::squeezed_lines(&sink));
        let passes = common::fill_carried(&common::squeezed_lines(&fill), out);
        assert_eq!(
            found.len(),
            sink.matches("outNBElement.value = outIdx;").count(),
            "{base}: one loop over the history per region:\n{sink}"
        );
        assert_eq!(found.len(), passes.len(), "{base}: a history loop per storing loop of the opener");
        for ((history, after), pass) in found.iter().zip(&passes) {
            loops += 1;
            carried += pass.len();
            assert!(history.iter().any(|l| l == "outIdx+=1;"), "{base}: the history loop drops the output count:\n{history:#?}");
            assert_eq!(&common::without_cursor_steps(history), pass, "{base}: the history loop is not the opener's carried pass");
            common::assert_last_pass(base, after, pass, out);
        }
        assert_eq!(
            sink.matches(&format!("sp.cur_{out} = {out}[0];")).count(),
            found.len(),
            "{base}: every region's capture reads the sink"
        );
        assert_eq!(
            fill.matches(&format!("sp.cur_{out} = {out}[(outNBElement.value - 1) * outStride];")).count(),
            found.len(),
            "{base}: every region's capture reads the caller's last element"
        );
        assert!(
            fill.contains(&format!("{out}[outIdx++ * outStride] = ")) || fill.contains(&format!("{out}[outIdx * outStride] = ")),
            "{base}: the opener stores at the strided index"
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
fn java_public_fill_keeps_the_aliasing_guards() {
    // #108/#130: Java is the one managed backend where `out == in` compiles, so
    // a filling open must reject it by reference. The guard sits on the PUBLIC
    // frame, the only one that can be handed a caller-owned array it did not
    // vet: the plain open sinks into a fresh array, and every composed call into
    // the anchored seam passes a destination `SubCallStep::is_fusable` already
    // proved disjoint. It throws rather than answering a code, because the
    // public frame is where a code becomes an exception.
    let s = java_stream_section("accbands");
    let at = s
        .find("public AccbandsStream accbandsOpenAndFill(")
        .expect("public fill");
    // Sliced to the frame's END, not to a byte budget: the frame grows when a
    // rule is added to it, and a budget turns that into a false failure.
    let end = s[at..].find("\n   }\n").map_or(s.len() - at, |e| e + 4);
    let body = &s[at..at + end];
    assert!(
        body.contains("outRealUpperBand == inHigh"),
        "output-vs-input guard survives on the public fill:\n{body}"
    );
    assert!(
        body.contains("outRealUpperBand == outRealMiddleBand"),
        "output-vs-output guard survives on the public fill:\n{body}"
    );
    assert!(
        body.contains("throw streamFailure(\"ACCBANDS openAndFill\", RetCode.BAD_PARAM);"),
        "the guard throws through the opener's shared mapping:\n{body}"
    );
    // Paired negatives: both are false today only because the guard moved UP,
    // so a re-render that pushes it back down fails the positive above.
    for (w, why) in [
        ("AccbandsStream accbandsOpenInternal(", "the plain open sinks into fresh arrays"),
        ("AccbandsStream accbandsOpenAndFillInternal(", "the composed seam's destinations are proved disjoint"),
    ] {
        let sat = s.find(w).unwrap_or_else(|| panic!("missing {w}"));
        let sbody = &s[sat..sat + 900.min(s.len() - sat)];
        assert!(!sbody.contains("outRealUpperBand == inHigh"), "{why}, so {w} must not carry the guard:\n{sbody}");
    }
}

#[test]
fn java_exempt_tiers_keep_a_body_per_entry() {
    // MA and MAVP differ between entry points by more than a stride -- which
    // callee tier they call, and an anchor clamp -- so they hand-roll one
    // RetCode-returning body each instead of sharing one strided `_OpenImpl`.
    // The discriminator is that signature: an exempt `_OpenImpl` takes no
    // stride. Asserting the ABSENCE of a name would now hold for all 176.
    for (name, base) in [("ma", "maOpenImpl"), ("mavp", "mavpOpenImpl")] {
        let s = java_stream_section(name);
        let at = s
            .find(&format!("private RetCode {base}("))
            .unwrap_or_else(|| panic!("{base}"));
        let sig = &s[at..at + s[at..].find(')').expect("signature closes")];
        assert!(
            !sig.contains("int outStride"),
            "{base} is exempt: its open body is not the strided numerics:\n{sig}"
        );
        let fill = base.replace("OpenImpl", "OpenAndFillImpl");
        assert!(
            s.contains(&format!("private RetCode {fill}(")),
            "{base} keeps a separate fill body"
        );
    }
    // ...and the merged tiers are the other side of that discriminator.
    let s = java_stream_section("sma");
    let at = s.find("private RetCode smaOpenImpl(").expect("smaOpenImpl");
    let sig = &s[at..at + s[at..].find(')').expect("signature closes")];
    assert!(sig.contains("int outStride"), "a merged tier's open body IS the strided numerics");
    assert!(!s.contains("private RetCode smaOpenAndFillImpl("), "and it needs no second body");
}

#[test]
fn java_composed_copy_out_is_stride_guarded() {
    // Issue #205: the fill-mode scratch aliases the caller's array, so the
    // stride-guarded copy-back is gone. The negative alone would pass on any
    // re-render of the copy, so it is paired with the positive that must
    // replace it — one of the two fails whichever way the shape drifts.
    let s = java_stream_section("adxr");
    assert!(
        s.contains("double[] sc_outReal = outStride == 1 ? outReal : new double[historyLen];"),
        "fill mode aliases the scratch onto the caller's array"
    );
    assert!(
        !s.contains("System.arraycopy(sc_outReal, 0, outReal,"),
        "no copy-back survives: the scratch already IS outReal at stride 1"
    );
}

/// The handle's fixed-size accumulator fields: an array the BATCH body declares
/// with a literal size. Off the emitted code, never a name list.
fn accumulator_fields(section: &str, batch: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for line in section.lines() {
        if !line.starts_with("      ") || line.starts_with("       ") {
            continue;
        }
        let Some(d) = line.trim().strip_suffix(';') else { continue };
        let Some(d) = d.strip_prefix("private ") else { continue };
        let Some((ty, name)) = d.split_once(' ') else { continue };
        if !ty.ends_with("[]") || !name.chars().all(|c| c.is_alphanumeric() || c == '_') {
            continue;
        }
        let decl = format!("{ty} {name} = new {}[", ty.trim_end_matches("[]"));
        if batch.match_indices(&decl).any(|(i, _)| {
            batch[i + decl.len()..].split_once(']').is_some_and(|(n, _)| n.parse::<u32>().is_ok())
        }) {
            out.insert(name.to_string());
        }
    }
    out
}

/// No tier copies a handle to peek it — swept over the whole corpus.
///
/// Structural, because no value gate can see it: a peek that copied and then
/// wrote the copy would still answer correctly. What it costs is the frame's
/// flat-in-period overhead, which is what the frame is for.
#[test]
fn no_java_peek_copies_the_handle() {
    /// The handle's own fields: a declaration at the class's own indent
    /// (`      private double[] ring_x;`).
    fn handle_fields(s: &str) -> BTreeSet<String> {
        s.lines()
            .filter(|l| l.starts_with("      ") && !l.starts_with("       "))
            .filter_map(|l| l.trim().strip_suffix(';'))
            .filter_map(|d| d.strip_prefix("private "))
            .filter_map(|d| d.split_once(' '))
            .filter(|(_, n)| {
                !n.is_empty() && n.chars().all(|c| c.is_alphanumeric() || c == '_')
            })
            .map(|(_, n)| n.to_string())
            .collect()
    }

    /// Every name `line` writes, with any subscript stripped, each paired with
    /// whether that write also DECLARES the name. Empty when it writes nothing.
    ///
    /// Every operator that stores, not just `=`. `x += e`, `x++` and `++x`
    /// reach the same slot `x = e` does, and none of them can declare a name,
    /// so each is a write to a name the frame must already have declared —
    /// which is the rule this sweep exists to enforce. The emitted frames carry
    /// all three shapes: `periodTotal += inReal;` is SMA's, `pkIdx0 = i++ &
    /// sp.xMask;` and `while( ++i <= today )` are the extrema and Hilbert
    /// tiers'. Reading `=` alone enforced the rule on one operator out of
    /// several and passed the rest through as if they wrote nothing.
    fn write_targets(line: &str) -> Vec<(&str, bool)> {
        /// The trailing name of `lhs`: `x` / `sp.x` / `x[i]` -> the name.
        fn name_of(lhs: &str) -> Option<&str> {
            let lhs = lhs.trim();
            // A subscript holds spaces of its own — `sp.x[sp.today & sp.xMask]`
            // is the extrema tiers' store — so the last SPACE-separated token
            // is part of the index there, not the name.
            if lhs.ends_with(']') {
                let n = ident_before(lhs, lhs.len());
                return (!n.is_empty()).then_some(n);
            }
            // The declared name is the LAST token; strip its subscript there,
            // not over the whole left side — `double[] x = ...` carries a `[`
            // in the TYPE, and cutting at it would name the type instead.
            let last = lhs.rsplit(' ').next()?;
            let last = last.split_once('[').map_or(last, |(h, _)| h);
            (!last.is_empty() && last.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '.'))
                .then_some(last)
        }

        fn is_name_byte(c: u8) -> bool {
            c.is_ascii_alphanumeric() || c == b'_' || c == b'.'
        }

        /// The identifier ending at `end`, skipping back over a subscript so
        /// `buf[k]++` names `buf`. Empty when there is none.
        fn ident_before(s: &str, end: usize) -> &str {
            let b = s.as_bytes();
            let mut end = end;
            if end > 0 && b[end - 1] == b']' {
                let mut depth = 0usize;
                let mut k = end;
                while k > 0 {
                    k -= 1;
                    match b[k] {
                        b']' => depth += 1,
                        b'[' => {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        _ => {}
                    }
                }
                if depth != 0 {
                    return "";
                }
                end = k;
            }
            let mut start = end;
            while start > 0 && is_name_byte(b[start - 1]) {
                start -= 1;
            }
            &s[start..end]
        }

        /// The identifier starting at `start`. Empty when there is none.
        fn ident_after(s: &str, start: usize) -> &str {
            let b = s.as_bytes();
            let mut end = start;
            while end < b.len() && is_name_byte(b[end]) {
                end += 1;
            }
            &s[start..end]
        }

        let l = line.trim().trim_end_matches(';').trim_end();
        let b = l.as_bytes();
        let mut out = Vec::new();

        // The assignment first, so a `for( int i = 0; ...; i++ )` header has
        // declared `i` before its own increment is read below.
        //
        // The first `=` that stores: `==`/`!=`/`<=`/`>=` compare, while
        // `<<=`/`>>=` store — which is why the `<`/`>` case looks one
        // character further back.
        let eq = (0..b.len()).find(|&i| {
            if b[i] != b'=' {
                return false;
            }
            let prev = i.checked_sub(1).map(|k| b[k]);
            let compare = b.get(i + 1) == Some(&b'=')
                || matches!(prev, Some(b'=' | b'!'))
                || (matches!(prev, Some(b'<' | b'>')) && i.checked_sub(2).map(|k| b[k]) != prev);
            !compare
        });
        if let Some(eq) = eq {
            const OPS: [char; 10] = ['+', '-', '*', '/', '%', '&', '|', '^', '<', '>'];
            let lhs = &l[..eq];
            let compound = lhs.ends_with(OPS);
            let lhs = lhs.trim_end_matches(OPS);
            // A declaration is `<type> <name> =`; neither a compound store nor
            // a subscripted target is ever one.
            let declares = !compound
                && !lhs.trim().ends_with(']')
                && lhs.trim().split(' ').count() > 1;
            out.extend(name_of(lhs).map(|n| (n, declares)));
        }

        // `x++` / `++x`, anywhere on the line — an increment inside a `while`
        // or `if` header writes exactly as one on its own does.
        let mut i = 0usize;
        while i + 1 < b.len() {
            if !((b[i] == b'+' && b[i + 1] == b'+') || (b[i] == b'-' && b[i + 1] == b'-')) {
                i += 1;
                continue;
            }
            let before = ident_before(l, i);
            let name = if before.is_empty() { ident_after(l, i + 2) } else { before };
            if !name.is_empty() {
                out.push((name, false));
            }
            i += 2;
        }
        out
    }

    let mut swept = 0usize;
    let mut frames = 0usize;
    let mut writes = 0usize;
    let mut sink_sites: BTreeSet<String> = BTreeSet::new();
    let mut bounded: BTreeSet<String> = BTreeSet::new();
    let mut fixtures = 0usize;
    let mut fully_shadowed: BTreeSet<String> = BTreeSet::new();
    let mut offenders: Vec<String> = Vec::new();
    for name in streaming_indicators() {
        let (func, enums) = load_indicator(&name);
        let registry = common::make_registry();
        let helpers = common::make_helpers();
        let batch = backends::java::generate(&func, &enums, registry, helpers);
        let s = java_stream_section(&name);
        let Some(at) = s.find(" peek( ") else { continue };
        let start = s[..at].rfind("      public ").expect("a peek signature");
        let end = s[start..].find("\n      }").map_or(s.len(), |k| start + k);
        let head = s.find("PeekHead( ").map(|at| body_of(&s[at..], "PeekHead( ")).unwrap_or_default();
        let peek = &[&s[start..end], &head].concat()[..];
        swept += 1;
        if peek.contains(" sp = this;") {
            frames += 1;
        }
        let fields = handle_fields(&s);
        // Hoisted: the copy check below consults it per line, and the
        // non-vacuity counter after the loop still uses the same set.
        let accs = accumulator_fields(&s, &batch);
        // A `synth<n>` fixture is a construct probe copied into input/ by
        // scripts/synth_gate.py, never a shipped function — the same family
        // `--function=SYNTH` selects. It is the discriminator because the
        // fixtures live in input/ exactly as shipped functions do once
        // injected, and nothing else tells them apart.
        let fixture = name.starts_with("synth");
        if fixture {
            fixtures += 1;
        }
        let mut locals: BTreeSet<&str> = BTreeSet::new();
        for line in peek.lines() {
            let l = line.trim();
            // A frame writes locals. A bare `cur_x = ...` whose name the frame
            // never DECLARED resolves to the handle field of that name and
            // commits it — which is what a composed output reached only through
            // an alias used to do. A value gate sees it only if the corrupted
            // field is one an output reads back; this sweep names it directly.
            // A comment carries these operators too, so the write sweep reads
            // code lines only — as the allocation checks below already do.
            let code = l.starts_with("//") || l.starts_with("/*") || l.starts_with("*");
            if let Some(n) = bare_decl(l).filter(|_| !code) {
                locals.insert(n);
            }
            let targets = if code { Vec::new() } else { write_targets(l) };
            for (t, declared) in targets {
                if declared {
                    locals.insert(t);
                } else if t.starts_with("sp.") || (fields.contains(t) && !locals.contains(t)) {
                    offenders.push(format!("{name}: writes the handle: {l}"));
                } else {
                    writes += 1;
                }
            }
            // Comments carry the word too, and `throw new
            // TALibArgumentException` is the bar rejection — neither copies a
            // handle. `new <N>Out()` is the sink a COMPOSED frame allocates for
            // a multi-output sub-handle (#310); it is counted separately and
            // pinned to an exact set below rather than blanket-exempted, so a
            // third site fails and so does losing one of the two.
            let composed_sink = !code
                && l.contains(" = new ")
                && l.contains("Out();");
            if composed_sink {
                sink_sites.insert(name.clone());
            }
            let allocates_handle = !code
                && l.contains("new ")
                && !l.starts_with("throw new")
                && !composed_sink;
            // `.clone()` is the OTHER way to allocate here, and matching only
            // `new ` missed it: a frame clones a written array field because a
            // Java array is a reference.
            //
            // ONE copy is contract-legal, and only one: a FIXED-SIZE
            // accumulator, an array the batch body declares with a literal
            // dimension. The frame's job is that its own overhead not grow with
            // the period, and such a copy cannot. Read off the emitted declaration,
            // never a name list, so a period-sized buffer can never qualify.
            //
            // It stays an offender for a SHIPPED function even so. The emitter
            // reaches the copy only where it cannot shadow the write in place
            // (SMA's peek shadows a ring write with a pending `(slot, value)`
            // pair; that needs ONE known write slot, and an arbitrary computed
            // index has none). No shipped function is in that position today,
            // so a shipped one that started copying is a regression from the
            // shadow into the fallback, and this is the only thing that would
            // say so.
            let cloned = (!code)
                .then(|| l.split_once(" = sp."))
                .flatten()
                .and_then(|(_, rhs)| rhs.strip_suffix(".clone();"));
            if let Some(f) = cloned {
                if fixture && accs.contains(f) {
                    bounded.insert(format!("{name}.{f}"));
                } else if accs.contains(f) {
                    offenders.push(format!(
                        "{name}: a SHIPPED peek copies the accumulator {f} rather than shadowing the write: {l}"
                    ));
                } else {
                    offenders.push(format!("{name}: clones the handle's {f}: {l}"));
                }
            } else if allocates_handle || l.contains("copyFrom") || l.contains("PEEK_SCRATCH") {
                offenders.push(format!("{name}: {l}"));
            }
        }
        // The frame must READ an accumulator: a field it never names is
        // no evidence about the copy either way.
        if accs.iter().any(|f| peek.contains(&format!("{f}["))) {
            fully_shadowed.insert(name.clone());
        }
    }
    assert!(common::sweep_filtered() || swept >= 200, "only {swept} peek(s) swept");
    assert_eq!(frames, swept, "{frames} of {swept} peek(s) run a frame");
    assert!(
        common::sweep_filtered() || writes >= 500,
        "only {writes} local writes seen — the store sweep found nothing"
    );
    assert!(
        common::sweep_filtered() || fully_shadowed.len() >= 21,
        "only {} handle(s) have a peek frame that reads an accumulator — the sweep \
         is looking for something that is not there",
        fully_shadowed.len()
    );
    assert!(offenders.is_empty(), "a peek copies:\n{}", offenders.join("\n"));

    // Non-vacuity for the exemption, asserted only where it can be: on the
    // shipped corpus the set is EMPTY and must be, so there is nothing to
    // prove. The fixtures are the only thing that reaches the fallback, so
    // when they are in the tree at least one copy must appear — otherwise the
    // branch above is dead and would pass whatever the emitter did with it.
    if fixtures > 0 {
        assert!(
            !bounded.is_empty(),
            "{fixtures} fixture(s) swept and none reached the bounded-accumulator \
             copy — the exemption is dead code and proves nothing"
        );
    }

    // EXACTLY these, not "at most": another site means a composed multi-output
    // peek whose callee may be over C2's inline budget, where the sink is
    // allocated on every call. `scripts/check_java_inline_budget.py` measures the
    // callees of these.
    let expected: BTreeSet<String> = ["kdj", "ma", "macdext", "stochrsi"]
        .iter()
        .filter(|s| common::swept(s))
        .map(|s| (*s).to_string())
        .collect();
    assert_eq!(
        sink_sites, expected,
        "the set of composed peeks allocating a sub-handle sink moved"
    );
}

/// The SAME residue on the committing verbs, which the peek sweep above cannot
/// see: a composed `update` reaches its multi-output sub-handle through the same
/// caller-owned sink, because Java has no out-params and the API has no
/// sink-less `update`. Pinned as an exact per-function COUNT, not a set — the
/// functions each carry one site per verb. MA carries a third, in the MAMA arm of
/// its tape peek.
///
/// Non-vacuity: the map is asserted non-empty and every counted line is required
/// to be a real `new <N>Out()` allocation, so an emitter that stopped writing
/// them fails here rather than passing with an empty sweep.
#[test]
fn the_composed_sub_handle_sinks_are_exactly_the_costed_sites() {
    let mut sites: BTreeMap<String, usize> = BTreeMap::new();
    for name in streaming_indicators() {
        let s = java_stream_section(&name);
        let n = s
            .lines()
            .filter(|l| {
                let l = l.trim();
                !l.starts_with("//") && !l.starts_with("*") && l.contains(" = new ") && l.ends_with("Out();")
            })
            .count();
        if n > 0 {
            sites.insert(name, n);
        }
    }
    let expected: BTreeMap<String, usize> = [
        ("kdj".to_string(), 2usize),
        ("ma".to_string(), 3usize),
        ("macdext".to_string(), 2usize),
        ("stochrsi".to_string(), 2usize),
    ]
    .into_iter()
    .filter(|(n, _)| common::swept(n))
    .collect();
    assert!(
        common::sweep_filtered() || !sites.is_empty(),
        "the sweep found no sink allocation at all"
    );
    assert_eq!(
        sites, expected,
        "the composed sub-handle sink sites moved (one per verb on each composed \
         multi-output callee, plus MA's tape peek)"
    );
}

#[test]
fn java_identity_fast_path_short_circuits_at_stride_zero() {
    // Java has no inliner guarantee here — a cold Open runs the loop in full —
    // so the stride-0 short-circuit matters more than in C/Rust, not less.
    let s = java_stream_section("t3");
    assert!(s.contains("if( outStride == 0 ) {"), "identity arm short-circuits at stride 0");
    assert!(
        s.contains("outReal[0] = inReal[historyLen - 1];"),
        "stride-0 arm takes the last bar directly"
    );
    assert!(
        s.contains("outReal[fillIdx] = inReal[fillLb + fillIdx];"),
        "fill arm indexes plainly"
    );
}

/// The name a bare `<type> <name>;` declaration introduces, a local with no
/// value of its own.
fn bare_decl(l: &str) -> Option<&str> {
    let body = l.strip_suffix(';')?;
    let mut words = body.split_whitespace();
    let (ty, name) = (words.next()?, words.next()?);
    let word = |w: &str| !w.is_empty() && w.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '[' || c == ']');
    (words.next().is_none() && word(ty) && word(name) && !["return", "throw", "goto", "case", "else"].contains(&ty)).then_some(name)
}
