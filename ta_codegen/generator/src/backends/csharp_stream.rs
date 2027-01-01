//! Generates the C# streaming API section appended to each shipped
//! `Core_<NAME>.cs`. Like the other stream emitters it consumes the
//! backend-neutral [`crate::streaming`] layer (`StreamPlan`, `StreamModel`,
//! `build_transition`, the `NameMap` trait) and renders through the
//! [`super::csharp`] statement/expression walkers.
//!
//! # Pinned decisions
//!
//! - **The handle is a `public sealed class <Name>Stream` nested in
//!   `partial class Core`**, with a *sibling* nested
//!   `public readonly record struct <Name>Value` for multi-output functions.
//!   That type cannot itself be named `Value`: a nested type sharing a member's
//!   name is CS0102, and the member name is the one every language's
//!   documentation references.
//!
//! - **Every handle field and constructor is `internal`.** A sibling nested
//!   type cannot reach another's `private` members, and handles do call across
//!   each other (a copy constructor building another's copy, a step calling
//!   another's `Update`). One rule beats per-field analysis, and `internal` is
//!   invisible to consumers. It also stops `System.Text.Json` minting a
//!   half-built handle — the positive act C# needs where Java gets
//!   not-serializable for free.
//!
//! - **The step stays a method on `Core`, not on the handle.** Transcribed
//!   bodies read the unstable period as `this.UnstableCount((int)FuncUnstId.X, ..)`,
//!   which only compiles inside a `Core` instance method; passing the handle in
//!   measured indistinguishable from `this`.
//!
//! - **The `NameMap` prefixes are Java's, verbatim** (`sp.x`, `sp.cur_y`,
//!   `sp.ring_v_a`, ...). Load-bearing: [`super::fma::stream_base`] strips
//!   exactly `sp->`, `sp.` and `cur_` to decide integer-versus-float typing, so
//!   any other scheme needs `fma.rs` extended, and getting that wrong is a
//!   ~1 ULP cross-language divergence with nothing pointing at the cause.
//!
//! - **Double-only.** No `float` overload is emitted; the streaming contract is
//!   `double` in every language.
//!
//! # Emission rules that were measured, not preferred
//!
//! Recorded so that a later reader does not re-optimize on intuition:
//!
//! - `AggressiveInlining` on the steps of a function whose `Update` leaves for
//!   a period of 1, and `NoInlining` on a periodic event's cold half; no other
//!   `MethodImpl` attribute.
//! - `Update`/`Peek`/`Value` stay thin — no validation, no logging. That is
//!   what keeps them inlinable.
//! - No unsafe indexing (`MemoryMarshal.GetArrayDataReference` + `Unsafe.Add`
//!   measured a *regression*) and no array-hoisting pass (noise). Hoist only a
//!   *counted* loop bound, where it genuinely drops a check.
//! - No `[StructLayout]`: the CLR packs reference types itself under
//!   `LayoutKind.Auto`, and `Sequential` would disable that.
//! - Rings stay `double[]`/`int[]` fields. `Span<T>` cannot be a field (CS8345)
//!   and `Memory<T>` costs a span materialization per access.
//! - The copy constructor uses `new T[n]` + `Array.Copy`, never
//!   `(double[])x.Clone()` — 2.3x.
//! - Dispatch is a `switch` + cast, and *not* because virtual calls are slow —
//!   an interface call measured faster. The switch wins on cross-language
//!   parity and on not adding a type hierarchy across every handle.
use std::cell::Cell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt::Write;

use crate::candle_settings::detect_candle_settings;
use crate::helper_registry::{hoist_block_helpers, HelperRegistry};
use crate::ir::{CircBuf, DocDef, EnumDef, Expr, FuncDef, OptInput, ParamType, Statement, VarType};
use crate::registry::Registry;
use crate::streaming::periodic::{self, EventFrame};
use crate::streaming::{self, StreamModel, StreamPlan};

use super::common::{pascal_words, CANDLE_FNS};
use super::{countdown, handle_layout, handle_trim};
use super::csharp::{
    cs_series_in, cs_series_out, cs_type_str, emit_opt_param_validation, opt_param_type_str,
    render_csharp_switch_label, render_expr, render_hoisted_blocks, render_statement_ctx,
    CsRenderCtx,
};
use super::fma::{self, FmaVarSets};
use super::java::{
    build_matype_map, circbuf_arrays, collect_address_of_vars, collect_double_address_of_vars,
    collect_matype_vars, is_boolean_expr,
};

/// Marker heading the generated stream section (tests slice on it; mirrors the
/// C, Rust and Java emitters).
pub const SECTION_MARKER: &str = "/**** Streaming API *****/";

/// Whether a C# stream section is emitted for this function.
///
/// Resolves `PRAGMA TA_ALT` here rather than at the caller, exactly as the Rust
/// and Java twins do: where an `_ALT<n>` body claims the STREAM tier, analyzing
/// `func.body` would silently analyze the wrong body.
pub fn emits_stream(func: &FuncDef, lookup: &dyn streaming::CalleeLookup) -> bool {
    if !func.streaming {
        return false;
    }
    streaming::validate_streamable(&func.resolved_for(crate::ir::Lang::CSharp), lookup).is_ok()
}

/// The YAML `name:` for this function (`SMA`, `MA`, `CDL2CROWS`). Every C#
/// identifier folds from it through `pascal_words`, matching `Lang::CSharp` in
/// `registry.rs`.
fn base_name(func: &FuncDef) -> String {
    func.name.clone()
}

/// Public handle class name, nested in `Core`: `SmaStream` — PascalCase with
/// the acronym single-capitalized, no length exception (issue #278).
pub fn stream_class_name(func: &FuncDef) -> String {
    format!("{}Stream", pascal_words(&func.name))
}

/// Multi-output value type name, a *sibling* nested type: `BbandsValue`.
///
/// C#-only concern: a nested type named `Value` alongside the `Value` member
/// every other language exposes is CS0102, so the type carries the function
/// prefix and the member keeps the documented name.
pub fn value_type_name(func: &FuncDef) -> String {
    format!("{}Value", pascal_words(&func.name))
}

/// The `<Name>Value` member name for an output: `outSlowK` → `SlowK`,
/// `outMACDSignal` → `MACDSignal`, `outMinIdx` → `MinIdx`.
///
/// Unlike Java's `value_field_name` this does *not* lowercase the leading caps
/// run — C# members are PascalCase, so stripping `out` is the whole
/// transformation. Every one of the corpus's distinct output names is already a
/// valid PascalCase identifier after the strip.
pub(crate) fn value_member_name(out_name: &str) -> String {
    let stripped = out_name.strip_prefix("out").unwrap_or(out_name);
    if stripped.is_empty() {
        out_name.to_string()
    } else {
        stripped.to_string()
    }
}

/// Whether an output is integer-typed (`outInteger`, `outMinIdx`).
fn out_is_int(func: &FuncDef, name: &str) -> bool {
    func.outputs
        .iter()
        .any(|o| o.name == name && o.param_type == ParamType::Integer)
}

/// `double` / `int` element type of an output.
fn out_cs_type(func: &FuncDef, name: &str) -> &'static str {
    if out_is_int(func, name) {
        "int"
    } else {
        "double"
    }
}

/// The output-series PARAMETER type of an output. All three call sites are
/// signatures, so this is the span form; the handle's own buffers are fields
/// and stay arrays (see [`field_type_and_default`]).
fn out_cs_param_type(func: &FuncDef, name: &str) -> String {
    cs_series_out(if out_is_int(func, name) { "int" } else { "double" })
}

/// Whether `Update`/`Peek`/`Value` return the multi-output `<Name>Value`.
fn has_value_type(func: &FuncDef) -> bool {
    func.outputs.len() > 1
}

/// The surface type of `Update`/`Peek`/`Value`.
fn value_surface_type(func: &FuncDef) -> String {
    if has_value_type(func) {
        value_type_name(func)
    } else {
        out_cs_type(func, &func.outputs[0].name).to_string()
    }
}

/// C# type of a private extra param (EMA's k factor): C type string → C#.
fn extra_param_cs_type(c_type: &str) -> &'static str {
    match c_type {
        "double" => "double",
        "int" => "int",
        other => panic!("unsupported private extra param type: {other}"),
    }
}

/// The `", double inHigh, double inLow"`-style bar parameter list, and the
/// matching forwarding list.
fn bar_params(func: &FuncDef) -> (String, String) {
    let inputs = streaming::input_array_names(func);
    let sig: Vec<String> = inputs.iter().map(|a| format!("double {a}")).collect();
    (sig.join(", "), inputs.join(", "))
}

// ---------------------------------------------------------------------------
// NameMap: state through `sp.`, bars as same-named scalars, outputs as
// `sp.cur_<name>` field writes.
//
// The spellings are Java's VERBATIM and that is load-bearing:
// `fma::stream_base` strips exactly `sp->`, `sp.` and `cur_` to decide
// integer-versus-float typing, so any other scheme silently moves the fusion
// sites — a ~1 ULP cross-language divergence with nothing pointing here.
// ---------------------------------------------------------------------------

struct CsStreamNames;

impl streaming::NameMap for CsStreamNames {
    fn tests_slot_offset(&self) -> bool {
        true
    }
    fn hoists_wrapped_slot(&self) -> bool {
        true
    }
    fn state(&self, name: &str) -> String {
        format!("sp.{name}")
    }
    fn bar(&self, array: &str) -> String {
        array.to_string()
    }
    fn output(&self, name: &str) -> Expr {
        Expr::Var(format!("sp.cur_{name}"))
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        format!("sp.ring_{var}_{array}")
    }
    fn ring_pos(&self, var: &str) -> String {
        format!("sp.ringPos_{var}")
    }
    fn ring_lag(&self, var: &str) -> String {
        format!("sp.ringLag_{var}")
    }
    fn ring_cap(&self, var: &str) -> String {
        format!("sp.ringCap_{var}")
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        format!("sp.win_{var}_{array}")
    }
    fn win_pos(&self, var: &str) -> String {
        format!("sp.winPos_{var}")
    }
    fn win_cap(&self, var: &str) -> String {
        format!("sp.winCap_{var}")
    }
    fn circ_buf(&self, storage: &str) -> String {
        format!("sp.cb_{storage}")
    }
    fn extrema_buf(&self, array: &str) -> String {
        format!("sp.x_{array}")
    }
    fn extrema_mask(&self) -> String {
        "sp.xMask".to_string()
    }
}

/// [`CsStreamNames`] for a tape frame (#445).
struct CsTapeNames(streaming::TapeNames);

impl streaming::NameMap for CsTapeNames {
    fn tests_slot_offset(&self) -> bool {
        true
    }
    fn hoists_wrapped_slot(&self) -> bool {
        true
    }
    fn state(&self, name: &str) -> String {
        streaming::NameMap::state(&CsStreamNames, name)
    }
    fn bar(&self, array: &str) -> String {
        streaming::NameMap::bar(&CsStreamNames, array)
    }
    fn output(&self, name: &str) -> Expr {
        streaming::NameMap::output(&CsStreamNames, name)
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        streaming::NameMap::ring_buf(&CsStreamNames, var, array)
    }
    fn ring_pos(&self, var: &str) -> String {
        streaming::NameMap::ring_pos(&CsStreamNames, var)
    }
    fn ring_lag(&self, var: &str) -> String {
        streaming::NameMap::ring_lag(&CsStreamNames, var)
    }
    fn ring_cap(&self, var: &str) -> String {
        streaming::NameMap::ring_cap(&CsStreamNames, var)
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        streaming::NameMap::win_buf(&CsStreamNames, var, array)
    }
    fn win_pos(&self, var: &str) -> String {
        streaming::NameMap::win_pos(&CsStreamNames, var)
    }
    fn win_cap(&self, var: &str) -> String {
        streaming::NameMap::win_cap(&CsStreamNames, var)
    }
    fn circ_buf(&self, storage: &str) -> String {
        streaming::NameMap::circ_buf(&CsStreamNames, storage)
    }
    fn extrema_buf(&self, array: &str) -> String {
        streaming::NameMap::extrema_buf(&CsStreamNames, array)
    }
    fn extrema_mask(&self) -> String {
        streaming::NameMap::extrema_mask(&CsStreamNames)
    }
    fn tape(&self) -> Option<streaming::TapeNames> {
        Some(self.0.clone())
    }
}

// ---------------------------------------------------------------------------
// State fields
// ---------------------------------------------------------------------------

/// One handle field: (name, `cs_type`, identity-path default expression).
/// Order mirrors the C stream struct / Rust state struct / Java handle.
type Field = (String, String, String);

/// C# type + identity-path default for a carried scalar / temp.
fn field_type_and_default(ty: &VarType) -> (String, String) {
    match ty {
        VarType::Real => ("double".into(), "0.0".into()),
        VarType::Integer | VarType::Index => ("int".into(), "0".into()),
        VarType::RetCodeType => ("RetCode".into(), "RetCode.Success".into()),
        VarType::RealPointer => ("double[]".into(), "new double[1]".into()),
        VarType::IntPointer => ("int[]".into(), "new int[1]".into()),
        VarType::RealArray(size) => ("double[]".into(), format!("new double[{size}]")),
        VarType::IntArray(size) => ("int[]".into(), format!("new int[{size}]")),
    }
}

/// The params + `cur_<out>` fields every tier's handle carries
/// (dispatch/period-bank/loopless-composed build on exactly this base).
fn base_fields(func: &FuncDef) -> Vec<Field> {
    let mut fields: Vec<Field> = Vec::new();
    for p in &func.optional_inputs {
        fields.push((p.name.clone(), opt_param_type_str(p).to_string(), p.name.clone()));
    }
    for (name, c_type) in &func.private_extra_params {
        fields.push((name.clone(), extra_param_cs_type(c_type).to_string(), name.clone()));
    }
    for out in &func.outputs {
        fields.push((
            format!("cur_{}", out.name),
            out_cs_type(func, &out.name).to_string(),
            "0".into(),
        ));
    }
    fields
}

/// The full ordered field list of the handle's state (loop-tier shape).
/// `step_settings` = candle settings the transition reads (snapshotted).
fn state_fields(
    func: &FuncDef,
    model: &StreamModel,
    step_settings: &BTreeSet<String>,
) -> Vec<Field> {
    state_fields_from(func, model, &model.state, step_settings)
}

