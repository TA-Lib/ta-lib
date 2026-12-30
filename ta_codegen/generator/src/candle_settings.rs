//! Detection and unpacking of candlestick settings variables.
//!
//! Candlestick indicators reference variables like `BodyLong_rangeType`,
//! `BodyLong_avgPeriod`, `BodyLong_factor`. This module scans statement bodies
//! to discover which settings are used and provides per-backend unpacking code.

use std::collections::BTreeSet;

use crate::ir::{Expr, Statement};

/// Known candlestick setting names, in `TA_CandleSettingType` order.
pub const CANDLE_SETTINGS: &[&str] = &[
    "BodyLong",
    "BodyVeryLong",
    "BodyShort",
    "BodyDoji",
    "ShadowLong",
    "ShadowVeryLong",
    "ShadowShort",
    "ShadowVeryShort",
    "Near",
    "Far",
    "Equal",
];

/// The three properties each candle setting can reference.
const CANDLE_PROPERTIES: &[&str] = &["rangeType", "avgPeriod", "factor"];

/// The settings `func` reads, in enum order. Derived from its source, never
/// declared: `ta_regtest` holds each against the lookback it moves.
pub fn settings_read(func: &crate::ir::FuncDef) -> Vec<&'static str> {
    let bodies = [&func.body, &func.private_body];
    let found: BTreeSet<String> = bodies
        .into_iter()
        .chain(func.alternates.iter().map(|a| &a.body))
        .flat_map(|b| detect_candle_settings(b))
        .collect();
    CANDLE_SETTINGS.iter().copied().filter(|s| found.contains(*s)).collect()
}

/// The `TA_CANDLE_FLG_*` bits of `settings` (`flag_sync` pins them to the header).
pub fn flag_bits<S: AsRef<str>>(settings: &[S]) -> u32 {
    settings.iter().fold(0, |bits, s| {
        let at = CANDLE_SETTINGS.iter().position(|c| *c == s.as_ref());
        bits | 1 << at.unwrap_or_else(|| panic!("`{}` is not a candle setting", s.as_ref()))
    })
}

/// `BodyLong` as `BODY_LONG`, the member name in C, Rust, Java and TypeScript.
pub fn flag_name(setting: &str) -> String {
    pascal_to_snake_case(setting).to_uppercase()
}

/// Whether `name` is a setting's `avgPeriod`, which every backend's setter keeps
/// non-negative.
pub fn is_avg_period(name: &str) -> bool {
    name.strip_suffix("_avgPeriod").is_some_and(|s| CANDLE_SETTINGS.contains(&s))
}

/// Whether `name` is one of a setting's properties, which every backend
/// declares at function scope.
pub fn is_setting_property(name: &str) -> bool {
    CANDLE_PROPERTIES.iter().any(|p| name.strip_suffix(p).and_then(|s| s.strip_suffix('_')).is_some_and(|s| CANDLE_SETTINGS.contains(&s)))
}

/// Scan a slice of statements and return the set of candle setting names referenced.
///
/// Walks all expressions recursively looking for `Expr::Var("BodyLong_rangeType")` etc.
/// Returns e.g. `{"BodyLong", "ShadowShort"}`.
pub fn detect_candle_settings(stmts: &[Statement]) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    for stmt in stmts {
        scan_statement(stmt, &mut found);
    }
    found
}

fn scan_statement(stmt: &Statement, found: &mut BTreeSet<String>) {
    match stmt {
        Statement::VarDecl { init, .. } => {
            if let Some(expr) = init {
                scan_expr(expr, found);
            }
        }
        Statement::Assign { target, value, .. } => {
            scan_expr(target, found);
            scan_expr(value, found);
        }
        Statement::While { condition, body }
        | Statement::DoWhile { condition, body } => {
            scan_expr(condition, found);
            for s in body {
                scan_statement(s, found);
            }
        }
        Statement::For { count, body, .. } => {
            scan_expr(count, found);
            for s in body {
                scan_statement(s, found);
            }
        }
        Statement::ForC {
            init,
            condition,
            update,
            body,
        } => {
            scan_statement(init, found);
            scan_expr(condition, found);
            scan_statement(update, found);
            for s in body {
                scan_statement(s, found);
            }
        }
        Statement::If {
            condition,
            then_body,
            else_body,
            ..
        } => {
            scan_expr(condition, found);
            for s in then_body {
                scan_statement(s, found);
            }
            for s in else_body {
                scan_statement(s, found);
            }
        }
        Statement::Return { value } => {
            if let Some(expr) = value {
                scan_expr(expr, found);
            }
        }
        Statement::Switch {
            expr,
            cases,
            default,
        } => {
            scan_expr(expr, found);
            for (_, case_body) in cases {
                for s in case_body {
                    scan_statement(s, found);
                }
            }
            for s in default {
                scan_statement(s, found);
            }
        }
        Statement::Block { body } => {
            for s in body {
                scan_statement(s, found);
            }
        }
        Statement::Expr(e) => {
            scan_expr(e, found);
        }
        Statement::UnrollHint { .. }
        | Statement::Break
        | Statement::Continue
        | Statement::CircBuf(_)
        | Statement::Comment(_) => {}
    }
}

