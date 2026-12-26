//! Which functions the segment kernel covers.

use crate::common::{discover_indicators, load_indicator, make_helpers};
use ta_codegen_lib::backends::{fma, segments};

#[test]
fn survey() {
    for name in discover_indicators() {
        let (f, _) = load_indicator(&name);
        let body = if f.has_explicit_private { &f.private_body } else { &f.body };
        let sets = fma::build_fma_var_sets(body, &f.outputs, &fma::INDEX_PARAM_SEEDS);
        if segments::warm_up(&f, make_helpers(), 1).is_none() {
            continue;
        }
        match segments::plan(&f, body, &sets, make_helpers()) {
            Some(p) => eprintln!(
                "PLAN {} in {:?} out {:?} carried {:?} copies {:?} inv {:?} ops {} results {:?}\n   warm {:?} trip {:?} steps {:?}",
                f.name,
                p.inputs.iter().map(|i| (&i.array, &i.cursor, i.offset, i.back)).collect::<Vec<_>>(),
                p.outputs, p.carried, p.copies, p.invariants, p.ops.len(), p.results, p.warm, p.trip, p.steps
            ),
            None => eprintln!("none {}", f.name),
        }
    }
}