/// [`state_fields`] with the carried-scalar set supplied by the caller
/// (dual-mode: the union of both modes' scalars).
#[allow(clippy::too_many_lines)]
fn state_fields_from(
    func: &FuncDef,
    model: &StreamModel,
    scalars: &[(String, VarType)],
    step_settings: &BTreeSet<String>,
) -> Vec<Field> {
    let mut fields: Vec<Field> = Vec::new();
    for p in &func.optional_inputs {
        fields.push((p.name.clone(), opt_param_type_str(p).to_string(), p.name.clone()));
    }
    for (name, c_type) in &func.private_extra_params {
        fields.push((
            name.clone(),
            extra_param_cs_type(c_type).to_string(),
            name.clone(),
        ));
    }
    for (name, ty) in scalars {
        let (cty, default) = field_type_and_default(ty);
        fields.push((name.clone(), cty, default));
    }
    for name in &model.out_feedback {
        let t = out_cs_type(func, name);
        fields.push((format!("lastOut_{name}"), t.to_string(), "0".to_string()));
    }
    for lag in &model.lags {
        for k in 1..=lag.depth {
            fields.push((
                StreamModel::lag_field(&lag.array, k),
                "double".to_string(),
                "0.0".to_string(),
            ));
        }
    }
    for ring in model.rings() {
        let v = &ring.var;
        fields.push((format!("ringPos_{v}"), "int".into(), "0".into()));
        // Identity path: cap 0 (back==0) / back+1 (back>0); a 1-slot buffer
        // keeps any read in bounds.
        let id_cap = if ring.back > 0 {
            format!("{}", ring.back + 1)
        } else {
            "0".into()
        };
        fields.push((format!("ringCap_{v}"), "int".into(), id_cap));
        if ring.back > 0 {
            fields.push((format!("ringLag_{v}"), "int".into(), "0".into()));
        }
        for arr in &ring.arrays {
            let id_len = if ring.back > 0 {
                format!("{}", ring.back + 1)
            } else {
                "1".into()
            };
            fields.push((
                format!("ring_{v}_{arr}"),
                "double[]".into(),
                format!("new double[{id_len}]"),
            ));
        }
    }
    for win in model.windows() {
        let v = &win.var;
        fields.push((format!("winPos_{v}"), "int".into(), "0".into()));
        fields.push((format!("winCap_{v}"), "int".into(), "1".into()));
        for arr in &win.arrays {
            fields.push((
                format!("win_{v}_{arr}"),
                "double[]".into(),
                "new double[1]".into(),
            ));
        }
    }
    for circ in model.circs() {
        for (storage, ty) in streaming::circ_storages(circ) {
            let (t, d) = if matches!(ty, VarType::Integer) {
                ("int[]", "new int[1]")
            } else {
                ("double[]", "new double[1]")
            };
            fields.push((format!("cb_{storage}"), t.into(), d.into()));
        }
    }
    if let Some(ex) = model.extrema() {
        fields.push(("xMask".into(), "int".into(), "0".into()));
        for arr in &ex.arrays {
            fields.push((format!("x_{arr}"), "double[]".into(), "new double[1]".into()));
        }
    }
    // Candle-settings snapshot: the step reads these primitives, never the live
    // (mutable) CandleSetting table — frozen-at-open like Rust and Java.
    for s in step_settings {
        fields.push((format!("cs_{s}_rangeType"), "int".into(), "0".into()));
        fields.push((format!("cs_{s}_avgPeriod"), "int".into(), "0".into()));
        fields.push((format!("cs_{s}_factor"), "double".into(), "0.0".into()));
    }
    // The last committed value per output — `Value` reads these; `Update`
    // returns them; open's capture seeds them (the value at the last history
    // bar).
    for out in &func.outputs {
        let t = out_cs_type(func, &out.name);
        fields.push((format!("cur_{}", out.name), t.to_string(), "0".to_string()));
    }
    fields
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/// Generate the whole stream section for one function's `Core_<NAME>.cs`.
///
/// Panics on analysis failure: the declared-tier gate in `main.rs` validates
/// every function over `ir::ALL_LANGS` first, so a failure here means the gate
/// was bypassed — fail loudly rather than silently emit nothing.
#[allow(clippy::implicit_hasher)]
pub fn generate(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let text = super::csharp_prune::prune(&generate_unpruned(func, enums, registry, helpers));
    let resolved = func.resolved_for(crate::ir::Lang::CSharp);
    let plan = streaming::validate_streamable(&resolved, registry).unwrap_or_else(|e| panic!("streaming gate: {e}"));
    if text.contains(&format!("{RARE}StepImpl(")) {
        let lag = countdown::lag_pair_of(&plan).is_some();
        let lead = handle_layout::lead_fields(&resolved, &loop_models(&plan));
        return countdown::managed(&text, &stream_class_name(func), &countdown::CSHARP, lag, &lead);
    }
    // A period bank's window arm calls the batch tier.
    let text = if matches!(plan, StreamPlan::PeriodBank(_)) { text } else { handle_trim::without_core(&text) };
    let text = super::csharp_prune::prune(&handle_trim::unread(&text, &handle_trim::CSHARP));
    let models = loop_models(&plan);
    if models.is_empty() { text } else { part_reals(&text, &stream_class_name(func), &resolved, &models) }
}

/// The models of a plan that steps on its own, none of one that feeds sub-streams.
fn loop_models<'p, 'a>(plan: &'p StreamPlan<'a>) -> Vec<&'p StreamModel<'a>> {
    match plan {
        StreamPlan::Loop(m) => vec![m],
        StreamPlan::DualMode(d) => vec![&d.mode_a, &d.mode_b],
        _ => Vec::new(),
    }
}

/// Section `text` with no two reals of the handle side by side where a bar has one
/// ready long before the other: no [`handle_layout::lead_fields`] member beside a
/// real the step computes, and no carried total beside the output the step divides
/// it into right after. With no constant to part the two groups, a real copied from a
/// ring moves with the lead ones (ER). A handle declared with a constant between a real
/// and the one that takes its old value (UNIOSC's `y1` and `y2`) keeps its order, as
/// moving that constant makes the two a pair. RyuJIT stores neighbours as a pair on
/// ARM64, in whichever order the source stores them, unless a branch or an element
/// comes between; the next bar's load of either half waits for both. The CLR lays
/// reals out as declared, after the references and before the integers.
fn part_reals(text: &str, class: &str, func: &FuncDef, models: &[&StreamModel]) -> String {
    let lead = handle_layout::lead_fields(func, models);
    let head = format!("   public sealed class {class}\n   {{\n");
    let at = text.find(&head).expect("the handle class") + head.len();
    let end = at + text[at..].find(&format!("\n      internal {class}(")).expect("the handle's constructor");
    let real = |l: &&str| l.starts_with("      internal double ") && l.ends_with(';');
    let name = |l: &str| l["      internal double ".len()..l.len() - 1].to_string();
    let mut reals: Vec<&str> = text[at..end].lines().filter(real).collect();
    let stored = handle_layout::step_access(func, models).stored;
    let late = |l: &str| !lead.contains(&name(l)) && stored.contains(&name(l));
    let first = |l: &str| lead.contains(&name(l));
    let step_at = text.find("StepImpl( ").expect("the step");
    let step = &text[step_at..step_at + text[step_at..].find("\n   }\n").expect("the step's end")];
    let takes = |to: &str, from: &str| !to.starts_with("cur_") && step.contains(&format!(" sp.{to} = sp.{from};"));
    let kept_apart = reals.windows(3).any(|p| late(p[0]) && !stored.contains(&name(p[1])) && takes(&name(p[2]), &name(p[0])));
    let mut gaps: Vec<(usize, &str)> = Vec::new();
    if !kept_apart && reals.windows(2).any(|p| (first(p[0]) && late(p[1])) || (late(p[0]) && first(p[1]))) {
        // The others keep their order: a step loads neighbours in pairs.
        let (mut ahead, mut rest): (Vec<&str>, Vec<&str>) = reals.into_iter().partition(|l| first(l));
        if let Some(from) = rest.iter().position(|l| !late(l)) {
            let to = rest[from..].iter().position(|l| late(l)).map_or(rest.len(), |n| from + n);
            rest[..to].rotate_left(from);
        } else {
            let copies: Vec<&str>;
            (copies, rest) = rest.into_iter().partition(|l| copies_a_ring(step, &name(l)));
            ahead.extend(copies);
            gaps.push((ahead.len(), "apart"));
        }
        reals = ahead.into_iter().chain(rest).collect();
    }
    for (k, p) in reals.windows(2).enumerate() {
        let parted = gaps.iter().any(|(at, _)| *at == k + 1);
        if !parted && !name(p[0]).starts_with("cur_") && name(p[1]).starts_with("cur_") && divided_late(step, &name(p[0]), &name(p[1])) {
            gaps.push((k + 1, "apartOut"));
        }
    }
    if gaps.is_empty() && text[at..end].lines().filter(real).eq(reals.iter().copied()) {
        return text.to_string();
    }
    let mut order = reals.into_iter().enumerate();
    let mut fields = String::new();
    for l in text[at..end].lines() {
        if real(&l) {
            let (k, l) = order.next().expect("as many reals as before");
            for (_, gap) in gaps.iter().filter(|(at, _)| *at == k) {
                let _ = writeln!(fields, "      internal double {gap} = 0.0;");
            }
            let _ = writeln!(fields, "{l}");
        } else {
            let _ = writeln!(fields, "{l}");
        }
    }
    format!("{}{fields}{}", &text[..at], &text[end..])
}

/// Whether `step` stores `field` once, from a local that holds an element of a
/// ring, which a bar has early.
fn copies_a_ring(step: &str, field: &str) -> bool {
    let sole = |target: &str| {
        let mut values = step.lines().filter_map(|l| l.trim_start().strip_prefix(target)?.strip_prefix(" = ")?.strip_suffix(';'));
        values.next().filter(|_| values.next().is_none())
    };
    sole(&format!("sp.{field}")).and_then(sole).is_some_and(|v| v.starts_with("sp.ring_") && v.ends_with(']'))
}

/// Whether `step` stores field `total` and at once output `out`, a quotient of it.
/// RyuJIT stores them one by one where a branch or an element comes between, and
/// pairs `total` with a field stored just ahead of it instead.
fn divided_late(step: &str, total: &str, out: &str) -> bool {
    let pair = format!(r"(?m)^(.*)\n      sp\.{total} [-+*/]?= [^;]+;\n      sp\.{out} = [^;\[]+ / [^;\[]+;$");
    regex::Regex::new(&pair).expect("a pattern").captures(step).is_some_and(|c| !c[1].starts_with("      sp."))
}

#[allow(clippy::implicit_hasher)]
fn generate_unpruned(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    // Resolve `PRAGMA TA_ALT` here too: `generate` has direct callers. Nothing
    // below may read `func.body`.
    let resolved = func.resolved_for(crate::ir::Lang::CSharp);
    let func: &FuncDef = &resolved;
    assert!(
        func.streaming,
        "csharp_stream::generate called without a streaming declaration"
    );
    let plan = streaming::validate_streamable(func, registry)
        .unwrap_or_else(|e| panic!("streaming gate: {e}"));

    // FMA fusion sites: same detector recipe as the C/Rust/Java stream
    // emitters, so the streamed per-bar code fuses `a*b+c` at the same sites as
    // the batch body. Bar inputs become bare scalar params, so seed them into
    // real_vars explicitly.
    //
    // `stream_source()`, not `private_body` and not `body`: the fusion sets
    // must be derived from the very body this emitter renders, and a
    // `PRAGMA TA_ALT={STREAM,...}` alternate is exactly where the two stop
    // being the same slice.
    let mut stream_fma =
        fma::build_fma_var_sets(func.stream_source(), &func.outputs, &fma::INDEX_PARAM_SEEDS);
    for input in streaming::input_array_names(func) {
        stream_fma.real_vars.insert(input);
    }
    if let StreamPlan::Composed(cp) = &plan {
        stream_fma.real_vars.extend(streaming::lag_fma_reals(cp));
    }

    let counter = Cell::new(0usize);
    let mut o = String::new();

    let _ = writeln!(o, "   {SECTION_MARKER}\n");
    if let Some(m) = func.alt_marker(crate::ir::Tier::Stream, crate::ir::Lang::CSharp) {
        let _ = writeln!(o, "   /* {m} */\n");
    }
    let taped = registry.in_tape_set(&func.name.to_lowercase());
    match &plan {
        StreamPlan::Loop(model) => {
            emit_loop(&mut o, func, model, &stream_fma, enums, registry, helpers, &counter);
            if taped {
                emit_tape_entries(
                    &mut o, func, &[model], None, &stream_fma, enums, registry, helpers, &counter,
                );
            }
        }
        StreamPlan::DualMode(dmp) => {
            emit_dual_mode(&mut o, func, dmp, &stream_fma, enums, registry, helpers, &counter);
            if taped {
                emit_tape_entries(
                    &mut o, func, &[&dmp.mode_a, &dmp.mode_b], Some(dmp), &stream_fma, enums,
                    registry, helpers, &counter,
                );
            }
        }
        StreamPlan::Dispatch(dp) => {
            emit_dispatch(&mut o, func, dp, &stream_fma, enums, registry, helpers, &counter);
            if taped {
                emit_dispatch_tape(&mut o, func, dp, &stream_fma, enums, registry, helpers, &counter);
            }
        }
        StreamPlan::PeriodBank(pb) => {
            emit_period_bank(&mut o, func, pb, registry, helpers, enums);
        }
        StreamPlan::Composed(cp) => {
            emit_composed(&mut o, func, cp, &stream_fma, enums, registry, helpers, &counter);
        }
    }

    o
}

// ---------------------------------------------------------------------------
// Loop tier lifecycle
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
fn emit_loop(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    emit_loop_shape(o, func, model, model.body, stream_fma, enums, registry, helpers, counter);
}

/// The loop-tier lifecycle over an explicit body region — shared by the plain
/// loop tier (`model.body`) and (from stage 2) dual-mode.
#[allow(clippy::too_many_arguments)]
fn emit_loop_shape(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    body: &[Statement],
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let step_settings = detect_candle_settings(&model.steady_stmts);
    let fields = state_fields(func, model, &step_settings);
    let event = cs_event_cut(model);
    let ev_frame = if event.is_some() { EventFrame::Hot } else { EventFrame::Whole };
    let frame = peek_frame_arm_named(
        func, model, &CsStreamNames, &fields, &step_settings, stream_fma, enums, registry, helpers,
        counter, 9, &BTreeSet::new(), ev_frame,
    );
    let rare = periodic::rare_exit(model, &CsStreamNames);
    let class_at = o.len();
    match &event {
        None if rare.is_some() => emit_rare_handle_class(o, func, &fields, frame.as_deref()),
        Some(_) => emit_handle_class_with_members(
            o,
            func,
            &fields,
            &SubMembers::copying("         this.nextEvent = other.nextEvent;\n".to_string()),
            "      /* The first outRangeCount Update cannot take its fast path at: the step\n         to it lands on a re-sum, or it is the ceiling. */\n      internal int nextEvent;\n",
            frame.as_deref(),
        ),
        None => emit_handle_class(o, func, &fields, &SubMembers::none(), frame.as_deref()),
    }
    if let Some(ev) = &event {
        let class = o.split_off(class_at);
        o.push_str(&cs_event_methods(func, model, ev, &class, stream_fma, enums, registry, helpers, counter));
    }
    let step_frame = if rare.is_some() { EventFrame::Hot } else { ev_frame };
    emit_step(o, func, "", model, &step_settings, stream_fma, enums, registry, helpers, counter, rare.is_some(), step_frame);
    match rare.as_ref().map(|r| &r.body) {
        Some(Some(body)) => emit_rare_step(o, func, body, &model.temps, stream_fma, enums, registry, helpers, counter),
        Some(None) => emit_step(
            o, func, RARE, model, &step_settings, stream_fma, enums, registry, helpers, counter, true, EventFrame::Whole,
        ),
        None => {}
    }
    let open_at = o.len();
    let sink_frame = emit_open_body(
        o, func, model, body, &fields, &step_settings, stream_fma, enums, registry, helpers,
        counter,
    );
    emit_open_and_fill_internal_wrapper(o, func, true);
    emit_open_wrappers(o, func, true, model.open_needs_last_bar_only(), sink_frame, enums);
    if event.is_some() {
        let opened = o.split_off(open_at);
        o.push_str(&periodic::after_open_count(&opened, &|pad| format!("{pad}sp.RunEvents();\n")));
    }
    if let Some(rare) = &rare {
        open_next_event(o, open_at, func, rare, stream_fma, enums, registry, helpers, counter);
    }
}

/// Before `StepImpl` in the name of the step `Update` runs past its limit.
const RARE: &str = "Rare";

/// The arm a period of 1 takes, and nothing else.
#[allow(clippy::too_many_arguments)]
fn emit_rare_step(
    o: &mut String,
    func: &FuncDef,
    body: &[Statement],
    temps: &[(String, VarType)],
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    emit_step_sig(o, func, RARE, true);
    for (name, ty) in &streaming::temps_used(temps, body) {
        let (cty, _) = field_type_and_default(ty);
        let _ = writeln!(o, "      {cty} {name};");
    }
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    for s in body {
        o.push_str(&render_statement_ctx(s, 6, &ctx, enums, registry, helpers));
    }
    let _ = writeln!(o, "   }}");
}

/// The handle of a function whose only event is its [`periodic::RareArm`].
///
/// The shape of `Update` is for a caller that inlines it. The bar is tested once,
/// ahead of the count: with a second test in the rare arm, RyuJIT gives `MA`'s step
/// two more registers to save. The arm is no call either: no vector register
/// survives one, so a caller's running total would go through memory every bar.
/// And RyuJIT inlines no more than 128 bytes of IL into a cooler caller, as MA is,
/// hence the one helper for both refusals.
fn emit_rare_handle_class(o: &mut String, func: &FuncDef, fields: &[Field], frame: Option<&str>) {
    let at = o.len();
    emit_handle_class_with_members(
        o,
        func,
        fields,
        &SubMembers::copying("         this.nextEvent = other.nextEvent;\n".to_string()),
        "      /* The first outRangeCount Update cannot take its fast path at: 0 where a\n         period of 1 leaves the step, else the ceiling. */\n      internal int nextEvent;\n",
        frame,
    );
    let class = short_peek_check(&o.split_off(at), func);
    let base = pascal_words(&base_name(func));
    let vt = value_surface_type(func);
    let (sig_bars, _) = bar_params(func);
    let head = format!("      public {vt} Update( {sig_bars} )\n      {{\n");
    let start = class.find(&head).expect("the handle's Update");
    let end = class[start..].find("\n      }\n").expect("Update's end") + start + "\n      }\n".len();
    let whole = &class[start + head.len()..end - "      }\n".len()];
    let checks = out_range_ceiling_guard(func, "         ", "update") + &finite_bar_check(func, "         ", "update");
    let rest: Vec<&str> = whole.strip_prefix(&checks).unwrap_or_else(|| panic!("{base}: Update checks its bar elsewhere")).lines().collect();
    let [step, "         outRangeCount++;", back] = rest[..] else { panic!("{base}: Update does more than step: {rest:?}") };
    let own = format!("core.{base}StepImpl(");
    assert!(step.contains(&own), "{base}: {step}");
    let n = base_name(func);
    let refused = finite_bar_check(func, "         ", "update").replace(&format!("Core.NonFiniteBar(\"{n}\", \"update\", "), &format!("Core.RefusedBar(left, \"{n}\", "));
    assert!(refused.contains("RefusedBar"), "{base}: {refused}");
    o.push_str(&class[..start]);
    o.push_str(&head);
    let _ = write!(o, "         int left = this.left;\n{refused}         if( left > 0 )\n   {step}\n         else if( (left & 0x7FFFFFFF) != 0 )\n   ");
    let _ = writeln!(o, "{}", step.replace(&own, &format!("core.{base}{RARE}StepImpl(")));
    let _ = writeln!(o, "         else\n            throw Core.StreamFailure(\"{n}\", \"update\", RetCode.OutOfRangeEndIndex);");
    let _ = writeln!(o, "         this.left = left - 1;\n{back}\n      }}");
    o.push_str(&class[end..]);
}

/// `class` with a `Peek` of several bars testing them by v - v: RyuJIT gives
/// each `IsFinite` a ten-byte constant and four instructions.
fn short_peek_check(class: &str, func: &FuncDef) -> String {
    let (bars, n) = (streaming::input_array_names(func), base_name(func));
    if bars.len() < 2 {
        return class.to_string();
    }
    let long: Vec<String> = bars.iter().map(|b| format!("!double.IsFinite({b})")).collect();
    let long = format!("if( {} ) throw Core.NonFiniteBar(\"{n}\", \"peek\"", long.join(" || "));
    let short: Vec<String> = bars
        .chunks(2)
        .map(|p| format!("double.IsNaN({})", p.iter().map(|b| format!("({b} - {b})")).collect::<Vec<_>>().join(" + ")))
        .collect();
    let short = format!("if( {} ) throw Core.NonFiniteBar(\"{n}\", \"peek\"", short.join(" || "));
    assert_eq!(class.matches(&long).count(), 1, "{n}: Peek's finite test");
    class.replace(&long, &short)
}

/// Has the opens emitted from `at` set `nextEvent` wherever they set the count.
#[allow(clippy::too_many_arguments)]
fn open_next_event(
    o: &mut String,
    at: usize,
    func: &FuncDef,
    rare: &periodic::RareArm,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let guard = render_predicate(&params_on_state(func, &rare.guard), &ctx, registry, helpers);
    let opened = periodic::after_lines(&o.split_off(at), "sp.outRangeCount = ", &|pad| {
        format!("{pad}sp.nextEvent = {guard} ? 0 : Core.IndexMax + 1 - sp.outRangeBegIdx;\n")
    });
    o.push_str(&opened);
}

/// The periodic event a loop model's step and peek leave out.
fn cs_event_cut(model: &StreamModel) -> Option<periodic::EventCut> {
    if model.periodic.is_empty() {
        return None;
    }
    let transition = streaming::build_transition(model, &CsStreamNames).ok()?;
    periodic::cut(model, &transition, &CsStreamNames)
}

/// The handle class `class` with `Update` taking its fast path only below
/// `nextEvent`, its cold half, `RunEvents`, `Advance` moving no schedule, and
/// the event's values as static Core methods after the class.
#[allow(clippy::too_many_arguments)]
fn cs_event_methods(
    func: &FuncDef,
    model: &StreamModel,
    ev: &periodic::EventCut,
    class: &str,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) -> String {
    let base = pascal_words(&base_name(func));
    let cls = stream_class_name(func);
    let vt = value_surface_type(func);
    let (sig_bars, fwd_bars) = bar_params(func);
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let on_this = |e: &Expr| periodic::rebase_state(&render_expr(e, &ctx, registry, helpers), "sp.", "");
    let guard = periodic::live_guard(model, &CsStreamNames);
    let no_inline = "      [MethodImpl(MethodImplOptions.NoInlining)]";

    let head = format!("      public {vt} Update( {sig_bars} )\n      {{\n");
    let at = class.find(&head).expect("the handle's Update");
    let end = class[at..].find("\n      }\n").expect("Update's end") + at + "\n      }\n".len();
    let mut update = head.clone();
    let _ = writeln!(update, "         if( outRangeCount >= nextEvent )\n            return UpdateEvent({fwd_bars});");
    update.push_str(&finite_bar_check(func, "         ", "update"));
    let _ = writeln!(update, "         core.{base}StepImpl(this, {fwd_bars});");
    update.push_str(&advance_out_range("         "));
    let _ = writeln!(update, "         return {};\n      }}", fresh_value_expr(func, ""));
    let _ = writeln!(update, "\n{no_inline}\n      internal void RunEvents()\n      {{");
    let _ = writeln!(update, "         int nextEvent = Core.IndexMax + 1 - outRangeBegIdx;");
    let mut body = String::new();
    for (i, ((due, targets), p)) in ev.calls(model, &CsStreamNames).into_iter().zip(&model.periodic).enumerate() {
        let due = crate::backends::builtins::strip_unlikely(&due).0.clone();
        let calls: Vec<String> = targets
            .iter()
            .map(|(t, k)| format!("{} = Core.{base}Refresh{}(this);", on_this(t), periodic::refresh_suffix(*k)))
            .collect();
        if let [one] = calls.as_slice() {
            let _ = writeln!(body, "if( {} )\n   {one}", on_this(&due));
        } else {
            let _ = writeln!(body, "if( {} )\n{{", on_this(&due));
            for c in &calls {
                let _ = writeln!(body, "   {c}");
            }
            let _ = writeln!(body, "}}");
        }
        let decl = if i == 0 { "int " } else { "" };
        let at = periodic::due_residue_text(periodic::ADVANCED, p.residue.as_deref());
        let next = periodic::next_event_text("outRangeCount", &p.mask, &at);
        let _ = writeln!(body, "{decl}next = {next};\nif( next < nextEvent )\n   nextEvent = next;");
    }
    let indent = |pad: &str| {
        body.lines().fold(String::new(), |mut s, l| {
            let _ = writeln!(s, "{pad}{l}");
            s
        })
    };
    match &guard {
        Some(g) => {
            let _ = writeln!(update, "         if( {} ) {{\n{}         }}", on_this(g), indent("            "));
        }
        None => update.push_str(&indent("         ")),
    }
    let _ = writeln!(update, "         this.nextEvent = nextEvent;\n      }}");
    let _ = writeln!(update, "\n{no_inline}\n      private {vt} UpdateEvent( {sig_bars} )\n      {{");
    update.push_str(&out_range_ceiling_guard(func, "         ", "update"));
    update.push_str(&finite_bar_check(func, "         ", "update"));
    let _ = writeln!(update, "         core.{base}StepImpl(this, {fwd_bars});");
    update.push_str(&advance_out_range("         "));
    let _ = writeln!(update, "         RunEvents();\n         return {};\n      }}", fresh_value_expr(func, ""));

    let mut out = String::new();
    out.push_str(&class[..at]);
    out.push_str(&update);
    out.push_str(&class[end..]);
    let adv = out.find("      public void Advance()\n").expect("the handle's Advance");
    let count = advance_out_range("         ");
    let after = out[adv..].find(&count).expect("Advance counts the bar") + adv + count.len();
    out.insert_str(
        after,
        &format!(
            "         {}++;\n         if( outRangeBegIdx + nextEvent <= Core.IndexMax )\n            nextEvent++;\n",
            periodic::ADVANCED
        ),
    );
    for (k, event, value) in ev.refreshes() {
        let sfx = periodic::refresh_suffix(k);
        let _ = writeln!(out, "\n   [MethodImpl(MethodImplOptions.NoInlining)]\n   private static double {base}Refresh{sfx}( {cls} sp )\n   {{");
        for (name, ty) in &streaming::temps_used(&model.temps, &event.body) {
            let (cty, _) = field_type_and_default(ty);
            let _ = writeln!(out, "      {cty} {name};");
        }
        for st in &event.body {
            out.push_str(&render_statement_ctx(st, 6, &ctx, enums, registry, helpers));
        }
        let _ = writeln!(out, "      return {};\n   }}", render_expr(value, &ctx, registry, helpers));
    }
    out
}

/// Prefix every non-empty line of `s` with `extra` spaces — cosmetic re-indent
/// of a shared-emitter block nested inside an arm branch.
fn indent_block(s: &str, extra: usize) -> String {
    let pad = " ".repeat(extra);
    let mut out = String::new();
    for line in s.lines() {
        if !line.is_empty() {
            out.push_str(&pad);
            out.push_str(line);
        }
        out.push('\n');
    }
    out
}

/// The caller's optional params rewritten onto the handle (`optInTimePeriod` →
/// `sp.optInTimePeriod`): steps re-derive their predicates from the stored
/// immutable param — no mode tag is ever stored.
fn params_on_state(func: &FuncDef, e: &Expr) -> Expr {
    let params: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    streaming::rewrite_expr(e, &|x| match x {
        Expr::Var(v) if params.contains(&v) => Expr::Var(format!("sp.{v}")),
        other => other,
    })
}

/// Render a C-truthy predicate as a C# boolean condition (the same `!= 0` wrap
/// the shared statement walker applies to `if` conditions).
fn render_predicate(
    e: &Expr,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let s = render_expr(e, ctx, registry, helpers);
    if is_boolean_expr(e, helpers) {
        s
    } else {
        format!("({s}) != 0")
    }
}

// ---------------------------------------------------------------------------
// XML documentation
// ---------------------------------------------------------------------------

/// Accumulates `///` lines for one member.
///
/// `csharp_doc.rs` has a richer builder, but it is private to that module and
/// this emitter may not reach into it. Every public member the stream section
/// declares is documented through this one type, which is what makes the
/// documentation all-or-nothing *by construction*: `GenerateDocumentationFile`
/// plus `TreatWarningsAsErrors` turn CS1591 (no `<summary>`) and CS1573 (some
/// `<param>`s documented but not all) into build errors.
///
/// `cref` discipline: never `<see cref="Core.SMA"/>` — the batch method is an
/// overload set and that is CS0419. Only single-signature members
/// (`SmaOpen`, `SmaLookback`, `SmaStream`, `Update`, ...) are cref-able;
/// everything else goes in prose as `<c>SMA</c>`.
struct XmlDoc {
    lines: Vec<String>,
}

impl XmlDoc {
    fn new() -> Self {
        Self { lines: Vec::new() }
    }

    fn open(&mut self, tag: &str) {
        self.lines.push(format!("<{tag}>"));
    }

    fn close(&mut self, tag: &str) {
        self.lines.push(format!("</{tag}>"));
    }

    /// A `<para>`-wrapped paragraph (inside `<remarks>`).
    fn para(&mut self, text: &str) {
        self.element("<para>", text, "</para>");
    }

    fn summary(&mut self, text: &str) {
        self.element("<summary>", text, "</summary>");
    }

    fn param(&mut self, name: &str, text: &str) {
        self.element(&format!("<param name=\"{name}\">"), text, "</param>");
    }

    fn returns(&mut self, text: &str) {
        self.element("<returns>", text, "</returns>");
    }

    fn exception(&mut self, cref: &str, text: &str) {
        self.element(&format!("<exception cref=\"{cref}\">"), text, "</exception>");
    }

    /// Emit `<open>text</close>`, on one line when short, wrapped otherwise.
    fn element(&mut self, open: &str, text: &str, close: &str) {
        let one_line = format!("{open}{text}{close}");
        if one_line.chars().count() <= 78 {
            self.lines.push(one_line);
            return;
        }
        let wrapped = wrap_doc(text, 74);
        let mut first = true;
        for line in wrapped {
            if first {
                self.lines.push(format!("{open}{line}"));
                first = false;
            } else {
                self.lines.push(line);
            }
        }
        if let Some(last) = self.lines.last_mut() {
            last.push_str(close);
        }
    }

    fn render(&self, indent: usize) -> String {
        let pad = " ".repeat(indent);
        let mut s = String::new();
        for line in &self.lines {
            let _ = writeln!(s, "{pad}/// {line}");
        }
        s
    }
}

/// Greedy word wrap that never breaks inside an XML tag (`<see cref="X"/>` has
/// a space in it, and splitting there would be legal but unreadable).
fn wrap_doc(text: &str, width: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut line = String::new();
    let mut word = String::new();
    let mut depth = 0usize;

    for c in text.chars() {
        match c {
            '<' => {
                depth += 1;
                word.push(c);
            }
            '>' => {
                depth = depth.saturating_sub(1);
                word.push(c);
            }
            ' ' | '\n' if depth == 0 => flush_word(&mut line, &mut word, &mut out, width),
            _ => word.push(c),
        }
    }
    flush_word(&mut line, &mut word, &mut out, width);
    if !line.is_empty() {
        out.push(line);
    }
    out
}

fn flush_word(line: &mut String, word: &mut String, out: &mut Vec<String>, width: usize) {
    if word.is_empty() {
        return;
    }
    if !line.is_empty() && line.chars().count() + 1 + word.chars().count() > width {
        out.push(std::mem::take(line));
    }
    if !line.is_empty() {
        line.push(' ');
    }
    line.push_str(word);
    word.clear();
}

/// Prose for one bar/history input, mirroring the batch tier's fallbacks.
fn input_desc(name: &str, doc: &DocDef) -> String {
    if let Some((_, desc)) = doc.inputs.iter().find(|(n, _)| n == name) {
        return super::doc_meta::ensure_period(&super::csharp_doc::csdoc(desc));
    }
    match name {
        "inOpen" => "Open price per bar.",
        "inHigh" => "High price per bar.",
        "inLow" => "Low price per bar.",
        "inClose" => "Close price per bar.",
        "inVolume" => "Volume per bar.",
        "inOpenInterest" => "Open interest per bar.",
        _ => "Input data series.",
    }
    .to_string()
}

/// Whether any output of this function is an absolute bar index.
///
/// Detected from the documented prose rather than the type, because plenty of
/// integer outputs are flags (every `CDL*` pattern) and only these carry an
/// index basis that streaming changes the meaning of.
fn has_absolute_index_output(func: &FuncDef) -> bool {
    func.doc.as_ref().is_some_and(|d| {
        d.outputs
            .iter()
            .any(|(_, desc)| desc.to_lowercase().contains("absolute index"))
    })
}

/// Prose for one bar argument of `Update` / `Peek`.
///
/// Deliberately NOT [`input_desc`]: that describes the batch tier's *array*
/// parameter ("Source series to average"), and reusing it on a `double`
/// argument names the wrong thing — the caller is passing one bar, not a
/// series. The price components get their own bar-scoped wording; anything else
/// is described by naming the series it belongs to, which stays true for every
/// indicator without restating the batch prose.
fn bar_param_desc(name: &str) -> String {
    match name {
        "inOpen" => "This bar's open price.".to_string(),
        "inHigh" => "This bar's high price.".to_string(),
        "inLow" => "This bar's low price.".to_string(),
        "inClose" => "This bar's close price.".to_string(),
        "inVolume" => "This bar's volume.".to_string(),
        "inOpenInterest" => "This bar's open interest.".to_string(),
        "inPeriods" => "The period to use for this bar.".to_string(),
        other => format!("This bar's value for <c>{other}</c>."),
    }
}

/// Prose for one optional parameter on a stream opener. The batch tier's full
/// default/range machinery is private to `csharp_doc`, so the opener points at
/// the batch call rather than restating it — one place for the numbers.
fn opt_param_desc(base: &str, opt: &OptInput, enums: &HashMap<String, EnumDef>) -> String {
    // The sentinel a caller can TYPE at this parameter. An enum takes the member
    // rather than the integer, which needs a cast here.
    let sentinel = match &opt.param_type {
        ParamType::Real => "<see cref=\"Core.RealDefault\"/>".to_string(),
        ParamType::Enum(name) => match super::common::enum_default_variant(enums, name) {
            Some(v) => format!("<c>{}</c>", enums[name].member_path(&v.name, crate::ir::Lang::CSharp)),
            None => format!("<c>({name})int.MinValue</c>"),
        },
        _ => "<c>int.MinValue</c>".to_string(),
    };
    format!(
        "As in the batch call; see <see cref=\"{base}Lookback\"/> for its default \
         and range ({sentinel} selects the default)."
    )
}

// ---------------------------------------------------------------------------
// Handle class
// ---------------------------------------------------------------------------

/// The tier-owned members of a handle beyond `fields`: the statements that
/// deep-copy them into a fresh handle, and the statements that overwrite them
/// in an existing one without allocating. Both are raw C#; the loop tier owns
/// none and passes [`SubMembers::none`].
struct SubMembers {
    /// Deep-copy statements for the copy constructor.
    copy: String,
    /// What `Update` commits a bar with, where that is not the bare `StepImpl` call.
    commit: Option<String>,
}

impl SubMembers {
    fn none() -> Self {
        Self::copying(String::new())
    }
    fn copying(copy: String) -> Self {
        Self { copy, commit: None }
    }
}

/// Emit the sibling `<Name>Value` record struct and the nested handle class.
/// `subs` holds the tier-owned members (sub-handle copies); the loop tier passes
/// [`SubMembers::none`].
fn emit_handle_class(
    o: &mut String,
    func: &FuncDef,
    fields: &[Field],
    subs: &SubMembers,
    frame: Option<&str>,
) {
    emit_handle_class_with_members(o, func, fields, subs, "", frame);
}

/// [`emit_handle_class`] with additional raw member declarations (dispatch's
/// `object? sub;`, composed/period-bank sub-handle fields).
#[allow(clippy::too_many_lines, clippy::too_many_arguments)]
fn emit_handle_class_with_members(
    o: &mut String,
    func: &FuncDef,
    fields: &[Field],
    subs: &SubMembers,
    extra_members: &str,
    frame: Option<&str>,
) {
    let class = stream_class_name(func);
    let base = pascal_words(&base_name(func));
    let n = func.name.to_uppercase();

    // The multi-output value type is a SIBLING of the handle, not a member of
    // it: `Value` as both a nested type and a member is CS0102, and the member
    // is the name every language's documentation references.
    emit_value_type(o, func);

    let mut d = XmlDoc::new();
    d.summary(&format!(
        "A live <c>{n}</c> stream: one value per closed bar, bit-identical to \
         <c>{n}</c> over the same series."
    ));
    d.open("remarks");
    d.para(&format!(
        "Open with <see cref=\"Core.{base}Open\"/>. There is no close and nothing to \
         dispose — the handle is ordinary managed state, and an unreferenced handle is \
         simply collected."
    ));
    d.para(
        "Concurrency: a handle is single-writer — <see cref=\"Update\"/>, \
         <see cref=\"Peek\"/>, <see cref=\"Value\"/> and <see cref=\"Clone\"/> must not \
         race with an <c>Update</c> on the same handle. With no concurrent <c>Update</c>, \
         <c>Peek</c>, <c>Value</c> and <c>Clone</c> never write the handle. Independent \
         handles (a <c>Clone</c> result included) are fully independent.",
    );
    d.para(
        "Not serializable by design, and the constructors are internal so no partially \
         built handle can be minted: to checkpoint, retain the history and re-open — the \
         result is bit-identical by contract.",
    );
    // Absolute-index outputs need a streaming-specific caveat the batch prose
    // cannot carry: batch describes them as an index INTO the input array, and
    // in this tier there is no array — the bar argument is a scalar.
    if has_absolute_index_output(func) {
        d.para(
            "This indicator reports absolute bar indices. In the streaming tier they \
             count bars fed to this stream rather than positions in an array — so treat \
             an index as a position within this handle's own window, not as one you can \
             compare against an index a different handle reported.",
        );
    }
    d.close("remarks");
    o.push_str(&d.render(3));

    let _ = writeln!(o, "   public sealed class {class}");
    let _ = writeln!(o, "   {{");
    let _ = writeln!(o, "      internal Core core;");
    for (name, cty, _) in fields {
        // `= []` on every array field is mandatory, not tidiness: CS8618
        // (non-nullable field not initialised by every constructor) is an error
        // under this csproj. It lowers to the cached `Array.Empty<T>()` and is
        // overwritten by `<Name>OpenImpl` before the handle escapes.
        let init = if cty.ends_with("[]") { " = []" } else { "" };
        let _ = writeln!(o, "      internal {cty} {name}{init};");
    }
    o.push_str(extra_members);
    // The bars this handle has an output for (issue #241). Two ints
    // rather than an `OutRange` field: `OutRange` is a readonly struct, so a
    // per-bar count bump would have to rebuild it, and `Update` is the hot path.
    let _ = writeln!(o, "      internal int outRangeBegIdx;");
    let _ = writeln!(o, "      internal int outRangeCount;");

    let _ = writeln!(o, "\n      internal {class}( Core core ) {{ this.core = core; }}");

    let mut d = XmlDoc::new();
    d.summary(
        "The bars this stream has an output for, in the input series' \
         coordinates: <c>[BegIdx, BegIdx + Count)</c>.",
    );
    d.open("remarks");
    d.para(&format!(
        "It is what <c>Core.{base}</c> reports over the same bars: the opener sets it to \
         <c>(lookback, historyLen - lookback)</c>, every accepted <c>Update</c> adds one to \
         the count — a rejected one changes nothing, and neither does <c>Peek</c> — and \
         <c>Clone</c> carries it verbatim. A plain \
         <c>Open</c> hands back only the last value, a subset of this range, because the \
         caller chose not to take the fill."
    ));
    d.para(
        "The last bar it can reach is <see cref=\"Core.IndexMax\"/>; past that \
         <c>Update</c> and <c>Advance</c> throw.",
    );
    d.close("remarks");
    o.push('\n');
    o.push_str(&d.render(6));
    // A property whose name is its own type: C#'s "Color Color" rule (§12.8.7.2)
    // makes this legal, and nothing inside the handle class names the type by a
    // bare simple name any more.
    let _ = writeln!(
        o,
        "      public OutRange OutRange => new OutRange(outRangeBegIdx, outRangeCount);"
    );

    let mut d = XmlDoc::new();
    d.summary(
        "Count one bar this stream was not fed: <see cref=\"OutRange\"/> advances by one \
         and nothing else moves.",
    );
    d.open("remarks");
    d.para(
        "<see cref=\"Value\"/> keeps answering the previous output, which is this bar's \
         output too. For a bar the caller leaves out: one an <c>Update</c> rejected and \
         that will not be re-fed, or a session with no print. Without it two handles on \
         one feed drift a bar apart when only one of them skips.",
    );
    d.para(
        "Throws <see cref=\"System.ArgumentException\"/> once <see cref=\"OutRange\"/> has \
         reached bar <see cref=\"Core.IndexMax\"/>, the last one the batch tier can \
         address and the last this handle will count. <c>Update</c> throws the same \
         there.",
    );
    d.close("remarks");
    o.push('\n');
    o.push_str(&d.render(6));
    let _ = writeln!(o, "      public void Advance()");
    let _ = writeln!(o, "      {{");
    o.push_str(&out_range_ceiling_guard(func, "         ", "advance"));
    o.push_str(&advance_out_range("         "));
    let _ = writeln!(o, "      }}");

    // Deep-copy constructor: scalars assign, arrays are allocated and copied
    // (never `(double[])x.Clone()` — 2.3x slower), sub-handles copy
    // recursively.
    let _ = writeln!(o, "\n      internal {class}( {class} other )");
    let _ = writeln!(o, "      {{");
    let _ = writeln!(o, "         this.core = other.core;");
    for (name, cty, _) in fields {
        if let Some(elem) = cty.strip_suffix("[]") {
            let _ = writeln!(o, "         this.{name} = new {elem}[other.{name}.Length];");
            let _ = writeln!(o, "         Array.Copy( other.{name}, this.{name}, other.{name}.Length );");
        } else {
            let _ = writeln!(o, "         this.{name} = other.{name};");
        }
    }
    o.push_str(&subs.copy);
    // The fork starts from the same produced range and diverges from there.
    let _ = writeln!(o, "         this.outRangeBegIdx = other.outRangeBegIdx;");
    let _ = writeln!(o, "         this.outRangeCount = other.outRangeCount;");
    let _ = writeln!(o, "      }}");

    emit_update_peek_value_clone(o, func, subs.commit.as_deref(), frame);

    let _ = writeln!(o, "   }}");
}

/// The immutable multi-output value type: a *sibling* nested
/// `public readonly record struct` in batch output order, components named
/// after the outputs (`outSlowK` → `SlowK`).
///
/// A record struct: the return is copied to the caller's frame, so `Update`
/// allocates nothing and needs no out-parameter to stay free. `Deconstruct`
/// comes free — `var (up, mid, low) = s.Update(bar);`.
fn emit_value_type(o: &mut String, func: &FuncDef) {
    if !has_value_type(func) {
        return;
    }
    let vt = value_type_name(func);
    let n = func.name.to_uppercase();
    let empty = DocDef::default();
    let doc = func.doc.as_ref().unwrap_or(&empty);

    let components: Vec<String> = func
        .outputs
        .iter()
        .map(|out| {
            format!(
                "{} {}",
                out_cs_type(func, &out.name),
                value_member_name(&out.name)
            )
        })
        .collect();

    let mut d = XmlDoc::new();
    d.summary(&format!("One <c>{n}</c> output set, in batch output order."));
    d.open("remarks");
    d.para(
        "Equality is the compiler-generated record-struct equality, which compares each \
         component with <see cref=\"System.Double.Equals(System.Double)\"/>, not <c>==</c>: \
         any two <c>NaN</c> payloads compare equal, and <c>0.0</c> equals <c>-0.0</c>. Compare \
         <see cref=\"System.BitConverter.DoubleToInt64Bits(double)\"/> per component when \
         bit-level identity is what you mean.",
    );
    d.close("remarks");
    for out in &func.outputs {
        // Same prose the batch method's `<param name="out…">` carries, so an
        // output reads identically in both tiers.
        d.param(
            &value_member_name(&out.name),
            &super::csharp_doc::output_desc(out, doc),
        );
    }
    o.push_str(&d.render(3));
    let _ = writeln!(
        o,
        "   public readonly record struct {vt}( {} );\n",
        components.join(", ")
    );
}

/// The value expression reading the current outputs off a handle variable.
fn fresh_value_expr(func: &FuncDef, handle_var: &str) -> String {
    let prefix = if handle_var.is_empty() {
        String::new()
    } else {
        format!("{handle_var}.")
    };
    if has_value_type(func) {
        let args: Vec<String> = func
            .outputs
            .iter()
            .map(|out| format!("{prefix}cur_{}", out.name))
            .collect();
        format!("new {}({})", value_type_name(func), args.join(", "))
    } else {
        format!("{prefix}cur_{}", func.outputs[0].name)
    }
}

/// Rule rU4 — the opener's index-pair check read on a live handle, one bar at a
/// time. Why a sub-handle cannot answer it before its parent: rationale rU4 in
/// `docs/spec-conformance.md`.
///
/// `>` and not `>=`: an opener may legally take `IndexMax + 1` bars (rule rS2),
/// so a handle can be born holding the last bar in the domain and it is the NEXT
/// one that has nowhere to go.
///
/// Through `Core.StreamFailure` like every other rejection at this tier, so the
/// prefix and the type match the open rejections exactly.
fn out_range_ceiling_guard(func: &FuncDef, indent: &str, what: &str) -> String {
    let n = base_name(func);
    format!(
        "{indent}if( outRangeBegIdx + outRangeCount > Core.IndexMax )\n\
         {indent}   throw Core.StreamFailure(\"{n}\", \"{what}\", RetCode.OutOfRangeEndIndex);\n"
    )
}

/// The handle's produced-bar count, bumped by one. Unconditional: every entry
/// point that reaches it has already answered [`out_range_ceiling_guard`], which
/// is what bounds the count.
fn advance_out_range(indent: &str) -> String {
    format!("{indent}outRangeCount++;\n")
}

/// The per-bar finite-input rejection for `Update`/`Peek`: one `double.IsFinite`
/// per scalar bar input, before the handle is touched.
///
/// The streaming tier's half of the boundary contract (see
/// `docs/streaming-api-design.md`). Batch does not filter — it computes on
/// whatever it is handed. A handle cannot do that, because its state is
/// retained: one non-finite bar poisons every recursive accumulator in it for
/// the rest of its life, long after the feed recovers.
///
/// The rejection changes nothing at all — the produced-bar count included.
/// Counting a bar the caller declined to commit is `Advance()`'s job.
///
/// The condition stays one test; which input failed is worked out only on the
/// throw path, so the accepting path is unchanged.
fn finite_bar_check(func: &FuncDef, indent: &str, what: &str) -> String {
    let bars = streaming::input_array_names(func);
    if bars.is_empty() {
        return String::new();
    }
    let n = base_name(func);
    let conds: Vec<String> = bars.iter().map(|b| format!("!double.IsFinite({b})")).collect();
    let cond = conds.join(" || ");
    let (last, rest) = bars.split_last().expect("non-empty");
    let mut name = format!("nameof({last})");
    for b in rest.iter().rev() {
        name = format!("!double.IsFinite({b}) ? nameof({b}) : {name}");
    }
    let throw = format!("throw Core.NonFiniteBar(\"{n}\", \"{what}\", {name});");
    format!("{indent}if( {cond} ) {throw}\n")
}


fn emit_update_peek_value_clone(o: &mut String, func: &FuncDef, commit: Option<&str>, frame: Option<&str>) {
    emit_update_method(o, func, commit);
    emit_peek_method(o, func, frame);
    emit_value_property(o, func);
    emit_clone_method(o, func);
}

// --- Update ------------------------------------------------------------------
fn emit_update_method(o: &mut String, func: &FuncDef, commit: Option<&str>) {
    let base = pascal_words(&base_name(func));
    let vt = value_surface_type(func);
    let (sig_bars, fwd_bars) = bar_params(func);
    let inputs = streaming::input_array_names(func);

    let mut d = XmlDoc::new();
    d.summary("Commit one closed bar, returning the new current value.");
    d.open("remarks");
    d.para(
        "Throws <see cref=\"System.ArgumentException\"/> if any bar value is not finite \
         (NaN or an infinity). That check runs before anything is written, so nothing \
         moves — <see cref=\"OutRange\"/> included — and <see cref=\"Value\"/> still \
         answers the previous value. Re-feed the bar when a corrected value arrives, or \
         call <see cref=\"Advance\"/> to count it and carry on; two handles on one feed \
         drift a bar apart if neither happens. This is \
         the one place the streaming tier is stricter than the batch API, which computes \
         on whatever it is given: a handle retains its state, so a single non-finite bar \
         would poison every later value it produces.",
    );
    d.para(
        "Throws <see cref=\"System.ArgumentException\"/> once <see cref=\"OutRange\"/> has \
         reached bar <see cref=\"Core.IndexMax\"/>, which no re-feed clears: the handle \
         has run out of index domain and only a shorter history can start a new one.",
    );
    d.close("remarks");
    for input in &inputs {
        d.param(input, &bar_param_desc(input));
    }
    d.returns("The value at the bar just committed.");
    o.push('\n');
    o.push_str(&d.render(6));
    let _ = writeln!(o, "      public {vt} Update( {sig_bars} )");
    let _ = writeln!(o, "      {{");
    o.push_str(&out_range_ceiling_guard(func, "         ", "update"));
    o.push_str(&finite_bar_check(func, "         ", "update"));
    match commit {
        Some(commit) => o.push_str(commit),
        None => {
            let _ = writeln!(o, "         core.{base}StepImpl(this, {fwd_bars});");
        }
    }
    // The accepted bar's own bump; a rejected bar is not counted at all.
    o.push_str(&advance_out_range("         "));
    let _ = writeln!(o, "         return {};", fresh_value_expr(func, ""));
    let _ = writeln!(o, "      }}");
}

// --- Peek ----------------------------------------------------------------------
fn emit_peek_method(o: &mut String, func: &FuncDef, frame: Option<&str>) {
    let class = stream_class_name(func);
    let vt = value_surface_type(func);
    let (sig_bars, _) = bar_params(func);
    let inputs = streaming::input_array_names(func);

    let mut d = XmlDoc::new();
    d.summary("Evaluate a forming bar without committing it.");
    d.open("remarks");
    d.para(
        "Bit-identical to what the next <see cref=\"Update\"/> with the same bar would \
         return — the same transition, with every store it would make carried in a local \
         instead. Never writes this handle, so peeks may run concurrently with each other.",
    );
    d.para(
        "It counts no bar, so it keeps answering past the <see cref=\"Core.IndexMax\"/> \
         ceiling <c>Update</c> stops at.",
    );
    d.close("remarks");
    for input in &inputs {
        d.param(input, &bar_param_desc(input));
    }
    d.returns("The value <see cref=\"Update\"/> would return for this bar, when it takes it.");
    o.push('\n');
    o.push_str(&d.render(6));
    let _ = writeln!(o, "      public {vt} Peek( {sig_bars} )");
    let _ = writeln!(o, "      {{");
    // Ahead of the frame, not left to the transition: a rejected bar must not
    // run any of it.
    o.push_str(&finite_bar_check(func, "         ", "peek"));
    let body = frame.expect("every tier emits a peek frame");
    let _ = writeln!(o, "         {class} sp = this;");
    o.push_str(body);
    let _ = writeln!(o, "         return {};", fresh_value_expr(func, ""));
    let _ = writeln!(o, "      }}");
}

// --- Value -----------------------------------------------------------------------
fn emit_value_property(o: &mut String, func: &FuncDef) {
    let vt = value_surface_type(func);

    let mut d = XmlDoc::new();
    d.summary(
        "The value at the last bar this stream counted — the bar <see cref=\"OutRange\"/> \
         ends on. The last history bar right after open, then whatever the latest \
         accepted <see cref=\"Update\"/> returned.",
    );
    d.open("remarks");
    d.para("<see cref=\"Peek\"/> does not change it.");
    d.close("remarks");
    o.push('\n');
    o.push_str(&d.render(6));
    let _ = writeln!(o, "      public {vt} Value => {};", fresh_value_expr(func, ""));
}

// --- Clone -----------------------------------------------------------------------
fn emit_clone_method(o: &mut String, func: &FuncDef) {
    let class = stream_class_name(func);

    let mut d = XmlDoc::new();
    d.summary(
        "An independent deep copy of this stream: both evolve separately from here on.",
    );
    d.returns("The new, independent handle.");
    o.push('\n');
    o.push_str(&d.render(6));
    let _ = writeln!(o, "      public {class} Clone()");
    let _ = writeln!(o, "      {{");
    let _ = writeln!(o, "         return new {class}(this);");
    let _ = writeln!(o, "      }}");
}

// ---------------------------------------------------------------------------
// StepImpl
// ---------------------------------------------------------------------------

/// Build the render context for stream-owned code (step bodies, captures).
///
/// `single_precision` is always false — the stream tier is double-only. The
/// double-address-of and float-input sets are empty (transitions carry no
/// out-params). `matype_map` holds every `enums.yaml` constant: open code
/// transcribes the batch prefix, which may compare a setting or an MA type.
fn stream_ctx<'a>(
    empty: &'a HashSet<String>,
    counter: &'a Cell<usize>,
    fma_sets: &'a FmaVarSets,
    enums: &HashMap<String, EnumDef>,
) -> CsRenderCtx<'a> {
    CsRenderCtx {
        single_precision: false,
        double_address_of_vars: empty,
        float_input_params: empty,
        inline_counter: counter,
        fma: Some(fma_sets),
        matype_map: build_matype_map(enums, crate::ir::Lang::CSharp),
        plain_selects: Cell::new(false),
        in_reduction_loop: Cell::new(false),
        loop_depth: Cell::new(0),
        batch: false,
        pooled: None,
        windows: None,
    }
}

