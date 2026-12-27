//! Which functions have a kernel for long ranges. A change to a function's loop
//! or to the analysis that loses one costs no value and no other test.

use crate::common::{discover_indicators, load_indicator, make_helpers};
use ta_codegen_lib::backends::{fma, segments};
use ta_codegen_lib::ir::Lang;

/// Name, values carried from pass to pass, whether it carries the bar before
/// last, and the shortest range in halves of the warm-up.
const KERNELS: &[(&str, usize, bool, i64)] = &[
    ("ADX", 4, false, 8),
    ("ATR", 1, false, 8),
    ("CMO", 2, false, 3),
    ("DX", 4, false, 9),
    ("MINUS_DI", 2, false, 4),
    ("MINUS_DM", 1, false, 3),
    ("NATR", 1, false, 9),
    ("PLUS_DI", 2, false, 4),
    ("PLUS_DM", 1, false, 3),
    ("RMA", 1, false, 3),
    ("RSI", 2, false, 3),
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
    let mut found = Vec::new();
    for name in discover_indicators() {
        let (f, _) = load_indicator(&name);
        let f = f.resolved_for(Lang::C);
        if f.has_explicit_private {
            continue;
        }
        let sets = fma::build_fma_var_sets(&f.body, &f.outputs, &fma::INDEX_PARAM_SEEDS);
        if let Some(p) = segments::plan(&f, &f.body, &sets, make_helpers()) {
            found.push((f.name.clone(), p.carried.len(), p.delayed, segments::least(&p)));
        }
    }
    found.sort();
    let want: Vec<_> = KERNELS.iter().map(|&(n, c, d, l)| (n.to_string(), c, d, l)).collect();
    assert_eq!(found, want, "a loop gained or lost its kernel, or its shortest range moved");
}
