//! FMA fusion-site consistency guard.
//!
//! Every backend selects its fused `a*b + c` sites with the shared
//! `fma::fuse_operands` detector. Cross-language bit-parity therefore depends
//! on the independent translations (C, Rust, Java) making the *same* decision
//! at each site. The Rust backend threads its own render context
//! into the detector; C and Java rebuild the equivalent name-sets from the same
//! IR body via `build_fma_var_sets`, but — because they emit typed declarations
//! and don't otherwise track variable types — they seed the range/count index
//! vars uniformly with the full set, instead of the per-variant split the Rust
//! context uses (the guarded body seeds only startIdx/endIdx where it delegates;
//! the `_private` body seeds all four).
//!
//! This test proves that seed difference is immaterial: for every function body,
//! `fuse_operands` makes the identical decision at every `a*b+c` site whether the
//! context was built with the 2-seed or the 4-seed index-param set. So C/Java
//! (uniform seeding) decide each site as Rust does. It also confirms every
//! function in `fma::FUSING_INVENTORY` actually fuses.

use std::cell::Cell;
use std::path::Path;

use ta_codegen_lib::backends::fma;
use ta_codegen_lib::ir::{self, Expr, Statement};
use ta_codegen_lib::parser;
use ta_codegen_lib::streaming;

/// Load a function fully wired the way production does (body, private_body,
/// has_explicit_private, lookback).
fn load_func_full(name: &str) -> ir::FuncDef {
    let base = Path::new(env!("CARGO_MANIFEST_DIR"));
    let yaml_path = base.join(format!("../../ta_codegen/input/{name}/{name}.yaml"));
    let c_path = base.join(format!("../../ta_codegen/input/{name}/{name}.c"));
    let mut func_def = parser::yaml::parse_yaml(&yaml_path);
    let parsed = parser::c_source::parse_c_source(&c_path);
    parser::c_source::wire_parsed_source(&mut func_def, &parsed);
    func_def
}

/// Walk every `a*b+c` site in `body` and, under two FMA contexts, tally how many
/// fuse under each and how many disagree. Returns `(fused_a, fused_b, disagreements)`.
fn compare_fusion(body: &[Statement], a: &fma::FmaCtx, b: &fma::FmaCtx) -> (usize, usize, usize) {
    let fused_a = Cell::new(0usize);
    let fused_b = Cell::new(0usize);
    let disagree = Cell::new(0usize);
    for stmt in body {
        streaming::walk_stmt_exprs(stmt, &mut |top| {
            streaming::walk_expr(top, &mut |sub| {
                if let Expr::BinOp(l, op, r) = sub {
                    let fa = fma::fuse_operands(l, op, r, a).is_some();
                    let fb = fma::fuse_operands(l, op, r, b).is_some();
                    if fa {
                        fused_a.set(fused_a.get() + 1);
                    }
                    if fb {
                        fused_b.set(fused_b.get() + 1);
                    }
                    if fa != fb {
                        disagree.set(disagree.get() + 1);
                    }
                }
            });
        });
    }
    (fused_a.get(), fused_b.get(), disagree.get())
}

/// Total fused sites in a body under one context (guarded seeds).
fn fused_count(body: &[Statement], ctx: &fma::FmaCtx) -> usize {
    let n = Cell::new(0usize);
    for stmt in body {
        streaming::walk_stmt_exprs(stmt, &mut |top| {
            streaming::walk_expr(top, &mut |sub| {
                if let Expr::BinOp(l, op, r) = sub {
                    if fma::fuse_operands(l, op, r, ctx).is_some() {
                        n.set(n.get() + 1);
                    }
                }
            });
        });
    }
    n.get()
}

/// The 2-seed and 4-seed index-param sets must yield identical fusion decisions
/// at every site of every function body — the property that lets C/Java seed
/// uniformly yet fuse exactly the sites Rust does per variant.
#[test]
fn fma_fusion_is_seed_invariant_across_all_functions() {
    let mut checked = 0usize;
    for name in crate::common::discover_indicators() {
        let f = load_func_full(&name);
        for body in [&f.body, &f.private_body].into_iter().chain(f.alternates.iter().map(|a| &a.body)) {
            let g = fma::build_fma_var_sets(body, &f.outputs, &fma::GUARDED_INDEX_SEEDS);
            let u = fma::build_fma_var_sets(body, &f.outputs, &fma::INDEX_PARAM_SEEDS);
            let (fa, fb, disagree) = compare_fusion(body, &g.view(), &u.view());
            assert_eq!(
                disagree, 0,
                "{name}: {disagree} site(s) fuse differently under the 2-seed vs 4-seed \
                 index-param sets (2-seed fused {fa}, 4-seed fused {fb}) — C/Java would \
                 desync from Rust"
            );
        }
        checked += 1;
    }
    assert!(
        crate::common::sweep_filtered() || checked >= 200,
        "expected the whole corpus, only checked {checked}"
    );
}

/// The known fusion-candidate functions must actually fuse at least one site
/// in the batch body C renders, an alternate included (guards against the
/// detector silently going dark for all of them).
#[test]
fn fma_fusion_fires_for_known_candidates() {
    for name in fma::FUSING_INVENTORY {
        let full = load_func_full(name);
        let f = full.resolved_for(ir::Lang::C);
        let u = fma::build_fma_var_sets(&f.private_body, &f.outputs, &fma::INDEX_PARAM_SEEDS);
        let n = fused_count(&f.private_body, &u.view());
        assert!(n > 0, "{name}: expected >=1 fused a*b+c site, found 0");
    }
}