/// The state fields a transition writes, and the transition with every mention
/// of them moved to a bare local.
///
/// A peek frame runs against the live handle, so anything it would store lives
/// in a local instead. The local keeps the field's OWN name: `stream_base`
/// strips the `sp.` qualifier before classifying an operand, so `sp.x` and `x`
/// fuse alike and any other spelling would move an FMA site.
///
/// `None` when a written field's bare name would collide with a bar input,
/// where the local would shadow the parameter rather than fail to compile.
fn localize_state_writes(
    func: &FuncDef,
    transition: &[Statement],
    extra: &[String],
    buffers: &[(String, bool)],
) -> Option<(Vec<String>, Vec<Statement>)> {
    fn note(e: &Expr, out: &mut BTreeSet<String>) {
        if let Expr::Var(v) = e {
            if let Some(bare) = v.strip_prefix("sp.") {
                out.insert(bare.to_string());
            }
        }
    }
    fn targets(list: &[Statement], out: &mut BTreeSet<String>) {
        for st in list {
            if let Statement::Assign { target, .. } = st {
                note(target, out);
                // A fixed-size array field is named through its subscript,
                // which the `Var` arm never sees.
                if let Expr::ArrayAccess(n, _) = target {
                    note(&Expr::Var(n.clone()), out);
                }
            }
            let inner: Vec<&[Statement]> = match st {
                Statement::While { body, .. }
                | Statement::DoWhile { body, .. }
                | Statement::For { body, .. }
                | Statement::Block { body } => vec![body.as_slice()],
                Statement::ForC { init, update, body, .. } => vec![
                    std::slice::from_ref(init.as_ref()),
                    std::slice::from_ref(update.as_ref()),
                    body.as_slice(),
                ],
                Statement::If { then_body, else_body, .. } => {
                    vec![then_body.as_slice(), else_body.as_slice()]
                }
                Statement::Switch { cases, default, .. } => {
                    let mut v: Vec<&[Statement]> = cases.iter().map(|(_, b)| b.as_slice()).collect();
                    v.push(default.as_slice());
                    v
                }
                _ => Vec::new(),
            };
            for b in inner {
                targets(b, out);
            }
        }
    }
    let mut written: BTreeSet<String> = extra.iter().cloned().collect();
    for st in transition {
        streaming::walk_stmt_exprs(st, &mut |top| {
            streaming::walk_expr(top, &mut |e| match e {
                Expr::PostIncrement(i)
                | Expr::PostDecrement(i)
                | Expr::PreIncrement(i)
                | Expr::PreDecrement(i) => note(i, &mut written),
                _ => {}
            });
        });
    }
    targets(transition, &mut written);
    for (b, _) in buffers {
        if let Some(bare) = b.strip_prefix("sp.") {
            written.remove(bare);
        }
    }
    let taken: BTreeSet<String> = streaming::input_array_names(func).into_iter().collect();
    if written.iter().any(|w| taken.contains(w)) {
        return None;
    }
    let bare: HashMap<String, String> =
        written.iter().map(|w| (format!("sp.{w}"), w.clone())).collect();
    let out = streaming::rewrite_stmts(
        transition,
        &|e| match e {
            Expr::Var(ref v) => bare.get(v).map_or(e, |b| Expr::Var(b.clone())),
            Expr::ArrayAccess(ref v, ref i) => match bare.get(v) {
                Some(b) => Expr::ArrayAccess(b.clone(), i.clone()),
                None => e,
            },
            other => other,
        },
        &|st| Some(st),
    );
    Some((written.into_iter().collect(), out))
}

/// The dual-mode identity short-circuit as a frame renders it: its write goes
/// to the output LOCAL, not the handle field, and its valueless exit answers a
/// value. It sits above the mode predicate, so the outputs it names are
/// declared by the frame rather than by either arm.
fn identity_branch_as_frame(func: &FuncDef, model: &StreamModel) -> Option<Vec<Statement>> {
    let st = streaming::identity_peek_branch(model, &CsStreamNames)?;
    let answer = fresh_value_expr(func, "");
    let bare: HashMap<String, String> = func
        .outputs
        .iter()
        .map(|o| (format!("sp.cur_{}", o.name), format!("cur_{}", o.name)))
        .collect();
    Some(streaming::rewrite_stmts(
        std::slice::from_ref(&st),
        &|e| match e {
            Expr::Var(ref v) => bare.get(v).map_or(e, |b| Expr::Var(b.clone())),
            other => other,
        },
        &|s| match s {
            Statement::Return { value: None } => Some(Statement::Return {
                value: Some(Expr::Var(answer.clone())),
            }),
            other => Some(other),
        },
    ))
}

/// The dispatch tier's peek frame: the step's switch with each arm entering the
/// callee's PUBLIC `Peek`. The sub-handle is only read, which is the point —
/// nothing here commits, so there is no copy to make.
#[allow(clippy::too_many_arguments)]
fn build_dispatch_peek_frame(
    func: &FuncDef,
    dp: &streaming::DispatchPlan,
    outputs: &[String],
    bar_args: &str,
    ctx: &CsRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let arms: Vec<&streaming::DispatchArm> = dp.arms.iter().filter(|a| a.supported).collect();
    dispatch_peek_frame_with(
        func, dp, &arms, outputs, ctx, enums, registry, helpers, 9,
        &|cls: &str, _: &streaming::DispatchArm| format!("(({cls}) sp.sub!).Peek({bar_args})"),
    )
}

/// [`build_dispatch_peek_frame`] over `arms` at `indent`, each arm's value
/// coming from `call` (given the callee's handle class).
#[allow(clippy::too_many_arguments)]
fn dispatch_peek_frame_with(
    func: &FuncDef,
    dp: &streaming::DispatchPlan,
    arms: &[&streaming::DispatchArm],
    outputs: &[String],
    ctx: &CsRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    indent: usize,
    call: &dyn Fn(&str, &streaming::DispatchArm) -> String,
) -> String {
    let p = " ".repeat(indent);
    let mut f = String::new();
    for out in &func.outputs {
        let cty = out_cs_type(func, &out.name);
        let zero = if cty == "int" { "0" } else { "0.0" };
        let _ = writeln!(f, "{p}{cty} cur_{} = {zero};", out.name);
    }
    if let Some(idp) = &dp.identity {
        let cond = params_on_state(func, &idp.condition);
        let cond = render_predicate(&cond, ctx, registry, helpers);
        let _ = writeln!(f, "{p}if( {cond} ) {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(f, "{p}   cur_{out} = {inp};");
        }
        let _ = writeln!(f, "{p}   return {};", fresh_value_expr(func, ""));
        let _ = writeln!(f, "{p}}}");
    }
    let _ = writeln!(f, "{p}switch( sp.{} )", dp.param);
    let _ = writeln!(f, "{p}{{");
    for arm in arms {
        let label = render_csharp_switch_label(&arm.label, enums);
        let cls = callee_stream_class(registry, &arm.callee);
        let _ = writeln!(f, "{p}case {label}: {{");
        if arm.out_map.len() == 1 {
            let streaming::OutSlot::Forward(k) = arm.out_map[0] else {
                panic!("single-output arm cannot discard its only slot")
            };
            let _ = writeln!(f, "{p}   cur_{} = {};", outputs[k], call(&cls, arm));
        } else {
            let vt = callee_value_type(registry, &arm.callee);
            let _ = writeln!(f, "{p}   {vt} subValue = {};", call(&cls, arm));
            for (i, slot) in arm.out_map.iter().enumerate() {
                if let streaming::OutSlot::Forward(k) = slot {
                    let _ = writeln!(
                        f,
                        "{p}   cur_{} = subValue.{};",
                        outputs[*k],
                        callee_value_member(registry, &arm.callee, i)
                    );
                }
            }
        }
        let _ = writeln!(f, "{p}   break;");
        let _ = writeln!(f, "{p}}}");
    }
    let _ = writeln!(f, "{p}default:");
    let _ = writeln!(f, "{p}   break; /* unreachable: open rejects arms without a sub-stream */");
    let _ = writeln!(f, "{p}}}");
    f
}

/// [`peek_frame_arm_named`] for the tiers whose transition uses the ordinary
/// stream names.
#[allow(clippy::too_many_arguments)]
fn peek_frame_arm(
    func: &FuncDef,
    model: &StreamModel,
    fields: &[Field],
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    indent: usize,
    predeclared: &BTreeSet<String>,
) -> Option<String> {
    peek_frame_arm_named(
        func, model, &CsStreamNames, fields, step_settings, stream_fma, enums, registry, helpers,
        counter, indent, predeclared, EventFrame::Whole,
    )
}

/// One model's peek frame: the transition rewritten to commit nothing, run
/// against the live handle at `indent`. `None` where it cannot be built, which
/// the caller turns into a panic — every tier emits a frame.
#[allow(clippy::too_many_arguments)]
fn peek_frame_arm_named(
    func: &FuncDef,
    model: &StreamModel,
    names: &dyn streaming::NameMap,
    fields: &[Field],
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    indent: usize,
    predeclared: &BTreeSet<String>,
    ev: EventFrame,
) -> Option<String> {
    let pad = " ".repeat(indent);
    let transition = streaming::build_transition(model, names).ok()?;
    let transition = periodic::frame_transition(model, transition, names, ev);
    let pt = if names.tape().is_some() {
        streaming::tape_peek_transition(model, names, &transition, None)
    } else {
        streaming::peek_transition_widest(model, names, &transition, None)
    }
    .ok()?;
    let bufs = streaming::transition_buffers(model, names);
    let (locals, body_ir) = localize_state_writes(func, &pt.body, &[], &bufs)?;
    // The transition's own early exit — the param-degenerate identity
    // short-circuit — is valueless, because a step returns `void`. Inline in
    // `Peek` it exits a method that answers a value.
    let answer = fresh_value_expr(func, "");
    let body_ir = streaming::rewrite_stmts(&body_ir, &|e| e, &|st| match st {
        Statement::Return { value: None } => Some(Statement::Return {
            value: Some(Expr::Var(answer.clone())),
        }),
        other => Some(other),
    });
    let types: HashMap<&str, &str> =
        fields.iter().map(|(n, t, _)| (n.as_str(), t.as_str())).collect();

    let mut out = String::new();
    // A peek commits nothing, so the previous bar's output is never an input
    // to the transition (issue #343): only what the frame may read before
    // writing it takes a value here.
    let outputs: BTreeSet<String> = func.outputs.iter().map(|o| format!("cur_{}", o.name)).collect();
    let frame_locals: BTreeSet<String> = model.temps.iter().map(|(n, _)| n.clone())
        .chain(locals.iter().filter(|n| !predeclared.contains(*n)).cloned())
        .chain(pt.shadows.iter().flat_map(|sh| [sh.slot_var.clone(), sh.val_var.clone()]))
        .chain(pt.slot_temps.iter().cloned())
        .collect();
    let body_ir = super::local_init::drop_dead_stores(&body_ir, &frame_locals, &outputs.union(predeclared).cloned().collect());
    let mentioned = super::local_init::names_in(&body_ir);
    let unassigned = super::local_init::read_unassigned(&body_ir, &outputs, &outputs);
    let value = |name: &str, v: &str| if unassigned.contains(name) { format!(" = {v}") } else { String::new() };
    for (name, ty) in &streaming::temps_used(&model.temps, &body_ir) {
        let (cty, default) = field_type_and_default(ty);
        let _ = writeln!(out, "{pad}{cty} {name}{};", value(name, &default));
    }
    for name in &locals {
        if predeclared.contains(name) || !(mentioned.contains(name) || outputs.contains(name)) {
            continue;
        }
        let cty = types.get(name.as_str()).copied()?;
        // A C# array field is a reference: taking it plain would write the
        // handle through it. Allocate and `Array.Copy` rather than `Clone()`,
        // the same shape the copy constructor states its case for.
        if let Some(elem) = cty.strip_suffix("[]") {
            let _ = writeln!(out, "{pad}{cty} {name} = new {elem}[sp.{name}.Length];");
            let _ = writeln!(out, "{pad}Array.Copy( sp.{name}, {name}, sp.{name}.Length );");
        } else {
            let _ = writeln!(out, "{pad}{cty} {name}{};", value(name, &format!("sp.{name}")));
        }
    }
    for (k, sh) in pt.shadows.iter().enumerate() {
        let (t, z) = if sh.int_elem { ("int", "0") } else { ("double", "0.0") };
        if streaming::declares_slot(&pt.shadows, k) {
            let _ = writeln!(out, "{pad}int {}{};", sh.slot_var, value(&sh.slot_var, "-1"));
        }
        let _ = writeln!(out, "{pad}{t} {}{};", sh.val_var, value(&sh.val_var, z));
    }
    for t in &pt.slot_temps {
        let _ = writeln!(out, "{pad}int {t}{};", value(t, "0"));
    }
    for s in step_settings {
        let _ = writeln!(out, "{pad}int {s}_rangeType = sp.cs_{s}_rangeType;");
        let _ = writeln!(out, "{pad}int {s}_avgPeriod = sp.cs_{s}_avgPeriod;");
        let _ = writeln!(out, "{pad}double {s}_factor = sp.cs_{s}_factor;");
    }
    let empty = HashSet::new();
    let peek_fma = stream_fma.for_peek();
    let ctx = stream_ctx(&empty, counter, &peek_fma, enums);
    for s in &body_ir {
        out.push_str(&render_statement_ctx(s, indent, &ctx, enums, registry, helpers));
    }
    Some(out)
}

/// `private void <base>StepImpl( <Class> sp, double bar... )` — the one
/// per-bar transition; `Update` runs it on live state, `Peek` on a copy.
///
/// It stays a method on `Core` rather than on the handle because transcribed
/// bodies render unstable-period reads as `this.UnstableCount((int)FuncUnstId.X, ..)`,
/// which only compiles inside a `Core` instance method.
#[allow(clippy::too_many_arguments)]
fn emit_step(
    o: &mut String,
    func: &FuncDef,
    kind: &str,
    model: &StreamModel,
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    inline: bool,
    ev: EventFrame,
) {
    emit_step_sig(o, func, kind, inline);
    emit_step_body(
        o, func, model, &CsStreamNames, step_settings, stream_fma, enums, registry, helpers,
        counter, 6, ev,
    );
    let _ = writeln!(o, "   }}");
}

/// The step signature line, shared by every tier (dispatch/period-bank steps
/// hand-roll their bodies but keep the identical surface).
fn emit_step_sig(o: &mut String, func: &FuncDef, kind: &str, inline: bool) {
    let base = pascal_words(&base_name(func));
    let class = stream_class_name(func);
    let (sig_bars, _) = bar_params(func);
    // Without a profile RyuJIT decides on the IL's size, and a few state fields
    // put a step of a dozen instructions past it. Asked of every step, it more
    // than doubles a candlestick's time and undoes STOCHF's, which inlines MA's.
    let _ = writeln!(o);
    if inline {
        let _ = writeln!(o, "   [MethodImpl(MethodImplOptions.AggressiveInlining)]");
    }
    let _ = writeln!(o, "   private void {base}{kind}StepImpl( {class} sp, {sig_bars} )");
    let _ = writeln!(o, "   {{");
}

/// One model's per-bar step body at a given indent: temp decls, the
/// candle-snapshot unpacking, and the rendered transition.
#[allow(clippy::too_many_arguments)]
fn emit_step_body(
    o: &mut String,
    _func: &FuncDef,
    model: &StreamModel,
    names: &dyn streaming::NameMap,
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    indent: usize,
    ev: EventFrame,
) {
    let pad = " ".repeat(indent);
    let transition = streaming::build_transition(model, names)
        .unwrap_or_else(|e| panic!("streaming transition: {e}"));
    let transition = periodic::frame_transition(model, transition, names, ev);
    let unassigned = super::local_init::read_unassigned(&transition, &BTreeSet::new(), &BTreeSet::new());
    let mut temps = streaming::step_temps(model, names.tape().as_ref());
    if ev == EventFrame::Hot {
        temps = streaming::temps_used(&temps, &transition);
    }
    for (name, ty) in &temps {
        let (cty, default) = field_type_and_default(ty);
        let value = if unassigned.contains(name) { format!(" = {default}") } else { String::new() };
        let _ = writeln!(o, "{pad}{cty} {name}{value};");
    }
    // Candle settings from the open-time snapshot (never the live table). The
    // local NAMES are load-bearing: `fma::expr_is_float_typed` types an operand
    // float by the `_factor` SUFFIX, and these three are emitted as text, never
    // as IR VarDecls, so nothing else types them. Renaming one flips the FMA
    // fusion sites on 57 candlestick functions — ~1 ULP, invisible to every
    // structural gate.
    for s in step_settings {
        let _ = writeln!(o, "{pad}int {s}_rangeType = sp.cs_{s}_rangeType;");
        let _ = writeln!(o, "{pad}int {s}_avgPeriod = sp.cs_{s}_avgPeriod;");
        let _ = writeln!(o, "{pad}double {s}_factor = sp.cs_{s}_factor;");
    }

    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    for s in &transition {
        o.push_str(&render_statement_ctx(s, indent, &ctx, enums, registry, helpers));
    }
}

/// The identity short-circuit at the top of a dual-mode step, above the mode
/// predicate. Rendered from [`streaming::identity_step_branch`], never
/// hand-typed: the batch predicate is `optInTimePeriod <= 1 || ...`, and a
/// hand-typed `== 1` is a value divergence at period 0.
fn emit_identity_step_branch(
    o: &mut String,
    model: &StreamModel,
    ctx: &CsRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    indent: usize,
) {
    if let Some(s) = streaming::identity_step_branch(model, &CsStreamNames) {
        o.push_str(&render_statement_ctx(&s, indent, ctx, enums, registry, helpers));
    }
}


// ---------------------------------------------------------------------------
// Open transcription
// ---------------------------------------------------------------------------

/// The output/input and output/output aliasing rejects, as two conditions.
///
/// The first is the same buffer, one start address, which every language
/// refuses ahead of the history check. The second is a partial overlap, which
/// only C# can see: it is tested once the history is known to be long enough,
/// so a call with a too-short history answers `InsufficientHistory` here as it
/// does in C and Java.
///
/// The partial test is not only about the reject. Several transcribed bodies
/// branch on series identity as part of the ALGORITHM (BBANDS elects its scratch
/// with `if (inReal == outRealUpperBand)`), and on a partially-overlapping pair
/// that test is false while the buffers do in fact collide, so the body would
/// take the wrong arm and write through its own input. Rejecting overlap before
/// any body runs is what keeps those branches sound.
fn alias_conditions(func: &FuncDef, inputs: &[String]) -> Option<(String, String)> {
    let outs: Vec<&str> = func.outputs.iter().map(|out| out.name.as_str()).collect();
    let ty = |o: &str| if out_is_int(func, o) { "int" } else { "double" };
    let mut same: Vec<String> = Vec::new();
    let mut partial: Vec<String> = Vec::new();
    for out in &outs {
        for input in inputs {
            // Every declared input is a real series, so a mismatch here is
            // exactly the int-output-vs-real-input case.
            same.push(super::common::csharp_same_buffer_expr(out, ty(out), input, "double"));
            partial.push(super::common::csharp_overlap_expr(out, ty(out), input, "double", false));
        }
    }
    for i in 0..outs.len() {
        for b in &outs[i + 1..] {
            same.push(super::common::csharp_same_buffer_expr(outs[i], ty(outs[i]), b, ty(b)));
            partial.push(super::common::csharp_output_alias_expr(outs[i], ty(outs[i]), b, ty(b)));
        }
    }
    if same.is_empty() {
        None
    } else {
        Some((same.join(" || "), partial.join(" || ")))
    }
}

/// [`alias_conditions`] as rejects that answer a code, for a hand-rolled
/// RetCode-returning fill body (the two exempt tiers). The history is long
/// enough to open exactly when it holds more bars than the lookback.
fn alias_reject(func: &FuncDef, inputs: &[String]) -> String {
    let Some((same, partial)) = alias_conditions(func, inputs) else {
        return String::new();
    };
    let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let mut s = String::new();
    let _ = writeln!(s, "      if( {same} ) {{");
    let _ = writeln!(s, "         return RetCode.BadParam;");
    let _ = writeln!(s, "      }}");
    let _ = writeln!(
        s,
        "      if( {}.Length > {}Lookback({}) && ( {partial} ) ) {{",
        inputs[0],
        pascal_words(&func.name),
        lb_args.join(", ")
    );
    let _ = writeln!(s, "         return RetCode.BadParam;");
    let _ = writeln!(s, "      }}");
    s
}

/// The `out int` seeding prologue. Every `out` parameter must be definitely
/// assigned on every return path (CS0177), and both bodies below reject before
/// the transcribed body assigns either. Zero matches the C server's
/// zero-initialised locals and Java's fresh `MInteger`s, so nothing observable
/// changes — the batch tier seeds identically.
fn emit_out_meta_seed(o: &mut String) {
    let _ = writeln!(o, "      outBegIdx = 0;");
    let _ = writeln!(o, "      outNBElement = 0;");
}

/// Output mode for the open family (mirrors `c_stream` / `java_stream`).
/// `Core` is the strided transcription: output writes are subscripted
/// `out[<idx> * outStride]`, so the filling entries pass stride 1 and the
/// caller's arrays while `OpenInternal` passes stride 0 and a one-element sink
/// whose slot 0 ends holding the last history value, unless a sink frame serves
/// it.
/// `Scalar`/`Fill`/`FillInternal` survive as signature selectors for the two
/// exempt tiers (`Dispatch`, `PeriodBank`), which hand-roll a body per entry.
#[derive(Clone, Copy, PartialEq, Eq)]
enum OutMode {
    Scalar,
    Fill,
    /// `Fill` anchored at a caller-supplied `startIdx` — the composed-open
    /// fusion seam (issue #192).
    FillInternal,
    Core,
}

/// `<idx>` → `<idx> * outStride`, as IR.
fn scale_by_stride(idx: Expr) -> Expr {
    Expr::BinOp(
        Box::new(idx),
        crate::ir::BinOp::Mul,
        Box::new(Expr::Var("outStride".to_string())),
    )
}

/// Map a batch return-code variable for the open body. Early SUCCESS returns
/// (the no-data guard) become
/// `InsufficientHistory`, which the wrapper types as
/// `InsufficientHistoryException`. Everything else passes through.
fn map_open_return(v: &str) -> String {
    match v {
        "SUCCESS" | "TA_SUCCESS" => "InsufficientHistory".to_string(),
        other => other.to_string(),
    }
}

/// Where an open's output writes land.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Stride {
    /// `outStride`, a parameter.
    Param,
    /// The one-element sink of the stride-0 frame.
    Zero,
}

impl Stride {
    /// Output `name` at the write that holds bar `bar` of the fill.
    fn out_at(self, name: &str, bar: &str) -> String {
        match self {
            Stride::Param => format!("{name}[({bar}) * outStride]"),
            Stride::Zero => format!("{name}[0]"),
        }
    }
}

/// Transcribe a batch body region for the C# open: output-array writes scaled by
/// `outStride` (unless `strided` is false: then every output index stays plain),
/// previous-output feedback reads scaled the same way, early-success returns
/// mapped, the final top-level return dropped (capture + `return RetCode.Success`
/// replace it), and the body's own dead identity branch deleted.
fn build_open_body_cs(model: &StreamModel, body: &[Statement], strided: bool) -> Vec<Statement> {
    let outputs = model.outputs.clone();
    let fb_outputs = model.out_feedback.clone();
    let fe = move |e: Expr| -> Expr {
        match e {
            // Previous-output feedback read, scaled like the writes: at stride 0
            // it reads slot 0, which still holds the previous bar's value.
            Expr::ArrayAccess(nm, idx)
                if strided && fb_outputs.contains(&nm) && streaming::is_prev_output_read(&idx) =>
            {
                Expr::ArrayAccess(nm, Box::new(scale_by_stride(*idx)))
            }
            other => other,
        }
    };
    let fs = move |s: Statement| -> Option<Statement> {
        match s {
            Statement::Assign {
                target: Expr::ArrayAccess(nm, idx),
                value,
                compound,
            } if outputs.contains(&nm) => Some(Statement::Assign {
                target: Expr::ArrayAccess(nm, Box::new(if strided { scale_by_stride(*idx) } else { *idx })),
                value,
                compound,
            }),
            Statement::Return { value } => {
                let mapped = match value {
                    Some(Expr::Var(v)) => Some(Expr::Var(map_open_return(&v))),
                    other => panic!("stream open: unexpected return shape {other:?}"),
                };
                Some(Statement::Return { value: mapped })
            }
            other => Some(other),
        }
    };

    let mut body: Vec<Statement> = body.to_vec();
    if matches!(body.last(), Some(Statement::Return { .. })) {
        body.pop();
    }
    let body = streaming::strip_identity_branch(&body, model.identity.as_ref());
    streaming::rewrite_stmts(&body, &fe, &fs)
}