fn scan_expr(expr: &Expr, found: &mut BTreeSet<String>) {
    match expr {
        Expr::Var(name) => {
            check_candle_var(name, found);
        }
        Expr::ArrayAccess(name, idx) => {
            check_candle_var(name, found);
            scan_expr(idx, found);
        }
        Expr::BinOp(left, _, right) => {
            scan_expr(left, found);
            scan_expr(right, found);
        }
        Expr::Cast(_, inner)
        | Expr::Not(inner)
        | Expr::Neg(inner)
        | Expr::BitwiseNot(inner)
        | Expr::AddressOf(inner)
        | Expr::PostIncrement(inner)
        | Expr::PostDecrement(inner)
        | Expr::PreIncrement(inner)
        | Expr::PreDecrement(inner) => {
            scan_expr(inner, found);
        }
        Expr::FuncCall(_, args) => {
            for arg in args {
                scan_expr(arg, found);
            }
        }
        Expr::Ternary(cond, then_expr, else_expr) => {
            scan_expr(cond, found);
            scan_expr(then_expr, found);
            scan_expr(else_expr, found);
        }
        Expr::Literal(_) | Expr::IntLiteral(_) | Expr::PointerDeref(_) => {}
    }
}

/// Check if a variable name matches `{SettingName}_{property}` and record the setting.
fn check_candle_var(name: &str, found: &mut BTreeSet<String>) {
    for setting in CANDLE_SETTINGS {
        for prop in CANDLE_PROPERTIES {
            let pattern = format!("{setting}_{prop}");
            if name == pattern {
                found.insert((*setting).to_string());
                return;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Per-backend unpacking code generation
// ---------------------------------------------------------------------------

/// Emit C unpacking lines for the given candle settings.
///
/// ```c
/// int BodyLong_rangeType = TA_Globals->candleSettings[TA_BodyLong].rangeType;
/// int BodyLong_avgPeriod = TA_Globals->candleSettings[TA_BodyLong].avgPeriod;
/// double BodyLong_factor = TA_Globals->candleSettings[TA_BodyLong].factor;
/// ```
pub fn emit_c_unpacking(settings: &BTreeSet<String>, indent: usize) -> String {
    let pad = " ".repeat(indent);
    let mut out = String::new();
    for setting in settings {
        out.push_str(&format!(
            "{pad}int {setting}_rangeType = TA_Globals->candleSettings[TA_{setting}].rangeType;\n"
        ));
        out.push_str(&format!(
            "{pad}int {setting}_avgPeriod = TA_Globals->candleSettings[TA_{setting}].avgPeriod;\n"
        ));
        out.push_str(&format!(
            "{pad}double {setting}_factor = TA_Globals->candleSettings[TA_{setting}].factor;\n"
        ));
    }
    out
}

/// Emit Rust unpacking lines for the given candle settings.
///
/// ```rust,ignore
/// let BodyLong_rangeType: i32 = self.candle_settings.body_long.range_type as i32;
/// ```
///
/// `range_type` is a `RangeType` enum in the crate, cast to the `i32` the
/// generated candle-range comparisons run on — the same shape as Java's
/// `.ordinal()` and C#'s `(int)` cast below.
pub fn emit_rust_unpacking(settings: &BTreeSet<String>, indent: usize) -> String {
    emit_rust_unpacking_from(settings, indent, &|setting| {
        format!("self.candle_settings.{}", pascal_to_snake_case(setting))
    })
}

/// `emit_rust_unpacking`, with the caller choosing where each `CandleSetting`
/// is read from.
///
/// The batch and `Open` tiers run on a `Core` receiver and read
/// `self.candle_settings.<snake>`. A streaming *step* has no `Core` — a handle
/// carries only the settings its own step reads (issue #274) — so it reads its
/// `cs_<snake>` parameter instead. Both spellings unpack into the identical
/// `<Setting>_rangeType` / `_avgPeriod` / `_factor` locals the transcribed
/// candle bodies are written against, so only the source moves.
pub fn emit_rust_unpacking_from(
    settings: &BTreeSet<String>,
    indent: usize,
    source: &dyn Fn(&str) -> String,
) -> String {
    let pad = " ".repeat(indent);
    let mut out = String::new();
    for setting in settings {
        let src = source(setting);
        out.push_str(&format!("{pad}let {setting}_rangeType: i32 = {src}.range_type as i32;\n"));
        out.push_str(&format!("{pad}let {setting}_avgPeriod: i32 = {src}.avg_period;\n"));
        out.push_str(&format!("{pad}let {setting}_factor: f64 = {src}.factor;\n"));
    }
    out
}

/// The object holding `setting`, as a method of `Core` reads it.
pub fn java_setting(setting: &str) -> String {
    format!("this.candleSettings[CandleSettingType.{}.ordinal()]", pascal_to_snake_case(setting).to_uppercase())
}

/// Emit Java unpacking lines for the given candle settings.
///
/// ```java
/// int BodyLong_rangeType = this.candleSettings[CandleSettingType.BODY_LONG.ordinal()].rangeType.ordinal();
/// int BodyLong_avgPeriod = this.candleSettings[CandleSettingType.BODY_LONG.ordinal()].avgPeriod;
/// double BodyLong_factor = this.candleSettings[CandleSettingType.BODY_LONG.ordinal()].factor;
/// ```
///
/// This is the canonical shipped-`Core.java` access form: `candleSettings` is a
/// `CandleSetting[]` indexed by `CandleSettingType` ordinals. `rangeType` is a
/// `RangeType` enum there, so it is read via `.ordinal()` into the `int` local the
/// candle ternaries compare against (`RealBody`=0, `HighLow`=1, `Shadows`=2). Shared
/// with the JSON-RPC Java server, whose `Core` mirrors this array + `RangeType` model.
///
/// Java keeps the reads nothing uses: HotSpot C2 inlines a lookback either way,
/// and without them it compiles the callers' bar loops differently, slower on
/// several candlesticks.
pub fn emit_java_unpacking(settings: &BTreeSet<String>, indent: usize) -> String {
    let pad = " ".repeat(indent);
    let mut out = String::new();
    for setting in settings {
        // The local keeps the C spelling; only the enum member is Java-cased.
        let object = java_setting(setting);
        out.push_str(&format!("{pad}int {setting}_rangeType = {object}.rangeType.ordinal();\n"));
        out.push_str(&format!("{pad}int {setting}_avgPeriod = {object}.avgPeriod;\n"));
        out.push_str(&format!("{pad}double {setting}_factor = {object}.factor;\n"));
    }
    out
}

/// Emit C# unpacking lines for the given candle settings.
///
/// ```csharp
/// int BodyLong_rangeType = (int)this._candleSettings[(int)CandleSettingType.BodyLong]._rangeType;
/// int BodyLong_avgPeriod = this._candleSettings[(int)CandleSettingType.BodyLong]._avgPeriod;
/// double BodyLong_factor = this._candleSettings[(int)CandleSettingType.BodyLong]._factor;
/// ```
///
/// The shipped-`Core.cs` access form: `_candleSettings` is a `CandleSetting[]`
/// indexed by `CandleSettingType` values (C# enums cast with `(int)`, there is
/// no `ordinal()`). `_rangeType` is a `RangeType` enum there, cast to the `int`
/// local the candle ternaries compare against (`RealBody`=0, `HighLow`=1,
/// `Shadows`=2) — the same values as the Java and C forms.
pub fn emit_csharp_unpacking(settings: &BTreeSet<String>, indent: usize) -> String {
    let pad = " ".repeat(indent);
    let mut out = String::new();
    for setting in settings {
        out.push_str(&format!(
            "{pad}int {setting}_rangeType = (int)this._candleSettings[(int)CandleSettingType.{setting}]._rangeType;\n"
        ));
        out.push_str(&format!(
            "{pad}int {setting}_avgPeriod = this._candleSettings[(int)CandleSettingType.{setting}]._avgPeriod;\n"
        ));
        out.push_str(&format!(
            "{pad}double {setting}_factor = this._candleSettings[(int)CandleSettingType.{setting}]._factor;\n"
        ));
    }
    out
}

/// Convert `PascalCase` to `snake_case`.
///
/// `"BodyLong"` -> `"body_long"`, `"ShadowVeryShort"` -> `"shadow_very_short"`
pub fn pascal_to_snake_case(s: &str) -> String {
    let mut result = String::new();
    for (i, ch) in s.chars().enumerate() {
        if ch.is_uppercase() && i > 0 {
            result.push('_');
        }
        result.push(ch.to_ascii_lowercase());
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pascal_to_snake_case_converts_correctly() {
        assert_eq!(pascal_to_snake_case("BodyLong"), "body_long");
        assert_eq!(pascal_to_snake_case("BodyVeryLong"), "body_very_long");
        assert_eq!(pascal_to_snake_case("ShadowVeryShort"), "shadow_very_short");
        assert_eq!(pascal_to_snake_case("Near"), "near");
        assert_eq!(pascal_to_snake_case("Equal"), "equal");
    }

    #[test]
    fn detect_finds_settings_in_var_refs() {
        let stmts = vec![
            Statement::Assign {
                target: Expr::Var("x".to_string()),
                value: Expr::Var("BodyLong_avgPeriod".to_string()),
                compound: false,
            },
            Statement::Assign {
                target: Expr::Var("y".to_string()),
                value: Expr::BinOp(
                    Box::new(Expr::Var("ShadowShort_rangeType".to_string())),
                    crate::ir::BinOp::Add,
                    Box::new(Expr::IntLiteral(1)),
                ),
                compound: false,
            },
        ];
        let found = detect_candle_settings(&stmts);
        assert!(found.contains("BodyLong"));
        assert!(found.contains("ShadowShort"));
        assert_eq!(found.len(), 2);
    }

    #[test]
    fn detect_finds_settings_in_func_call_args() {
        let stmts = vec![Statement::Assign {
            target: Expr::Var("x".to_string()),
            value: Expr::FuncCall(
                "ta_candlerange".to_string(),
                vec![
                    Expr::Var("BodyLong_rangeType".to_string()),
                    Expr::Var("a".to_string()),
                ],
            ),
            compound: false,
        }];
        let found = detect_candle_settings(&stmts);
        assert!(found.contains("BodyLong"));
        assert_eq!(found.len(), 1);
    }

    #[test]
    fn detect_returns_empty_for_non_candle_vars() {
        let stmts = vec![Statement::Assign {
            target: Expr::Var("x".to_string()),
            value: Expr::Var("periodTotal".to_string()),
            compound: false,
        }];
        let found = detect_candle_settings(&stmts);
        assert!(found.is_empty());
    }

    #[test]
    fn detect_recurses_into_nested_structures() {
        let stmts = vec![Statement::If {
            condition: Expr::Var("x".to_string()),
            then_body: vec![Statement::While {
                condition: Expr::Var("y".to_string()),
                body: vec![Statement::Assign {
                    target: Expr::Var("z".to_string()),
                    value: Expr::Var("Far_factor".to_string()),
                    compound: false,
                }],
            }],
            else_body: vec![Statement::Assign {
                target: Expr::Var("w".to_string()),
                value: Expr::Var("Equal_avgPeriod".to_string()),
                compound: false,
            }],
            cond_comments: vec![],
        }];
        let found = detect_candle_settings(&stmts);
        assert!(found.contains("Far"));
        assert!(found.contains("Equal"));
        assert_eq!(found.len(), 2);
    }

    #[test]
    fn c_unpacking_emits_correct_code() {
        let mut settings = BTreeSet::new();
        settings.insert("BodyLong".to_string());
        let code = emit_c_unpacking(&settings, 3);
        assert!(code.contains("int BodyLong_rangeType = TA_Globals->candleSettings[TA_BodyLong].rangeType;"));
        assert!(code.contains("int BodyLong_avgPeriod = TA_Globals->candleSettings[TA_BodyLong].avgPeriod;"));
        assert!(code.contains("double BodyLong_factor = TA_Globals->candleSettings[TA_BodyLong].factor;"));
    }

    #[test]
    fn rust_unpacking_emits_correct_code() {
        let mut settings = BTreeSet::new();
        settings.insert("BodyLong".to_string());
        let code = emit_rust_unpacking(&settings, 8);
        // The whole line, cast included: `range_type` is a `RangeType` enum, so
        // a substring stopping at the field name passes with the cast missing —
        // which would not compile.
        assert!(code.contains(
            "let BodyLong_rangeType: i32 = self.candle_settings.body_long.range_type as i32;"
        ));
        assert!(code.contains("self.candle_settings.body_long.avg_period"));
        assert!(code.contains("self.candle_settings.body_long.factor"));
    }

    #[test]
    fn java_unpacking_emits_correct_code() {
        let mut settings = BTreeSet::new();
        settings.insert("BodyLong".to_string());
        let code = emit_java_unpacking(&settings, 6);
        assert!(code.contains("this.candleSettings[CandleSettingType.BODY_LONG.ordinal()].rangeType.ordinal();"));
        assert!(code.contains("this.candleSettings[CandleSettingType.BODY_LONG.ordinal()].avgPeriod;"));
        assert!(code.contains("this.candleSettings[CandleSettingType.BODY_LONG.ordinal()].factor;"));
    }

    #[test]
    fn only_referenced_settings_emitted() {
        let mut settings = BTreeSet::new();
        settings.insert("ShadowVeryShort".to_string());
        let code = emit_c_unpacking(&settings, 3);
        assert!(code.contains("ShadowVeryShort_rangeType"));
        assert!(!code.contains("BodyLong"));
    }
}
