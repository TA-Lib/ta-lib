//! Which loops the npm package's WASM engine takes two bars a pass. One lost to a
//! change of the function or of the analysis costs no value and no other test.

use crate::common::{discover_indicators, load_indicator, load_indicator_with_source, make_helpers, make_registry, sweep_filtered, swept};
use ta_codegen_lib::backends::rust_npm::CFG;
use ta_codegen_lib::backends::rust_pairs::{kernels, Step};
use ta_codegen_lib::backends::{fma, rust_lang, rust_prune};
use ta_codegen_lib::ir::{FuncDef, Lang};
use ta_codegen_lib::parser;
use ta_codegen_lib::registry::Registry;

/// Per loop with a kernel: the pairs of averages in it, and the averages alone.
fn shapes(func: &FuncDef) -> Vec<(usize, usize)> {
    let own = func.for_wasm(false).unwrap_or_else(|| func.claimed_for_wasm());
    let f = own.resolved_for(Lang::Rust);
    let sets = fma::build_fma_var_sets(&f.body, &f.outputs, &fma::INDEX_PARAM_SEEDS);
    let lines = |steps: &[Step], paired: bool| steps.iter().filter(|s| matches!(s, Step::Lines(_, b) if b.is_some() == paired)).count();
    kernels(&f, &f.body, &sets, make_helpers()).iter().map(|k| (lines(&k.steps, true), lines(&k.steps, false))).collect()
}

/// `(0, 0)` steps from two bars back, so each average is a pair of bars.
const KERNELS: &[(&str, &[(usize, usize)])] = &[
    ("ADX", &[(1, 1)]),
    ("APO", &[(0, 0)]),
    ("ATR", &[(0, 0)]),
    ("CMO", &[(1, 0)]),
    ("DEMA", &[(0, 0)]),
    ("DMI", &[(1, 2)]),
    ("GATOR", &[(2, 0)]),
    ("MINUS_DI", &[(1, 0)]),
    ("MINUS_DM", &[(0, 1)]),
    ("NATR", &[(0, 0)]),
    ("PLUS_DI", &[(1, 0)]),
    ("PLUS_DM", &[(0, 1)]),
    ("PPO", &[(0, 0)]),
    ("PVO", &[(0, 0)]),
    ("RSI", &[(1, 0)]),
    ("TEMA", &[(0, 0)]),
    ("TRIX", &[(0, 0)]),
    ("TSI", &[(2, 0)]),
    ("WAVETREND", &[(0, 3)]),
];

/// `synth_gate.py` runs this suite with its fixtures among the functions.
fn shipped() -> Vec<String> {
    discover_indicators().into_iter().filter(|n| !n.starts_with("synth")).collect()
}

const LOAD: &str = "ta_lib_dispatch::{load2, store2}";

#[test]
fn every_paired_loop_is_accounted_for() {
    let mut found = Vec::new();
    for name in shipped() {
        let f = load_indicator(&name).0;
        let loops = shapes(&f);
        if !loops.is_empty() {
            found.push((f.name.clone(), loops));
        }
    }
    found.sort();
    let want: Vec<_> = KERNELS.iter().filter(|(n, _)| swept(&n.to_lowercase())).map(|(n, l)| ((*n).to_string(), l.to_vec())).collect();
    assert_eq!(found, want, "a loop gained or lost its kernel, or the averages pair otherwise");
}

/// The crate as any other target builds it is the text rendered with no WASM body.
#[test]
fn a_kernel_changes_no_other_target() {
    let mut split = 0;
    for name in shipped() {
        let (f, enums) = load_indicator(&name);
        let text = rust_lang::generate(&f, &enums, make_registry(), make_helpers());
        let (own, not) = (format!("    #[cfg({CFG})]"), format!("    #[cfg(not({CFG}))]"));
        let mut rest = String::new();
        let mut within = false;
        for line in text.lines() {
            within |= line == own;
            if !within && line != not {
                rest.push_str(line);
                rest.push('\n');
            }
            within &= line != "    }";
        }
        assert_eq!(text.matches(LOAD).count(), shapes(&f).len(), "{name}: a kernel planned and not written, or the reverse");
        split += usize::from(text.contains(LOAD));
        assert!(!rest.contains(LOAD), "{name}: a kernel outside the engine's own text");
        let plain = rust_prune::tidy(&rust_lang::generate_untidied(&f, &enums, make_registry(), make_helpers()));
        let code = |t: &str| t.lines().filter(|l| !l.is_empty()).map(str::to_string).collect::<Vec<_>>();
        assert!(code(&rest) == code(&plain), "{name}: another target's text moved");
    }
    assert!(sweep_filtered() || split == KERNELS.len(), "{split} functions");
}