/// The open-body emitter: the merged `private RetCode <base>OpenImpl(...)`.
/// Answers whether it also emitted a sink frame.
#[allow(clippy::too_many_arguments)]
fn emit_open_body(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    body: &[Statement],
    fields: &[Field],
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) -> bool {
    let sink = sink_frame_body(func, model, body, registry, helpers);
    emit_open_body_sig(o, func, OutMode::Core);
    emit_out_meta_seed(o);
    let open_body = cleanup_open_body(&build_open_body_cs(model, body, true), registry);
    emit_open_prologue(o, func, &open_body, model, enums, registry, helpers, counter, stream_fma);
    emit_identity_fast_path(o, func, model, fields, registry, helpers, stream_fma, counter, enums);
    emit_open_region(
        o, func, &open_body, enums, registry, helpers, counter, stream_fma, &[], &HashSet::new(),
        &mut |o: &mut String| {
            emit_capture(
                o, func, model, &model.state, step_settings, registry, helpers, stream_fma, counter,
                Some(CurSource::Out(Stride::Param)), "", enums,
            );
        },
    );
    let _ = writeln!(o, "      return RetCode.Success;");
    let _ = writeln!(o, "   }}");
    let Some(sink) = sink else { return false };
    emit_sink_frame(o, func, model, &sink, step_settings, stream_fma, enums, registry, helpers, counter);
    true
}

