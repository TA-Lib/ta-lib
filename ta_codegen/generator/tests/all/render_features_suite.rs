//! Renderer feature tests: memmove lowering, TA_SUCCESS/RetCode presence,
//! ForC rendering, math-function idioms, expression/block inlining, and
//! candle-settings unpacking. Split out of the former `backend_suite.rs`.

use crate::common;

use common::{
    discover_indicators, generate_all, load_indicator, load_indicator_with_source, make_helpers,
    make_registry, try_generate_all, try_load_indicator,
};
use std::collections::HashMap;
use ta_codegen_lib::backends;
use ta_codegen_lib::helper_registry::HelperRegistry;
use ta_codegen_lib::ir;
use ta_codegen_lib::parser;

// 11b. Rust memmove lowering: in-place (same-buffer) move must be overlap-safe
// ---------------------------------------------------------------------------

/// Red/green guard for the Rust `memmove` lowering (issue #99 follow-up).
///
/// A `memmove` into the *same* backing array (an in-place, possibly overlapping
/// move) must lower to `slice::copy_within`, not `copy_from_slice`: the latter
/// needs a simultaneous `&mut` and `&` borrow of one slice — which does not
/// compile — and is UB on overlap regardless. A move between *distinct* buffers
/// stays `copy_from_slice`.
///
/// No shipped indicator carries a same-buffer memmove any more (BBANDS was
/// restructured for streaming: its #99 realign now copies `tempBuffer1` into the
/// *distinct* middle-band output), so a synthetic fixture pins the lowering. It
/// carries both a same-buffer move (`tempBuffer` <- `&tempBuffer[shiftIdx]`) and
/// a distinct-buffer move (`outReal` <- `&inReal[startIdx]`). WMA additionally
/// covers a real distinct-buffer move.
#[test]
fn test_rust_memmove_same_buffer_uses_copy_within() {
    let src = r#"
int sma_lookback( int optInTimePeriod )
{
   return optInTimePeriod - 1;
}

TA_RetCode sma( int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[] )
{
   double *tempBuffer;
   int shiftIdx;
   tempBuffer = malloc((endIdx-startIdx+1) * sizeof(double));
   shiftIdx = optInTimePeriod;
   memmove( tempBuffer, &tempBuffer[shiftIdx], (endIdx-startIdx+1) * sizeof(double) );
   memmove( outReal, &inReal[startIdx], (endIdx-startIdx+1) * sizeof(double) );
   *outBegIdx = startIdx;
   *outNBElement = endIdx - startIdx + 1;
   free( tempBuffer );
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("sma", src);
    let rust = generate_all(&func, &enums).rust;

    assert!(
        rust.contains("tempBuffer.copy_within("),
        "in-place (same-buffer) memmove must lower to copy_within (overlap-safe)"
    );
    assert!(
        rust.contains("copy_from_slice("),
        "distinct-buffer memmove must stay copy_from_slice"
    );

    // The fix must stay surgical: a move between distinct buffers is still a
    // plain copy_from_slice, never copy_within.
    let (wma, wenums) = load_indicator("wma");
    let wrust = generate_all(&wma, &wenums).rust;
    assert!(
        wrust.contains("copy_from_slice("),
        "WMA: memmove between distinct buffers should stay copy_from_slice"
    );
    assert!(
        !wrust.contains(".copy_within("),
        "WMA: distinct-buffer memmove must not use copy_within"
    );
}

// ---------------------------------------------------------------------------
// 12. MA has 2 optional inputs (timePeriod + MAType enum)
// ---------------------------------------------------------------------------

#[test]
fn test_ma_has_two_optional_inputs() {
    let (func, _enums) = load_indicator("ma");
    assert_eq!(
        func.optional_inputs.len(),
        2,
        "MA should have 2 optional inputs"
    );

    // One should be an enum type
    let has_enum = func
        .optional_inputs
        .iter()
        .any(|opt| matches!(opt.param_type, ir::ParamType::Enum(_)));
    assert!(has_enum, "MA should have an enum optional input (MAType)");
}

// ---------------------------------------------------------------------------
// 13. Validate TA_SUCCESS / RetCode::Success presence in function bodies
// ---------------------------------------------------------------------------

#[test]
fn test_all_indicators_contain_success_returns() {
    let indicators = discover_indicators();
    let mut failures = Vec::new();

    for name in &indicators {
        let (func, enums) = match try_load_indicator(name) {
            Some(v) => v,
            None => continue,
        };
        let out = match try_generate_all(&func, &enums) {
            Some(v) => v,
            None => continue,
        };

        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            // Delegation functions (e.g. MACDFIX -> TA_MACD) return a RetCode
            // from a callee without ever mentioning TA_SUCCESS literally.
            // Accept: literal TA_SUCCESS OR a `return TA_<func>( ... )` delegation.
            let c_has_success = out.c.contains("TA_SUCCESS")
                || out.c.lines().any(|l| {
                    let t = l.trim_start();
                    t.starts_with("return TA_") && t.contains('(')
                });
            assert!(c_has_success, "C {}: missing TA_SUCCESS return", name);
            // Delegation functions (e.g. MACDFIX) return a RetCode from a
            // callee without ever mentioning RetCode.Success literally.
            // Accept: literal RetCode::Success OR a return of a RetCode from a cross-indicator call.
            let rust_has_success = out.rust.contains("RetCode::Success")
                || out.rust.contains("return self.");
            assert!(
                rust_has_success,
                "Rust {}: missing RetCode::Success return",
                name
            );
            // Accept: literal RetCode.Success OR a return of a RetCode variable/call.
            let java_has_success = out.java.contains("RetCode.SUCCESS")
                || out.java.contains("return retCode ;")
                || (out.java.contains("return ") && out.java.contains("Internal("));
            assert!(
                java_has_success,
                "Java {}: missing RetCode.SUCCESS return",
                name
            );
        }));
        if let Err(e) = result {
            let msg = if let Some(s) = e.downcast_ref::<String>() {
                s.clone()
            } else if let Some(s) = e.downcast_ref::<&str>() {
                s.to_string()
            } else {
                format!("Unknown panic for indicator {}", name)
            };
            failures.push(msg);
        }
    }

    if !failures.is_empty() {
        panic!(
            "{} indicator(s) failed success-return checks:\n{}",
            failures.len(),
            failures.join("\n")
        );
    }
}

// ---------------------------------------------------------------------------
// Rust generic output smoke test
// ---------------------------------------------------------------------------

#[test]
fn test_rust_generic_output_smoke() {
    let (func, enums) = load_indicator("sma");
    let out = generate_all(&func, &enums);
    let r = &out.rust;

    // After the 2-variant refactor, Rust uses concrete f64 types, not generics.

    // 1. Concrete f64 signatures present (no generics)
    assert!(
        r.contains("pub fn sma("),
        "Rust SMA should have pub fn sma("
    );
    assert!(
        !r.contains("_unguarded"),
        "Rust SMA must not emit an unguarded variant"
    );

    // 2. No _s suffix methods
    assert!(
        !r.contains("fn sma_s(") && !r.contains("fn sma_s<"),
        "Rust SMA should NOT contain _s suffixed methods"
    );

    // 3. Output params use concrete f64
    assert!(
        r.contains("&mut [f64]"),
        "Rust SMA output params should use concrete type &mut [f64]"
    );

    // 4. Input params use concrete f64
    assert!(
        r.contains("&[f64]"),
        "Rust SMA input params should use concrete type &[f64]"
    );

    // 5. No _unchecked variants
    assert!(
        !r.contains("fn sma_unchecked(") && !r.contains("fn sma_unchecked<"),
        "Rust SMA should NOT contain _unchecked variants"
    );
    assert!(
        !r.contains("fn sma_unguarded_unchecked(") && !r.contains("fn sma_unguarded_unchecked<"),
        "Rust SMA should NOT contain _unguarded_unchecked variants"
    );

    // 6. Exactly 4 pub fn: guarded + lookback + the stream tier's open +
    // open_and_fill (open_internal is pub(crate), update/peek live on the handle
    // type).
    // `pub fn sma` alone would also match the stream openers, whose names now
    // share the stem.
    let batch_pub_fn_count =
        r.matches("pub fn sma(").count() + r.matches("pub fn sma_lookback(").count();
    assert_eq!(
        batch_pub_fn_count, 2,
        "Rust SMA batch tier should have exactly 2 pub fn (sma, sma_lookback), got {}",
        batch_pub_fn_count
    );
    let stream_pub_fn_count = r.matches("pub fn sma_open").count();
    assert_eq!(
        stream_pub_fn_count, 2,
        "Rust SMA stream tier should have exactly 2 pub fn (sma_open, sma_open_and_fill), got {}",
        stream_pub_fn_count
    );
}

// ---------------------------------------------------------------------------
// ForC init/update Block rendering: comma-separated, not semicolons
// ---------------------------------------------------------------------------

#[test]
fn c_for_loop_multi_init_comma_separated() {
    use ta_codegen_lib::ir::*;

    // Build synthetic ForC: for(j=0, i=startIdx; i<=endIdx; i=i+1, j=j+1)
    let init = Box::new(Statement::Block {
        body: vec![
            Statement::Assign {
                target: Expr::Var("j".into()),
                value: Expr::Literal(0.0),
                compound: false,
            },
            Statement::Assign {
                target: Expr::Var("i".into()),
                value: Expr::Var("startIdx".into()),
                compound: false,
            },
        ],
    });
    let condition = Expr::BinOp(
        Box::new(Expr::Var("i".into())),
        BinOp::LessEq,
        Box::new(Expr::Var("endIdx".into())),
    );
    let update = Box::new(Statement::Block {
        body: vec![
            Statement::Assign {
                target: Expr::Var("i".into()),
                value: Expr::BinOp(
                    Box::new(Expr::Var("i".into())),
                    BinOp::Add,
                    Box::new(Expr::Literal(1.0)),
                ),
                compound: false,
            },
            Statement::Assign {
                target: Expr::Var("j".into()),
                value: Expr::BinOp(
                    Box::new(Expr::Var("j".into())),
                    BinOp::Add,
                    Box::new(Expr::Literal(1.0)),
                ),
                compound: false,
            },
        ],
    });
    let stmt = Statement::ForC {
        init,
        condition,
        update,
        body: vec![],
    };

    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let inline_counter = std::cell::Cell::new(0);
    let rendered = backends::c::render_statement(&stmt, 0, false, &enums, registry, &helpers, &inline_counter);

    // Should produce: for( j = 0, i = startIdx; ... ; i = i + 1, j = j + 1 )
    // NOT: for( j = 0;\ni = startIdx; ... )
    assert!(
        !rendered.contains(";\n"),
        "ForC init/update should use commas, not semicolons: {rendered}"
    );
    assert!(
        rendered.contains(", "),
        "ForC init/update should be comma-separated: {rendered}"
    );
}

#[test]
fn java_for_loop_multi_init_comma_separated() {
    use ta_codegen_lib::ir::*;

    // Build synthetic ForC: for(j=0, i=startIdx; i<=endIdx; i=i+1, j=j+1)
    let init = Box::new(Statement::Block {
        body: vec![
            Statement::Assign {
                target: Expr::Var("j".into()),
                value: Expr::Literal(0.0),
                compound: false,
            },
            Statement::Assign {
                target: Expr::Var("i".into()),
                value: Expr::Var("startIdx".into()),
                compound: false,
            },
        ],
    });
    let condition = Expr::BinOp(
        Box::new(Expr::Var("i".into())),
        BinOp::LessEq,
        Box::new(Expr::Var("endIdx".into())),
    );
    let update = Box::new(Statement::Block {
        body: vec![
            Statement::Assign {
                target: Expr::Var("i".into()),
                value: Expr::BinOp(
                    Box::new(Expr::Var("i".into())),
                    BinOp::Add,
                    Box::new(Expr::Literal(1.0)),
                ),
                compound: false,
            },
            Statement::Assign {
                target: Expr::Var("j".into()),
                value: Expr::BinOp(
                    Box::new(Expr::Var("j".into())),
                    BinOp::Add,
                    Box::new(Expr::Literal(1.0)),
                ),
                compound: false,
            },
        ],
    });
    let stmt = Statement::ForC {
        init,
        condition,
        update,
        body: vec![],
    };

    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let inline_counter = std::cell::Cell::new(0);
    let address_of_vars = std::collections::HashSet::new();
    let double_address_of_vars = std::collections::HashSet::new();
    let float_input_params = std::collections::HashSet::new();
    let rendered = backends::java::render_statement(&stmt, 0, false, &enums, registry, &helpers, &inline_counter, &address_of_vars, &double_address_of_vars, &float_input_params);

    // Should produce: for( j = 0, i = startIdx; ... ; i = i + 1, j = j + 1 )
    // NOT: for( j = 0;\ni = startIdx; ... )
    assert!(
        !rendered.contains(";\n"),
        "Java ForC init/update should use commas, not semicolons: {rendered}"
    );
    assert!(
        rendered.contains(", "),
        "Java ForC init/update should be comma-separated: {rendered}"
    );
}

// ---------------------------------------------------------------------------
// Rust ForC range iteration optimization
// ---------------------------------------------------------------------------

#[test]
fn rust_forc_emits_range_iteration_when_possible() {
    use ta_codegen_lib::backends::rust_lang::{render_statement, RustRenderCtx};
    use ta_codegen_lib::ir::*;

    // Build synthetic ForC: for(i=startIdx; i<=endIdx; i++)
    // Single counter, <= condition, simple increment by 1
    let init = Box::new(Statement::Assign {
        target: Expr::Var("i".into()),
        value: Expr::Var("startIdx".into()),
        compound: false,
    });
    let condition = Expr::BinOp(
        Box::new(Expr::Var("i".into())),
        BinOp::LessEq,
        Box::new(Expr::Var("endIdx".into())),
    );
    let update = Box::new(Statement::Assign {
        target: Expr::Var("i".into()),
        value: Expr::BinOp(
            Box::new(Expr::Var("i".into())),
            BinOp::Add,
            Box::new(Expr::IntLiteral(1)),
        ),
        compound: false,
    });
    let stmt = Statement::ForC {
        init,
        condition,
        update,
        body: vec![],
    };

    let ctx = RustRenderCtx::empty();
    let for_loop_vars: Vec<String> = vec![];
    let var_inits: std::collections::HashMap<String, &Expr> = std::collections::HashMap::new();
    let output_names: Vec<String> = vec![];
    let opt_real_params: Vec<String> = vec![];
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let inline_counter = std::cell::Cell::new(0);

    let rendered = render_statement(
        &stmt,
        0,
        &ctx,
        &for_loop_vars,
        &var_inits,
        &output_names,
        &opt_real_params,
        &enums,
        registry,
        &helpers,
        &inline_counter,
    );

    assert!(
        rendered.contains("..") && rendered.contains("+ 1"),
        "Simple ForC should emit exclusive range iteration: {rendered}"
    );
    assert!(
        !rendered.contains("while "),
        "Simple ForC should not fall through to while: {rendered}"
    );
}

