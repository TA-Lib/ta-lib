//! Which functions have a kernel for long ranges. A change to a function's loop
//! or to the analysis that loses one costs no value and no other test.

use crate::common::{discover_indicators, load_indicator, load_indicator_with_source, make_helpers, make_registry, sweep_filtered};
use ta_codegen_lib::backends::{fma, segments};
use ta_codegen_lib::ir::Lang;

/// Name, values carried from pass to pass, whether it carries the bar before
/// last, and the shortest range in halves of the warm-up.
const KERNELS: &[(&str, usize, bool, i64)] = &[
    ("ADX", 3, false, 4),
    ("ATR", 1, false, 8),
    ("CMO", 2, false, 4),
    ("DMI", 4, false, 9),
    ("DX", 3, false, 8),
    ("MINUS_DI", 2, false, 9),
    ("MINUS_DM", 1, false, 3),
    ("NATR", 1, false, 9),
    ("PLUS_DI", 2, false, 9),
    ("PLUS_DM", 1, false, 3),
    ("RMA", 1, false, 3),
    ("RSI", 2, false, 4),
    ("SSF", 2, true, 3),
    ("SWAK_2PHP", 2, true, 3),
    ("SWAK_BUTTER", 2, true, 3),
    ("SWAK_GAUSS", 2, true, 3),
    ("SWAK_HP", 1, false, 3),
    ("T3", 6, false, 9),
    ("UNIOSC", 4, true, 3),
    ("USF", 2, true, 4),
];

#[test]
fn every_kernel_is_accounted_for() {
    if sweep_filtered() {
        return;
    }
    let mut found = Vec::new();
    for name in discover_indicators() {
        let (f, _) = load_indicator(&name);
        let f = f.resolved_for(Lang::C);
        if f.has_explicit_private {
            continue;
        }
        let sets = fma::build_fma_var_sets(&f.body, &f.outputs, &fma::INDEX_PARAM_SEEDS);
        if let Some(p) = segments::plan(&f, &f.body, &sets, make_helpers(), make_registry()) {
            found.push((f.name.clone(), p.carried.len(), p.delayed, segments::least(&p)));
        }
    }
    found.sort();
    let want: Vec<_> = KERNELS.iter().map(|&(n, c, d, l)| (n.to_string(), c, d, l)).collect();
    assert_eq!(found, want, "a loop gained or lost its kernel, or its shortest range moved");
}

/// Whether an RMA whose last loop is `pass` has a kernel.
fn planned(decl: &str, pass: &str, count: &str) -> bool {
    let source = format!(
        "int rma_lookback(int optInTimePeriod)
{{
   return optInTimePeriod - 1 + TA_UNSTABLE( TA_FUNC_UNST_RMA, ta_auto_stabilization_wilder(K, optInTimePeriod) );
}}
TA_RetCode rma(int startIdx, int endIdx, const double inReal[], int optInTimePeriod,
   int *outBegIdx, int *outNBElement, double outReal[])
{{
   int outIdx, today, lookbackTotal, nb;
   double prev, prev2, wAlpha, wBeta, x;
   {decl}
   *outBegIdx = 0;
   *outNBElement = 0;
   lookbackTotal = rma_lookback( optInTimePeriod );
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;
   if( startIdx > endIdx )
      return TA_SUCCESS;
   wBeta = (double)(optInTimePeriod - 1) / (double)optInTimePeriod;
   wAlpha = 1.0 - wBeta;
   today = startIdx;
   prev = inReal[today-lookbackTotal];
   prev2 = prev;
   nb = endIdx - startIdx + 1;
   outIdx = 0;
   {pass}
   *outBegIdx = startIdx;
   *outNBElement = {count};
   return TA_SUCCESS;
}}
"
    );
    let (f, _) = load_indicator_with_source("rma", &source);
    let f = f.resolved_for(Lang::C);
    let sets = fma::build_fma_var_sets(&f.body, &f.outputs, &fma::INDEX_PARAM_SEEDS);
    segments::plan(&f, &f.body, &sets, make_helpers(), make_registry()).is_some()
}

/// Each of these once had a kernel that was wrong.
#[test]
fn a_loop_the_analysis_misreads_is_declined() {
    const REST: &str = "prev = wBeta * prev + wAlpha * x; outReal[outIdx++] = prev; today++; }";
    let bars = |x: &str| format!("while( today <= endIdx ) {{ {x} {REST}");
    assert!(planned("", &bars("x = inReal[today];"), "outIdx"), "the fixture itself must have one");
    assert!(planned("", &format!("while( nb-- > 0 ) {{ x = inReal[today]; {REST}"), "outIdx"), "and this one");
    for (why, decl, pass, count) in [
        ("an integer divides as an integer", "int up;", bars("if( inReal[today] > prev ) up = 1; else up = 0; x = inReal[today] * ((1 + up) / 2);"), "outIdx"),
        ("a bar read both from a local and further back", "", bars("x = inReal[today] - inReal[today-2] + prev2; prev2 = inReal[today];"), "outIdx"),
        ("a bar read in one arm", "", bars("if( wBeta > 0.0 ) x = inReal[today] - inReal[today-1]; else x = inReal[today];"), "outIdx"),
        ("a bound that moves", "", format!("while( today < nb ) {{ nb--; x = inReal[today]; {REST}"), "outIdx"),
        ("a counter the test moves once more", "", format!("while( nb-- > 0 ) {{ x = inReal[today]; {REST}"), "endIdx - startIdx - nb"),
        ("a local with a name of the kernel's call", "int bars; bars = 0;", bars("x = inReal[today];"), "outIdx + bars"),
        ("a local with a name of the pass", "double v5; v5 = 0.0;", bars("x = inReal[today] + v5; v5 = x;"), "outIdx"),
    ] {
        assert!(!planned(decl, &pass, count), "{why}");
    }
}