/// An opener's stride-0 region, from [`super::open_frames::sink_body`]
/// over its unstrided region. `None` leaves stride 0 to the strided body.
fn sink_frame_body(
    func: &FuncDef,
    model: &StreamModel,
    body: &[Statement],
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Option<Vec<Statement>> {
    if !super::open_frames::is_framed(model) {
        return None;
    }
    let fill = cleanup_open_body(&build_open_body_cs(model, body, false), registry);
    let outputs: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let pure = |n: &str| super::open_frames::is_pure_call(n, helpers);
    super::open_frames::sink_body(&fill, &outputs, &pure)
}

/// `<Base>OpenSinkFrame`: `OpenInternal`'s opener, which runs `OpenImpl`'s
/// checks itself.
#[allow(clippy::too_many_arguments)]
fn emit_sink_frame(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    sink: &[Statement],
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    emit_sink_frame_sig(o, func);
    emit_out_meta_seed(o);
    emit_body_decls(o, func, sink);
    emit_open_head(o, func, &model.outputs);
    emit_open_validation(o, func, OutMode::Core, enums);
    emit_anchor_guard(o);
    emit_extras_and_candle(o, func, sink, registry, helpers, counter, stream_fma, enums);
    emit_open_region(
        o, func, sink, enums, registry, helpers, counter, stream_fma, &[], &HashSet::new(),
        &mut |o: &mut String| {
            emit_capture(
                o, func, model, &model.state, step_settings, registry, helpers, stream_fma, counter,
                Some(CurSource::Out(Stride::Zero)), "", enums,
            );
        },
    );
    let _ = writeln!(o, "      return RetCode.Success;");
    let _ = writeln!(o, "   }}");
}

/// The sink frame's signature: `Core`'s without the stride.
fn emit_sink_frame_sig(o: &mut String, func: &FuncDef) {
    let base = pascal_words(&base_name(func));
    let class = stream_class_name(func);
    let mut params: Vec<String> = vec![format!("{class} sp")];
    for input in streaming::input_array_names(func) {
        params.push(format!("{} {input}", cs_series_in("double")));
    }
    params.push("int startIdx".to_string());
    for p in &func.optional_inputs {
        params.push(format!("{} {}", opt_param_type_str(p), p.name));
    }
    push_out_tail(&mut params, func);
    o.push('\n');
    let _ = writeln!(o, "   private RetCode {base}OpenSinkFrame( {} )", params.join(", "));
    let _ = writeln!(o, "   {{");
}

/// The open-body signature. `Scalar` takes sp + inputs + startIdx + opts;
/// `Fill` takes sp + inputs + opts + the batch output tail (no startIdx —
/// pinning bar 0 is what makes the fill bit-exact); `Core` takes both, plus the
/// stride.
fn emit_open_body_sig(o: &mut String, func: &FuncDef, mode: OutMode) {
    let base = pascal_words(&base_name(func));
    let class = stream_class_name(func);
    let mut params: Vec<String> = vec![format!("{class} sp")];
    for input in streaming::input_array_names(func) {
        params.push(format!("{} {input}", cs_series_in("double")));
    }
    if mode == OutMode::Scalar || mode == OutMode::Core {
        params.push("int startIdx".to_string());
    }
    for p in &func.optional_inputs {
        params.push(format!("{} {}", opt_param_type_str(p), p.name));
    }
    let name = match mode {
        // Exempt tiers only: their plain-open body IS their numerics, so it
        // wears the same `OpenImpl` name a merged tier's `Core` does. The two
        // are never emitted for the same function.
        OutMode::Scalar => format!("{base}OpenImpl"),
        // The merged worker: both entry points' inputs, plus the stride that
        // selects where the per-bar writes land.
        OutMode::Core => {
            push_out_tail(&mut params, func);
            params.push("int outStride".to_string());
            format!("{base}OpenImpl")
        }
        OutMode::Fill => {
            push_out_tail(&mut params, func);
            format!("{base}OpenAndFillImpl")
        }
        OutMode::FillInternal => {
            params.insert(
                1 + streaming::input_array_names(func).len(),
                "int startIdx".to_string(),
            );
            push_out_tail(&mut params, func);
            format!("{base}OpenAndFillInternalImpl")
        }
    };
    let _ = writeln!(o, "\n   private RetCode {name}( {} )", params.join(", "));
    let _ = writeln!(o, "   {{");
}

/// `out int outBegIdx, out int outNBElement, <out arrays...>`.
fn push_out_tail(params: &mut Vec<String>, func: &FuncDef) {
    params.push("out int outBegIdx".to_string());
    params.push("out int outNBElement".to_string());
    for out in &func.outputs {
        params.push(format!("{} {}", out_cs_param_type(func, &out.name), out.name));
    }
}

/// Declarations + validation head shared by both open bodies: the transcribed
/// body's VarDecls (address-of / MAType aware, mirroring the batch renderer),
/// history metadata, input-length validation, optional-param validation,
/// private-extra-param locals and candle unpacking.
#[allow(clippy::too_many_arguments)]
fn emit_open_prologue(
    o: &mut String,
    func: &FuncDef,
    open_body: &[Statement],
    model: &StreamModel,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    stream_fma: &FmaVarSets,
) {
    emit_body_decls(o, func, open_body);
    emit_open_head(o, func, &model.outputs);
    emit_open_validation(o, func, OutMode::Core, enums);
    emit_anchor_guard(o);
    emit_extras_and_candle(o, func, open_body, registry, helpers, counter, stream_fma, enums);
}

/// The anchor has to land inside the history — see `c_stream::emit_anchor_guard`
/// for why the transcribed bodies cannot be relied on for this (only 137 of 174
/// carry TA-Lib's "make sure there is still something to evaluate" preamble, and
/// the rest run `while nbBar != 0` on a count that went negative). At anchor 0 it
/// is rule rS7 for an empty history.
fn emit_anchor_guard(o: &mut String) {
    let _ = writeln!(o, "      if( startIdx >= historyLen ) {{");
    let _ = writeln!(o, "         outBegIdx = 0;");
    let _ = writeln!(o, "         outNBElement = 0;");
    let _ = writeln!(o, "         return RetCode.InsufficientHistory;");
    let _ = writeln!(o, "      }}");
}

/// The transcribed body's VarDecls, including CIRCBUF prologs.
///
/// Unlike Java there is no `MInteger` arm: an `int` taken by address stays a
/// plain `int` local and only its call-argument site changes (to `out name`).
/// `collect_address_of_vars` is still computed — it is what
/// `collect_double_address_of_vars` needs to tell a real out-param from an int
/// one.
fn emit_body_decls(o: &mut String, func: &FuncDef, open_body: &[Statement]) {
    let address_of_vars = collect_address_of_vars(open_body);
    let matype_params: HashSet<String> = func
        .optional_inputs
        .iter()
        .filter(|p| matches!(&p.param_type, ParamType::Enum(n) if n == "MAType"))
        .map(|p| p.name.clone())
        .collect();
    let matype_vars = collect_matype_vars(open_body, &matype_params);
    let double_address_of_vars = collect_double_address_of_vars(open_body, &address_of_vars);

    // Every local may be copied into the handle once the body is done.
    let declared: std::collections::BTreeSet<String> =
        open_body.iter().filter_map(|s| if let Statement::VarDecl { name, .. } = s { Some(name.clone()) } else { None }).collect();
    let unassigned = super::local_init::read_unassigned(open_body, &declared, &std::collections::BTreeSet::new());
    for stmt in open_body {
        if let Statement::CircBuf(CircBuf::Prolog { id, layout, static_size }) = stmt {
            for (arr, t) in circbuf_arrays(id, layout) {
                let elem = if matches!(t, VarType::Integer) { "int" } else { "double" };
                // `= []` rather than Java's bare declaration: the prolog only
                // declares, the allocation is a separate statement, and a
                // dual-mode arm can carry the prolog (it sits in the shared
                // prologue) without the allocation — HMA's short-period arm
                // never touches `dRing`, which is CS0168 (declared and never
                // used), an error under this csproj.
                let _ = writeln!(o, "      {elem}[] {arr} = [];");
            }
            let _ = writeln!(o, "      int {id}_Idx = 0;");
            if super::common::circbuf_bound_is_static(open_body, id) {
                let _ = writeln!(o, "      int maxIdx_{id} = ({static_size})-1;");
            } else {
                let _ = writeln!(o, "      int maxIdx_{id} = 0;");
            }
            continue;
        }
        if let Statement::VarDecl { var_type, name, .. } = stmt {
            let zero = if unassigned.contains(name) { " = 0" } else { "" };
            let cs_decl = if matype_vars.contains(name) {
                format!("MAType {name}")
            } else if double_address_of_vars.contains(name) {
                format!("double[] {name} = new double[1]")
            } else {
                match var_type {
                    VarType::Real => format!("double {name}{zero}"),
                    VarType::Integer | VarType::Index => format!("int {name}{zero}"),
                    VarType::RealArray(size) => format!("double[] {name} = new double[{size}]"),
                    VarType::IntArray(size) => format!("int[] {name} = new int[{size}]"),
                    _ => format!("{} {name}", cs_type_str(var_type)),
                }
            };
            let _ = writeln!(o, "      {cs_decl};");
        }
    }
}

/// History metadata. `startIdx` and the out-meta pair are real parameters of the
/// core, so it declares neither.
fn emit_open_head(o: &mut String, func: &FuncDef, _outputs: &[String]) {
    let inputs = streaming::input_array_names(func);
    let first = &inputs[0];
    let _ = writeln!(o, "      int historyLen = {first}.Length;");
    let _ = writeln!(o, "      int endIdx = historyLen - 1;");
}

/// Input-length + optional-param validation, and the Fill-mode aliasing guards.
fn emit_open_validation(
    o: &mut String,
    func: &FuncDef,
    mode: OutMode,
    enums: &HashMap<String, EnumDef>,
) {
    let inputs = streaming::input_array_names(func);
    let first = &inputs[0];
    // An empty history is not refused here: it is rule rS7, answered after
    // every argument check by the anchor guard or the tier's own history check.
    // The fill covers bars 0..historyLen-1, so its last bar is an index like any
    // other and IndexMax bounds it too (#180). Without this the streaming entry
    // points would compute over exactly the ranges the batch call refuses, and
    // the two are required to agree bit for bit.
    let _ = writeln!(o, "      if( historyLen > IndexMax + 1 ) {{");
    let _ = writeln!(o, "         return RetCode.OutOfRangeEndIndex;");
    let _ = writeln!(o, "      }}");
    let mismatches: Vec<String> = inputs[1..]
        .iter()
        .map(|extra| format!("{extra}.Length != {first}.Length"))
        .collect();
    if !mismatches.is_empty() {
        let _ = writeln!(o, "      if( {} ) {{", mismatches.join(" || "));
        let _ = writeln!(o, "         return RetCode.BadParam;");
        let _ = writeln!(o, "      }}");
    }
    o.push_str(&emit_opt_param_validation(func, "RetCode.BadParam", enums));
    if mode == OutMode::Fill {
        o.push_str(&alias_reject(func, &inputs));
    }
}

/// Private-extra-param locals (after default substitution) + candle unpacking
/// (batch-verbatim: open reads the live settings; only the step reads the
/// snapshot).
fn emit_extras_and_candle(
    o: &mut String,
    func: &FuncDef,
    open_body: &[Statement],
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
) {
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    for (name, c_type) in &func.private_extra_params {
        let init = func
            .private_param_init
            .iter()
            .find(|(pn, _)| pn == name)
            .map_or_else(
                || panic!("{}: no init for private param {name}", func.name),
                |(_, e)| render_expr(e, &ctx, registry, helpers),
            );
        let _ = writeln!(o, "      {} {name} = {init};", extra_param_cs_type(c_type));
    }
    let candle_used = detect_candle_settings(open_body);
    if !candle_used.is_empty() {
        o.push_str(&crate::candle_settings::emit_csharp_unpacking(&candle_used, 6));
    }
}

/// This backend's IR cleanup sequence — `java_stream::cleanup_open_body`'s twin,
/// with this backend's own admission test. See it for why the sequence runs
/// where the body is BUILT and what `INSUFFICIENT_HISTORY` answers; the C#
/// stake in the first is CS0219 on an orphaned local, which
/// `TreatWarningsAsErrors` makes a build failure.
fn cleanup_open_body(body: &[Statement], registry: &Registry) -> Vec<Statement> {
    let admits = |f: &str, a: &[Expr]| super::csharp::cross_call_split(f, a, registry).is_some();
    let folded =
        super::ir_cleanup::drop_answered_cross_call_guards(body, &admits, Some("InsufficientHistory"));
    let folded = super::ir_cleanup::drop_deallocation(&folded);
    super::ir_cleanup::drop_inert_guards(&folded)
}

/// Render the transcribed open region: VarDecl initializations then the
/// statements, with tier inserts (composed sub-opens) spliced by index, then
/// `tail`: once inside each range-type copy.
#[allow(clippy::too_many_arguments)]
fn emit_open_region(
    o: &mut String,
    func: &FuncDef,
    open_body: &[Statement],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    stream_fma: &FmaVarSets,
    inserts: &[(usize, String)],
    replaced: &HashSet<usize>,
    tail: &mut dyn FnMut(&mut String),
) {
    let address_of_vars = collect_address_of_vars(open_body);
    let double_address_of_vars = collect_double_address_of_vars(open_body, &address_of_vars);
    let empty = HashSet::new();
    let ctx = CsRenderCtx {
        single_precision: false,
        double_address_of_vars: &double_address_of_vars,
        float_input_params: &empty,
        inline_counter: counter,
        fma: Some(stream_fma),
        matype_map: build_matype_map(enums, crate::ir::Lang::CSharp),
        plain_selects: Cell::new(false),
        in_reduction_loop: Cell::new(false),
        loop_depth: Cell::new(0),
        batch: false,
        pooled: None,
        windows: None,
    };

    // VarDecl initializations (mirrors gen_func_inner).
    for stmt in open_body {
        if let Statement::VarDecl { name, init: Some(init), .. } = stmt {
            let mut hoisted_vec = Vec::new();
            let mut cnt = counter.get();
            let new_init =
                hoist_block_helpers(init, helpers, &mut hoisted_vec, &mut cnt, CANDLE_FNS);
            counter.set(cnt);
            o.push_str(&render_hoisted_blocks(
                &hoisted_vec, 6, &ctx, enums, registry, helpers,
            ));
            let init_str = render_expr(&new_init, &ctx, registry, helpers);
            if double_address_of_vars.contains(name) {
                let _ = writeln!(o, "      {name}[0] = {init_str};");
            } else {
                let _ = writeln!(o, "      {name} = {init_str};");
            }
        }
    }

    let copies = if inserts.is_empty() && replaced.is_empty() {
        super::csharp::range_type_copies(open_body, func)
    } else {
        None
    };
    if let Some(copies) = copies {
        let render = |o: &mut String, stmts: &[Statement]| {
            for stmt in stmts {
                if !matches!(stmt, Statement::VarDecl { .. }) {
                    o.push_str(&render_statement_ctx(stmt, 6, &ctx, enums, registry, helpers));
                }
            }
        };
        render(o, &copies.head);
        let count = counter.get();
        for (k, arm) in copies.arms.iter().enumerate() {
            counter.set(count);
            o.push_str(&super::csharp::open_range_type_arm(k, arm, "      "));
            let mut a = String::new();
            render(&mut a, &arm.body);
            tail(&mut a);
            o.push_str(&indent_block(&a, 3));
        }
        let _ = writeln!(o, "      }}");
        return;
    }

    for (i, stmt) in open_body.iter().enumerate() {
        // Composed tier: sub-stream opens splice in IMMEDIATELY before the batch
        // call that consumes their series (order is the contract — in-place
        // smoothing overwrites the raw series right after).
        for (at, text) in inserts {
            if *at == i {
                o.push_str(text);
            }
        }
        // A fused sub-open produced this statement's outputs already.
        if matches!(stmt, Statement::VarDecl { .. }) || replaced.contains(&i) {
            continue;
        }
        o.push_str(&render_statement_ctx(stmt, 6, &ctx, enums, registry, helpers));
    }
    for (at, text) in inserts {
        if *at == open_body.len() {
            o.push_str(text);
        }
    }
    tail(o);
}

/// The param==1 identity fast path in the open head (mirrors C/Rust/Java).
///
/// The condition is rendered from `model.identity`, never hand-typed: the batch
/// body says `optInTimePeriod <= 1 || ...`, and a hand-typed `== 1` is a value
/// divergence at period 0.
#[allow(clippy::too_many_arguments)]
fn emit_identity_fast_path(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    fields: &[Field],
    registry: &Registry,
    helpers: &HelperRegistry,
    stream_fma: &FmaVarSets,
    counter: &Cell<usize>,
    enums: &HashMap<String, EnumDef>,
) {
    let Some(idp) = &model.identity else { return };
    let base = pascal_words(&base_name(func));
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let cond = render_expr(&idp.condition, &ctx, registry, helpers);
    let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let lb_call = format!("{base}Lookback({})", lb_args.join(", "));
    let _ = writeln!(o, "      if( {cond} ) {{");
    // batch( startIdx, .. ) begins at max(startIdx, lookback), and the anchored
    // `OpenInternal`/`OpenAndFillInternal` variants are the batch call over that same range. The
    // public entry points pass 0, so the clamp is a no-op for them — it is the
    // composition seams that were reporting (and filling) from the raw lookback.
    let _ = writeln!(o, "         int fillLb = {lb_call};");
    let _ = writeln!(o, "         if( startIdx > fillLb ) fillLb = startIdx;");
    let _ = writeln!(o, "         if( historyLen < fillLb + 1 ) {{");
    let _ = writeln!(o, "            return RetCode.InsufficientHistory;");
    let _ = writeln!(o, "         }}");
    // Identity state: params captured, everything else deterministic defaults
    // (a 1-slot buffer keeps any read in bounds).
    for (name, _, default) in fields {
        if name.starts_with("cur_") {
            continue;
        }
        if model.parity.as_ref().is_some_and(|p| &p.field == name) {
            let _ = writeln!(o, "         sp.{name} = historyLen % 2;");
        } else {
            let _ = writeln!(o, "         sp.{name} = {default};");
        }
    }
    // Fill the whole identity range: at stride 1 this is batch(0, len-1) for the
    // identity param. Stride 0 short-circuits to the last bar — letting the loop
    // run would be CORRECT but would make the scalar Open O(history) where it is
    // O(1), and here there is no inliner guarantee: a cold Open runs it in full.
    let _ = writeln!(o, "         outBegIdx = fillLb;");
    let _ = writeln!(o, "         outNBElement = historyLen - fillLb;");
    let _ = writeln!(o, "         if( outStride == 0 ) {{");
    for (out, inp) in &idp.pairs {
        let _ = writeln!(o, "            {out}[0] = {inp}[historyLen - 1];");
    }
    let _ = writeln!(o, "         }} else {{");
    let _ = writeln!(
        o,
        "            for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {{"
    );
    for (out, inp) in &idp.pairs {
        let _ = writeln!(o, "               {out}[fillIdx] = {inp}[fillLb + fillIdx];");
    }
    let _ = writeln!(o, "            }}");
    let _ = writeln!(o, "         }}");
    for (out, _inp) in &idp.pairs {
        let _ = writeln!(o, "         sp.cur_{out} = {out}[(outNBElement - 1) * outStride];");
    }
    let _ = writeln!(o, "         return RetCode.Success;");
    let _ = writeln!(o, "      }}");
}

// ---------------------------------------------------------------------------
// State capture
// ---------------------------------------------------------------------------

/// Derived ring (#229): `open` evaluates f(bar) over the history instead of
/// slicing a raw column that no longer exists under that name.
fn derived_fill_expr_cs(
    dr: &streaming::DerivedRing,
    idx_var: &str,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    render_expr(&streaming::derived_fill_value(dr, idx_var), ctx, registry, helpers)
}

/// Open re-checks that the ring still covers each window it serves.
fn emit_served_recheck(
    o: &mut String,
    ring: &streaming::RingSpec,
    counter: &Cell<usize>,
    stream_fma: &FmaVarSets,
    registry: &Registry,
    helpers: &HelperRegistry,
    enums: &HashMap<String, EnumDef>,
) {
    let v = &ring.var;
    for win in &ring.served {
        let empty = HashSet::new();
        let ctx = stream_ctx(&empty, counter, stream_fma, enums);
        let cap = render_expr(&streaming::served_cap_floor(ring, win), &ctx, registry, helpers);
        let _ = writeln!(o, "      if( cap_{v} < (int)({cap}) ) {{");
        let _ = writeln!(o, "         return RetCode.InternalError;");
        let _ = writeln!(o, "      }}");
    }
}

/// The capture epilogue: compute ring/window/extrema capacities NUMERICALLY from
/// the still-live batch locals, build the buffers, then store every handle
/// field. CIRCBUF capture MOVES the batch-materialized storage reference
/// (contents AND rotation phase — the CCI-class summation-order requirement).
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_capture(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    scalars: &[(String, VarType)],
    step_settings: &BTreeSet<String>,
    registry: &Registry,
    helpers: &HelperRegistry,
    stream_fma: &FmaVarSets,
    counter: &Cell<usize>,
    cur_source: Option<CurSource>,
    extra_capture: &str,
    enums: &HashMap<String, EnumDef>,
) {
    let _ = writeln!(o, "      /* Capture the live batch state into the handle. */");

    for ring in model.rings() {
        let v = &ring.var;
        let back = ring.back;
        let c = &model.cursor;
        if back > 0 {
            let _ = writeln!(o, "      int capLag_{v} = {c} - {v};");
            let _ = writeln!(o, "      int cap_{v} = capLag_{v} + {};", back + 1);
            let _ = writeln!(
                o,
                "      if( capLag_{v} < {fwd} || cap_{v} > historyLen ) {{",
                fwd = ring.fwd
            );
            let _ = writeln!(o, "         return RetCode.InternalError;");
            let _ = writeln!(o, "      }}");
        } else {
            let _ = writeln!(o, "      int cap_{v} = {c} - {v};");
            let _ = writeln!(
                o,
                "      if( cap_{v} < {min} || cap_{v} > historyLen ) {{",
                min = i32::from(ring.lag_ge1)
            );
            let _ = writeln!(o, "         return RetCode.InternalError;");
            let _ = writeln!(o, "      }}");
        }
        emit_served_recheck(o, ring, counter, stream_fma, registry, helpers, enums);
        let _ = writeln!(o, "      int allocN_{v} = (cap_{v} > 0)? cap_{v} : 1;");
        for arr in &ring.arrays {
            let _ = writeln!(o, "      double[] capRing_{v}_{arr} = new double[allocN_{v}];");
            // A derived ring stores f(bar); the fill VALUE changes but the slot
            // arithmetic must not -- see the note in `rust_stream.rs` (#229).
            let fill_rhs = ring.derived.as_ref().map(|dr| {
                let empty_fill = HashSet::new();
                let fill_ctx = stream_ctx(&empty_fill, counter, stream_fma, enums);
                derived_fill_expr_cs(dr, "fillJ", &fill_ctx, registry, helpers)
            });
            if back > 0 {
                // Absolute-mod layout: bar j lives at j % cap.
                let rhs = fill_rhs
                    .clone()
                    .unwrap_or_else(|| format!("{arr}[fillJ]"));
                let _ = writeln!(
                    o,
                    "      for( int fillJ = historyLen - cap_{v}; fillJ < historyLen; fillJ++ ) {{"
                );
                let _ = writeln!(o, "         capRing_{v}_{arr}[fillJ % cap_{v}] = {rhs};");
                let _ = writeln!(o, "      }}");
            } else if let Some(rhs) = fill_rhs {
                let _ = writeln!(
                    o,
                    "      for( int fillJ = historyLen - cap_{v}; fillJ < historyLen; fillJ++ ) {{"
                );
                let _ = writeln!(
                    o,
                    "         capRing_{v}_{arr}[fillJ - (historyLen - cap_{v})] = {rhs};"
                );
                let _ = writeln!(o, "      }}");
            } else {
                let _ = writeln!(
                    o,
                    "      {arr}.Slice(historyLen - cap_{v}, cap_{v}).CopyTo(capRing_{v}_{arr});"
                );
            }
        }
    }
    for win in model.windows() {
        let v = &win.var;
        let empty = HashSet::new();
        let ctx = stream_ctx(&empty, counter, stream_fma, enums);
        let cap = render_expr(&win.cap, &ctx, registry, helpers);
        let _ = writeln!(o, "      int cap_{v} = (int)({cap});");
        let _ = writeln!(o, "      if( cap_{v} < 1 || cap_{v} > historyLen ) {{");
        let _ = writeln!(o, "         return RetCode.InternalError;");
        let _ = writeln!(o, "      }}");
        for arr in &win.arrays {
            let _ = writeln!(o, "      double[] capWin_{v}_{arr} = new double[{}];", win.slots(&format!("cap_{v}")));
            let _ = writeln!(
                o,
                "      {arr}.Slice(historyLen - cap_{v}, cap_{v}).CopyTo(capWin_{v}_{arr});"
            );
        }
    }
    if let Some(ex) = model.extrema() {
        let c = &model.cursor;
        let t = &ex.trailing;
        let _ = writeln!(o, "      int capX = {c} - {t} + 1;");
        let _ = writeln!(o, "      if( capX < 1 || capX > historyLen ) {{");
        let _ = writeln!(o, "         return RetCode.InternalError;");
        let _ = writeln!(o, "      }}");
        // The slot map is a mask, so the ring is allocated at the next power of
        // two at or above the logical capacity: `idx & xMask` then equals
        // `idx % physX`, still injective over any capX consecutive bars.
        let _ = writeln!(o, "      int physX = 1;");
        let _ = writeln!(o, "      while( physX < capX ) {{");
        let _ = writeln!(o, "         physX <<= 1;");
        let _ = writeln!(o, "      }}");
        for arr in &ex.arrays {
            let _ = writeln!(o, "      double[] capX_{arr} = new double[physX];");
        }
        // Absolute slots: bar j lives at j & (physX-1) (a plain tail copy would
        // break the automaton's phase).
        let _ = writeln!(
            o,
            "      for( int fillJ = historyLen - capX; fillJ < historyLen; fillJ++ ) {{"
        );
        for arr in &ex.arrays {
            let _ = writeln!(o, "         capX_{arr}[fillJ & (physX - 1)] = {arr}[fillJ];");
        }
        let _ = writeln!(o, "      }}");
    }
    for circ in model.circs() {
        let id = &circ.id;
        let _ = writeln!(o, "      int capCb_{id} = maxIdx_{id} + 1;");
        let _ = writeln!(o, "      if( {} > historyLen + 1 ) {{", circ.bars(&format!("capCb_{id}")));
        let _ = writeln!(o, "         return RetCode.InternalError;");
        let _ = writeln!(o, "      }}");
    }

    // --- field stores --------------------------------------------------------
    for p in &func.optional_inputs {
        let _ = writeln!(o, "      sp.{0} = {0};", p.name);
    }
    for (name, _) in &func.private_extra_params {
        let _ = writeln!(o, "      sp.{name} = {name};");
    }
    for (name, _ty) in scalars {
        if let Some(seed) = periodic::synthetic_seed(model, name) {
            let _ = writeln!(o, "      sp.{name} = {seed};");
        } else {
            let _ = writeln!(o, "      sp.{name} = {name};");
        }
    }
    let stride = CurSource::stride(cur_source);
    for name in &model.out_feedback {
        let _ = writeln!(o, "      sp.lastOut_{name} = {};", stride.out_at(name, "outNBElement - 1"));
    }
    for lag in &model.lags {
        for k in 1..=lag.depth {
            let _ = writeln!(
                o,
                "      sp.{} = {}[historyLen - {k}];",
                StreamModel::lag_field(&lag.array, k),
                lag.array
            );
        }
    }
    for ring in model.rings() {
        let v = &ring.var;
        if ring.back > 0 {
            let _ = writeln!(o, "      sp.ringPos_{v} = historyLen % cap_{v};");
            let _ = writeln!(o, "      sp.ringCap_{v} = cap_{v};");
            let _ = writeln!(o, "      sp.ringLag_{v} = capLag_{v};");
        } else {
            let _ = writeln!(o, "      sp.ringPos_{v} = 0;");
            let _ = writeln!(o, "      sp.ringCap_{v} = cap_{v};");
        }
        for arr in &ring.arrays {
            let _ = writeln!(o, "      sp.ring_{v}_{arr} = capRing_{v}_{arr};");
        }
    }
    for win in model.windows() {
        let v = &win.var;
        let _ = writeln!(o, "      sp.winPos_{v} = 0;");
        let _ = writeln!(o, "      sp.winCap_{v} = cap_{v};");
        for arr in &win.arrays {
            let _ = writeln!(o, "      sp.win_{v}_{arr} = capWin_{v}_{arr};");
        }
    }
    for circ in model.circs() {
        for (storage, _) in streaming::circ_storages(circ) {
            // MOVE the live batch buffer (contents AND rotation phase).
            let _ = writeln!(o, "      sp.cb_{storage} = {storage};");
        }
    }
    if let Some(ex) = model.extrema() {
        let _ = writeln!(o, "      sp.xMask = physX - 1;");
        for arr in &ex.arrays {
            let _ = writeln!(o, "      sp.x_{arr} = capX_{arr};");
        }
    }
    for s in step_settings {
        let _ = writeln!(o, "      sp.cs_{s}_rangeType = {s}_rangeType;");
        let _ = writeln!(o, "      sp.cs_{s}_avgPeriod = {s}_avgPeriod;");
        let _ = writeln!(o, "      sp.cs_{s}_factor = {s}_factor;");
    }
    o.push_str(extra_capture);
    // The composed tier seeds `cur_*` from the FUNCTION outputs itself (the
    // producer model's "output" is the intermediate series, not a real one).
    if let Some(cs) = cur_source {
        emit_cur_capture(o, &model.outputs, cs);
    }
}

/// Where the open seeds the handle's `cur_*` fields from.
#[derive(Clone, Copy)]
enum CurSource {
    /// The open's own output slot: the caller array's last valid element at
    /// stride 1, the one-element sink's slot 0 at stride 0.
    Out(Stride),
    /// The composed tier's `sc_<out>` scratch array.
    Scratch,
}

impl CurSource {
    /// The slot an open's outputs are read back from.
    fn stride(source: Option<Self>) -> Stride {
        match source {
            Some(CurSource::Out(stride)) => stride,
            _ => Stride::Param,
        }
    }
}

/// Seed `sp.cur_*` at the end of an open body.
fn emit_cur_capture(o: &mut String, outputs: &[String], source: CurSource) {
    for out in outputs {
        let expr = match source {
            CurSource::Out(stride) => stride.out_at(out, "outNBElement - 1"),
            CurSource::Scratch => format!("sc_{out}[outNBElement - 1]"),
        };
        let _ = writeln!(o, "      sp.cur_{out} = {expr};");
    }
}

// ---------------------------------------------------------------------------
// Public wrappers
// ---------------------------------------------------------------------------

/// `<Base>Lookback(<optIns>)`.
fn lookback_call(func: &FuncDef) -> String {
    let opts: Vec<&str> = func.optional_inputs.iter().map(|p| p.name.as_str()).collect();
    format!("{}Lookback({})", pascal_words(&base_name(func)), opts.join(", "))
}

/// The reject-conversion tail shared by `OpenInternal` / `OpenAndFill`.
///
/// Rule rS7 is answered with its counts; every other code goes through
/// `Core.StreamFailure`, which single-sources the `"<NAME> <verb>: "` prefix the
/// stream gate greps. `anchor` is the seam's `startIdx`, or `None` at a public
/// frame (anchor 0).
fn emit_reject_conversion(o: &mut String, func: &FuncDef, what: &str, anchor: Option<&str>, on_success: &str) {
    let n = func.name.to_uppercase();
    let history = &streaming::input_array_names(func)[0];
    let lookback = lookback_call(func);
    let anchor = anchor.unwrap_or("0");
    let _ = writeln!(o, "      if( retCode == RetCode.Success ) {{");
    o.push_str(on_success);
    let _ = writeln!(o, "         return sp;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      if( retCode == RetCode.InsufficientHistory ) {{");
    let _ = writeln!(
        o,
        "         throw InsufficientHistory(\"{n}\", \"{what}\", nameof({history}), {history}.Length, {anchor}, {lookback});"
    );
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      throw StreamFailure(\"{n}\", \"{what}\", retCode);");
}

/// `<base>OpenAndFillInternal`: `OpenAndFill` anchored at the caller's
/// `startIdx` — the composed-open fusion seam (issue #192), so one pass both
/// warms the sub-handle and fills that sub-call's destination.
///
/// For a tier that owns a `Core` this IS the fill implementation: the public
/// `OpenAndFill` is the same call at anchor 0 with the aliasing guard in front,
/// so the seam is reachable for every function and none of them is emitted
/// unreachable. Carrying no guard of its own stays deliberate — the generator
/// emits a composed call here only for a sub-call whose destinations alias
/// neither its sources nor each other ([`streaming::SubCallStep::is_fusable`]),
/// and the public frame above answers for the caller-supplied case.
///
/// `merged` false is the Dispatch tier, which renders its own
/// `OpenAndFillInternalImpl` because its anchored arm calls different callee
/// tiers than its public one and adds an anchor clamp.
fn emit_open_and_fill_internal_wrapper(o: &mut String, func: &FuncDef, merged: bool) {
    let base = pascal_words(&base_name(func));
    let class = stream_class_name(func);
    let in_fwd: Vec<String> = streaming::input_array_names(func);
    let outs: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let mut fi_sig: Vec<String> = in_fwd
        .iter()
        .map(|a| format!("{} {a}", cs_series_in("double")))
        .collect();
    fi_sig.push("int startIdx".to_string());
    for p in &func.optional_inputs {
        fi_sig.push(format!("{} {}", opt_param_type_str(p), p.name));
    }
    fi_sig.push("out int outBegIdx".to_string());
    fi_sig.push("out int outNBElement".to_string());
    for out in &outs {
        fi_sig.push(format!("{} {out}", out_cs_param_type(func, out)));
    }
    let _ = writeln!(
        o,
        "\n   /* {base}OpenAndFill anchored at startIdx — the composed-open fusion seam. */"
    );
    let _ = writeln!(
        o,
        "   internal {class} {base}OpenAndFillInternal( {} )",
        fi_sig.join(", ")
    );
    let _ = writeln!(o, "   {{");
    let _ = writeln!(o, "      {class} sp = new {class}(this);");
    let mut fi_args: Vec<String> = vec!["sp".to_string()];
    fi_args.extend(in_fwd.iter().cloned());
    fi_args.push("startIdx".to_string());
    for p in &func.optional_inputs {
        fi_args.push(p.name.clone());
    }
    fi_args.push("out outBegIdx".to_string());
    fi_args.push("out outNBElement".to_string());
    fi_args.extend(outs.iter().cloned());
    if merged {
        fi_args.push("1".to_string());
        let _ = writeln!(o, "      RetCode retCode = {base}OpenImpl({});", fi_args.join(", "));
    } else {
        let _ = writeln!(
            o,
            "      RetCode retCode = {base}OpenAndFillInternalImpl({});",
            fi_args.join(", ")
        );
    }
    // The caller's pair holds the range the fill wrote — the same one every
    // composed sub-handle is opened through (issue #241).
    let _ = writeln!(o, "      sp.outRangeBegIdx = outBegIdx;");
    let _ = writeln!(o, "      sp.outRangeCount = outNBElement;");
    emit_reject_conversion(o, func, "openAndFill", Some("startIdx"), "");
    let _ = writeln!(o, "   }}");
}

/// The PUBLIC opener's input guards: rule rS2 on the history, then rule rS4 on
/// every other input. An empty input means two different things by position:
/// the FIRST input carries the history, so empty there is rule rS7's short
/// history, which the core answers after every argument check. Any other input
/// empty beside a non-empty history is absent, `BadParam` like every other
/// argument fault; beside an empty history it has the history's length, so the
/// call reaches rS7 as it does in every other backend. `OpenInternal` is the
/// composition seam and is reached only with generator-created arrays, so it
/// stays unchecked.
fn public_open_input_guards(n: &str, verb: &str, inputs: &[String]) -> String {
    let mut s = String::new();
    let first = &inputs[0];
    let _ = writeln!(
        s,
        "      if( {first}.Length > IndexMax + 1 ) throw new TALibArgumentOutOfRangeException(nameof({first}), \"{n} {verb}: history is longer than IndexMax + 1\", RetCode.OutOfRangeEndIndex);"
    );
    if inputs.len() > 1 {
        let _ = writeln!(s, "      if( !{first}.IsEmpty ) {{");
        for input in &inputs[1..] {
            let _ = writeln!(
                s,
                "         if( {input}.IsEmpty ) throw new TALibArgumentException(\"{n} {verb}: {input} is empty\", nameof({input}), RetCode.BadParam);"
            );
        }
        let _ = writeln!(s, "      }}");
    }
    s
}

/// Rule rS5's input half, the same at both openers: the history's own length IS
/// the range, so every other declared input must AGREE with it rather than
/// merely reach it.
///
/// At the plain open it is the whole of rS5 — nothing is written, so there is no
/// capacity to bound — and it belongs on this frame for the same reason the
/// fill's does: the core makes the test, but answers it as a bare `BadParam`
/// naming nothing, where the same fault at `OpenAndFill` named the leg (issue
/// #271 item 1).
fn history_length_guards(func: &FuncDef, n: &str, verb: &str) -> String {
    let inputs = streaming::input_array_names(func);
    let history = &inputs[0];
    let mut s = String::new();
    for input in &inputs[1..] {
        let _ = writeln!(
            s,
            "      RequireHistoryLength(\"{n}\", \"{verb}\", \"{input}\", {input}.Length, {history}.Length);"
        );
    }
    s
}

/// Rule rS5 at the PUBLIC `OpenAndFill`.
///
/// Each input must equal the history's length and each output must hold
/// `historyLen - lookback` values (<https://ta-lib.org/spec/streaming/#rs5>). The
/// input half is checked first: the core makes that test too, but only after this
/// frame would have answered, so a short input would read as an output-capacity
/// fault.
///
/// `Core.OpenFillCount` floors a short history at 0 so that it reaches rS7, and
/// raises on the `-1` a rejected parameter returns so that rS3 stays ahead of the
/// buffer rules.
/// `<N>_Lookback` does its own default substitution, so the raw parameters the
/// frame was handed are the right ones to pass.
///
/// **The PUBLIC frame, never `<Name>OpenAndFillInternal`.** That seam takes an
/// anchor and writes `historyLen - max(lookback, startIdx)` — fewer — so the
/// same bound there would reject the composed sub-calls that pass a non-zero
/// anchor, and would be redundant: those destinations are proved disjoint and
/// sized by construction.
fn public_open_fill_capacity(func: &FuncDef, n: &str, history: &str) -> String {
    let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let mut s = String::new();
    // Rule rS3 first, in the shape the buffer rules need it: `<N>_Lookback`
    // answers `-1` for an out-of-domain parameter and `OpenFillCount` raises on
    // it, so a bad parameter is reported as one rather than as whatever the
    // buffer rules would have said about a call it made no sense to size.
    let _ = writeln!(
        s,
        "      int guardOutLen = OpenFillCount(\"{n}\", \"openAndFill\", {history}.Length, {}Lookback({}));",
        pascal_words(n),
        lb_args.join(", ")
    );
    // Then rS5's input half, ahead of its output half — the order rB5 states.
    s.push_str(&history_length_guards(func, n, "openAndFill"));
    for out in &func.outputs {
        let _ = writeln!(
            s,
            "      RequireFillLength(\"{n}\", \"openAndFill\", \"{0}\", {0}.Length, guardOutLen);",
            out.name
        );
    }
    s
}

/// `OpenInternal` (the anchored plain open), the public `<base>Open`, and the
/// public `<base>OpenAndFill`.
///
/// `merged` says whether this function owns a `Core`, one stride-parameterized
/// `<base>OpenImpl`. When it does, the two internal seams ARE the
/// implementation: `OpenInternal` synthesizes a one-element sink per output and
/// calls the numerics at stride 0, or the sink frame where there is one, and
/// the public `OpenAndFill` hoists the aliasing guard and delegates to
/// `OpenAndFillInternal`, exactly as `Open` delegates to `OpenInternal`. That
/// symmetry is what makes the anchored fill seam reachable for every function
/// rather than only the sixteen something composes over. Mirrors
/// `java_stream::emit_open_wrappers`.
#[allow(clippy::too_many_lines)]
fn emit_open_wrappers(
    o: &mut String,
    func: &FuncDef,
    merged: bool,
    last_bar_only: bool,
    sink_frame: bool,
    enums: &HashMap<String, EnumDef>,
) {
    let base = pascal_words(&base_name(func));
    let cbase = base.clone();
    let class = stream_class_name(func);
    let n = func.name.to_uppercase();
    let empty = DocDef::default();
    let doc = func.doc.as_ref().unwrap_or(&empty);

    let mut in_sig: Vec<String> = Vec::new();
    let mut in_fwd: Vec<String> = Vec::new();
    for input in streaming::input_array_names(func) {
        in_sig.push(format!("{} {input}", cs_series_in("double")));
        in_fwd.push(input.clone());
    }
    let mut opt_sig: Vec<String> = Vec::new();
    let mut opt_fwd: Vec<String> = Vec::new();
    for p in &func.optional_inputs {
        opt_sig.push(format!("{} {}", opt_param_type_str(p), p.name));
        opt_fwd.push(p.name.clone());
    }
    let opt_sig_str = if opt_sig.is_empty() {
        String::new()
    } else {
        format!(", {}", opt_sig.join(", "))
    };
    let opt_fwd_str = if opt_fwd.is_empty() {
        String::new()
    } else {
        format!(", {}", opt_fwd.join(", "))
    };

    // --- OpenInternal: startIdx-anchored composition seam --------------------
    let _ = writeln!(
        o,
        "\n   /* Internal startIdx-anchored open behind {cbase}Open (composition seam). */"
    );
    let _ = writeln!(
        o,
        "   internal {class} {cbase}OpenInternal( {}, int startIdx{opt_sig_str} )",
        in_sig.join(", ")
    );
    let _ = writeln!(o, "   {{");
    let _ = writeln!(o, "      {class} sp = new {class}(this);");
    let mut on_success = String::new();
    if merged {
        let mut args: Vec<String> = vec!["sp".to_string()];
        args.extend(in_fwd.iter().cloned());
        let history = &in_fwd[0];
        args.push(if last_bar_only {
            format!("startIdx + 1 < {history}.Length ? {history}.Length - 1 : startIdx")
        } else {
            "startIdx".to_string()
        });
        args.extend(opt_fwd.iter().cloned());
        args.push("out int outBegIdx".to_string());
        args.push("out int outNBElement".to_string());
        for out in &func.outputs {
            let t = out_cs_type(func, &out.name);
            let _ = writeln!(o, "      {t}[] sink_{} = new {t}[1];", out.name);
            args.push(format!("sink_{}", out.name));
        }
        // Stride 0 lands every per-bar write on slot 0, so after the replay it
        // holds the last history value — what `sp.cur_*` is seeded from.
        let call = if sink_frame {
            format!("{cbase}OpenSinkFrame({})", args.join(", "))
        } else {
            format!("{cbase}OpenImpl({}, 0)", args.join(", "))
        };
        let _ = writeln!(o, "      RetCode retCode = {call};");
        if last_bar_only {
            let _ = writeln!(on_success, "         sp.outRangeBegIdx = Math.Max(startIdx, {});", lookback_call(func));
            let _ = writeln!(on_success, "         sp.outRangeCount = {history}.Length - sp.outRangeBegIdx;");
        } else {
            // The numerics report their range through the pair whatever the stride,
            // so the plain open gets the same numbers a fill would — read back
            // rather than re-derived from the lookback (issue #241).
            let _ = writeln!(o, "      sp.outRangeBegIdx = outBegIdx;");
            let _ = writeln!(o, "      sp.outRangeCount = outNBElement;");
        }
    } else {
        let _ = writeln!(
            o,
            "      RetCode retCode = {cbase}OpenImpl(sp, {}, startIdx{opt_fwd_str});",
            in_fwd.join(", ")
        );
    }
    emit_reject_conversion(o, func, "open", Some("startIdx"), &on_success);
    let _ = writeln!(o, "   }}");

    // --- public Open ---------------------------------------------------------
    let mut d = XmlDoc::new();
    d.summary(&format!(
        "Open a live <c>{n}</c> stream over the warm-up history."
    ));
    d.open("remarks");
    d.para(&format!(
        "The handle's <see cref=\"{class}.Value\"/> starts at the last history bar's \
         value — bit-identical to what <c>{n}</c> reports for that bar."
    ));
    d.para(&format!(
        "The history must hold at least <c>{base}Lookback(...) + 1</c> bars \
         (unstable-period aware). Nothing is written to any caller array; use \
         <c>{cbase}OpenAndFill</c> to get the warm-up values as well."
    ));
    d.close("remarks");
    for input in &in_fwd {
        d.param(
            input,
            &format!("{} The warm-up history, oldest bar first.", input_desc(input, doc)),
        );
    }
    for p in &func.optional_inputs {
        d.param(&p.name, &opt_param_desc(&base, p, enums));
    }
    d.returns("The open stream handle.");
    d.exception(
        "InsufficientHistoryException",
        &format!(
            "The history holds fewer than <c>{base}Lookback(...) + 1</c> bars, an empty \
             one included — which is what a null array becomes, since a span cannot be null."
        ),
    );
    // Built from the same two facts the guards are: a function with no optional
    // parameter and one input span can raise neither cause.
    let mut causes: Vec<&str> = Vec::new();
    if !func.optional_inputs.is_empty() {
        causes.push("an optional parameter is outside its documented range");
    }
    if streaming::input_array_names(func).len() > 1 {
        causes.push("the input series have different lengths");
    }
    if let Some((first, rest)) = causes.split_first() {
        let mut text = (*first).to_string();
        text[..1].make_ascii_uppercase();
        for c in rest {
            text.push_str(", or ");
            text.push_str(c);
        }
        text.push('.');
        d.exception("System.ArgumentException", &text);
    }
    d.exception(
        "System.ArgumentOutOfRangeException",
        "The history is longer than <see cref=\"Core.IndexMax\"/> + 1, the one index \
         fault an opener can have (rule rS2).",
    );
    o.push('\n');
    o.push_str(&d.render(3));
    let _ = writeln!(
        o,
        "   public {class} {cbase}Open( {}{opt_sig_str} )",
        in_sig.join(", ")
    );
    let _ = writeln!(o, "   {{");
    o.push_str(&public_open_input_guards(&n, "open", &in_fwd));
    // A rejected parameter outranks a short history.
    if super::common::lookback_can_reject(func) {
        let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
        let _ = writeln!(
            o,
            "      if( {}Lookback({}) < 0 ) throw StreamFailure(\"{n}\", \"open\", RetCode.BadParam);",
            pascal_words(&n),
            lb_args.join(", ")
        );
    }
    o.push_str(&history_length_guards(func, &n, "open"));
    let _ = writeln!(
        o,
        "      return {cbase}OpenInternal({}, 0{opt_fwd_str});",
        in_fwd.join(", ")
    );
    let _ = writeln!(o, "   }}");

    // --- public OpenAndFill --------------------------------------------------
    // The filled range is reported on the handle (`OutRange`), not through a
    // pair of caller-supplied out-params.
    let mut fill_sig: Vec<String> = in_sig.clone();
    for p in &opt_sig {
        fill_sig.push(p.clone());
    }
    let mut fill_fwd: Vec<String> = in_fwd.clone();
    for p in &opt_fwd {
        fill_fwd.push(p.clone());
    }
    fill_fwd.push("out int outBegIdx".to_string());
    fill_fwd.push("out int outNBElement".to_string());
    for out in &func.outputs {
        fill_sig.push(format!("{} {}", out_cs_param_type(func, &out.name), out.name));
        fill_fwd.push(out.name.clone());
    }

    let mut d = XmlDoc::new();
    d.summary(&format!(
        "<c>{cbase}Open</c> that also fills the output array(s) over the whole history in \
         the same single pass."
    ));
    d.open("remarks");
    d.para(&format!(
        "The values written are bit-identical to what <c>{n}</c> produces over the same \
         series, so no separate batch call is needed for the warm-up plot."
    ));
    d.para(&format!(
        "Output arrays must hold <c>historyLen - {base}Lookback(...)</c> values and must \
         not alias the inputs or each other — this path writes the outputs and then reads \
         the input tail to seed its rings, so the batch tier's in-place allowance does not \
         carry over here. Both are checked before anything is written, so an undersized \
         span is an <c>ArgumentException</c> naming it rather than a fault from inside \
         the fill."
    ));
    d.para(&format!(
        "The range written is reported on the returned handle: \
         <see cref=\"{class}.OutRange\"/>."
    ));
    d.close("remarks");
    for input in &in_fwd {
        d.param(
            input,
            &format!("{} The warm-up history, oldest bar first.", input_desc(input, doc)),
        );
    }
    for p in &func.optional_inputs {
        d.param(&p.name, &opt_param_desc(&base, p, enums));
    }
    for out in &func.outputs {
        d.param(
            &out.name,
            &format!(
                "{} Must hold at least <c>historyLen - {base}Lookback(...)</c> values.",
                super::csharp_doc::output_desc(out, doc),
            ),
        );
    }
    d.returns("The open stream handle, with its fill range set.");
    d.exception(
        "InsufficientHistoryException",
        &format!(
            "The history holds fewer than <c>{base}Lookback(...) + 1</c> bars, an empty \
             one included — which is what a null array becomes, since a span cannot be null."
        ),
    );
    d.exception(
        "System.ArgumentException",
        "An optional parameter is outside its documented range, the input series have \
         different lengths, an output is shorter than the values the fill writes, or an \
         output array aliases an input or another output.",
    );
    d.exception(
        "System.ArgumentOutOfRangeException",
        "The history is longer than <see cref=\"Core.IndexMax\"/> + 1, the one index \
         fault an opener can have (rule rS2).",
    );
    o.push('\n');
    o.push_str(&d.render(3));
    let _ = writeln!(
        o,
        "   public {class} {cbase}OpenAndFill( {} )",
        fill_sig.join(", ")
    );
    let _ = writeln!(o, "   {{");
    o.push_str(&public_open_input_guards(&n, "openAndFill", &in_fwd));
    o.push_str(&public_open_fill_capacity(func, &n, &in_fwd[0]));
    if merged {
        // The guard the anchored seam deliberately omits: every composed
        // sub-call passes a destination that overlaps neither its sources nor
        // each other, so it belongs on the public frame, not the hot one. It
        // throws here rather than answering a code, producing the identical
        // exception the shared ladder produced when the deleted fill body
        // returned BadParam into it.
        if let Some((same, partial)) = alias_conditions(func, &in_fwd) {
            for cond in [same, format!("guardOutLen > 0 && ( {partial} )")] {
                let _ = writeln!(o, "      if( {cond} ) {{");
                let _ = writeln!(
                    o,
                    "         throw StreamFailure(\"{n}\", \"openAndFill\", RetCode.BadParam);"
                );
                let _ = writeln!(o, "      }}");
            }
        }
        let mut args: Vec<String> = in_fwd.clone();
        args.push("0".to_string());
        args.extend(opt_fwd.iter().cloned());
        args.push("out _".to_string());
        args.push("out _".to_string());
        for out in &func.outputs {
            args.push(out.name.clone());
        }
        let _ = writeln!(o, "      return {cbase}OpenAndFillInternal({});", args.join(", "));
    } else {
        let _ = writeln!(o, "      {class} sp = new {class}(this);");
        let _ = writeln!(
            o,
            "      RetCode retCode = {cbase}OpenAndFillImpl(sp, {});",
            fill_fwd.join(", ")
        );
        let _ = writeln!(o, "      sp.outRangeBegIdx = outBegIdx;");
        let _ = writeln!(o, "      sp.outRangeCount = outNBElement;");
        emit_reject_conversion(o, func, "openAndFill", None, "");
    }
    let _ = writeln!(o, "   }}");
}

// ---------------------------------------------------------------------------
// Dual-mode tier (DI/DM scalar, TRIMA ring): two param-selected arms sharing
// one union handle. Mirrors java_stream::emit_dual_mode.
// ---------------------------------------------------------------------------

/// The type-checked union of both modes' carried scalars: mode-A order first,
/// dedup by name, conflicting `VarType`s are a hard error. A mode-B-only field
/// is captured from the arm's untouched prologue-declared local under mode A
/// (both are the type default).
fn dual_scalar_union(
    func: &FuncDef,
    ma: &StreamModel,
    mb: &StreamModel,
) -> Vec<(String, VarType)> {
    let mut order: Vec<(String, VarType)> = Vec::new();
    let mut seen: HashMap<String, VarType> = HashMap::new();
    for (name, ty) in ma.state.iter().chain(mb.state.iter()) {
        if let Some(prev) = seen.get(name) {
            assert!(
                prev == ty,
                "{}: dual-mode state `{name}` has conflicting types across modes",
                func.name
            );
        } else {
            seen.insert(name.clone(), ty.clone());
            order.push((name.clone(), ty.clone()));
        }
    }
    order
}

/// The union field list of the handle class: mode-A fields first, then
/// mode-B-only fields (HMA: the general arm's half-period ring + d-CIRCBUF
/// array). A name both lists carry must agree on type (mirrors Rust/Java).
fn dual_union_fields(func: &FuncDef, fields_a: &[Field], fields_b: &[Field]) -> Vec<Field> {
    let mut fields: Vec<Field> = fields_a.to_vec();
    let a_types: HashMap<&String, &String> = fields_a.iter().map(|(n, t, _)| (n, t)).collect();
    for f in fields_b {
        if let Some(prev) = a_types.get(&f.0) {
            assert!(
                **prev == f.1,
                "{}: dual-mode field `{}` has conflicting types across modes",
                func.name,
                f.0
            );
        } else {
            fields.push(f.clone());
        }
    }
    fields
}

/// `sp.<field> = <default>;` for the OTHER mode's exclusive ARRAY fields.
///
/// Scalars are already at their zero default. An array is not: C# initialises
/// every array field to the empty `[]`, and the deep-copy constructor allocates
/// `new T[other.<field>.Length]` — so an inactive mode's array left at `[]`
/// would survive a copy as a zero-length array where the field list says one
/// slot. Seeding the declared default keeps the two handles' shapes identical
/// whichever arm opened them (Java seeds here to avoid an NPE instead; same
/// statement, different failure it is preventing).
fn dual_complement_capture(own: &[Field], other: &[Field]) -> String {
    let own_names: HashSet<&String> = own.iter().map(|(n, _, _)| n).collect();
    let mut s = String::new();
    for (name, cty, default) in other {
        if !own_names.contains(name) && cty.ends_with("[]") {
            let _ = writeln!(s, "      sp.{name} = {default};");
        }
    }
    s
}

#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_dual_mode(
    o: &mut String,
    func: &FuncDef,
    dmp: &streaming::DualModePlan,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let ma = &dmp.mode_a;
    let mb = &dmp.mode_b;
    let mut step_settings = detect_candle_settings(&ma.steady_stmts);
    step_settings.extend(detect_candle_settings(&mb.steady_stmts));

    let union_scalars = dual_scalar_union(func, ma, mb);
    // The handle carries the UNION of both modes' state: shared fields once
    // (TRIMA's odd/even arms share the very same rings; DI/DM overlap fully),
    // then mode-B-only fields (HMA's half-period ring + d-CIRCBUF array). The
    // mode is fixed at open, so each arm's step touches only its own fields;
    // the inactive mode's arrays are seeded to their 1-slot defaults in the arm
    // capture (the deep-copy constructor copies every array field — mirrors
    // C/Rust's union struct).
    let fields_a = state_fields_from(func, ma, &union_scalars, &step_settings);
    let fields_b = state_fields_from(func, mb, &union_scalars, &step_settings);
    let fields = dual_union_fields(func, &fields_a, &fields_b);

    // The peek frame: the identity short-circuit, then one frame per mode. Each
    // arm's locals live in its own block, so two modes carrying the same field
    // name never share one.
    let dual_frame = {
        let no_locals = HashSet::new();
        let fctx = stream_ctx(&no_locals, counter, stream_fma, enums);
        // The outputs are declared by the frame, above the identity branch that
        // writes them and above both arms.
        let outs: BTreeSet<String> =
            func.outputs.iter().map(|o| format!("cur_{}", o.name)).collect();
        peek_frame_arm(
            func, ma, &fields, &step_settings, stream_fma, enums, registry, helpers, counter, 12,
            &outs,
        )
        .zip(peek_frame_arm(
            func, mb, &fields, &step_settings, stream_fma, enums, registry, helpers, counter, 12,
            &outs,
        ))
        .map(|(a, b)| {
            let mut f = String::new();
            for out in &func.outputs {
                let cty = out_cs_type(func, &out.name);
                let zero = if cty == "int" { "0" } else { "0.0" };
                let _ = writeln!(f, "         {cty} cur_{} = {zero};", out.name);
            }
            if let Some(ident) = identity_branch_as_frame(func, ma) {
                for st in &ident {
                    f.push_str(&render_statement_ctx(st, 9, &fctx, enums, registry, helpers));
                }
            }
            let pred = params_on_state(func, &dmp.predicate);
            let pred = render_predicate(&pred, &fctx, registry, helpers);
            let _ = writeln!(f, "         if( {pred} ) {{");
            f.push_str(&a);
            let _ = writeln!(f, "         }} else {{");
            f.push_str(&b);
            let _ = writeln!(f, "         }}");
            f
        })
    };
    let rare = periodic::rare_mode(dmp, &CsStreamNames);
    if rare.is_some() {
        emit_rare_handle_class(o, func, &fields, dual_frame.as_deref());
    } else {
        emit_handle_class(o, func, &fields, &SubMembers::none(), dual_frame.as_deref());
    }

    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    // --- step: one method, the mode re-derived from the stored param --------
    if let Some(body) = rare.as_ref().and_then(|r| r.body.as_deref()) {
        emit_step(
            o, func, "", mb, &step_settings, stream_fma, enums, registry, helpers, counter, true, EventFrame::Whole,
        );
        emit_rare_step(o, func, body, &ma.temps, stream_fma, enums, registry, helpers, counter);
    } else {
        emit_step_sig(o, func, "", false);
        // Identity (HMA period 1) short-circuits ahead of the predicate, as it does
        // in the batch and in the opens: it is a property of the function, not of a
        // mode.
        emit_identity_step_branch(o, ma, &ctx, enums, registry, helpers, 6);
        let pred_sp = params_on_state(func, &dmp.predicate);
        let pred_sp = render_predicate(&pred_sp, &ctx, registry, helpers);
        let _ = writeln!(o, "      if( {pred_sp} ) {{");
        emit_step_body(
            o, func, ma, &CsStreamNames, &step_settings, stream_fma, enums, registry, helpers, counter,
            9, EventFrame::Whole,
        );
        let _ = writeln!(o, "      }} else {{");
        emit_step_body(
            o, func, mb, &CsStreamNames, &step_settings, stream_fma, enums, registry, helpers, counter,
            9, EventFrame::Whole,
        );
        let _ = writeln!(o, "      }}");
        let _ = writeln!(o, "   }}");
    }

    // --- open: shared head, then one predicate branch per mode, each
    // transcribing `prologue ++ its arm ++ epilogue` and capturing into the
    // union (both branches return; nothing follows the if/else) -------------
    let open_at = o.len();
    {
        emit_open_body_sig(o, func, OutMode::Core);
        emit_out_meta_seed(o);
        emit_open_head(o, func, &ma.outputs);
        emit_open_validation(o, func, OutMode::Core, enums);
        // No `emit_anchor_guard` here, unlike the Loop and Composed prologues.
        // Every dual-mode arm already rejects the anchor on its own way in, and
        // for the identity arm the two conditions are the SAME one spelled
        // differently: it clamps `fillLb = max(lookback, startIdx)` and then
        // rejects `historyLen < fillLb + 1`, which at the identity period
        // (lookback 0) reduces to exactly `startIdx > endIdx`. Emitting the
        // prologue guard too would be dead code in 7 bodies per backend. C
        // hoists it instead, which is why the four backends differ in PLACEMENT
        // here and not in behaviour -- checked against every arm of all seven
        // (EFI, HMA, MINUS_DI, MINUS_DM, PLUS_DI, PLUS_DM, TRIMA).
        // Identity (HMA period 1) short-circuits ahead of the predicate: the
        // whole union sits at its defaults, including the arrays only the
        // general arm touches. What keeps that arm from running is the step's
        // own guard, hoisted ABOVE the mode predicate, so which arm the predicate
        // would pick is moot.
        emit_identity_fast_path(o, func, ma, &fields, registry, helpers, stream_fma, counter, enums);
        let pred = render_predicate(&dmp.predicate, &ctx, registry, helpers);
        let _ = writeln!(o, "      if( {pred} ) {{");
        for (k, arm) in [ma, mb].into_iter().enumerate() {
            if k == 1 {
                let _ = writeln!(o, "      }} else {{");
            }
            // prologue ++ this arm's body ++ epilogue — the prologue computes
            // the mode-appropriate lookback/clamp, so min-history is per-mode
            // correct by construction. The other mode's prologue-declared
            // scalars stay in scope for the union capture (their untouched
            // defaults == C's memset zeros). The two arms are sibling blocks,
            // so both may declare the same locals.
            let mut body: Vec<Statement> = dmp.prologue.to_vec();
            body.extend_from_slice(arm.body);
            body.extend_from_slice(dmp.epilogue);
            let open_body = cleanup_open_body(&build_open_body_cs(arm, &body, true), registry);
            let mut s = String::new();
            emit_body_decls(&mut s, func, &open_body);
            emit_extras_and_candle(&mut s, func, &open_body, registry, helpers, counter, stream_fma, enums);
            let (own, other) = if k == 0 { (&fields_a, &fields_b) } else { (&fields_b, &fields_a) };
            let complement = dual_complement_capture(own, other);
            emit_open_region(
                &mut s, func, &open_body, enums, registry, helpers, counter, stream_fma, &[],
                &HashSet::new(),
                &mut |s: &mut String| {
                    emit_capture(
                        s, func, arm, &union_scalars, &step_settings, registry, helpers, stream_fma,
                        counter, Some(CurSource::Out(Stride::Param)), &complement, enums,
                    );
                },
            );
            let _ = writeln!(s, "      return RetCode.Success;");
            o.push_str(&indent_block(&s, 3));
        }
        let _ = writeln!(o, "      }}");
        let _ = writeln!(o, "   }}");
    }
    emit_open_and_fill_internal_wrapper(o, func, true);

    emit_open_wrappers(o, func, true, false, false, enums);
    if let Some(rare) = &rare {
        open_next_event(o, open_at, func, rare, stream_fma, enums, registry, helpers, counter);
    }
}