/// The kernels of a MACD whose last loop is `pass`.
fn planned(decl: &str, pass: &str) -> Vec<(usize, usize)> {
    let source = format!(
        "int macd_lookback(int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod)
{{
   return optInSlowPeriod;
}}
TA_RetCode macd(int startIdx, int endIdx, const double inReal[],
   int optInFastPeriod, int optInSlowPeriod, int optInSignalPeriod,
   int *outBegIdx, int *outNBElement, double outMACD[], double outMACDSignal[], double outMACDHist[])
{{
   int outIdx, today;
   double a, b, c, ka, kb, x;
   {decl}
   *outBegIdx = 0;
   *outNBElement = 0;
   if( startIdx < optInSlowPeriod )
      startIdx = optInSlowPeriod;
   if( startIdx > endIdx )
      return TA_SUCCESS;
   ka = 1.0 / (double)optInFastPeriod;
   kb = 1.0 / (double)optInSlowPeriod;
   a = inReal[startIdx-1];
   b = inReal[startIdx-2];
   c = a;
   today = startIdx;
   outIdx = 0;
   while( today <= endIdx )
   {{
      x = inReal[today] - inReal[today-1];
      {pass}
      outMACD[outIdx] = a;
      outMACDSignal[outIdx] = b;
      outMACDHist[outIdx] = c;
      outIdx++;
      today++;
   }}
   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}}
"
    );
    shapes(&load_indicator_with_source("macd", &source).0)
}

#[test]
fn a_loop_is_taken_by_what_its_averages_wait_on() {
    for (why, decl, pass, want) in [
        ("two of one step", "", "a = a - ka * a + x; b = b - kb * b + inReal[today]; c = x;", Some((1, 0))),
        ("three", "", "a = a - ka * a + x; b = b - kb * b + x; c = c - ka * c + x;", None),
        ("three, and a test of the bar", "", "if( x < 0.0 ) x = ka; a = a - ka * a + x; b = b - kb * b + x; c = c - ka * c + x;", Some((1, 1))),
        ("three, and a test of a parameter", "", "if( optInSignalPeriod == 1 ) x = ka; a = a - ka * a + x; b = b - kb * b + x; c = c - ka * c + x;", None),
        ("one", "", "a = a - ka * a + x; b = x; c = ka;", None),
        ("one, and a test of the bar", "", "if( x < 0.0 ) x = ka; a = a - ka * a + x; b = x; c = ka;", Some((0, 1))),
        ("one from two bars back", "", "b = kb * c + ka * x; c = a; a = b;", None),
        ("more to do beside it", "", "x = x * x + ka * fabs(x) + kb * x; b = kb * c + ka * x; c = a; a = b;", Some((0, 0))),
        ("an average of an average", "", "a = a - ka * a + x; b = b - kb * b + a; c = x;", None),
        ("two steps that differ", "", "a = a - ka * a + x; b = b * kb + x; c = x;", None),
        ("two that read each other's last value", "", "c = a; a = a - ka * b + x; b = b - kb * c + x;", None),
        ("a value from two bars back", "double d; d = 0.0;", "a = a - ka * a + d; b = b - kb * b + d; d = c; c = x;", Some((1, 0))),
        ("a value from three", "double d, e; d = 0.0; e = 0.0;", "a = a - ka * a + e; b = b - kb * b + e; e = d; d = c; c = x;", None),
        ("one of the kernel's names", "double v5; v5 = 0.0;", "a = a - ka * a + x; b = b - kb * b + v5; c = x;", None),
        ("two selects", "", "a = (x > 0.0) ? a - ka * a : 0.0; b = (x > 0.0) ? b - kb * b : 7.0; c = x;", None),
        ("a divide that some calls never make", "", "a = a - ka * a + x; b = b - kb * b + x; if( optInSignalPeriod != 1 ) c = x * (double)(optInSlowPeriod / (optInSignalPeriod - 1)); else c = x;", None),
        ("a divide by a number", "", "a = a - ka * a + x; b = b - kb * b + x; c = x * (double)(optInSlowPeriod / 2);", Some((1, 0))),
        ("a local of one arm", "", "a = a - ka * a + x; b = b - kb * b + x; if( x > 0.0 ) { double u; u = x; c = u * ka; } else c = x;", None),
        ("an input read on some bars", "", "a = a - ka * a + x; b = b - kb * b + x; if( x > 0.0 ) c = inReal[today-2]; else c = x;", None),
        ("an output read back", "", "a = a - ka * a + x; b = b - kb * b + x; if( outIdx > 0 ) c = outMACDHist[outIdx-1]; else c = x;", None),
    ] {
        assert_eq!(planned(decl, pass), want.into_iter().collect::<Vec<_>>(), "{why}");
    }
}

/// The kernel whose values `synth_gate.py` checks. Without it that leg checks nothing.
#[test]
fn the_fixture_has_a_kernel() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("input_synth");
    let mut f = parser::yaml::parse_yaml(&dir.join("synth30/synth30.yaml"));
    parser::c_source::wire_parsed_source(&mut f, &parser::c_source::parse_c_source(&dir.join("synth30/synth30.c")));
    assert_eq!(shapes(&f), [(1, 0)]);
    let text = rust_lang::generate(&f, &load_indicator("sma").1, &Registry::from_dir(&dir), make_helpers());
    for op in ["f64x2_pmin", "f64x2_pmax", "f64x2_le", "i64x2_shuffle"] {
        assert!(text.contains(op), "no {op}");
    }
}