/// Regression: an inline-commented condition whose operand is a parenthesized
/// `||` group must keep that group parenthesized in the multi-line Rust render,
/// or precedence changes (`a && (b||c)` would become `(a&&b)||c`). CDLHIKKAKE hit
/// this and panicked in the Rust server.
///
/// The comment slots are per boolean-spine *leaf*, so the group's own two
/// operands each carry one — the count is what admits the multi-line path at all.
#[test]
fn rust_inline_condition_parenthesizes_or_operand() {
    use ta_codegen_lib::backends::rust_lang::{render_statement, RustRenderCtx};
    use ta_codegen_lib::ir::*;

    let cmp = |v: &str| {
        Expr::BinOp(
            Box::new(Expr::Var(v.into())),
            BinOp::Greater,
            Box::new(Expr::IntLiteral(0)),
        )
    };
    let or_bc = Expr::BinOp(Box::new(cmp("b")), BinOp::Or, Box::new(cmp("c")));
    let condition = Expr::BinOp(Box::new(cmp("a")), BinOp::And, Box::new(or_bc));
    let stmt = Statement::If {
        condition,
        then_body: vec![],
        else_body: vec![],
        // One slot per spine leaf (`a`, `b`, `c`) forces the multi-line path.
        cond_comments: vec![
            Some(vec!["one".into()]),
            Some(vec!["two".into()]),
            Some(vec!["three".into()]),
        ],
    };

    let ctx = RustRenderCtx::empty();
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let inline_counter = std::cell::Cell::new(0);
    let rendered = render_statement(
        &stmt,
        0,
        &ctx,
        &[],
        &std::collections::HashMap::new(),
        &[],
        &[],
        &enums,
        registry,
        &helpers,
        &inline_counter,
    );

    // Strip comments and whitespace, then confirm the `||` group is parenthesized.
    let code: String = rendered
        .lines()
        .map(|l| l.split("//").next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("");
    let flat: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    assert!(
        flat.contains("(b>0||c>0)"),
        "the `||` operand must stay parenthesized in the multi-line render: {rendered}"
    );
    // Vacuity guard: the assertion above also holds of the flat one-line form.
    assert_eq!(
        rendered.lines().filter(|l| l.contains("//")).count(),
        3,
        "expected one commented line per leaf: {rendered}"
    );
}

/// Regression for the boolean-context wrapping that broke the shipped Core.java
/// twice: a condition that is a single-return candle helper whose body is a
/// `(comparison) ? 1 : 0` ternary. The Java renderer inlines the helper and
/// collapses the ternary to the bare comparison (already boolean), so
/// is_boolean_expr must agree and NOT wrap it with `!= 0` (`boolean != 0` is a
/// Java type error). ta_realbodygapup is one of the real helpers that hit this.
#[test]
fn java_condition_from_bool_ternary_helper_is_not_wrapped() {
    use ta_codegen_lib::ir::*;

    // if( ta_realbodygapup(inOpen[i-1], inClose[i-1], inOpen[i-2], inClose[i-2]) ) {}
    let arg = |a: &str, k: i64| {
        Expr::ArrayAccess(
            a.into(),
            Box::new(Expr::BinOp(
                Box::new(Expr::Var("i".into())),
                BinOp::Sub,
                Box::new(Expr::IntLiteral(k)),
            )),
        )
    };
    let cond = Expr::FuncCall(
        "ta_realbodygapup".into(),
        vec![
            arg("inOpen", 1),
            arg("inClose", 1),
            arg("inOpen", 2),
            arg("inClose", 2),
        ],
    );
    let stmt = Statement::If {
        condition: cond,
        then_body: vec![],
        else_body: vec![],
        cond_comments: vec![],
    };

    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = make_helpers();
    let inline_counter = std::cell::Cell::new(0);
    let address_of_vars = std::collections::HashSet::new();
    let double_address_of_vars = std::collections::HashSet::new();
    let float_input_params = std::collections::HashSet::new();
    let rendered = backends::java::render_statement(
        &stmt, 0, false, &enums, registry, helpers, &inline_counter,
        &address_of_vars, &double_address_of_vars, &float_input_params,
    );

    assert!(
        rendered.contains("Math.min") && rendered.contains('>'),
        "helper should inline to the bare comparison: {rendered}"
    );
    assert!(
        !rendered.contains("!= 0"),
        "a collapsed bool ternary must NOT be wrapped with `!= 0` (that is \
         `boolean != 0`, a Java type error): {rendered}"
    );
}

/// Complement to the above: a `cond ? 1 : 0` whose condition is an int-typed
/// expression (a bare variable, not a comparison). The renderer still collapses
/// it to the bare variable, which is NOT boolean, so is_boolean_expr must return
/// false and the `!= 0` wrap MUST be applied (`if( flag )` is invalid Java).
/// This pins the `is_boolean_expr(cond)` guard on the collapse.
#[test]
fn java_condition_from_int_ternary_is_wrapped() {
    use ta_codegen_lib::ir::*;

    let cond = Expr::Ternary(
        Box::new(Expr::Var("flag".into())),
        Box::new(Expr::IntLiteral(1)),
        Box::new(Expr::IntLiteral(0)),
    );
    let stmt = Statement::If {
        condition: cond,
        then_body: vec![],
        else_body: vec![],
        cond_comments: vec![],
    };

    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let inline_counter = std::cell::Cell::new(0);
    let address_of_vars = std::collections::HashSet::new();
    let double_address_of_vars = std::collections::HashSet::new();
    let float_input_params = std::collections::HashSet::new();
    let rendered = backends::java::render_statement(
        &stmt, 0, false, &enums, registry, &helpers, &inline_counter,
        &address_of_vars, &double_address_of_vars, &float_input_params,
    );

    assert!(
        rendered.contains("flag") && rendered.contains("!= 0"),
        "a collapsed int ternary condition must be wrapped with `!= 0`: {rendered}"
    );
}

/// Rust complement: Rust does not collapse `? 1 : 0` — it keeps the integer
/// ternary and, in a boolean context, wraps `!= 0`. Pins that a candle helper
/// inlining to an int ternary, used as an `&&` operand, keeps its `!= 0` wrap
/// so the generated Rust type-checks.
#[test]
fn rust_condition_from_int_ternary_helper_is_wrapped() {
    use ta_codegen_lib::backends::rust_lang::{render_statement, RustRenderCtx};
    use ta_codegen_lib::ir::*;

    let arg = |a: &str, k: i64| {
        Expr::ArrayAccess(
            a.into(),
            Box::new(Expr::BinOp(
                Box::new(Expr::Var("i".into())),
                BinOp::Sub,
                Box::new(Expr::IntLiteral(k)),
            )),
        )
    };
    let helper_call = Expr::FuncCall(
        "ta_realbodygapup".into(),
        vec![
            arg("inOpen", 1),
            arg("inClose", 1),
            arg("inOpen", 2),
            arg("inClose", 2),
        ],
    );
    // Force the boolean-context path: helper && (a > 0)
    let cond = Expr::BinOp(
        Box::new(helper_call),
        BinOp::And,
        Box::new(Expr::BinOp(
            Box::new(Expr::Var("a".into())),
            BinOp::Greater,
            Box::new(Expr::IntLiteral(0)),
        )),
    );
    let stmt = Statement::If {
        condition: cond,
        then_body: vec![],
        else_body: vec![],
        cond_comments: vec![],
    };

    let ctx = RustRenderCtx::empty();
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = make_helpers();
    let inline_counter = std::cell::Cell::new(0);
    let rendered = render_statement(
        &stmt, 0, &ctx, &[], &std::collections::HashMap::new(), &[], &[],
        &enums, registry, helpers, &inline_counter,
    );

    assert!(
        rendered.contains("!= 0"),
        "the int-producing helper used in a boolean context must keep its \
         `!= 0` wrap in Rust: {rendered}"
    );
}

// ---------------------------------------------------------------------------
// 15. HT_TRENDMODE: verify Hilbert transform macros parse and generate
// ---------------------------------------------------------------------------

#[test]
fn ht_trendmode_parses_and_generates() {
    let (func, enums) = load_indicator("ht_trendmode");
    let _outputs = generate_all(&func, &enums);
    // If we get here without panic, parsing and generation succeeded
}

#[test]
fn rust_forc_multi_init_falls_through_to_while() {
    use ta_codegen_lib::backends::rust_lang::{render_statement, RustRenderCtx};
    use ta_codegen_lib::ir::*;

    // Build ForC with multi-init Block — should NOT get range optimization
    let init = Box::new(Statement::Block {
        body: vec![
            Statement::Assign {
                target: Expr::Var("j".into()),
                value: Expr::Literal(0.0),
                compound: false,
            },
            Statement::Assign {
                target: Expr::Var("i".into()),
                value: Expr::Var("startIdx".into()),
                compound: false,
            },
        ],
    });
    let condition = Expr::BinOp(
        Box::new(Expr::Var("i".into())),
        BinOp::LessEq,
        Box::new(Expr::Var("endIdx".into())),
    );
    let update = Box::new(Statement::Block {
        body: vec![
            Statement::Assign {
                target: Expr::Var("i".into()),
                value: Expr::BinOp(
                    Box::new(Expr::Var("i".into())),
                    BinOp::Add,
                    Box::new(Expr::Literal(1.0)),
                ),
                compound: false,
            },
            Statement::Assign {
                target: Expr::Var("j".into()),
                value: Expr::BinOp(
                    Box::new(Expr::Var("j".into())),
                    BinOp::Add,
                    Box::new(Expr::Literal(1.0)),
                ),
                compound: false,
            },
        ],
    });
    let stmt = Statement::ForC {
        init,
        condition,
        update,
        body: vec![],
    };

    let ctx = RustRenderCtx::empty();
    let for_loop_vars: Vec<String> = vec![];
    let var_inits: std::collections::HashMap<String, &Expr> = std::collections::HashMap::new();
    let output_names: Vec<String> = vec![];
    let opt_real_params: Vec<String> = vec![];
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = HelperRegistry::empty();
    let inline_counter = std::cell::Cell::new(0);

    let rendered = render_statement(
        &stmt,
        0,
        &ctx,
        &for_loop_vars,
        &var_inits,
        &output_names,
        &opt_real_params,
        &enums,
        registry,
        &helpers,
        &inline_counter,
    );

    assert!(
        rendered.contains("while "),
        "Multi-init ForC should fall through to while: {rendered}"
    );
}

// ---------------------------------------------------------------------------
// 16. Math function idiomatic rendering per backend
// ---------------------------------------------------------------------------

#[test]
fn backends_render_max_min_fmax_fmin_abs() {
    use ta_codegen_lib::backends;
    use ta_codegen_lib::ir::{
        Expr, FuncDef, Input, LookbackExpr, Output, ParamType, Statement, VarType,
    };

    // Build a synthetic FuncDef whose body assigns each math function to a variable.
    // Variable a = max(x, y)
    // Variable b = min(x, y)
    // Variable c = fmax(x, y)
    // Variable d = fmin(x, y)
    // Variable e = ABS(x)
    let make_assign = |var: &str, func: &str, args: Vec<Expr>| Statement::Assign {
        target: Expr::Var(var.to_string()),
        value: Expr::FuncCall(func.to_string(), args),
        compound: false,
    };

    let x = Expr::Var("x".to_string());
    let y = Expr::Var("y".to_string());

    let body = vec![
        Statement::VarDecl {
            var_type: VarType::Real,
            name: "x".to_string(),
            init: Some(Expr::Literal(1.0)),
        },
        Statement::VarDecl {
            var_type: VarType::Real,
            name: "y".to_string(),
            init: Some(Expr::Literal(2.0)),
        },
        Statement::VarDecl {
            var_type: VarType::Real,
            name: "a".to_string(),
            init: None,
        },
        Statement::VarDecl {
            var_type: VarType::Real,
            name: "b".to_string(),
            init: None,
        },
        Statement::VarDecl {
            var_type: VarType::Real,
            name: "c".to_string(),
            init: None,
        },
        Statement::VarDecl {
            var_type: VarType::Real,
            name: "d".to_string(),
            init: None,
        },
        Statement::VarDecl {
            var_type: VarType::Real,
            name: "e".to_string(),
            init: None,
        },
        make_assign("a", "max", vec![x.clone(), y.clone()]),
        make_assign("b", "min", vec![x.clone(), y.clone()]),
        make_assign("c", "fmax", vec![x.clone(), y.clone()]),
        make_assign("d", "fmin", vec![x.clone(), y.clone()]),
        make_assign("e", "ABS", vec![x.clone()]),
        Statement::VarDecl { var_type: VarType::Integer, name: "p".to_string(), init: Some(Expr::IntLiteral(1)) },
        Statement::VarDecl { var_type: VarType::Integer, name: "q".to_string(), init: Some(Expr::IntLiteral(2)) },
        Statement::VarDecl { var_type: VarType::Integer, name: "g".to_string(), init: None },
        make_assign("g", "max", vec![Expr::Var("p".to_string()), Expr::Var("q".to_string())]),
        make_assign("f", "floor", vec![x.clone()]),
        make_assign("h", "ceil", vec![Expr::IntLiteral(3)]),
    ]
    .into_iter()
    // Each result reaches the output, so no backend may drop it as unread.
    .chain(["a", "b", "c", "d", "e", "g", "f", "h"].iter().enumerate().map(|(k, v)| Statement::Assign {
        target: Expr::ArrayAccess("outReal".to_string(), Box::new(Expr::IntLiteral(i64::try_from(k).unwrap()))),
        value: Expr::Var((*v).to_string()),
        compound: false,
    }))
    .collect::<Vec<_>>();

    let func = FuncDef {
        name: "TESTFUNC".to_string(),
        group: "Test".to_string(),
        description: None,
        hint: None,
        flags: vec![],
        inputs: vec![Input::new("inReal", ParamType::Real)],
        optional_inputs: vec![],
        outputs: vec![Output {
            name: "outReal".to_string(),
            param_type: ParamType::Real,
            flags: vec![],
            levels: Vec::new(),
        }],
        lookback: Some(LookbackExpr::Literal(0)),
        display_shift: None,
        body: body.clone(),
        private_body: body,
        private_extra_params: vec![],
        private_param_init: vec![],
        has_explicit_private: false,
        opt_outs: vec![],
        stream_arm: None,
        header_comments: vec![],
        doc: None,
        streaming: false,
        alternates: vec![],
        resolved_stream_body: None,
    };

    let enums = std::collections::HashMap::new();
    let registry = make_registry();
    let helpers = HelperRegistry::empty();

    let c_out = backends::c::generate(&func, &enums, registry, &helpers);
    let java_out = backends::java::generate(&func, &enums, registry, &helpers);
    let rust_out = backends::rust_lang::generate(&func, &enums, registry, &helpers);

    // C: max/min → the ta_utility.h branch macros max()/min() (NOT C99 fmin/fmax);
    // ABS(x) → fabs(x). See #102: fmin/fmax carry IEEE-754 NaN/signed-zero semantics
    // that block a branchless (vectorizable) lowering and force int→double
    // round-trips; the branch macros match the pre-cutover reference bit-for-bit.
    assert!(
        c_out.contains("= max(") && c_out.contains("= min("),
        "C: max/min should render as the ta_utility.h branch macros max()/min() (#102): {c_out}"
    );
    assert!(
        c_out.contains("fabs("),
        "C: ABS should render as fabs(): {c_out}"
    );
    // C must NOT emit the C99 fmax()/fmin() library calls (the #102 regression)
    assert!(
        !c_out.contains("fmax(") && !c_out.contains("fmin("),
        "C: must not emit the C99 fmax()/fmin() library calls (#102): {c_out}"
    );
    // C must NOT emit ABS() calls
    assert!(
        !c_out.contains("ABS("),
        "C: must not emit ABS() calls"
    );

    // Java: max/fmax → Math.max, min/fmin → Math.min, ABS → Math.abs
    assert!(
        java_out.contains("Math.max("),
        "Java: max/fmax should render as Math.max(): {java_out}"
    );
    assert!(
        java_out.contains("Math.min("),
        "Java: min/fmin should render as Math.min(): {java_out}"
    );
    assert!(
        java_out.contains("Math.abs("),
        "Java: ABS should render as Math.abs(): {java_out}"
    );

    // TS: C's macro as a ternary, operands in C's order; `Math.max`/`Math.min`
    // answer NaN and signed zeros differently (H7). The type pass refuses the
    // body's undeclared `f`/`h`, so they are declared for this lane only, and
    // the results are read at the end, or the emitted module drops them unread.
    let mut ts_func = func.clone();
    for n in ["f", "h"] {
        ts_func.body.insert(0, Statement::VarDecl { var_type: VarType::Real, name: n.to_string(), init: None });
    }
    for (i, n) in ["a", "b", "c", "d", "e", "f", "g"].into_iter().enumerate() {
        ts_func.body.push(Statement::Assign {
            target: Expr::ArrayAccess("outReal".into(), Box::new(Expr::IntLiteral(i as i64))),
            value: Expr::Var(n.to_string()),
            compound: false,
        });
    }
    let ts_out = backends::ts::generate(&ts_func, &enums, registry, &helpers);
    for needle in ["a = (x > y ? x : y);", "b = (x < y ? x : y);", "c = (x > y ? x : y);", "d = (x < y ? x : y);", "g = (p > q ? p : q);", "e = Math.abs(x);", "f = Math.floor(x);"] {
        assert!(ts_out.contains(needle), "TS: missing `{needle}`: {ts_out}");
    }
    assert!(!ts_out.contains("Math.max(") && !ts_out.contains("Math.min("), "TS: {ts_out}");

    // Rust: a real max/min is C's macro (`c_max`/`c_min`), not f64::max/min,
    // which answer NaN differently; an integer one keeps Ord::max. floor/ceil
    // are the inline `c_floor`/`c_ceil`, not libm calls (#438).
    assert!(
        rust_out.contains("c_max(x, y)") && rust_out.contains("c_min(x, y)"),
        "Rust: real max/fmax/min/fmin should render as c_max/c_min: {rust_out}"
    );
    assert!(
        !rust_out.contains("(x).max(") && !rust_out.contains("(x).min("),
        "Rust: a real max/min must not render as f64::max/min: {rust_out}"
    );
    assert!(
        rust_out.contains("p.max(q)"),
        "Rust: an integer max should stay Ord::max: {rust_out}"
    );
    assert!(
        rust_out.contains("c_floor(x)") && rust_out.contains("c_ceil(3_f64)"),
        "Rust: floor/ceil should render as c_floor/c_ceil: {rust_out}"
    );
    assert!(
        rust_out.contains(".abs()"),
        "Rust: ABS should render as .abs(): {rust_out}"
    );
    // Rust must NOT emit bare ABS() free-function calls
    assert!(
        !rust_out.contains("ABS("),
        "Rust: must not emit bare ABS() calls"
    );
}

/// C# renders each C select whose bits an `FpSelect.cs` helper reproduces as
/// that helper, except on a loop-carried arithmetic recurrence, counts under a
/// floating-point compare with a SETcc, and leaves every near miss a ternary or
/// an `if`.
#[test]
fn csharp_renders_exact_fp_selects_as_helpers() {
    let source = r#"
int max_lookback( int optInTimePeriod )
{
   return (optInTimePeriod-1);
}

TA_RetCode max( int    startIdx,
                int    endIdx,
                const double inReal[],
                int    optInTimePeriod,
                int   *outBegIdx,
                int   *outNBElement,
                double outReal[] )
{
   int outIdx, today, count, lo;
   double x, y, peak, trough, v, v1, v2, v3, v4, sum, t, m, prev, acc, q, w, d, hi;

   outIdx = 0;
   count = 0;
   lo = 0;
   peak = 0.0;
   trough = 0.0;
   sum = 0.0;
   prev = 0.0;
   acc = 0.0;
   w = 1.0;
   d = 1.0;
   hi = 0.0;
   today = startIdx;
   while( today <= endIdx )
   {
      x = inReal[today];
      y = inReal[today-1];
      v1 = x > y ? x : y;
      v2 = x < y ? y : x;
      v3 = x > y ? y : x;
      v4 = x < y ? x : y;
      v = x - y > 0.0 ? x : 0.0;
      v = x < 0.0 ? 0.0 : y;
      v = max( x, y ) + min( x, y );
      if( x > peak ) peak = x;
      if( trough > x ) trough = x;
      t = x - y;
      m = t > 0.0 ? x : 0.0;
      t = prev - prev*0.1;
      prev = t + m;
      prev = t > prev ? t : prev;
      acc = acc*0.5 + x;
      if( y > acc ) acc = y;
      q = w / y;
      if( q > 1.0 ) q = 1.0;
      if( y > 2.0 ) { q = 0.0; q += x; w = q * 0.5; }
      w = w + x;
      d = d*0.9 > x ? d*0.9 : x;
      if( x > hi )
      {
         /* lead */
         hi = x;
         /* trail */
      }
      if( inReal[today-2] < x ) count++;
      if( x == y ) count--;
      if( inReal[count++] < x ) count++;
      v = x >= y ? x : y;
      v = x <= y ? x : y;
      v = (int)x > y ? x : y;
      v = x > y ? x : inReal[today++];
      v = x > 0.0 ? inReal[today-2] : 0.0;
      if( x < y ) count += 2;
      if( x < y ) sum += 1;
      if( lo < today ) lo = today;
      outReal[outIdx++] = v + v1 + v2 + v3 + v4 + peak + trough + sum + count + lo + prev + acc + q + d + hi;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("max", source);
    let cs = backends::csharp::generate(&func, &enums, make_registry(), make_helpers());
    for needle in [
        "v1 = MaxGt(x, y);",
        "v2 = MaxGt(y, x);",
        "v3 = MinLt(y, x);",
        "v4 = MinLt(x, y);",
        "v = KeepIfGt(x - y, 0.0, x);",
        "v = ZeroIfLt(x, 0.0, y);",
        "v = MaxGt(x, y) + MinLt(x, y);",
        "peak = MaxGt(x, peak);",
        "trough = MinLt(x, trough);",
        "m = KeepIfGt(t, 0.0, x);",
        // `q` is set afresh before it feeds `w`, so its clamp is a leaf.
        "q = MinLt(1.0, q);",
        "count += (inReal[today - 2] < x) ? 1 : 0;",
        // Near misses, each left a ternary or an `if`. The last three carry
        // their result into the next pass through arithmetic.
        "v = (x >= y) ? x : y;",
        "v = (x <= y) ? x : y;",
        "v = ((int)x > y) ? x : y;",
        "v = (x > y) ? x : inReal[today++];",
        "v = (x > 0.0) ? inReal[today - 2] : 0.0;",
        "if( x == y ) {",
        "if( inReal[count++] < x ) {",
        "count += 2;",
        "sum += 1;",
        "if( lo < today ) {",
        "prev = (t > prev) ? t : prev;",
        "if( y > acc ) {",
        "d = (d * 0.9 > x) ? d * 0.9 : x;",
    ] {
        assert!(cs.contains(needle), "C# output missing `{needle}`:\n{cs}");
    }
    assert!(!cs.contains("Math.Max") && !cs.contains("Math.Min"), "{cs}");
    // A folded `if` keeps its body's comments where the source had them.
    let at = |n: &str| cs.find(n).unwrap_or_else(|| panic!("C# output missing `{n}`:\n{cs}"));
    assert!(at("/* lead */") < at("hi = MaxGt(x, hi);") && at("hi = MaxGt(x, hi);") < at("/* trail */"), "{cs}");
}

/// C renders a pick against `0.0` as the compare-mask macro, and leaves a max, a
/// recurrent target and every near miss of the shape a ternary.
#[test]
fn c_renders_zero_picks_as_compare_masks() {
    let source = r#"
int max_lookback( int optInTimePeriod )
{
   return (optInTimePeriod-1);
}

TA_RetCode max( int    startIdx,
                int    endIdx,
                const double inReal[],
                int    optInTimePeriod,
                int   *outBegIdx,
                int   *outNBElement,
                double outReal[] )
{
   int outIdx, today;
   double x, y, k1, k2, z1, z2, m, m2, n1, n2, n3, n4, n5, n6, n7, n8, n9, n10, n11, n12, r;

   outIdx = 0;
   r = 0.0;
   n6 = 0.0;
   today = startIdx;
   while( today <= endIdx )
   {
      x = inReal[today];
      y = inReal[today-1];
      k1 = x - y > 0.0 ? x : 0.0;
      k2 = x < y ? y : 0.0;
      z1 = x > y ? 0.0 : y;
      z2 = x < 0.0 ? 0.0 : y;
      m = x > 0.0 ? x : 0.0;
      n1 = x >= y ? x : 0.0;
      n2 = x > y ? x : -0.0;
      n3 = x > y ? x : 0;
      n4 = x > 0.0 ? inReal[today-2] : 0.0;
      n5 = today > x ? x : 0.0;
      n7 = x > today ? x : 0.0;
      n8 = x > 0 ? y : 0.0;
      n9 = today > outIdx ? x : 0.0;
      n10 = x <= y ? x : 0.0;
      n11 = x > y ? 0.0 : inReal[today-2];
      m2 = x < 0.0 ? 0.0 : x;
      n12 = inReal[today++] > x ? y : 0.0;
      today--;
      r = x > y ? r : 0.0;
      r = r + x;
      outReal[outIdx++] = k1 + k2 + z1 + z2 + m + m2 + n1 + n2 + n3 + n4 + n5 + n6 + n7 + n8 + n9 + n10 + n11 + n12 + r;
      n6 = x > inReal[today++] ? y : 0.0;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("max", source);
    let c = backends::c::generate(&func, &enums, make_registry(), make_helpers());
    for needle in [
        "k1 = TA_KEEP_IF_GT(x - y, 0.0, x);",
        "k2 = TA_KEEP_IF_LT(x, y, y);",
        "z1 = TA_ZERO_IF_GT(x, y, y);",
        "z2 = TA_ZERO_IF_LT(x, 0.0, y);",
        "m = (x > 0.0) ? x : 0.0;",
        "n1 = (x >= y) ? x : 0.0;",
        "n2 = (x > y) ? x : -0.0;",
        "n3 = (x > y) ? x : 0;",
        "n4 = (x > 0.0) ? inReal[today - 2] : 0.0;",
        "n5 = (today > x) ? x : 0.0;",
        "n7 = (x > today) ? x : 0.0;",
        "n8 = (x > 0) ? y : 0.0;",
        "n9 = (today > outIdx) ? x : 0.0;",
        "n10 = (x <= y) ? x : 0.0;",
        "n11 = (x > y) ? 0.0 : inReal[today - 2];",
        "m2 = (x < 0.0) ? 0.0 : x;",
        "n12 = (inReal[today++] > x) ? y : 0.0;",
        "n6 = (x > inReal[today++]) ? y : 0.0;",
        "r = (x > y) ? r : 0.0;",
    ] {
        assert!(c.contains(needle), "C output missing `{needle}`:\n{c}");
    }
}

/// Two running totals over their periods divide as one pair in C, in a bar loop
/// only: a stream's step keeps the plain divides. APO's sites are the inlined
/// SMA arm.
#[test]
fn a_difference_of_two_averages_divides_as_a_pair() {
    let (registry, helpers) = (make_registry(), make_helpers());
    let mut fired = Vec::new();
    for name in common::all_indicators() {
        let (func, enums) = load_indicator(&name);
        let c = backends::c::generate(&func, &enums, registry, helpers);
        if c.contains("TA_DIVIDE_DIFF(") {
            fired.push(name);
        }
    }
    fired.sort();
    assert_eq!(fired, ["ac", "ao", "apo"]);
    let (mut func, enums) = load_indicator("ao");
    func.streaming = true;
    let c = backends::c::generate(&func, &enums, registry, helpers);
    let step = &c[c.find("TA_AO_StepImpl(").expect("AO streams")..];
    let step = &step[..step.find("\n}\n").expect("a whole function")];
    assert!(step.contains("/ (double)sp->optInFastPeriod"), "{step}");
    assert!(!step.contains("TA_DIVIDE_DIFF("), "{step}");
}

/// OBV and WAD add or subtract a step on whether the close rose, a coin flip. OBV: C
/// and Rust select the step in batch (C's two precisions), open, step and peek,
/// C's step and peek in the form for a step no loop carries;
/// Java and C# in both precisions, open and step, TypeScript in batch, open and
/// step, their peek keeping the branch. In a loop each picks the signed volume
/// and adds it, so one add sits on the loop-carried chain.
/// No other function's accumulation qualifies.
#[test]
fn an_ordered_step_is_picked_without_a_branch() {
    let (registry, helpers) = (make_registry(), make_helpers());
    let mut fired = Vec::new();
    for name in common::all_indicators() {
        let (func, _) = load_indicator(&name);
        let targets = backends::select_rule::ordered_step_targets(&func.body);
        if !targets.is_empty() {
            fired.push(format!("{name}: {targets:?}"));
        }
    }
    assert_eq!(fired, ["obv: {\"prevOBV\"}", "wad: {\"sum\"}"]);
    let (mut func, enums) = load_indicator("obv");
    func.streaming = true;
    let c = backends::c::generate(&func, &enums, registry, helpers);
    let rust = backends::rust_lang::generate(&func, &enums, registry, helpers);
    assert_eq!((c.matches("TA_ORDER_STEP(").count(), c.matches("TA_ORDER_STEP_ONCE(").count()), (3, 2), "C: the loops carry the one-add step, update and peek take the short one:\n{c}");
    for (lang, src, pick, tiers) in [("C", &c, "TA_ORDER_STEP", 5), ("Rust", &rust, "std::hint::select_unpredictable(", 8)] {
        assert_eq!(src.matches(pick).count(), tiers, "{lang}:\n{src}");
        assert!(!src.contains("tempReal > "), "{lang} keeps a branch:\n{src}");
    }
    assert!(rust.lines().filter(|l| l.contains("select_unpredictable(")).all(|l| l.matches("prevOBV").count() == 2 && !l.contains(" - ")), "Rust:\n{rust}");
    let java = backends::java::generate(&func, &enums, registry, helpers);
    let csharp = backends::csharp::generate(&func, &enums, registry, helpers);
    let ts = backends::ts_peek::as_rendered(|| backends::ts::generate(&func, &enums, registry, helpers));
    let update = csharp.lines().find(|l| l.contains("sp.prevOBV = sp.prevOBV + Pick(MaskLt(")).unwrap_or_else(|| panic!("C#:\n{csharp}"));
    assert!(update.contains(") - Pick(MaskLt("), "C#: outside a loop the two picks run side by side:\n{update}");
    for (lang, src, pick, tiers) in [("Java", &java, "prevOBV + (Double.longBitsToDouble(", 4), ("C#", &csharp, "prevOBV + (Pick(MaskLt(", 3), ("TS", &ts, "prevOBV + orderStepPick[+(", 3)] {
        let one_add = |l: &str| lang != "TS" || !l.contains(" - ");
        let picked = src.lines().filter(|l| l.contains(pick) && one_add(l)).count();
        let branched = src.lines().filter(|l| l.trim_start().starts_with("if") && l.contains("tempReal > ")).count();
        assert_eq!((picked, branched), (tiers, 1), "{lang}: {tiers} tiers pick, the peek alone branches:\n{src}");
    }
    // The two picks of the addend wait on neither each other nor the total.
    assert_eq!(csharp.matches("-0.0) - KeepIfLt(tempReal, prevReal, ").count(), 3, "C#:\n{csharp}");
}

/// A stream handle's step keeps a pick into its own state a ternary, and lowers
/// one into a local.
#[test]
fn c_stream_keeps_a_zero_pick_into_stream_state_a_ternary() {
    let source = r#"
int max_lookback( int optInTimePeriod )
{
   return (optInTimePeriod-1);
}

TA_RetCode max( int    startIdx,
                int    endIdx,
                const double inReal[],
                int    optInTimePeriod,
                int   *outBegIdx,
                int   *outNBElement,
                double outReal[] )
{
   int outIdx, today, lookbackTotal;
   double x, y, k, c;

   lookbackTotal = max_lookback( optInTimePeriod );
   if( startIdx < lookbackTotal )
      startIdx = lookbackTotal;
   if( startIdx > endIdx )
   {
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }
   outIdx = 0;
   c = 0.0;
   today = startIdx;
   while( today <= endIdx )
   {
      x = inReal[today];
      y = inReal[today-1];
      k = x > y ? x : 0.0;
      outReal[outIdx++] = k + c;
      c = x > y ? y : 0.0;
      today++;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
"#;
    let (mut func, enums) = load_indicator_with_source("max", source);
    func.streaming = true;
    let stream = backends::c_stream::generate(&func, &enums, make_registry(), make_helpers());
    let step = stream
        .split("TA_MAX_StepImpl(")
        .nth(1)
        .and_then(|b| b.split("\n}\n").next())
        .unwrap_or_else(|| panic!("no step frame:\n{stream}"));
    for needle in ["k = TA_KEEP_IF_GT(x, y, x);", "sp->c = (x > y) ? y : 0.0;"] {
        assert!(step.contains(needle), "step frame missing `{needle}`:\n{step}");
    }
}

/// C# shapes three constructs for RyuJIT and leaves each near miss as the C
/// wrote it: an element operand of `sqrt`, `floor` or `ceil` is loaded first;
/// a one-slot shift loop copies a long run; one compare steering several
/// stores becomes a mask, except in a reduction loop.
#[test]
fn csharp_shapes_loads_shifts_and_multi_store_selects() {
    let source = r#"
int max_lookback( int optInTimePeriod )
{
   return (optInTimePeriod-1);
}

TA_RetCode max( int    startIdx,
                int    endIdx,
                const double inReal[],
                int    optInTimePeriod,
                int   *outBegIdx,
                int   *outNBElement,
                double outReal[] )
{
   int outIdx, today, i, j, pos, lowIdx, a, b, swap;
   double tmp, low, x;
   double sorted[30];

   outIdx = 0;
   lowIdx = 0;
   low = 0.0;
   pos = 3;
   a = 1;
   b = 2;
   today = startIdx;
   while( today <= endIdx )
   {
      tmp = inReal[today];
      if( tmp <= low )
      {
         lowIdx = today;
         low = tmp;
      }
      i = today - optInTimePeriod;
      while( ++i <= today )
      {
         tmp = inReal[i];
         if( tmp < low )
         {
            lowIdx = i;
            low = tmp;
         }
      }
      if( b < a )
      {
         swap = a;
         a = b;
      }
      if( tmp > low )
      {
         lowIdx = today;
         low = inReal[today-1];
      }
      j = 0;
      while( j < pos-1 )
      {
         sorted[j] = sorted[j+1];
         j++;
      }
      j = 9;
      while( j > pos )
      {
         sorted[j] = sorted[j-1];
         j--;
      }
      j = 0;
      while( j <= pos )
      {
         sorted[j] = sorted[j+1];
         j++;
      }
      x = sqrt(inReal[today]) + floor(sorted[0]) * ceil(sorted[1]);
      x = tmp > 0.0 ? sqrt(inReal[today-1]) : x;
      outReal[outIdx++] = sqrt(inReal[today]) + x + low + lowIdx + swap + a;
      today++;
   }
   for( i=0; i < outIdx; i++ )
      outReal[i] = sqrt(outReal[i]) + 1.0;

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("max", source);
    let cs = backends::csharp::generate(&func, &enums, make_registry(), make_helpers());
    let flat: String = cs.split_whitespace().collect::<Vec<_>>().join(" ");
    for needle in [
        "var _pk0 = MaskLe(tmp, low); lowIdx = Pick(_pk0, today, lowIdx); low = Pick(_pk0, tmp, low);",
        "if( (pos - 1) - j >= 16 ) { ShiftDown(sorted, j, pos - 1); j = pos - 1; } else { while( j < pos - 1 ) {",
        "if( j - pos >= 16 ) { ShiftUp(sorted, j, pos); j = pos; } else { while( j > pos ) {",
        "double _ld1 = inReal[today]; double _ld2 = sorted[0]; double _ld3 = sorted[1];",
        "x = Math.FusedMultiplyAdd(Math.Floor(_ld2), Math.Ceiling(_ld3), Math.Sqrt(_ld1));",
        "double _ld4 = _w0[_wk]; _w0[_wk] = Math.Sqrt(_ld4) + 1.0;",
        // Near misses. A reduction loop's select paces the loop.
        "if( tmp < low ) { lowIdx = i; low = tmp; }",
        "if( b < a ) { swap = a; a = b; }",
        "if( tmp > low ) { lowIdx = today; low = inReal[today - 1]; }",
        "while( j <= pos ) { sorted[j] = sorted[j + 1];",
        "? Math.Sqrt(inReal[today - 1]) : x;",
        "outReal[outIdx++] = Math.Sqrt(inReal[today])",
    ] {
        assert!(flat.contains(needle), "C# output missing `{needle}`:\n{cs}");
    }
}

/// C# runs a square-root map a vector at a time in the batch body, scaled or
/// not, and leaves as written a loop whose bound moves with it and one that
/// reads ahead of the slot it stores.
#[test]
fn csharp_runs_a_square_root_map_a_vector_at_a_time() {
    let source = r#"
int max_lookback( int optInTimePeriod )
{
   return (optInTimePeriod-1);
}

TA_RetCode max( int    startIdx,
                int    endIdx,
                const double inReal[],
                int    optInTimePeriod,
                int   *outBegIdx,
                int   *outNBElement,
                double outReal[] )
{
   int outIdx, i, j;
   double k;

   k = 2.0;
   for( i=startIdx, outIdx=0; i <= endIdx; i++, outIdx++ )
      outReal[outIdx] = sqrt(inReal[i]);
   for( i=0; i < outIdx; i++ )
      outReal[i] = sqrt(outReal[i]) * k;
   for( i=0; i < outIdx; i++ )
      outReal[i] = sqrt(outReal[i]) + k;
   for( i=0, j=0; i < j+outIdx; i++, j++ )
      outReal[j] = sqrt(inReal[i]);
   for( i=0; i < outIdx; i++ )
      outReal[i] = sqrt(inReal[i+1]);

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("max", source);
    let cs = backends::csharp::generate(&func, &enums, make_registry(), make_helpers());
    let flat: String = cs.split_whitespace().collect::<Vec<_>>().join(" ");
    for needle in [
        "if( !StoresAhead(_vi0, _vo0) ) { var _vr0 = MemoryMarshal.Cast<double, Vector<double>>(_vi0); var _vw0 = MemoryMarshal.Cast<double, Vector<double>>(_vo0).Slice(0, _vr0.Length); for( int _vk = 0; _vk < _vr0.Length; _vk++ ) { _vw0[_vk] = Vector.SquareRoot(_vr0[_vk]); }",
        "_vw0[_vk] = Vector.SquareRoot(_vr0[_vk]) * _vc0;",
        "_vw0[_vk] = Vector.SquareRoot(_vr0[_vk]) + _vc0;",
        "for( i = 0, j = 0; i < j + outIdx; i += 1, j += 1 ) {",
        "var _w0 = inReal.Slice(i + 1, _w1.Length); int _wk = 0; for( ; _wk <= _w1.Length - 4; _wk += 4 ) {",
    ] {
        assert!(flat.contains(needle), "C# output missing `{needle}`:\n{cs}");
    }
}

/// C# counts the elements below a pivot a vector at a time, in PERCENTRANK's
/// batch body over doubles alone, and leaves a count by any other test to the
/// loop: the helper knows only `<`.
#[test]
fn csharp_counts_below_a_pivot_a_vector_at_a_time() {
    let (registry, helpers) = (make_registry(), make_helpers());
    let needle = "i = optInTimePeriod; if( Vector.IsHardwareAccelerated && i >= Vector<double>.Count ) { int _vn = i & -Vector<double>.Count; \
                  count += CountBelow(inReal.Slice(today - i, _vn), current); i -= _vn; } \
                  for( ; i >= 1; i -= 1 ) { count += (inReal[today - i] < current) ? 1 : 0; }";
    let mut fired = Vec::new();
    for name in common::all_indicators() {
        let (func, enums) = load_indicator(&name);
        let cs = backends::csharp::generate(&func, &enums, registry, helpers);
        let sites = cs.matches("CountBelow(").count();
        if sites > 0 {
            let flat: String = cs.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(flat.contains(needle), "{name}:\n{cs}");
            fired.push((name, sites));
        }
    }
    assert_eq!(fired, [("percentrank".to_string(), 1)]);

    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../input/percentrank/percentrank.c");
    let source = std::fs::read_to_string(path).unwrap();
    for (from, to) in [
        ("inReal[today-i] < current", "inReal[today-i] <= current"),
        ("inReal[today-i] < current", "inReal[today-i] > current"),
        ("inReal[today-i] < current", "inReal[today+i] < current"),
        ("            count++;", "            count += 2;"),
        ("i >= 1; i--", "i >= 2; i--"),
    ] {
        let other = source.replace(from, to);
        assert_ne!(other, source);
        let (func, enums) = load_indicator_with_source("percentrank", &other);
        let cs = backends::csharp::generate(&func, &enums, registry, helpers);
        assert!(!cs.contains("CountBelow("), "{to} is not a count below a pivot:\n{cs}");
    }
}

/// PERCENTRANK's batch body takes four bars a pass in Go and Java alone. Go reads
/// the order of two values off a sign, of a difference from `0.0`: a negated zero
/// pivot would count an equal zero as below it. Java compares: on Zen 4 the sign
/// form is slower there than the base body.
#[test]
fn percentrank_takes_four_bars_a_pass_in_go_and_java_only() {
    let (func, enums) = load_indicator("percentrank");
    let (registry, helpers) = (make_registry(), make_helpers());
    let java = backends::java::generate(&func, &enums, registry, helpers);
    let go = backends::go::generate(&func, &enums, registry, helpers);
    for k in 0..4 {
        let compare = format!("count{k} += (value < current{k}) ? 1 : 0;");
        assert!(java.contains(&compare), "missing `{compare}`:\n{java}");
        let sign = format!("count{k} += signBit(value + minus{k})");
        assert!(go.contains(&sign), "missing `{sign}`:\n{go}");
    }
    assert!(go.contains("minus0 = 0.0 - inReal[today]"), "{go}");
    for (lang, text) in [
        ("C", backends::c::generate(&func, &enums, registry, helpers)),
        ("Rust", backends::rust_lang::generate(&func, &enums, registry, helpers)),
        ("C#", backends::csharp::generate(&func, &enums, registry, helpers)),
        ("TypeScript", backends::ts::generate(&func, &enums, registry, helpers)),
    ] {
        assert!(!text.contains("count0"), "{lang} must keep the base body:\n{text}");
    }
}

/// The scalar tail keeps its parentheses, so a lane that drops them differs from
/// it silently.
#[test]
fn csharp_wide_lanes_keep_the_parentheses_of_a_sum() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../input/mult/mult.c");
    let mult = std::fs::read_to_string(dir).unwrap();
    for (value, lanes) in [
        ("(1.0-inReal0[i])*inReal1[i]", "(Vector.Create(1.0) - _vr0[_vk]) * _vr1[_vk]"),
        ("(sqrt(inReal0[i])+inReal1[i])/inReal0[i]", "(Vector.SquareRoot(_vr0[_vk]) + _vr1[_vk]) / _vr0[_vk]"),
        ("(double)(inReal0[i]+inReal1[i])/inReal0[i]", "(_vr0[_vk] + _vr1[_vk]) / _vr0[_vk]"),
        ("inReal0[i]-(1.0-inReal1[i])", "_vr0[_vk] - (Vector.Create(1.0) - _vr1[_vk])"),
    ] {
        let source = mult.replace("inReal0[i]*inReal1[i]", value);
        assert_ne!(source, mult);
        let (func, enums) = load_indicator_with_source("mult", &source);
        let cs = backends::csharp::generate(&func, &enums, make_registry(), make_helpers());
        assert!(cs.contains(&format!("_vw0[_vk] = {lanes};")), "{value}: missing `{lanes}`:\n{cs}");
    }
}

/// C# runs an elementwise bar loop a vector at a time in the batch body, and a
/// guarded running sum of quotients four bars per `Vector256`, or two per
/// `Vector128` where only that is accelerated. It leaves as
/// written each loop whose shape the rule does not prove keeps every bit: one
/// that reads another bar than its own, or carries a value to the next.
#[test]
fn csharp_runs_a_wide_loop_a_vector_at_a_time() {
    let source = r#"
int add_lookback( void )
{
   return 0;
}

TA_RetCode add( int    startIdx,
                int    endIdx,
                const double inReal0[],
                const double inReal1[],
                int   *outBegIdx,
                int   *outNBElement,
                double outReal[] )
{
   int outIdx, i;
   double s, k, prev, x;

   k = 3.0;
   for( i=startIdx, outIdx=0; i <= endIdx; i++, outIdx++ )
      outReal[outIdx] = inReal0[i] / k - inReal1[i];
   for( i=startIdx+1, outIdx=0; i <= endIdx; i++, outIdx++ )
      outReal[outIdx] = inReal0[i-1] / k - inReal1[i];
   s = 0.0;
   for( i=startIdx, outIdx=0; i <= endIdx; i++ )
   {
      x = inReal0[i] / k;
      s = s + x*inReal1[i];
      outReal[outIdx++] = s;
   }
   for( i=startIdx, outIdx=0; i <= endIdx; i++ )
   {
      x = inReal0[i] / inReal1[i];
      if( x <= 0.0 )
         outReal[outIdx++] = 1.0;
      else
         outReal[outIdx++] = x;
   }
   prev = 0.0;
   for( i=startIdx, outIdx=0; i <= endIdx; i++ )
   {
      outReal[outIdx++] = inReal0[i] / k - prev;
      prev = inReal1[i];
   }
   for( i=startIdx, outIdx=0; i <= endIdx; i++ )
   {
      x = inReal0[i] / inReal1[i];
      if( x != 0.0 )
         outReal[outIdx++] = x;
      else
         outReal[outIdx++] = 0.0;
   }
   for( i=startIdx, outIdx=0; i <= endIdx; i++, outIdx++ )
      outReal[outIdx] = inReal0[i] / 2.0 - inReal1[i];
   s = 0.0;
   for( i=startIdx, outIdx=0; i <= endIdx; i++ )
   {
      x = inReal0[i] - inReal1[i];
      if( x > 0.0 )
         s += x / inReal0[i];
      outReal[outIdx++] = s;
   }

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("add", source);
    let cs = backends::csharp::generate(&func, &enums, make_registry(), make_helpers());
    let flat: String = cs.split_whitespace().collect::<Vec<_>>().join(" ");
    assert_eq!(cs.matches("Vector.IsHardwareAccelerated").count(), 3, "{cs}");
    assert_eq!(cs.matches("if( Vector256.IsHardwareAccelerated").count(), 1, "{cs}");
    assert_eq!(cs.matches("} else if( Vector128.IsHardwareAccelerated").count(), 1, "{cs}");
    for needle in [
        "if( !StoresAhead(_vi0, _vo0) && !StoresAhead(_vi1, _vo0) ) {",
        "for( int _vk = 0; _vk < _vr0.Length; _vk++ ) { _vw0[_vk] = (_vr0[_vk] / _vc0) - _vr1[_vk]; } _vn = _vr0.Length * Vector<double>.Count; outIdx += _vn; i += _vn;",
        "var _v_x = _vr0[_vk] / _vr1[_vk]; _vw0[_vk] = Vector.ConditionalSelect(Vector.Equals(_v_x, Vector.Create(0.0)), Vector.Create(0.0), _v_x);",
        "s = Math.FusedMultiplyAdd(x, _w1[_wk], s); _w2[_wk] = s;",
        "_w2[_wk] = _w0[_wk] / k - prev; prev = _w1[_wk];",
        "var _vt = Vector256.ConditionalSelect(Vector256.GreaterThan(_v_x, Vector256.Create(0.0)), _v_x / _vr0[_vk], Vector256.Create(-0.0)); s += _vt.GetElement(0); _vo0[_vk * 4] = s; s += _vt.GetElement(1); _vo0[_vk * 4 + 1] = s;",
        "int _vn = endIdx - i + 1 - 1; if( _vn >= 4 )",
        "_v_x / _vr0[_vk], Vector128.Create(-0.0)); s += _vt.GetElement(0); _vo0[_vk * 2] = s; s += _vt.GetElement(1); _vo0[_vk * 2 + 1] = s; } _vn = _vr0.Length * 2;",
    ] {
        assert!(flat.contains(needle), "C# output missing `{needle}`:\n{cs}");
    }
}

/// The emitted vector passes of BOP (a guarded map) and AD (a guarded running
/// sum), the loop DIV runs after them, and the whole corpus's wide loops: the
/// rule fires on exactly these.
#[test]
fn csharp_wide_loops_fire_on_exactly_these_functions() {
    let registry = make_registry();
    let helpers = make_helpers();
    let flat = |name: &str| {
        let (func, enums) = load_indicator(name);
        backends::csharp::generate(&func, &enums, registry, helpers).split_whitespace().collect::<Vec<_>>().join(" ")
    };
    let bop = flat("bop");
    for needle in [
        "outIdx = 0; i = startIdx; if( Vector.IsHardwareAccelerated ) { int _vn = endIdx - i + 1 - 1; if( _vn >= Vector<double>.Count ) {",
        "var _vi0 = inHigh.Slice(i, _vn); var _vi1 = inLow.Slice(i, _vn); var _vi2 = inClose.Slice(i, _vn); var _vi3 = inOpen.Slice(i, _vn); var _vo0 = outReal.Slice(outIdx, _vn);",
        "if( !StoresAhead(_vi0, _vo0) && !StoresAhead(_vi1, _vo0) && !StoresAhead(_vi2, _vo0) && !StoresAhead(_vi3, _vo0) ) {",
        "var _v_tempReal = _vr0[_vk] - _vr1[_vk]; _vw0[_vk] = Vector.ConditionalSelect(Vector.LessThanOrEqual(_v_tempReal, Vector.Create(0.0)), Vector.Create(0.0), (_vr2[_vk] - _vr3[_vk]) / _v_tempReal); } _vn = _vr0.Length * Vector<double>.Count; i += _vn; outIdx += _vn; } } } for( ; i <= endIdx; i += 1 ) {",
    ] {
        assert!(bop.contains(needle), "BOP's C# missing `{needle}`:\n{bop}");
    }
    let ad = flat("ad");
    for needle in [
        "ad = 0.0; if( Vector256.IsHardwareAccelerated ) { int _vn = nbBar - 1; if( _vn >= 4 ) {",
        "var _v_high = _vr0[_vk]; var _v_low = _vr1[_vk]; var _v_tmp = _v_high - _v_low; var _v_close = _vr2[_vk];",
        "var _vt = Vector256.ConditionalSelect(Vector256.GreaterThan(_v_tmp, Vector256.Create(0.0)), (((_v_close - _v_low) - (_v_high - _v_close)) / _v_tmp) * _vr3[_vk], Vector256.Create(-0.0));",
        "ad += _vt.GetElement(3); _vo0[_vk * 4 + 3] = ad; } _vn = _vr0.Length * 4; nbBar -= _vn; currentBar += _vn; outIdx += _vn; } } } else if( Vector128.IsHardwareAccelerated ) { int _vn = nbBar - 1; if( _vn >= 2 ) {",
        "ad += _vt.GetElement(1); _vo0[_vk * 2 + 1] = ad; } _vn = _vr0.Length * 2; nbBar -= _vn; currentBar += _vn; outIdx += _vn; } } } while( nbBar != 0 ) {",
    ] {
        assert!(ad.contains(needle), "AD's C# missing `{needle}`:\n{ad}");
    }
    // Where `Vector` is not accelerated, the loop after the passes is the
    // whole loop: DIV keeps its windowed form there.
    let div = flat("div");
    let needle = "i += _vn; } } } if( i <= endIdx ) { int _wn = endIdx - i + 1; var _w2 = outReal.Slice(outIdx, _wn);";
    assert!(div.contains(needle), "DIV's C# missing `{needle}`:\n{div}");

    let mut fired = Vec::new();
    for name in discover_indicators().into_iter().filter(|n| !n.starts_with("synth")) {
        let (func, enums) = load_indicator(&name);
        if backends::csharp::generate(&func, &enums, registry, helpers).contains(".IsHardwareAccelerated") {
            fired.push(name);
        }
    }
    fired.sort();
    // Each one needs its case in the C# suite's WideLoopTest, the only gate
    // that computes one in place. No plain copy is one, nor a pass
    // that loads after it stores, which in place a vector would cover.
    let mut want: Vec<&str> = [
        "ad", "add", "adr", "avgprice", "bbands", "bop", "ceil", "div", "eri", "floor", "kc", "kdj", "macdext", "maenv",
        "marketfi", "medprice", "mom", "mult", "percentrank", "qstick", "roc", "rocp", "rocr", "rocr100", "rvir", "sqrt", "stddev", "sub", "typprice", "wclprice",
    ]
    .into_iter().filter(|n| common::swept(n)).collect();
    want.sort_unstable();
    assert_eq!(fired, want);
}

/// A C# loop over windows: its body, the slices cut for it (name, array,
/// start, length), the slice its test reads the length of, and its passes per
/// trip: one for a rolled loop and for an unrolled loop's tail, which follows
/// its group and runs over the group's slices.
struct CsWindowed {
    pass: Vec<String>,
    cuts: Vec<(String, String, String, String)>,
    tested: String,
    width: usize,
    tail: bool,
}

/// A pass's code lines, comments dropped and each hoisted load's number
/// erased, since every copy of a pass numbers its own.
fn cs_pass_code(pass: &[String]) -> Vec<String> {
    let load = regex::Regex::new(r"_ld\d+").unwrap();
    let mut in_comment = false;
    let mut out = Vec::new();
    for line in pass {
        let s = line.trim();
        if in_comment || s.starts_with("/*") {
            in_comment = !s.contains("*/");
        } else if !s.starts_with("//") {
            out.push(load.replace_all(line, "_ldN").into_owned());
        }
    }
    out
}

fn cs_windowed_loops(batch: &str) -> Vec<CsWindowed> {
    let rolled = regex::Regex::new(r"^(\s*)for\( int _wk = 0; _wk < (_w\w+)\.Length; _wk\+\+ \) \{$").unwrap();
    let group = regex::Regex::new(r"^(\s*)for\( ; _wk <= (_w\w+)\.Length - (\d+); _wk \+= (\d+) \) \{$").unwrap();
    let tail = regex::Regex::new(r"^(\s*)for\( ; _wk < (_w\w+)\.Length; _wk\+\+ \) \{$").unwrap();
    let cut = regex::Regex::new(r"^\s*var (_w\w+) = (\w+)\.Slice\((.+), (\S+)\);$").unwrap();
    let lines: Vec<&str> = batch.lines().collect();
    // A run helper's spans arrive as parameters, the first cut `_wn` long at
    // its one call site, and the others re-cut to the first's length.
    let recut = regex::Regex::new(r"^\s*(_w\w+) = (_w\w+)\.Slice\(0, (_w\w+)\.Length\);$").unwrap();
    let cuts_above = |h: usize| {
        let mut cuts: Vec<(String, String, String, String)> =
            lines[..h].iter().rev().map_while(|l| cut.captures(l)).map(|r| (r[1].to_string(), r[2].to_string(), r[3].to_string(), r[4].to_string())).collect();
        if cuts.is_empty() {
            let recuts: Vec<_> = lines[..h].iter().rev().map_while(|l| recut.captures(l)).collect();
            if let Some(r) = recuts.first() {
                cuts = recuts.iter().map(|r| {
                    assert_eq!(r[1], r[2], "a span re-cut from another:\n{batch}");
                    (r[1].to_string(), "param".to_string(), "0".to_string(), format!("{}.Length", &r[3]))
                }).collect();
                cuts.push((r[3].to_string(), "param".to_string(), "0".to_string(), "_wn".to_string()));
            }
        }
        cuts.reverse();
        cuts
    };
    let mut out: Vec<CsWindowed> = Vec::new();
    for (h, line) in lines.iter().enumerate() {
        let (c, width, is_tail, cuts) = if let Some(c) = rolled.captures(line) {
            (c, 1, false, cuts_above(h))
        } else if let Some(c) = group.captures(line) {
            assert_eq!(c[3], c[4], "a group loop must test for room for the passes it runs:\n{line}");
            assert_eq!(lines[h - 1], format!("{}int _wk = 0;", &c[1]), "a group loop must start its counter at zero:\n{batch}");
            let w = c[3].parse().unwrap();
            (c, w, false, cuts_above(h - 1))
        } else if let Some(c) = tail.captures(line) {
            let g = out.last().filter(|g| g.width > 1 && !g.tail).unwrap_or_else(|| panic!("a tail loop without its group:\n{batch}"));
            assert_eq!(lines[h - 1], format!("{}}}", &c[1]), "the tail must follow its group at once:\n{batch}");
            let cuts = g.cuts.clone();
            (c, 1, true, cuts)
        } else {
            continue;
        };
        let end = h + lines[h..].iter().position(|l| *l == format!("{}}}", &c[1])).expect("the loop closes");
        out.push(CsWindowed { pass: lines[h + 1..end].iter().map(|l| (*l).to_string()).collect(), cuts, tested: c[2].to_string(), width, tail: is_tail });
    }
    out
}

/// CE and VORTEX carry a value through their warm-up alone, ATR and RSI through
/// the loop to the last bar too.
#[test]
fn csharp_slices_a_warm_up_only_with_the_main_loop() {
    for (name, sliced) in [("ce", false), ("vortex", false), ("atr", true), ("rsi", true)] {
        let (func, enums) = common::load_indicator(name);
        let cs = backends::csharp::generate(&func, &enums, make_registry(), make_helpers());
        let overloads: Vec<&str> = cs.split("RetCode ").filter(|s| s.contains("_w0.Length") || s.contains("_wn")).collect();
        assert_eq!(overloads.len(), if sliced { 2 } else { 0 }, "{name}: the double and the float overload");
    }
}

/// A C# lockstep loop runs `_wk` over slices all cut as long as the first and
/// tested against that one's length: RyuJIT then drops every check, and with
/// any other length it silently keeps them. An unrolled group reaches at most
/// `_wk + width - 1` from `_wk <= len - width` and touches nothing but those
/// slices; its tail runs the rest over the same ones. Each copy, and the tail,
/// must be copy 0 moved by its offset: a dropped statement or an unfused FMA
/// in one copy changes values only there, and only nightly runs C#.
/// CPR's three outputs and TRANGE's scalar selects reach that
/// shape with no index read or stepped inside. A loop that carries a scalar
/// from one pass to the next, as OBV's, is not unrolled.
#[test]
fn csharp_lockstep_loops_run_over_equal_slices() {
    let step = regex::Regex::new(r"^\s*\w+(\+\+|--| \+= 1| -= 1)").unwrap();
    let access = regex::Regex::new(r"(\w+)\[([^\]]*)\]").unwrap();
    let batch = |name: &str| {
        let (func, enums) = common::load_indicator(name);
        let cs = backends::csharp::generate(&func, &enums, make_registry(), make_helpers());
        cs[..cs.find("/**** Streaming API").expect("a streaming section")].to_string()
    };
    if !common::sweep_filtered() {
        for (name, arrays) in [("cpr", &["inHigh", "inLow", "inClose"][..]), ("trange", &["inHigh", "inLow", "inClose", "outReal"])] {
            let body = batch(name);
            let loops = cs_windowed_loops(&body);
            assert_eq!(loops.iter().filter(|l| l.width > 1).count(), 2, "{name}: one unrolled loop over windows per overload:\n{body}");
            assert_eq!(loops.len(), 4, "{name}: each unrolled loop and its tail, per overload:\n{body}");
            for l in &loops {
                for a in arrays {
                    assert!(l.cuts.iter().any(|(_, x, _, _)| x == a), "{name}: `{a}` is not sliced:\n{body}");
                    assert!(!l.pass.iter().any(|x| x.contains(&format!("{a}["))), "{name}: `{a}` is indexed in the loop:\n{body}");
                }
                assert!(!l.pass.iter().any(|x| step.is_match(x)), "{name}: an index steps inside the loop:\n{body}");
            }
        }
        let body = batch("ema");
        let loops = cs_windowed_loops(&body);
        assert_eq!(loops.len(), 4, "ema: one copy loop over windows per overload, unrolled with its tail:\n{body}");
        assert!(loops.iter().all(|l| !l.pass.iter().any(|x| x.contains("prevMA"))), "ema: its recurrence runs over windows:\n{body}");
    }
    let (mut functions, mut unrolled) = (0usize, 0usize);
    for name in common::discover_indicators() {
        let body = batch(&name);
        let loops = cs_windowed_loops(&body);
        for (i, l) in loops.iter().enumerate() {
            let (first, rest) = l.cuts.split_first().unwrap_or_else(|| panic!("{name}: a loop over no slice:\n{body}"));
            assert!(first.3 == "_wn" && l.tested == first.0, "{name}: the loop must test the first slice, cut `_wn` long:\n{body}");
            for c in rest {
                assert_eq!(c.3, format!("{}.Length", first.0), "{name}: `{}` is not as long as `{}`:\n{body}", c.0, first.0);
            }
            if l.width == 1 && !l.tail {
                continue;
            }
            let mut reached = vec![false; l.width];
            for x in &l.pass {
                for a in access.captures_iter(x) {
                    assert!(l.cuts.iter().any(|c| c.0 == a[1]), "{name}: `{}` in an unrolled loop is not one of its slices:\n{body}", &a[0]);
                    let e = match &a[2] {
                        "_wk" => 0,
                        i => i.strip_prefix("_wk + ").and_then(|e| e.parse().ok()).unwrap_or_else(|| panic!("{name}: `{}` is not at the counter:\n{body}", &a[0])),
                    };
                    assert!(e < l.width, "{name}: `{}` reaches past the {} passes the test leaves room for:\n{body}", &a[0], l.width);
                    reached[e] = true;
                }
            }
            assert!(reached.iter().all(|r| *r), "{name}: an unrolled loop that does not run each of its passes:\n{body}");
            if l.tail {
                continue;
            }
            let code = cs_pass_code(&l.pass);
            assert_eq!(code.len() % l.width, 0, "{name}: an unrolled loop whose copies differ in length:\n{body}");
            let copies: Vec<&[String]> = code.chunks(code.len() / l.width).collect();
            for (e, copy) in copies.iter().enumerate() {
                let at = if e == 0 { "_wk".to_string() } else { format!("_wk + {e}") };
                for x in copy.iter() {
                    for a in access.captures_iter(x) {
                        assert_eq!(&a[2], at, "{name}: `{}` in copy {e} of an unrolled pass:\n{body}", &a[0]);
                    }
                }
                let rebased: Vec<String> = copy.iter().map(|x| x.replace(&format!("[{at}]"), "[_wk]")).collect();
                assert_eq!(rebased, copies[0], "{name}: copy {e} of an unrolled pass is not copy 0:\n{body}");
            }
            let tail = loops.get(i + 1).filter(|t| t.tail).unwrap_or_else(|| panic!("{name}: an unrolled loop without its tail:\n{body}"));
            assert_eq!(cs_pass_code(&tail.pass), copies[0], "{name}: the tail of an unrolled loop is not its copy 0:\n{body}");
        }
        let groups = loops.iter().filter(|l| l.width > 1).count();
        assert_eq!(groups, loops.iter().filter(|l| l.tail).count(), "{name}: an unrolled loop without its tail:\n{body}");
        unrolled += groups;
        functions += usize::from(!loops.is_empty());
    }
    assert!(common::sweep_filtered() || functions >= 41, "only {functions} C# batch bodies run a loop over windows");
    assert!(common::sweep_filtered() || unrolled >= 60, "only {unrolled} C# loops over windows are unrolled");
}

/// A C# batch body rents its `malloc` scratch from the shared pool and returns
/// it where the C frees it; a size that writes keeps the plain allocation, and
/// its `free` stays dropped.
#[test]
fn csharp_rents_batch_scratch_and_returns_it_where_c_frees() {
    let source = r#"
int max_lookback( int optInTimePeriod )
{
   return (optInTimePeriod-1);
}

TA_RetCode max( int    startIdx,
                int    endIdx,
                const double inReal[],
                int    optInTimePeriod,
                int   *outBegIdx,
                int   *outNBElement,
                double outReal[] )
{
   int outIdx, i;
   double *scratch;
   double *counted;
   double *twice;
   double *mixed;

   outIdx = 0;
   scratch = malloc((endIdx-startIdx+1) * sizeof(double));
   counted = malloc((outIdx++) * sizeof(double));
   twice = malloc(8 * sizeof(double));
   twice = malloc((outIdx++) * sizeof(double));
   mixed = malloc(8 * sizeof(double));
   mixed = malloc(8 * sizeof(int));
   for( i=startIdx; i <= endIdx; i++ )
   {
      scratch[i-startIdx] = inReal[i];
      outReal[outIdx++] = scratch[i-startIdx];
   }
   if( outIdx == 0 )
   {
      free(scratch);
      free(counted);
      *outBegIdx = 0;
      *outNBElement = 0;
      return TA_SUCCESS;
   }
   free(scratch);
   free(counted);

   *outBegIdx = startIdx;
   *outNBElement = outIdx;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("max", source);
    let cs = backends::csharp::generate(&func, &enums, make_registry(), make_helpers());
    let flat: String = cs.split_whitespace().collect::<Vec<_>>().join(" ");
    for needle in [
        "double[]? _rent_scratch = null;",
        "_rent_scratch = System.Buffers.ArrayPool<double>.Shared.Rent((int)((endIdx - startIdx + 1) * 1)); \
         scratch = _rent_scratch.AsSpan(0, (int)((endIdx - startIdx + 1) * 1));",
        "if( outIdx == 0 ) { ReturnScratch(ref _rent_scratch); outBegIdx = 0;",
        "ReturnScratch(ref _rent_scratch); outBegIdx = startIdx;",
        "counted = new double[(int)(",
        "twice = new double[(int)(8 * 1)];",
        "mixed = new double[(int)(8 * 1)];",
    ] {
        assert!(flat.contains(needle), "C# output missing `{needle}`:\n{cs}");
    }
    for name in ["counted", "twice", "mixed"] {
        assert!(!flat.contains(&format!("_rent_{name}")), "{name}:\n{cs}");
    }
}

#[test]
fn backends_render_math_functions_idiomatically() {
    let (func, enums) = load_indicator("ht_trendmode");
    let registry = make_registry();
    let helpers = HelperRegistry::empty();

    let c_out = backends::c::generate(&func, &enums, registry, &helpers);
    let java_out = backends::java::generate(&func, &enums, registry, &helpers);
    let rust_out = backends::rust_lang::generate(&func, &enums, registry, &helpers);

    // C: plain atan() from <math.h>
    assert!(
        c_out.contains("atan("),
        "C backend should render atan() as plain C math call: {}",
        &c_out[c_out.find("atan").unwrap_or(0)..c_out.find("atan").unwrap_or(0) + 40]
    );
    // C: must NOT produce TA_atan
    assert!(
        !c_out.contains("TA_atan(") && !c_out.contains("TA_S_atan("),
        "C backend must not prefix math functions with TA_"
    );

    // Java: Math.atan()
    assert!(
        java_out.contains("Math.atan("),
        "Java backend should render Math.atan()"
    );
    // Java: fabs renders as Math.abs, not Math.fabs
    let java_fabs = java_out.contains("Math.abs(");
    let java_wrong_fabs = java_out.contains("Math.fabs(");
    if java_out.contains("fabs(") || java_out.contains("Math.abs(") || java_out.contains("Math.fabs(") {
        assert!(java_fabs, "Java backend should render fabs as Math.abs");
        assert!(!java_wrong_fabs, "Java backend must not render Math.fabs");
    }

    let ts_out = backends::ts::generate(&func, &enums, registry, &helpers);
    assert!(ts_out.contains("Math.atan("), "TS backend should render Math.atan()");
    assert!(!ts_out.contains("Math.fabs("), "TS backend must not render Math.fabs");

    // Rust: method call syntax on concrete f64 — .atan()
    assert!(
        rust_out.contains(".atan()"),
        "Rust backend should render atan as .atan() method call"
    );
    // Rust must NOT produce bare atan() free-function calls (but .atan() is fine)
    let has_bare_atan = rust_out
        .match_indices("atan(")
        .any(|(i, _)| !rust_out[..i].ends_with('.'));
    assert!(
        !has_bare_atan,
        "Rust backend must not render math functions as free-function calls"
    );
}

#[test]
fn report_failing_parse_indicators() {
    let indicators = discover_indicators();
    let mut failing = Vec::new();
    for name in &indicators {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
        let c_path = base.join(format!("{}/{}.c", name, name));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            parser::c_source::parse_c_source(&c_path);
        }));
        if let Err(e) = result {
            let msg = if let Some(s) = e.downcast_ref::<String>() {
                s.clone()
            } else if let Some(s) = e.downcast_ref::<&str>() {
                s.to_string()
            } else {
                "unknown panic".to_string()
            };
            failing.push(format!("{}: {}", name, msg));
        }
    }
    for f in &failing {
        eprintln!("PARSE_FAIL: {}", f);
    }
    eprintln!("Total failing: {} / {}", failing.len(), indicators.len());
}

#[test]
fn helper_def_stores_params_and_body() {
    use ta_codegen_lib::ir::{BinOp, Expr, HelperDef, HelperParam, Statement, VarType};

    let helper = HelperDef {
        name: "ta_realbody".to_string(),
        return_type: VarType::Real,
        params: vec![
            HelperParam { name: "close".to_string(), var_type: VarType::Real },
            HelperParam { name: "open".to_string(), var_type: VarType::Real },
        ],
        body: vec![Statement::Return {
            value: Some(Expr::FuncCall(
                "fabs".to_string(),
                vec![Expr::BinOp(
                    Box::new(Expr::Var("close".to_string())),
                    BinOp::Sub,
                    Box::new(Expr::Var("open".to_string())),
                )],
            )),
        }],
    };
    assert_eq!(helper.name, "ta_realbody");
    assert_eq!(helper.params.len(), 2);
    assert_eq!(helper.params[0].name, "close");
}

#[test]
fn parse_helper_file_extracts_functions() {
    use ta_codegen_lib::parser::c_source::parse_helper_file_str;

    let source = r#"
double ta_realbody(double close, double open) {
    return fabs(close - open);
}

int ta_candlecolor(double close, double open) {
    return (close >= open) ? 1 : -1;
}
"#;

    let helpers = parse_helper_file_str(source);
    assert_eq!(helpers.len(), 2);
    assert_eq!(helpers[0].name, "ta_realbody");
    assert_eq!(helpers[0].params.len(), 2);
    assert_eq!(helpers[0].params[0].name, "close");
    assert_eq!(helpers[1].name, "ta_candlecolor");
    assert_eq!(helpers[1].params.len(), 2);
}

#[test]
fn parse_helper_with_switch() {
    use ta_codegen_lib::parser::c_source::parse_helper_file_str;
    use ta_codegen_lib::ir::Statement;

    let source = r#"
double ta_candlerange(int rangeType, double open, double high, double low, double close) {
    switch (rangeType) {
        case 0: return fabs(close - open);
        case 1: return high - low;
        case 2: return high - low - fabs(close - open);
        default: return 0.0;
    }
}
"#;

    let helpers = parse_helper_file_str(source);
    assert_eq!(helpers.len(), 1);
    assert_eq!(helpers[0].name, "ta_candlerange");
    assert_eq!(helpers[0].params.len(), 5);
    assert!(matches!(helpers[0].body[0], Statement::Switch { .. }));
}

#[test]
fn parse_helper_file_reads_from_disk() {
    use ta_codegen_lib::parser::c_source::parse_helper_file;
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../ta_codegen/input/helpers/candlestick.c");
    let helpers = parse_helper_file(&path);
    assert_eq!(helpers.len(), 11);
    assert!(helpers.iter().any(|h| h.name == "ta_realbody" && h.params.len() == 2));
    assert!(helpers.iter().any(|h| h.name == "ta_candleaverage" && h.params.len() == 8));
}

#[test]
fn helper_registry_loads_from_disk() {
    use ta_codegen_lib::helper_registry::HelperRegistry;

    let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ta_codegen/input");
    let registry = HelperRegistry::from_dir(&base);

    // Should find all helpers from candlestick.c, range.c, rounding.c
    assert!(registry.get("ta_realbody").is_some());
    assert!(registry.get("ta_candlerange").is_some());
    assert!(registry.get("ta_true_range").is_some());
    assert!(registry.get("ta_round_pos").is_some());
    assert!(registry.get("ta_sar_rounding").is_some());
    assert!(registry.get("ta_candleaverage").is_some());

    // Should NOT contain indicator functions
    assert!(registry.get("sma").is_none());
    assert!(registry.get("ema").is_none());
}

// ---------------------------------------------------------------------------
// Expression inlining tests
// ---------------------------------------------------------------------------

#[test]
fn substitute_expr_replaces_vars() {
    use ta_codegen_lib::helper_registry::substitute_expr;
    use ta_codegen_lib::ir::{BinOp, Expr};
    use std::collections::HashMap;

    // Build: close - open
    let expr = Expr::BinOp(
        Box::new(Expr::Var("close".to_string())),
        BinOp::Sub,
        Box::new(Expr::Var("open".to_string())),
    );

    let mut subs = HashMap::new();
    subs.insert("close".to_string(), Expr::Var("inClose[i]".to_string()));
    subs.insert("open".to_string(), Expr::Var("inOpen[i]".to_string()));

    let result = substitute_expr(&expr, &subs);
    // Result should be: inClose[i] - inOpen[i]
    if let Expr::BinOp(l, BinOp::Sub, r) = &result {
        if let (Expr::Var(ln), Expr::Var(rn)) = (l.as_ref(), r.as_ref()) {
            assert_eq!(ln, "inClose[i]");
            assert_eq!(rn, "inOpen[i]");
        } else {
            panic!("Expected Var nodes after substitution, got: {:?}", result);
        }
    } else {
        panic!("Expected BinOp after substitution, got: {:?}", result);
    }
}

#[test]
fn try_inline_expr_works_for_single_return() {
    use ta_codegen_lib::helper_registry::try_inline_expr;
    use ta_codegen_lib::ir::{BinOp, Expr, HelperDef, HelperParam, Statement, VarType};

    // ta_realbody(close, open) => return fabs(close - open);
    let helper = HelperDef {
        name: "ta_realbody".to_string(),
        return_type: VarType::Real,
        params: vec![
            HelperParam { name: "close".to_string(), var_type: VarType::Real },
            HelperParam { name: "open".to_string(), var_type: VarType::Real },
        ],
        body: vec![Statement::Return {
            value: Some(Expr::FuncCall(
                "fabs".to_string(),
                vec![Expr::BinOp(
                    Box::new(Expr::Var("close".to_string())),
                    BinOp::Sub,
                    Box::new(Expr::Var("open".to_string())),
                )],
            )),
        }],
    };

    let args = vec![
        Expr::Var("inClose[i]".to_string()),
        Expr::Var("inOpen[i]".to_string()),
    ];

    let result = try_inline_expr(&helper, &args);
    assert!(result.is_some(), "Single-return helper should be inlineable");

    // The inlined result should be fabs(inClose[i] - inOpen[i])
    let inlined = result.unwrap();
    if let Expr::FuncCall(name, inner_args) = &inlined {
        assert_eq!(name, "fabs");
        assert_eq!(inner_args.len(), 1);
    } else {
        panic!("Expected FuncCall(fabs, ...) after inlining, got: {:?}", inlined);
    }
}

#[test]
fn try_inline_returns_none_for_multi_statement() {
    use ta_codegen_lib::helper_registry::try_inline_expr;
    use ta_codegen_lib::ir::{Expr, HelperDef, HelperParam, Statement, VarType};

    // A multi-statement helper: { int x = 0; return x; }
    let helper = HelperDef {
        name: "multi".to_string(),
        return_type: VarType::Integer,
        params: vec![HelperParam { name: "a".to_string(), var_type: VarType::Integer }],
        body: vec![
            Statement::VarDecl {
                var_type: VarType::Integer,
                name: "x".to_string(),
                init: Some(Expr::IntLiteral(0)),
            },
            Statement::Return {
                value: Some(Expr::Var("x".to_string())),
            },
        ],
    };

    let result = try_inline_expr(&helper, &[Expr::IntLiteral(42)]);
    assert!(result.is_none(), "Multi-statement helper should NOT be inlineable");
}

#[test]
fn c_backend_inlines_single_expr_helper() {
    let helpers = make_helpers();
    let registry = make_registry();

    // Load a candlestick indicator that calls ta_realbody
    let (func, enums) = load_indicator("cdlkicking");

    let output = backends::c::generate(&func, &enums, registry, helpers);

    // ta_realbody(close, open) => fabs(close - open)
    // After inlining, the output should contain fabs( (from inlined ta_realbody body)
    // and should NOT contain "ta_realbody(" as a direct call
    assert!(
        output.contains("fabs("),
        "C output should contain fabs( from inlined ta_realbody"
    );
    assert!(
        !output.contains("ta_realbody("),
        "C output should NOT contain ta_realbody( -- it should be inlined"
    );

    // ta_candlecolor is also single-expression: (close >= open) ? 1 : -1
    // After inlining it should not appear as a function call
    assert!(
        !output.contains("ta_candlecolor("),
        "C output should NOT contain ta_candlecolor( -- it should be inlined"
    );
}

#[test]
fn java_backend_inlines_single_expr_helper() {
    let helpers = make_helpers();
    let registry = make_registry();

    let (func, enums) = load_indicator("cdlkicking");

    let output = backends::java::generate(&func, &enums, registry, helpers);

    // Java uses Math.abs instead of fabs, but inlined ta_realbody should produce Math.abs(
    assert!(
        output.contains("Math.abs("),
        "Java output should contain Math.abs( from inlined ta_realbody"
    );
    assert!(
        !output.contains("ta_realbody("),
        "Java output should NOT contain ta_realbody( -- it should be inlined"
    );
    assert!(
        !output.contains("ta_candlecolor("),
        "Java output should NOT contain ta_candlecolor( -- it should be inlined"
    );
}

#[test]
fn rust_backend_inlines_single_expr_helper() {
    let helpers = make_helpers();
    let registry = make_registry();

    let (func, enums) = load_indicator("cdlkicking");

    let output = backends::rust_lang::generate(&func, &enums, registry, helpers);

    // Rust uses .abs() for fabs, so inlined ta_realbody should produce that
    // The Rust backend renders fabs as a function call
    assert!(
        !output.contains("ta_realbody("),
        "Rust output should NOT contain ta_realbody( -- it should be inlined"
    );
    assert!(
        !output.contains("ta_candlecolor("),
        "Rust output should NOT contain ta_candlecolor( -- it should be inlined"
    );
}

#[test]
fn inlining_with_empty_registry_leaves_helpers_as_calls() {
    let helpers = HelperRegistry::empty();
    let registry = make_registry();

    let (func, enums) = load_indicator("cdlkicking");

    let output = backends::c::generate(&func, &enums, registry, &helpers);

    // With an empty helper registry, helper calls should remain as-is
    // (they'll be treated as regular function calls by the fallback path)
    assert!(
        output.contains("ta_realbody(") || output.contains("TA_ta_realbody("),
        "With empty helpers, ta_realbody should remain as a function call"
    );
}

// ---------------------------------------------------------------------------
// Block inlining tests (Task 10)
// ---------------------------------------------------------------------------

/// Build a minimal FuncDef whose body contains an assignment
/// calling a given helper function.
fn make_func_with_helper_call(
    call_name: &str,
    args: Vec<ir::Expr>,
) -> ir::FuncDef {
    let body = vec![
        ir::Statement::VarDecl {
            var_type: ir::VarType::Real,
            name: "result".to_string(),
            init: None,
        },
        ir::Statement::Assign {
            target: ir::Expr::Var("result".to_string()),
            value: ir::Expr::FuncCall(call_name.to_string(), args),
            compound: false,
        },
        // Read, so no backend may drop the call as unused.
        ir::Statement::Assign {
            target: ir::Expr::ArrayAccess("outReal".to_string(), Box::new(ir::Expr::IntLiteral(0))),
            value: ir::Expr::Var("result".to_string()),
            compound: false,
        },
    ];
    ir::FuncDef {
        name: "TEST".to_string(),
        group: "Test".to_string(),
        description: None,
        hint: None,
        flags: vec![],
        inputs: vec![ir::Input::new("inReal", ir::ParamType::Real)],
        optional_inputs: vec![],
        outputs: vec![ir::Output {
            name: "outReal".to_string(),
            param_type: ir::ParamType::Real,
            flags: vec![],
            levels: Vec::new(),
        }],
        lookback: Some(ir::LookbackExpr::Literal(0)),
        display_shift: None,
        body: body.clone(),
        private_body: body,
        private_extra_params: vec![],
        private_param_init: vec![],
        has_explicit_private: false,
        opt_outs: vec![],
        stream_arm: None,
        header_comments: vec![],
        doc: None,
        streaming: false,
        alternates: vec![],
        resolved_stream_body: None,
    }
}

#[test]
fn c_backend_inlines_multi_statement_helper_with_temp_var() {
    // ta_true_range has 3 VarDecls + 2 Ifs + Return => multi-statement
    let func = make_func_with_helper_call(
        "ta_true_range",
        vec![
            ir::Expr::Var("high".to_string()),
            ir::Expr::Var("low".to_string()),
            ir::Expr::Var("prev".to_string()),
        ],
    );
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = make_helpers();

    let output = backends::c::generate(&func, &enums, registry, helpers);

    // Should NOT contain ta_true_range as a function call
    assert!(
        !output.contains("ta_true_range("),
        "ta_true_range should be inlined, not called: {output}"
    );
    // Should contain a temp var declaration
    assert!(
        output.contains("_true_range_"),
        "Should have a temp var like _true_range_0: {output}"
    );
    // Should contain the inlined body pattern (the if-statements)
    assert!(
        output.contains("if("),
        "Inlined body should contain if-statements: {output}"
    );
}

#[test]
fn c_backend_inlines_candlerange_switch() {
    // ta_candlerange emits a C preprocessor macro instead of expanded code
    let func = make_func_with_helper_call(
        "ta_candlerange",
        vec![
            ir::Expr::Var("BodyLong_rangeType".to_string()),
            ir::Expr::ArrayAccess("inOpen".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
            ir::Expr::ArrayAccess("inHigh".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
            ir::Expr::ArrayAccess("inLow".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
            ir::Expr::ArrayAccess("inClose".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
        ],
    );
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = make_helpers();

    let output = backends::c::generate(&func, &enums, registry, helpers);

    assert!(
        output.contains("TA_CANDLERANGE_OF(BodyLong_rangeType,i)"),
        "ta_candlerange should emit C macro: {output}"
    );
    assert!(
        output.contains("int BodyLong_rangeType = TA_Globals->candleSettings[TA_BodyLong].rangeType;")
            && !output.contains("BodyLong_factor"),
        "only the setting the range reads is unpacked: {output}"
    );
    // No expanded temporaries — the macro handles everything
    assert!(
        !output.contains("_candlerange_"),
        "Should NOT have temp var — macro replaces it: {output}"
    );
}

#[test]
fn inlining_counter_avoids_name_collisions() {
    // Call ta_candlerange twice in a FuncDef body — both emit macros with different settings
    let func = ir::FuncDef {
        name: "TEST".to_string(),
        group: "Test".to_string(),
        description: None,
        hint: None,
        flags: vec![],
        inputs: vec![ir::Input::new("inReal", ir::ParamType::Real)],
        optional_inputs: vec![],
        outputs: vec![ir::Output {
            name: "outReal".to_string(),
            param_type: ir::ParamType::Real,
            flags: vec![],
            levels: Vec::new(),
        }],
        lookback: Some(ir::LookbackExpr::Literal(0)),
        display_shift: None,
        body: vec![
            ir::Statement::VarDecl {
                var_type: ir::VarType::Real,
                name: "a".to_string(),
                init: None,
            },
            ir::Statement::VarDecl {
                var_type: ir::VarType::Real,
                name: "b".to_string(),
                init: None,
            },
            ir::Statement::Assign {
                target: ir::Expr::Var("a".to_string()),
                value: ir::Expr::FuncCall(
                    "ta_candlerange".to_string(),
                    vec![
                        ir::Expr::Var("BodyLong_rangeType".to_string()),
                        ir::Expr::ArrayAccess("inOpen".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
                        ir::Expr::ArrayAccess("inHigh".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
                        ir::Expr::ArrayAccess("inLow".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
                        ir::Expr::ArrayAccess("inClose".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
                    ],
                ),
                compound: false,
            },
            ir::Statement::Assign {
                target: ir::Expr::Var("b".to_string()),
                value: ir::Expr::FuncCall(
                    "ta_candlerange".to_string(),
                    vec![
                        ir::Expr::Var("BodyShort_rangeType".to_string()),
                        ir::Expr::ArrayAccess("inOpen".to_string(), Box::new(ir::Expr::BinOp(
                            Box::new(ir::Expr::Var("i".to_string())),
                            ir::BinOp::Sub,
                            Box::new(ir::Expr::IntLiteral(1)),
                        ))),
                        ir::Expr::ArrayAccess("inHigh".to_string(), Box::new(ir::Expr::BinOp(
                            Box::new(ir::Expr::Var("i".to_string())),
                            ir::BinOp::Sub,
                            Box::new(ir::Expr::IntLiteral(1)),
                        ))),
                        ir::Expr::ArrayAccess("inLow".to_string(), Box::new(ir::Expr::BinOp(
                            Box::new(ir::Expr::Var("i".to_string())),
                            ir::BinOp::Sub,
                            Box::new(ir::Expr::IntLiteral(1)),
                        ))),
                        ir::Expr::ArrayAccess("inClose".to_string(), Box::new(ir::Expr::BinOp(
                            Box::new(ir::Expr::Var("i".to_string())),
                            ir::BinOp::Sub,
                            Box::new(ir::Expr::IntLiteral(1)),
                        ))),
                    ],
                ),
                compound: false,
            },
        ],
        private_body: vec![],
        private_extra_params: vec![],
        private_param_init: vec![],
        has_explicit_private: false,
        opt_outs: vec![],
        stream_arm: None,
        header_comments: vec![],
        doc: None,
        streaming: false,
        alternates: vec![],
        resolved_stream_body: None,
    };
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = make_helpers();

    let output = backends::c::generate(&func, &enums, registry, helpers);

    // Both calls should emit C macros with different settings
    assert!(
        output.contains("TA_CANDLERANGE_OF(BodyLong_rangeType,i)"),
        "First call should emit BodyLong macro: {output}"
    );
    assert!(
        output.contains("TA_CANDLERANGE_OF(BodyShort_rangeType,i - 1)"),
        "Second call should emit BodyShort macro with offset: {output}"
    );
    // No expanded temporaries
    assert!(
        !output.contains("_candlerange_"),
        "Should NOT have temp vars — macros replace them: {output}"
    );
}

#[test]
fn java_backend_inlines_multi_statement_helper() {
    let func = make_func_with_helper_call(
        "ta_true_range",
        vec![
            ir::Expr::Var("high".to_string()),
            ir::Expr::Var("low".to_string()),
            ir::Expr::Var("prev".to_string()),
        ],
    );
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = make_helpers();

    let output = backends::java::generate(&func, &enums, registry, helpers);

    assert!(
        !output.contains("ta_true_range("),
        "Java: ta_true_range should be inlined: {output}"
    );
    assert!(
        output.contains("_true_range_"),
        "Java: should have a temp var: {output}"
    );
}

#[test]
fn rust_backend_inlines_multi_statement_helper() {
    let func = make_func_with_helper_call(
        "ta_true_range",
        vec![
            ir::Expr::Var("high".to_string()),
            ir::Expr::Var("low".to_string()),
            ir::Expr::Var("prev".to_string()),
        ],
    );
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = make_helpers();

    let output = backends::rust_lang::generate(&func, &enums, registry, helpers);

    assert!(
        !output.contains("ta_true_range("),
        "Rust: ta_true_range should be inlined: {output}"
    );
    assert!(
        output.contains("_true_range_"),
        "Rust: should have a temp var: {output}"
    );
}

#[test]
fn nested_block_inlining_candleaverage_calls_candlerange() {
    // ta_candleaverage emits a C macro — the nested ta_candlerange call
    // is handled by the macro definition, not by the codegen.
    let func = make_func_with_helper_call(
        "ta_candleaverage",
        vec![
            ir::Expr::Var("BodyLong_rangeType".to_string()),
            ir::Expr::Var("BodyLong_avgPeriod".to_string()),
            ir::Expr::Var("BodyLong_factor".to_string()),
            ir::Expr::Var("periodTotal".to_string()),
            ir::Expr::ArrayAccess("inOpen".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
            ir::Expr::ArrayAccess("inHigh".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
            ir::Expr::ArrayAccess("inLow".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
            ir::Expr::ArrayAccess("inClose".to_string(), Box::new(ir::Expr::Var("i".to_string()))),
        ],
    );
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = make_helpers();

    let output = backends::c::generate(&func, &enums, registry, helpers);

    // Should emit a single C macro — no expanded temporaries
    assert!(
        output.contains("TA_CANDLEAVERAGE_OF(BodyLong_rangeType,BodyLong_avgPeriod,BodyLong_factor,periodTotal,i)"),
        "ta_candleaverage should emit C macro: {output}"
    );
    assert!(
        !output.contains("_candleaverage_"),
        "Should NOT have _candleaverage_ temp var: {output}"
    );
    assert!(
        !output.contains("_candlerange_"),
        "Should NOT have _candlerange_ temp var: {output}"
    );
}

// ---------------------------------------------------------------------------
// Candle settings unpacking tests (Task 11)
// ---------------------------------------------------------------------------

#[test]
fn c_backend_emits_candle_settings_unpacking() {
    let (func, enums) = load_indicator("cdl2crows");
    let registry = make_registry();
    let helpers = make_helpers();
    let c_out = backends::c::generate(&func, &enums, registry, helpers);

    // CDL2CROWS averages BodyLong, which reads all three properties.
    for (ty, prop) in [("int", "rangeType"), ("int", "avgPeriod"), ("double", "factor")] {
        let decl = format!("{ty} BodyLong_{prop} = TA_Globals->candleSettings[TA_BodyLong].{prop};");
        assert!(c_out.contains(&decl), "C output should unpack BodyLong_{prop}: {c_out}");
    }

    // Should NOT contain settings that aren't referenced
    assert!(
        !c_out.contains("ShadowLong_rangeType"),
        "C output should not unpack unreferenced ShadowLong"
    );
}

#[test]
fn rust_backend_emits_candle_settings_from_core() {
    let (func, enums) = load_indicator("cdl2crows");
    let registry = make_registry();
    let helpers = make_helpers();
    let rust_out = backends::rust_lang::generate(&func, &enums, registry, helpers);

    // Assert Rust output contains unpacking lines
    assert!(
        rust_out.contains("self.candle_settings.body_long.range_type"),
        "Rust output should unpack body_long.range_type: {rust_out}"
    );
    assert!(
        rust_out.contains("self.candle_settings.body_long.avg_period"),
        "Rust output should unpack body_long.avg_period"
    );
    assert!(
        rust_out.contains("self.candle_settings.body_long.factor"),
        "Rust output should unpack body_long.factor"
    );
}

#[test]
fn java_backend_emits_candle_settings() {
    let (func, enums) = load_indicator("cdl2crows");
    let registry = make_registry();
    let helpers = make_helpers();
    let java_out = backends::java::generate(&func, &enums, registry, helpers);

    // Assert Java output contains unpacking lines (canonical array/ordinal form)
    assert!(
        java_out.contains("this.candleSettings[CandleSettingType.BODY_LONG.ordinal()].rangeType"),
        "Java output should unpack BodyLong.rangeType: {java_out}"
    );
    assert!(
        java_out.contains("this.candleSettings[CandleSettingType.BODY_LONG.ordinal()].avgPeriod"),
        "Java output should unpack BodyLong.avgPeriod"
    );
    assert!(
        java_out.contains("this.candleSettings[CandleSettingType.BODY_LONG.ordinal()].factor"),
        "Java output should unpack BodyLong.factor"
    );
}

#[test]
fn ts_backend_emits_candle_settings_from_core() {
    let (func, enums) = load_indicator("cdl2crows");
    let ts_out = backends::ts::generate(&func, &enums, make_registry(), make_helpers());
    for field in ["rangeType", "avgPeriod", "factor"] {
        let needle = format!("core.candleSettings[CandleSettingType.BODY_LONG].{field};");
        assert!(ts_out.contains(&needle), "TS output should unpack `{needle}`: {ts_out}");
    }
    let lookback_end = ts_out.find("export function cdl2crowsImpl(").unwrap();
    assert!(
        ts_out[..lookback_end].contains("core.candleSettings[CandleSettingType.BODY_LONG]"),
        "the TS lookback reads the settings of its own core"
    );
}

#[test]
fn candle_settings_unpacking_in_lookback() {
    // cdl2crows lookback references BodyLong_avgPeriod
    let (func, enums) = load_indicator("cdl2crows");
    let registry = make_registry();
    let helpers = make_helpers();

    let c_out = backends::c::generate(&func, &enums, registry, helpers);
    let rust_out = backends::rust_lang::generate(&func, &enums, registry, helpers);
    let java_out = backends::java::generate(&func, &enums, registry, helpers);

    // The lookback body references BodyLong_avgPeriod, so unpacking should appear
    // in the lookback function output
    let c_lookback_end = c_out.find("TA_LIB_API TA_RetCode TA_CDL2CROWS(").unwrap();
    let c_lookback = &c_out[..c_lookback_end];
    assert!(
        c_lookback.contains("TA_Globals->candleSettings[TA_BodyLong]"),
        "C lookback should contain candle settings unpacking"
    );

    let rust_lookback_end = rust_out.find("pub fn cdl2crows(").unwrap();
    let rust_lookback = &rust_out[..rust_lookback_end];
    assert!(
        rust_lookback.contains("self.candle_settings.body_long"),
        "Rust lookback should contain candle settings unpacking"
    );

    let java_lookback_end = java_out.find("RetCode cdl2crowsImpl(").unwrap();
    let java_lookback = &java_out[..java_lookback_end];
    assert!(
        java_lookback.contains("this.candleSettings[CandleSettingType.BODY_LONG.ordinal()]"),
        "Java lookback should contain candle settings unpacking"
    );
}

#[test]
fn candle_settings_multiple_settings_in_kicking() {
    // cdlkicking uses both BodyLong and ShadowVeryShort
    let (func, enums) = load_indicator("cdlkicking");
    let registry = make_registry();
    let helpers = make_helpers();

    let c_out = backends::c::generate(&func, &enums, registry, helpers);
    assert!(
        c_out.contains("TA_Globals->candleSettings[TA_BodyLong]"),
        "C output should unpack BodyLong"
    );
    assert!(
        c_out.contains("TA_Globals->candleSettings[TA_ShadowVeryShort]"),
        "C output should unpack ShadowVeryShort"
    );

    let rust_out = backends::rust_lang::generate(&func, &enums, registry, helpers);
    assert!(
        rust_out.contains("self.candle_settings.body_long"),
        "Rust output should unpack body_long"
    );
    assert!(
        rust_out.contains("self.candle_settings.shadow_very_short"),
        "Rust output should unpack shadow_very_short"
    );

    let java_out = backends::java::generate(&func, &enums, registry, helpers);
    assert!(
        java_out.contains("this.candleSettings[CandleSettingType.BODY_LONG.ordinal()]"),
        "Java output should unpack BodyLong"
    );
    assert!(
        java_out.contains("this.candleSettings[CandleSettingType.SHADOW_VERY_SHORT.ordinal()]"),
        "Java output should unpack ShadowVeryShort"
    );
}

#[test]
fn non_candlestick_indicator_has_no_candle_unpacking() {
    let (func, enums) = load_indicator("sma");
    let registry = make_registry();
    let helpers = make_helpers();

    let c_out = backends::c::generate(&func, &enums, registry, helpers);
    assert!(
        !c_out.contains("candleSettings"),
        "SMA should not have candle settings unpacking"
    );

    let rust_out = backends::rust_lang::generate(&func, &enums, registry, helpers);
    assert!(
        !rust_out.contains("candle_settings"),
        "SMA should not have candle settings unpacking in Rust"
    );

    let java_out = backends::java::generate(&func, &enums, registry, helpers);
    assert!(
        !java_out.contains("candleSettings"),
        "SMA should not have candle settings unpacking in Java"
    );
}


#[test]
fn java_backend_hoisted_helper_declares_local_vars() {
    // Regression test: hoisted block helpers must declare their local variables.
    // ta_true_range has `double range = th - tl; double tmp = fabs(...);` which
    // become `double range_0 = ...;` and `double tmp_0 = ...;` after inlining.
    let func = make_func_with_helper_call(
        "ta_true_range",
        vec![
            ir::Expr::Var("high".to_string()),
            ir::Expr::Var("low".to_string()),
            ir::Expr::Var("prev".to_string()),
        ],
    );
    let enums = HashMap::new();
    let registry = make_registry();
    let helpers = make_helpers();

    let output = backends::java::generate(&func, &enums, registry, helpers);
    assert!(
        output.contains("double range_0"),
        "Should declare 'double range_0' for hoisted local: {output}"
    );
    assert!(
        output.contains("double tmp_0"),
        "Should declare 'double tmp_0' for hoisted local: {output}"
    );
}

// ---------------------------------------------------------------------------

/// Java carries the block scan's extremes as `long` keys in a twin body, and
/// the transcribed body hands a keyable range to it (#415). Exactly the block
/// scans get one, each twin selects with integer arithmetic alone, and the
/// transcribed body is otherwise untouched.
#[test]
fn java_renders_the_block_scan_with_a_keyed_twin() {
    let registry = common::make_registry();
    let helpers = common::make_helpers();
    // (name, selects per twin, key arrays per twin, the guard's scanned inputs, the lookback's arguments)
    let scans: [(&str, usize, usize, &[&str], &str); 9] = [
        ("donchian", 10, 4, &["inHigh", "inLow"], "optInTimePeriod"),
        ("max", 3, 2, &["inReal"], "optInTimePeriod"),
        ("midpoint", 6, 4, &["inReal"], "optInTimePeriod"),
        ("midprice", 6, 4, &["inHigh", "inLow"], "optInTimePeriod"),
        ("min", 3, 2, &["inReal"], "optInTimePeriod"),
        ("minmax", 6, 4, &["inReal"], "optInTimePeriod"),
        ("pso", 8, 4, &["inHigh", "inLow"], "optInFastK_Period, optInEMAPeriod"),
        (
            "stoch",
            6,
            4,
            &["inHigh", "inLow"],
            "optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType",
        ),
        ("willr", 6, 4, &["inHigh", "inLow"], "optInTimePeriod"),
    ];

    // An `if` whose first statement keeps an extreme.
    let branches = |text: &str| {
        let lines: Vec<&str> = text.lines().map(str::trim_start).collect();
        lines
            .windows(2)
            .filter(|w| {
                w[0].starts_with("if( ") && w[0].ends_with(") {") && (w[1].starts_with("lowest = ") || w[1].starts_with("highest = "))
            })
            .count()
    };

    let mut fired = Vec::new();
    for name in common::discover_indicators() {
        let (func, enums) = common::load_indicator(&name);
        if backends::java::generate(&func, &enums, registry, helpers).contains("KeyedImpl") {
            fired.push(name);
        }
    }
    fired.sort();
    let keyed: Vec<&str> = scans.map(|s| s.0).into_iter().filter(|n| common::swept(n)).collect();
    assert_eq!(fired, keyed, "the functions rendered with a keyed twin");

    for (name, selects, arrays, scanned, args) in scans {
        let (func, enums) = common::load_indicator(name);
        let java = backends::java::generate(&func, &enums, registry, helpers);
        let stream = java.find(" class ").unwrap_or_else(|| panic!("{name}: no stream section"));
        let (batch, stream) = java.split_at(stream);
        assert!(
            !stream.contains("KeyedImpl") && !stream.contains("doubleToRawLongBits") && !stream.contains("keyM"),
            "{name}: the stream tier must not be keyed"
        );

        let methods: Vec<&str> = batch.split("\n   RetCode ").skip(1).collect();
        let named = |n: &str| -> Vec<&str> {
            methods.iter().copied().filter(|m| m.starts_with(&format!("{n}( "))).collect()
        };
        let (guarded, twins) = (named(&format!("{name}Impl")), named(&format!("{name}KeyedImpl")));
        assert_eq!((guarded.len(), twins.len()), (2, 2), "{name}: one twin per precision");

        // The first-bar seed's warm-up scans from bar 0.
        let first_bar = if matches!(name, "pso" | "stoch") { "this.emaVariation == EMAVariation.FIRST_BAR_SEED ? 0 : " } else { "" };
        let from = format!("{first_bar}startIdx - {name}Lookback({args}), endIdx)");
        let guard = format!(
            "      if( {} ) {{\n         return {name}KeyedImpl(startIdx, endIdx, ",
            scanned.iter().map(|i| format!("keyable({i}, {from}")).collect::<Vec<_>>().join(" && ")
        );
        for body in guarded {
            let at = body.find(&guard).unwrap_or_else(|| panic!("{name}: no guard `{guard}` in {body}"));
            let alloc = body.find("new double[").unwrap_or_else(|| panic!("{name}: no scratch array"));
            assert!(at < alloc, "{name}: the guard must precede the first allocation");
            let code = body.lines().filter(|l| !l.trim_start().starts_with(['*', '/']));
            let keyed = code.filter(|l| l.contains("key") || l.contains("Keyed") || l.contains("long")).count();
            assert_eq!(keyed, 2, "{name}: only the guard's two lines may mention a key: {body}");
            assert_eq!(
                branches(body),
                selects,
                "{name}: the transcribed body must keep its compare-and-keep branches: {body}"
            );
        }
        for (twin, read) in twins.iter().zip(["Double.doubleToRawLongBits(in", "Double.doubleToRawLongBits((double)in"]) {
            assert_eq!(
                twin.matches("keyMin(").count() + twin.matches("keyMax(").count(),
                selects,
                "{name}: every select of the twin is a key select: {twin}"
            );
            assert_eq!(twin.matches("new long[").count(), arrays, "{name}: key arrays: {twin}");
            assert!(twin.contains(read), "{name}: the twin must read `{read}`: {twin}");
            // PSO smooths what it scans: its twin keeps the EMA's fma. STOCH's
            // K series is a double array its MA sub-calls read.
            let banned: &[&str] = if name == "pso" {
                &["new double[", "Math.min(", "Math.max(", "keyable("]
            } else if name == "stoch" {
                &["Math.min(", "Math.max(", "Math.fma(", "keyable("]
            } else {
                &["new double[", "Math.min(", "Math.max(", "Math.fma(", "keyable("]
            };
            for banned in banned {
                assert!(!twin.contains(banned), "{name}: the twin must not contain `{banned}`: {twin}");
            }
            assert_eq!(branches(twin), 0, "{name}: the twin must not branch on an extreme: {twin}");
            assert!(
                !twin.contains("OUT_OF_RANGE_START_INDEX"),
                "{name}: the twin's caller has validated: {twin}"
            );
        }
    }
}

/// `TA_UNLIKELY(c)` changes no value, so only the emitted text shows it reached each backend.
#[test]
fn unlikely_condition_renders_per_backend() {
    let src = r#"
int sma_lookback( int optInTimePeriod )
{
   return optInTimePeriod - 1;
}

TA_RetCode sma( int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[] )
{
   double total;
   int run;
   int i;
   total = 0.0;
   run = 0;
   for( i = startIdx; i <= endIdx; i++ )
   {
      total += inReal[i];
      run += fabs(inReal[i]) <= 0.0 ? 1 : 0;
      if( TA_UNLIKELY(run >= optInTimePeriod) )
         total = 0.0;
      if( TA_UNLIKELY(total > 1.0e9) )
         outReal[i - startIdx] = 0.0;
      else
         outReal[i - startIdx] = total;
   }
   *outBegIdx = startIdx;
   *outNBElement = endIdx - startIdx + 1;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("sma", src);
    let out = generate_all(&func, &enums);

    assert!(
        out.c.contains("if( TA_UNLIKELY(run >= optInTimePeriod) )"),
        "C must keep the hint:\n{}",
        out.c
    );
    for cond in ["if run >= ", "if total > "] {
        let rust_if = out.rust.find(cond).unwrap_or_else(|| panic!("Rust renders `{cond}` as an if:\n{}", out.rust));
        assert!(
            out.rust[rust_if..].lines().nth(1).is_some_and(|l| l.trim() == "unlikely_arm();"),
            "Rust must open the rare arm of `{cond}` with unlikely_arm():\n{}",
            out.rust
        );
    }
}

/// A float re-assigned under a test on itself at function scope opens its arm
/// with guard_arm!(); a clamp there (literals compared by value), a compound
/// update, or the same guard in a loop, does not. Either
/// way round changes no value.
#[test]
fn function_scope_float_guard_stays_a_branch() {
    let src = r#"
int sma_lookback( int optInTimePeriod )
{
   return optInTimePeriod - 1;
}

TA_RetCode sma( int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[] )
{
   double k, beta, top, total;
   int i;
   beta = ((double)(optInTimePeriod - 1)) / ((double)(optInTimePeriod + 1));
   k = 1.0 - beta;
   if( beta < 0.5 ) beta = 1.0 - k;
   top = inReal[startIdx];
   if( top > 1.0 ) top = 1.0;
   if( top < 0 ) top = 0.0;
   if( k < 0.25 ) k += beta;
   total = top;
   for( i = startIdx; i <= endIdx; i++ )
   {
      total = beta * total + k * inReal[i];
      if( total < 0.25 ) total = 1.0 - k;
      outReal[i - startIdx] = total;
   }
   *outBegIdx = startIdx;
   *outNBElement = endIdx - startIdx + 1;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("sma", src);
    let rust = generate_all(&func, &enums).rust;
    let at = |cond: &str| rust.find(cond).unwrap_or_else(|| panic!("Rust renders `{cond}`:\n{rust}"));
    for (cond, guard) in [
        ("if beta < 0.5 {", true),
        ("if top > 1.0 {", false),
        ("if top < 0", false),
        ("if k < 0.25 {", false),
        ("if total < 0.25 {", false),
    ] {
        let opens = rust[at(cond)..].lines().nth(1).map(str::trim);
        assert_eq!(opens == Some("guard_arm!();"), guard, "`{cond}` guard_arm!() expected {guard}:\n{rust}");
        assert_ne!(opens, Some("unlikely_arm();"), "`{cond}` is no TA_UNLIKELY arm:\n{rust}");
    }
}

/// A coefficient assigned once, unconditionally, from an add, subtract or doubling, then
/// multiplied into a value on a later loop's recurrence, passes through memory:
/// `TA_RELOAD` in C, `reload!` in Rust. Never inside a loop or a stream step,
/// and not for an integer, a compile-time constant (`cb` from `ck = 0.25`), a
/// negation, a product off the chain, or a variable with a second writer
/// outside loops, its declaration included (the EMA family's period-2 fixup).
/// Either way round changes no value.
#[test]
fn recurrence_coefficient_from_an_add_is_reloaded() {
    let src = r#"
int sma_lookback( int optInTimePeriod )
{
   return optInTimePeriod - 1;
}

TA_RetCode sma( int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[] )
{
   double om, a1, a2, ng, kk, nk, cc, kin, lit, ck, cb, t, y, y1, y2, e1;
   double dz = 1.0 / (double)(optInTimePeriod + 2);
   double bq = 0.0;
   int i, n, m;
   om = 1.0 / (double)(optInTimePeriod + 1);
   a1 = 2.0 * om;
   a2 = -om;
   ng = -(om * om);
   kk = 1.0 - om;
   nk = om;
   if( optInTimePeriod > 3 )
      nk = om - 0.25;
   if( optInTimePeriod > 4 )
      dz = om - 0.125;
   cc = om + 1.0;
   ck = 0.25;
   if( optInTimePeriod > 5 )
      bq = om - 0.375;
   cb = 1.0 - ck;
   kin = om + 0.5;
   n = optInTimePeriod - 1;
   lit = 1.0 - 0.5;
   m = 1;
   y1 = inReal[startIdx];
   y2 = y1;
   e1 = y1;
   for( i = startIdx; i <= endIdx; i++ )
   {
      t = cc * inReal[i];
      y = a1 * y1 + (a2 * y2 + nk * y2 + ng * y1 + dz * y2 + cb * y1 + bq * y1 + kin * inReal[i]);
      y2 = y1;
      y1 = y;
      e1 = om * inReal[i] + kk * e1 * lit;
      m = m * n;
      outReal[i - startIdx] = y + e1 + t + (double)m;
   }
   for( i = startIdx; i <= endIdx; i++ )
   {
      kk = 1.0 - om;
      outReal[i - startIdx] = kk * outReal[i - startIdx];
   }
   *outBegIdx = startIdx;
   *outNBElement = endIdx - startIdx + 1;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("sma", src);
    let out = generate_all(&func, &enums);
    for (lang, text, wrap) in [("C", &out.c, "TA_RELOAD("), ("Rust", &out.rust, "reload!(")] {
        let assigns = |name: &str| -> Vec<&str> {
            text.lines().map(str::trim).filter(|l| l.strip_prefix(name).is_some_and(|r| r.starts_with(" = "))).collect()
        };
        let wrapped = |name: &str| assigns(name).iter().any(|l| l[name.len() + 3..].starts_with(wrap));
        for name in ["a1", "kk"] {
            assert!(wrapped(name), "{lang}: `{name}` must be reloaded:\n{text}");
        }
        for name in ["a2", "ng", "nk", "dz", "bq", "cb", "cc", "kin", "n", "lit", "om", "y1"] {
            assert!(!wrapped(name), "{lang}: `{name}` must stay plain:\n{text}");
        }
        assert!(
            assigns("kk").iter().any(|l| !l.contains(wrap)),
            "{lang}: the in-loop `kk` must stay plain:\n{text}"
        );
    }
}

/// A divide a later loop only reads goes through `settled!`, in the Rust batch body
/// alone; not one the loop recomputes, one no loop reads, one with a second writer, a
/// compile-time constant or a coefficient without a divide. No value or native instruction shows the difference.
#[test]
fn a_divide_a_later_loop_reads_is_settled() {
    let src = r#"
int sma_lookback( int optInTimePeriod )
{
   return optInTimePeriod - 1;
}

TA_RetCode sma( int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[] )
{
   double k, twice, moved, seed, lit, fixed;
   int i;
   k = 2.0 / (double)(optInTimePeriod + 1);
   twice = 2.0 * k;
   moved = 1.0 / (double)(optInTimePeriod + 2);
   seed = inReal[startIdx] / (double)(optInTimePeriod + 3);
   lit = 1.0 / 3.0;
   fixed = 1.0 / (double)(optInTimePeriod + 5);
   if( fixed < 0.125 )
      fixed = 1.0 - k;
   outReal[0] = seed;
   for( i = startIdx; i <= endIdx; i++ )
   {
      outReal[i - startIdx] = k * inReal[i] + twice * moved + lit * fixed;
      moved = inReal[i] / (double)(optInTimePeriod + 4);
   }
   *outBegIdx = startIdx;
   *outNBElement = endIdx - startIdx + 1;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("sma", src);
    let rust = generate_all(&func, &enums).rust;
    let wrapped: Vec<&str> = rust.lines().map(str::trim).filter(|l| l.contains("settled!(")).collect();
    assert!(!wrapped.is_empty() && wrapped.iter().all(|l| l.starts_with("k = settled!(2.0 / ")), "{wrapped:?}\n{rust}");

    let (func, enums) = load_indicator("tema");
    let rust = generate_all(&func, &enums).rust;
    let open = rust.find("fn tema_open_impl_scalar(").expect("TEMA's Open");
    let batch = rust.find("fn tema_open_impl(").expect("TEMA's Open dispatcher");
    assert!(rust[..batch].contains("emaBeta = settled!("), "TEMA's batch:\n{rust}");
    assert!(rust[open..].contains("emaBeta = ") && !rust[open..].contains("settled!("), "TEMA's Open:\n{rust}");
}

/// A stream's Open transcribes the batch body, so its coefficient is reloaded too;
/// the per-bar step has no loop to hoist it out of and never is.
#[test]
fn stream_step_has_no_reloaded_coefficient() {
    let (func, enums) = load_indicator("swak_hp");
    let out = generate_all(&func, &enums);
    let c_fn = |sig: &str| {
        let at = out.c.find(sig).unwrap_or_else(|| panic!("C renders `{sig}`:\n{}", out.c));
        let body = &out.c[at..];
        body[..body.find("\n}\n").expect("function closes")].to_string()
    };
    assert!(c_fn("TA_SWAK_HP_OpenImpl(").contains("a1 = TA_RELOAD(1.0 - a1p);"), "C Open:\n{}", out.c);
    for sig in ["TA_SWAK_HP_StepImpl(", "TA_RetCode TA_SWAK_HP_Update(", "TA_RetCode TA_SWAK_HP_Peek("] {
        assert!(!c_fn(sig).contains("TA_RELOAD("), "C `{sig}` must stay plain:\n{}", out.c);
    }
    let rust_fn = |sig: &str| {
        let at = out.rust.find(sig).unwrap_or_else(|| panic!("Rust renders `{sig}`:\n{}", out.rust));
        let body = &out.rust[at..];
        body[..body.find("\n    }\n").expect("method closes")].to_string()
    };
    assert!(
        rust_fn("fn swak_hp_open_impl_scalar(").contains("a1 = reload!(1.0 - a1p);"),
        "Rust Open:\n{}",
        out.rust
    );
    for sig in ["fn swak_hp_step_impl(", "pub fn update(", "pub fn peek("] {
        assert!(!rust_fn(sig).contains("reload!("), "Rust `{sig}` must stay plain:\n{}", out.rust);
    }
}

/// A hint keeps its own `if` a branch and must leave every other select on the
/// same name alone: a lost `c_max` or `MaxGt` changes no value.
#[test]
fn unlikely_extreme_leaves_other_sites_selected() {
    let src = r#"
int sma_lookback( int optInTimePeriod )
{
   return optInTimePeriod - 1;
}

TA_RetCode sma( int startIdx, int endIdx,
   const double inReal[],
   int optInTimePeriod,
   int *outBegIdx, int *outNBElement,
   double outReal[] )
{
   double highest;
   double tmp;
   int i;
   highest = inReal[startIdx];
   for( i = startIdx; i <= endIdx; i++ )
   {
      tmp = inReal[i];
      if( TA_UNLIKELY(tmp > highest) )
         highest = tmp;
      outReal[i - startIdx] = highest;
   }
   for( i = startIdx; i <= endIdx; i++ )
   {
      tmp = inReal[i];
      if( tmp > highest )
         highest = tmp;
      outReal[i - startIdx] = highest;
   }
   *outBegIdx = startIdx;
   *outNBElement = endIdx - startIdx + 1;
   return TA_SUCCESS;
}
"#;
    let (func, enums) = load_indicator_with_source("sma", src);
    let rust = generate_all(&func, &enums).rust;
    let csharp =
        backends::csharp::generate(&func, &enums, make_registry(), &HelperRegistry::empty());
    assert!(rust.contains("c_max("), "Rust must keep the unhinted max:\n{rust}");
    assert!(csharp.contains("MaxGt("), "C# must keep the unhinted max:\n{csharp}");
}

/// `count` sites in one C body: `(adds, ifs)`, where an add is
/// `count += (..) ? 1 : 0;` and an if is `if( .. )` / `{` / `count += 1;`.
fn count_sites(body: &str) -> (usize, usize) {
    let lines: Vec<&str> = body.lines().map(str::trim).collect();
    let adds = lines.iter().filter(|l| l.starts_with("count += (") && l.ends_with(") ? 1 : 0;")).count();
    let ifs = lines
        .windows(3)
        .filter(|w| w[0].starts_with("if(") && w[1] == "{" && w[2] == "count += 1;")
        .count();
    (adds, ifs)
}

/// Every PERCENTRANK output keeps its bits whichever form a frame takes, so only
/// this sees a frame flip: the C step and peek count by adding (a branch there
/// mispredicts on an unordered series), and batch and the Open replay keep the
/// `if`, which gcc vectorises into the shorter loop: the add form is the slower
/// vector loop there.
#[test]
fn c_percentrank_counts_by_adding_in_step_and_peek_only() {
    let (func, enums) = load_indicator("percentrank");
    let c = backends::c::generate(&func, &enums, make_registry(), make_helpers());
    let body = |needle: &str| {
        crate::peek_suite::body_of(&c, needle).unwrap_or_else(|| panic!("no `{needle}` in PERCENTRANK's C"))
    };
    for needle in ["TA_PERCENTRANK_StepImpl(", "TA_PERCENTRANK_Peek("] {
        assert_eq!(count_sites(&body(needle)), (1, 0), "{needle} must count by adding:\n{}", body(needle));
    }
    for needle in ["TA_RetCode TA_PERCENTRANK(", "TA_RetCode TA_S_PERCENTRANK(", "TA_PERCENTRANK_OpenBody("] {
        assert_eq!(count_sites(&body(needle)), (0, 1), "{needle} must keep the `if`:\n{}", body(needle));
    }
}

/// A TypeScript loop over windows: its body, the window starts declared for
/// it, and its passes per trip: one for a rolled loop and for an unrolled
/// loop's tail, which follows its group and reads the group's starts.
struct TsWindowed {
    pass: Vec<String>,
    starts: Vec<String>,
    width: usize,
    tail: bool,
}

fn ts_windowed_loops(ts: &str) -> Vec<TsWindowed> {
    let rolled = regex::Regex::new(r"^(\s*)for \(let _wk = 0; _wk < _wn; _wk\+\+\) \{$").unwrap();
    let group = regex::Regex::new(r"^(\s*)for \(let _wk = 0; _wk < \(_wn & ~(\d+)\); _wk = \(_wk \+ (\d+)\) \| 0\) \{$").unwrap();
    let tail = regex::Regex::new(r"^(\s*)for \(let _wk = _wn & ~(\d+); _wk < _wn; _wk = \(_wk \+ 1\) \| 0\) \{$").unwrap();
    let start = regex::Regex::new(r"^\s*const (_w\w+) = .+;$").unwrap();
    let lines: Vec<&str> = ts.lines().collect();
    let starts_above = |h: usize| -> Vec<String> {
        let starts: Vec<String> = lines[..h].iter().rev().map_while(|l| start.captures(l)).map(|c| c[1].to_string()).filter(|w| w != "_wn").collect();
        assert!(lines[h - 1 - starts.len()].trim_start().starts_with("const _wn = "), "a loop over windows must take its trip first:\n{ts}");
        starts
    };
    let mut out: Vec<TsWindowed> = Vec::new();
    for (h, line) in lines.iter().enumerate() {
        let (c, width, is_tail, starts) = if let Some(c) = rolled.captures(line) {
            (c, 1, false, starts_above(h))
        } else if let Some(c) = group.captures(line) {
            let w: usize = c[3].parse().unwrap();
            assert_eq!(c[2].parse::<usize>().unwrap() + 1, w, "a group loop must stop where its passes no longer fit:\n{line}");
            (c, w, false, starts_above(h))
        } else if let Some(c) = tail.captures(line) {
            let g = out.last().filter(|g| g.width > 1 && !g.tail).unwrap_or_else(|| panic!("a tail loop without its group:\n{ts}"));
            assert_eq!(c[2].parse::<usize>().unwrap() + 1, g.width, "the tail must start where its group stopped:\n{line}");
            assert_eq!(lines[h - 1], format!("{}}}", &c[1]), "the tail must follow its group at once:\n{ts}");
            let starts = g.starts.clone();
            (c, 1, true, starts)
        } else {
            continue;
        };
        let end = h + lines[h..].iter().position(|l| *l == format!("{}}}", &c[1])).expect("the loop closes");
        out.push(TsWindowed { pass: lines[h + 1..end].iter().map(|l| (*l).to_string()).collect(), starts, width, tail: is_tail });
    }
    out
}

/// `line` with each window access's offset past `_wk` mapped through `f`,
/// written `+ c` even where `c` is 0.
fn ts_lane_offsets(line: &str, f: impl Fn(usize) -> usize) -> String {
    let lane = regex::Regex::new(r"\((_w\w+) \+ _wk(?: \+ (\d+))?\) \| 0").unwrap();
    lane.replace_all(line, |m: &regex::Captures| format!("({} + _wk + {}) | 0", &m[1], f(m.get(2).map_or(0, |c| c.as_str().parse().unwrap())))).into_owned()
}

/// TypeScript runs a lockstep batch loop of plain assignments on one counter,
/// each cursor's start held in a constant (ADD, MOM); a loop with a branch
/// (TRANGE) or a single cursor (STDDEV's root pass) keeps its form. A pass
/// with no call V8 keeps a call runs four times per trip, each access
/// `(start + _wk + c) | 0`, then a tail runs the rest. Each copy, and the
/// tail, must be copy 0 moved by its offset: a dropped statement in one copy
/// changes values only on the bars that copy runs.
#[test]
fn typescript_lockstep_loops_run_one_counter() {
    let (registry, helpers) = (make_registry(), make_helpers());
    let step = regex::Regex::new(r"^\s*\w+(\+\+|--| \+= \d+| -= \d+);$").unwrap();
    let access = regex::Regex::new(r"(\w+)\[([^\]]*)\]").unwrap();
    let lane = regex::Regex::new(r"^\((_w\w+) \+ _wk(?: \+ (\d+))?\) \| 0$").unwrap();
    let module = |name: &str| {
        let (func, enums) = load_indicator(name);
        backends::ts::generate(&func, &enums, registry, helpers)
    };
    if !common::sweep_filtered() {
        for (name, unrolled) in [("add", 1), ("mom", 1), ("trange", 0), ("stddev", 0)] {
            let ts = module(name);
            let loops = ts_windowed_loops(&ts);
            assert_eq!(loops.iter().filter(|l| !l.tail).count(), unrolled, "{name}:\n{ts}");
            assert!(loops.iter().all(|l| l.width == 4 || l.tail), "{name}: four passes per trip:\n{ts}");
        }
    }
    let mut unrolled = 0usize;
    for name in discover_indicators() {
        let ts = module(&name);
        let loops = ts_windowed_loops(&ts);
        for (i, l) in loops.iter().enumerate() {
            if l.width == 1 && !l.tail {
                continue;
            }
            assert!(!l.pass.iter().any(|x| step.is_match(x)), "{name}: an index steps inside an unrolled loop:\n{ts}");
            let lanes = |copy: &[String]| -> Vec<(String, usize)> {
                let mut found = Vec::new();
                for x in copy {
                    for a in access.captures_iter(x) {
                        let m = lane.captures(&a[2]).unwrap_or_else(|| panic!("{name}: `{}` in an unrolled loop is not its window plus the counter:\n{ts}", &a[0]));
                        assert!(l.starts.iter().any(|w| *w == m[1]), "{name}: `{}` reads a window the loop does not start:\n{ts}", &a[0]);
                        let c = m.get(2).map_or(0, |c| c.as_str().parse().unwrap());
                        assert!(c < l.width, "{name}: `{}` reaches past the {} passes the test leaves room for:\n{ts}", &a[0], l.width);
                        found.push((m[1].to_string(), c));
                    }
                }
                found
            };
            if l.tail {
                lanes(&l.pass);
                continue;
            }
            let code = cs_pass_code(&l.pass);
            assert_eq!(code.len() % l.width, 0, "{name}: an unrolled loop whose copies differ in length:\n{ts}");
            let copies: Vec<&[String]> = code.chunks(code.len() / l.width).collect();
            let first = lanes(copies[0]);
            assert!(!first.is_empty() && first.iter().all(|(_, c)| *c == 0), "{name}: copy 0 of an unrolled pass is not at the counter:\n{ts}");
            let base: Vec<String> = copies[0].iter().map(|x| ts_lane_offsets(x, |c| c)).collect();
            for (e, copy) in copies.iter().enumerate() {
                let got = lanes(copy);
                assert_eq!(got.len(), first.len(), "{name}: copy {e} makes another number of accesses than copy 0:\n{ts}");
                for ((w, c), (w0, c0)) in got.iter().zip(&first) {
                    assert!(w == w0 && *c == c0 + e, "{name}: copy {e} reads `{w}` at {c}, where copy 0 reads `{w0}` at {c0}:\n{ts}");
                }
                let rebased: Vec<String> = copy.iter().map(|x| ts_lane_offsets(x, |c| c - e)).collect();
                assert_eq!(rebased, base, "{name}: copy {e} of an unrolled pass is not copy 0:\n{ts}");
            }
            let tail = loops.get(i + 1).filter(|t| t.tail).unwrap_or_else(|| panic!("{name}: an unrolled loop without its tail:\n{ts}"));
            let tail_code: Vec<String> = cs_pass_code(&tail.pass).iter().map(|x| ts_lane_offsets(x, |c| c)).collect();
            assert_eq!(tail_code, base, "{name}: the tail of an unrolled loop is not its copy 0:\n{ts}");
        }
        let groups = loops.iter().filter(|l| l.width > 1).count();
        assert_eq!(groups, loops.iter().filter(|l| l.tail).count(), "{name}: an unrolled loop without its tail:\n{ts}");
        unrolled += groups;
    }
    assert!(common::sweep_filtered() || unrolled >= 25, "only {unrolled} TypeScript loops over windows are unrolled");
}