// ---------------------------------------------------------------------------
// Dispatch tier (MA): params + an `object? sub` tagged by the stored enum
// param (the C `void *sub` model — C# has no payload enums either).
//
// The dispatch is a `switch` plus a cast, and NOT because a virtual call would
// be slow: measured on .NET 10, a monomorphic interface call is 4.41–4.74
// ns/bar against the switch's 5.55–5.72. The switch wins on cross-language
// parity, on profile-independence, and on not adding a type hierarchy across
// 172 handle classes — that is the whole argument, and the number is here so
// nobody re-optimizes on the "virtual calls are slow" intuition.
// ---------------------------------------------------------------------------

/// `SmaStream` for callee `sma` — from the callee's own base name, the same
/// authority as the callee's generated handle.
fn callee_stream_class(registry: &Registry, callee: &str) -> String {
    format!("{}Stream", pascal_words(&registry.name_of(callee)))
}

/// `MamaValue` for callee `mama` — the callee's multi-output record struct.
fn callee_value_type(registry: &Registry, callee: &str) -> String {
    format!("{}Value", pascal_words(&registry.name_of(callee)))
}

/// `sp.cur_<out>` / `Value` member routing for one forwarded callee slot.
fn callee_value_member(registry: &Registry, callee: &str, slot: usize) -> String {
    value_member_name(&registry.callee_outputs(callee)[slot])
}

/// The per-case body wiring a freshly opened `sub` into the handle: store the
/// sub and copy the forwarded open value(s) off the callee's `cur_*` fields.
fn dispatch_store_sub(
    o: &mut String,
    registry: &Registry,
    arm: &streaming::DispatchArm,
    outputs: &[String],
    pad: &str,
) {
    let _ = writeln!(o, "{pad}sp.sub = sub;");
    for (i, slot) in arm.out_map.iter().enumerate() {
        if let streaming::OutSlot::Forward(k) = slot {
            let _ = writeln!(
                o,
                "{pad}sp.cur_{} = sub.cur_{};",
                outputs[*k],
                registry.callee_outputs(&arm.callee)[i]
            );
        }
    }
}

/// A dispatch step's switch: each arm's committed value, from `call` (given the
/// callee's handle class), routed into the handle's outputs.
fn emit_dispatch_step_switch(
    o: &mut String,
    dp: &streaming::DispatchPlan,
    arms: &[&streaming::DispatchArm],
    outputs: &[String],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    call: &dyn Fn(&str, &streaming::DispatchArm) -> String,
) {
    let _ = writeln!(o, "      switch( sp.{} )", dp.param);
    let _ = writeln!(o, "      {{");
    for arm in arms {
        let label = render_csharp_switch_label(&arm.label, enums);
        let cls = callee_stream_class(registry, &arm.callee);
        let _ = writeln!(o, "      case {label}: {{");
        // Route callee output slots through the arm's OutSlot map: Forward(k)
        // lands in the dispatch func's output k, Discard drops the slot.
        if arm.out_map.len() == 1 {
            let streaming::OutSlot::Forward(k) = arm.out_map[0] else {
                panic!("single-output arm cannot discard its only slot");
            };
            let _ = writeln!(o, "         sp.cur_{} = {};", outputs[k], call(&cls, arm));
        } else {
            let vt = callee_value_type(registry, &arm.callee);
            let _ = writeln!(o, "         {vt} subValue = {};", call(&cls, arm));
            for (i, slot) in arm.out_map.iter().enumerate() {
                if let streaming::OutSlot::Forward(k) = slot {
                    let _ = writeln!(
                        o,
                        "         sp.cur_{} = subValue.{};",
                        outputs[*k],
                        callee_value_member(registry, &arm.callee, i)
                    );
                }
            }
        }
        let _ = writeln!(o, "         break;");
        let _ = writeln!(o, "      }}");
    }
    let _ = writeln!(o, "      default:");
    let _ = writeln!(o, "         break; /* unreachable: open rejects arms without a sub-stream */");
    let _ = writeln!(o, "      }}");
}

#[allow(clippy::too_many_lines, clippy::too_many_arguments)]
fn emit_dispatch(
    o: &mut String,
    func: &FuncDef,
    dp: &streaming::DispatchPlan,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let inputs = streaming::input_array_names(func);
    let bar_args = inputs.join(", ");
    let base = pascal_words(&base_name(func));
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let lb_call = format!("{base}Lookback({})", lb_args.join(", "));

    // --- handle class -------------------------------------------------------
    let fields = base_fields(func);
    let extra_members = format!(
        "      // Sub-stream, tagged by {}; null on the identity path.\n      internal object? sub;\n",
        dp.param
    );
    // Deep copy of the tagged sub: switch on the stored enum param, invoke the
    // callee's copy constructor. This table, the step's and the peek frame's
    // walk the SAME `dp.arms`, so a new MAType cannot be handled in one and
    // missed in another.
    let mut copy_extra = String::new();
    let _ = writeln!(copy_extra, "         if( other.sub is null ) {{");
    let _ = writeln!(copy_extra, "            this.sub = null;");
    let _ = writeln!(copy_extra, "         }} else {{");
    let _ = writeln!(copy_extra, "            switch( this.{} )", dp.param);
    let _ = writeln!(copy_extra, "            {{");
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let label = render_csharp_switch_label(&arm.label, enums);
        let cls = callee_stream_class(registry, &arm.callee);
        let _ = writeln!(copy_extra, "            case {label}:");
        let _ = writeln!(copy_extra, "               this.sub = new {cls}(({cls}) other.sub!);");
        let _ = writeln!(copy_extra, "               break;");
    }
    let _ = writeln!(copy_extra, "            default:");
    // InvalidOperationException here, ArgumentException in the STEP's default
    // arm — the two differ deliberately. The step is reachable from a caller's
    // bad enum, so it must throw the type the gate catches and reports as a
    // reject-parity failure. A copy constructor has no caller-supplied argument
    // to blame: this arm is unreachable by construction (open rejects any arm
    // without a sub-stream), so the honest type is the one for "this object is
    // in a state that should not exist".
    let _ = writeln!(
        copy_extra,
        "               throw new InvalidOperationException(\"unreachable: open rejects arms without a sub-stream\");"
    );
    let _ = writeln!(copy_extra, "            }}");
    let _ = writeln!(copy_extra, "         }}");
    let subs = SubMembers::copying(copy_extra);
    // The peek frame: the same routing, into each callee's PUBLIC `Peek`.
    // Nothing here commits, so the dispatch tier needs no copy of the handle it
    // delegates to.
    let dispatch_frame = build_dispatch_peek_frame(
        func, dp, &outputs, &bar_args, &ctx, enums, registry, helpers,
    );
    emit_handle_class_with_members(o, func, &fields, &subs, &extra_members, Some(&dispatch_frame));

    // --- step ---------------------------------------------------------------
    emit_step_sig(o, func, "", false);
    if let Some(idp) = &dp.identity {
        let cond = params_on_state(func, &idp.condition);
        let cond = render_predicate(&cond, &ctx, registry, helpers);
        let _ = writeln!(o, "      if( {cond} ) {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "         sp.cur_{out} = {inp};");
        }
        let _ = writeln!(o, "         return;");
        let _ = writeln!(o, "      }}");
    }
    let arms: Vec<&streaming::DispatchArm> = dp.arms.iter().filter(|a| a.supported).collect();
    emit_dispatch_step_switch(o, dp, &arms, &outputs, enums, registry, &|cls, _| {
        format!("(({cls}) sp.sub!).Update({bar_args})")
    });
    let _ = writeln!(o, "   }}");

    // --- open bodies (Scalar delegates to OpenInternal; Fill to OpenAndFill) -
    for mode in [OutMode::Scalar, OutMode::Fill, OutMode::FillInternal] {
        emit_open_body_sig(o, func, mode);
        if mode != OutMode::Scalar {
            emit_out_meta_seed(o);
        }
        let first = &inputs[0];
        let _ = writeln!(o, "      int historyLen = {first}.Length;");
        emit_open_validation(o, func, mode, enums);
        // Own-lookback precheck BEFORE delegating: the callee's open would
        // reject too, but with ITS message prefix ("SMA open:" for a MA call) —
        // the documented stable "<NAME> open:" contract requires the reject to
        // carry this function's name.
        let _ = writeln!(o, "      if( historyLen < {lb_call} + 1 ) {{");
        let _ = writeln!(o, "         return RetCode.InsufficientHistory;");
        let _ = writeln!(o, "      }}");
        if let Some(idp) = &dp.identity {
            // The identity path FIRST (batch order — it applies to every arm).
            let cond = render_predicate(&idp.condition, &ctx, registry, helpers);
            let _ = writeln!(o, "      if( {cond} ) {{");
            let _ = writeln!(o, "         if( historyLen < {lb_call} + 1 ) {{");
            let _ = writeln!(o, "            return RetCode.InsufficientHistory;");
            let _ = writeln!(o, "         }}");
            for p in &func.optional_inputs {
                let _ = writeln!(o, "         sp.{0} = {0};", p.name);
            }
            let _ = writeln!(o, "         sp.sub = null;");
            match mode {
                // The dispatch tier is exempt from the OpenImpl merge (it hands
                // the fill to a sub's public OpenAndFill), so it only ever
                // renders the three signature modes, never the merged core.
                OutMode::Core => unreachable!("dispatch tier is exempt from the merge"),
                OutMode::Scalar => {
                    for (out, inp) in &idp.pairs {
                        let _ = writeln!(o, "         sp.cur_{out} = {inp}[historyLen - 1];");
                    }
                    // No out-meta pair on this mode, so the range is resolved the
                    // way the batch resolves it (issue #241) — clamped to
                    // startIdx, and then re-checked against the history, or an
                    // anchor past it publishes a negative count.
                    let _ = writeln!(o, "         int fillLb = {lb_call};");
                    let _ = writeln!(o, "         if( startIdx > fillLb ) fillLb = startIdx;");
                    let _ = writeln!(o, "         if( historyLen < fillLb + 1 ) {{");
                    let _ = writeln!(o, "            return RetCode.InsufficientHistory;");
                    let _ = writeln!(o, "         }}");
                    let _ = writeln!(o, "         sp.outRangeBegIdx = fillLb;");
                    let _ = writeln!(o, "         sp.outRangeCount = historyLen - fillLb;");
                }
                OutMode::Fill | OutMode::FillInternal => {
                    let _ = writeln!(o, "         int fillLb = {lb_call};");
                    if mode == OutMode::FillInternal {
                        // batch( startIdx, .. ) begins at max(startIdx, lookback).
                        let _ = writeln!(o, "         if( startIdx > fillLb ) fillLb = startIdx;");
                        let _ = writeln!(o, "         if( historyLen < fillLb + 1 ) {{");
                        let _ = writeln!(o, "            return RetCode.InsufficientHistory;");
                        let _ = writeln!(o, "         }}");
                    }
                    let _ = writeln!(o, "         outBegIdx = fillLb;");
                    let _ = writeln!(o, "         outNBElement = historyLen - fillLb;");
                    let _ = writeln!(
                        o,
                        "         for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {{"
                    );
                    for (out, inp) in &idp.pairs {
                        let _ = writeln!(o, "            {out}[fillIdx] = {inp}[fillLb + fillIdx];");
                    }
                    let _ = writeln!(o, "         }}");
                    for (out, _) in &idp.pairs {
                        let _ = writeln!(o, "         sp.cur_{out} = {out}[outNBElement - 1];");
                    }
                }
            }
            let _ = writeln!(o, "         return RetCode.Success;");
            let _ = writeln!(o, "      }}");
        }
        let _ = writeln!(o, "      switch( {} )", dp.param);
        let _ = writeln!(o, "      {{");
        for arm in &dp.arms {
            let label = render_csharp_switch_label(&arm.label, enums);
            if arm.supported {
                let cls = callee_stream_class(registry, &arm.callee);
                let callee_base = pascal_words(&registry.name_of(&arm.callee));
                let opts: Vec<String> = arm
                    .opt_args
                    .iter()
                    .map(|e| render_expr(e, &ctx, registry, helpers))
                    .collect();
                let _ = writeln!(o, "      case {label}: {{");
                match mode {
                    OutMode::Core => unreachable!("dispatch tier is exempt from the merge"),
                    OutMode::Scalar => {
                        let opts = if opts.is_empty() {
                            String::new()
                        } else {
                            format!(", {}", opts.join(", "))
                        };
                        let _ = writeln!(
                            o,
                            "         {cls} sub = {callee_base}OpenInternal({bar_args}, startIdx{opts});"
                        );
                        // The arm's handle already resolved the range; this mode has
                        // no out-meta pair to read it from instead.
                        let _ = writeln!(o, "         sp.outRangeBegIdx = sub.OutRange.BegIdx;");
                        let _ = writeln!(o, "         sp.outRangeCount = sub.OutRange.Count;");
                    }
                    OutMode::Fill | OutMode::FillInternal => {
                        let fill_outs: String = arm
                            .out_map
                            .iter()
                            .map(|slot| match slot {
                                streaming::OutSlot::Forward(k) => outputs[*k].clone(),
                                streaming::OutSlot::Discard => "new double[historyLen]".to_string(),
                            })
                            .collect::<Vec<_>>()
                            .join(", ");
                        let opts = if opts.is_empty() {
                            String::new()
                        } else {
                            format!("{}, ", opts.join(", "))
                        };
                        if mode == OutMode::FillInternal {
                            // The internal variant takes the out-meta directly,
                            // so there is no range to copy back.
                            let _ = writeln!(
                                o,
                                "         {cls} sub = {callee_base}OpenAndFillInternal({bar_args}, startIdx, {opts}out outBegIdx, out outNBElement, {fill_outs});"
                            );
                            dispatch_store_sub(o, registry, arm, &outputs, "         ");
                            let _ = writeln!(o, "         break;");
                            let _ = writeln!(o, "      }}");
                            continue;
                        }
                        // The callee's public OpenAndFill reports its filled
                        // range on the handle; this body still owes its caller
                        // the out-meta pair, so copy it back out.
                        let _ = writeln!(
                            o,
                            "         {cls} sub = {callee_base}OpenAndFill({bar_args}, {opts}{fill_outs});"
                        );
                        let _ = writeln!(o, "         outBegIdx = sub.OutRange.BegIdx;");
                        let _ = writeln!(o, "         outNBElement = sub.OutRange.Count;");
                    }
                }
                dispatch_store_sub(o, registry, arm, &outputs, "         ");
                let _ = writeln!(o, "         break;");
                let _ = writeln!(o, "      }}");
            } else {
                let what = if arm.callee.is_empty() { "delegation" } else { arm.callee.as_str() };
                let _ = writeln!(o, "      case {label}:");
                let _ = writeln!(o, "         return RetCode.BadParam; /* no {what} stream */");
            }
        }
        let _ = writeln!(o, "      default:");
        let _ = writeln!(o, "         return RetCode.BadParam;");
        let _ = writeln!(o, "      }}");
        for p in &func.optional_inputs {
            let _ = writeln!(o, "      sp.{0} = {0};", p.name);
        }
        let _ = writeln!(o, "      return RetCode.Success;");
        let _ = writeln!(o, "   }}");
    }

    emit_open_wrappers(o, func, false, false, false, enums);
    emit_open_and_fill_internal_wrapper(o, func, false);
}

// ---------------------------------------------------------------------------
// Tape frames (#445): the entries a period bank steps its slots through.
// ---------------------------------------------------------------------------

/// The tape frame's parameters, after the handle. Read-only: a peek must not
/// store the bar it previews, and the bank writes each committed bar itself.
const TAPE_PARAMS: &str = "ReadOnlySpan<double> tape, int tapeBase, int tapeMask";

/// The one input a tape-set function's history is kept for.
fn tape_input(func: &FuncDef) -> String {
    let inputs = streaming::input_array_names(func);
    assert!(
        inputs.len() == 1,
        "{}: a tape frame needs exactly one input, found {}",
        func.name,
        inputs.len()
    );
    inputs[0].clone()
}

/// `<N>StepTape` / `<N>PeekTape` / `<N>TapeDetach` of a Loop or DualMode
/// function a period bank steps. The step does none of `Update`'s checks, which
/// the bank has already made. A function none of whose models keeps history of
/// the input delegates to its ordinary step and peek.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_tape_entries(
    o: &mut String,
    func: &FuncDef,
    models: &[&StreamModel],
    dual: Option<&streaming::DualModePlan>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let base = pascal_words(&base_name(func));
    let class = stream_class_name(func);
    let vt = value_surface_type(func);
    let (sig_bars, fwd_bars) = bar_params(func);
    let input = tape_input(func);
    let tape = CsTapeNames(streaming::TapeNames::new(&input));
    let mut detach: Vec<String> = Vec::new();
    for m in models {
        streaming::check_tape_eligible(m, &input).unwrap_or_else(|e| panic!("{e}"));
        for r in streaming::tape_covered_rings(m, &input) {
            let buf = streaming::NameMap::ring_buf(&CsStreamNames, &r.var, &input);
            let cap = streaming::NameMap::ring_cap(&CsStreamNames, &r.var);
            detach.push(format!("      {buf} = [];"));
            detach.push(format!("      if( {cap} > reach ) {{\n         reach = {cap};\n      }}"));
        }
        for w in streaming::tape_covered_windows(m, &input) {
            let buf = streaming::NameMap::win_buf(&CsStreamNames, &w.var, &input);
            let cap = streaming::NameMap::win_cap(&CsStreamNames, &w.var);
            detach.push(format!("      {buf} = [];"));
            detach.push(format!(
                "      if( {cap} - 1 > reach ) {{\n         reach = {cap} - 1;\n      }}"
            ));
        }
    }
    let mut seen = BTreeSet::new();
    detach.retain(|l| seen.insert(l.clone()));

    let mut step_settings = BTreeSet::new();
    for m in models {
        step_settings.extend(detect_candle_settings(&m.steady_stmts));
    }
    let fields = match dual {
        Some(dmp) => {
            let scalars = dual_scalar_union(func, &dmp.mode_a, &dmp.mode_b);
            dual_union_fields(
                func,
                &state_fields_from(func, &dmp.mode_a, &scalars, &step_settings),
                &state_fields_from(func, &dmp.mode_b, &scalars, &step_settings),
            )
        }
        None => state_fields(func, models[0], &step_settings),
    };
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let pred = dual.map(|dmp| {
        render_predicate(&params_on_state(func, &dmp.predicate), &ctx, registry, helpers)
    });
    let answer = fresh_value_expr(func, "");
    let event = registry.tape_event(&func.name.to_lowercase());
    let ev_frame = if event { EventFrame::Hot } else { EventFrame::Whole };

    // --- StepTape -----------------------------------------------------------
    let _ = writeln!(
        o,
        "\n   private {vt} {base}StepTape( {class} sp, {TAPE_PARAMS}, {sig_bars} )\n   {{"
    );
    if detach.is_empty() {
        let rare = match dual {
            Some(dmp) => periodic::rare_mode(dmp, &CsStreamNames),
            None => periodic::rare_exit(models[0], &CsStreamNames),
        };
        if let Some(rare) = rare {
            let guard = render_predicate(&params_on_state(func, &rare.guard), &ctx, registry, helpers);
            let _ = writeln!(o, "      if( {guard} )\n         {base}{RARE}StepImpl(sp, {fwd_bars});\n      else\n         {base}StepImpl(sp, {fwd_bars});");
        } else {
            let _ = writeln!(o, "      {base}StepImpl(sp, {fwd_bars});");
        }
    } else if let Some(pred) = &pred {
        let _ = writeln!(o, "      if( {pred} ) {{");
        for (k, m) in models.iter().enumerate() {
            if k == 1 {
                let _ = writeln!(o, "      }} else {{");
            }
            emit_step_body(
                o, func, m, &tape, &step_settings, stream_fma, enums, registry, helpers, counter,
                9, EventFrame::Whole,
            );
        }
        let _ = writeln!(o, "      }}");
    } else {
        emit_step_body(
            o, func, models[0], &tape, &step_settings, stream_fma, enums, registry, helpers,
            counter, 6, ev_frame,
        );
    }
    let _ = writeln!(o, "      sp.outRangeCount++;");
    let _ = writeln!(o, "      return {};\n   }}", fresh_value_expr(func, "sp"));
    if event {
        emit_tape_event(o, func, models[0], &tape, stream_fma, enums, registry, helpers, counter);
    }

    // --- PeekTape -----------------------------------------------------------
    let frame_as = |m: &StreamModel, indent: usize, predeclared: &BTreeSet<String>, ev: EventFrame| {
        peek_frame_arm_named(
            func, m, &tape, &fields, &step_settings, stream_fma, enums, registry, helpers, counter,
            indent, predeclared, ev,
        )
        .unwrap_or_else(|| panic!("{}: no tape peek frame", func.name))
    };
    let frame = |m: &StreamModel, indent: usize, predeclared: &BTreeSet<String>| frame_as(m, indent, predeclared, ev_frame);
    let _ = writeln!(
        o,
        "\n   private {vt} {base}PeekTape( {class} sp, {TAPE_PARAMS}, {sig_bars} )\n   {{"
    );
    if detach.is_empty() {
        let _ = writeln!(o, "      return sp.Peek({fwd_bars});\n   }}");
    } else if let Some(pred) = &pred {
        let outs: BTreeSet<String> =
            func.outputs.iter().map(|x| format!("cur_{}", x.name)).collect();
        for out in &func.outputs {
            let cty = out_cs_type(func, &out.name);
            let zero = if cty == "int" { "0" } else { "0.0" };
            let _ = writeln!(o, "      {cty} cur_{} = {zero};", out.name);
        }
        let _ = writeln!(o, "      if( {pred} ) {{");
        o.push_str(&frame(models[0], 9, &outs));
        let _ = writeln!(o, "      }} else {{");
        o.push_str(&frame(models[1], 9, &outs));
        let _ = writeln!(o, "      }}");
        let _ = writeln!(o, "      return {answer};\n   }}");
    } else {
        o.push_str(&frame(models[0], 6, &BTreeSet::new()));
        let _ = writeln!(o, "      return {answer};\n   }}");
    }

    // --- TapeDetach ---------------------------------------------------------
    let _ = writeln!(o, "\n   private int {base}TapeDetach( {class} sp )\n   {{");
    if detach.is_empty() {
        let _ = writeln!(o, "      return 0;\n   }}");
    } else {
        let _ = writeln!(o, "      int reach = 0;");
        for l in &detach {
            let _ = writeln!(o, "{l}");
        }
        let _ = writeln!(o, "      return reach;\n   }}");
    }
}

/// `<N>TapeEvent`: the event a bank runs after `<N>StepTape` when its
/// countdown runs out, with `tapeBase` where the next bar goes; returns how
/// many later steps may skip it.
#[allow(clippy::too_many_arguments)]
fn emit_tape_event(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    names: &dyn streaming::NameMap,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let base = pascal_words(&base_name(func));
    let class = stream_class_name(func);
    let transition = streaming::build_transition(model, names).unwrap_or_else(|e| panic!("streaming transition: {e}"));
    let ev = periodic::cut(model, &transition, names).expect("a tape event is cut");
    let (ev_body, target, value) = ev.single();
    let p = &model.periodic[0];
    let mask = names.state(&p.mask);
    let count = names.out_count();
    let mut then_body = ev_body.to_vec();
    then_body.push(Statement::Assign { target: target.clone(), value: value.clone(), compound: false });
    let due = periodic::due(model, names).expect("a tape event is periodic");
    let event = Statement::If { condition: due, then_body, else_body: Vec::new(), cond_comments: Vec::new() };
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let _ = writeln!(o, "\n   internal static int {base}TapeEvent( {class} sp, {TAPE_PARAMS} )\n   {{");
    for (name, ty) in &streaming::temps_used(&model.temps, ev_body) {
        let (cty, _) = field_type_and_default(ty);
        let _ = writeln!(o, "      {cty} {name};");
    }
    o.push_str(&render_statement_ctx(&event, 6, &ctx, enums, registry, helpers));
    let advanced = names.state(periodic::ADVANCED);
    let _ = writeln!(o, "      int next = {count} + 1;\n      return {};\n   }}", periodic::steps_to_due_text("next", &mask, &advanced));
}

/// A dispatcher's tape entries (#445): route each to the arm's own, and answer
/// the identity path here, which is why the arms' tape frames drop theirs.
#[allow(clippy::too_many_arguments)]
fn emit_dispatch_tape(
    o: &mut String,
    func: &FuncDef,
    dp: &streaming::DispatchPlan,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let base = pascal_words(&base_name(func));
    let class = stream_class_name(func);
    let vt = value_surface_type(func);
    let (sig_bars, bar_args) = bar_params(func);
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let arms: Vec<&streaming::DispatchArm> =
        dp.arms.iter().filter(|a| a.supported && !a.callee.is_empty()).collect();
    let identity = dp.identity.as_ref().map(|idp| {
        let cond = render_predicate(&params_on_state(func, &idp.condition), &ctx, registry, helpers);
        (cond, &idp.pairs)
    });
    let callee_base = |arm: &streaming::DispatchArm| pascal_words(&registry.name_of(&arm.callee));

    // --- StepTape -----------------------------------------------------------
    let _ = writeln!(
        o,
        "\n   private {vt} {base}StepTape( {class} sp, {TAPE_PARAMS}, {sig_bars} )\n   {{"
    );
    let ret = fresh_value_expr(func, "sp");
    if let Some((cond, pairs)) = &identity {
        let _ = writeln!(o, "      if( {cond} ) {{");
        for (out, inp) in *pairs {
            let _ = writeln!(o, "         sp.cur_{out} = {inp};");
        }
        let _ = writeln!(o, "         sp.outRangeCount++;");
        let _ = writeln!(o, "         return {ret};");
        let _ = writeln!(o, "      }}");
    }
    emit_dispatch_step_switch(o, dp, &arms, &outputs, enums, registry, &|cls, arm| {
        format!(
            "{}StepTape(({cls}) sp.sub!, tape, tapeBase, tapeMask, {bar_args})",
            callee_base(arm)
        )
    });
    let _ = writeln!(o, "      sp.outRangeCount++;");
    let _ = writeln!(o, "      return {ret};\n   }}");

    // --- PeekTape -----------------------------------------------------------
    let _ = writeln!(
        o,
        "\n   private {vt} {base}PeekTape( {class} sp, {TAPE_PARAMS}, {sig_bars} )\n   {{"
    );
    o.push_str(&dispatch_peek_frame_with(
        func, dp, &arms, &outputs, &ctx, enums, registry, helpers, 6,
        &|cls: &str, arm: &streaming::DispatchArm| {
            format!(
                "{}PeekTape(({cls}) sp.sub!, tape, tapeBase, tapeMask, {bar_args})",
                callee_base(arm)
            )
        },
    ));
    let _ = writeln!(o, "      return {};\n   }}", fresh_value_expr(func, ""));

    // --- TapeEvent ----------------------------------------------------------
    if registry.tape_event(&func.name.to_lowercase()) {
        let _ = writeln!(o, "\n   internal static int {base}TapeEvent( {class} sp, {TAPE_PARAMS} )\n   {{");
        if let Some((cond, _)) = &identity {
            let _ = writeln!(o, "      if( {cond} ) {{\n         return int.MaxValue;\n      }}");
        }
        let _ = writeln!(o, "      switch( sp.{} )\n      {{", dp.param);
        for arm in arms.iter().filter(|a| registry.tape_event(&a.callee)) {
            let label = render_csharp_switch_label(&arm.label, enums);
            let cls = callee_stream_class(registry, &arm.callee);
            let _ = writeln!(o, "      case {label}:");
            let _ = writeln!(o, "         return {}TapeEvent(({cls}) sp.sub!, tape, tapeBase, tapeMask);", callee_base(arm));
        }
        let _ = writeln!(o, "      default:\n         return int.MaxValue;\n      }}\n   }}");
    }

    // --- TapeDetach ---------------------------------------------------------
    let _ = writeln!(o, "\n   private int {base}TapeDetach( {class} sp )\n   {{");
    if let Some((cond, _)) = &identity {
        let _ = writeln!(o, "      if( {cond} ) {{\n         return 0;\n      }}");
    }
    let _ = writeln!(o, "      switch( sp.{} )\n      {{", dp.param);
    for arm in &arms {
        let label = render_csharp_switch_label(&arm.label, enums);
        let cls = callee_stream_class(registry, &arm.callee);
        let _ = writeln!(o, "      case {label}:");
        let _ = writeln!(o, "         return {}TapeDetach(({cls}) sp.sub!);", callee_base(arm));
    }
    let _ = writeln!(o, "      default:\n         return 0;\n      }}\n   }}");
}

