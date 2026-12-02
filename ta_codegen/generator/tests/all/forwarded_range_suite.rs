//! A parameter a function forwards unchanged into a callee's lookback must not
//! accept a value that callee rejects. Otherwise the caller's lookback answers
//! -1 for parameters its own range accepts, and every entry point has to catch
//! that rejection after the range check, in every backend.

use crate::common;
use ta_codegen_lib::ir::{Expr, FuncDef, LookbackExpr, ParamType, Statement};
use ta_codegen_lib::streaming::{walk_expr, walk_stmt_exprs};

/// The caller's optional inputs an argument forwards unchanged: a bare name, or
/// either side of a `max`, which reaches each operand's value.
fn forwarded<'a>(arg: &'a Expr, caller: &FuncDef, out: &mut Vec<&'a str>) {
    match arg {
        Expr::Var(n) if caller.optional_inputs.iter().any(|p| &p.name == n) => out.push(n),
        Expr::FuncCall(f, args) if f == "max" => {
            for a in args {
                forwarded(a, caller, out);
            }
        }
        _ => {}
    }
}

fn statements(func: &FuncDef) -> Vec<&Statement> {
    let mut v: Vec<&Statement> = func.body.iter().collect();
    if let Some(LookbackExpr::Code(code)) = &func.lookback {
        v.extend(code.iter());
    }
    v
}

#[test]
fn a_forwarded_parameter_accepts_nothing_its_callee_rejects() {
    let mut checked = 0;
    let mut binding = 0;
    let mut violations = Vec::new();
    for name in common::all_indicators() {
        let (caller, _) = common::load_indicator(&name);
        let mut calls: Vec<(String, Vec<Expr>)> = Vec::new();
        for st in statements(&caller) {
            walk_stmt_exprs(st, &mut |e| {
                walk_expr(e, &mut |e| {
                    if let Expr::FuncCall(f, args) = e {
                        if let Some(callee) = f.strip_suffix("_lookback") {
                            calls.push((callee.to_string(), args.clone()));
                        }
                    }
                });
            });
        }
        for (callee_name, args) in calls {
            let Some((callee, _)) = common::try_load_indicator(&callee_name) else { continue };
            assert_eq!(
                args.len(),
                callee.optional_inputs.len(),
                "{name}: {callee_name}_lookback takes {} parameters",
                callee.optional_inputs.len()
            );
            for (arg, slot) in args.iter().zip(&callee.optional_inputs) {
                if slot.param_type != ParamType::Integer {
                    continue;
                }
                let Some((slot_min, slot_max)) = slot.range else { continue };
                let mut names = Vec::new();
                forwarded(arg, &caller, &mut names);
                for n in names {
                    let p = caller.optional_inputs.iter().find(|p| p.name == n).unwrap();
                    let Some((min, max)) = p.range else { continue };
                    checked += 1;
                    if min < slot_min {
                        violations.push(format!(
                            "{name}.{n} accepts down to {min}, forwarded to {callee_name}.{} which accepts down to {slot_min}",
                            slot.name
                        ));
                    }
                    if max > slot_max {
                        violations.push(format!(
                            "{name}.{n} accepts up to {max}, forwarded to {callee_name}.{} which accepts up to {slot_max}",
                            slot.name
                        ));
                    } else if max == slot_max && slot_max < 100_000.0 {
                        binding += 1;
                    }
                }
            }
        }
    }
    violations.sort();
    violations.dedup();
    assert!(violations.is_empty(), "{} forwarded parameter(s) outrange their callee:\n{}", violations.len(), violations.join("\n"));
    assert!(checked > 0, "no forwarded parameter was compared");
    assert!(binding > 0, "no forwarded parameter meets a callee cap below the default maximum");
}