// ---------------------------------------------------------------------------
// Period-bank tier (MAVP): a bank of sub-MA streams advanced in lockstep,
// selected per bar by the clamped variable period.
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_lines)]
fn emit_period_bank(
    o: &mut String,
    func: &FuncDef,
    plan: &streaming::PeriodBankPlan,
    registry: &Registry,
    helpers: &HelperRegistry,
    enums: &HashMap<String, EnumDef>,
) {
    let _ = helpers;
    let callee = plan.callee.as_str();
    let base = pascal_words(&base_name(func));
    let callee_pascal = pascal_words(&registry.name_of(callee));
    let subty = callee_stream_class(registry, callee);
    let callee_out0 = registry.callee_outputs(callee)[0].clone();
    let min = plan.min_param.as_str();
    let max = plan.max_param.as_str();
    let price = plan.price_input.as_str();
    let period = plan.period_input.as_str();
    let out = plan.output.as_str();

    // Callee opt args in the callee's signature order (from the plan; the
    // lookback binds the period slot to the MAX param — the shared anchor).
    let opts_of = |period_arg: &str| -> String {
        plan.callee_opts
            .iter()
            .map(|a| match a {
                streaming::PeriodBankArg::Period => period_arg.to_string(),
                streaming::PeriodBankArg::MAType => plan.matype_param.clone(),
            })
            .collect::<Vec<_>>()
            .join(", ")
    };
    let lb_args = opts_of(max);
    let open_opts = opts_of(&format!("{min} + bankIdx"));

    // MATypes whose value is the callee's batch over the tape tail keep no
    // bank: see streaming::window_evaluable.
    let window_labels = registry.window_labels(&func.name.to_lowercase());
    let windowed = !window_labels.is_empty();
    let callee_args = |per: &str, ty: &str| -> String {
        plan.callee_opts
            .iter()
            .map(|a| match a {
                streaming::PeriodBankArg::Period => per.to_string(),
                streaming::PeriodBankArg::MAType => ty.to_string(),
            })
            .collect::<Vec<_>>()
            .join(", ")
    };
    let matype = plan.matype_param.as_str();
    let clamp_into = |o: &mut String, pad: &str, var: &str, x: &str, h: &str| {
        let _ = writeln!(o, "{pad}int {var} = (int){x};");
        let _ = writeln!(o, "{pad}if( {var} < {h}{min} ) {{");
        let _ = writeln!(o, "{pad}   {var} = {h}{min};");
        let _ = writeln!(o, "{pad}}} else if( {var} > {h}{max} ) {{");
        let _ = writeln!(o, "{pad}   {var} = {h}{max};");
        let _ = writeln!(o, "{pad}}}");
    };
    // Locals carry a `w` prefix: C# rejects a nested local that shadows one the
    // enclosing eager body declares later. A window-mode Open starts from
    // Lookback(max) like the bank does, so every selected period's window must
    // fit inside it; a band where one does not falls back to the bank.
    let window_gate = |o: &mut String| {
        let _ = writeln!(o, "      bool window = {base}WindowMode({matype});");
        let _ = writeln!(o, "      if( {max} - {min} + 1 < {} ) window = false;", crate::streaming::WINDOW_MIN_BAND);
        let _ = writeln!(o, "      if( window ) {{");
        let _ = writeln!(o, "         for( int wk = 0; wk < {max} - {min} + 1; wk++ ) {{");
        let _ = writeln!(
            o,
            "            if( {callee_pascal}Lookback({}) > lookbackTotal ) {{",
            callee_args(&format!("{min} + wk"), matype)
        );
        let _ = writeln!(o, "               window = false;\n               break;\n            }}");
        let _ = writeln!(o, "         }}\n      }}");
    };

    let push_bar = |o: &mut String, pad: &str, bar: &str| {
        let _ = writeln!(o, "{pad}sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;");
        let _ = writeln!(o, "{pad}sp.tape[sp.tapePos] = {bar};");
        let _ = writeln!(o, "{pad}int tapeBase = sp.tapePos + sp.tapeMask + 1;");
    };
    let event = registry.tape_event(callee);
    let count_down = |o: &mut String, pad: &str| {
        if event {
            let _ = writeln!(o, "{pad}if( sp.bankEventCountdown == 0 ) {{");
            let _ = writeln!(o, "{pad}   sp.bankEventCountdown = {base}BankEvent(bank, sp.tape, tapeBase + 1, sp.tapeMask);");
            let _ = writeln!(o, "{pad}}} else {{\n{pad}   sp.bankEventCountdown--;\n{pad}}}");
        }
    };
    let step_tape = |bar: &str| {
        format!("{callee_pascal}StepTape(bank[bankIdx], sp.tape, tapeBase, sp.tapeMask, {bar})")
    };
    let track_reach = |o: &mut String, pad: &str, slot: &str| {
        let _ = writeln!(o, "{pad}int slotReach = {callee_pascal}TapeDetach({slot});");
        let _ = writeln!(o, "{pad}if( slotReach > reach ) {{");
        let _ = writeln!(o, "{pad}   reach = slotReach;");
        let _ = writeln!(o, "{pad}}}");
    };

    // --- handle class -------------------------------------------------------
    let mut fields = base_fields(func);
    fields.push(("tapeMask".into(), "int".into(), "0".into()));
    fields.push(("tapePos".into(), "int".into(), "0".into()));
    fields.push(("tape".into(), "double[]".into(), "[]".into()));
    let mut extra_members = format!(
        "      // {}ne sub-{} stream per period in [{min}, {max}], advanced in lockstep.\n      internal {subty}[] bank = [];\n",
        if windowed { "Empty in window mode; otherwise o" } else { "O" },
        callee.to_uppercase()
    );
    if event {
        let _ = writeln!(extra_members, "      // Bank steps left before one lands on a {callee_pascal}TapeEvent; 0 is always safe.\n      internal int bankEventCountdown;");
    }
    // An array copy is SHALLOW whatever spelling it uses: the bank must copy
    // element-wise or a peek would advance the LIVE handle's sub-streams
    // through the aliased slots.
    let mut copy_extra = String::new();
    let _ = writeln!(copy_extra, "         this.bank = new {subty}[other.bank.Length];");
    let _ = writeln!(copy_extra, "         for( int bankIdx = 0; bankIdx < other.bank.Length; bankIdx++ ) {{");
    let _ = writeln!(copy_extra, "            this.bank[bankIdx] = new {subty}(other.bank[bankIdx]);");
    let _ = writeln!(copy_extra, "         }}");
    if event {
        let _ = writeln!(copy_extra, "         this.bankEventCountdown = other.bankEventCountdown;");
    }
    let subs = SubMembers::copying(copy_extra);
    // The peek frame: only the SELECTED slot is peeked. The other slots' next
    // values are not this bar's answer and peeking is non-committing per
    // handle, so advancing them would be work thrown away — which is why the
    // step advances all of them and the frame does not.
    let mut bank_frame = String::new();
    let _ = writeln!(bank_frame, "         int cp = (int){period};");
    let _ = writeln!(bank_frame, "         if( cp < sp.{min} ) {{");
    let _ = writeln!(bank_frame, "            cp = sp.{min};");
    let _ = writeln!(bank_frame, "         }} else if( cp > sp.{max} ) {{");
    let _ = writeln!(bank_frame, "            cp = sp.{max};");
    let _ = writeln!(bank_frame, "         }}");
    let _ = writeln!(bank_frame, "         int slot = cp - sp.{min};");
    let peek_tape = format!(
        "sp.core.{callee_pascal}PeekTape(sp.bank[slot], sp.tape, ((sp.tapePos + 1) & sp.tapeMask) + sp.tapeMask + 1, sp.tapeMask, {price})"
    );
    if windowed {
        let _ = writeln!(
            bank_frame,
            "         double cur_{out} = sp.bank.Length == 0 ? sp.core.{base}EvalWindow(sp, {price}, cp) : {peek_tape};"
        );
    } else {
        let _ = writeln!(bank_frame, "         double cur_{out} = {peek_tape};");
    }
    emit_handle_class_with_members(o, func, &fields, &subs, &extra_members, Some(&bank_frame));

    // --- step: advance ALL slots, output the clamped-period slot ------------
    emit_step_sig(o, func, "", false);
    let _ = writeln!(o, "      int cp = (int){period};");
    let _ = writeln!(o, "      if( cp < sp.{min} ) {{");
    let _ = writeln!(o, "         cp = sp.{min};");
    let _ = writeln!(o, "      }} else if( cp > sp.{max} ) {{");
    let _ = writeln!(o, "         cp = sp.{max};");
    let _ = writeln!(o, "      }}");
    if windowed {
        // The tape takes the bar only once the value exists: a throw changes nothing.
        let _ = writeln!(o, "      if( sp.bank.Length == 0 ) {{");
        let _ = writeln!(o, "         double v = {base}EvalWindow(sp, {price}, cp);");
        let _ = writeln!(o, "         sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;");
        let _ = writeln!(o, "         sp.tape[sp.tapePos] = {price};");
        let _ = writeln!(o, "         sp.cur_{out} = v;");
        let _ = writeln!(o, "         return;\n      }}");
    }
    let _ = writeln!(o, "      int slot = cp - sp.{min};");
    push_bar(o, "      ", price);
    // The one array hoist this emitter does. There is no general hoisting pass
    // (measured noise, 3.35–3.48 against 3.39–3.47 ns/bar); a COUNTED loop
    // bound is the exception, where it genuinely drops a bounds check per bar.
    let _ = writeln!(o, "      {subty}[] bank = sp.bank;");
    let _ = writeln!(o, "      for( int bankIdx = 0; bankIdx < bank.Length; bankIdx++ ) {{");
    let _ = writeln!(o, "         double subValue = {};", step_tape(price));
    let _ = writeln!(o, "         if( bankIdx == slot ) {{");
    let _ = writeln!(o, "            sp.cur_{out} = subValue;");
    let _ = writeln!(o, "         }}");
    let _ = writeln!(o, "      }}");
    count_down(o, "      ");
    let _ = writeln!(o, "   }}");
    if event {
        let _ = writeln!(o, "\n   [MethodImpl(MethodImplOptions.NoInlining)]");
        let _ = writeln!(o, "   private static int {base}BankEvent( {subty}[] bank, ReadOnlySpan<double> tape, int tapeBase, int tapeMask )\n   {{");
        let _ = writeln!(o, "      int next = int.MaxValue;");
        let _ = writeln!(o, "      for( int bankIdx = 0; bankIdx < bank.Length; bankIdx++ ) {{");
        let _ = writeln!(o, "         int n = {callee_pascal}TapeEvent(bank[bankIdx], tape, tapeBase, tapeMask);");
        let _ = writeln!(o, "         if( n < next ) {{\n            next = n;\n         }}\n      }}");
        let _ = writeln!(o, "      return next;\n   }}");
    }

    // --- TapeOpen -----------------------------------------------------------
    let class = stream_class_name(func);
    let _ = writeln!(
        o,
        "\n   private static void {base}TapeOpen( {class} sp, ReadOnlySpan<double> {price}, int reach )\n   {{"
    );
    // Strictly above: at size == reach the deepest read lands on the current
    // bar's slot and returns the wrong bar with no other symptom.
    let _ = writeln!(o, "      int size = 1;");
    let _ = writeln!(o, "      while( size <= reach ) {{\n         size <<= 1;\n      }}");
    let _ = writeln!(o, "      int historyLen = {price}.Length;");
    let _ = writeln!(o, "      sp.tape = new double[size];");
    let _ = writeln!(o, "      sp.tapeMask = size - 1;");
    let _ = writeln!(
        o,
        "      for( int b = (historyLen > size)? historyLen - size : 0; b < historyLen; b++ ) {{"
    );
    let _ = writeln!(o, "         sp.tape[b & sp.tapeMask] = {price}[b];");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      sp.tapePos = (historyLen - 1) & sp.tapeMask;");
    let _ = writeln!(o, "   }}");

    if windowed {
        let _ = writeln!(o, "\n   private static bool {base}WindowMode( MAType maType )\n   {{");
        let _ = writeln!(o, "      switch( maType )\n      {{");
        if window_labels.iter().any(|l| l == "*") {
            let _ = writeln!(o, "      default:\n         return true;");
        } else {
            for label in window_labels {
                let _ = writeln!(o, "      case {}:", render_csharp_switch_label(label, enums));
            }
            let _ = writeln!(o, "         return true;\n      default:\n         return false;");
        }
        let _ = writeln!(o, "      }}\n   }}");

        // The window is the `lb` committed bars before the incoming one, read
        // from the tape, then that bar: the same values, in the same order, as
        // the batch reads for it.
        let _ = writeln!(o, "\n   internal double {base}EvalWindow( {class} sp, double {price}, int cp )\n   {{");
        let _ = writeln!(
            o,
            "      int lb = {callee_pascal}Lookback({});",
            callee_args("cp", &format!("sp.{matype}"))
        );
        let _ = writeln!(
            o,
            "      Span<double> win = lb + 1 <= 128 ? stackalloc double[lb + 1] : new double[lb + 1];"
        );
        let _ = writeln!(o, "      for( int i = 0; i < lb; i++ ) {{");
        let _ = writeln!(o, "         win[i] = sp.tape[(sp.tapePos + sp.tapeMask + 2 - lb + i) & sp.tapeMask];");
        let _ = writeln!(o, "      }}");
        let _ = writeln!(o, "      win[lb] = {price};");
        let _ = writeln!(o, "      Span<double> wOut = stackalloc double[1];");
        let _ = writeln!(
            o,
            "      {callee_pascal}(lb, lb, win, {}, wOut);",
            callee_args("cp", &format!("sp.{matype}"))
        );
        let _ = writeln!(o, "      return wOut[0];\n   }}");
    }

    // --- open body (Scalar) -------------------------------------------------
    let own_lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let own_lb_call = format!("{base}Lookback({})", own_lb_args.join(", "));
    emit_open_body_sig(o, func, OutMode::Scalar);
    let _ = writeln!(o, "      int historyLen = {price}.Length;");
    emit_open_validation(o, func, OutMode::Scalar, enums);
    let _ = writeln!(o, "      /* An inverted [min, max] period window is invalid (batch rejects). */");
    let _ = writeln!(o, "      if( {min} > {max} ) {{");
    let _ = writeln!(o, "         return RetCode.BadParam;");
    let _ = writeln!(o, "      }}");
    // Own-lookback precheck BEFORE opening the bank: a bank sub's reject would
    // carry the callee's message prefix, not this function's (stable-prefix
    // contract; the Fill body below has the equivalent check).
    let _ = writeln!(o, "      if( historyLen < {own_lb_call} + 1 ) {{");
    let _ = writeln!(o, "         return RetCode.InsufficientHistory;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(
        o,
        "      /* Seed EVERY sub at the SHARED max-period lookback, exactly as batch\n\
         \x20      * does: it clamps startIdx up to lookback(maxPeriod) and calls the callee\n\
         \x20      * with that same start for every period. Seeding each sub at its own\n\
         \x20      * (smaller) lookback would seed the recurrence from a different bar and\n\
         \x20      * diverge for every period < maxPeriod. */"
    );
    let _ = writeln!(o, "      int lookbackTotal = {callee_pascal}Lookback({lb_args});");
    let _ = writeln!(o, "      int subStart = (startIdx < lookbackTotal)? lookbackTotal : startIdx;");
    // The bank is opened at `subStart`, so the history has to reach it.
    let _ = writeln!(o, "      if( historyLen < subStart + 1 ) {{");
    let _ = writeln!(o, "         return RetCode.InsufficientHistory;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      int nBank = {max} - {min} + 1;");
    if windowed {
        window_gate(o);
        let _ = writeln!(o, "      if( window ) {{");
        let _ = writeln!(o, "         {base}TapeOpen(sp, {price}, lookbackTotal);");
        clamp_into(o, "         ", "wcp", &format!("{period}[historyLen - 1]"), "");
        let _ = writeln!(o, "         Span<double> wOut = stackalloc double[1];");
        let _ = writeln!(
            o,
            "         {callee_pascal}(historyLen - 1, historyLen - 1, {price}, {}, wOut);",
            callee_args("wcp", matype)
        );
        for p in &func.optional_inputs {
            let _ = writeln!(o, "         sp.{0} = {0};", p.name);
        }
        let _ = writeln!(o, "         sp.cur_{out} = wOut[0];");
        let _ = writeln!(o, "         sp.outRangeBegIdx = subStart;");
        let _ = writeln!(o, "         sp.outRangeCount = historyLen - subStart;");
        let _ = writeln!(o, "         return RetCode.Success;\n      }}");
    }
    let _ = writeln!(o, "      {subty}[] bank = new {subty}[nBank];");
    let _ = writeln!(o, "      int reach = 0;");
    let _ = writeln!(o, "      for( int bankIdx = 0; bankIdx < nBank; bankIdx++ ) {{");
    let _ = writeln!(o, "         bank[bankIdx] = {callee_pascal}OpenInternal({price}, subStart, {open_opts});");
    track_reach(o, "         ", "bank[bankIdx]");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      {base}TapeOpen(sp, {price}, reach);");
    let _ = writeln!(o, "      int cp = (int){period}[historyLen - 1];");
    let _ = writeln!(o, "      if( cp < {min} ) {{");
    let _ = writeln!(o, "         cp = {min};");
    let _ = writeln!(o, "      }} else if( cp > {max} ) {{");
    let _ = writeln!(o, "         cp = {max};");
    let _ = writeln!(o, "      }}");
    for p in &func.optional_inputs {
        let _ = writeln!(o, "      sp.{0} = {0};", p.name);
    }
    let _ = writeln!(o, "      sp.bank = bank;");
    let _ = writeln!(o, "      sp.cur_{out} = bank[cp - {min}].cur_{callee_out0};");
    // `subStart` is the resolved max(startIdx, lookback) the whole bank was
    // opened at, which is the range's start by definition (issue #241).
    let _ = writeln!(o, "      sp.outRangeBegIdx = subStart;");
    let _ = writeln!(o, "      sp.outRangeCount = historyLen - subStart;");
    let _ = writeln!(o, "      return RetCode.Success;");
    let _ = writeln!(o, "   }}");

    // --- open body (Fill): no per-bar array exists to un-discard (the bank
    // yields one selected scalar per bar), so fill genuinely re-runs history:
    // seed the bank on the first-output-bar prefix, emit that bar, then replay
    // updates over the remaining history selecting per bar. ------------------
    emit_open_body_sig(o, func, OutMode::Fill);
    emit_out_meta_seed(o);
    let _ = writeln!(o, "      int historyLen = {price}.Length;");
    emit_open_validation(o, func, OutMode::Fill, enums);
    let _ = writeln!(o, "      /* An inverted [min, max] period window is invalid (batch rejects). */");
    let _ = writeln!(o, "      if( {min} > {max} ) {{");
    let _ = writeln!(o, "         return RetCode.BadParam;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      int lookbackTotal = {callee_pascal}Lookback({lb_args});");
    let _ = writeln!(o, "      if( historyLen < lookbackTotal + 1 ) {{");
    let _ = writeln!(o, "         return RetCode.InsufficientHistory;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      int nBank = {max} - {min} + 1;");
    if windowed {
        // One batch call per run of equal clamped periods.
        window_gate(o);
        let _ = writeln!(o, "      if( window ) {{");
        let _ = writeln!(o, "         for( int wt = lookbackTotal, wt1; wt < historyLen; wt = wt1 + 1 ) {{");
        clamp_into(o, "            ", "wcp", &format!("{period}[wt]"), "");
        let _ = writeln!(o, "            for( wt1 = wt; wt1 + 1 < historyLen; wt1++ ) {{");
        clamp_into(o, "               ", "wcp2", &format!("{period}[wt1 + 1]"), "");
        let _ = writeln!(o, "               if( wcp2 != wcp ) {{\n                  break;\n               }}");
        let _ = writeln!(o, "            }}");
        let _ = writeln!(
            o,
            "            {callee_pascal}(wt, wt1, {price}, {}, {out}.Slice(wt - lookbackTotal, wt1 - wt + 1));",
            callee_args("wcp", matype)
        );
        let _ = writeln!(o, "         }}");
        let _ = writeln!(o, "         {base}TapeOpen(sp, {price}, lookbackTotal);");
        let _ = writeln!(o, "         outBegIdx = lookbackTotal;");
        let _ = writeln!(o, "         outNBElement = historyLen - lookbackTotal;");
        for p in &func.optional_inputs {
            let _ = writeln!(o, "         sp.{0} = {0};", p.name);
        }
        let _ = writeln!(o, "         sp.cur_{out} = {out}[outNBElement - 1];");
        let _ = writeln!(o, "         return RetCode.Success;\n      }}");
    }
    let _ = writeln!(o, "      /* Seed each sub at the first output bar (lookbackTotal), NOT the last. */");
    let _ = writeln!(o, "      {subty}[] bank = new {subty}[nBank];");
    let _ = writeln!(o, "      double[] scratch = new double[nBank];");
    let _ = writeln!(o, "      double[] seedPrefix = new double[lookbackTotal + 1];");
    let _ = writeln!(o, "      {price}.Slice(0, lookbackTotal + 1).CopyTo(seedPrefix);");
    let _ = writeln!(o, "      int reach = 0;");
    let _ = writeln!(o, "      for( int bankIdx = 0; bankIdx < nBank; bankIdx++ ) {{");
    let _ = writeln!(o, "         {subty} sub = {callee_pascal}OpenInternal(seedPrefix, lookbackTotal, {open_opts});");
    let _ = writeln!(o, "         bank[bankIdx] = sub;");
    let _ = writeln!(o, "         scratch[bankIdx] = sub.cur_{callee_out0};");
    track_reach(o, "         ", "sub");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      {base}TapeOpen(sp, seedPrefix, reach);");
    let _ = writeln!(o, "      /* First output bar (lookbackTotal), then replay the remaining history. */");
    let _ = writeln!(o, "      int cp = (int){period}[lookbackTotal];");
    let _ = writeln!(o, "      if( cp < {min} ) {{");
    let _ = writeln!(o, "         cp = {min};");
    let _ = writeln!(o, "      }} else if( cp > {max} ) {{");
    let _ = writeln!(o, "         cp = {max};");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      {out}[0] = scratch[cp - {min}];");
    let _ = writeln!(o, "      for( int t = lookbackTotal + 1; t < historyLen; t++ ) {{");
    push_bar(o, "         ", &format!("{price}[t]"));
    let _ = writeln!(o, "         for( int bankIdx = 0; bankIdx < nBank; bankIdx++ ) {{");
    let _ = writeln!(o, "            scratch[bankIdx] = {};", step_tape(&format!("{price}[t]")));
    let _ = writeln!(o, "         }}");
    count_down(o, "         ");
    let _ = writeln!(o, "         cp = (int){period}[t];");
    let _ = writeln!(o, "         if( cp < {min} ) {{");
    let _ = writeln!(o, "            cp = {min};");
    let _ = writeln!(o, "         }} else if( cp > {max} ) {{");
    let _ = writeln!(o, "            cp = {max};");
    let _ = writeln!(o, "         }}");
    let _ = writeln!(o, "         {out}[t - lookbackTotal] = scratch[cp - {min}];");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      outBegIdx = lookbackTotal;");
    let _ = writeln!(o, "      outNBElement = historyLen - lookbackTotal;");
    for p in &func.optional_inputs {
        let _ = writeln!(o, "      sp.{0} = {0};", p.name);
    }
    let _ = writeln!(o, "      sp.bank = bank;");
    let _ = writeln!(o, "      sp.cur_{out} = {out}[outNBElement - 1];");
    let _ = writeln!(o, "      return RetCode.Success;");
    let _ = writeln!(o, "   }}");

    emit_open_wrappers(o, func, false, false, false, enums);
}

// ---------------------------------------------------------------------------
// Composed tier (STOCH class): producer transition + pipeline of owned public
// sub-handles, mirroring java_stream's emit_composed with the same managed
// simplifications: GC replaces every cleanup ladder and series-free replay,
// and the peek frame drives each sub-stream's own public peek rather than
// committing anything.
// ---------------------------------------------------------------------------

/// Composed producer name map: identical to [`CsStreamNames`] except the
/// intermediate series' "output" write lands in a BARE `cur_<series>` local
/// rather than on the handle — that value is consumed by the pipeline in the
/// same step and never survives the bar.
struct CsComposedNames {
    series: String,
}

impl streaming::NameMap for CsComposedNames {
    fn tests_slot_offset(&self) -> bool {
        true
    }
    fn hoists_wrapped_slot(&self) -> bool {
        true
    }
    fn state(&self, name: &str) -> String {
        format!("sp.{name}")
    }
    fn bar(&self, array: &str) -> String {
        array.to_string()
    }
    fn output(&self, name: &str) -> Expr {
        if name == self.series {
            Expr::Var(format!("cur_{name}"))
        } else {
            Expr::Var(format!("sp.cur_{name}"))
        }
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        format!("sp.ring_{var}_{array}")
    }
    fn ring_pos(&self, var: &str) -> String {
        format!("sp.ringPos_{var}")
    }
    fn ring_lag(&self, var: &str) -> String {
        format!("sp.ringLag_{var}")
    }
    fn ring_cap(&self, var: &str) -> String {
        format!("sp.ringCap_{var}")
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        format!("sp.win_{var}_{array}")
    }
    fn win_pos(&self, var: &str) -> String {
        format!("sp.winPos_{var}")
    }
    fn win_cap(&self, var: &str) -> String {
        format!("sp.winCap_{var}")
    }
    fn circ_buf(&self, storage: &str) -> String {
        format!("sp.cb_{storage}")
    }
    fn extrema_buf(&self, array: &str) -> String {
        format!("sp.x_{array}")
    }
    fn extrema_mask(&self) -> String {
        "sp.xMask".to_string()
    }
}

/// The composed step's locals: the producer's temps, the map temps, and the
/// plan's `cur_` scalars.
fn emit_composed_step_decls(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    cur_scalars: &[String],
    indent: usize,
    frame: bool,
) {
    let pad = " ".repeat(indent);
    // In a frame the producer's temps are declared by the frame builder, beside
    // the locals its stores live in.
    if let (Some(model), false) = (&cp.producer, frame) {
        for (name, ty) in &model.temps {
            let (cty, default) = field_type_and_default(ty);
            let _ = writeln!(o, "{pad}{cty} {name} = {default};");
        }
    }
    for (name, ty) in &cp.map_temps {
        let (cty, default) = field_type_and_default(ty);
        let _ = writeln!(o, "{pad}{cty} {name} = {default};");
    }
    for name in cur_scalars {
        let ty = out_cs_type(func, name);
        let zero = if ty == "int" { "0" } else { "0.0" };
        let _ = writeln!(o, "{pad}{ty} cur_{name} = {zero};");
    }
    let (lag_reals, lag_ints) = streaming::lag_step_locals(cp, !frame);
    for name in &lag_reals {
        let _ = writeln!(o, "{pad}double {name} = 0.0;");
    }
    for name in &lag_ints {
        let _ = writeln!(o, "{pad}int {name} = 0;");
    }
}

/// The composed `StepImpl`: producer transition (writing `cur_<series>`), then
/// the batch-tail pipeline through the owned sub handles, combine maps per bar,
/// delay-line pushes, and the `sp.cur_*` output stores.
///
/// `frame` renders the same pipeline as `Peek`'s body instead: the producer as
/// a peek frame, each sub entered through its PUBLIC `Peek`, the delay-line push
/// dropped (nothing below loads it back), and the outputs left in locals.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_composed_step(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    registry: &Registry,
    outputs: &[String],
    enums: &HashMap<String, EnumDef>,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    fields: &[Field],
    frame: bool,
) -> Option<String> {
    // In a frame the body is the peek method's, three columns deeper.
    let indent = if frame { 9 } else { 6 };
    let pad = " ".repeat(indent);
    let mut sink = String::new();
    let o: &mut String = if frame { &mut sink } else { o };
    if !frame {
        emit_step_sig(o, func, "", false);
    }
    let cur_scalars = cp.cur_scalars();

    emit_composed_step_decls(o, func, cp, &cur_scalars, indent, frame);
    // An output the pipeline reaches only through an ALIAS is written by the
    // tail loop below and by nothing else, so it never enters `cur_scalars`. In
    // the step that write lands on `sp.cur_<out>`; in a frame the bare name
    // would resolve to that same FIELD and commit it. Give it a local.
    let mut aliased: Vec<String> = Vec::new();
    if frame {
        for out in outputs {
            if !cur_scalars.contains(out) {
                let ty = out_cs_type(func, out);
                let zero = if ty == "int" { "0" } else { "0.0" };
                let _ = writeln!(o, "{pad}{ty} cur_{out} = {zero};");
                aliased.push(out.clone());
            }
        }
    }

    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);

    if let Some(model) = &cp.producer {
        let names = CsComposedNames {
            series: cp.series.clone().expect("producer plan carries a series"),
        };
        if frame {
            let declared: BTreeSet<String> = cur_scalars
                .iter()
                .chain(aliased.iter())
                .map(|n| format!("cur_{n}"))
                .chain(cp.map_temps.iter().map(|(n, _)| n.clone()))
                .chain(cp.map_state.iter().map(|st| st.name.clone()))
                .collect();
            o.push_str(&peek_frame_arm_named(
                func, model, &names, fields, step_settings, stream_fma, enums, registry, helpers,
                counter, indent, &declared, EventFrame::Whole,
            )?);
        } else {
            // Same load-bearing local names as the loop tier — `fma::expr_is_float_typed`
            // types an operand float by the `_factor` SUFFIX and these are emitted
            // as text, never as IR VarDecls.
            for s in step_settings {
                let _ = writeln!(o, "{pad}int {s}_rangeType = sp.cs_{s}_rangeType;");
                let _ = writeln!(o, "{pad}int {s}_avgPeriod = sp.cs_{s}_avgPeriod;");
                let _ = writeln!(o, "{pad}double {s}_factor = sp.cs_{s}_factor;");
            }
            let transition = streaming::build_transition(model, &names)
                .unwrap_or_else(|e| panic!("streaming transition: {e}"));
            for st in &transition {
                o.push_str(&render_statement_ctx(st, indent, &ctx, enums, registry, helpers));
            }
        }
    }

    // Pipeline: the batch tail, one scalar per bar through the sub handles.
    let verb = if frame { "Peek" } else { "Update" };
    let _ = writeln!(o, "{pad}/* Pipeline the new bar through the sub-streams (batch tail order). */");
    let lag_names = CsComposedNames { series: cp.series.clone().unwrap_or_default() };
    let render_all = |o: &mut String, stmts: &[Statement]| {
        for st in stmts {
            o.push_str(&render_statement_ctx(st, indent, &ctx, enums, registry, helpers));
        }
    };
    render_all(o, &streaming::lag_snapshots(cp, None, !frame));
    // Loaded after the sub-calls, so nothing holds it across them.
    let mut state_loaded = false;
    for (si, step) in cp.steps.iter().enumerate() {
        match step {
            streaming::UpdateStep::Sub { sub_idx } => {
                let sub = &cp.subs[*sub_idx];
                let callee_key = sub.callee.to_lowercase();
                let (loads, args) = streaming::lower_sub_sources(cp, *sub_idx, &lag_names);
                render_all(o, &loads);
                let arg_str = args.join(", ");
                if sub.dsts.len() == 1 {
                    let d = &sub.dsts[0];
                    let _ = writeln!(o, "{pad}cur_{d} = sp.sub{sub_idx}.{verb}({arg_str});");
                } else {
                    let vt = callee_value_type(registry, &callee_key);
                    let _ = writeln!(o, "{pad}{{");
                    let _ = writeln!(o, "{pad}   {vt} subOut{sub_idx} = sp.sub{sub_idx}.{verb}({arg_str});");
                    for (k, d) in sub.dsts.iter().enumerate() {
                        let _ = writeln!(
                            o,
                            "{pad}   cur_{d} = subOut{sub_idx}.{};",
                            callee_value_member(registry, &callee_key, k)
                        );
                    }
                    let _ = writeln!(o, "{pad}}}");
                }
            }
            streaming::UpdateStep::Align { .. } => {
                render_all(o, &streaming::lower_align_step(cp, si, &lag_names));
            }
            streaming::UpdateStep::Map { .. } => {
                if !std::mem::replace(&mut state_loaded, true) {
                    for st in &cp.map_state {
                        let (cty, _) = field_type_and_default(&st.ty);
                        let _ = writeln!(o, "{pad}{cty} {0} = sp.{0};", st.name);
                    }
                }
                let _ = writeln!(o, "{pad}/* Combine map (batch tail, per bar). */");
                render_all(o, &streaming::lower_map_step(cp, si, &lag_names));
            }
        }
        render_all(o, &streaming::lag_snapshots(cp, Some(si), !frame));
    }
    if !frame {
        for k in 0..cp.lines.len() {
            render_all(o, &streaming::lag_push(k, &lag_names));
        }
        for st in cp.map_state.iter().filter(|st| st.carried) {
            let _ = writeln!(o, "{pad}sp.{0} = {0};", st.name);
        }
    }
    let target = if frame { "" } else { "sp." };
    for out in outputs {
        let src = cp.output_storage(out);
        // In a frame the pipeline may already have written this very local, and
        // `x = x;` is CS1717 — an error under the shipped csproj, not a warning.
        if frame && src == format!("cur_{out}") {
            continue;
        }
        let _ = writeln!(o, "{pad}{target}cur_{out} = {src};");
    }
    if frame {
        return Some(sink);
    }
    let _ = writeln!(o, "   }}");
    None
}

/// The transcribed (region, tail) for the composed open: output arrays renamed
/// to their `sc_` scratch arrays, early-success returns mapped to the
/// insufficient-history signal, final tail return dropped. No out-meta rewrite
/// (the out-meta pair is a real `out int` parameter under its batch name).
fn build_composed_open_bodies(
    cp: &streaming::ComposedPlan,
    outputs: &[String],
) -> (Vec<Statement>, Vec<Statement>) {
    let outs = outputs.to_vec();
    let fe = move |e: Expr| -> Expr {
        match e {
            Expr::Var(v) if outs.contains(&v) => Expr::Var(format!("sc_{v}")),
            Expr::ArrayAccess(name, idx) if outs.contains(&name) => {
                Expr::ArrayAccess(format!("sc_{name}"), idx)
            }
            other => other,
        }
    };
    let fs = move |s: Statement| -> Option<Statement> {
        match s {
            Statement::Return { value } => {
                let mapped = match value {
                    Some(Expr::Var(v)) => Some(Expr::Var(map_open_return(&v))),
                    other => panic!("composed open: unexpected return shape {other:?}"),
                };
                Some(Statement::Return { value: mapped })
            }
            other => Some(other),
        }
    };
    // `cp.region`, NEVER `func.body[..tail_start]`: the region is an owned Vec
    // precisely because any leading parameter-guarded fast-path block is
    // filtered out of it, and a bypass here reintroduces the block.
    let region: Vec<Statement> = cp.region.clone();
    let mut tail: Vec<Statement> = cp.tail.to_vec();
    if matches!(tail.last(), Some(Statement::Return { .. })) {
        tail.pop();
    }
    (
        streaming::rewrite_stmts(&region, &fe, &fs),
        streaming::rewrite_stmts(&tail, &fe, &fs),
    )
}

/// Composed open body: the merged `<Name>OpenImpl` — scratch `sc_` output arrays plus
/// a verbatim transcription of the batch body with sub-streams opened at the
/// exact consumption points, then capture.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_composed_open(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    outputs: &[String],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    // The composed fill/scratch path hardcodes double arrays (mirrors C/Rust/Java).
    let empty = HashSet::new();

    emit_open_body_sig(o, func, OutMode::Core);
    emit_out_meta_seed(o);
    let (region_stmts, tail_stmts) = build_composed_open_bodies(cp, outputs);
    let combined: Vec<Statement> = cleanup_open_body(
        &region_stmts.iter().cloned().chain(tail_stmts.iter().cloned()).collect::<Vec<_>>(),
        registry,
    );
    emit_body_decls(o, func, &combined);
    emit_open_head(o, func, &[]);
    emit_open_validation(o, func, OutMode::Core, enums);
    emit_anchor_guard(o);
    // Own-lookback precheck BEFORE opening any sub: a sub's reject would carry
    // the CALLEE's message prefix ("MA open:" for a BBANDS call), breaking the
    // stable "<NAME> open:" contract. Same check the dispatch and period-bank
    // shapes already emit, for the same reason.
    //
    // It also makes the contract testable in the other direction: past this
    // point a sub rejecting is a bug in THIS function's lookback, not a caller
    // error, so it surfaces as the InvalidOperationException the reject
    // conversion already maps InternalError to rather than being silently
    // reported as the sub's insufficient history.
    //
    // Cost: one lookback call per OPEN, on a path that already allocates
    // `historyLen` doubles per output; `Update` is untouched. The rejecting path
    // is cheaper for it -- the scratch allocations below never happen.
    {
        let lb_args: Vec<String> =
            func.optional_inputs.iter().map(|p| p.name.clone()).collect();
        let lb_call = format!("{}Lookback({})", pascal_words(&base_name(func)), lb_args.join(", "));
        let _ = writeln!(o, "      if( historyLen < {lb_call} + 1 ) {{");
        let _ = writeln!(o, "         return RetCode.InsufficientHistory;");
        let _ = writeln!(o, "      }}");
    }
    if let Some(arm) = &cp.arm {
        emit_open_streamed_arm(o, func, arm, &stream_ctx(&empty, counter, stream_fma, enums), registry, helpers);
    }
    emit_extras_and_candle(o, func, &combined, registry, helpers, counter, stream_fma, enums);
    // At stride 1 the caller's array is already the destination the transcribed
    // tail writes, so the scratch aliases it instead of being allocated and
    // copied back (issue #205). Only the scalar sink still needs its own buffer.
    // See `fill_scratch_may_alias_output` for when this is unsound — and do not
    // widen its pinned destination set on the strength of it passing here.
    let alias_fill = cp.fill_scratch_may_alias_output(outputs);
    for out in outputs {
        let ty = out_cs_type(func, out);
        if alias_fill {
            let _ = writeln!(
                o,
                "      Span<{ty}> sc_{out} = outStride == 1 ? {out} : new {ty}[historyLen];"
            );
        } else {
            let _ = writeln!(o, "      Span<{ty}> sc_{out} = new {ty}[historyLen];");
        }
    }
    for (ty, name, init) in super::java_stream::managed_lag_open_locals(cp, "double[]", "[]") {
        let _ = writeln!(o, "      {ty} {name} = {init};");
    }

    // Sub-open inserts, keyed to combined region++tail indices. The sub reads
    // the produced series only up to the sub-call's endIdx, so pass a truncated
    // copy; a negative anchor clamps inside the callee exactly like batch.
    // Anchor/endIdx expressions may read out-meta locals of the transcribed
    // region (MACDEXT's outNbElement1; APO/PPO/PVO read fastNb; STOCHRSI mixes
    // outBegIdx2 with dummyNBElement), so render them with the region's
    // address-of sets. `collect_address_of_vars` is computed only to feed
    // `collect_double_address_of_vars`: C# has no `address_of_vars` context
    // field, because an int taken by address stays a plain int local.
    let ins_address_of = collect_address_of_vars(&combined);
    let ins_double_address_of = collect_double_address_of_vars(&combined, &ins_address_of);
    let ins_ctx = CsRenderCtx {
        single_precision: false,
        double_address_of_vars: &ins_double_address_of,
        float_input_params: &empty,
        inline_counter: counter,
        fma: Some(stream_fma),
        matype_map: build_matype_map(enums, crate::ir::Lang::CSharp),
        plain_selects: Cell::new(false),
        in_reduction_loop: Cell::new(false),
        loop_depth: Cell::new(0),
        batch: false,
        pooled: None,
        windows: None,
    };
    let region_len = region_stmts.len();
    // Own inputs are exactly `historyLen` long — `emit_open_validation` above
    // rejects any input whose length differs from the first one's, and `endIdx`
    // is `historyLen - 1` — so a copy of `[0, endIdx]` out of one of them
    // reproduces the array it was taken from. See the elision below.
    let own_inputs: HashSet<String> = streaming::input_array_names(func).into_iter().collect();
    let lag = CsLagOpen { cp, outputs, ctx: &ins_ctx, registry, helpers };
    let mut inserts: Vec<(usize, u8, String)> = streaming::lag_inserts(cp, region_len, &|t, a| lag.emit(t, a, 6));
    // Combined-body indices whose statement a fused sub-open replaced.
    let mut replaced: HashSet<usize> = HashSet::new();
    for (si, sub) in cp.subs.iter().enumerate() {
        let mut t = String::new();
        let callee_key = sub.callee.to_lowercase();
        let cls = callee_stream_class(registry, &callee_key);
        let callee_base = pascal_words(&registry.name_of(&callee_key));
        let sc_rewrite = |e: &Expr| -> Expr {
            streaming::rewrite_expr(e, &|x| match x {
                Expr::Var(v) if outputs.contains(&v) => Expr::Var(format!("sc_{v}")),
                other => other,
            })
        };
        let anchor = render_expr(&sc_rewrite(&sub.s_arg), &ins_ctx, registry, helpers);
        let e_arg = render_expr(&sc_rewrite(&sub.e_arg), &ins_ctx, registry, helpers);
        // C# has no slice type either, so the range the callee may read is
        // conveyed by materializing it — but as STATEMENTS, because there is no
        // expression-shaped `Arrays.copyOfRange` twin. (Never `x.Clone()`: it
        // copies the WHOLE array, which is both the wrong range and 2.3x
        // slower.) Where the range is the whole array the copy conveys nothing
        // the array does not already say, and it is a `historyLen`-element
        // allocate-copy-discard per sub-open (issue #203). Both halves of the
        // condition are decidable here: the source is one of our own inputs (so
        // its length is `historyLen`, checked above) and the range ends at
        // `endIdx` (`historyLen - 1`). Nothing mutates the argument — the same
        // parameter is `const double[]` in the C prototype and `&[f64]` in Rust
        // — so the copy was never a defence, which is also why one materialized
        // range serves a callee that is handed the same series more than once
        // (STOCHRSI feeds one RSI buffer to all three of STOCHF's price inputs,
        // exactly as the batch call does).
        //
        // THAT DEDUP RESTS ON AN INVARIANT WORTH STATING, because it is the one
        // thing Java gets structurally and C# gets only by argument. Java hands
        // each price input its own `copyOfRange` result, so two of a callee's
        // sources can never be the same array; here they can. The fusion seam
        // also drops the #108/#130 aliasing guard on the strength of
        // `SubCallStep::is_fusable()`, and that predicate compares DESTINATIONS
        // against sources and against each other — never sources against each
        // other. So sharing one buffer across a callee's inputs is sound only
        // while no `OpenImpl` ever writes through an input array. That holds
        // for all 172 today. A future body that wrote into an input would break
        // this silently, and no value gate would see it: both arms of the
        // stream-vs-batch compare would read the same corrupted buffer.
        //
        // Sizing note for the same reason: `Array.Copy` throws where Java's
        // `copyOfRange` would zero-pad a short source, and that throw is inside
        // `OpenImpl`, so it would escape the RetCode -> `Core.StreamFailure`
        // mapping and reach the caller without the stable "<NAME> open: "
        // prefix. Unreachable as long as every `subLen` is bounded by the
        // buffer it copies from, which is true at all five sites (STOCH x2,
        // STOCHF, STOCHRSI, MACDEXT).
        let mut src_locals = String::new();
        let mut materialized: std::collections::BTreeMap<String, String> =
            std::collections::BTreeMap::new();
        let mut src_names: Vec<String> = Vec::new();
        for src in &sub.srcs {
            let name = if outputs.contains(src) {
                format!("sc_{src}")
            } else {
                src.clone()
            };
            if own_inputs.contains(&name) && e_arg == "endIdx" {
                src_names.push(name);
                continue;
            }
            if let Some(existing) = materialized.get(&name) {
                src_names.push(existing.clone());
                continue;
            }
            if materialized.is_empty() {
                let _ = writeln!(src_locals, "      int subLen{si} = ({e_arg}) + 1;");
            }
            let local = format!("subSrc{si}_{}", materialized.len());
            let _ = writeln!(src_locals, "      double[] {local} = new double[subLen{si}];");
            let _ = writeln!(src_locals, "      {name}.Slice(0, subLen{si}).CopyTo({local});");
            materialized.insert(name.clone(), local.clone());
            src_names.push(local);
        }
        let opts: Vec<String> = sub
            .opt_args
            .iter()
            .map(|a| render_expr(a, &ins_ctx, registry, helpers))
            .collect();
        let opt_tail = if opts.is_empty() {
            String::new()
        } else {
            format!(", {}", opts.join(", "))
        };
        let _ = writeln!(
            t,
            "      /* Sub-stream {si}: {} over `{}`, warmed from bar 0 up to the\n\
             \x20      * sub-call's own startIdx (the seeding point). */",
            sub.callee,
            sub.srcs.join(", ")
        );
        t.push_str(&src_locals);
        // Fused (issue #192): one pass that BOTH warms the handle and fills this
        // sub-call's destination, so the batch sub-call transcribed next has
        // nothing left to compute and is dropped.
        let fused = sub.is_fusable()
            .then(|| streaming::batch_call_out_args(&tail_stmts[sub.tail_idx], sub))
            .flatten();
        if let Some((out_meta, dsts)) = fused {
            let rend = |e: &Expr| render_expr(&sc_rewrite(e), &ins_ctx, registry, helpers);
            // The callee's out-meta pair is `out int` here, so the ARGUMENT
            // needs the keyword too (CS1620). `&localBegIdx` already renders
            // `out localBegIdx`; a bare `Var` — this body's own out-parameter
            // threaded straight through, which is what STDDEV/BBANDS/STOCH pass
            // — does not, and gets it added.
            let metas: Vec<String> = out_meta
                .iter()
                .map(|e| match &sc_rewrite(e) {
                    Expr::Var(name) => format!("out {name}"),
                    other => render_expr(other, &ins_ctx, registry, helpers),
                })
                .collect();
            let dst_args: Vec<String> = dsts.iter().map(|e| rend(e)).collect();
            let _ = writeln!(
                t,
                "      {cls} sub{si} = {callee_base}OpenAndFillInternal({}, {anchor}{opt_tail}, {}, {});",
                src_names.join(", "),
                metas.join(", "),
                dst_args.join(", ")
            );
            // Keep the assignment the transcribed error handling reads.
            if let Statement::Assign { target, .. } = &tail_stmts[sub.tail_idx] {
                let _ = writeln!(
                    t,
                    "      {} = RetCode.Success;",
                    render_expr(&sc_rewrite(target), &ins_ctx, registry, helpers)
                );
            }
            replaced.insert(region_len + sub.tail_idx);
        } else {
            let _ = writeln!(
                t,
                "      {cls} sub{si} = {callee_base}OpenInternal({}, {anchor}{opt_tail});",
                src_names.join(", ")
            );
        }
        inserts.push((region_len + sub.tail_idx, 2, t));
    }
    let inserts = streaming::order_lag_inserts(inserts);

    emit_open_region(
        o, func, &combined, enums, registry, helpers, counter, stream_fma, &inserts, &replaced,
        &mut |_: &mut String| {},
    );

    // --- capture ------------------------------------------------------------
    let _ = writeln!(o, "      /* Capture the live producer state + sub handles. */");
    let _ = writeln!(o, "      if( outNBElement < 1 ) {{");
    let _ = writeln!(o, "         return RetCode.InsufficientHistory;");
    let _ = writeln!(o, "      }}");
    for (at, action) in &cp.open_actions {
        if *at == streaming::OpenAt::Epilogue {
            lag.emit(o, action, 6);
        }
    }
    let mut extra = String::new();
    for (si, _) in cp.subs.iter().enumerate() {
        let _ = writeln!(extra, "      sp.sub{si} = sub{si};");
    }
    for name in streaming::lag_handle_fields(cp) {
        let _ = writeln!(extra, "      sp.{name} = {name};");
    }
    for st in &cp.map_state {
        let _ = writeln!(extra, "      sp.{0} = {0};", st.name);
    }
    if let Some(model) = &cp.producer {
        // The producer's own "output" is the intermediate series, so its cur
        // seeding is suppressed; the real outputs seed from `sc_` below.
        emit_capture(
            o, func, model, &model.state, step_settings, registry, helpers, stream_fma,
            counter, None, &extra, enums,
        );
    } else {
        for p in &func.optional_inputs {
            let _ = writeln!(o, "      sp.{0} = {0};", p.name);
        }
        for (name, _) in &func.private_extra_params {
            let _ = writeln!(o, "      sp.{name} = {name};");
        }
        o.push_str(&extra);
    }
    // The composed `cur_*` seed from the FUNCTION outputs, never the producer
    // series/model — the producer's "output" is the intermediate.
    emit_cur_capture(o, outputs, CurSource::Scratch);
    // Both modes compute into `sc_*` and seed `sp.cur_*` from it above; only the
    // hand-back differs, and it is the ONE place a stride multiply cannot
    // express the difference — a bulk copy takes a base array, not a subscript.
    // At stride 0 there is nothing to hand back: the scalar sink is one element
    // and the handle already carries the value.
    if !alias_fill {
        for out in outputs {
            let _ = writeln!(
                o,
                "      if( outStride == 1 ) sc_{out}.Slice(0, outNBElement).CopyTo({out});"
            );
        }
    }
    let _ = writeln!(o, "      return RetCode.Success;");
    let _ = writeln!(o, "   }}");
}

/// Renders the composed Open's delay-line actions in C#.
struct CsLagOpen<'a> {
    cp: &'a streaming::ComposedPlan<'a>,
    outputs: &'a [String],
    ctx: &'a CsRenderCtx<'a>,
    registry: &'a Registry,
    helpers: &'a HelperRegistry,
}

impl CsLagOpen<'_> {
    fn batch(&self, e: &Expr) -> String {
        let outs = self.outputs;
        let e = streaming::rewrite_expr(e, &|x| match x {
            Expr::Var(v) if outs.contains(&v) => Expr::Var(format!("sc_{v}")),
            other => other,
        });
        render_expr(&e, self.ctx, self.registry, self.helpers)
    }

    fn formula(&self, edge: usize) -> String {
        streaming::render_lag_formula(&self.cp.edge_delay_formula(edge), &|t| match t {
            streaming::LagTerm::Nb(s) => streaming::lag_nb_local(*s),
            streaming::LagTerm::Const(k) => k.to_string(),
            streaming::LagTerm::Batch(e) => self.batch(e),
        })
    }

    fn emit(&self, o: &mut String, action: &streaming::OpenAction, indent: usize) {
        use streaming::{lag_line_field, LineField, OpenAction};
        let cp = self.cp;
        let pad = " ".repeat(indent);
        let fail = |o: &mut String, cond: &str, rc: &str| {
            let _ = writeln!(o, "{pad}if( {cond} ) {{\n{pad}   return RetCode.{rc};\n{pad}}}");
        };
        match action {
            OpenAction::Snapshot { def } => {
                let s = cp.snapshot_of(*def).expect("snapshotted definition");
                let _ = writeln!(o, "{pad}{} = {};", streaming::lag_nb_local(s), self.batch(&cp.snapshot_count(*def)));
            }
            OpenAction::EmptyGuard { count, floor } => {
                fail(o, &format!("{} < {floor}", self.batch(count)), "InsufficientHistory");
            }
            OpenAction::Presume { edge } => {
                fail(o, &format!("{} != 0", self.formula(*edge)), "InternalError");
            }
            OpenAction::Capture { line, tap } => {
                let t = &cp.lines[*line].taps[*tap];
                let d = streaming::lag_depth_local(*line, *tap);
                let nb = streaming::lag_nb_local(cp.snapshot_of(cp.lines[*line].def).expect("snapshotted line"));
                let _ = writeln!(o, "{pad}{d} = {};", self.formula(t.edge));
                fail(o, &format!("{d} < {} || {d} > {nb} - 1", t.capture_floor()), "InternalError");
            }
            OpenAction::Seed { line } => {
                let l = &cp.lines[*line];
                let (buf, cap, pos) = (
                    lag_line_field(*line, LineField::Buf),
                    lag_line_field(*line, LineField::Cap),
                    lag_line_field(*line, LineField::Pos),
                );
                let _ = writeln!(o, "{pad}{cap} = {};", super::java_stream::managed_lag_cap(cp, *line, Some("Math.Max")));
                for (j, tap) in l.taps.iter().enumerate() {
                    if tap.back == streaming::TapBack::Field {
                        let d = streaming::lag_depth_local(*line, j);
                        let _ = writeln!(o, "{pad}{} = ({d} < 0) ? 0 : {cap} - {d};", lag_line_field(*line, LineField::Back(j)));
                    }
                }
                let nb = streaming::lag_nb_local(cp.snapshot_of(l.def).expect("snapshotted line"));
                let src = self.batch(&Expr::Var(cp.defs[l.def].name.clone()));
                let i = streaming::lag_seed_index(*line);
                let _ = writeln!(o, "{pad}{buf} = new double[Math.Max({cap}, 1)];");
                let _ = writeln!(o, "{pad}for( int {i} = 0; {i} < {cap}; {i}++ ) {{");
                let _ = writeln!(o, "{pad}   {buf}[{i}] = {src}[{nb} - {cap} + {i}];");
                let _ = writeln!(o, "{pad}}}");
                let _ = writeln!(o, "{pad}{pos} = 0;");
            }
            OpenAction::Mirror { cond, then_, else_ } => {
                let _ = writeln!(o, "{pad}if( {} ) {{", self.batch(cond));
                for a in then_ {
                    self.emit(o, a, indent + 3);
                }
                let _ = writeln!(o, "{pad}}} else {{");
                for a in else_ {
                    self.emit(o, a, indent + 3);
                }
                let _ = writeln!(o, "{pad}}}");
            }
        }
    }
}

/// The arm's stream as (method and type prefix, output names).
fn arm_callee(arm: &streaming::StreamedArm, registry: &Registry) -> (String, Vec<String>) {
    match &arm.body {
        streaming::ArmBody::Callee { callee, .. } => {
            let key = callee.to_lowercase();
            (pascal_words(&registry.name_of(&key)), registry.callee_outputs(&key).to_vec())
        }
        streaming::ArmBody::Own(own) => {
            (pascal_words(&own.name), own.outputs.iter().map(|x| x.name.clone()).collect())
        }
    }
}

/// `Update`'s commit where the handle may hold the arm's stream.
fn arm_commit(func: &FuncDef, arm: &streaming::StreamedArm, registry: &Registry) -> String {
    let base = pascal_words(&base_name(func));
    let (_, fwd_bars) = bar_params(func);
    let (callee, outs) = arm_callee(arm, registry);
    let mut o = String::from("         if( arm != null ) {\n");
    if let [out] = func.outputs.as_slice() {
        let _ = writeln!(o, "            cur_{} = arm.Update({fwd_bars});", out.name);
    } else {
        let _ = writeln!(o, "            {callee}Value armOut = arm.Update({fwd_bars});");
        for (out, from) in func.outputs.iter().zip(&outs) {
            let _ = writeln!(o, "            cur_{} = armOut.{};", out.name, value_member_name(from));
        }
    }
    let _ = writeln!(o, "         }} else {{\n            core.{base}StepImpl(this, {fwd_bars});\n         }}");
    o
}

/// The exit ahead of `Peek`'s frame where the handle holds the arm's stream.
fn arm_peek(func: &FuncDef, arm: &streaming::StreamedArm, registry: &Registry) -> String {
    let (_, fwd_bars) = bar_params(func);
    let (callee, outs) = arm_callee(arm, registry);
    let mut o = String::from("         if( sp.arm != null ) {\n");
    if has_value_type(func) {
        let _ = writeln!(o, "            {callee}Value armOut = sp.arm.Peek({fwd_bars});");
        let args: Vec<String> = outs.iter().map(|x| format!("armOut.{}", value_member_name(x))).collect();
        let _ = writeln!(o, "            return new {}({});", value_type_name(func), args.join(", "));
    } else {
        let _ = writeln!(o, "            return sp.arm.Peek({fwd_bars});");
    }
    o.push_str("         }\n");
    o
}

/// The open's exit where the arm's guard holds. It sits below the lookback
/// precheck, so the arm's opener never rejects under a name of its own.
fn emit_open_streamed_arm(
    o: &mut String,
    func: &FuncDef,
    arm: &streaming::StreamedArm,
    ctx: &CsRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) {
    let (callee, outs) = arm_callee(arm, registry);
    let mut args = streaming::input_array_names(func);
    args.push("startIdx".to_string());
    match &arm.body {
        streaming::ArmBody::Callee { opt_args, .. } => {
            args.extend(opt_args.iter().map(|a| render_expr(a, ctx, registry, helpers)));
        }
        streaming::ArmBody::Own(own) => args.extend(own.optional_inputs.iter().map(|p| p.name.clone())),
    }
    let args = args.join(", ");
    let fills: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let _ = writeln!(o, "      if( {} ) {{", render_predicate(&arm.guard, ctx, registry, helpers));
    let _ = writeln!(o, "         {callee}Stream arm = outStride == 1");
    let _ = writeln!(o, "            ? {callee}OpenAndFillInternal({args}, out outBegIdx, out outNBElement, {})", fills.join(", "));
    let _ = writeln!(o, "            : {callee}OpenInternal({args});");
    let (beg, count) = match &arm.body {
        streaming::ArmBody::Callee { .. } => ("OutRange.BegIdx", "OutRange.Count"),
        streaming::ArmBody::Own(_) => ("outRangeBegIdx", "outRangeCount"),
    };
    let _ = writeln!(o, "         outBegIdx = arm.{beg};");
    let _ = writeln!(o, "         outNBElement = arm.{count};");
    for p in &func.optional_inputs {
        let _ = writeln!(o, "         sp.{0} = {0};", p.name);
    }
    let _ = writeln!(o, "         sp.arm = arm;");
    for (out, from) in func.outputs.iter().zip(&outs) {
        let _ = writeln!(o, "         sp.cur_{} = arm.cur_{from};", out.name);
    }
    let _ = writeln!(o, "         return RetCode.Success;\n      }}");
}

/// The stream of an arm that has a loop of its own, all internal and
/// undocumented: only the entry points `func`'s handle calls.
fn arm_stream_text(
    func: &FuncDef,
    own: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let base = pascal_words(&base_name(own));
    let class = stream_class_name(own);
    let whole = generate_unpruned(own, enums, registry, helpers);
    let dropped_lines = [
        format!("   {SECTION_MARKER}"),
        "      public OutRange OutRange ".to_string(),
        format!("      public {} Value ", value_surface_type(own)),
        format!("   /* {base}OpenAndFill anchored "),
        "   /* Internal startIdx-anchored open ".to_string(),
    ];
    let dropped_methods = [
        "      public void Advance(".to_string(),
        format!("      public {class} Clone("),
        format!("   public {class} {base}Open("),
        format!("   public {class} {base}OpenAndFill("),
    ];
    let mut found = 0;
    let mut o = String::new();
    let mut until: Option<String> = None;
    for line in whole.lines() {
        if let Some(close) = &until {
            if line == close {
                until = None;
            }
            continue;
        }
        if line.trim_start().starts_with("///") {
            continue;
        }
        if dropped_lines.iter().any(|d| line.starts_with(d.as_str())) {
            found += 1;
            continue;
        }
        if dropped_methods.iter().any(|d| line.starts_with(d.as_str())) {
            found += 1;
            until = Some(format!("{}}}", &line[..line.len() - line.trim_start().len()]));
            continue;
        }
        if line.is_empty() && (o.is_empty() || o.ends_with("\n\n")) {
            continue;
        }
        if line.trim() == "}" && o.ends_with("\n\n") {
            o.pop();
        }
        o.push_str(line);
        o.push('\n');
    }
    assert_eq!(found, dropped_lines.len() + dropped_methods.len(), "{}: arm stream layout", own.name);
    // A rejection names the function the caller opened.
    let o = o
        .replace("public ", "internal ")
        .replace(&format!("{base}Lookback("), &format!("{}Lookback(", pascal_words(&base_name(func))))
        .replace(&format!("\"{}\"", own.name), &format!("\"{}\"", func.name));
    format!("{}\n\n", o.trim_end())
}

/// The whole composed stream section.
#[allow(clippy::too_many_arguments)]
fn emit_composed(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let step_settings = match &cp.producer {
        Some(model) => detect_candle_settings(&model.steady_stmts),
        None => BTreeSet::new(),
    };

    // --- handle class -------------------------------------------------------
    let mut fields: Vec<Field> = match &cp.producer {
        Some(model) => state_fields(func, model, &step_settings),
        None => base_fields(func),
    };
    // Delay lines ride the field list (a plain array field copies with the rest);
    // sub handles need per-callee copy constructors (copy_extra).
    for name in streaming::lag_handle_fields(cp) {
        if name.starts_with("lagBuf") {
            fields.push((name, "double[]".into(), "new double[1]".into()));
        } else {
            fields.push((name, "int".into(), "0".into()));
        }
    }
    for st in &cp.map_state {
        let (cty, default) = field_type_and_default(&st.ty);
        fields.push((st.name.clone(), cty, default));
    }
    let mut extra_members = String::new();
    let mut copy_extra = String::new();
    for (si, sub) in cp.subs.iter().enumerate() {
        let callee_key = sub.callee.to_lowercase();
        let cls = callee_stream_class(registry, &callee_key);
        // `= null!`: the field is a non-nullable reference the constructors do
        // not set, which is CS8618 (an error here); `<Name>OpenImpl` overwrites it
        // before the handle escapes and every constructor is internal.
        let _ = writeln!(extra_members, "      internal {cls} sub{si} = null!;");
        let _ = writeln!(copy_extra, "         this.sub{si} = new {cls}(other.sub{si});");
    }
    let mut subs = SubMembers::copying(copy_extra);
    let mut frame = {
        let mut sink = String::new();
        emit_composed_step(
            &mut sink, func, cp, &step_settings, stream_fma, registry, &outputs, enums,
            helpers, counter, &fields, true,
        )
    };
    if let Some(arm) = &cp.arm {
        if let streaming::ArmBody::Own(own) = &arm.body {
            o.push_str(&arm_stream_text(func, own, enums, registry, helpers));
        }
        let (callee, _) = arm_callee(arm, registry);
        let _ = writeln!(extra_members, "      internal {callee}Stream? arm;");
        subs.copy = format!(
            "         if( other.arm != null ) {{\n            this.arm = new {callee}Stream(other.arm);\n         \
             }} else {{\n{}         }}\n",
            indent_block(&subs.copy, 3)
        );
        subs.commit = Some(arm_commit(func, arm, registry));
        frame = frame.map(|f| arm_peek(func, arm, registry) + &f);
    }
    emit_handle_class_with_members(o, func, &fields, &subs, &extra_members, frame.as_deref());

    emit_composed_step(
        o, func, cp, &step_settings, stream_fma, registry, &outputs, enums, helpers,
        counter, &fields, false,
    );
    emit_composed_open(
        o, func, cp, &step_settings, stream_fma, &outputs, enums, registry, helpers, counter,
    );
    emit_open_and_fill_internal_wrapper(o, func, true);
    emit_open_wrappers(o, func, true, false, false, enums);
}
