//! Rust stream emitter — the Rust twin of `backends/c_stream.rs`.
//!
//! For every YAML-declared streamable function this appends a
//! `/**** Streaming API *****/` section to the generated per-function Rust
//! file: an opaque `#[derive(Clone)]` handle, a private state struct carrying
//! the C stream struct's fields, a `<name>_step_impl` transition function on
//! `Core`, a `pub(crate) <name>_open_internal(.., startIdx, ..)`
//! composition seam, the public `<name>_open` / `<name>_open_and_fill`
//! constructors, and `update`/`peek` on the handle.
//!
//! Bit-exactness argument (same as C): `open` transcribes the ENTIRE batch
//! body through the same statement renderer as the batch backend, then
//! captures the still-live locals into the handle; the per-bar step is
//! `streaming::build_transition` rendered through the same walkers. No
//! expression text is hand-built outside the shared renderers.
//!
//! Deliberate simplifications vs the C emitter (see design spec):
//! - `peek(&self)` runs a second frame of the transition that commits nothing,
//!   as C does. The handle is never written — which is what keeps the signature
//!   `&self` and the handle `Sync` — and no buffer is copied.
//! - Drop replaces Close; RAII replaces every OOM-unwind ladder.
//! - `historyLen` is the FIRST input slice's length: empty is
//!   `Err(InsufficientHistory)` (rule rS7, after every argument check), and a
//!   multi-input open additionally requires the rest to match that length
//!   (`Err(BadParam)` otherwise).

use std::cell::Cell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt::Write;

use crate::helper_registry::HelperRegistry;
use crate::ir::{CircBuf, EnumDef, Expr, FuncDef, ParamType, Statement, VarType};
use crate::registry::Registry;
use crate::streaming::periodic::{self, EventFrame};
use crate::streaming::{self, StreamModel, StreamPlan};

use super::common;
use super::countdown;
use super::fma;
use super::handle_layout::{self, StepAccess};
use super::handle_trim;
use super::int_order::nearness;
use super::rust_doc::{fmt_real_literal, series_def};
use super::rust_lang::{
    build_matype_map, collect_for_loop_vars, collect_sentinel_vars, collect_signed_int_vars,
    collect_var_types, emit_circbuf_prolog_rust, expr_is_untyped_integer, CircBufTier,
    gen_opt_param_validation_with, render_expr, render_hoisted_blocks, render_statement,
    RustRenderCtx,
};
use crate::helper_registry::hoist_block_helpers;

/// Marker heading the generated stream section (tests slice on it; mirrors C).
pub const SECTION_MARKER: &str = "/**** Streaming API *****/";

/// Whether a Rust stream section is emitted for this function (all six
/// StreamPlan tiers are implemented, so this is simply "declared streamable").
pub fn emits_stream(func: &FuncDef, lookup: &dyn streaming::CalleeLookup) -> bool {
    if !func.streaming {
        return false;
    }
    // Every StreamPlan tier now emits a Rust stream; a plan failure would have
    // failed `generate`'s analyzability gate long before this predicate runs.
    // Resolve `PRAGMA TA_ALT` here rather than at the caller: this predicate
    // decides the crate's `pub use <Name>Stream` list, and a caller that forgot
    // would silently drop a function from the public API.
    streaming::validate_streamable(&func.resolved_for(crate::ir::Lang::Rust), lookup).is_ok()
}

/// Public handle type name: the function name, PascalCase with the acronym
/// single-capitalized, plus `Stream` (`MINUS_DI` -> `MinusDiStream`), mirroring
/// C's `TA_MINUS_DI_Stream` minus the prefix and the underscores.
pub fn stream_type_name(func: &FuncDef) -> String {
    format!("{}Stream", common::pascal_words(&func.name))
}


fn state_type_name(func: &FuncDef) -> String {
    format!("{}StreamState", common::pascal_words(&func.name))
}

/// The base an indicator's stream entry points are spelled from — `snake_case`,
/// so `SMA` yields `sma_open`/`update`/`peek`, mirroring C's `TA_SMA_Open` minus
/// the namespace prefix and the casing. `update`/`peek` carry no prefix at all
/// (they're inherent methods on the handle type, not free functions on `Core`).
fn snake(func: &FuncDef) -> String {
    common::snake_words(&func.name)
}

fn out_is_int(func: &FuncDef, name: &str) -> bool {
    func.outputs
        .iter()
        .any(|o| o.name == name && o.param_type == ParamType::Integer)
}

/// `f64` / `i32` element type of an output.
fn out_rust_type(func: &FuncDef, name: &str) -> &'static str {
    if out_is_int(func, name) {
        "i32"
    } else {
        "f64"
    }
}

/// Update/peek/open return value type: single output flattened, multi-output a
/// tuple in batch output order.
fn value_type(func: &FuncDef) -> String {
    let types: Vec<&str> = func
        .outputs
        .iter()
        .map(|o| out_rust_type(func, &o.name))
        .collect();
    if types.len() == 1 {
        types[0].to_string()
    } else {
        format!("({})", types.join(", "))
    }
}

/// Rust type of an optional parameter. Shares the batch convention, so an
/// `enum:` parameter is spelled as its enum on the streaming tier too.
fn opt_param_rust_type(p: &ParamType) -> String {
    match p {
        ParamType::Price(_) => unreachable!("price optional params do not exist"),
        other => super::rust_lang::opt_param_type(other),
    }
}

/// Rust type of a private extra param (EMA's k factor): C type string → Rust.
fn extra_param_rust_type(c_type: &str) -> &'static str {
    match c_type {
        "double" => "f64",
        "int" => "i32",
        other => panic!("unsupported private extra param type: {other}"),
    }
}

// ---------------------------------------------------------------------------
// NameMap: state through `sp.`, bars as same-named scalars, outputs as
// `(*out)` writes against `&mut` step params.
// ---------------------------------------------------------------------------

struct RustStreamNames {
    /// The state is split (see [`StateSplit`]): each heap buffer is a step
    /// parameter, named bare.
    bare_bufs: bool,
}

/// A heap buffer as the step names it: its own parameter when the state is
/// split, a field of `sp` otherwise.
fn buf_name(bare: bool, name: String) -> String {
    if bare {
        name
    } else {
        format!("sp.{name}")
    }
}

impl streaming::NameMap for RustStreamNames {
    fn state(&self, name: &str) -> String {
        format!("sp.{name}")
    }
    fn bar(&self, array: &str) -> String {
        array.to_string()
    }
    fn output(&self, name: &str) -> Expr {
        Expr::PointerDeref(name.to_string())
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        buf_name(self.bare_bufs, format!("ring_{var}_{array}"))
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
        buf_name(self.bare_bufs, format!("win_{var}_{array}"))
    }
    fn win_pos(&self, var: &str) -> String {
        format!("sp.winPos_{var}")
    }
    fn win_cap(&self, var: &str) -> String {
        format!("sp.winCap_{var}")
    }
    fn circ_buf(&self, storage: &str) -> String {
        buf_name(self.bare_bufs, format!("cb_{storage}"))
    }
    fn extrema_buf(&self, array: &str) -> String {
        buf_name(self.bare_bufs, format!("x_{array}"))
    }
    fn extrema_mask(&self) -> String {
        "sp.xMask".to_string()
    }
    fn out_count(&self) -> String {
        "self.out.count".to_string()
    }
}

/// [`RustStreamNames`] for a tape frame (#445).
struct RustTapeNames {
    names: RustStreamNames,
    tape: streaming::TapeNames,
    /// The output count as this frame reads it: a step tape frame takes it as
    /// a parameter, a peek tape frame reads its own handle.
    count: &'static str,
}

impl streaming::NameMap for RustTapeNames {
    fn state(&self, name: &str) -> String {
        streaming::NameMap::state(&self.names, name)
    }
    fn bar(&self, array: &str) -> String {
        streaming::NameMap::bar(&self.names, array)
    }
    fn output(&self, name: &str) -> Expr {
        streaming::NameMap::output(&self.names, name)
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        streaming::NameMap::ring_buf(&self.names, var, array)
    }
    fn ring_pos(&self, var: &str) -> String {
        streaming::NameMap::ring_pos(&self.names, var)
    }
    fn ring_lag(&self, var: &str) -> String {
        streaming::NameMap::ring_lag(&self.names, var)
    }
    fn ring_cap(&self, var: &str) -> String {
        streaming::NameMap::ring_cap(&self.names, var)
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        streaming::NameMap::win_buf(&self.names, var, array)
    }
    fn win_pos(&self, var: &str) -> String {
        streaming::NameMap::win_pos(&self.names, var)
    }
    fn win_cap(&self, var: &str) -> String {
        streaming::NameMap::win_cap(&self.names, var)
    }
    fn circ_buf(&self, storage: &str) -> String {
        streaming::NameMap::circ_buf(&self.names, storage)
    }
    fn extrema_buf(&self, array: &str) -> String {
        streaming::NameMap::extrema_buf(&self.names, array)
    }
    fn extrema_mask(&self) -> String {
        streaming::NameMap::extrema_mask(&self.names)
    }
    fn tape(&self) -> Option<streaming::TapeNames> {
        Some(self.tape.clone())
    }
    fn out_count(&self) -> String {
        self.count.to_string()
    }
}

// ---------------------------------------------------------------------------
// Typing oracle: the batch type-inference verdicts for every local, reused for
// state-struct field types AND the render contexts (so cast insertion matches
// batch decisions exactly). Extrema/AIA override: cursor/trailing/index fields
// (and xMask) are forced `i32` — C's `int` — because the transition subtracts
// and compares them as batch-absolute indices, which a `usize` would underflow
// on in a debug build (index-only, zero FP impact).
// ---------------------------------------------------------------------------

struct Typing {
    ctx: RustRenderCtx,
    /// Names forced to `i32` in the state struct (extrema machinery).
    extrema_i32: HashSet<String>,
    /// Where an open's output writes land.
    stride: Stride,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stride {
    /// `outStride`, a parameter.
    Param,
    /// The one-element sink of the stride-0 frame.
    Zero,
    /// The caller's slices, of the stride-1 frame.
    One,
}

impl Typing {
    /// The same typing for a frame of a split opener, its loops windowed like
    /// the batch body's.
    fn frame(&self, func: &FuncDef, stride: Stride) -> Typing {
        let mut ctx = self.ctx.clone();
        ctx.window_loops = true;
        ctx.open_frame = true;
        ctx.int_params = super::rust_lang::int_param_names(func);
        ctx.same_len_inputs = streaming::input_array_names(func).into_iter().collect();
        Typing { ctx, extrema_i32: self.extrema_i32.clone(), stride }
    }

    /// Output `name` at the write that holds bar `bar` of the fill.
    fn out_at(&self, name: &str, bar: &str) -> String {
        match self.stride {
            Stride::Param => format!("{name}[({bar}) * outStride]"),
            Stride::Zero => format!("{name}[0]"),
            Stride::One => format!("{name}[{bar}]"),
        }
    }
}

fn build_typing(func: &FuncDef, model: &StreamModel, enums: &HashMap<String, EnumDef>) -> Typing {
    build_typing_from(func, model.body, &[model], enums)
}

/// [`build_typing`] over an explicit body region (dual-mode:
/// the concatenated `prologue ++ arm(s) ++ epilogue`, so the inference sees
/// the same statement population batch typing saw) and every arm model (for
/// the extrema override union).
fn build_typing_from(
    func: &FuncDef,
    body: &[Statement],
    models: &[&StreamModel],
    enums: &HashMap<String, EnumDef>,
) -> Typing {
    // Typed as rendered: a folded `x < 0` guard would otherwise make `x` signed.
    let folded = super::ir_cleanup::drop_answered_lookback_guards(body);
    let body = folded.as_slice();
    let mut index_vars = HashSet::new();
    let mut real_vars = HashSet::new();
    let mut vec_vars = HashSet::new();
    let mut real_array_vars = HashSet::new();
    let mut int_vec_vars = HashSet::new();
    collect_var_types(
        body,
        &mut index_vars,
        &mut real_vars,
        &mut vec_vars,
        &mut real_array_vars,
        &mut int_vec_vars,
    );
    index_vars.insert("startIdx".to_string());
    index_vars.insert("endIdx".to_string());
    index_vars.insert("historyLen".to_string());
    index_vars.insert("outStride".to_string());
    let mut sentinel_vars = HashSet::new();
    collect_sentinel_vars(body, &mut sentinel_vars);
    collect_signed_int_vars(body, &index_vars, &real_vars, &mut sentinel_vars);
    for sv in &sentinel_vars {
        index_vars.remove(sv);
    }
    let int_output_names: HashSet<String> = func
        .outputs
        .iter()
        .filter(|o| o.param_type == ParamType::Integer)
        .map(|o| o.name.clone())
        .collect();

    let mut extrema_i32 = HashSet::new();
    for model in models {
        if let Some(ex) = model.extrema() {
            extrema_i32.insert(model.cursor.clone());
            extrema_i32.insert(ex.trailing.clone());
            for v in &ex.index_vars {
                extrema_i32.insert(v.clone());
            }
        }
    }

    Typing {
        ctx: RustRenderCtx {
            for_range_lowering: true,
            window_loops: false,
            open_frame: false,
            run_counter: None,
            same_len_inputs: std::collections::HashSet::new(),
            int_params: std::collections::HashSet::new(),
            int_param_min: super::rust_lang::int_param_mins(func),
            bounds_asserts: false,
            index_vars,
            real_vars,
            vec_vars,
            real_array_vars,
            int_output_names,
            int_vec_vars,
            is_lookback: false,
            signed_query: false,
            sentinel_vars,
            result_error_returns: true,
            // An Open transcribes the batch prefix, which may compare a setting.
            matype_map: build_matype_map(enums),
            enum_vars: super::rust_lang::enum_local_types(func),
            circbuf_hybrid_static: HashMap::new(),
            circbuf_len_of: HashMap::new(),
            stream_step: false,
            one_path_open: false,
            function_scope: false,
            reload_assigns: Vec::new(),
            settled_assigns: Vec::new(),
            carried: Vec::new(),
            carry_loop: 0,
            carry_site: None,
            pairs: std::rc::Rc::default(),
        },
        extrema_i32,
        stride: Stride::Param,
    }
}

/// `let mut x: T = init;`, or `let mut x: T;` when the type has no neutral
/// initialiser — an enum-typed local, which the following assignment fills.
fn decl_line(pad: &str, name: &str, rty: &str, default: Option<&String>) -> String {
    match default {
        Some(d) => format!("{pad}let mut {name}: {rty} = {d};\n"),
        None => format!("{pad}let mut {name}: {rty};\n"),
    }
}

/// Rust type + default of a state-struct field / hoisted local, honoring the
/// sentinel verdicts — and, for STATE fields only, the extrema-i32 override
/// (the transcribed open body keeps pure batch typing; the capture epilogue
/// casts at the struct literal).
///
/// `(rust type, initialiser)` for a stream local or state field.
///
/// The initialiser is `None` for an enum-typed local: there is no neutral
/// member to invent, so the declaration is deferred and the assignment that
/// follows initialises it. Returning an `Option` rather than a string makes
/// every call site say what it does about that, instead of one of them quietly
/// emitting a wrong default.
fn field_type_and_default(
    typing: &Typing,
    name: &str,
    ty: &VarType,
    state: bool,
) -> (String, Option<String>) {
    // An enum-typed local (MACDEXT's `tempMAType`) carries the parameter's
    // type, not the `int` its C declaration spells.
    if let Some(enum_ty) = typing.ctx.enum_vars.get(name) {
        return (enum_ty.clone(), None);
    }
    let i32ish = typing.ctx.sentinel_vars.contains(name)
        || (state && typing.extrema_i32.contains(name));
    match ty {
        VarType::Real => ("f64".into(), Some("0.0_f64".into())),
        VarType::Integer | VarType::Index => {
            if i32ish {
                ("i32".into(), Some("0_i32".into()))
            } else {
                ("usize".into(), Some("0_usize".into()))
            }
        }
        VarType::RetCodeType => ("RetCode".into(), Some("RetCode::Success".into())),
        VarType::RealPointer => ("Vec<f64>".into(), Some("Vec::new()".into())),
        VarType::IntPointer => ("Vec<i32>".into(), Some("Vec::new()".into())),
        VarType::RealArray(size) => (
            format!("[f64; {size} as usize]"),
            Some(format!("[0.0_f64; {size} as usize]")),
        ),
        VarType::IntArray(size) => (
            format!("[i32; {size} as usize]"),
            Some(format!("[0_i32; {size} as usize]")),
        ),
    }
}

/// The full ordered field list of the state struct: (name, rust_type,
/// identity-path default). Order mirrors the C stream struct.
fn state_fields(func: &FuncDef, model: &StreamModel, typing: &Typing) -> Vec<(String, String, String)> {
    state_fields_from(func, model, typing, &model.state)
}

/// [`state_fields`] with the carried-scalar set supplied by the caller
/// (dual-mode: the type-checked union of both modes' scalars; passing `&[]`
/// yields the params + non-scalar tail, used for the dual-mode shape assert).
fn state_fields_from(
    func: &FuncDef,
    model: &StreamModel,
    typing: &Typing,
    scalars: &[(String, VarType)],
) -> Vec<(String, String, String)> {
    let mut fields: Vec<(String, String, String)> = Vec::new();
    for p in &func.optional_inputs {
        // Params are always captured (identity path included).
        fields.push((
            p.name.clone(),
            opt_param_rust_type(&p.param_type),
            p.name.clone(),
        ));
    }
    for (name, c_type) in &func.private_extra_params {
        fields.push((
            name.clone(),
            extra_param_rust_type(c_type).to_string(),
            name.clone(),
        ));
    }
    for (name, ty) in scalars {
        let (rty, default) = field_type_and_default(typing, name, ty, true);
        let default = default.unwrap_or_else(|| {
            panic!("stream state field `{name}` is enum-typed and has no default to store")
        });
        fields.push((name.clone(), rty, default));
    }
    for name in &model.out_feedback {
        let t = out_rust_type(func, name);
        let d = if t == "i32" { "0_i32" } else { "0.0_f64" };
        fields.push((format!("lastOut_{name}"), t.to_string(), d.to_string()));
    }
    for lag in &model.lags {
        for k in 1..=lag.depth {
            fields.push((
                StreamModel::lag_field(&lag.array, k),
                "f64".to_string(),
                "0.0_f64".to_string(),
            ));
        }
    }
    for ring in model.rings() {
        let v = &ring.var;
        fields.push((format!("ringPos_{v}"), "usize".into(), "0_usize".into()));
        // Identity path: cap 0 (back==0) / back+1 (back>0); a 1-slot buffer
        // keeps any read in bounds.
        let id_cap = if ring.back > 0 {
            format!("{}_usize", ring.back + 1)
        } else {
            "0_usize".into()
        };
        fields.push((format!("ringCap_{v}"), "usize".into(), id_cap));
        if ring.back > 0 {
            fields.push((format!("ringLag_{v}"), "usize".into(), "0_usize".into()));
        }
        for arr in &ring.arrays {
            let id_len = if ring.back > 0 {
                format!("{}", ring.back + 1)
            } else {
                "1".into()
            };
            fields.push((
                format!("ring_{v}_{arr}"),
                "Vec<f64>".into(),
                format!("vec![0.0_f64; {id_len}]"),
            ));
        }
    }
    for win in model.windows() {
        let v = &win.var;
        fields.push((format!("winPos_{v}"), "usize".into(), "0_usize".into()));
        fields.push((format!("winCap_{v}"), "usize".into(), "1_usize".into()));
        for arr in &win.arrays {
            fields.push((
                format!("win_{v}_{arr}"),
                "Vec<f64>".into(),
                "vec![0.0_f64; 1]".into(),
            ));
        }
    }
    for circ in model.circs() {
        fields.push((format!("cbSize_{}", circ.id), "usize".into(), "0_usize".into()));
        for (storage, ty) in streaming::circ_storages(circ) {
            let (t, d) = if matches!(ty, VarType::Integer) {
                ("Vec<i32>", "Vec::new()")
            } else {
                ("Vec<f64>", "Vec::new()")
            };
            fields.push((format!("cb_{storage}"), t.into(), d.into()));
        }
    }
    if let Some(ex) = model.extrema() {
        fields.push(("xMask".into(), "i32".into(), "0_i32".into()));
        for arr in &ex.arrays {
            fields.push((
                format!("x_{arr}"),
                "Vec<f64>".into(),
                "vec![0.0_f64; 1]".into(),
            ));
        }
    }
    fields
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/// Generate the whole stream section for one function's `.rs` file.
///
/// Panics on analysis failure: the declared-tier gate in `generate` validates
/// first, so a failure here means the gate was bypassed — fail loudly.
#[allow(clippy::implicit_hasher)]
pub fn generate(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    // Resolve `PRAGMA TA_ALT` here too — `generate` has direct callers.
    let resolved = func.resolved_for(crate::ir::Lang::Rust);
    let func: &FuncDef = &resolved;
    assert!(
        func.streaming,
        "rust_stream::generate called without a streaming declaration"
    );
    let plan = streaming::validate_streamable(func, registry)
        .unwrap_or_else(|e| panic!("streaming gate: {e}"));

    let counter = Cell::new(0usize);
    let mut o = String::new();

    let _ = writeln!(o, "{SECTION_MARKER}\n");
    if let Some(m) = func.alt_marker(crate::ir::Tier::Stream, crate::ir::Lang::Rust) {
        let _ = writeln!(o, "/* {m} */\n");
    }
    match &plan {
        StreamPlan::Loop(model) => {
            emit_loop(&mut o, func, model, open_keeps_one_path(func, &plan), enums, registry, helpers, &counter);
        }
        StreamPlan::DualMode(dmp) => {
            emit_dual_mode(&mut o, func, dmp, enums, registry, helpers, &counter);
        }
        StreamPlan::Dispatch(dp) => {
            emit_dispatch(&mut o, func, dp, enums, registry, helpers, &counter);
        }
        StreamPlan::PeriodBank(pb) => {
            emit_period_bank(&mut o, func, pb, registry, helpers, enums);
        }
        StreamPlan::Composed(cp) => {
            emit_composed(&mut o, func, cp, enums, registry, helpers, &counter);
        }
    }
    let key = func.name.to_lowercase();
    let near_exit = registry.is_near_rare_arm(&key, &RustStreamNames { bare_bufs: false });
    shorten_bar_check(&mut o, func, near_exit);
    if leaves_for_rare_arm(&o, func) {
        let lag = countdown::lag_pair_of(&plan);
        let handle = stream_type_name(func);
        o = countdown::rust(&o, handle.strip_suffix("Stream").expect("a stream type"), lag.as_ref());
    }
    let step_offered = leaves_for_rare_arm(&o, func) || near_exit;
    fma_dispatch_stream(&mut o, func, open_keeps_one_path(func, &plan), step_offered);
    if func.outputs.len() >= 2 && registry.is_composed_tuple_sub(&key, crate::ir::Lang::Rust) {
        inline_into_composer(&mut o, func);
    }
    // Last: the passes above take the first `update` they find.
    if let StreamPlan::Composed(cp) = &plan {
        if let Some(streaming::ArmBody::Own(own)) = cp.arm.as_ref().map(|a| &a.body) {
            o.push_str(&arm_stream_text(own, enums, registry, helpers));
        }
    }

    handle_trim::rust(&o)
}

/// The stream of an arm that has a loop of its own, private to the module: only
/// what the public handle calls.
fn arm_stream_text(own: &FuncDef, enums: &HashMap<String, EnumDef>, registry: &Registry, helpers: &HelperRegistry) -> String {
    let sn = snake(own);
    let text = generate(own, enums, registry, helpers).replace(&format!("{SECTION_MARKER}\n\n"), "");
    let mut o = String::new();
    for line in text.lines().filter(|l| !["///", "#[doc(", "#[must_use"].iter().any(|d| l.trim_start().starts_with(d))) {
        let _ = writeln!(o, "{line}");
    }
    let unused = [
        format!("    pub fn {sn}_open("),
        format!("    pub(crate) fn {sn}_open_internal("),
        format!("    pub fn {sn}_open_and_fill("),
        format!("    pub(crate) fn {sn}_open_and_fill_internal("),
        "    pub fn out_range(".to_string(),
        "    pub fn advance(".to_string(),
    ];
    for sig in &unused {
        let (line, end) = method_at(&o, sig).unwrap_or_else(|| panic!("{}: no `{sig}`", own.name));
        let end = end + usize::from(o[end..].starts_with('\n'));
        o.replace_range(line..end, "");
    }
    // The public handle's own pin covers this one.
    o.truncate(o.rfind("const _: () = {").expect("a trait pin"));
    o.replace("pub(crate) fn ", "fn ").replace("pub fn ", "fn ").replace("pub struct ", "struct ")
}

/// A `Result` of two values returns through memory: unless the inner update
/// inlines, the composed step reloads it as one 16-byte load after two 8-byte stores.
fn inline_into_composer(o: &mut String, func: &FuncDef) {
    let Some((line, _)) = method_at(o, &format!("    fn {}_step_impl(", snake(func))) else {
        panic!("{}: stream section has no step", func.name);
    };
    let attr_start = o[..line - 1].rfind('\n').map_or(0, |i| i + 1);
    match &o[attr_start..line] {
        "    #[inline(always)]\n" => {}
        "    #[inline]\n" => o.replace_range(attr_start..line, "    #[inline(always)]\n"),
        _ => o.insert_str(line, "    #[inline(always)]\n"),
    }
    let Some((line, end)) = method_at(o, "    pub fn update(") else {
        panic!("{}: stream section has no `update`", func.name);
    };
    let (sig, body) = o[line..end].split_once('\n').expect("a method has a body");
    let rest = sig.strip_prefix("    pub fn update(").expect("found by this prefix");
    let args: Vec<&str> = rest
        .split_once(") -> ")
        .map_or("", |(params, _)| params)
        .split(", ")
        .skip(1)
        .map(|p| p.split_once(": ").map_or(p, |(name, _)| name))
        .collect();
    let mut t = String::new();
    let _ = writeln!(t, "{sig}");
    let _ = writeln!(t, "        self.update_sub({})", args.join(", "));
    let _ = writeln!(t, "    }}\n");
    let _ = writeln!(t, "    /// `update`, for a stream that drives this one.");
    let _ = writeln!(t, "    #[inline(always)]");
    let _ = writeln!(t, "    pub(crate) fn update_sub({rest}");
    t.push_str(body);
    o.replace_range(line..end, &t);
}

/// An open that replays its last bar alone could gain from a clone only on the
/// fill, where it is unmeasured.
///
/// `HT_TRENDMODE` is here by measurement: its clone runs the open 37% slower
/// on an i7-13700K and no faster on a Ryzen 7 8840U.
pub fn open_keeps_one_path(func: &FuncDef, plan: &StreamPlan) -> bool {
    func.name.eq_ignore_ascii_case("HT_TRENDMODE")
        || matches!(plan, StreamPlan::Loop(model) if model.open_needs_last_bar_only())
}

/// Fused sites a step needs before `update` is FMA-dispatched.
///
/// Undispatched, each fused site is a call into `compiler_builtins`' own
/// runtime-dispatched `fma`; dispatched, the whole `update` is one call that
/// cannot inline into a caller built without FMA. That pays from about three
/// sites in straight-line code; a step that loops never pays.
pub const STREAM_FMA_MIN_SITES: usize = 3;

/// FMA runtime dispatch for `update`, the batch `_impl` trio: a dispatcher
/// over a `#[target_feature(enable = "fma")]` clone and its `_scalar` body. A
/// clone runs its callees at the features they were compiled with, so the
/// step is `#[inline(always)]` and every caller carries its own copy.
///
/// `peek` stays single-path: a peek frame can fuse arithmetic whose result it
/// never returns (SAR's next stop), so its fused-site count says nothing about
/// what dispatch would save.
fn fma_dispatch_stream(o: &mut String, func: &FuncDef, open_keeps_one_path: bool, step_offered: bool) {
    if !fma::EMIT_FMA {
        return;
    }
    if !open_keeps_one_path {
        fma_dispatch_open(o, func);
    }
    let (line, end) = method_at(o, "    pub fn peek(").unwrap_or_else(|| panic!("{}: no `peek`", func.name));
    if !has_loop(&o[line..end]) {
        mark_inline(o, line);
    }
    let step = method_at(o, &format!("    fn {}_step_impl(", snake(func)));
    let Some((line, _)) = step.filter(|&(line, end)| step_pays_for_dispatch(&o[line..end])) else {
        if let Some((line, _)) = step.filter(|&(line, end)| step_offered && !has_loop(&o[line..end])) {
            mark_inline(o, line);
        }
        let (line, _) = method_at(o, "    pub fn update(").unwrap_or_else(|| panic!("{}: no `update`", func.name));
        mark_inline(o, line);
        return;
    };
    o.insert_str(line, "    #[inline(always)]\n");
    let Some((line, end)) = method_at(o, "    pub fn update(") else {
        panic!("{}: stream section has no `update`", func.name);
    };
    let trio = dispatch_trio(&o[line..end], "update");
    o.replace_range(line..end, &trio);
}

/// `#[inline]` on the method at `line`: past a small size rustc offers a method to
/// another crate only when it is marked, and a call reads the `Result` back from memory.
///
/// Every `update` that is not dispatched carries it, and its step stays a call:
/// with the step in the caller too, MAVP runs 20% slower on an Apple core. The
/// exceptions are a composed step and, unless it loops, one beside a period-1 exit
/// or stepped by KC, which steps such a one and runs up to 20% slower without it.
///
/// A `peek` holds its own copy of the step, and carries the mark unless it loops:
/// compiled into the caller, the loop loses the registers it had to itself.
fn mark_inline(o: &mut String, line: usize) {
    if !o[..line].ends_with("    #[inline]\n") && !o[..line].ends_with("    #[inline(always)]\n") {
        o.insert_str(line, "    #[inline]\n");
    }
}

/// FMA runtime dispatch for the body that runs an open's whole history:
/// `<n>_open_impl`, or each stride's frame when the opener is split. An open
/// enters one such body, so it pays the dispatch once.
fn fma_dispatch_open(o: &mut String, func: &FuncDef) {
    let sn = snake(func);
    let sink = format!("{sn}_open_sink_frame");
    if o.contains(&format!("\n    fn {sink}(\n")) {
        fma_dispatch_method(o, "    fn ", &sink);
        fma_dispatch_method(o, "    fn ", &format!("{sn}_open_fill_frame"));
    } else {
        fma_dispatch_method(o, "    pub(crate) fn ", &format!("{sn}_open_impl"));
    }
}

/// The dispatcher, fma clone and `_scalar` body of the method `{lead}{verb}(`,
/// whose parameters sit on a line of their own. The dispatcher keeps the
/// method's attributes.
fn fma_dispatch_method(o: &mut String, lead: &str, verb: &str) {
    let open = format!("{lead}{verb}(\n");
    let Some((line, end)) = method_at(o, open.trim_end()) else {
        return;
    };
    let method = &o[line..end];
    if !method.contains(super::rust_lang::FMA_CALL) {
        return;
    }
    let (params, tail) = method[open.len()..]
        .split_once(",\n    ) -> ")
        .unwrap_or_else(|| panic!("`{verb}` signature no longer matches: FMA dispatch would silently vanish"));
    let (ret, body) = tail.split_once(" {\n").expect("a method has a body");
    let params = params.trim_start();
    let clean: Vec<String> = params.split(", ").map(|p| p.strip_prefix("mut ").unwrap_or(p).to_string()).collect();
    let args: Vec<&str> =
        clean.iter().skip(1).map(|p| p.split_once(": ").map_or(p.as_str(), |(name, _)| name)).collect();
    let (clean, args) = (clean.join(", "), args.join(", "));
    let mut t = String::new();
    let _ = writeln!(t, "{lead}{verb}(\n        {clean},\n    ) -> {ret} {{");
    let _ = writeln!(t, "        #[cfg(target_arch = \"x86_64\")]");
    let _ = writeln!(t, "        return ta_lib_dispatch::dispatch_fma!(self, {verb}_fma, {verb}_scalar, ({args}));");
    let _ = writeln!(t, "        #[cfg(not(target_arch = \"x86_64\"))]");
    let _ = writeln!(t, "        self.{verb}_scalar({args})");
    let _ = writeln!(t, "    }}\n");
    let _ = writeln!(t, "    #[cfg(target_arch = \"x86_64\")]");
    let _ = writeln!(t, "    #[target_feature(enable = \"fma\")]");
    let _ = writeln!(t, "    fn {verb}_fma(\n        {clean},\n    ) -> {ret} {{");
    let _ = writeln!(t, "        self.{verb}_scalar({args})");
    let _ = writeln!(t, "    }}\n");
    let _ = writeln!(t, "    #[inline(always)]");
    let _ = writeln!(t, "    fn {verb}_scalar(\n        {params},\n    ) -> {ret} {{");
    t.push_str(body);
    o.replace_range(line..end, &t);
}

fn has_loop(step: &str) -> bool {
    step.lines().map(str::trim_start).any(|l| {
        l.starts_with("while ") || l.starts_with("for ") || l.starts_with("loop {")
    })
}

/// [`STREAM_FMA_MIN_SITES`] fused sites, and no loop.
pub fn step_pays_for_dispatch(step: &str) -> bool {
    !has_loop(step) && step.matches(super::rust_lang::FMA_CALL).count() >= STREAM_FMA_MIN_SITES
}

/// The byte range of the method whose signature line starts with `sig`, from
/// that line through its closing brace.
fn method_at(o: &str, sig: &str) -> Option<(usize, usize)> {
    let line = o.find(&format!("\n{sig}"))? + 1;
    // Every method body indents past four spaces, so this closes the method.
    let end = o[line..].find("\n    }\n").map(|e| line + e + "\n    }\n".len())?;
    Some((line, end))
}

/// `    pub fn <verb>(<receiver>, <params>) -> <ret> {` plus its body, rewritten as
/// the dispatcher, the fma clone and the `_scalar` body.
fn dispatch_trio(method: &str, verb: &str) -> String {
    let (sig, body) = method.split_once('\n').expect("a method has a body");
    let open = format!("    pub fn {verb}(");
    let (params, ret) = sig
        .strip_prefix(&open)
        .and_then(|rest| rest.split_once(") -> "))
        .unwrap_or_else(|| panic!("`{verb}` signature no longer matches `{open}...) -> ...`: {sig}"));
    let args: Vec<&str> = params
        .split(", ")
        .skip(1)
        .map(|p| p.split_once(": ").map_or(p, |(name, _)| name))
        .collect();
    let args = args.join(", ");
    let mut t = String::new();
    let _ = writeln!(t, "{sig}");
    let _ = writeln!(t, "        #[cfg(target_arch = \"x86_64\")]");
    let _ = writeln!(
        t,
        "        return ta_lib_dispatch::dispatch_fma!(self, {verb}_fma, {verb}_scalar, ({args}));"
    );
    let _ = writeln!(t, "        #[cfg(not(target_arch = \"x86_64\"))]");
    let _ = writeln!(t, "        self.{verb}_scalar({args})");
    let _ = writeln!(t, "    }}\n");
    let _ = writeln!(t, "    #[cfg(target_arch = \"x86_64\")]");
    let _ = writeln!(t, "    #[target_feature(enable = \"fma\")]");
    let _ = writeln!(t, "    fn {verb}_fma({params}) -> {ret}");
    let _ = writeln!(t, "        self.{verb}_scalar({args})");
    let _ = writeln!(t, "    }}\n");
    let _ = writeln!(t, "    #[inline(always)]");
    let _ = writeln!(t, "    fn {verb}_scalar({params}) -> {ret}");
    t.push_str(body);
    t
}

#[allow(clippy::too_many_arguments)]
fn emit_loop(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    one_path_open: bool,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let mut typing = build_typing(func, model, enums);
    typing.ctx.one_path_open = one_path_open;
    let fields = state_fields(func, model, &typing);
    let split = StateSplit::of(func, &fields, &[model]).with_lead(handle_layout::lead_fields(func, &[model]));
    // A split state hands its buffers to the step as parameters, which the
    // event's out-of-line value would need too.
    let event = if split.is_split() { None } else { rust_event_cut(model) };
    let arm = periodic::rare_exit(model, &split.names()).and_then(|r| r.body.map(|body| (r.guard, body)));
    emit_handle_struct(o, func);
    if arm.is_some() {
        insert_rare_event(o);
    }
    if event.is_some() {
        let close = o.rfind("}\n").expect("the handle struct just emitted");
        o.insert_str(
            close,
            "    /// The first `out.count` `update` cannot take its fast path at: the step\n    /// to it lands on a re-sum, or it is the ceiling.\n    next_event: usize,\n",
        );
    }
    emit_state_struct_from(o, func, &fields, &split);

    let taped = registry.in_tape_set(&func.name.to_lowercase());
    let _ = writeln!(o, "impl Core {{");
    let ctx = build_step_ctx(func, &[model], &typing);
    if let Some(ev) = &event {
        emit_refresh(o, func, model, ev, &typing, &split, &ctx, registry, helpers);
    }
    let ev_frame = if event.is_some() { EventFrame::Hot } else { EventFrame::Whole };
    let step_frame = if arm.is_some() { EventFrame::Hot } else { ev_frame };
    emit_step(o, func, model, &typing, &split, enums, registry, helpers, counter, step_frame);
    if let Some((_, body)) = &arm {
        emit_rare_step(o, func, body, &model.temps, &typing, &split, &ctx, enums, registry, helpers, counter);
    }
    if taped {
        emit_step_tape_impl(o, func, &[model], None, &typing, &split, enums, registry, helpers, counter);
    }
    let open_at = o.len();
    emit_open_internal(o, func, model, &typing, &split, model.body, enums, registry, helpers, counter);
    if event.is_some() {
        let handle = stream_type_name(func);
        let opened = o.split_off(open_at).replace(
            &format!("{handle} {{ state, out: OutRange {{ beg_idx: *outBegIdx, count: *outNBElement }} }}"),
            &format!("{handle}::with_next_event(state, OutRange {{ beg_idx: *outBegIdx, count: *outNBElement }})"),
        );
        o.push_str(&opened);
    }
    if arm.is_some() {
        open_next_event(o, open_at, func);
    }
    emit_open_internal_wrapper(o, func, model, model.open_needs_last_bar_only(), enums);
    emit_open_wrapper(o, func, enums);
    emit_open_and_fill_wrapper(o, func, enums);
    emit_open_and_fill_internal_wrapper(o, func, enums);
    let _ = writeln!(o, "}}\n");

    let frame = build_peek_frame(func, model, &split.names(), &typing, &split, &ctx, enums, registry, helpers, counter, ev_frame);
    let extra = event.as_ref().map(|ev| event_methods(func, model, ev, &split, &ctx, registry, helpers));
    emit_update_and_peek(o, func, &split, false, frame.as_deref(), None);
    if let Some((head, methods)) = extra {
        let at = o.rfind("    pub fn update(").expect("update just emitted");
        let body = o[at..].find("{\n").expect("update's body") + at + 2;
        let ceiling = out_range_ceiling_guard("        ");
        assert_eq!(&o[body..body + ceiling.len()], ceiling, "update opens with the ceiling it hands to the event");
        o.replace_range(body..body + ceiling.len(), &head);
        let at = o.rfind("    pub fn advance(&mut self)").expect("advance just emitted");
        let count = advance_out_count("        ");
        let after = o[at..].find(&count).expect("advance counts the bar") + at + count.len();
        o.insert_str(
            after,
            &format!(
                "        self.state.{} += 1;\n        if self.out.beg_idx + self.next_event <= Core::INDEX_MAX {{\n            self.next_event += 1;\n        }}\n",
                periodic::ADVANCED
            ),
        );
        let end = o.rfind("}\n").expect("the update impl just emitted");
        o.insert_str(end, &methods);
    }
    if let Some((guard, _)) = &arm {
        rare_update(o, func, guard, &split, &ctx, registry, helpers);
    }
    if taped {
        emit_tape_methods(
            o, func, &[model], None, &typing, &split, enums, registry, helpers, counter, arm.as_ref().map(|(g, _)| g),
        );
    }
    emit_trait_pin(o, func);
}


/// `next_event` on the handle struct just emitted, of a function whose only
/// event is its [`periodic::RareArm`].
fn insert_rare_event(o: &mut String) {
    let close = o.rfind("}\n").expect("the handle struct just emitted");
    o.insert_str(
        close,
        "    /// The first `out.count` `update` cannot take its fast path at: 0 at a period\n    /// of 1, else the ceiling.\n    next_event: usize,\n",
    );
}

/// Has the open emitted from `at` publish its handle through `with_next_event`.
fn open_next_event(o: &mut String, at: usize, func: &FuncDef) {
    let handle = stream_type_name(func);
    let out = "OutRange { beg_idx: *outBegIdx, count: *outNBElement }";
    let literal = format!("{handle} {{ state, out: {out} }}");
    let opened = o.split_off(at);
    assert!(opened.contains(&literal), "{}: the open publishes its handle some other way", func.name);
    o.push_str(&opened.replace(&literal, &format!("{handle}::with_next_event(state, {out})")));
}

/// `guard` over the scalars at `state`.
fn rare_guard(
    func: &FuncDef,
    guard: &Expr,
    state: &str,
    ctx: &RustRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let guard = render_expr(&params_on_state(func, guard), ctx, &[], registry, helpers);
    periodic::rebase_state(&guard, "sp.", &format!("{state}."))
}

/// `<name>_rare_step_impl`: the arm a period of 1 takes, and nothing else.
#[allow(clippy::too_many_arguments)]
fn emit_rare_step(
    o: &mut String,
    func: &FuncDef,
    body: &[Statement],
    temps: &[(String, VarType)],
    typing: &Typing,
    split: &StateSplit,
    ctx: &RustRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let _ = writeln!(o, "    #[inline]");
    emit_step_sig_as(o, func, split, "rare_step_impl", "", false);
    for (name, ty) in &streaming::temps_used(temps, body) {
        let (rty, default) = field_type_and_default(typing, name, ty, false);
        o.push_str(&decl_line("        ", name, &rty, default.as_ref()));
    }
    let opt_real_params: Vec<String> =
        func.optional_inputs.iter().filter(|p| p.param_type == ParamType::Real).map(|p| p.name.clone()).collect();
    let output_names: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let var_inits: HashMap<String, &Expr> = HashMap::new();
    for st in &respell(func, body, ctx, helpers, false) {
        o.push_str(&render_statement(
            st, 8, ctx, &[], &var_inits, &output_names, &opt_real_params, enums, registry, helpers, counter,
        ));
    }
    emit_step_end(o, func, false);
}

/// Has the `update` just emitted test one count, and take the period-1 arm on
/// the bars past it. That arm calls nothing out of line: a call taking the
/// handle's address would keep the state in memory, bar after bar, in a caller
/// that inlines `update`.
fn rare_update(
    o: &mut String,
    func: &FuncDef,
    guard: &Expr,
    split: &StateSplit,
    ctx: &RustRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) {
    let sn = snake(func);
    let handle = stream_type_name(func);
    let at = o.rfind("    pub fn update(").expect("update just emitted");
    let body = o[at..].find("{\n").expect("update's body") + at + 2;
    let end = o[at..].find("\n    }\n").expect("update's end") + at + 1;
    let whole = &o[body..end];
    let ceiling = out_range_ceiling_guard("        ");
    let step = format!("Core::{sn}_step_impl(");
    assert!(whole.starts_with(&ceiling) && whole.contains(&step), "{sn}: update no longer checks the ceiling and steps");
    let mut update = String::from("        if self.out.count >= self.next_event {\n");
    let rare = whole.replace(&step, &format!("Core::{sn}_rare_step_impl("));
    let (rare, answer) = rare.trim_end().rsplit_once('\n').expect("update ends on its answer");
    update.push_str(&indent_block(rare, 4));
    let _ = writeln!(update, "            return {};\n        }}", answer.trim());
    update.push_str(&whole[ceiling.len()..]);
    o.replace_range(body..end, &update);
    let guard = rare_guard(func, guard, &split.scalars("state"), ctx, registry, helpers);
    let end = o.rfind("}\n").expect("the update impl just emitted");
    o.insert_str(
        end,
        &format!(
            "\n    fn with_next_event(state: {}, out: OutRange) -> {handle} {{\n        let next_event = if {guard} {{ 0 }} else {{ Core::INDEX_MAX + 1 - out.beg_idx }};\n        {handle} {{ state, out, next_event }}\n    }}\n",
            state_type_name(func)
        ),
    );
}

/// `open_internal`: the scalar wrapper onto `<n>_open_impl`. One 1-element array per
/// output stands in for the caller's slice; at stride 0 every per-bar write
/// lands on slot 0, so after the replay it holds the last history value.
fn emit_open_internal_wrapper(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    last_bar_only: bool,
    enums: &HashMap<String, EnumDef>,
) {
    emit_open_internal_wrapper_named(o, func, &model.outputs, last_bar_only, enums);
}

/// [`emit_open_internal_wrapper`] over an explicit output-name list, for tiers
/// whose outputs come from a plan rather than a `StreamModel`.
fn emit_open_internal_wrapper_named(
    o: &mut String,
    func: &FuncDef,
    outputs: &[String],
    last_bar_only: bool,
    enums: &HashMap<String, EnumDef>,
) {
    let sn = snake(func);
    emit_open_sig(o, func, OutMode::Scalar, enums);
    let _ = writeln!(o, "        let mut dummyBegIdx: usize = 0;");
    let _ = writeln!(o, "        let mut dummyNBElement: usize = 0;");
    for out in outputs {
        let zero = if out_is_int(func, out) { "0_i32" } else { "0.0_f64" };
        let _ = writeln!(o, "        let mut sink_{out} = [{zero}; 1];");
    }
    let ins: Vec<String> = streaming::input_array_names(func);
    let opts: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let sinks: Vec<String> = outputs.iter().map(|o2| format!("&mut sink_{o2}")).collect();
    let mut args = ins.join(", ");
    let history = &ins[0];
    if last_bar_only {
        let _ = writeln!(
            o,
            "        let lastIdx = if startIdx + 1 < {history}.len() {{ {history}.len() - 1 }} else {{ startIdx }};"
        );
        let _ = write!(args, ", lastIdx");
    } else {
        let _ = write!(args, ", startIdx");
    }
    for opt in &opts {
        let _ = write!(args, ", {opt}");
    }
    let binding = if last_bar_only { "mut handle" } else { "handle" };
    let _ = writeln!(
        o,
        "        let {binding} = self.{sn}_open_impl({args}, &mut dummyBegIdx, &mut dummyNBElement, {}, 0)?;",
        sinks.join(", ")
    );
    if last_bar_only {
        let _ = writeln!(o, "        let begIdx = startIdx.max(self.{sn}_lookback({})?);", opts.join(", "));
        let _ = writeln!(o, "        handle.out = OutRange {{ beg_idx: begIdx, count: {history}.len() - begIdx }};");
    }
    let vals: Vec<String> = outputs.iter().map(|o2| format!("sink_{o2}[0]")).collect();
    let value = if vals.len() == 1 { vals[0].clone() } else { format!("({})", vals.join(", ")) };
    let _ = writeln!(o, "        Ok((handle, {value}))");
    let _ = writeln!(o, "    }}\n");
}

/// Rule rS5 — the output capacity — at a PUBLIC `OpenAndFill`, with the index
/// pair it has to be read after.
///
/// Each output must hold `historyLen - lookback` values
/// (<https://ta-lib.org/spec/streaming/#rs5>). The `saturating_sub` is for the
/// frame's own sake: rS7 has not run yet here, and a short history must reach it
/// rather than be answered as a capacity fault.
///
/// **The PUBLIC frame, never `<n>_open_and_fill_internal`.** That seam takes an
/// anchor and writes `historyLen - max(lookback, startIdx)` — fewer — so the
/// same bound there would reject the composed sub-calls that pass a non-zero
/// `startIdx`, and would be redundant anyway: `SubCallStep::is_fusable` already
/// proved those destinations.
///
/// `<N>_Lookback` does its own default substitution and range validation, so the
/// one call buys rS3 and the width together — the same trick the batch entry
/// point plays.
///
/// **rS5's input half comes first**: the core makes the test too, but only after
/// this one would have answered, so an input series shorter than the history
/// would read as an output-capacity fault. Each input must equal the history's
/// length, not merely reach it.
fn open_fill_capacity_guards(func: &FuncDef, with_pair: bool) -> String {
    let inputs = streaming::input_array_names(func);
    let first = &inputs[0];
    let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let mut s = String::new();
    if with_pair {
        let _ = writeln!(
            s,
            "        if {first}.len() > Self::INDEX_MAX + 1 {{\n            return Err(RetCode::OutOfRangeEndIndex);\n        }}"
        );
    }
    let _ = writeln!(s, "        let _guardLb = self.{}_lookback({})?;", common::snake_words(&func.name), lb_args.join(", "));
    if with_pair && inputs.len() > 1 {
        let disagree: Vec<String> =
            inputs[1..].iter().map(|extra| format!("{extra}.len() != {first}.len()")).collect();
        let _ = writeln!(
            s,
            "        if {} {{\n            return Err(RetCode::BadParam);\n        }}",
            disagree.join(" || ")
        );
    }
    let _ = writeln!(s, "        let _guardOutLen = {first}.len().saturating_sub(_guardLb);");
    for out in &func.outputs {
        // An empty output is absent, which is what keeps it ahead of the history
        // check on a history too short to open.
        let _ = writeln!(
            s,
            "        if {0}.is_empty() || {0}.len() < _guardOutLen {{\n            return Err(RetCode::BadParam);\n        }}",
            out.name
        );
    }
    s
}

/// `open_and_fill`: the fill wrapper onto `<n>_open_impl`. It owns the argument
/// contract for the only path that writes caller-owned slices: the output
/// capacity (rS5). In-place is forbidden not because the fill would compute the
/// wrong answer, but because the margin between its writes and the capture's
/// seed reads is unasserted.
fn emit_open_and_fill_wrapper(
    o: &mut String,
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
) {
    let sn = snake(func);
    emit_open_sig(o, func, OutMode::Fill, enums);
    let outs: Vec<&str> = func.outputs.iter().map(|out| out.name.as_str()).collect();
    o.push_str(&open_fill_capacity_guards(func, true));
    let _ = enums;
    let ins: Vec<String> = streaming::input_array_names(func);
    let opt_names: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let mut args = ins.join(", ");
    let _ = write!(args, ", 0");
    for opt in &opt_names {
        let _ = write!(args, ", {opt}");
    }
    // `<n>_open_impl` is the seam both entry points share and still reports through
    // out-parameters, so the pair lands in locals here and is folded into the
    // returned `OutRange` — the same shape the batch wrapper has (#179 C15).
    let _ = writeln!(
        o,
        "        let mut outBegIdx: usize = 0;\n        let mut outNBElement: usize = 0;"
    );
    // Straight to the anchored seam at 0, not to `_open_impl`, so the seam has a
    // caller for every function instead of only the sixteen something composes
    // over. Rust needs no aliasing guard between the two frames -- `&[f64]` and
    // `&mut [f64]` cannot overlap -- so they differ only in the anchor, and
    // `args` already carries it as the literal 0 the numerics take.
    let _ = writeln!(
        o,
        "        let handle = self.{sn}_open_and_fill_internal({args}, &mut outBegIdx, &mut outNBElement, {})?;",
        outs.join(", ")
    );
    let _ = writeln!(
        o,
        "        Ok((handle, OutRange {{ beg_idx: outBegIdx, count: outNBElement }}))"
    );
    let _ = writeln!(o, "    }}\n");
}

/// `open_and_fill_internal` for every tier that owns an `<n>_open_impl`: the same single
/// pass as `OpenAndFill`, at the caller's `startIdx`.
fn emit_open_and_fill_internal_wrapper(
    o: &mut String,
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
) {
    let sn = snake(func);
    emit_open_sig(o, func, OutMode::FillInternal, enums);
    let ins: Vec<String> = streaming::input_array_names(func);
    let opt_names: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let outs: Vec<&str> = func.outputs.iter().map(|out| out.name.as_str()).collect();
    let mut args = ins.join(", ");
    let _ = write!(args, ", startIdx");
    for opt in &opt_names {
        let _ = write!(args, ", {opt}");
    }
    let _ = writeln!(
        o,
        "        self.{sn}_open_impl({args}, outBegIdx, outNBElement, {}, 1)",
        outs.join(", ")
    );
    let _ = writeln!(o, "    }}\n");
}

/// Output mode for the open family (mirrors `c_stream`). `Core` is the ONE
/// transcription both public entry points share: its output writes are
/// subscripted `out[<idx> * outStride]`, so `OpenAndFill` passes stride 1 and
/// the caller's slice while `OpenInternal` passes stride 0 and a one-element
/// sink whose slot 0 ends holding the last history value. `Scalar`/`Fill`
/// survive only as signature/validation selectors — for the two exempt tiers
/// (`Dispatch`, `PeriodBank`), which hand-roll two bodies.
#[derive(Clone, Copy, PartialEq, Eq)]
enum OutMode {
    Scalar,
    Fill,
    /// `Fill` anchored at a caller-supplied `startIdx` instead of 0 — the seam a
    /// COMPOSED open fuses its sub-call into, so one pass both warms the
    /// sub-handle and fills that sub-call's destination (issue #192).
    FillInternal,
    Core,
    /// `Core`'s signature over the checks and the branch to the two frames.
    Frames,
    /// The never-inlined frame of each stride.
    SinkFrame,
    FillFrame,
}

/// `<idx>` -> `<idx> * outStride`, as IR. Applied to every output subscript in
/// the transcribed body so the one body serves both entry points.
fn scale_by_stride(idx: Expr) -> Expr {
    if matches!(idx, Expr::IntLiteral(0)) {
        return idx;
    }
    Expr::BinOp(
        Box::new(idx),
        crate::ir::BinOp::Mul,
        Box::new(Expr::Var("outStride".to_string())),
    )
}

// ---------------------------------------------------------------------------
// The handle's candlestick settings (issue #274)
// ---------------------------------------------------------------------------
//
// A handle used to embed a whole `Core` by value, of which a step can reach
// only the `CandleSetting`s it names: the unstable period is consumed at
// `Open`, where it sets the lookback, and nothing post-open consults it. 119
// of the 176 generated steps read no setting at all, so they were carrying a
// whole `Core` to read none of them.
//
// The handle now carries exactly the settings its own step reads, one
// `cs_<snake>: CandleSetting` field each, and nothing when it reads none. The
// step drops its `&self` receiver and takes those settings as parameters, so
// `Core` is a namespace for it rather than state it reads through.
//
// The set is derived from the whole stream source rather than from one tier's
// steady statements: a superset can never leave a step naming a field the
// handle does not have, and the two coincide for every shipped candlestick
// (the batch prologue averages exactly the settings the steady state tests).

/// The candlestick settings this function's handle must carry.
fn handle_candle_settings(func: &FuncDef) -> BTreeSet<String> {
    crate::candle_settings::detect_candle_settings(func.stream_source())
}

/// The handle field, step parameter and unpacking source for one setting:
/// `"Near"` -> `"cs_near"`.
fn cs_binding(setting: &str) -> String {
    format!("cs_{}", crate::candle_settings::pascal_to_snake_case(setting))
}

/// `, cs_near: &CandleSetting, …` — the step signature's settings parameters.
fn cs_step_params(settings: &BTreeSet<String>) -> String {
    let mut s = String::new();
    for setting in settings {
        let _ = write!(s, ", {}: &CandleSetting", cs_binding(setting));
    }
    s
}

/// `&self.cs_near, …` — the step call's settings arguments, as a handle reads
/// them. Distinct field places, so they borrow alongside the state's.
fn cs_step_args(settings: &BTreeSet<String>) -> String {
    let mut s = String::new();
    for setting in settings {
        let _ = write!(s, "&self.{}, ", cs_binding(setting));
    }
    s
}

/// `cs_near: self.candle_settings.near, …` — the handle's settings at every
/// construction site, where `self` is the opening `Core`.
fn cs_ctor_fields(func: &FuncDef) -> String {
    let mut s = String::new();
    for setting in handle_candle_settings(func) {
        let _ = write!(
            s,
            "{}: self.candle_settings.{}, ",
            cs_binding(&setting),
            crate::candle_settings::pascal_to_snake_case(&setting)
        );
    }
    s
}

// ---------------------------------------------------------------------------
// Structs
// ---------------------------------------------------------------------------

/// The public opaque handle struct (identical for every tier).
fn emit_handle_struct(o: &mut String, func: &FuncDef) {
    let handle = stream_type_name(func);
    let state = state_type_name(func);
    let sn = snake(func);
    let n = func.name.to_uppercase();
    let settings = handle_candle_settings(func);
    // Exactly the settings this function's step reads, and nothing where it
    // reads none (issue #274). Ahead of `state`, so the fields a step touches
    // every bar sit together at the front of the handle.
    let mut cs_fields = String::new();
    for setting in &settings {
        let field = cs_binding(setting);
        let _ = write!(
            cs_fields,
            "    /// The `{setting}` setting this stream was opened with.\n\
             \x20   {field}: CandleSetting,\n"
        );
    }
    let last_bits = if crate::backends::c::batch_renders_vmath_map(func) {
        "/// over the same series, but for the last bits where that call uses a vectorized\n\
         /// math library, which [`crate::abstract_api::get_runtime_info`] tells under\n\
         /// `vmath.transcendental`. Open with"
    } else {
        "/// over the same series. Open with"
    };
    let non_finite = if crate::backends::examples::may_be_non_finite(func) {
        format!(
            "///\n\
             /// A bar that is accepted can still have no finite result: the value is then NaN\n\
             /// or ±Inf, as in [`Core::{sn}`].\n"
        )
    } else {
        String::new()
    };
    let _ = writeln!(
        o,
        "/// Live {n} stream: one value per closed bar, bit-identical to [`Core::{sn}`]\n\
         {last_bits} [`Core::{sn}_open`]; dropping the handle\n\
         /// closes the stream. Cloning it forks an independent stream.\n\
         {non_finite}\
         ///\n\
         /// [`Self::out_range`] reports the bars this handle has an output for.\n\
         #[must_use = \"a stream does nothing unless updated; dropping it closes the stream\"]\n\
         #[derive(Debug, Clone)]\n\
         #[doc(alias = \"TA_{n}_Stream\")]\n\
         pub struct {handle} {{\n{cs_fields}    state: {state},\n\
         \x20   /// The bars this handle has an output for — see [`Self::out_range`].\n\
         \x20   out: OutRange,\n}}\n"
    );
}



/// `cur_<output>` initializers at their zero default, for a state literal
/// built somewhere the produced value is not in scope. Every such site is
/// followed by a seed from the opener's own last value; the default only has to
/// make the literal total.
fn cur_ctor_defaults(func: &FuncDef) -> Vec<String> {
    cur_state_fields(func).into_iter().map(|(name, _, d)| format!("{name}: {d}")).collect()
}
/// The `cur_<output>` initializer lines for a capture literal: the value(s) the
/// opener just produced, so `value()` is right the instant the handle exists.
fn cur_capture_fields(func: &FuncDef, typing: &Typing) -> Vec<String> {
    func.outputs
        .iter()
        .map(|out| {
            let name = &out.name;
            if typing.ctx.vec_vars.contains(&format!("sc_{name}")) {
                // A composed producer holds the caller's slice through the stride
                // alias, so the output name itself is mutably borrowed here.
                format!("cur_{name}: sc_{name}[*outNBElement - 1]")
            } else {
                format!("cur_{name}: {}", typing.out_at(name, "*outNBElement - 1"))
            }
        })
        .collect()
}

/// The private state struct from a prebuilt (name, rust_type, default) list.
fn emit_state_struct_from(
    o: &mut String,
    func: &FuncDef,
    fields: &[(String, String, String)],
    split: &StateSplit,
) {
    emit_state_struct_decl(o, func, &state_type_name(func), fields, split, &[]);
}

/// The `cur_<output>` field list — the value(s) at the last bar the stream
/// counted, handed back by `value()`. Appended by every tier's state struct
/// through the one declaration funnel, so a tier cannot be added without them.
///
/// Distinct from `lastOut_` even where both exist (DX): that one is the
/// PREVIOUS bar's output, read by the body while computing this one.
fn cur_state_fields(func: &FuncDef) -> Vec<(String, String, String)> {
    func.outputs
        .iter()
        .map(|out| {
            let t = out_rust_type(func, &out.name);
            let d = if t == "i32" { "0_i32" } else { "0.0_f64" };
            (format!("cur_{}", out.name), t.to_string(), d.to_string())
        })
        .collect()
}

/// `struct <State> { .. }` from a field list, split per [`StateSplit`], with an
/// optional comment line before named fields.
///
/// Every tier declares its state through here, so the two that build their
/// field list by hand (dispatch, period bank) render it the same way as the
/// rest.
fn emit_state_struct_decl(
    o: &mut String,
    func: &FuncDef,
    state: &str,
    fields: &[(String, String, String)],
    split: &StateSplit,
    comments: &[(&str, String)],
) {
    let owned: Vec<(String, String, String)> =
        fields.iter().cloned().chain(cur_state_fields(func)).collect();
    let fields = &owned[..];
    let scalars: Vec<(String, String)> = fields.iter().filter(|f| !split.is_buffer(&f.0)).map(|(n, t, _)| (n.clone(), t.clone())).collect();
    assert_eq!(scalars, split.members, "{}: the state split was built over other fields", func.name);
    let decl = |o: &mut String, name: &str, rty: &str| {
        for (field, text) in comments {
            if *field == name {
                let _ = writeln!(o, "    // {text}");
            }
        }
        let _ = writeln!(o, "    {name}: {rty},");
    };
    let head = "#[derive(Debug, Clone)]\nstruct";
    let mut sp_ty = state;
    if split.is_split() {
        let _ = writeln!(o, "{head} {state} {{");
        let _ = writeln!(o, "    scalars: {},", split.sp_ty);
        for (name, rty, _) in fields.iter().filter(|f| split.is_buffer(&f.0)) {
            decl(o, name, rty);
        }
        let _ = writeln!(o, "}}\n");
        sp_ty = &split.sp_ty;
    }
    if let Some(order) = split.aarch64_order(func) {
        let _ = writeln!(o, "#[cfg({AARCH64})]\n#[repr(C)]\n{head} {sp_ty} {{");
        for (name, rty) in &order {
            decl(o, name, rty);
        }
        let _ = writeln!(o, "}}\n");
        let _ = writeln!(o, "#[cfg(not({AARCH64}))]");
    }
    let _ = writeln!(o, "{head} {sp_ty} {{");
    for (name, rty) in &split.other_order() {
        decl(o, name, rty);
    }
    let _ = writeln!(o, "}}\n");
}

/// A split state's heap buffers, `(field, element type)`, and the type the
/// step takes as `sp`.
///
/// A state whose step stores into a buffer inside a loop is split: its other
/// fields move into a nested `<N>StreamScalars`, which becomes `sp`, and each
/// buffer reaches the step as its own `&mut [T]`. Read through `sp`, a buffer's
/// base is a pointer loaded out of the state, and LLVM proves a store through it
/// leaves the state alone only by walking every use of `sp`. Past 100 uses it
/// gives up, and the loop then reloads every bound and base per element. Two
/// `&mut` parameters are `noalias` without that walk. A store outside a loop
/// costs a few reloads per bar, less than loading every base and length at
/// entry does, so every other state stays whole.
struct StateSplit {
    sp_ty: String,
    bufs: Vec<(String, String)>,
    /// `(name, type)` of each member of the struct `sp` names, in declaration order.
    members: Vec<(String, String)>,
    /// The members the aarch64 declaration puts first, apart from the other reals.
    lead: BTreeSet<String>,
    access: StepAccess,
    outputs: Vec<String>,
    /// The handle holds a [`run_enum_name`]; its methods match the state out of
    /// it into a local `state`.
    armed: bool,
}

/// What the step does with a real field past the lead: never stores it, only
/// stores it, or stores and reads it. A constant pairs harmlessly with another
/// and an echo with another; a carried real pairs with nothing.
#[derive(Clone, Copy, PartialEq, Eq)]
enum RealRole {
    Constant,
    Echo,
    Carried,
}

/// The only target [`aarch64_layout`] applies to: on x86-64 the lead layout slows Updates.
pub(super) const AARCH64: &str = "target_arch = \"aarch64\"";

pub(super) fn is_real(rty: &str) -> bool {
    rty == "f64" || rty.starts_with("[f64;")
}

/// A member [`aarch64_layout`] adds to keep two reals apart; nothing reads it.
pub(super) fn is_pad(name: &str, rty: &str) -> bool {
    rty == "u64" && name.strip_prefix("_pad").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// A member [`StateSplit::other_order`] adds; nothing reads it.
pub(super) fn is_gap(name: &str) -> bool {
    name.strip_prefix("_gap").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// The members of an aarch64 `#[repr(C)]` state declaration: the reals of
/// `groups` in order, each group's reals side by side, and a separator between
/// two groups. arm64 loads or stores two adjacent reals as one pair, which
/// yields neither half until both are ready, and a paired store of a value
/// carried to the next bar delays that bar's read of it; reals that may pair
/// share a group. A gap takes the next `u64` or buffer of `rest`, then an
/// integer, whose edges are never a real, then a pad; a nested handle may begin
/// or end with a real, so it separates nothing. Two integers fill a gap where
/// they can: the two read together most in `hot`, the text of the functions of
/// the state. The members no gap took follow in order, integers last.
///
/// `rust_prune` calls this again after dropping members, with the groups it
/// reads off the declaration before any member goes and the other targets'
/// declaration order: the order must follow from those and from what a bar
/// reads and stores.
pub(super) fn aarch64_layout(groups: &[Vec<(String, String)>], rest: &[(String, String)], stored: &dyn Fn(&str) -> bool, hot: &[&str]) -> Vec<(String, String)> {
    let is_buffer = |t: &str| t.starts_with("Vec<") || t.starts_with("Box<[");
    for (n, t) in rest {
        assert!(!is_real(t) && (is_buffer(t) || !t.contains("f64")), "state member {n}: {t} holds a real no layout rule sees");
    }
    let (ints, others): (Vec<_>, Vec<_>) = rest.iter().cloned().partition(|(_, t)| is_int(t));
    let gaps = groups.iter().filter(|g| !g.is_empty()).count().saturating_sub(1);
    let (wide, others): (Vec<_>, Vec<_>) = {
        let mut left = gaps;
        others.into_iter().partition(|(_, t)| left > 0 && (t == "u64" || is_buffer(t)) && { left -= 1; true })
    };
    let bare = gaps - wide.len();
    let mut between: Vec<Vec<(String, String)>> = wide.into_iter().map(|m| vec![m]).collect();
    // A gap costs 8 bytes with one integer, with two or with a pad.
    let mut left = ints;
    between.extend((0..bare).map(|k| {
        let mut best: Option<((usize, bool), usize, usize)> = None;
        for a in 0..left.len() {
            for b in a + 1..left.len() {
                // Two that a bar stores become one store, and the next bar's load of
                // either waits for both: PSY's ring position would wait for its count.
                if stored(&left[a].0) && stored(&left[b].0) {
                    continue;
                }
                // Among equals one of each kind: two that no bar stores leave two that it does.
                let near = (nearness(&left[a].0, &left[b].0, hot), stored(&left[a].0) || stored(&left[b].0));
                if best.is_none_or(|(most, _, _)| near > most) {
                    best = Some((near, a, b));
                }
            }
        }
        // With two stored left, each has a gap of its own while there are enough.
        let pair = best.map(|(_, a, b)| (a, b)).or_else(|| (left.len() > bare - k).then_some((0, 1)));
        match pair {
            Some((a, b)) => {
                let second = left.remove(b);
                vec![left.remove(a), second]
            }
            None => left.drain(..left.len().min(1)).collect(),
        }
    }));
    for (k, gap) in between.iter_mut().filter(|g| g.is_empty()).enumerate() {
        gap.push((format!("_pad{k}"), "u64".to_string()));
    }
    let mut out: Vec<(String, String)> = Vec::new();
    let mut between = between.into_iter();
    for group in groups.iter().filter(|g| !g.is_empty()) {
        if !out.is_empty() {
            out.extend(between.next().expect("one gap fewer than groups"));
        }
        out.extend(group.iter().cloned());
    }
    out.extend(others);
    out.extend(left);
    out
}

/// A 4-byte integer, once [`handle_trim`] has narrowed the `usize`.
fn is_int(rty: &str) -> bool {
    matches!(rty, "usize" | "u32" | "i32")
}

impl StateSplit {
    fn of(func: &FuncDef, fields: &[(String, String, String)], models: &[&StreamModel]) -> Self {
        let bufs: Vec<(String, String)> = if stores_buffer_in_loop(models) {
            fields
                .iter()
                .filter_map(|(name, rty, _)| {
                    let elem = rty.strip_prefix("Vec<")?.strip_suffix('>')?;
                    matches!(elem, "f64" | "i32").then(|| (name.clone(), elem.to_string()))
                })
                .collect()
        } else {
            Vec::new()
        };
        let sp_ty = if bufs.is_empty() {
            state_type_name(func)
        } else {
            format!("{}StreamScalars", common::pascal_words(&func.name))
        };
        let members = fields
            .iter()
            .map(|(n, t, _)| (n.clone(), t.clone()))
            .chain(cur_state_fields(func).into_iter().map(|(n, t, _)| (n, t)))
            .filter(|(n, _)| !bufs.iter().any(|(b, _)| b == n))
            .collect();
        let access = handle_layout::step_access(func, models);
        let outputs = func.outputs.iter().map(|o| o.name.clone()).collect();
        StateSplit { sp_ty, bufs, members, lead: BTreeSet::new(), access, outputs, armed: false }
    }

    fn with_lead(self, lead: BTreeSet<String>) -> Self {
        StateSplit { lead, ..self }
    }

    fn with_arm(self, armed: bool) -> Self {
        StateSplit { armed, ..self }
    }

    /// The state as a handle method names it.
    fn place(&self) -> &'static str {
        if self.armed {
            "state"
        } else {
            "self.state"
        }
    }

    /// A composed state: the step runs the producer's transition, which is all
    /// the analysis sees, then the maps, which may read what it stores.
    fn with_maps(mut self, maps: &[streaming::MapState]) -> Self {
        let stored = self.access.stored.clone();
        self.access.read.extend(stored);
        for st in maps {
            self.access.known.insert(st.name.clone());
            if st.carried {
                self.access.stored.insert(st.name.clone());
                self.access.read.insert(st.name.clone());
            }
        }
        self
    }

    /// The role of real member `name` in the step, past the lead. Every
    /// `cur_` output is stored each bar, by the step or by `update`.
    fn role(&self, name: &str, rty: &str) -> RealRole {
        let stored = self.access.stored.contains(name) || name.strip_prefix("cur_").is_some_and(|o| self.outputs.iter().any(|x| x == o));
        if rty.starts_with("[f64;") || (stored && self.access.read.contains(name)) {
            RealRole::Carried
        } else if stored {
            RealRole::Echo
        } else if self.access.known.contains(name) {
            RealRole::Constant
        } else {
            RealRole::Carried
        }
    }

    /// The members of the aarch64 declaration of the struct `sp` names: the
    /// lead, the constants, each carried real alone, then the echoes, every
    /// group in declaration order, but the constants one [`StepAccess::recurrence`]
    /// store reads side by side: with those of two averages interleaved, LLVM runs
    /// both as one vector, and APO's next bar waits for the slower lane. `None`
    /// where the reals form one group, which one declaration lays out as well for
    /// every target.
    fn aarch64_order(&self, func: &FuncDef) -> Option<Vec<(String, String)>> {
        let (reals, rest): (Vec<_>, Vec<_>) = self.members.iter().cloned().partition(|(_, t)| is_real(t));
        let (lead, reals): (Vec<_>, Vec<_>) = reals.into_iter().partition(|(n, _)| self.lead.contains(n));
        assert_eq!(lead.len(), self.lead.len(), "{}: a lead field the state does not declare: {:?}", func.name, self.lead);
        let of = |role: RealRole| -> Vec<(String, String)> { reals.iter().filter(|(n, t)| self.role(n, t) == role).cloned().collect() };
        let mut constants = of(RealRole::Constant);
        let first: Vec<(String, usize)> = constants
            .iter()
            .enumerate()
            .map(|(k, (n, _))| {
                let own = self.access.recurrence.get(n);
                let with = constants.iter().position(|(m, _)| own.is_some() && self.access.recurrence.get(m) == own);
                (n.clone(), with.unwrap_or(k))
            })
            .collect();
        constants.sort_by_key(|(n, _)| first.iter().find(|(m, _)| m == n).map(|(_, k)| *k));
        let mut groups = vec![lead, constants];
        groups.extend(of(RealRole::Carried).into_iter().map(|r| vec![r]));
        groups.push(of(RealRole::Echo));
        (groups.iter().filter(|g| !g.is_empty()).count() > 1).then(|| aarch64_layout(&groups, &rest, &|n| self.access.stored.contains(n), &[]))
    }

    /// The members of the declaration for the other targets: declaration order,
    /// except where the state holds copies of the last bar and a constant that
    /// multiplies two values. LLVM loads that constant for both lanes as 16 bytes,
    /// and two copies side by side as one pair, while the bar before stored each
    /// alone: a load over such a store waits for it. So the constants go first,
    /// then each copy, with a [`is_gap`] member wherever a stored real would
    /// follow; the running totals keep their order, as they are stored in the
    /// pairs they are loaded in.
    fn other_order(&self) -> Vec<(String, String)> {
        let constant = |(n, t): &(String, String)| is_real(t) && self.role(n, t) == RealRole::Constant;
        let shared = |m: &(String, String)| constant(m) && self.access.shared_factor.contains(&m.0);
        if self.lead.is_empty() || !self.members.iter().any(shared) {
            return self.members.clone();
        }
        let mut gaps = 0;
        let mut gap = || {
            gaps += 1;
            (format!("_gap{}", gaps - 1), "u64".to_string())
        };
        let (mut out, rest): (Vec<_>, Vec<_>) = self.members.iter().cloned().partition(constant);
        let (lead, rest): (Vec<_>, Vec<_>) = rest.into_iter().partition(|(n, _)| self.lead.contains(n));
        if out.last().is_some_and(shared) {
            out.push(gap());
        }
        for copy in lead {
            out.push(copy);
            out.push(gap());
        }
        out.extend(rest);
        out
    }

    fn is_split(&self) -> bool {
        !self.bufs.is_empty()
    }

    fn is_buffer(&self, field: &str) -> bool {
        self.bufs.iter().any(|(b, _)| b == field)
    }

    fn names(&self) -> RustStreamNames {
        RustStreamNames { bare_bufs: self.is_split() }
    }

    /// The place the scalars sit at under a state place.
    fn scalars(&self, state: &str) -> String {
        if self.is_split() {
            format!("{state}.scalars")
        } else {
            state.to_string()
        }
    }

    /// `, ring_x_inReal: &mut [f64], …` after the step's `sp` parameter.
    fn step_params(&self) -> String {
        let mut s = String::new();
        for (b, t) in &self.bufs {
            let _ = write!(s, ", {b}: &mut [{t}]");
        }
        s
    }

    /// The step call's leading arguments, off a handle's `self.state`.
    fn step_args(&self) -> String {
        if self.armed {
            return "state".to_string();
        }
        let mut s = format!("&mut {}", self.scalars("self.state"));
        for (b, _) in &self.bufs {
            let _ = write!(s, ", &mut self.state.{b}");
        }
        s
    }

    /// A peek frame's view of the handle: `sp` when `body` reads a scalar, and
    /// each buffer it mentions under the step's own parameter name.
    ///
    /// A buffer binds as its box, not as the slice the step takes. A frame
    /// writes no buffer, so it needs no alias proof, and a slice bound at entry
    /// loads every base and length there, which lets LLVM speculate each
    /// shadowed read into extra selects.
    fn peek_bindings(&self, body: &str) -> String {
        let mut s = String::new();
        if body.contains("sp.") {
            let borrow = if self.armed { "" } else { "&" };
            let _ = writeln!(s, "            let sp = {borrow}{};", self.scalars(self.place()));
        }
        for (b, _) in self.bufs.iter().filter(|(b, _)| mentions(body, b)) {
            let _ = writeln!(s, "            let {b} = &self.state.{b};");
        }
        s
    }

    /// Panics on a step local named like a buffer: a fixed-size array local
    /// would compile, and index itself instead of the handle's buffer.
    fn assert_unshadowed<'a>(&self, func: &FuncDef, locals: impl IntoIterator<Item = &'a String>) {
        for local in locals {
            assert!(
                !self.is_buffer(local),
                "{}: step local `{local}` shadows the buffer parameter of that name",
                func.name
            );
        }
    }

    /// `{pad}{lhs} = <State> { .. };` from field initialisers (`name` or
    /// `name: expr`), the scalars nested when the state is split.
    fn literal(&self, func: &FuncDef, pad: &str, lhs: &str, inits: &[String]) -> String {
        let field = |init: &String| init.split(':').next().unwrap_or("").trim().to_string();
        let mut s = format!("{pad}{lhs} = {} {{\n", state_type_name(func));
        let inner = if self.is_split() {
            let _ = writeln!(s, "{pad}    scalars: {} {{", self.sp_ty);
            format!("{pad}        ")
        } else {
            format!("{pad}    ")
        };
        for init in inits.iter().filter(|i| !self.is_buffer(&field(i))) {
            let _ = writeln!(s, "{inner}{init},");
        }
        for (name, _) in self.aarch64_order(func).iter().flatten().filter(|(n, t)| is_pad(n, t)) {
            let _ = writeln!(s, "{inner}#[cfg({AARCH64})]\n{inner}{name}: 0,");
        }
        let cfg = if self.aarch64_order(func).is_some() { format!("{inner}#[cfg(not({AARCH64}))]\n") } else { String::new() };
        for (name, _) in self.other_order().iter().filter(|(n, _)| is_gap(n)) {
            let _ = writeln!(s, "{cfg}{inner}{name}: 0,");
        }
        if self.is_split() {
            let _ = writeln!(s, "{pad}    }},");
            for init in inits.iter().filter(|i| self.is_buffer(&field(i))) {
                let _ = writeln!(s, "{pad}    {init},");
            }
        }
        let _ = writeln!(s, "{pad}}};");
        s
    }
}

/// Whether a model's step stores into one of its heap buffers inside a loop.
fn stores_buffer_in_loop(models: &[&StreamModel]) -> bool {
    fn walk(stmts: &[Statement], bufs: &[String], in_loop: bool) -> bool {
        stmts.iter().any(|st| match st {
            Statement::Assign { target: Expr::ArrayAccess(n, _), .. } => in_loop && bufs.contains(n),
            Statement::While { body, .. }
            | Statement::DoWhile { body, .. }
            | Statement::For { body, .. }
            | Statement::ForC { body, .. } => walk(body, bufs, true),
            Statement::If { then_body, else_body, .. } => {
                walk(then_body, bufs, in_loop) || walk(else_body, bufs, in_loop)
            }
            Statement::Switch { cases, default, .. } => {
                cases.iter().any(|(_, b)| walk(b, bufs, in_loop)) || walk(default, bufs, in_loop)
            }
            Statement::Block { body } => walk(body, bufs, in_loop),
            _ => false,
        })
    }
    let names = RustStreamNames { bare_bufs: true };
    models.iter().any(|m| {
        let bufs: Vec<String> =
            streaming::transition_buffers(m, &names).into_iter().map(|(b, _)| b).collect();
        let transition = streaming::build_transition(m, &names)
            .unwrap_or_else(|e| panic!("streaming transition: {e}"));
        walk(&transition, &bufs, false)
    })
}

/// Whether `ident` occurs in `text` as a whole identifier, not as a field.
fn mentions(text: &str, ident: &str) -> bool {
    let is_ident = |c: char| c.is_ascii_alphanumeric() || c == '_';
    text.match_indices(ident).any(|(at, _)| {
        let before = text[..at].chars().next_back();
        let after = text[at + ident.len()..].chars().next();
        !before.is_some_and(|c| is_ident(c) || c == '.') && !after.is_some_and(is_ident)
    })
}


// ---------------------------------------------------------------------------
// StepImpl
// ---------------------------------------------------------------------------

/// Step context: the open-body typing plus every state name aliased under its
/// `sp.` field path, plus the per-bar input scalars as reals. Takes the
/// models whose fields the step addresses: one for the single-model tiers,
/// both arms for the dual-mode step (their field sets may differ — HMA).
fn build_step_ctx(func: &FuncDef, models: &[&StreamModel], typing: &Typing) -> RustRenderCtx {
    let mut ctx = typing.ctx.clone();
    ctx.stream_step = true;
    for bar in streaming::input_array_names(func) {
        ctx.real_vars.insert(bar);
    }
    // Alias every state field name under `sp.` in the same set its bare name
    // occupies, so the cast-inference matches batch decisions on field reads.
    let alias = |set: &mut HashSet<String>| {
        let names: Vec<String> = set.iter().cloned().collect();
        for n in names {
            set.insert(format!("sp.{n}"));
        }
    };
    // Extrema override: cursor machinery is i32 in the handle.
    for n in &typing.extrema_i32 {
        ctx.index_vars.remove(n);
        ctx.sentinel_vars.insert(n.clone());
    }
    // Emitter-owned fields. The f64 buffers also register as real arrays so
    // element reads type as float in the shared inference (batch's `in[i]`
    // heuristics don't recognize the ring/window names).
    for model in models {
        for ring in model.rings() {
            let v = &ring.var;
            ctx.index_vars.insert(format!("ringPos_{v}"));
            ctx.index_vars.insert(format!("ringCap_{v}"));
            ctx.index_vars.insert(format!("ringLag_{v}"));
            ctx.index_vars.insert(streaming::ring_pos_local(v));
            for arr in &ring.arrays {
                ctx.vec_vars.insert(format!("ring_{v}_{arr}"));
                ctx.real_array_vars.insert(format!("ring_{v}_{arr}"));
            }
        }
        for win in model.windows() {
            let v = &win.var;
            ctx.index_vars.insert(format!("winPos_{v}"));
            ctx.index_vars.insert(format!("winCap_{v}"));
            for arr in &win.arrays {
                ctx.vec_vars.insert(format!("win_{v}_{arr}"));
                ctx.real_array_vars.insert(format!("win_{v}_{arr}"));
            }
        }
        for circ in model.circs() {
            ctx.index_vars.insert(format!("cbSize_{}", circ.id));
            for (storage, ty) in streaming::circ_storages(circ) {
                ctx.vec_vars.insert(format!("cb_{storage}"));
                if matches!(ty, VarType::Integer) {
                    ctx.int_vec_vars.insert(format!("cb_{storage}"));
                } else {
                    ctx.real_array_vars.insert(format!("cb_{storage}"));
                }
            }
        }
        if let Some(ex) = model.extrema() {
            ctx.sentinel_vars.insert("xMask".to_string());
            for arr in &ex.arrays {
                ctx.vec_vars.insert(format!("x_{arr}"));
                ctx.real_array_vars.insert(format!("x_{arr}"));
            }
        }
        if !model.periodic.is_empty() {
            for f in periodic::state_fields(&model.periodic) {
                ctx.index_vars.insert(f);
            }
            ctx.index_vars.insert("self.out.count".to_string());
            ctx.index_vars.insert(TAPE_COUNT.to_string());
        }
        for name in &model.out_feedback {
            let f = format!("lastOut_{name}");
            if out_is_int(func, name) {
                ctx.sentinel_vars.insert(f);
            } else {
                ctx.real_vars.insert(f);
            }
        }
        for lag in &model.lags {
            for k in 1..=lag.depth {
                ctx.real_vars.insert(StreamModel::lag_field(&lag.array, k));
            }
        }
    }
    alias(&mut ctx.index_vars);
    alias(&mut ctx.real_vars);
    alias(&mut ctx.vec_vars);
    alias(&mut ctx.real_array_vars);
    alias(&mut ctx.int_vec_vars);
    alias(&mut ctx.sentinel_vars);
    ctx
}

/// The per-bar finite-input rejection for `update`/`peek`: one `is_finite` per
/// scalar bar input, before the handle is touched.
///
/// The streaming tier's half of the boundary contract (see
/// `docs/streaming-api-design.md`). Batch does not filter — it computes on
/// whatever it is handed. A handle cannot do that, because its state is
/// retained: one non-finite bar poisons every recursive accumulator in it for
/// the rest of its life, long after the feed recovers.
///
/// The rejection changes nothing at all — the produced-bar count included.
/// Counting a bar the caller declined to commit is `advance`'s job.
fn finite_bar_check(func: &FuncDef, indent: &str) -> String {
    let bars = streaming::input_array_names(func);
    if bars.is_empty() {
        return String::new();
    }
    let conds: Vec<String> = bars.iter().map(|b| format!("!{b}.is_finite()")).collect();
    format!(
        "{indent}if {} {{\n{indent}    return Err(RetCode::BadParam);\n{indent}}}\n",
        conds.join(" || ")
    )
}

/// Whether `update` leaves for a [`periodic::RareArm`].
fn leaves_for_rare_arm(o: &str, func: &FuncDef) -> bool {
    o.contains(&format!("    fn {}_rare_step_impl(", snake(func)))
}

/// Whether a bar's output comes from two or more of its own values and nothing else:
/// `peek` then reads nothing from the handle.
fn is_bar_formula(o: &str, func: &FuncDef) -> bool {
    let (line, end) = method_at(o, "    pub fn peek(").unwrap_or_else(|| panic!("{}: no `peek`", func.name));
    let body = o[line..end].split_once('\n').expect("a method has a body").1;
    let reads_handle = body.lines().any(|l| !l.trim_start().starts_with("//") && l.contains("self."));
    streaming::input_array_names(func).len() >= 2 && !reads_handle && !has_loop(body)
}

/// Gives the shorter test of their bars to the functions whose `update` leaves for
/// a period of 1, `peek` too unless it loops, to KC and all it steps, and to the
/// formulas of one bar, where the test is most of the call. KC and what it steps test
/// the same bar: spelled two ways, the compiler keeps both tests. No other function:
/// each gains or loses with the registers it is given, and on an Apple core GATOR's
/// `peek` loses 25%. KAMA's `peek` keeps the long one by measurement: 12% on an
/// Apple core.
fn shorten_bar_check(o: &mut String, func: &FuncDef, near_exit: bool) {
    if !leaves_for_rare_arm(o, func) && !near_exit && !is_bar_formula(o, func) {
        return;
    }
    for sig in ["    pub fn update(", "    pub fn peek("] {
        let (line, end) = method_at(o, sig).unwrap_or_else(|| panic!("{}: no `{sig}`", func.name));
        if sig.contains("peek") && (has_loop(&o[line..end]) || func.name == "KAMA") {
            continue;
        }
        let mut body = o[line..end].to_string();
        for b in streaming::input_array_names(func) {
            body = body.replace(&format!("!{b}.is_finite()"), &format!("not_finite({b})"));
        }
        assert!(body.contains("not_finite("), "{}: `{sig}` tests no bar", func.name);
        o.replace_range(line..end, &body);
    }
}

/// Rule rU4 — the opener's index-pair check read on a live handle, one bar at a
/// time. Why a sub-handle cannot answer it before its parent: rationale rU4 in
/// `docs/spec-conformance.md`.
///
/// `>` and not `>=`: an opener may legally take `INDEX_MAX + 1` bars (rule rS2),
/// so a handle can be born holding the last bar in the domain and it is the NEXT
/// one that has nowhere to go.
fn out_range_ceiling_guard(indent: &str) -> String {
    format!(
        "{indent}if self.out.beg_idx + self.out.count > Core::INDEX_MAX {{\n\
         {indent}    return Err(RetCode::OutOfRangeEndIndex);\n\
         {indent}}}\n"
    )
}

/// The one spelling of the `OutRange` advance. Unconditional: every entry point
/// that reaches it has already answered [`out_range_ceiling_guard`], which is
/// what bounds the count.
fn advance_out_count(indent: &str) -> String {
    format!("{indent}self.out.count += 1;\n")
}


/// The state fields a transition writes, and the transition with every mention
/// of them moved to a bare local.
///
/// A peek frame runs against `&self.state`, so anything it would store has to
/// live in a local instead. The local keeps the field's OWN name: `stream_base`
/// strips the `sp.` qualifier before classifying an operand, so `sp.x` and `x`
/// fuse alike — any other spelling would silently move an FMA site.
///
/// Returns `None` when a written field's bare name would collide with a bar
/// input or an output, where the local would shadow the parameter instead of
/// failing to compile.
fn localize_state_writes(
    func: &FuncDef,
    transition: &[Statement],
    extra: &[String],
    buffers: &[(String, bool)],
) -> Option<(Vec<String>, Vec<Statement>)> {
    fn note(e: &Expr, out: &mut std::collections::BTreeSet<String>) {
        if let Expr::Var(v) = e {
            if let Some(bare) = v.strip_prefix("sp.") {
                out.insert(bare.to_string());
            }
        }
    }
    fn targets(list: &[Statement], out: &mut std::collections::BTreeSet<String>) {
        for st in list {
            if let Statement::Assign { target, .. } = st {
                note(target, out);
                // A fixed-size array field is written element-wise; it is `Copy`,
                // so it localizes like a scalar. Heap buffers are excluded by the
                // caller — those the peek frame never writes at all.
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
    let mut written: std::collections::BTreeSet<String> = extra.iter().cloned().collect();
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

    let mut taken: std::collections::BTreeSet<String> =
        streaming::input_array_names(func).into_iter().collect();
    taken.extend(func.outputs.iter().map(|o| o.name.clone()));
    if written.iter().any(|w| taken.contains(w)) {
        return None;
    }
    let bare: std::collections::BTreeMap<String, String> =
        written.iter().map(|w| (format!("sp.{w}"), w.clone())).collect();
    let out = streaming::rewrite_stmts(
        transition,
        &|e| match e {
            Expr::Var(ref v) => bare.get(v).map_or(e, |b| Expr::Var(b.clone())),
            // A fixed-size array field is named through its subscript, which the
            // `Var` arm never sees.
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

/// The transition's own early exit — the param-degenerate identity
/// short-circuit — is valueless in the IR. Inline in `peek` it exits a
/// `Result`, and inside the frame's block the outputs are `&mut`.
fn answer_bare_returns_rust(func: &FuncDef, body: &[Statement]) -> Vec<Statement> {
    let vals: Vec<String> = func.outputs.iter().map(|o| format!("(*{})", o.name)).collect();
    let ret = if vals.len() == 1 { vals[0].clone() } else { format!("({})", vals.join(", ")) };
    streaming::rewrite_stmts(body, &|e| e, &|st| match st {
        Statement::Return { value: None } => Some(Statement::Return {
            value: Some(Expr::Var(format!("Ok({ret})"))),
        }),
        other => Some(other),
    })
}

/// One model's peek frame: the transition rewritten to commit nothing, against
/// `&self.state`, at `indent`. `None` where the frame cannot be built, which
/// the caller turns into a panic — every tier emits a frame.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn peek_frame_arm(
    func: &FuncDef,
    model: &StreamModel,
    names: &dyn streaming::NameMap,
    typing: &Typing,
    ctx: &RustRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    indent: usize,
    ev: EventFrame,
) -> Option<String> {
    let pad = " ".repeat(indent);
    let transition = streaming::build_transition(model, names).ok()?;
    let transition = periodic::frame_transition(model, transition, names, ev);
    let pt = if names.tape().is_some() {
        streaming::tape_peek_transition(model, names, &transition, Some(VarType::Index))
    } else {
        streaming::peek_transition_widest(model, names, &transition, Some(VarType::Index))
    }
    .ok()?;
    let bufs = streaming::transition_buffers(model, names);
    let (locals, body_ir) = localize_state_writes(func, &pt.body, &[], &bufs)?;
    // A localized field keeps its own name, so the renderer must classify the
    // bare spelling exactly as it classified `sp.<name>` — the sets carry both,
    // and the extrema override touches only one of the pair. Mirror the
    // qualified entry onto the bare one, or an `i32` cursor renders as a
    // `usize` and the arithmetic around it stops compiling.
    let mut ctx = ctx.clone();
    for name in &locals {
        let q = format!("sp.{name}");
        for set in [
            &mut ctx.index_vars,
            &mut ctx.real_vars,
            &mut ctx.vec_vars,
            &mut ctx.real_array_vars,
            &mut ctx.int_vec_vars,
            &mut ctx.sentinel_vars,
        ] {
            if set.contains(&q) {
                set.insert(name.clone());
            } else {
                set.remove(name);
            }
        }
    }
    ctx.for_range_lowering = false;
    let ctx = &ctx;

    let real_outs: HashSet<String> = func
        .outputs
        .iter()
        .filter(|out| out.param_type != ParamType::Integer)
        .map(|out| out.name.clone())
        .collect();
    let body_ir = streaming::rewrite_stmts(&body_ir, &|e| e, &|st| match st {
        Statement::Assign {
            target: Expr::PointerDeref(nm),
            value: Expr::IntLiteral(n),
            compound: false,
        } if real_outs.contains(&nm) =>
        {
            #[allow(clippy::cast_precision_loss)]
            Some(Statement::Assign {
                target: Expr::PointerDeref(nm),
                value: Expr::Literal(n as f64),
                compound: false,
            })
        }
        other => Some(other),
    });

    // The transition's own early exit — the param-degenerate identity
    // short-circuit — is valueless in the IR. Inline in `peek` it exits a
    // `Result`.
    // Inside the block the outputs are `&mut`, so an early exit dereferences.
    let vals: Vec<String> = func.outputs.iter().map(|o| format!("(*{})", o.name)).collect();
    let ret = if vals.len() == 1 { vals[0].clone() } else { format!("({})", vals.join(", ")) };
    let body_ir = streaming::rewrite_stmts(&body_ir, &|e| e, &|st| match st {
        Statement::Return { value: None } => Some(Statement::Return {
            value: Some(Expr::Var(format!("Ok({ret})"))),
        }),
        other => Some(other),
    });

    // A peek commits nothing, so `cur_<out>` never carries the previous bar's
    // output into the transition; a frame that answers through its out-param
    // never reads the local at all. C's dead-local hygiene (#344) deletes the
    // whole local there — do the same here: the declaration and its stores go
    // together, or the survivor would not compile (issue #353).
    let dead_curs: Vec<(String, VarType)> = func
        .outputs
        .iter()
        .map(|o| format!("cur_{}", o.name))
        .filter(|n| {
            locals.contains(n) && streaming::peek_local_is_never_read(&body_ir, n)
        })
        .map(|n| (n, VarType::Real))
        .collect();
    let body_ir = streaming::purge_dead_temp_stores(&body_ir, &dead_curs);
    let dead_cur_names: HashSet<&str> = dead_curs.iter().map(|(n, _)| n.as_str()).collect();

    let mut out = String::new();
    for (name, ty) in &streaming::temps_used(&model.temps, &body_ir) {
        let (rty, default) = field_type_and_default(typing, name, ty, false);
        out.push_str(&decl_line(&pad, name, &rty, default.as_ref()));
    }
    for name in &locals {
        if dead_cur_names.contains(name.as_str()) {
            continue;
        }
        let _ = writeln!(out, "{pad}let mut {name} = sp.{name};");
    }
    for (k, sh) in pt.shadows.iter().enumerate() {
        let (t, z) = if sh.int_elem { ("i32", "0_i32") } else { ("f64", "0.0_f64") };
        if streaming::declares_slot(&pt.shadows, k) {
            let _ = writeln!(out, "{pad}let mut {}: usize = usize::MAX;", sh.slot_var);
        }
        let _ = writeln!(out, "{pad}let mut {}: {t} = {z};", sh.val_var);
    }
    for t in &pt.slot_temps {
        let _ = writeln!(out, "{pad}let mut {t}: usize = 0;");
    }
    let output_names: Vec<String> = func.outputs.iter().map(|o| o.name.clone()).collect();
    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();
    let body_ir = respell(func, &body_ir, ctx, helpers, false);
    let var_inits: HashMap<String, &Expr> = HashMap::new();
    let mut body = String::new();
    for st in &body_ir {
        body.push_str(&render_statement(
            st, indent, ctx, &[], &var_inits, &output_names, &opt_real_params, enums, registry,
            helpers, counter,
        ));
    }
    let step_settings = crate::candle_settings::detect_candle_settings(&model.steady_stmts);
    if !step_settings.is_empty() {
        // In a step these arrive as `cs_*` parameters; the frame is a method on
        // the handle, which is where they are snapshotted.
        out.push_str(&crate::candle_settings::emit_rust_unpacking_from(
            &step_settings,
            indent,
            &|x| format!("self.{}", cs_binding(x)),
        ));
    }
    out.push_str(&body);
    Some(out)
}

/// The scaffolding every frame sits in: a block, so the `&mut` output
/// rebindings end before the method returns them by value.
///
/// `body` is the rest of the frame, already rendered: a stateless one reads
/// nothing out of the handle, and binding it anyway is an unused local.
fn peek_frame_head(func: &FuncDef, split: &StateSplit, body: &str) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "        {{");
    out.push_str(&split.peek_bindings(body));
    // Rebinding each output as `&mut` keeps the body's `(*out) = …` spelling,
    // and with it every cast the step renders.
    for o in &func.outputs {
        let _ = writeln!(out, "            let {0} = &mut {0};", o.name);
    }
    out
}

/// The loop tier's frame: the scaffolding and one arm.
#[allow(clippy::too_many_arguments)]
fn build_peek_frame(
    func: &FuncDef,
    model: &StreamModel,
    names: &dyn streaming::NameMap,
    typing: &Typing,
    split: &StateSplit,
    ctx: &RustRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    ev: EventFrame,
) -> Option<String> {
    let arm = peek_frame_arm(func, model, names, typing, ctx, enums, registry, helpers, counter, 12, ev)?;
    let mut out = peek_frame_head(func, split, &arm);
    out.push_str(&arm);
    let _ = writeln!(out, "        }}");
    Some(out)
}

/// The dual-mode frame: the identity short-circuit, then one arm per mode. Each
/// arm carries its own locals inside its own block, so the two modes' state
/// never shares a name. A tape frame's dispatcher owns the identity path.
#[allow(clippy::too_many_arguments)]
fn build_peek_frame_dual(
    func: &FuncDef,
    dmp: &streaming::DualModePlan,
    names: &dyn streaming::NameMap,
    typing: &Typing,
    split: &StateSplit,
    ctx: &RustRenderCtx,
    opt_real_params: &[String],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) -> Option<String> {
    let (ma, mb) = (&dmp.mode_a, &dmp.mode_b);
    let a = peek_frame_arm(func, ma, names, typing, ctx, enums, registry, helpers, counter, 16, EventFrame::Whole)?;
    let b = peek_frame_arm(func, mb, names, typing, ctx, enums, registry, helpers, counter, 16, EventFrame::Whole)?;
    let mut rest = String::new();
    // Identity (HMA period 1) short-circuits ahead of the predicate, as it does
    // in the batch and in Open: it is a property of the function, not of a mode.
    let identity = if names.tape().is_some() { None } else { streaming::identity_peek_branch(ma, names) };
    if let Some(st) = identity {
        let st = answer_bare_returns_rust(func, std::slice::from_ref(&st));
        let var_inits: HashMap<String, &Expr> = HashMap::new();
        let output_names: Vec<String> = func.outputs.iter().map(|o| o.name.clone()).collect();
        for s in &st {
            rest.push_str(&render_statement(
                s, 12, ctx, &[], &var_inits, &output_names, opt_real_params, enums, registry,
                helpers, counter,
            ));
        }
    }
    let pred = params_on_state(func, &dmp.predicate);
    let pred = render_expr(&pred, ctx, opt_real_params, registry, helpers);
    let _ = writeln!(rest, "            if {pred} {{");
    rest.push_str(&a);
    let _ = writeln!(rest, "            }} else {{");
    rest.push_str(&b);
    let _ = writeln!(rest, "            }}");
    let _ = writeln!(rest, "        }}");
    let mut out = peek_frame_head(func, split, &rest);
    out.push_str(&rest);
    Some(out)
}

/// `fn <name>_step_impl(sp, <buffers>, <settings>, <bars>) -> <outs>`.
#[allow(clippy::too_many_arguments)]
fn emit_step(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    typing: &Typing,
    split: &StateSplit,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    ev: EventFrame,
) {
    emit_step_sig(o, func, split, false);
    split.assert_unshadowed(func, model.temps.iter().map(|(n, _)| n));
    let ctx = build_step_ctx(func, &[model], typing);
    emit_step_body(o, func, model, typing, &split.names(), &ctx, enums, registry, helpers, counter, 8, ev);
    emit_step_end(o, func, false);
}

/// The step signature line, shared by every tier (dispatch/period-bank steps
/// hand-roll their bodies but keep the identical surface).
fn emit_step_sig(o: &mut String, func: &FuncDef, split: &StateSplit, fallible: bool) {
    emit_step_sig_as(o, func, split, "step_impl", "", fallible);
}

/// [`emit_step_sig`] for `<name>_<verb>`, with `extra` parameters after the
/// state's.
fn emit_step_sig_as(o: &mut String, func: &FuncDef, split: &StateSplit, verb: &str, extra: &str, fallible: bool) {
    let sn = snake(func);
    let sp_ty = &split.sp_ty;
    let bufs = split.step_params();
    // No `&self`: a step reads nothing from `Core` but the candlestick settings
    // it names, and those arrive as parameters from the handle (issue #274).
    let cs_params = cs_step_params(&handle_candle_settings(func));
    let mut params = String::new();
    for bar in streaming::input_array_names(func) {
        let _ = write!(params, ", {bar}: f64");
    }
    // Fallible exactly where the step updates a sub-stream (the composed and
    // dispatch tiers); every other step cannot fail.
    let vt = value_type(func);
    let ret = if fallible { format!("Result<{vt}, RetCode>") } else { vt };
    let _ = writeln!(
        o,
        "    fn {sn}_{verb}(sp: &mut {sp_ty}{bufs}{extra}{cs_params}{params}) -> {ret} {{"
    );
    // The outputs leave by value, not through `&mut` parameters: a step that is
    // not inlined would store each one into its caller's frame on every bar,
    // where the store can alias a state field the next bar loads. Rebinding each
    // local as `&mut` keeps the body's `(*out) = …` spelling.
    for out in &func.outputs {
        o.push_str(&step_out_local(func, &out.name));
        let _ = writeln!(o, "        let {0} = &mut {0};", out.name);
    }
}

/// What a step returns: `*outReal`, or `(*outA, *outB)` in output order.
fn step_value(func: &FuncDef) -> String {
    let vals: Vec<String> = func.outputs.iter().map(|o| format!("*{}", o.name)).collect();
    if vals.len() == 1 {
        vals[0].clone()
    } else {
        format!("({})", vals.join(", "))
    }
}

/// `return <step value>;`, the exit a step takes ahead of its end.
fn step_return(func: &FuncDef, fallible: bool) -> String {
    let v = step_value(func);
    if fallible {
        format!("return Ok({v});")
    } else {
        format!("return {v};")
    }
}

/// An infallible step's IR body with every valueless `return` returning the
/// outputs.
fn answer_step_returns(func: &FuncDef, body: &[Statement]) -> Vec<Statement> {
    let v = step_value(func);
    streaming::rewrite_stmts(body, &|e| e, &|st| match st {
        Statement::Return { value: None } => Some(Statement::Return { value: Some(Expr::Var(v.clone())) }),
        other => Some(other),
    })
}

/// Close a step body: its value, then the brace.
fn emit_step_end(o: &mut String, func: &FuncDef, fallible: bool) {
    let v = step_value(func);
    if fallible {
        let _ = writeln!(o, "        Ok({v})");
    } else {
        let _ = writeln!(o, "        {v}");
    }
    let _ = writeln!(o, "    }}\n");
}

/// [`super::rust_respell::rewrite`] over a list this tier is about to render;
/// `batch` for an open's transcribed history loop.
fn respell(func: &FuncDef, body: &[Statement], ctx: &RustRenderCtx, helpers: &HelperRegistry, batch: bool) -> Vec<Statement> {
    let recurrent = super::select_chain::recurrent_select_targets(func.stream_source());
    let steps = super::select_rule::ordered_step_targets(func.stream_source());
    super::rust_respell::rewrite(body, &ctx.fma_view(), helpers, &recurrent, &steps, batch)
}

/// One model's per-bar step body at a given indent: temp decls, candle
/// unpacking, and the rendered transition. Called once by the
/// loop tier (indent 8) and once per arm by the dual-mode step (indent 12).
#[allow(clippy::too_many_arguments)]
fn emit_step_body(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    typing: &Typing,
    names: &dyn streaming::NameMap,
    ctx: &RustRenderCtx,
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
    let mut temps = streaming::step_temps(model, names.tape().as_ref());
    if ev == EventFrame::Hot {
        temps = streaming::temps_used(&temps, &transition);
    }
    for (name, ty) in &temps {
        let (rty, default) = field_type_and_default(typing, name, ty, false);
        o.push_str(&decl_line(&pad, name, &rty, default.as_ref()));
    }
    // C's `*outReal = 0;` must type as f64: float integer literals written to
    // a REAL output become float literals (the renderer's ArrayAccess-target
    // wrap does this for batch writes; the step's `(*out)` deref needs it here).
    let real_outs: HashSet<String> = func
        .outputs
        .iter()
        .filter(|out| out.param_type != ParamType::Integer)
        .map(|out| out.name.clone())
        .collect();
    let transition = streaming::rewrite_stmts(&transition, &|e| e, &|s| match s {
        Statement::Assign {
            target: Expr::PointerDeref(nm),
            value: Expr::IntLiteral(n),
            compound: false,
        } if real_outs.contains(&nm) =>
        {
            #[allow(clippy::cast_precision_loss)]
            Some(Statement::Assign {
                target: Expr::PointerDeref(nm),
                value: Expr::Literal(n as f64),
                compound: false,
            })
        }
        other => Some(other),
    });
    let output_names: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();
    let transition = answer_step_returns(func, &respell(func, &transition, ctx, helpers, false));
    let var_inits: HashMap<String, &Expr> = HashMap::new();
    let mut body = String::new();
    for s in &transition {
        body.push_str(&render_statement(
            s, indent, ctx, &[], &var_inits, &output_names, &opt_real_params, enums, registry,
            helpers, counter,
        ));
    }
    // Candle settings unpack into the same locals batch uses, from the step's
    // own `cs_<snake>` parameters — the handle's copy of what it was opened
    // with, which is what the embedded `Core` used to be read for (issue #274).
    let step_settings = crate::candle_settings::detect_candle_settings(&model.steady_stmts);
    if !step_settings.is_empty() {
        o.push_str(&crate::candle_settings::emit_rust_unpacking_from(
            &step_settings,
            indent,
            &|s| cs_binding(s),
        ));
    }
    o.push_str(&body);
}

/// The identity short-circuit at the top of a dual-mode step, above the mode
/// predicate — the one place it belongs, since it holds for the whole function
/// (the arms are marked `identity_hoisted`, so they no longer carry a copy).
#[allow(clippy::too_many_arguments)]
fn emit_identity_step_branch(
    o: &mut String,
    model: &StreamModel,
    names: &RustStreamNames,
    ctx: &RustRenderCtx,
    opt_real_params: &[String],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    indent: usize,
) {
    if let Some(s) = streaming::identity_step_branch(model, names) {
        let output_names: Vec<String> =
            model.func.outputs.iter().map(|out| out.name.clone()).collect();
        let var_inits: HashMap<String, &Expr> = HashMap::new();
        let s = answer_step_returns(model.func, std::slice::from_ref(&s));
        o.push_str(&render_statement(
            &s[0],
            indent,
            ctx,
            &[],
            &var_inits,
            &output_names,
            opt_real_params,
            enums,
            registry,
            helpers,
            counter,
        ));
    }
}


// ---------------------------------------------------------------------------
// Open transcription
// ---------------------------------------------------------------------------

/// Map a batch return-code expression to the stream tier's `Result` shape.
/// Any early SUCCESS return maps to `Err(InsufficientHistory)` (strict
/// min-history — the no-data guard); error codes map to their `Err(...)`
/// equivalents.
fn map_return_code(v: &str) -> String {
    match v {
        "SUCCESS" | "TA_SUCCESS" => "Err(RetCode::InsufficientHistory)".to_string(),
        "BAD_PARAM" | "TA_BAD_PARAM" => "Err(RetCode::BadParam)".to_string(),
        "ALLOC_ERR" | "TA_ALLOC_ERR" => "Err(RetCode::AllocErr)".to_string(),
        "INTERNAL_ERROR" | "TA_INTERNAL_ERROR" => "Err(RetCode::InternalError)".to_string(),
        "OUT_OF_RANGE_START_INDEX" | "TA_OUT_OF_RANGE_START_INDEX" => {
            "Err(RetCode::OutOfRangeStartIndex)".to_string()
        }
        "OUT_OF_RANGE_END_INDEX" | "TA_OUT_OF_RANGE_END_INDEX" => {
            "Err(RetCode::OutOfRangeEndIndex)".to_string()
        }
        // A RetCode-typed local returned from a surviving guard — wrap it. This
        // mapping runs BEFORE the cleanup sequence, so the wrapped form is what
        // `ir_cleanup` then rewrites at a folded guard: the surviving
        // `|| count == 0` half used to answer `Err(RetCode::Success)`, and an
        // opener that produced nothing is rule rS7 (issue #271 item 4).
        local if local.starts_with("retCode") => format!("Err({local})"),
        other => panic!("stream open: unmapped return code `{other}`"),
    }
}

/// Transcribe a batch body region for the Rust open: out-meta writes to dummy
/// locals (Scalar), output-array writes to `lastValue_*` scalars (Scalar) or
/// kept (Fill), previous-output feedback reads to `lastValue_*` (Scalar),
/// every return mapped to the `Result` shape, the final top-level return and
/// top-level CIRCBUF destroys dropped, and (when the open head already
/// short-circuits it) the body's own dead identity branch deleted — in C it is
/// merely dead code, but in Rust it may reference output arrays that do not
/// exist in Scalar mode. Unless `strided`, every output index stays plain.
fn build_open_body_rust(model: &StreamModel, body: &[Statement], strided: bool) -> Vec<Statement> {
    let outputs = model.outputs.clone();
    let fb_outputs = model.out_feedback.clone();
    let real_outs: HashSet<String> = model
        .func
        .outputs
        .iter()
        .filter(|out| out.param_type != ParamType::Integer)
        .map(|out| out.name.clone())
        .collect();
    let fe = move |e: Expr| -> Expr {
        match e {
            // Previous-output feedback read, scaled like the writes: at stride 1
            // it reads what the previous bar wrote; at stride 0 it reads slot 0,
            // which still holds exactly that value.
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
            } if outputs.contains(&nm) => {
                // A float integer literal written to a REAL output types as f64.
                let value = match value {
                    Expr::IntLiteral(n) if real_outs.contains(&nm) && !compound =>
                    {
                        #[allow(clippy::cast_precision_loss)]
                        Expr::Literal(n as f64)
                    }
                    other => other,
                };
                let idx = if strided { scale_by_stride(*idx) } else { *idx };
                Some(Statement::Assign { target: Expr::ArrayAccess(nm, Box::new(idx)), value, compound })
            }
            Statement::Return { value } => {
                let mapped = match value {
                    Some(Expr::Var(v)) => Some(Expr::Var(map_return_code(&v))),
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
    body.retain(|st| !matches!(st, Statement::CircBuf(CircBuf::Destroy { .. })));
    let body = streaming::strip_identity_branch(&body, model.identity.as_ref());
    streaming::rewrite_stmts(&body, &fe, &fs)
}

/// The open's batch region with the batch body's selects, taken before the
/// region's stores are strided: the rewrite recognises only a plain store index.
fn eager_selected(func: &FuncDef, body: &[Statement], helpers: &HelperRegistry) -> Vec<Statement> {
    super::eager_select::rewrite(body, &super::eager_select::Declared::of(func), &func.outputs, helpers)
}

/// The open-family emitter: `pub(crate) <name>_open_internal` (Scalar) or
/// `pub <name>_open_and_fill` (Fill). `body` is the transcribed batch region
/// (loop tier: `model.body`; dual-mode: `prologue ++ arm body ++
/// epilogue`).
#[allow(clippy::too_many_arguments)]
fn emit_open_internal(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    typing: &Typing,
    split: &StateSplit,
    body: &[Statement],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let selected = eager_selected(func, body, helpers);
    if let Some((fill, sink)) = open_frames(func, model, typing, &selected, registry, helpers) {
        emit_open_frames(o, func, model, typing, split, &fill, &sink, enums, registry, helpers, counter);
        return;
    }
    emit_open_sig(o, func, OutMode::Core, enums);
    emit_open_validation_head(o, func, OutMode::Core, enums);
    emit_open_inits(o, func, &model.outputs, typing, registry, helpers, true);

    let fields = state_fields(func, model, typing);
    emit_identity_fast_path(o, func, model, &fields, typing, split, registry, helpers, counter);

    // --- transcribed batch body --------------------------------------------
    let open_body = build_open_body_rust(model, &selected, true);
    emit_open_region(
        o, func, model, typing, &open_body, enums, registry, helpers, counter, &[],
        &mut |o: &mut String| {
            emit_capture_and_publish(o, func, model, &model.state, typing, split, registry, helpers, counter, &[]);
        },
    );
    let _ = writeln!(o, "    }}\n");
}

/// An opener's two frames, each a whole cleaned region: stride 1's,
/// and stride 0's from [`super::open_frames::sink_body`]. `None` keeps the
/// single strided body.
fn open_frames(
    func: &FuncDef,
    model: &StreamModel,
    typing: &Typing,
    selected: &[Statement],
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Option<(Vec<Statement>, Vec<Statement>)> {
    if !super::open_frames::is_framed(model) {
        return None;
    }
    let fill = fold_open_region(func, typing, &build_open_body_rust(model, selected, false), registry, helpers);
    let outputs: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let pure = |n: &str| {
        super::open_frames::is_pure_call(n, helpers)
            || n == super::rust_respell::SELECT_OTHER
            || n == super::rust_respell::CANDLE_RANGE_DIFF
    };
    let sink = super::open_frames::sink_body(&fill, &outputs, &pure)?;
    Some((fill, sink))
}

/// `<n>_open_impl` as the checks both strides share and a branch to a
/// never-inlined frame per stride, so each compiles for its own stride.
#[allow(clippy::too_many_arguments)]
fn emit_open_frames(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    typing: &Typing,
    split: &StateSplit,
    fill: &[Statement],
    sink: &[Statement],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let sn = snake(func);
    let inputs = streaming::input_array_names(func);
    emit_open_sig(o, func, OutMode::Frames, enums);
    emit_open_validation_head(o, func, OutMode::Core, enums);
    let _ = writeln!(o, "        let historyLen: usize = {}.len();", inputs[0]);
    emit_anchor_guard(o);
    let mut args = inputs.join(", ");
    args.push_str(", startIdx");
    for p in &func.optional_inputs {
        let _ = write!(args, ", {}", p.name);
    }
    args.push_str(", outBegIdx, outNBElement");
    for out in &func.outputs {
        let _ = write!(args, ", {}", out.name);
    }
    let _ = writeln!(o, "        if outStride == 0 {{");
    let _ = writeln!(o, "            self.{sn}_open_sink_frame({args})");
    let _ = writeln!(o, "        }} else {{");
    let _ = writeln!(o, "            self.{sn}_open_fill_frame({args})");
    let _ = writeln!(o, "        }}");
    let _ = writeln!(o, "    }}\n");
    for (mode, frame, body) in [
        (OutMode::SinkFrame, typing.frame(func, Stride::Zero), sink),
        (OutMode::FillFrame, typing.frame(func, Stride::One), fill),
    ] {
        emit_open_sig(o, func, mode, enums);
        emit_open_inits(o, func, &model.outputs, &frame, registry, helpers, false);
        // The frame's typing assumes equal input lengths; without the slices
        // LLVM checks every input on every read.
        let indexed = super::rust_lang::indexed_arrays(body);
        for name in streaming::input_array_names(func).iter().filter(|n| indexed.contains(*n)) {
            let _ = writeln!(o, "        let {name} = &{name}[..historyLen];");
        }
        render_open_region(o, func, &frame, body, enums, registry, helpers, counter, &[], &mut |o: &mut String| {
            emit_capture_and_publish(o, func, model, &model.state, &frame, split, registry, helpers, counter, &[]);
        });
        let _ = writeln!(o, "    }}\n");
    }
}

/// Doc comment + signature line of `open_internal` (Scalar) / `open_and_fill`
/// (Fill). Shared by every tier, including the hand-rolled dispatch and
/// period-bank opens.
fn emit_open_sig(o: &mut String, func: &FuncDef, mode: OutMode, enums: &HashMap<String, EnumDef>) {
    let sn = snake(func);
    let n = func.name.to_uppercase();
    let handle = stream_type_name(func);
    let inputs = streaming::input_array_names(func);
    let vt = value_type(func);
    let mut sig_inputs = String::new();
    for a in &inputs {
        let _ = write!(sig_inputs, "{a}: &[f64], ");
    }
    let mut sig_opts = String::new();
    for p in &func.optional_inputs {
        let _ = write!(sig_opts, ", mut {}: {}", p.name, opt_param_rust_type(&p.param_type));
    }
    match mode {
        OutMode::Scalar => {
            let _ = writeln!(
                o,
                "    /// Internal startIdx-anchored open behind [`Core::{sn}_open`] (composition seam)."
            );
            let _ = writeln!(
                o,
                "    pub(crate) fn {sn}_open_internal(\n        &self, {sig_inputs}startIdx: usize{sig_opts},\n    ) -> Result<({handle}, {vt}), RetCode> {{"
            );
        }
        // The merged worker: the union of both entry points' inputs. `startIdx`
        // is a parameter (OpenInternal needs it for sub-stream composition) and
        // `outStride` selects where the per-bar writes land.
        OutMode::Core | OutMode::Frames => {
            let outs = open_out_params(func);
            let what = if mode == OutMode::Core { "The single whole-history transcription" } else { "The checks" };
            let _ = writeln!(
                o,
                "    /// {what} behind [`Core::{sn}_open_internal`]\n    /// (stride 0, scalar sink) and [`Core::{sn}_open_and_fill`] (stride 1, caller slices)."
            );
            if mode == OutMode::Frames {
                let _ = writeln!(o, "    /// Each stride then runs in a frame of its own.");
            }
            let _ = writeln!(
                o,
                "    pub(crate) fn {sn}_open_impl(\n        &self, {sig_inputs}startIdx: usize{sig_opts}, outBegIdx: &mut usize, outNBElement: &mut usize{outs}, outStride: usize,\n    ) -> Result<{handle}, RetCode> {{"
            );
        }
        OutMode::SinkFrame | OutMode::FillFrame => {
            let outs = open_out_params(func);
            let verb = if mode == OutMode::SinkFrame {
                let _ = writeln!(o, "    /// Every bar but the last carries the state alone; the last is decided once.");
                "sink"
            } else {
                "fill"
            };
            let _ = writeln!(o, "    #[inline(never)]");
            let _ = writeln!(
                o,
                "    fn {sn}_open_{verb}_frame(\n        &self, {sig_inputs}startIdx: usize{sig_opts}, outBegIdx: &mut usize, outNBElement: &mut usize{outs},\n    ) -> Result<{handle}, RetCode> {{"
            );
        }
        // Batch parameter order: inputs, optional params, then one slice per
        // output — "open's input head followed by batch's output tail". The
        // filled range comes back in the returned `OutRange`, exactly as the
        // batch entry point reports it, so the public streaming surface carries
        // no out-parameters (#179 C15). Only `OpenAndFillInternal`, an internal
        // composition seam, still takes the pair.
        OutMode::Fill => {
            let outs = open_out_params(func);
            let _ = writeln!(
                o,
                "    /// [`Core::{sn}_open`] that also fills the output array(s) bit-identically to\n    /// [`Core::{sn}`] over `0..len` in the same single pass, and reports the range it\n    /// wrote as the [`OutRange`] beside the handle.\n    ///\n    /// # Errors\n    ///\n    /// [`RetCode::BadParam`] when an output slice holds fewer than `len - lookback`\n    /// values — the batch tier's sizing rule, checked here as it is there (rule rS5).\n    /// Everything [`Core::{sn}_open`] rejects is rejected here too."
            );
            // The example is the summary's own claim, made runnable.
            if let Some(doctest) = open_and_fill_doctest(func, enums) {
                let _ = writeln!(o, "    ///\n    /// # Examples\n    ///");
                for line in doctest {
                    if line.is_empty() {
                        let _ = writeln!(o, "    ///");
                    } else {
                        let _ = writeln!(o, "    /// {line}");
                    }
                }
            }
            let _ = writeln!(o, "    #[doc(alias = \"TA_{n}_OpenAndFill\")]");
            let opts_head = sig_opts.trim_start_matches(", ");
            let opts_head = if opts_head.is_empty() {
                String::new()
            } else {
                format!("{opts_head}, ")
            };
            let _ = writeln!(
                o,
                "    pub fn {sn}_open_and_fill(\n        &self, {sig_inputs}{opts_head}{},\n    ) -> Result<({handle}, OutRange), RetCode> {{",
                outs.trim_start_matches(", ")
            );
        }
        // `OpenAndFill` at the caller's startIdx. A call to it is emitted only
        // for a sub-call whose destinations alias neither its sources nor each
        // other — see `SubCallStep::is_fusable`.
        OutMode::FillInternal => {
            let outs = open_out_params(func);
            let _ = writeln!(
                o,
                "    /// [`Core::{sn}_open_and_fill`] anchored at `startIdx` — the composed-open\n    /// fusion seam (issue #192), not a public entry point."
            );
            let _ = writeln!(
                o,
                "    pub(crate) fn {sn}_open_and_fill_internal(\n        &self, {sig_inputs}startIdx: usize{sig_opts}, outBegIdx: &mut usize, outNBElement: &mut usize{outs},\n    ) -> Result<{handle}, RetCode> {{"
            );
        }
    }
}

/// One output parameter per declared output, in declaration order.
fn open_out_params(func: &FuncDef) -> String {
    let mut outs = String::new();
    for out in &func.outputs {
        let elem = out_rust_type(func, &out.name);
        let _ = write!(outs, ", {}: &mut [{elem}]", out.name);
    }
    outs
}

/// The open validation head: rS2, optional-param validation, then the
/// equal-length input check. Shared by every tier.
///
/// rS2 runs first, answering `OutOfRangeEndIndex`
/// (`https://ta-lib.org/spec/streaming/#rs2`). `historyLen` is the FIRST input's
/// length: a later input being empty is a length disagreement, which is
/// `BadParam` like every other argument fault. An empty history is rS7, answered
/// after all of them by the anchor guard or the tier's own history check.
fn emit_open_validation_head(o: &mut String, func: &FuncDef, mode: OutMode, enums: &HashMap<String, EnumDef>) {
    let inputs = streaming::input_array_names(func);
    let first = &inputs[0];
    // Input-size ceiling. The fill covers bars 0..historyLen-1, so its last bar
    // is an index like any other and TA_INDEX_MAX bounds it too (#180) —
    // otherwise the streaming entry points would compute over exactly the
    // ranges the batch call refuses, and the two are required to agree bit for
    // bit. INDEX_MAX + 1 is below i32::MAX, so this subsumes the C-parity
    // ceiling it replaces: C's `historyLen` is an `int`, and the AIA tier
    // carries batch-absolute i32 cursors that a longer warm-up would wrap at
    // the capture cast (update() would panic where batch succeeds). Rejecting
    // up front keeps "no panics post-open" true.
    let _ = writeln!(
        o,
        "        if {first}.len() > Self::INDEX_MAX + 1 {{\n            return Err(RetCode::OutOfRangeEndIndex);\n        }}"
    );
    // Rule rS3 before the buffer rules: an out-of-domain parameter is its own
    // fault, not a length one, and rB5/rS5 are specified after rB3/rS3.
    for p in &func.optional_inputs {
        o.push_str(&gen_opt_param_validation_with(
            p,
            "        ",
            "return Err(RetCode::BadParam);",
            enums,
        ));
    }

    let mismatches: Vec<String> = inputs[1..]
        .iter()
        .map(|extra| format!("{extra}.len() != {first}.len()"))
        .collect();
    if !mismatches.is_empty() {
        let _ = writeln!(
            o,
            "        if {} {{\n            return Err(RetCode::BadParam);\n        }}",
            mismatches.join(" || ")
        );
    }
    if mode == OutMode::Fill {
        // This IS the public frame for the two exempt tiers, so it owns the
        // output capacity (rS5) as well — the merged tiers get theirs from
        // `emit_open_and_fill_wrapper`, which is their public frame.
        o.push_str(&open_fill_capacity_guards(func, false));
    }
}

/// The open initialization block: `historyLen`/`endIdx`/`startIdx`, out-meta
/// dummies, the Scalar-mode `lastValue_*` sinks, and private-extra-param
/// locals. Shared by the transcribing tiers (loop and dual-mode).
/// The anchor has to land inside the history — see `c_stream::emit_anchor_guard`
/// for why the transcribed bodies cannot be relied on for this (only 137 of 174
/// carry TA-Lib's "make sure there is still something to evaluate" preamble, and
/// the rest run `while nbBar != 0` on a count that went negative).
///
/// `startIdx` is `usize` here, so only the upper half of the C guard exists —
/// the lower half is unrepresentable rather than omitted. At anchor 0 it is rule
/// rS7 for an empty history, so it must run before anything evaluates
/// `historyLen - 1`, which underflows there.
fn emit_anchor_guard(o: &mut String) {
    let _ = writeln!(o, "        if startIdx >= historyLen {{");
    let _ = writeln!(o, "            (*outBegIdx) = 0;");
    let _ = writeln!(o, "            (*outNBElement) = 0;");
    let _ = writeln!(o, "            return Err(RetCode::InsufficientHistory);");
    let _ = writeln!(o, "        }}");
}

fn emit_open_inits(
    o: &mut String,
    func: &FuncDef,
    _outputs: &[String],
    typing: &Typing,
    registry: &Registry,
    helpers: &HelperRegistry,
    anchor: bool,
) {
    let inputs = streaming::input_array_names(func);
    let first = &inputs[0];
    let _ = writeln!(o, "        let historyLen: usize = {first}.len();");
    if anchor {
        emit_anchor_guard(o);
    }
    let _ = writeln!(o, "        let endIdx: usize = historyLen - 1;");
    // startIdx is always a parameter of the core: 0 from both public entry
    // points, the caller's own when a composed function opens this as a sub.
    let _ = writeln!(o, "        let mut startIdx = startIdx;");
    let _ = writeln!(o, "        let mut dummyBegIdx: usize = 0;");
    let _ = writeln!(o, "        let mut dummyNBElement: usize = 0;");
    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();
    for (name, c_type) in &func.private_extra_params {
        let init = func
            .private_param_init
            .iter()
            .find(|(pn, _)| pn == name)
            .map_or_else(
                || panic!("{}: no init for private param {name}", func.name),
                |(_, e)| render_expr(e, &typing.ctx, &opt_real_params, registry, helpers),
            );
        let _ = writeln!(
            o,
            "        let mut {name}: {} = {init};",
            extra_param_rust_type(c_type)
        );
    }
}

/// The capture comment + capture epilogue + `Ok(...)` publish tail. `scalars`
/// is the carried-scalar field list of the state struct (loop: `model.state`;
/// dual-mode: the union of both modes').
#[allow(clippy::too_many_arguments)]
fn emit_capture_and_publish(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    scalars: &[(String, VarType)],
    typing: &Typing,
    split: &StateSplit,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    extra_fields: &[String],
) {
    let handle = stream_type_name(func);
    let _ = writeln!(o, "\n        // Capture the live batch state into the handle.");
    let cs_ctor = cs_ctor_fields(func);
    emit_capture(o, func, model, scalars, typing, split, registry, helpers, counter, extra_fields);
    // The core publishes only the handle; the scalar wrapper reads its sink.
    let _ = writeln!(o, "        Ok({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: *outBegIdx, count: *outNBElement }} }})");
}


/// Render the transcribed open region with batch-identical hoisting: circbuf
/// prologs, `let mut` declarations for every top-level VarDecl, candle
/// unpacking, VarDecl-init re-emission, then the statements, then `tail`: once
/// inside each range-type copy, whose locals end with its block.
#[allow(clippy::too_many_arguments)]
fn emit_open_region(
    o: &mut String,
    func: &FuncDef,
    _model: &StreamModel,
    typing: &Typing,
    body: &[Statement],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    inserts: &[(usize, String)],
    tail: &mut dyn FnMut(&mut String),
) {
    let folded = fold_open_region(func, typing, body, registry, helpers);
    render_open_region(o, func, typing, &folded, enums, registry, helpers, counter, inserts, tail);
}

/// This backend's cleanup sequence over an open region, explicit so a pass can
/// be made conditional later. C states none: every one of these would be wrong
/// there.
fn fold_open_region(
    func: &FuncDef,
    typing: &Typing,
    body: &[Statement],
    registry: &Registry,
    helpers: &HelperRegistry,
) -> Vec<Statement> {
    let admits = |f: &str, a: &[Expr]| super::rust_lang::cross_call_split(f, a, registry).is_some();
    let folded = super::ir_cleanup::drop_answered_cross_call_guards(
        body,
        &admits,
        Some("Err(RetCode::InsufficientHistory)"),
    );
    let folded = super::ir_cleanup::drop_answered_lookback_guards(&folded);
    let folded = super::ir_cleanup::drop_deallocation(&folded);
    respell(func, &super::ir_cleanup::drop_inert_guards(&folded), &typing.ctx, helpers, true)
}

/// [`emit_open_region`] over a region [`fold_open_region`] already cleaned.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn render_open_region(
    o: &mut String,
    func: &FuncDef,
    typing: &Typing,
    body: &[Statement],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    inserts: &[(usize, String)],
    tail: &mut dyn FnMut(&mut String),
) {
    let ctx = &RustRenderCtx {
        function_scope: true,
        reload_assigns: super::common::reload_coefficient_assigns(body),
        settled_assigns: Vec::new(),
        ..typing.ctx.clone()
    };
    let for_loop_vars = collect_for_loop_vars(body);
    let output_names: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();
    let var_inits: HashMap<String, &Expr> = body
        .iter()
        .filter_map(|s| {
            if let Statement::VarDecl { name, init: Some(init), .. } = s {
                Some((name.clone(), init))
            } else {
                None
            }
        })
        .collect();

    // Declarations (hoisted; always `mut` — the crate allows unused_mut).
    for stmt in body {
        if let Statement::CircBuf(CircBuf::Prolog { id, layout, static_size }) = stmt {
            o.push_str(&emit_circbuf_prolog_rust(id, layout, *static_size, CircBufTier::StreamVec));
            continue;
        }
        if let Statement::VarDecl { var_type, name, .. } = stmt {
            if for_loop_vars.contains(name) {
                continue;
            }
            let (rty, default) = field_type_and_default(typing, name, var_type, false);
            o.push_str(&decl_line("        ", name, &rty, default.as_ref()));
        }
    }

    let candle_used = crate::candle_settings::detect_candle_settings(body);
    if !candle_used.is_empty() {
        o.push_str(&crate::candle_settings::emit_rust_unpacking(&candle_used, 8));
    }

    // VarDecl initializations, unless the body overwrites the var before reading it.
    let body_assigned = super::rust_lang::overwritten_before_read(body);
    for stmt in body {
        if let Statement::VarDecl { name, var_type, init: Some(init) } = stmt {
            if for_loop_vars.contains(name) || body_assigned.contains(name) {
                continue;
            }
            let mut hoisted = Vec::new();
            let mut cnt = counter.get();
            let new_init = hoist_block_helpers(init, helpers, &mut hoisted, &mut cnt, super::rust_lang::KEPT_INLINE);
            counter.set(cnt);
            o.push_str(&render_hoisted_blocks(
                &hoisted, 8, ctx, &for_loop_vars, &var_inits, &output_names,
                &opt_real_params, enums, registry, helpers, counter,
            ));
            let rendered = render_expr(&new_init, ctx, &opt_real_params, registry, helpers);
            let wrapped = if (ctx.real_vars.contains(name) || *var_type == VarType::Real)
                && expr_is_untyped_integer(&new_init)
            {
                format!("(({rendered}) as f64)")
            } else {
                rendered
            };
            let _ = writeln!(o, "        {name} = {wrapped};");
        }
    }

    let render = |o: &mut String, stmts: &[Statement], indent: usize| {
        for (i, stmt) in stmts.iter().enumerate() {
            // Composed tier: sub-stream opens splice in IMMEDIATELY before the
            // batch call that consumes their series (order is the contract —
            // in-place smoothing overwrites the raw series right after).
            for (at, text) in inserts {
                if *at == i {
                    o.push_str(text);
                }
            }
            if matches!(stmt, Statement::VarDecl { .. }) {
                continue;
            }
            o.push_str(&render_statement(
                stmt, indent, ctx, &for_loop_vars, &var_inits, &output_names, &opt_real_params,
                enums, registry, helpers, counter,
            ));
        }
    };
    let render = |o: &mut String, stmts: &[Statement], indent: usize| {
        let mut t = String::new();
        render(&mut t, stmts, indent);
        o.push_str(&super::eager_select::lay_out(&t, false));
    };
    let copies = if inserts.is_empty() { super::rust_lang::range_type_copies(body, func) } else { None };
    let Some(copies) = copies else {
        render(o, body, 8);
        return tail(o);
    };
    render(o, &copies.head, 8);
    let count = counter.get();
    for (k, arm) in copies.arms.iter().enumerate() {
        counter.set(count);
        o.push_str(&super::rust_lang::open_range_type_arm(k, arm, "        "));
        let mut a = String::new();
        render(&mut a, &arm.body, 8);
        tail(&mut a);
        o.push_str(&indent_block(&a, 4));
    }
    o.push_str("        }\n");
}

/// The param==1 identity fast path in the open head (mirrors C).
#[allow(clippy::too_many_arguments)]
fn emit_identity_fast_path(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    fields: &[(String, String, String)],
    typing: &Typing,
    split: &StateSplit,
    registry: &Registry,
    helpers: &HelperRegistry,
    _counter: &Cell<usize>,
) {
    let Some(idp) = &model.identity else { return };
    let handle = stream_type_name(func);
    let cs_ctor = cs_ctor_fields(func);
    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();
    let cond = render_expr(&idp.condition, &typing.ctx, &opt_real_params, registry, helpers);
    let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let lb_call = format!("self.{}_lookback({})?", common::snake_words(&func.name), lb_args.join(", "));
    let _ = writeln!(o, "        if {cond} {{");
    // batch( startIdx, .. ) begins at max(startIdx, lookback), and the anchored
    // `_open*_internal` variants are the batch call over that same range. The
    // public entry points pass 0, so the clamp is a no-op for them — it is the
    // composition seams that were reporting (and filling) from the raw lookback.
    let _ = writeln!(o, "            let fillLb: usize = {lb_call};");
    let _ = writeln!(o, "            let fillLb = if startIdx > fillLb {{ startIdx }} else {{ fillLb }};");
    let _ = writeln!(
        o,
        "            if historyLen < fillLb + 1 {{\n                return Err(RetCode::InsufficientHistory);\n            }}"
    );
    // Identity state: params captured, everything else deterministic defaults
    // (a 1-slot buffer keeps any read in bounds).
    // The identity path produces its input verbatim, so the value at the last
    // committed bar is the last history bar — the same expression the stride-0
    // fill below writes.
    let inits: Vec<String> = idp
        .pairs
        .iter()
        .map(|(out, inp)| format!("cur_{out}: {inp}[historyLen - 1]"))
        .chain(fields.iter().map(|(name, _, default)| format!("{name}: {default}")))
        .collect();
    o.push_str(&split.literal(func, "            ", "let state", &inits));
    // Fill the whole identity range: at stride 1 this is batch(0, len-1) for the
    // identity param. Stride 0 short-circuits to the last bar — letting the loop
    // run would be CORRECT (every iteration rewrites slot 0, the last one leaves
    // the right value) but would make the scalar Open O(history) where it is
    // O(1). `outStride` is a literal at both call sites, so the branch folds.
    let _ = writeln!(o, "            (*outBegIdx) = fillLb;");
    let _ = writeln!(o, "            (*outNBElement) = historyLen - fillLb;");
    let _ = writeln!(o, "            if outStride == 0 {{");
    for (out, inp) in &idp.pairs {
        let _ = writeln!(o, "                {out}[0] = {inp}[historyLen - 1];");
    }
    let _ = writeln!(o, "            }} else {{");
    let _ = writeln!(o, "                let mut fillIdx: usize = 0;");
    let _ = writeln!(o, "                while fillIdx < historyLen - fillLb {{");
    for (out, inp) in &idp.pairs {
        let _ = writeln!(o, "                    {out}[fillIdx] = {inp}[fillLb + fillIdx];");
    }
    let _ = writeln!(o, "                    fillIdx += 1;");
    let _ = writeln!(o, "                }}");
    let _ = writeln!(o, "            }}");
    let _ = writeln!(
        o,
        "            return Ok({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: *outBegIdx, count: *outNBElement }} }});"
    );
    let _ = writeln!(o, "        }}");
}

// ---------------------------------------------------------------------------
// State capture
// ---------------------------------------------------------------------------

/// A derived ring (#229) stores one scalar per bar, so `open` evaluates the
/// expression over the history instead of copying a raw column. Mirrors
/// `derived_fill_expr` in the C backend; both re-index every array read to the
/// fill loop's counter.
fn derived_fill_expr_rust(
    dr: &streaming::DerivedRing,
    idx_var: &str,
    typing: &Typing,
    opt_real_params: &[String],
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let mut ctx = typing.ctx.clone();
    ctx.index_vars.insert(idx_var.to_string());
    render_expr(
        &streaming::derived_fill_value(dr, idx_var),
        &ctx,
        opt_real_params,
        registry,
        helpers,
    )
}

/// The capture epilogue: compute ring/window/extrema capacities NUMERICALLY
/// from the still-live batch locals (through i64 so C's sanity guards keep
/// their `< 0` half without usize underflow), build the buffers, and finish
/// with the state-struct literal. CIRCBUF capture MOVES the batch-materialized
/// storage (contents AND rotation phase — the CCI-class summation-order
/// requirement) instead of copying.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_capture(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    scalars: &[(String, VarType)],
    typing: &Typing,
    split: &StateSplit,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    extra_fields: &[String],
) {
    let _ = counter;

    let opt_real_params_cap: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| matches!(p.param_type, ParamType::Real))
        .map(|p| p.name.clone())
        .collect();
    for ring in model.rings() {
        let v = &ring.var;
        let back = ring.back;
        if back > 0 {
            let _ = writeln!(
                o,
                "        let capLag_{v}: i64 = ({c} as i64) - ({v} as i64);",
                c = model.cursor
            );
            let _ = writeln!(
                o,
                "        let cap_{v}: i64 = capLag_{v} + {};",
                back + 1
            );
            let _ = writeln!(
                o,
                "        if capLag_{v} < {fwd} || cap_{v} > historyLen as i64 {{\n            return Err(RetCode::InternalError);\n        }}",
                fwd = ring.fwd
            );
        } else {
            let _ = writeln!(
                o,
                "        let cap_{v}: i64 = ({c} as i64) - ({v} as i64);",
                c = model.cursor
            );
            let _ = writeln!(
                o,
                "        if cap_{v} < {min} || cap_{v} > historyLen as i64 {{\n            return Err(RetCode::InternalError);\n        }}",
                min = i32::from(ring.lag_ge1)
            );
        }
        for win in &ring.served {
            let opt_real_params: Vec<String> = func
                .optional_inputs
                .iter()
                .filter(|p| p.param_type == ParamType::Real)
                .map(|p| p.name.clone())
                .collect();
            let floor = streaming::served_cap_floor(ring, win);
            let cap = render_expr(&floor, &typing.ctx, &opt_real_params, registry, helpers);
            let _ = writeln!(
                o,
                "        if cap_{v} < ({cap}) as i64 {{\n            return Err(RetCode::InternalError);\n        }}"
            );
        }
        let _ = writeln!(
            o,
            "        let allocN_{v}: usize = if cap_{v} > 0 {{ cap_{v} as usize }} else {{ 1 }};"
        );
        for arr in &ring.arrays {
            let _ = writeln!(
                o,
                "        let mut ring_{v}_{arr}: Vec<f64> = vec![0.0_f64; allocN_{v}];"
            );
            // A derived ring stores f(bar); the fill VALUE changes but the slot
            // arithmetic must not -- `back > 0` keeps the absolute-mod layout
            // (bar j at j % cap) that `ringPos = historyLen % cap` is seeded
            // against, and only `back == 0` uses the linear form (#229).
            let fill_rhs = ring.derived.as_ref().map(|dr| {
                derived_fill_expr_rust(dr, "fillJ", typing, &opt_real_params_cap, registry, helpers)
            });
            if back > 0 {
                let rhs = fill_rhs
                    .clone()
                    .unwrap_or_else(|| format!("{arr}[fillJ]"));
                let _ = writeln!(o, "        {{");
                let _ = writeln!(
                    o,
                    "            let mut fillJ: usize = historyLen - cap_{v} as usize;"
                );
                let _ = writeln!(o, "            while fillJ < historyLen {{");
                let _ = writeln!(
                    o,
                    "                ring_{v}_{arr}[fillJ % cap_{v} as usize] = {rhs};"
                );
                let _ = writeln!(o, "                fillJ += 1;");
                let _ = writeln!(o, "            }}");
                let _ = writeln!(o, "        }}");
            } else if let Some(rhs) = fill_rhs {
                // Derived ring: evaluate f(bar) per history bar (#229).
                let _ = writeln!(o, "        {{");
                let _ = writeln!(
                    o,
                    "            let mut fillJ: usize = historyLen - cap_{v} as usize;"
                );
                let _ = writeln!(o, "            while fillJ < historyLen {{");
                let _ = writeln!(
                    o,
                    "                ring_{v}_{arr}[fillJ - (historyLen - cap_{v} as usize)] = {rhs};"
                );
                let _ = writeln!(o, "                fillJ += 1;");
                let _ = writeln!(o, "            }}");
                let _ = writeln!(o, "        }}");
            } else {
                let _ = writeln!(
                    o,
                    "        ring_{v}_{arr}[..cap_{v} as usize]\n            .copy_from_slice(&{arr}[historyLen - cap_{v} as usize..]);"
                );
            }
        }
    }
    for win in model.windows() {
        let v = &win.var;
        let opt_real_params: Vec<String> = func
            .optional_inputs
            .iter()
            .filter(|p| p.param_type == ParamType::Real)
            .map(|p| p.name.clone())
            .collect();
        let cap = render_expr(&win.cap, &typing.ctx, &opt_real_params, registry, helpers);
        let _ = writeln!(o, "        let cap_{v}: i64 = ({cap}) as i64;");
        let _ = writeln!(
            o,
            "        if cap_{v} < 1 || cap_{v} > historyLen as i64 {{\n            return Err(RetCode::InternalError);\n        }}"
        );
        for arr in &win.arrays {
            let _ = writeln!(
                o,
                "        let mut win_{v}_{arr}: Vec<f64> = vec![0.0_f64; {}];",
                win.slots(&format!("cap_{v} as usize"))
            );
            let _ = writeln!(
                o,
                "        win_{v}_{arr}[..cap_{v} as usize].copy_from_slice(&{arr}[historyLen - cap_{v} as usize..]);"
            );
        }
    }
    if let Some(ex) = model.extrema() {
        let _ = writeln!(
            o,
            "        let capX: i64 = ({c} as i64) - ({t} as i64) + 1;",
            c = model.cursor,
            t = ex.trailing
        );
        let _ = writeln!(
            o,
            "        if capX < 1 || capX > historyLen as i64 {{\n            return Err(RetCode::InternalError);\n        }}"
        );
        // The slot map is a mask, so the ring is allocated at the next power
        // of two at or above the logical capacity: `idx & xMask` then equals
        // `idx % physX`, still injective over any capX consecutive bars.
        let _ = writeln!(o, "        let mut physX: i64 = 1;");
        let _ = writeln!(o, "        while physX < capX {{");
        let _ = writeln!(o, "            physX <<= 1;");
        let _ = writeln!(o, "        }}");
        for arr in &ex.arrays {
            let _ = writeln!(
                o,
                "        let mut x_{arr}: Vec<f64> = vec![0.0_f64; physX as usize];"
            );
        }
        // Absolute slots: bar j lives at j % cap (a plain tail copy would
        // break the automaton's phase).
        let _ = writeln!(o, "        {{");
        let _ = writeln!(o, "            let mut fillJ: usize = historyLen - capX as usize;");
        let _ = writeln!(o, "            while fillJ < historyLen {{");
        for arr in &ex.arrays {
            let _ = writeln!(o, "                x_{arr}[fillJ & (physX as usize - 1)] = {arr}[fillJ];");
        }
        let _ = writeln!(o, "                fillJ += 1;");
        let _ = writeln!(o, "            }}");
        let _ = writeln!(o, "        }}");
    }
    for circ in model.circs() {
        let id = &circ.id;
        let _ = writeln!(o, "        let cbSize_{id}: usize = maxIdx_{id} + 1;");
        let _ = writeln!(
            o,
            "        if {} > historyLen + 1 {{\n            return Err(RetCode::InternalError);\n        }}",
            circ.bars(&format!("cbSize_{id}"))
        );
    }

    // --- the state literal ---------------------------------------------------
    let mut f: Vec<String> = Vec::new();
    for p in &func.optional_inputs {
        f.push(p.name.clone());
    }
    for (name, _) in &func.private_extra_params {
        f.push(name.clone());
    }
    for (name, _ty) in scalars {
        if let Some(seed) = periodic::synthetic_seed(model, name) {
            f.push(format!("{name}: {seed}"));
        } else if typing.extrema_i32.contains(name) {
            f.push(format!("{name}: ({name}) as i32"));
        } else {
            f.push(name.clone());
        }
    }
    for name in &model.out_feedback {
        f.push(format!("lastOut_{name}: {}", typing.out_at(name, "*outNBElement - 1")));
    }
    // Seed the value accessor from the same slot: an Open that succeeded
    // produced at least one value, so `value()` is total on a live handle.
    f.extend(cur_capture_fields(func, typing));
    for lag in &model.lags {
        for k in 1..=lag.depth {
            f.push(format!(
                "{}: {}[historyLen - {k}]",
                StreamModel::lag_field(&lag.array, k),
                lag.array
            ));
        }
    }
    for ring in model.rings() {
        let v = &ring.var;
        if ring.back > 0 {
            f.push(format!("ringPos_{v}: historyLen % cap_{v} as usize"));
            f.push(format!("ringCap_{v}: cap_{v} as usize"));
            f.push(format!("ringLag_{v}: capLag_{v} as usize"));
        } else {
            f.push(format!("ringPos_{v}: 0_usize"));
            f.push(format!("ringCap_{v}: cap_{v} as usize"));
        }
        for arr in &ring.arrays {
            f.push(format!("ring_{v}_{arr}"));
        }
    }
    for win in model.windows() {
        let v = &win.var;
        f.push(format!("winPos_{v}: 0_usize"));
        f.push(format!("winCap_{v}: cap_{v} as usize"));
        for arr in &win.arrays {
            f.push(format!("win_{v}_{arr}"));
        }
    }
    for circ in model.circs() {
        f.push(format!("cbSize_{0}: cbSize_{0}", circ.id));
        for (storage, _) in streaming::circ_storages(circ) {
            // MOVE the live batch buffer (contents AND rotation phase).
            f.push(format!("cb_{storage}: {storage}"));
        }
    }
    if let Some(ex) = model.extrema() {
        f.push("xMask: (physX - 1) as i32".to_string());
        for arr in &ex.arrays {
            f.push(format!("x_{arr}"));
        }
    }
    // Composed tier: sub handles + delay-line fields join the same literal.
    f.extend_from_slice(extra_fields);
    o.push_str(&split.literal(func, "        ", "let state", &f));
}

// ---------------------------------------------------------------------------
// Public wrappers + handle impl
// ---------------------------------------------------------------------------

fn emit_open_wrapper(o: &mut String, func: &FuncDef, enums: &HashMap<String, EnumDef>) {
    let sn = snake(func);
    let n = func.name.to_uppercase();
    let handle = stream_type_name(func);
    let vt = value_type(func);
    let inputs = streaming::input_array_names(func);
    let mut sig_inputs = String::new();
    let mut fwd_inputs = String::new();
    for a in &inputs {
        let _ = write!(sig_inputs, "{a}: &[f64], ");
        let _ = write!(fwd_inputs, "{a}, ");
    }
    let mut sig_opts = String::new();
    let mut fwd_opts = String::new();
    for p in &func.optional_inputs {
        let _ = write!(sig_opts, ", {}: {}", p.name, opt_param_rust_type(&p.param_type));
        let _ = write!(fwd_opts, ", {}", p.name);
    }
    o.push_str(&stream_open_docs(func, enums));
    let _ = writeln!(o, "    #[doc(alias = \"TA_{n}_Open\")]");
    let _ = writeln!(
        o,
        "    pub fn {sn}_open(&self, {sig_inputs}{}) -> Result<({handle}, {vt}), RetCode> {{",
        sig_opts.trim_start_matches(", ")
    );
    // A rejected parameter outranks a short history, but not rS2.
    if common::lookback_can_reject(func) {
        let _ = writeln!(
            o,
            "        if {}.len() > Self::INDEX_MAX + 1 {{\n            return Err(RetCode::OutOfRangeEndIndex);\n        }}",
            inputs[0]
        );
        let _ = writeln!(o, "        self.{}_lookback({})?;", common::snake_words(&func.name), fwd_opts.trim_start_matches(", "));
    }
    let _ = writeln!(
        o,
        "        self.{sn}_open_internal({fwd_inputs}0{fwd_opts})"
    );
    let _ = writeln!(o, "    }}\n");
}

/// Rustdoc for `<name>_open`, including the peek==update doctest witness.
fn stream_open_docs(func: &FuncDef, enums: &HashMap<String, EnumDef>) -> String {
    let sn = snake(func);
    let mut d = String::new();
    let _ = writeln!(
        d,
        "    /// Open a live {n} stream over the warm-up history; returns the handle and\n    /// the value at the last history bar — bit-identical to [`Core::{sn}`] at that bar.",
        n = func.name.to_uppercase()
    );
    let _ = writeln!(
        d,
        "    ///\n    /// # Errors\n    ///\n    /// [`RetCode::InsufficientHistory`] when the history holds fewer than\n    /// `lookback + 1` bars, an empty one included — the one failure here worth\n    /// retrying, since another bar fixes it. [`RetCode::BadParam`] when a\n    /// parameter is out of range or the input lengths differ."
    );
    if let Some(doctest) = stream_doctest(func, &sn, enums) {
        let _ = writeln!(d, "    ///");
        for line in doctest {
            if line.is_empty() {
                let _ = writeln!(d, "    ///");
            } else {
                let _ = writeln!(d, "    /// {line}");
            }
        }
    }
    d
}

/// One example input series for the streaming doctests, as `(variable name,
/// series expression, the literal for one further bar)`. Shared by the
/// `peek == update` witness on `<name>_open` and the batch-parity witness on
/// `<name>_open_and_fill`, so both examples feed the *same* history and a
/// reader can carry one into the other. `None` for an input shape with no
/// series, which drops the example rather than emitting one that will not
/// compile.
fn stream_example_input(
    func: &FuncDef,
    input: &str,
) -> Option<(&'static str, String, String)> {
    let series = super::examples::series(func, input)?;
    let bar = match super::rust_doc::input_domain(func, input) {
        Some(domain) => fmt_real_literal(super::rust_doc::domain_bar(domain, 0.42)),
        None => match input {
            "inOpen" => "100.2",
            "inHigh" => "101.4",
            "inLow" => "99.1",
            "inVolume" => "12_345.0",
            "inPeriods" => "14.0",
            "inReal1" => "101.3",
            _ => "100.9",
        }
        .to_string(),
    };
    Some((series.var, super::examples::render(&series, &super::rust_doc::RUST_SYNTAX), bar))
}

/// A runnable peek==update doctest (the per-function bit-exactness witness).
fn stream_doctest(
    func: &FuncDef,
    sn: &str,
    enums: &HashMap<String, EnumDef>,
) -> Option<Vec<String>> {
    let mut lines: Vec<String> = Vec::new();
    lines.push("```".to_string());
    let mut imports = vec!["Core".to_string()];
    imports.extend(super::rust_doc::example_enum_imports(func));
    lines.push(super::rust_doc::example_use_line(&imports));
    let mut args: Vec<String> = Vec::new();
    let mut bar_args: Vec<String> = Vec::new();
    for input in &func.inputs {
        let (var, def, bar) = stream_example_input(func, &input.name)?;
        lines.extend(series_def(var, &def));
        args.push(format!("&{var}"));
        bar_args.push(bar);
    }
    for opt in &func.optional_inputs {
        args.push(super::rust_doc::example_opt_literal(opt, enums));
    }
    lines.push(String::new());
    lines.push("let core = Core::new();".to_string());
    lines.push(format!(
        "let (mut s, _last) = core.{sn}_open({}).expect(\"enough history\");",
        args.join(", ")
    ));
    // The range the handle reports, before and after one committed bar. Fields
    // rather than the whole struct, so the example needs no extra `use` line
    // (`example_use_line` builds that from the enum imports alone).
    lines.push("let r0 = s.out_range();".to_string());
    lines.push(format!(
        "let peeked = s.peek({}).expect(\"a finite bar\");",
        bar_args.join(", ")
    ));
    lines.push("assert_eq!(s.out_range().count, r0.count); // a peek commits nothing".to_string());
    lines.push(format!(
        "let updated = s.update({}).expect(\"a finite bar\");",
        bar_args.join(", ")
    ));
    lines.push("assert_eq!(s.out_range().beg_idx, r0.beg_idx);".to_string());
    lines.push("assert_eq!(s.out_range().count, r0.count + 1);".to_string());
    // peek == update, bit-for-bit (it is the same code on a throwaway clone).
    let n_outs = func.outputs.len();
    let int_out = func
        .outputs
        .first()
        .is_some_and(|out| out_is_int(func, &out.name));
    if n_outs == 1 {
        if int_out {
            lines.push("assert_eq!(peeked, updated);".to_string());
        } else {
            lines.push("assert_eq!(peeked.to_bits(), updated.to_bits());".to_string());
        }
    } else {
        for i in 0..n_outs {
            let is_int = out_is_int(func, &func.outputs[i].name);
            if is_int {
                lines.push(format!("assert_eq!(peeked.{i}, updated.{i});"));
            } else {
                lines.push(format!(
                    "assert_eq!(peeked.{i}.to_bits(), updated.{i}.to_bits());"
                ));
            }
        }
    }
    lines.push("```".to_string());
    Some(lines)
}

/// A runnable `# Examples` doctest for `<name>_open_and_fill`.
///
/// The example asserts exactly what the item's own summary claims — that the
/// fill is bit-identical to the batch entry point over the same history — by
/// running both on one series and comparing the reported [`OutRange`] and every
/// produced value bit-for-bit. That makes it a witness rather than a smoke
/// test: it discriminates against a fill that is merely finite, merely the
/// right length, or off by one bar. Before this the 168 fill entry points
/// carried no doctest at all (#179 E8).
fn open_and_fill_doctest(
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
) -> Option<Vec<String>> {
    let sn = snake(func);
    let batch = super::common::snake_words(&func.name);
    let len = super::rust_doc::EXAMPLE_LEN;

    let mut lines: Vec<String> = vec!["```".to_string()];
    let mut imports = vec!["Core".to_string()];
    imports.extend(super::rust_doc::example_enum_imports(func));
    lines.push(super::rust_doc::example_use_line(&imports));

    let mut series: Vec<&str> = Vec::new();
    for input in &func.inputs {
        let (var, def, _bar) = stream_example_input(func, &input.name)?;
        lines.extend(series_def(var, &def));
        series.push(var);
    }
    // A function with no series input has no example to write.
    let first = *series.first()?;

    let opts: Vec<String> = func
        .optional_inputs
        .iter()
        .map(|o| super::rust_doc::example_opt_literal(o, enums))
        .collect();

    // (example variable, integer output?) per output, in order.
    let out_vars: Vec<(String, bool)> = func
        .outputs
        .iter()
        .zip(super::rust_doc::output_var_names(func))
        .map(|(out, var)| (var, out_is_int(func, &out.name)))
        .collect();

    let buffer = |var: &str, is_int: bool| {
        let zero = if is_int { "0_i32" } else { "0.0" };
        format!("let mut {var} = vec![{zero}; {len}];")
    };

    lines.push(String::new());
    lines.push("let core = Core::new();".to_string());

    // The batch tier over the whole history.
    for (var, is_int) in &out_vars {
        lines.push(buffer(&format!("batch_{var}"), *is_int));
    }
    let mut batch_args: Vec<String> = vec!["0".to_string(), format!("{first}.len() - 1")];
    batch_args.extend(series.iter().map(|v| format!("&{v}")));
    batch_args.extend(opts.iter().cloned());
    batch_args.extend(out_vars.iter().map(|(var, _)| format!("&mut batch_{var}")));
    lines.push(format!(
        "let batch = core.{batch}({})?;",
        batch_args.join(", ")
    ));

    // The same history through the opener, filling as it goes.
    lines.push(String::new());
    for (var, is_int) in &out_vars {
        lines.push(buffer(var, *is_int));
    }
    let mut fill_args: Vec<String> = series.iter().map(|v| format!("&{v}")).collect();
    fill_args.extend(opts);
    fill_args.extend(out_vars.iter().map(|(var, _)| format!("&mut {var}")));
    lines.push(format!(
        "let (_stream, filled) = core.{sn}_open_and_fill({})?;",
        fill_args.join(", ")
    ));

    lines.push(String::new());
    lines.push("assert_eq!(filled.beg_idx, batch.beg_idx);".to_string());
    lines.push("assert_eq!(filled.count, batch.count);".to_string());
    for (var, is_int) in &out_vars {
        if *is_int {
            // An integer output has one representation per value, so `==` on the
            // produced extent already is the bitwise comparison.
            lines.push(format!(
                "assert_eq!({var}[..filled.count], batch_{var}[..batch.count]);"
            ));
        } else {
            lines.push(format!(
                "assert!({var}[..filled.count].iter().zip(&batch_{var}[..batch.count])"
            ));
            lines.push("    .all(|(a, b)| a.to_bits() == b.to_bits()));".to_string());
        }
    }
    lines.push("# Ok::<(), ta_lib::RetCode>(())".to_string());
    lines.push("```".to_string());
    Some(lines)
}

#[allow(clippy::too_many_lines)]
fn emit_update_and_peek(
    o: &mut String,
    func: &FuncDef,
    split: &StateSplit,
    step_fallible: bool,
    peek_frame: Option<&str>,
    update_branch: Option<&str>,
) {
    let sn = snake(func);
    let cs_args = cs_step_args(&handle_candle_settings(func));
    let n = func.name.to_uppercase();
    let handle = stream_type_name(func);
    let vt = value_type(func);
    let inputs = streaming::input_array_names(func);
    let mut sig_bars = String::new();
    let mut fwd_bars = String::new();
    for a in &inputs {
        let _ = write!(sig_bars, "{a}: f64, ");
        let _ = write!(fwd_bars, "{a}, ");
    }
    let sig_bars = sig_bars.trim_end_matches(", ");
    let fwd_bars = fwd_bars.trim_end_matches(", ");

    let out_decls = step_out_locals(func);
    let ret = open_value_tuple_names(func);
    // Fallible exactly where the step updates a sub-stream.
    let step_try = if step_fallible { "?" } else { "" };
    let _ = writeln!(
        o,
        "impl {handle} {{"
    );
    let _ = writeln!(
        o,
        "    /// Commit one closed bar.\n\
         \x20   ///\n\
         \x20   /// # Errors\n\
         \x20   ///\n\
         \x20   /// [`RetCode::BadParam`] if any bar value is not finite (NaN or ±Inf).\n\
         \x20   /// That check runs before anything is written, so the handle's state is\n\
         \x20   /// left exactly as it was and the stream stays usable. This is the one\n\
         \x20   /// place the streaming tier is stricter than the batch API, which computes\n\
         \x20   /// on whatever it is given: a handle retains its state, so a single\n\
         \x20   /// non-finite bar would poison every later value it produces.\n\
         \x20   ///\n\
         \x20   /// A rejection leaves [`Self::out_range`] alone too. Re-feed the bar when\n\
         \x20   /// a corrected value arrives, or call [`Self::advance`] to count it and\n\
         \x20   /// carry on — two handles on one feed drift a bar apart if neither\n\
         \x20   /// happens.\n\
         \x20   ///\n\
         \x20   /// [`RetCode::OutOfRangeEndIndex`] once [`Self::out_range`] has reached\n\
         \x20   /// bar [`Core::INDEX_MAX`], which no re-feed clears: the handle has run\n\
         \x20   /// out of index domain and only a shorter history can start a new one."
    );
    let _ = writeln!(o, "    #[doc(alias = \"TA_{n}_Update\")]");
    let _ = writeln!(
        o,
        "    pub fn update(&mut self, {sig_bars}) -> Result<{vt}, RetCode> {{"
    );
    o.push_str(&out_range_ceiling_guard("        "));
    o.push_str(&finite_bar_check(func, "        "));
    // Retain the value(s) this bar produced where the step has no transition
    // tail to ride on: the composed and dispatch steps only return theirs.
    // `step_fallible` is exactly that set. Placed with the count so the two
    // describe the same bar.
    let cur_retain = || -> String {
        if !step_fallible {
            return String::new();
        }
        let mut t = String::new();
        for out in &func.outputs {
            let nm = &out.name;
            let _ = writeln!(t, "        {}.cur_{nm} = {nm};", split.scalars(split.place()));
        }
        t
    };
    // A bank-less period bank answers from its own fallible step, ahead of the
    // infallible one.
    if let Some(b) = update_branch {
        o.push_str(b);
    }
    let _ = writeln!(
        o,
        "        let {ret} = Core::{sn}_step_impl({}, {cs_args}{fwd_bars}){step_try};",
        split.step_args()
    );
    o.push_str(&cur_retain());
    // After the step: a sub-stream rejecting through `?` must not count the bar.
    o.push_str(&advance_out_count("        "));
    let _ = writeln!(o, "        Ok({ret})");
    let _ = writeln!(o, "    }}\n");
    let _ = writeln!(
        o,
        "    /// Evaluate a forming bar without committing — bit-identical to what the\n\
         \x20   /// next `update` with the same bar would return: the same transition,\n\
         \x20   /// rewritten so every store it would make lives in a local instead. It\n\
         \x20   /// writes no part of the handle, so peeks may run concurrently with each\n\
         \x20   /// other.\n\
         \x20   ///\n\
         \x20   /// # Errors\n\
         \x20   ///\n\
         \x20   /// [`RetCode::BadParam`] if any bar value is not finite, on the same test\n\
         \x20   /// `update` applies, and a rejected peek changes nothing at all. Not\n\
         \x20   /// [`RetCode::OutOfRangeEndIndex`]: `peek` counts no bar, so it keeps\n\
         \x20   /// answering past the [`Core::INDEX_MAX`] ceiling `update` stops at."
    );
    let _ = writeln!(o, "    #[doc(alias = \"TA_{n}_Peek\")]");
    let _ = writeln!(o, "    pub fn peek(&self, {sig_bars}) -> Result<{vt}, RetCode> {{");
    // Ahead of the frame, not left to the transition: a rejected bar must not
    // run any of it.
    o.push_str(&finite_bar_check(func, "        "));
    // Not a fallback: every tier emits a frame, and a tier that could not is a
    // generator bug to fail on, not to ship a copying peek for. Java and C#
    // already answer that way, and the three must agree — a silent degradation
    // in one backend only is the shape no value gate can see.
    let frame = peek_frame.expect("every tier emits a peek frame");
    o.push_str(&out_decls);
    o.push_str(frame);
    let _ = writeln!(o, "        Ok({ret})");
    let _ = writeln!(o, "    }}\n");
    // The value accessor. `update` and `peek` both hand a value back, so this
    // exists for the handle that has outlived the call that produced one — the
    // case a fork creates: `clone()` gives a second handle at the same bar, and
    // without this there is no way to ask it what that bar was short of
    // committing another one.
    let cur_expr = {
        let parts: Vec<String> = func
            .outputs
            .iter()
            .map(|o| format!("{}.cur_{}", split.scalars(split.place()), o.name))
            .collect();
        let cur = if parts.len() == 1 {
            parts[0].clone()
        } else {
            format!("({})", parts.join(", "))
        };
        if split.armed {
            let run = run_enum_name(func);
            format!("match &self.state {{\n            {run}::Arm(arm) => arm.value(),\n            {run}::Composed(state) => {cur},\n        }}")
        } else {
            cur
        }
    };
    let _ = writeln!(
        o,
        "    /// The value(s) at the last bar the stream counted — the bar\n\
         \x20   /// [`Self::out_range`] ends on — without recomputing. Seeded by the opener,\n\
         \x20   /// refreshed by every accepted `update`, and left\n\
         \x20   /// alone by `peek`.\n\
         \x20   ///\n\
         \x20   /// A clone carries them verbatim, so a forked handle can be asked its\n\
         \x20   /// current value without committing a bar to find out.\n\
         \x20   #[must_use]\n\
         \x20   #[doc(alias = \"TA_{n}_Value\")]\n\
         \x20   pub fn value(&self) -> {vt} {{\n\
         \x20       {cur_expr}\n\
         \x20   }}\n"
    );
    // The range accessor. Rust's `OpenAndFill` keeps returning the range beside
    // the handle (#179 C15) — this is the same pair, and the only way to read it
    // after an update or off a plain `Open`.
    let _ = writeln!(
        o,
        "    /// The bars this stream has an output for, in the input series'\n\
         \x20   /// coordinates: `[beg_idx, beg_idx + count)`.\n\
         \x20   ///\n\
         \x20   /// It is what [`Core::{sn}`] reports over the same bars: the opener sets it\n\
         \x20   /// to `(lookback, historyLen - lookback)`, every accepted `update` adds\n\
         \x20   /// one to the count — a rejected one changes nothing, and neither does\n\
         \x20   /// `peek` — and a clone carries it verbatim. A plain `Open` hands back\n\
         \x20   /// only the last value, a subset of this range, because the caller chose\n\
         \x20   /// not to take the fill.\n\
         \x20   ///\n\
         \x20   /// The last bar it can reach is [`Core::INDEX_MAX`]; past that `update`\n\
         \x20   /// and `advance` answer [`RetCode::OutOfRangeEndIndex`].\n\
         \x20   #[doc(alias = \"TA_{n}_OutRange\")]\n\
         \x20   pub fn out_range(&self) -> OutRange {{\n\
         \x20       self.out\n\
         \x20   }}"
    );
    let _ = writeln!(
        o,
        "\n    /// Count one bar this stream was not fed: [`Self::out_range`] advances by\n\
         \x20   /// one and nothing else moves — [`Self::value`] keeps answering the\n\
         \x20   /// previous output, which is this bar's output too.\n\
         \x20   ///\n\
         \x20   /// For a bar the caller leaves out: one an `update` rejected and that\n\
         \x20   /// will not be re-fed, or a session with no print. Without it two handles\n\
         \x20   /// on one feed drift a bar apart when only one of them skips.\n\
         \x20   ///\n\
         \x20   /// # Errors\n\
         \x20   ///\n\
         \x20   /// [`RetCode::OutOfRangeEndIndex`] once [`Self::out_range`] has reached\n\
         \x20   /// bar [`Core::INDEX_MAX`] — the last one the batch tier can address, and\n\
         \x20   /// the last this handle will count. `update` answers the same there.\n\
         \x20   #[doc(alias = \"TA_{n}_Advance\")]\n\
         \x20   pub fn advance(&mut self) -> Result<(), RetCode> {{\n\
         {}\
         {}\
         \x20       Ok(())\n\
         \x20   }}",
        out_range_ceiling_guard("        "),
        advance_out_count("        ")
    );
    let _ = writeln!(o, "}}\n");
}

/// `outReal` / `(outA, outB, ...)` — the update return expression.
fn open_value_tuple_names(func: &FuncDef) -> String {
    let vals: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    if vals.len() == 1 {
        vals[0].clone()
    } else {
        format!("({})", vals.join(", "))
    }
}

fn emit_trait_pin(o: &mut String, func: &FuncDef) {
    let handle = stream_type_name(func);
    let _ = writeln!(
        o,
        "const _: () = {{\n    const fn _assert_auto<T: Send + Sync + Clone>() {{}}\n    _assert_auto::<{handle}>();\n}};\n"
    );
}

// ---------------------------------------------------------------------------
// Tape frames (#445): a period bank's slot reads its input's history from one
// tape the bank owns. `step_tape` makes none of `update`'s checks; the bank has.
// ---------------------------------------------------------------------------

/// The tape of the one input a tape-set function keeps history of.
fn tape_names(func: &FuncDef) -> streaming::TapeNames {
    let inputs = streaming::input_array_names(func);
    assert!(
        inputs.len() == 1,
        "{}: a tape frame needs exactly one input, found {}",
        func.name,
        inputs.len()
    );
    streaming::TapeNames::new(&inputs[0])
}

fn tape_params(t: &streaming::TapeNames) -> String {
    format!("{}: &[f64], {}: usize, {}: usize", t.buf, t.base, t.mask)
}

fn tape_args(t: &streaming::TapeNames) -> String {
    format!("{}, {}, {}", t.buf, t.base, t.mask)
}

/// `ctx` with the tape typed as the rings it replaces, which the FMA classifier
/// reads: typed otherwise, a tape read silently moves a fusion site.
/// The parameter a step tape frame reads the output count from.
const TAPE_COUNT: &str = "n";

/// Whether a step reads the handle's output count.
fn counts_bars(models: &[&StreamModel]) -> bool {
    models.iter().any(|m| !m.periodic.is_empty())
}

fn tape_step_ctx(ctx: &RustRenderCtx, t: &streaming::TapeNames) -> RustRenderCtx {
    let mut ctx = ctx.clone();
    ctx.vec_vars.insert(t.buf.clone());
    ctx.real_array_vars.insert(t.buf.clone());
    ctx.index_vars.insert(t.base.clone());
    ctx.index_vars.insert(t.mask.clone());
    ctx
}

/// The state fields the tape replaces, over every model: `(buffer, capacity,
/// is a window)`. Empty for a function that keeps no history of its input.
fn tape_covered(models: &[&StreamModel], t: &streaming::TapeNames) -> Vec<(String, String, bool)> {
    let names = RustStreamNames { bare_bufs: true };
    let field = |s: String| s.strip_prefix("sp.").map_or(s.clone(), str::to_string);
    let mut out: Vec<(String, String, bool)> = Vec::new();
    for m in models {
        streaming::check_tape_eligible(m, &t.input).unwrap_or_else(|e| panic!("{e}"));
        for r in streaming::tape_covered_rings(m, &t.input) {
            let (buf, cap) = (
                streaming::NameMap::ring_buf(&names, &r.var, &t.input),
                streaming::NameMap::ring_cap(&names, &r.var),
            );
            out.push((field(buf), field(cap), false));
        }
        for w in streaming::tape_covered_windows(m, &t.input) {
            let (buf, cap) = (
                streaming::NameMap::win_buf(&names, &w.var, &t.input),
                streaming::NameMap::win_cap(&names, &w.var),
            );
            out.push((field(buf), field(cap), true));
        }
    }
    let mut seen = HashSet::new();
    out.retain(|(buf, _, _)| seen.insert(buf.clone()));
    out
}

/// The periodic event a plain loop model's `update` and `peek` take off their
/// hot path.
fn rust_event_cut(model: &StreamModel) -> Option<periodic::EventCut> {
    if model.periodic.is_empty() {
        return None;
    }
    let names = RustStreamNames { bare_bufs: false };
    let transition = streaming::build_transition(model, &names).ok()?;
    periodic::cut(model, &transition, &names)
}

/// The event's value out of line, inside `impl Core`.
#[allow(clippy::too_many_arguments)]
fn emit_refresh(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    ev: &periodic::EventCut,
    typing: &Typing,
    split: &StateSplit,
    ctx: &RustRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) {
    let opt_real_params: Vec<String> =
        func.optional_inputs.iter().filter(|p| p.param_type == ParamType::Real).map(|p| p.name.clone()).collect();
    for (k, event, value) in ev.refreshes() {
        let _ = writeln!(
            o,
            "    #[cold]\n    #[inline(never)]\n    fn {}_refresh{}(sp: &{}) -> f64 {{",
            snake(func),
            periodic::refresh_suffix(k),
            split.sp_ty
        );
        for (name, ty) in &streaming::temps_used(&model.temps, &event.body) {
            let (rty, default) = field_type_and_default(typing, name, ty, false);
            o.push_str(&decl_line("        ", name, &rty, default.as_ref()));
        }
        let body = respell(func, &event.body, ctx, helpers, false);
        let var_inits: HashMap<String, &Expr> = HashMap::new();
        let output_names: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
        let counter = Cell::new(0usize);
        for st in &body {
            o.push_str(&render_statement(
                st, 8, ctx, &[], &var_inits, &output_names, &opt_real_params, &HashMap::new(), registry, helpers, &counter,
            ));
        }
        let _ = writeln!(o, "        {}\n    }}\n", render_expr(value, ctx, &opt_real_params, registry, helpers));
    }
}

/// `update`'s head with an event, and the handle methods behind it:
/// `run_events`, the cold update that makes every check `update` skips, and
/// the cold peek.
#[allow(clippy::too_many_arguments)]
fn event_methods(
    func: &FuncDef,
    model: &StreamModel,
    ev: &periodic::EventCut,
    split: &StateSplit,
    ctx: &RustRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> (String, String) {
    let sn = snake(func);
    let vt = value_type(func);
    let ret = open_value_tuple_names(func);
    let bars = streaming::input_array_names(func);
    let sig_bars: Vec<String> = bars.iter().map(|b| format!("{b}: f64")).collect();
    let fwd = bars.join(", ");
    let opt_real_params: Vec<String> =
        func.optional_inputs.iter().filter(|p| p.param_type == ParamType::Real).map(|p| p.name.clone()).collect();
    // The event's expressions read the handle: the step's `sp.` is `self.state.`.
    let on_self = |e: &Expr| -> String {
        periodic::rebase_state(&render_expr(e, ctx, &opt_real_params, registry, helpers), "sp.", "self.state.")
    };
    let names = RustStreamNames { bare_bufs: false };
    let zero: Vec<String> = func
        .outputs
        .iter()
        .map(|o| if out_is_int(func, &o.name) { "0".to_string() } else { "0.0".to_string() })
        .collect();
    let zero = if zero.len() == 1 { zero[0].clone() } else { format!("({})", zero.join(", ")) };
    let finite: Vec<String> = bars.iter().map(|b| format!("!{b}.is_finite()")).collect();
    let mut head = String::new();
    let _ = writeln!(
        head,
        "        if self.out.count >= self.next_event {{\n            let ({ret}, retCode) = self.update_event({fwd});\n            return match retCode {{\n                RetCode::Success => Ok({ret}),\n                e => Err(e),\n            }};\n        }}"
    );
    let mut m = String::new();
    let _ = writeln!(
        m,
        "\n    fn with_next_event(state: {}, out: OutRange) -> {} {{\n        let mut s = {} {{ state, out, next_event: 0 }};\n        s.run_events();\n        s\n    }}\n",
        state_type_name(func),
        stream_type_name(func),
        stream_type_name(func)
    );
    let _ = writeln!(m, "    #[cold]\n    #[inline(never)]\n    fn run_events(&mut self) {{");
    let _ = writeln!(m, "        let mut next_event = Core::INDEX_MAX + 1 - self.out.beg_idx;");
    let body = ev
        .calls(model, &names)
        .into_iter()
        .zip(&model.periodic)
        .map(|((due, targets), p)| {
            let due = crate::backends::builtins::strip_unlikely(&due).0.clone();
            let mut t = format!("if {} {{\n", on_self(&due));
            for (target, k) in &targets {
                let _ = writeln!(t, "    {} = Core::{sn}_refresh{}(&self.state);", on_self(target), periodic::refresh_suffix(*k));
            }
            t.push_str("}\n");
            let mask = format!("self.state.{}", p.mask);
            let residue = p.residue.as_ref().map(|r| format!("self.state.{r}"));
            let at = periodic::due_residue_text(&format!("self.state.{}", periodic::ADVANCED), residue.as_deref());
            let at = if residue.is_some() { format!("({at})") } else { at };
            let next = format!("self.out.count + ({at}.wrapping_sub(self.out.count + 1) & {mask})");
            let _ = write!(t, "let next = {next};\nif next < next_event {{\n    next_event = next;\n}}");
            t
        })
        .collect::<Vec<_>>()
        .join("\n");
    let indent = |text: &str, pad: &str| text.lines().map(|l| format!("{pad}{l}")).collect::<Vec<_>>().join("\n");
    match periodic::live_guard(model, &names) {
        Some(g) => {
            let _ = writeln!(m, "        if {} {{\n{}\n        }}", on_self(&g), indent(&body, "            "));
        }
        None => {
            let _ = writeln!(m, "{}", indent(&body, "        "));
        }
    }
    let _ = writeln!(m, "        self.next_event = next_event;\n    }}\n");
    // A pair, not a `Result`: inlined into a caller, a `Result` comes back
    // through memory, and the merge with the fast path's value then costs every
    // update a store and a reload.
    let _ = writeln!(m, "    #[cold]\n    #[inline(never)]\n    fn update_event(&mut self, {}) -> ({vt}, RetCode) {{", sig_bars.join(", "));
    let _ = writeln!(
        m,
        "        if self.out.beg_idx + self.out.count > Core::INDEX_MAX {{\n            return ({zero}, RetCode::OutOfRangeEndIndex);\n        }}"
    );
    if !finite.is_empty() {
        let _ = writeln!(m, "        if {} {{\n            return ({zero}, RetCode::BadParam);\n        }}", finite.join(" || "));
    }
    let cs_args = cs_step_args(&handle_candle_settings(func));
    let _ = writeln!(m, "        let {ret} = Core::{sn}_step_impl({}, {cs_args}{fwd});", split.step_args());
    m.push_str(&advance_out_count("        "));
    let _ = writeln!(m, "        self.run_events();\n        ({ret}, RetCode::Success)\n    }}");
    (head, m)
}

/// `<name>_step_tape_impl`, the committing tape frame, inside `impl Core`. Not
/// emitted for a function that keeps no history of its input: its `step_tape`
/// runs the ordinary step.
#[allow(clippy::too_many_arguments)]
fn emit_step_tape_impl(
    o: &mut String,
    func: &FuncDef,
    models: &[&StreamModel],
    dual: Option<&streaming::DualModePlan>,
    typing: &Typing,
    split: &StateSplit,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let t = tape_names(func);
    if tape_covered(models, &t).is_empty() {
        return;
    }
    let names = RustTapeNames { names: split.names(), tape: t.clone(), count: TAPE_COUNT };
    let ctx = tape_step_ctx(&build_step_ctx(func, models, typing), &t);
    let event = registry.tape_event(&func.name.to_lowercase());
    let count = if tape_step_counts(models, event) { format!(", {TAPE_COUNT}: usize") } else { String::new() };
    emit_step_sig_as(o, func, split, "step_tape_impl", &format!("{count}, {}", tape_params(&t)), false);
    match dual {
        None if event => {
            emit_step_body(o, func, models[0], typing, &names, &ctx, enums, registry, helpers, counter, 8, EventFrame::Hot);
            emit_step_end(o, func, false);
            emit_tape_event(o, func, models[0], typing, split, &ctx, enums, registry, helpers, counter);
            return;
        }
        None => emit_step_body(o, func, models[0], typing, &names, &ctx, enums, registry, helpers, counter, 8, EventFrame::Whole),
        Some(dmp) => {
            let opt_real_params: Vec<String> = func
                .optional_inputs
                .iter()
                .filter(|p| p.param_type == ParamType::Real)
                .map(|p| p.name.clone())
                .collect();
            let pred = params_on_state(func, &dmp.predicate);
            let pred = render_expr(&pred, &ctx, &opt_real_params, registry, helpers);
            let _ = writeln!(o, "        if {pred} {{");
            emit_step_body(o, func, &dmp.mode_a, typing, &names, &ctx, enums, registry, helpers, counter, 12, EventFrame::Whole);
            let _ = writeln!(o, "        }} else {{");
            emit_step_body(o, func, &dmp.mode_b, typing, &names, &ctx, enums, registry, helpers, counter, 12, EventFrame::Whole);
            let _ = writeln!(o, "        }}");
        }
    }
    emit_step_end(o, func, false);
}

/// Whether a tape step takes the output count: not when its periodic event
/// runs ahead of it, in `<name>_tape_event`.
fn tape_step_counts(models: &[&StreamModel], event: bool) -> bool {
    counts_bars(models) && !event
}

/// `<name>_tape_event`, inside `impl Core`: the event a bank runs after the
/// tape step when its countdown runs out, with `tapeBase` where the next bar
/// goes; returns how many later steps may skip it.
#[allow(clippy::too_many_arguments)]
fn emit_tape_event(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    typing: &Typing,
    split: &StateSplit,
    ctx: &RustRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let t = tape_names(func);
    let names = RustTapeNames { names: split.names(), tape: t.clone(), count: TAPE_COUNT };
    let transition = streaming::build_transition(model, &names).unwrap_or_else(|e| panic!("streaming transition: {e}"));
    let ev = periodic::cut(model, &transition, &names).expect("a tape event is cut");
    let (ev_body, target, value) = ev.single();
    let mask = streaming::NameMap::state(&names, &model.periodic[0].mask);
    let mut then_body = ev_body.to_vec();
    then_body.push(Statement::Assign { target: target.clone(), value: value.clone(), compound: false });
    let due = periodic::due(model, &names).expect("a tape event is periodic");
    let event = [Statement::If { condition: due, then_body, else_body: Vec::new(), cond_comments: Vec::new() }];
    let _ = writeln!(
        o,
        "    fn {}_tape_event(sp: &mut {}{}, {TAPE_COUNT}: usize, {}) -> usize {{",
        snake(func),
        split.sp_ty,
        split.step_params(),
        tape_params(&t)
    );
    for (name, ty) in &streaming::temps_used(&model.temps, ev_body) {
        let (rty, default) = field_type_and_default(typing, name, ty, false);
        o.push_str(&decl_line("        ", name, &rty, default.as_ref()));
    }
    let opt_real_params: Vec<String> =
        func.optional_inputs.iter().filter(|p| p.param_type == ParamType::Real).map(|p| p.name.clone()).collect();
    let output_names: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let var_inits: HashMap<String, &Expr> = HashMap::new();
    for st in &respell(func, &event, ctx, helpers, false) {
        o.push_str(&render_statement(
            st, 8, ctx, &[], &var_inits, &output_names, &opt_real_params, enums, registry, helpers, counter,
        ));
    }
    let advanced = streaming::NameMap::state(&names, periodic::ADVANCED);
    let _ = writeln!(o, "        let next = {TAPE_COUNT} + 1;\n        {advanced}.wrapping_sub(next) & {mask}\n    }}\n");
}

/// The handle's `step_tape` / `peek_tape` / `tape_detach`, over a Loop model or
/// both of a DualMode's.
#[allow(clippy::too_many_arguments)]
fn emit_tape_methods(
    o: &mut String,
    func: &FuncDef,
    models: &[&StreamModel],
    dual: Option<&streaming::DualModePlan>,
    typing: &Typing,
    split: &StateSplit,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    rare: Option<&Expr>,
) {
    let t = tape_names(func);
    let covered = tape_covered(models, &t);
    let sn = snake(func);
    let cs_args = cs_step_args(&handle_candle_settings(func));
    let bars = &t.input;
    let out_decls = step_out_locals(func);
    let ret = open_value_tuple_names(func);
    let vt = value_type(func);
    let params = tape_params(&t);
    emit_tape_impl_head(o, func);

    let event = registry.tape_event(&func.name.to_lowercase());
    let (step, step_tape) = if covered.is_empty() {
        ("step_impl", String::new())
    } else if tape_step_counts(models, event) {
        ("step_tape_impl", format!("self.out.count, {}, ", tape_args(&t)))
    } else {
        ("step_tape_impl", format!("{}, ", tape_args(&t)))
    };
    let _ = writeln!(o, "    pub(crate) fn step_tape(&mut self, {params}, {bars}: f64) -> {vt} {{");
    let args = split.step_args();
    if let (Some(rare), true) = (rare, covered.is_empty()) {
        let ctx = build_step_ctx(func, models, typing);
        let guard = rare_guard(func, rare, &split.scalars("self.state"), &ctx, registry, helpers);
        let _ = writeln!(o, "        let {ret} = if {guard} {{\n            Core::{sn}_rare_step_impl({args}, {cs_args}{bars})\n        }} else {{\n            Core::{sn}_step_impl({args}, {cs_args}{bars})\n        }};");
    } else {
        let _ = writeln!(o, "        let {ret} = Core::{sn}_{step}({args}, {step_tape}{cs_args}{bars});");
    }
    o.push_str(&advance_out_count("        "));
    let _ = writeln!(o, "        {ret}\n    }}\n");
    let ev_frame = if event { EventFrame::Hot } else { EventFrame::Whole };
    if event {
        let _ = writeln!(
            o,
            "    pub(crate) fn tape_event(&mut self, {params}) -> usize {{\n        Core::{sn}_tape_event({}, self.out.count, {})\n    }}\n",
            split.step_args(),
            tape_args(&t)
        );
    }

    let _ = writeln!(o, "    pub(crate) fn peek_tape(&self, {params}, {bars}: f64) -> Result<{vt}, RetCode> {{");
    if covered.is_empty() {
        let _ = writeln!(o, "        self.peek({bars})");
    } else {
        let names = RustTapeNames { names: split.names(), tape: t.clone(), count: "self.out.count" };
        let ctx = tape_step_ctx(&build_step_ctx(func, models, typing), &t);
        let frame = match dual {
            None => build_peek_frame(func, models[0], &names, typing, split, &ctx, enums, registry, helpers, counter, ev_frame),
            Some(dmp) => {
                let opt_real_params: Vec<String> = func
                    .optional_inputs
                    .iter()
                    .filter(|p| p.param_type == ParamType::Real)
                    .map(|p| p.name.clone())
                    .collect();
                build_peek_frame_dual(
                    func, dmp, &names, typing, split, &ctx, &opt_real_params, enums, registry, helpers, counter,
                )
            }
        }
        .unwrap_or_else(|| panic!("{}: no tape peek frame", func.name));
        o.push_str(&out_decls);
        o.push_str(&frame);
        let _ = writeln!(o, "        Ok({ret})");
    }
    let _ = writeln!(o, "    }}\n");

    let _ = writeln!(o, "    pub(crate) fn tape_detach(&mut self) -> usize {{");
    if covered.is_empty() {
        let _ = writeln!(o, "        0");
    } else {
        let scalars = split.scalars("self.state");
        let _ = writeln!(o, "        let mut reach: usize = 0;");
        for (buf, cap, window) in &covered {
            let _ = writeln!(o, "        self.state.{buf} = Vec::new();");
            if *window {
                let _ = writeln!(
                    o,
                    "        if {scalars}.{cap} > reach + 1 {{\n            reach = {scalars}.{cap} - 1;\n        }}"
                );
            } else {
                let _ = writeln!(o, "        if {scalars}.{cap} > reach {{\n            reach = {scalars}.{cap};\n        }}");
            }
        }
        let _ = writeln!(o, "        reach");
    }
    let _ = writeln!(o, "    }}\n}}\n");
}

fn emit_tape_impl_head(o: &mut String, func: &FuncDef) {
    let _ = writeln!(
        o,
        "impl {} {{",
        stream_type_name(func)
    );
}

fn step_out_locals(func: &FuncDef) -> String {
    func.outputs.iter().map(|out| step_out_local(func, &out.name)).collect()
}

fn step_out_local(func: &FuncDef, name: &str) -> String {
    let (t, d) = if out_is_int(func, name) { ("i32", "0_i32") } else { ("f64", "0.0_f64") };
    format!("        let mut {name}: {t} = {d};\n")
}

// ---------------------------------------------------------------------------
// Dual-mode tier (DI/DM scalar, TRIMA ring): two param-selected arms sharing
// one union handle. See streaming::DualModePlan and c_stream::emit_dual_mode.
// ---------------------------------------------------------------------------

/// Prefix every non-empty line of `s` with `extra` spaces — cosmetic
/// re-indent of a shared-emitter block nested inside an arm branch.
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

/// The caller's optional params rewritten onto the handle (`optInTimePeriod`
/// -> `sp.optInTimePeriod`): the step re-derives its arm predicate from the
/// stored immutable param — no mode tag is ever stored.
fn params_on_state(func: &FuncDef, e: &Expr) -> Expr {
    let params: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    streaming::rewrite_expr(e, &|x| match x {
        Expr::Var(v) if params.contains(&v) => Expr::Var(format!("sp.{v}")),
        other => other,
    })
}

/// The type-checked union of both modes' carried scalars: mode-A order first,
/// dedup by name, conflicting `VarType`s are a hard error (mirrors C's
/// `emit_dual_state_struct` assert). A mode-B-only field is captured from the
/// arm's untouched prologue-declared local under mode A (C memsets instead —
/// both are the type default).
fn dual_scalar_union(func: &FuncDef, ma: &StreamModel, mb: &StreamModel) -> Vec<(String, VarType)> {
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

/// The union state-struct field list: mode-A fields first, then mode-B-only
/// fields (HMA: the general arm's half-period ring and d-CIRCBUF vec). A name
/// both lists carry must agree on type — its two defaults may legally differ
/// only in the shared-scalar positions, which the literal never reads from
/// here (each arm captures its own value; the complement uses the OWNING
/// list's default).
fn dual_union_fields(
    func: &FuncDef,
    fields_a: &[(String, String, String)],
    fields_b: &[(String, String, String)],
) -> Vec<(String, String, String)> {
    let mut fields: Vec<(String, String, String)> = fields_a.to_vec();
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

/// Struct-literal initializers for the fields of `other` missing from `own` (by
/// name): the OTHER mode's non-scalar state, initialized to its type default
/// in this arm's capture literal — buffers a mode-fixed stream never touches
/// (C memsets instead; clone-Peek and Drop handle empty Vecs fine).
fn dual_complement_literal(
    own: &[(String, String, String)],
    other: &[(String, String, String)],
) -> Vec<String> {
    let own_names: HashSet<&String> = own.iter().map(|(n, _, _)| n).collect();
    other
        .iter()
        .filter(|(name, _, _)| !own_names.contains(name))
        .map(|(name, _, default)| format!("{name}: {default}"))
        .collect()
}

/// Emit the full dual-mode stream section: ONE union state struct, one
/// predicate-branching step, one predicate-branching open per `OutMode` (each
/// arm transcribing `prologue ++ its own body ++ epilogue`, then capturing
/// into the union struct), and the universal update/peek.
#[allow(clippy::too_many_arguments)]
fn emit_dual_mode(
    o: &mut String,
    func: &FuncDef,
    dmp: &streaming::DualModePlan,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let ma = &dmp.mode_a;
    let mb = &dmp.mode_b;

    // Typing over the whole reconstructed body (prologue + both arms +
    // epilogue) so the inference sees the same statement population as batch.
    let mut tbody: Vec<Statement> = dmp.prologue.to_vec();
    tbody.extend_from_slice(ma.body);
    tbody.extend_from_slice(mb.body);
    tbody.extend_from_slice(dmp.epilogue);
    let typing = build_typing_from(func, &tbody, &[ma, mb], enums);

    let union_scalars = dual_scalar_union(func, ma, mb);
    // The struct carries the UNION of both modes' state: shared fields once
    // (TRIMA's odd/even arms share the very same rings; DI/DM overlap fully),
    // then mode-B-only fields (HMA's half-period ring + d-CIRCBUF). The mode
    // is fixed at Open, so each arm's step touches only its own fields; the
    // inactive mode's buffers sit at their type defaults.
    let fields_a = state_fields_from(func, ma, &typing, &union_scalars);
    let fields_b = state_fields_from(func, mb, &typing, &union_scalars);
    let union_fields = dual_union_fields(func, &fields_a, &fields_b);
    let split = StateSplit::of(func, &union_fields, &[ma, mb]).with_lead(handle_layout::lead_fields(func, &[ma, mb]));

    let arm = periodic::rare_mode(dmp, &split.names()).and_then(|r| r.body.map(|body| (r.guard, body)));
    emit_handle_struct(o, func);
    if arm.is_some() {
        insert_rare_event(o);
    }
    emit_state_struct_from(o, func, &union_fields, &split);

    let _ = writeln!(o, "impl Core {{");

    // --- step: one function, the mode re-derived from the stored param ------
    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();
    split.assert_unshadowed(func, ma.temps.iter().chain(&mb.temps).map(|(n, _)| n));
    let ctx = build_step_ctx(func, &[ma, mb], &typing);
    if let Some((_, body)) = &arm {
        emit_step(o, func, mb, &typing, &split, enums, registry, helpers, counter, EventFrame::Whole);
        emit_rare_step(o, func, body, &ma.temps, &typing, &split, &ctx, enums, registry, helpers, counter);
    } else {
        emit_step_sig(o, func, &split, false);
        // Identity (HMA period 1) short-circuits ahead of the predicate, as it does
        // in the batch and in Open: it is a property of the function, not of a mode.
        let names = split.names();
        emit_identity_step_branch(o, ma, &names, &ctx, &opt_real_params, enums, registry, helpers, counter, 8);
        let pred_sp = params_on_state(func, &dmp.predicate);
        let pred_sp = render_expr(&pred_sp, &ctx, &opt_real_params, registry, helpers);
        let _ = writeln!(o, "        if {pred_sp} {{");
        emit_step_body(o, func, ma, &typing, &names, &ctx, enums, registry, helpers, counter, 12, EventFrame::Whole);
        let _ = writeln!(o, "        }} else {{");
        emit_step_body(o, func, mb, &typing, &names, &ctx, enums, registry, helpers, counter, 12, EventFrame::Whole);
        let _ = writeln!(o, "        }}");
        emit_step_end(o, func, false);
    }
    let taped = registry.in_tape_set(&func.name.to_lowercase());
    if taped {
        emit_step_tape_impl(o, func, &[ma, mb], Some(dmp), &typing, &split, enums, registry, helpers, counter);
    }

    let open_at = o.len();
    emit_dual_open(o, func, dmp, &typing, &split, &union_scalars, enums, registry, helpers, counter);
    if arm.is_some() {
        open_next_event(o, open_at, func);
    }
    emit_open_internal_wrapper(o, func, ma, false, enums);
    emit_open_wrapper(o, func, enums);
    emit_open_and_fill_wrapper(o, func, enums);
    emit_open_and_fill_internal_wrapper(o, func, enums);
    let _ = writeln!(o, "}}\n");

    let frame = build_peek_frame_dual(
        func, dmp, &split.names(), &typing, &split, &ctx, &opt_real_params, enums, registry, helpers, counter,
    );
    emit_update_and_peek(o, func, &split, false, frame.as_deref(), None);
    if let Some((guard, _)) = &arm {
        rare_update(o, func, guard, &split, &ctx, registry, helpers);
    }
    if taped {
        emit_tape_methods(
            o, func, &[ma, mb], Some(dmp), &typing, &split, enums, registry, helpers, counter, arm.as_ref().map(|(g, _)| g),
        );
    }
    emit_trait_pin(o, func);
}

/// The dual-mode open (either `OutMode`): shared validation head, then one
/// predicate branch per mode, each transcribing `prologue ++ its arm ++
/// epilogue` and ending in the capture + `Ok(...)` publish (the if/else is
/// the function's tail expression — both arms return).
#[allow(clippy::too_many_arguments)]
fn emit_dual_open(
    o: &mut String,
    func: &FuncDef,
    dmp: &streaming::DualModePlan,
    typing: &Typing,
    split: &StateSplit,
    union_scalars: &[(String, VarType)],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let ma = &dmp.mode_a;
    let mb = &dmp.mode_b;
    emit_open_sig(o, func, OutMode::Core, enums);
    emit_open_validation_head(o, func, OutMode::Core, enums);
    emit_open_inits(o, func, &ma.outputs, typing, registry, helpers, true);

    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();
    let pred = render_expr(&dmp.predicate, &typing.ctx, &opt_real_params, registry, helpers);
    // The OTHER mode's exclusive non-scalar fields, filled with type defaults
    // in this arm's state literal (the struct is the union of both modes).
    let fields_a = state_fields_from(func, ma, typing, union_scalars);
    let fields_b = state_fields_from(func, mb, typing, union_scalars);
    // Identity (HMA period 1) short-circuits ahead of the predicate: the whole
    // union sits at its defaults, including the buffers only the general arm
    // touches. What keeps that arm from running is the step's own guard, hoisted
    // ABOVE the mode predicate, so which arm the predicate would have picked is
    // moot.
    let union_fields = dual_union_fields(func, &fields_a, &fields_b);
    emit_identity_fast_path(o, func, ma, &union_fields, typing, split, registry, helpers, counter);
    let _ = writeln!(o, "        if {pred} {{");
    for (k, arm) in [ma, mb].into_iter().enumerate() {
        if k == 1 {
            let _ = writeln!(o, "        }} else {{");
        }
        // prologue ++ this arm's body ++ epilogue — the prologue computes the
        // mode-appropriate lookback/clamp, so min-history is per-mode correct
        // by construction. No dead-decl drop (C prunes for -Wunused): unused
        // let-bindings are covered by the impl block's allow set, and the
        // other mode's prologue-declared scalars must stay in scope for the
        // union capture (their untouched defaults == C's memset zeros).
        let mut body: Vec<Statement> = dmp.prologue.to_vec();
        body.extend_from_slice(arm.body);
        body.extend_from_slice(dmp.epilogue);
        let open_body = build_open_body_rust(arm, &eager_selected(func, &body, helpers), true);
        let mut s = String::new();
        let (own, other) = if k == 0 { (&fields_a, &fields_b) } else { (&fields_b, &fields_a) };
        let complement = dual_complement_literal(own, other);
        emit_open_region(&mut s, func, arm, typing, &open_body, enums, registry, helpers, counter, &[], &mut |s: &mut String| {
            emit_capture_and_publish(s, func, arm, union_scalars, typing, split, registry, helpers, counter, &complement);
        });
        o.push_str(&indent_block(&s, 4));
    }
    let _ = writeln!(o, "        }}");
    let _ = writeln!(o, "    }}\n");
}

// ---------------------------------------------------------------------------
// Dispatch tier (MA): a tagged enum over the callees' PUBLIC streams.
// ---------------------------------------------------------------------------

/// `SmaStream` for callee `SMA` — the callee's own handle type.
fn callee_stream_type(callee: &str) -> String {
    format!("{}Stream", common::pascal_words(callee))
}

/// `MaSub` — the module-private sub-stream enum of a dispatch handle.
fn sub_enum_name(func: &FuncDef) -> String {
    format!("{}Sub", common::pascal_words(&func.name))
}

/// Whether the state of `callee`'s handle takes more than 48 words. Behind a pointer a
/// smaller one, such as HMA, peeks slower where many handles take turns.
fn is_large_handle(callee: &str, registry: &Registry) -> bool {
    let Some(resolved) = registry.with_body(callee, crate::ir::Lang::Rust) else { return false };
    let words = |m: &StreamModel| {
        let scalars: usize = m
            .state
            .iter()
            .map(|(_, ty)| match ty {
                VarType::RealArray(size) | VarType::IntArray(size) => size.parse().unwrap_or(1),
                _ => 1,
            })
            .sum();
        scalars
            + m.lags.iter().map(|l| usize::try_from(l.depth).expect("a depth")).sum::<usize>()
            + m.rings().iter().map(|r| 2 + 2 * r.arrays.len()).sum::<usize>()
            + m.windows().iter().map(|w| 2 + 2 * w.arrays.len()).sum::<usize>()
    };
    match streaming::validate_streamable(&resolved, registry) {
        Ok(StreamPlan::Loop(m)) => words(&m) > 48,
        Ok(StreamPlan::DualMode(d)) => words(&d.mode_a).max(words(&d.mode_b)) > 48,
        _ => false,
    }
}

/// `Sma` — the enum variant name for a supported arm's callee.
fn callee_variant(callee: &str) -> String {
    common::pascal_words(callee)
}

/// A minimal render context for dispatch/period-bank expressions (identity
/// conditions, arm opt args): param-pure by plan construction, so only the
/// index scaffolding names are seeded.
fn plan_ctx(func: &FuncDef, enums: &HashMap<String, EnumDef>) -> RustRenderCtx {
    let mut index_vars = HashSet::new();
    index_vars.insert("startIdx".to_string());
    index_vars.insert("endIdx".to_string());
    index_vars.insert("historyLen".to_string());
    RustRenderCtx {
            for_range_lowering: true,
            window_loops: false,
            open_frame: false,
            run_counter: None,
            same_len_inputs: std::collections::HashSet::new(),
            int_params: std::collections::HashSet::new(),
            int_param_min: super::rust_lang::int_param_mins(func),
        bounds_asserts: false,
        index_vars,
        real_vars: HashSet::new(),
        vec_vars: HashSet::new(),
        real_array_vars: HashSet::new(),
        int_output_names: func
            .outputs
            .iter()
            .filter(|out| out.param_type == ParamType::Integer)
            .map(|out| out.name.clone())
            .collect(),
        int_vec_vars: HashSet::new(),
        is_lookback: false,
        signed_query: false,
        sentinel_vars: HashSet::new(),
        result_error_returns: true,
        // The dispatch identity guard can compare `optInMAType == TA_MAType_*`
        // (TA_MAType_DISABLED, #93); resolve those to the member, like batch.
        matype_map: build_matype_map(enums),
        enum_vars: super::rust_lang::enum_local_types(func),
        circbuf_hybrid_static: HashMap::new(),
        circbuf_len_of: HashMap::new(),
        stream_step: false,
        one_path_open: false,
        function_scope: false,
        reload_assigns: Vec::new(),
        settled_assigns: Vec::new(),
        carried: Vec::new(),
        carry_loop: 0,
        carry_site: None,
        pairs: std::rc::Rc::default(),
    }
}

/// Render a dispatch case label (`MAType_SMA`) to its qualified member via the
/// shared enums map (the same `lookup_variant` authority batch switch labels
/// render through) — never hardcoded per function. Panics on a label that does
/// not resolve.
fn dispatch_case_label(label: &str, enums: &HashMap<String, EnumDef>) -> String {
    let (def, variant) = crate::parser::enums::lookup_variant(label, enums)
        .unwrap_or_else(|| panic!("dispatch label `{label}` does not resolve to an enum variant"));
    def.member_path(&variant.name, crate::ir::Lang::Rust)
}

/// Emit the dispatch stream section (MA): a module-private enum over the
/// callees' public streams — one variant per SUPPORTED arm, derived from plan
/// data, plus `Identity` for the param==1 path — with exhaustive matches
/// everywhere. Supported arms delegate to the callee's `open_internal`
/// (forwarding `startIdx`) / `open_and_fill`; an arm with `supported == false`
/// returns `Err(RetCode::BadParam)` at open (a documented capability
/// limitation that regenerates as a live arm the moment the callee streams).
#[allow(clippy::too_many_lines, clippy::too_many_arguments, clippy::cognitive_complexity)]
fn emit_dispatch(
    o: &mut String,
    func: &FuncDef,
    dp: &streaming::DispatchPlan,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let _ = counter;
    let handle = stream_type_name(func);
    let cs_ctor = cs_ctor_fields(func);
    let state = state_type_name(func);
    let sub_enum = sub_enum_name(func);
    let inputs = streaming::input_array_names(func);
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let bar_args = inputs.join(", ");
    let ctx = plan_ctx(func, enums);
    let params_join = func
        .optional_inputs
        .iter()
        .map(|p| p.name.clone())
        .collect::<Vec<_>>()
        .join(", ");
    let lb_args = params_join.clone();
    let lb_call = format!("self.{}_lookback({lb_args})?", common::snake_words(&func.name));

    // --- structs + sub enum -------------------------------------------------
    // Every handle is as large as the largest variant held in place.
    let large: Vec<&str> = dp.arms.iter().map(|a| a.callee.as_str()).filter(|c| is_large_handle(c, registry)).collect();
    let boxed = |callee: &str| large.contains(&callee);
    let moved = |callee: &str| if boxed(callee) { "sub.into()" } else { "sub" };
    emit_handle_struct(o, func);
    let mut state_fields: Vec<(String, String, String)> = func
        .optional_inputs
        .iter()
        .map(|p| {
            (
                p.name.clone(),
                opt_param_rust_type(&p.param_type).clone(),
                String::new(),
            )
        })
        .collect();
    state_fields.push(("sub".into(), sub_enum.clone(), String::new()));
    let sub_note = format!(
        "Sub-stream, tagged by {}; `{sub_enum}::Identity` on the identity path.",
        dp.param
    );
    let split = StateSplit::of(func, &state_fields, &[]);
    emit_state_struct_decl(o, func, &state, &state_fields, &split, &[("sub", sub_note)]);
    let _ = writeln!(o, "#[derive(Debug, Clone)]\nenum {sub_enum} {{");
    if dp.identity.is_some() {
        let _ = writeln!(o, "    Identity,");
    }
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let stream = callee_stream_type(&arm.callee);
        let held = if boxed(&arm.callee) { format!("Box<{stream}>") } else { stream };
        let _ = writeln!(o, "    {}({held}),", callee_variant(&arm.callee));
    }
    let _ = writeln!(o, "}}\n");
    let _ = writeln!(o, "impl Core {{");

    // --- step ---------------------------------------------------------------
    emit_step_sig(o, func, &split, true);
    if let Some(idp) = &dp.identity {
        let cond = params_on_state(func, &idp.condition);
        let cond = render_expr(&cond, &ctx, &[], registry, helpers);
        let _ = writeln!(o, "        if {cond} {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "            (*{out}) = {inp};");
        }
        let _ = writeln!(o, "            {}", step_return(func, true));
        let _ = writeln!(o, "        }}");
    }
    let _ = writeln!(o, "        match &mut sp.sub {{");
    if let Some(idp) = &dp.identity {
        // Unreachable after the condition check above, but the exhaustive
        // match must cover the variant; it is the same passthrough.
        let _ = writeln!(o, "            {sub_enum}::Identity => {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "                (*{out}) = {inp};");
        }
        let _ = writeln!(o, "            }}");
    }
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let _ = writeln!(o, "            {sub_enum}::{}(sub) => {{", callee_variant(&arm.callee));
        // Route callee output slots through the arm's OutSlot map: Forward(k)
        // lands in the dispatch func's output k, Discard drops the slot.
        if arm.out_map.len() == 1 {
            let streaming::OutSlot::Forward(k) = arm.out_map[0] else {
                panic!("single-output arm cannot discard its only slot");
            };
            let _ = writeln!(o, "                (*{}) = sub.update({bar_args})?;", outputs[k]);
        } else {
            let _ = writeln!(o, "                let subValue = sub.update({bar_args})?;");
            for (i, slot) in arm.out_map.iter().enumerate() {
                if let streaming::OutSlot::Forward(k) = slot {
                    let _ = writeln!(o, "                (*{}) = subValue.{i};", outputs[*k]);
                }
            }
        }
        let _ = writeln!(o, "            }}");
    }
    let _ = writeln!(o, "        }}");
    emit_step_end(o, func, true);
    let taped = registry.in_tape_set(&func.name.to_lowercase());
    if taped {
        emit_dispatch_step_tape_impl(o, func, dp, &split, &ctx, registry, helpers);
    }

    // The peek frame: the same routing, into each callee's PUBLIC `peek`. The
    // sub-handle is behind a `&`, which is the whole point — nothing here
    // commits, so the dispatch tier needs no copy of the handle it delegates to.
    //
    // The callee's peek tests the bar, so only a bar that reaches none is tested
    // here: LLVM does not merge two tests that are spelled apart.
    let ret_expr = open_value_tuple_names(func);
    let mut frame = String::from("        {\n            let sp = &self.state;\n");
    if let Some(idp) = &dp.identity {
        let cond = params_on_state(func, &idp.condition);
        let cond = render_expr(&cond, &ctx, &[], registry, helpers);
        let _ = writeln!(frame, "            if {cond} {{");
        frame.push_str(&finite_bar_check(func, "                "));
        for (out, inp) in &idp.pairs {
            let _ = writeln!(frame, "                {out} = {inp};");
        }
        let _ = writeln!(frame, "                return Ok({ret_expr});");
        let _ = writeln!(frame, "            }}");
    }
    let _ = writeln!(frame, "            match &sp.sub {{");
    // Inlined here, a large callee's peek makes every other type's peek save its registers.
    let peek_of = |callee: &str| {
        if boxed(callee) { format!("Self::peek_{}(sub, {bar_args})", common::snake_words(callee)) } else { format!("sub.peek({bar_args})") }
    };
    if let Some(idp) = &dp.identity {
        let mut ident = String::new();
        for (out, inp) in &idp.pairs {
            let _ = write!(ident, "{out} = {inp}; ");
        }
        let _ = writeln!(frame, "                {sub_enum}::Identity => {{");
        frame.push_str(&finite_bar_check(func, "                    "));
        let _ = writeln!(frame, "                    {}\n                }}", ident.trim_end());
    }
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let variant = callee_variant(&arm.callee);
        if arm.out_map.len() == 1 {
            let streaming::OutSlot::Forward(k) = arm.out_map[0] else {
                panic!("single-output arm cannot discard its only slot");
            };
            let _ = writeln!(
                frame,
                "                {sub_enum}::{variant}(sub) => {{ {} = {}?; }}",
                outputs[k],
                peek_of(&arm.callee)
            );
        } else {
            // The callee answers a tuple; the arm's OutSlot map says which
            // component lands where, and which the dispatch drops.
            let _ = writeln!(frame, "                {sub_enum}::{variant}(sub) => {{");
            let _ = writeln!(frame, "                    let subValue = {}?;", peek_of(&arm.callee));
            for (i, slot) in arm.out_map.iter().enumerate() {
                if let streaming::OutSlot::Forward(k) = slot {
                    let _ = writeln!(frame, "                    {} = subValue.{i};", outputs[*k]);
                }
            }
            let _ = writeln!(frame, "                }}");
        }
    }
    let _ = writeln!(frame, "            }}");
    let _ = writeln!(frame, "        }}");
    let dispatch_frame = Some(frame);

    // --- open bodies --------------------------------------------------------
    // One body emitter, three modes. The scalar open warms the handle and hands
    // back the last history bar's value; the two fills write the caller's arrays
    // over the whole history, the second of them anchored at the caller's startIdx —
    // the seam a composed caller fuses into (issue #192). MA is the Dispatch
    // tier and has no OpenImpl of its own, yet is the callee of most composed
    // sub-calls, so without that variant the fusion would reach almost none of
    // them. `open` itself is the public one-liner over `open_internal`, emitted
    // next to the body it wraps; the two fills are their own public surface.
    for mode in [OutMode::Scalar, OutMode::Fill, OutMode::FillInternal] {
        emit_open_sig(o, func, mode, enums);
        emit_open_validation_head(o, func, mode, enums);
        let _ = writeln!(o, "        let historyLen: usize = {}.len();", inputs[0]);
        // Ahead of the dispatch: an arm's discarded scratch outputs are sized
        // `historyLen`, so on an empty history the callee would reject them first.
        let _ = writeln!(
            o,
            "        if historyLen < {lb_call} + 1 {{\n            return Err(RetCode::InsufficientHistory);\n        }}"
        );
        if let Some(idp) = &dp.identity {
            // The identity path FIRST (batch order — it applies to every arm).
            let cond = render_expr(&idp.condition, &ctx, &[], registry, helpers);
            let _ = writeln!(o, "        if {cond} {{");
            // The identity arm produces its whole range in every mode — only the
            // fills go on to write the caller's arrays with it — so `fillLb` is
            // emitted unconditionally.
            let _ = writeln!(o, "            let fillLb: usize = {lb_call};");
            if mode != OutMode::Fill {
                // batch( startIdx, .. ) begins at max(startIdx, lookback); the
                // public entry points anchor at 0, so only the startIdx-carrying
                // variants clamp. The history check then has to be RE-MADE
                // against the clamped anchor: `historyLen - fillLb` is usize
                // here, so an anchor past the history underflows rather than
                // going negative.
                let _ = writeln!(o, "            let fillLb = if startIdx > fillLb {{ startIdx }} else {{ fillLb }};");
                let _ = writeln!(
                    o,
                    "            if historyLen < fillLb + 1 {{\n                return Err(RetCode::InsufficientHistory);\n            }}"
                );
            }
            if mode != OutMode::Scalar {
                if mode == OutMode::FillInternal {
                    let _ = writeln!(o, "            (*outBegIdx) = fillLb;");
                    let _ = writeln!(o, "            (*outNBElement) = historyLen - fillLb;");
                }
                let _ = writeln!(o, "            let mut fillIdx: usize = 0;");
                let _ = writeln!(o, "            while fillIdx < historyLen - fillLb {{");
                for (out, inp) in &idp.pairs {
                    let _ = writeln!(o, "                {out}[fillIdx] = {inp}[fillLb + fillIdx];");
                }
                let _ = writeln!(o, "                fillIdx += 1;");
                let _ = writeln!(o, "            }}");
            }
            let _ = writeln!(
                o,
                "            let state = {state} {{ {params_join}, sub: {sub_enum}::Identity, {} }};",
                idp.pairs
                    .iter()
                    .map(|(out, inp)| format!("cur_{out}: {inp}[historyLen - 1],"))
                    .collect::<Vec<_>>()
                    .join(" ")
            );
            match mode {
                OutMode::Core | OutMode::Frames | OutMode::SinkFrame | OutMode::FillFrame => {
                    unreachable!("dispatch tier is exempt from the merge")
                }
                OutMode::Scalar => {
                    let vals: Vec<String> = idp
                        .pairs
                        .iter()
                        .map(|(_, inp)| format!("{inp}[historyLen - 1]"))
                        .collect();
                    let value = if vals.len() == 1 {
                        vals[0].clone()
                    } else {
                        format!("({})", vals.join(", "))
                    };
                    let _ = writeln!(
                        o,
                        "            return Ok(({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: fillLb, count: historyLen - fillLb }} }}, {value}));"
                    );
                }
                OutMode::Fill => {
                    let _ = writeln!(
                        o,
                        "            return Ok(({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: fillLb, count: historyLen - fillLb }} }}, OutRange {{ beg_idx: fillLb, count: historyLen - fillLb }}));"
                    );
                }
                OutMode::FillInternal => {
                    let _ = writeln!(o, "            return Ok({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: *outBegIdx, count: *outNBElement }} }});");
                }
            }
            let _ = writeln!(o, "        }}");
        }
        // The scalar open carries the last history bar's value out of the match
        // alongside the sub-handle; the fills have already written theirs into
        // the caller's arrays.
        let binding = match mode {
            OutMode::Core | OutMode::Frames | OutMode::SinkFrame | OutMode::FillFrame => {
                unreachable!("dispatch tier is exempt from the merge")
            }
            OutMode::Scalar => "let (sub, value, subRange)",
            // Exactly one arm runs, so the callee's own `OutRange` IS this
            // call's — carry it out of the match rather than round-tripping it
            // through a pair of locals (#179 C15).
            OutMode::Fill => "let (sub, fillRange)",
            OutMode::FillInternal => "let sub",
        };
        let _ = writeln!(o, "        {binding} = match {} {{", dp.param);
        for arm in &dp.arms {
            let case = dispatch_case_label(&arm.label, enums);
            if arm.supported {
                let opts: Vec<String> = arm
                    .opt_args
                    .iter()
                    .map(|e| render_expr(e, &ctx, &[], registry, helpers))
                    .collect();
                match mode {
                    OutMode::Core | OutMode::Frames | OutMode::SinkFrame | OutMode::FillFrame => {
                        unreachable!("dispatch tier is exempt from the merge")
                    }
                    OutMode::Scalar => {
                        let opts = if opts.is_empty() {
                            String::new()
                        } else {
                            format!(", {}", opts.join(", "))
                        };
                        let _ = writeln!(o, "            {case} => {{");
                        let _ = writeln!(
                            o,
                            "                let (sub, subValue) = self.{}_open_internal({bar_args}, startIdx{opts})?;",
                            common::snake_words(&arm.callee)
                        );
                        // Select the forwarded callee slot(s) in dispatch output order
                        // (a multi-output callee's open value is a tuple; Discard slots
                        // are dropped).
                        let value_expr = if arm.out_map.len() == 1 {
                            "subValue".to_string()
                        } else {
                            let mut parts: Vec<String> = Vec::new();
                            for k in 0..outputs.len() {
                                let i = arm
                                    .out_map
                                    .iter()
                                    .position(|slot| matches!(slot, streaming::OutSlot::Forward(f) if *f == k))
                                    .expect("every dispatch output has a forwarded callee slot");
                                parts.push(format!("subValue.{i}"));
                            }
                            if parts.len() == 1 {
                                parts.remove(0)
                            } else {
                                format!("({})", parts.join(", "))
                            }
                        };
                        // The arm's handle already resolved the range; read it
                        // before `sub` moves into the enum. Scalar has no out-meta
                        // pair to read it from instead.
                        let _ = writeln!(o, "                let subRange = sub.out_range();");
                        let _ = writeln!(
                            o,
                            "                ({sub_enum}::{}({}), {value_expr}, subRange)",
                            callee_variant(&arm.callee),
                            moved(&arm.callee)
                        );
                        let _ = writeln!(o, "            }}");
                    }
                    OutMode::Fill | OutMode::FillInternal => {
                        let opts = if opts.is_empty() {
                            String::new()
                        } else {
                            format!("{}, ", opts.join(", "))
                        };
                        if mode == OutMode::Fill {
                            let _ = writeln!(o, "            {case} => {{");
                        } else {
                            let _ = writeln!(o, "            {case} => {sub_enum}::{}(", callee_variant(&arm.callee));
                        }
                        let callee = registry.def(&arm.callee);
                        let fill_outs: String = arm
                            .out_map
                            .iter()
                            .enumerate()
                            .map(|(i, slot)| match slot {
                                streaming::OutSlot::Forward(k) => outputs[*k].clone(),
                                streaming::OutSlot::Discard => {
                                    let zero = match callee.and_then(|d| d.outputs.get(i)).map(|x| &x.param_type) {
                                        Some(ParamType::Real) | None => "0.0_f64",
                                        Some(_) => "0_i32",
                                    };
                                    format!("&mut vec![{zero}; historyLen]")
                                }
                            })
                            .collect::<Vec<_>>()
                            .join(", ");
                        // FillInternal reaches the callee's composition seam, which
                        // still reports through out-parameters; Fill reaches its
                        // public entry point, whose `OutRange` is this call's.
                        if mode == OutMode::FillInternal {
                            let _ = writeln!(
                                o,
                                "                self.{}_open_and_fill_internal({bar_args}, startIdx, {opts}outBegIdx, outNBElement, {fill_outs})?{},",
                                common::snake_words(&arm.callee),
                                if boxed(&arm.callee) { ".into()" } else { "" }
                            );
                            let _ = writeln!(o, "            ),");
                        } else {
                            let _ = writeln!(
                                o,
                                "                let (sub, fillRange) = self.{}_open_and_fill({bar_args}, {opts}{fill_outs})?;",
                                common::snake_words(&arm.callee)
                            );
                            let _ = writeln!(
                                o,
                                "                ({sub_enum}::{}({}), fillRange)",
                                callee_variant(&arm.callee),
                                moved(&arm.callee)
                            );
                            let _ = writeln!(o, "            }}");
                        }
                    }
                }
            } else {
                let what = if arm.callee.is_empty() { "delegation" } else { arm.callee.as_str() };
                let _ = writeln!(o, "            /* no {what} stream */");
                let _ = writeln!(o, "            {case} => return Err(RetCode::BadParam),");
            }
        }
        let _ = writeln!(o, "            _ => return Err(RetCode::BadParam),");
        let _ = writeln!(o, "        }};");
        // The dispatch value is whatever the sub produced: `value` on the
        // scalar opener, the last filled slot on the filling ones.
        let cur_seed: String = func
            .outputs
            .iter()
            .map(|out| {
                let nm = &out.name;
                match mode {
                    OutMode::Scalar => format!("cur_{nm}: value,"),
                    OutMode::Fill => format!("cur_{nm}: {nm}[fillRange.count - 1],"),
                    _ => format!("cur_{nm}: {nm}[*outNBElement - 1],"),
                }
            })
            .collect::<Vec<_>>()
            .join(" ");
        let _ = writeln!(o, "        let state = {state} {{ {params_join}, sub, {cur_seed} }};");
        match mode {
            OutMode::Core | OutMode::Frames | OutMode::SinkFrame | OutMode::FillFrame => {
                unreachable!("dispatch tier is exempt from the merge")
            }
            OutMode::Scalar => {
                let _ = writeln!(o, "        Ok(({handle} {{ {cs_ctor}state, out: subRange }}, value))");
            }
            OutMode::Fill => {
                let _ = writeln!(o, "        Ok(({handle} {{ {cs_ctor}state, out: fillRange }}, fillRange))");
            }
            OutMode::FillInternal => {
                let _ = writeln!(o, "        Ok({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: *outBegIdx, count: *outNBElement }} }})");
            }
        }
        let _ = writeln!(o, "    }}\n");
        if mode == OutMode::Scalar {
            emit_open_wrapper(o, func, enums);
        }
    }
    let _ = writeln!(o, "}}\n");

    let at = o.len();
    emit_update_and_peek(o, func, &split, true, dispatch_frame.as_deref(), None);
    let bars = inputs.iter().map(|i| format!("{i}: f64")).collect::<Vec<_>>().join(", ");
    for arm in dp.arms.iter().filter(|a| a.supported && boxed(&a.callee)) {
        let value = if arm.out_map.len() == 1 { "f64".to_string() } else { format!("({})", vec!["f64"; arm.out_map.len()].join(", ")) };
        let _ = writeln!(
            o,
            "impl {handle} {{\n    #[inline(never)]\n    fn peek_{}(sub: &{}, {bars}) -> Result<{value}, RetCode> {{\n        sub.peek({bar_args})\n    }}\n}}\n",
            common::snake_words(&arm.callee),
            callee_stream_type(&arm.callee)
        );
    }
    let peek = at + o[at..].find("    pub fn peek(").expect("the dispatcher's peek");
    let first = finite_bar_check(func, "        ");
    let tested = peek + o[peek..].find(&first).expect("peek's bar test");
    o.replace_range(tested..tested + first.len(), "");
    if taped {
        emit_dispatch_tape_methods(o, func, dp, &split, &ctx, registry, helpers);
    }
    emit_trait_pin(o, func);
}

/// `(*outA) = sub.<call>;`, or the callee's tuple routed through the arm's
/// OutSlot map.
fn dispatch_tape_route(arm: &streaming::DispatchArm, outputs: &[String], call: &str, deref: bool, pad: &str) -> String {
    let out = |k: usize| if deref { format!("(*{})", outputs[k]) } else { outputs[k].clone() };
    let mut s = String::new();
    if arm.out_map.len() == 1 {
        let streaming::OutSlot::Forward(k) = arm.out_map[0] else {
            panic!("single-output arm cannot discard its only slot");
        };
        let _ = writeln!(s, "{pad}{} = sub.{call};", out(k));
    } else {
        let _ = writeln!(s, "{pad}let subValue = sub.{call};");
        for (i, slot) in arm.out_map.iter().enumerate() {
            if let streaming::OutSlot::Forward(k) = slot {
                let _ = writeln!(s, "{pad}{} = subValue.{i};", out(*k));
            }
        }
    }
    s
}

/// A dispatcher's committing tape step: route to the arm's `step_tape`, and
/// answer the identity path here, which is why the arms' tape frames drop theirs.
fn emit_dispatch_step_tape_impl(
    o: &mut String,
    func: &FuncDef,
    dp: &streaming::DispatchPlan,
    split: &StateSplit,
    ctx: &RustRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) {
    let t = tape_names(func);
    let sub_enum = sub_enum_name(func);
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let call = format!("step_tape({}, {})", tape_args(&t), t.input);
    emit_step_sig_as(o, func, split, "step_tape_impl", &format!(", {}", tape_params(&t)), false);
    if let Some(idp) = &dp.identity {
        let cond = render_expr(&params_on_state(func, &idp.condition), ctx, &[], registry, helpers);
        let _ = writeln!(o, "        if {cond} {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "            (*{out}) = {inp};");
        }
        let _ = writeln!(o, "            {}\n        }}", step_return(func, false));
    }
    let _ = writeln!(o, "        match &mut sp.sub {{");
    if let Some(idp) = &dp.identity {
        let _ = writeln!(o, "            {sub_enum}::Identity => {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "                (*{out}) = {inp};");
        }
        let _ = writeln!(o, "            }}");
    }
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let _ = writeln!(o, "            {sub_enum}::{}(sub) => {{", callee_variant(&arm.callee));
        o.push_str(&dispatch_tape_route(arm, &outputs, &call, true, "                "));
        let _ = writeln!(o, "            }}");
    }
    let _ = writeln!(o, "        }}");
    emit_step_end(o, func, false);
}

/// The dispatcher's `step_tape` / `peek_tape` / `tape_detach`.
fn emit_dispatch_tape_methods(
    o: &mut String,
    func: &FuncDef,
    dp: &streaming::DispatchPlan,
    split: &StateSplit,
    ctx: &RustRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) {
    let t = tape_names(func);
    let sn = snake(func);
    let bars = &t.input;
    let sub_enum = sub_enum_name(func);
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let out_decls = step_out_locals(func);
    let ret = open_value_tuple_names(func);
    let vt = value_type(func);
    let params = tape_params(&t);
    emit_tape_impl_head(o, func);

    let _ = writeln!(o, "    pub(crate) fn step_tape(&mut self, {params}, {bars}: f64) -> {vt} {{");
    let _ = writeln!(
        o,
        "        let {ret} = Core::{sn}_step_tape_impl({}, {}, {bars});",
        split.step_args(),
        tape_args(&t)
    );
    for out in &outputs {
        let _ = writeln!(o, "        {}.cur_{out} = {out};", split.scalars("self.state"));
    }
    o.push_str(&advance_out_count("        "));
    let _ = writeln!(o, "        {ret}\n    }}\n");

    let call = format!("peek_tape({}, {bars})?", tape_args(&t));
    let _ = writeln!(o, "    pub(crate) fn peek_tape(&self, {params}, {bars}: f64) -> Result<{vt}, RetCode> {{");
    o.push_str(&out_decls);
    let _ = writeln!(o, "        {{\n            let sp = &self.state;");
    if let Some(idp) = &dp.identity {
        let cond = render_expr(&params_on_state(func, &idp.condition), ctx, &[], registry, helpers);
        let _ = writeln!(o, "            if {cond} {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "                {out} = {inp};");
        }
        let _ = writeln!(o, "                return Ok({ret});\n            }}");
    }
    let _ = writeln!(o, "            match &sp.sub {{");
    if let Some(idp) = &dp.identity {
        let _ = writeln!(o, "                {sub_enum}::Identity => {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "                    {out} = {inp};");
        }
        let _ = writeln!(o, "                }}");
    }
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let _ = writeln!(o, "                {sub_enum}::{}(sub) => {{", callee_variant(&arm.callee));
        o.push_str(&dispatch_tape_route(arm, &outputs, &call, false, "                    "));
        let _ = writeln!(o, "                }}");
    }
    let _ = writeln!(o, "            }}\n        }}\n        Ok({ret})\n    }}\n");

    if registry.tape_event(&func.name.to_lowercase()) {
        let _ = writeln!(o, "    pub(crate) fn tape_event(&mut self, {params}) -> usize {{");
        let _ = writeln!(o, "        match &mut self.state.sub {{");
        let arms: Vec<_> = dp.arms.iter().filter(|a| a.supported).collect();
        for arm in arms.iter().filter(|a| registry.tape_event(&a.callee)) {
            let _ = writeln!(o, "            {sub_enum}::{}(sub) => sub.tape_event({}),", callee_variant(&arm.callee), tape_args(&t));
        }
        if dp.identity.is_some() || arms.iter().any(|a| !registry.tape_event(&a.callee)) {
            let _ = writeln!(o, "            _ => usize::MAX,");
        }
        let _ = writeln!(o, "        }}\n    }}\n");
    }

    let _ = writeln!(o, "    pub(crate) fn tape_detach(&mut self) -> usize {{");
    let _ = writeln!(o, "        match &mut self.state.sub {{");
    if dp.identity.is_some() {
        let _ = writeln!(o, "            {sub_enum}::Identity => 0,");
    }
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let _ = writeln!(o, "            {sub_enum}::{}(sub) => sub.tape_detach(),", callee_variant(&arm.callee));
    }
    let _ = writeln!(o, "        }}\n    }}\n}}\n");
}

const BANK_COUNTDOWN: &str = "bankEventCountdown";

// ---------------------------------------------------------------------------
// Period-bank tier (MAVP): a bank of sub-MA streams advanced in lockstep,
// selected per bar by the clamped variable period.
// ---------------------------------------------------------------------------

/// Emit the period-bank stream section: open builds `bank: Vec<MaStream>` (one
/// slot per period in `[min, max]`, all seeded at the SHARED max-period
/// lookback anchor), detaching each slot from its own copies of the prices in
/// favour of one shared tape (#445); update writes the bar into the tape,
/// advances every slot in lockstep and returns the slot the clamped per-bar
/// period selects; peek enters that one slot's `peek_tape` and advances nothing.
#[allow(clippy::too_many_lines)]
fn emit_period_bank(
    o: &mut String,
    func: &FuncDef,
    plan: &streaming::PeriodBankPlan,
    registry: &Registry,
    helpers: &HelperRegistry,
    enums: &HashMap<String, EnumDef>,
) {
    let _ = (registry, helpers);
    let handle = stream_type_name(func);
    let cs_ctor = cs_ctor_fields(func);
    let state = state_type_name(func);
    let callee = plan.callee.to_uppercase();
    let callee = callee.as_str();
    let callee_sn = common::snake_words(callee);
    let subty = callee_stream_type(callee);
    let min = plan.min_param.as_str();
    let max = plan.max_param.as_str();
    let price = plan.price_input.as_str();
    let period = plan.period_input.as_str();
    let out = plan.output.as_str();
    let params_join = func
        .optional_inputs
        .iter()
        .map(|p| p.name.clone())
        .collect::<Vec<_>>()
        .join(", ");

    // Callee opt args in the callee's signature order (from the plan; the
    // lookback binds the period slot to the MAX param — the shared anchor).
    let opts_of_with = |period_arg: &str, ty: &str| -> String {
        plan.callee_opts
            .iter()
            .map(|a| match a {
                streaming::PeriodBankArg::Period => period_arg.to_string(),
                streaming::PeriodBankArg::MAType => ty.to_string(),
            })
            .collect::<Vec<_>>()
            .join(", ")
    };
    let opts_of = |period_arg: &str| opts_of_with(period_arg, &plan.matype_param);
    let lb_args = opts_of(max);
    let open_opts = opts_of(&format!("{min} + (bankIdx as i32)"));

    // --- structs ------------------------------------------------------------
    emit_handle_struct(o, func);
    let mut state_fields: Vec<(String, String, String)> = func
        .optional_inputs
        .iter()
        .map(|p| {
            (
                p.name.clone(),
                opt_param_rust_type(&p.param_type).clone(),
                String::new(),
            )
        })
        .collect();
    state_fields.push(("bank".into(), format!("Vec<{subty}>"), String::new()));
    state_fields.push(("tapeMask".into(), "usize".into(), String::new()));
    state_fields.push(("tapePos".into(), "usize".into(), String::new()));
    state_fields.push(("tape".into(), "Vec<f64>".into(), String::new()));
    let event = registry.tape_event(&plan.callee);
    if event {
        state_fields.push((BANK_COUNTDOWN.into(), "usize".into(), String::new()));
    }
    let tape_init = if event { format!("tapeMask, tapePos, tape, {BANK_COUNTDOWN}: 0, ") } else { "tapeMask, tapePos, tape, ".to_string() };
    let bank_note = if registry.window_labels(&func.name.to_lowercase()).is_empty() {
        format!("One sub-{} stream per period in [{min}, {max}], advanced in lockstep.", callee.to_uppercase())
    } else {
        format!(
            "Empty in window mode; otherwise one sub-{} stream per period in [{min}, {max}], advanced in lockstep.",
            callee.to_uppercase()
        )
    };
    let split = StateSplit::of(func, &state_fields, &[]);
    let countdown_note = "Bank steps left before one lands on a `tape_event`; 0 is always safe.".to_string();
    emit_state_struct_decl(o, func, &state, &state_fields, &split, &[("bank", bank_note), (BANK_COUNTDOWN, countdown_note)]);

    let _ = writeln!(o, "impl Core {{");

    // --- step: the bar into the tape, then ALL slots; output the clamped-period slot
    // Infallible, as the slots' tape steps are, so it retains its own value.
    emit_step_sig(o, func, &split, false);
    let _ = writeln!(o, "        let mut cp: i32 = {period} as i32;");
    let _ = writeln!(o, "        if cp < sp.{min} {{");
    let _ = writeln!(o, "            cp = sp.{min};");
    let _ = writeln!(o, "        }} else if cp > sp.{max} {{");
    let _ = writeln!(o, "            cp = sp.{max};");
    let _ = writeln!(o, "        }}");
    let _ = writeln!(o, "        let slot: usize = (cp - sp.{min}) as usize;");
    let _ = writeln!(o, "        sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;");
    let _ = writeln!(o, "        sp.tape[sp.tapePos] = {price};");
    let _ = writeln!(o, "        let tapeBase: usize = sp.tapePos + sp.tapeMask + 1;");
    let _ = writeln!(o, "        for (bankIdx, sub) in sp.bank.iter_mut().enumerate() {{");
    let _ = writeln!(o, "            let subValue = sub.step_tape(&sp.tape, tapeBase, sp.tapeMask, {price});");
    let _ = writeln!(o, "            if bankIdx == slot {{");
    let _ = writeln!(o, "                (*{out}) = subValue;");
    let _ = writeln!(o, "            }}");
    let _ = writeln!(o, "        }}");
    if event {
        let _ = writeln!(
            o,
            "        if sp.{BANK_COUNTDOWN} == 0 {{\n            sp.{BANK_COUNTDOWN} = Core::{}_bank_event(&mut sp.bank, &sp.tape, tapeBase + 1, sp.tapeMask);\n        }} else {{\n            sp.{BANK_COUNTDOWN} -= 1;\n        }}",
            snake(func)
        );
    }
    let _ = writeln!(o, "        sp.cur_{out} = (*{out});");
    emit_step_end(o, func, false);
    if event {
        let _ = writeln!(
            o,
            "    #[cold]\n    #[inline(never)]\n    fn {}_bank_event(bank: &mut [{subty}], tape: &[f64], tapeBase: usize, tapeMask: usize) -> usize {{",
            snake(func)
        );
        let _ = writeln!(o, "        let mut next = usize::MAX;\n        for sub in bank.iter_mut() {{");
        let _ = writeln!(o, "            let n = sub.tape_event(tape, tapeBase, tapeMask);\n            if n < next {{\n                next = n;\n            }}");
        let _ = writeln!(o, "        }}\n        next\n    }}\n");
    }

    // --- tape open: sized by the deepest lag any slot reads -----------------
    // Strictly above `reach`: at size == reach the deepest read lands on the
    // current bar's slot and returns the wrong bar with no other symptom.
    let _ = writeln!(o, "    fn {}_tape_open({price}: &[f64], reach: usize) -> (Vec<f64>, usize, usize) {{", snake(func));
    let _ = writeln!(o, "        let historyLen: usize = {price}.len();");
    let _ = writeln!(o, "        let mut size: usize = 1;");
    let _ = writeln!(o, "        while size <= reach {{\n            size <<= 1;\n        }}");
    let _ = writeln!(o, "        let tapeMask: usize = size - 1;");
    let _ = writeln!(o, "        let mut tape: Vec<f64> = vec![0.0_f64; size];");
    let _ = writeln!(o, "        for b in historyLen.saturating_sub(size)..historyLen {{");
    let _ = writeln!(o, "            tape[b & tapeMask] = {price}[b];");
    let _ = writeln!(o, "        }}");
    let _ = writeln!(o, "        (tape, tapeMask, (historyLen - 1) & tapeMask)");
    let _ = writeln!(o, "    }}\n");

    // MATypes whose value is the callee's batch over the tape tail keep no
    // bank: see streaming::window_evaluable.
    let window_labels = registry.window_labels(&func.name.to_lowercase());
    let windowed = !window_labels.is_empty();
    let fn_sn = snake(func);
    let matype = plan.matype_param.as_str();
    let clamp_to = |o: &mut String, pad: &str, var: &str, x: &str, h: &str| {
        let _ = writeln!(o, "{pad}let mut {var}: i32 = {x} as i32;");
        let _ = writeln!(o, "{pad}if {var} < {h}{min} {{\n{pad}    {var} = {h}{min};\n{pad}}} else if {var} > {h}{max} {{\n{pad}    {var} = {h}{max};\n{pad}}}");
    };
    if windowed {
        let mode = if window_labels.iter().any(|l| l == "*") {
            "true".to_string()
        } else {
            let arms: Vec<String> = window_labels.iter().map(|l| dispatch_case_label(l, enums)).collect();
            format!("matches!(t, {})", arms.join(" | "))
        };
        let _ = writeln!(o, "    fn {fn_sn}_window_mode(t: MAType) -> bool {{\n        {mode}\n    }}\n");

        // The window is the `lb` committed bars before the incoming one, read
        // from the tape, then that bar: the same values, in the same order, as
        // the batch reads for it. A fresh `Core` equals the opener's because a
        // window-evaluable arm reads no setting.
        let _ = writeln!(
            o,
            "    fn {fn_sn}_eval_window(sp: &{state}, {price}: f64, cp: i32) -> Result<f64, RetCode> {{"
        );
        let _ = writeln!(o, "        let core = Core::new();");
        let _ = writeln!(
            o,
            "        let lb: usize = core.{callee_sn}_lookback({})?;",
            opts_of_with("cp", &format!("sp.{matype}"))
        );
        let _ = writeln!(o, "        let mut small = [0.0_f64; 32];");
        let _ = writeln!(o, "        let mut heap: Vec<f64>;");
        let _ = writeln!(o, "        let win: &mut [f64] = if lb < 32 {{\n            &mut small[..=lb]\n        }} else {{\n            heap = vec![0.0_f64; lb + 1];\n            &mut heap\n        }};");
        let _ = writeln!(o, "        for (i, w) in win[..lb].iter_mut().enumerate() {{");
        let _ = writeln!(o, "            *w = sp.tape[(sp.tapePos + sp.tapeMask + 2 - lb + i) & sp.tapeMask];");
        let _ = writeln!(o, "        }}");
        let _ = writeln!(o, "        win[lb] = {price};");
        let _ = writeln!(o, "        let mut out1 = [0.0_f64; 1];");
        let _ = writeln!(
            o,
            "        core.{callee_sn}(lb, lb, win, {}, &mut out1)?;",
            opts_of_with("cp", &format!("sp.{matype}"))
        );
        let _ = writeln!(o, "        Ok(out1[0])");
        let _ = writeln!(o, "    }}\n");

        // Apart from the bank step, which stays infallible. The tape takes the
        // bar only once the value exists: a failure changes nothing.
        let _ = writeln!(
            o,
            "    fn {fn_sn}_update_window(sp: &mut {state}, {price}: f64, {period}: f64) -> Result<f64, RetCode> {{"
        );
        clamp_to(o, "        ", "cp", period, "sp.");
        let _ = writeln!(o, "        let v = Core::{fn_sn}_eval_window(sp, {price}, cp)?;");
        let _ = writeln!(o, "        sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;");
        let _ = writeln!(o, "        sp.tape[sp.tapePos] = {price};");
        let _ = writeln!(o, "        sp.cur_{out} = v;");
        let _ = writeln!(o, "        Ok(v)");
        let _ = writeln!(o, "    }}\n");
    }
    // A window-mode open starts from Lookback(max) like the bank does, so every
    // selected period's window must fit inside it; a band where one does not
    // falls back to the bank.
    let window_gate = |o: &mut String| {
        let _ = writeln!(o, "        let mut window: bool = Core::{fn_sn}_window_mode({matype});");
        let _ = writeln!(o, "        if ({max} - {min} + 1) < {} {{\n            window = false;\n        }}", crate::streaming::WINDOW_MIN_BAND);
        let _ = writeln!(o, "        if window {{");
        let _ = writeln!(o, "            for bankIdx in 0..nBank {{");
        let _ = writeln!(
            o,
            "                if self.{callee_sn}_lookback({open_opts})? > lookbackTotal {{\n                    window = false;\n                    break;\n                }}"
        );
        let _ = writeln!(o, "            }}");
        let _ = writeln!(o, "        }}");
    };
    // Every slot opened, then detached from its own history before the next
    // opens, so the peak is one slot's buffers.
    let open_bank = |o: &mut String, hist: &str, anchor: &str| {
        let _ = writeln!(o, "        let mut bank: Vec<{subty}> = Vec::with_capacity(nBank);");
        let _ = writeln!(o, "        let mut scratch: Vec<f64> = Vec::with_capacity(nBank);");
        let _ = writeln!(o, "        let mut reach: usize = 0;");
        let _ = writeln!(o, "        for bankIdx in 0..nBank {{");
        let _ = writeln!(
            o,
            "            let (mut sub, subValue) = self.{callee_sn}_open_internal({hist}, {anchor}, {open_opts})?;"
        );
        let _ = writeln!(o, "            let slotReach = sub.tape_detach();");
        let _ = writeln!(o, "            if slotReach > reach {{\n                reach = slotReach;\n            }}");
        let _ = writeln!(o, "            bank.push(sub);");
        let _ = writeln!(o, "            scratch.push(subValue);");
        let _ = writeln!(o, "        }}");
        let _ = writeln!(o, "        let (tape, tapeMask, tapePos) = Core::{}_tape_open({hist}, reach);", snake(func));
    };

    // The peek frame: only the SELECTED slot is peeked. The other slots' next
    // values are not this bar's output and peeking is non-committing per
    // handle, so advancing them would be work thrown away — which is why the
    // step advances all of them and the frame does not.
    let mut bank_frame = String::from("        {\n            let sp = &self.state;\n");
    let _ = writeln!(bank_frame, "            let mut cp: i32 = {period} as i32;");
    let _ = writeln!(bank_frame, "            if cp < sp.{min} {{");
    let _ = writeln!(bank_frame, "                cp = sp.{min};");
    let _ = writeln!(bank_frame, "            }} else if cp > sp.{max} {{");
    let _ = writeln!(bank_frame, "                cp = sp.{max};");
    let _ = writeln!(bank_frame, "            }}");
    if windowed {
        let _ = writeln!(bank_frame, "            if sp.bank.is_empty() {{\n                return Core::{fn_sn}_eval_window(sp, {price}, cp);\n            }}");
    }
    let _ = writeln!(bank_frame, "            let slot: usize = (cp - sp.{min}) as usize;");
    let _ = writeln!(bank_frame, "            let tapeBase: usize = ((sp.tapePos + 1) & sp.tapeMask) + sp.tapeMask + 1;");
    let _ = writeln!(bank_frame, "            {out} = sp.bank[slot].peek_tape(&sp.tape, tapeBase, sp.tapeMask, {price})?;");
    let _ = writeln!(bank_frame, "        }}");

    // --- open_internal ------------------------------------------------------
    emit_open_sig(o, func, OutMode::Scalar, enums);
    emit_open_validation_head(o, func, OutMode::Scalar, enums);
    let _ = writeln!(o, "        // An inverted [min, max] period window is invalid (batch rejects).");
    let _ = writeln!(o, "        if {min} > {max} {{\n            return Err(RetCode::BadParam);\n        }}");
    let _ = writeln!(o, "        let historyLen: usize = {price}.len();");
    let _ = writeln!(
        o,
        "        // Seed EVERY sub-MA at the SHARED max-period lookback, exactly as the\n        // batch does: it clamps startIdx up to lookback(maxPeriod) and calls the\n        // callee with that same start for every period. Seeding each sub at its\n        // OWN (smaller) lookback would seed the recurrence from a different bar\n        // and diverge for every period < maxPeriod (order-1 for recursive MAs,\n        // running-sum residue for stable ones)."
    );
    let _ = writeln!(o, "        let lookbackTotal: usize = self.{}_lookback({lb_args})?;", common::snake_words(callee));
    let _ = writeln!(
        o,
        "        let subStart: usize = if startIdx < lookbackTotal {{ lookbackTotal }} else {{ startIdx }};"
    );
    // The bank is opened at `subStart`, so the history has to reach it. These
    // are usize, so without this the count below underflows rather than going
    // negative — a panic in debug, a nonsense count in release.
    let _ = writeln!(
        o,
        "        if historyLen < subStart + 1 {{\n            return Err(RetCode::InsufficientHistory);\n        }}"
    );
    let _ = writeln!(o, "        let nBank: usize = ({max} - {min} + 1) as usize;");
    if windowed {
        window_gate(o);
        let _ = writeln!(o, "        if window {{");
        let _ = writeln!(o, "            let (tape, tapeMask, tapePos) = Core::{fn_sn}_tape_open({price}, lookbackTotal);");
        clamp_to(o, "            ", "cp", &format!("{period}[historyLen - 1]"), "");
        let _ = writeln!(o, "            let mut out1 = [0.0_f64; 1];");
        let _ = writeln!(
            o,
            "            self.{callee_sn}(historyLen - 1, historyLen - 1, {price}, {}, &mut out1)?;",
            opts_of("cp")
        );
        let _ = writeln!(o, "            let state = {state} {{ {params_join}, bank: Vec::new(), {tape_init}cur_{out}: out1[0] }};");
        let _ = writeln!(
            o,
            "            return Ok(({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: subStart, count: historyLen - subStart }} }}, out1[0]));"
        );
        let _ = writeln!(o, "        }}");
    }
    open_bank(o, price, "subStart");
    let _ = writeln!(o, "        let mut cp: i32 = {period}[historyLen - 1] as i32;");
    let _ = writeln!(o, "        if cp < {min} {{\n            cp = {min};\n        }} else if cp > {max} {{\n            cp = {max};\n        }}");
    let _ = writeln!(o, "        let lastValue_{out}: f64 = scratch[(cp - {min}) as usize];");
    let _ = writeln!(o, "        let state = {state} {{ {params_join}, bank, {tape_init}cur_{out}: lastValue_{out} }};");
    let _ = writeln!(
        o,
        "        Ok(({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: subStart, count: historyLen - subStart }} }}, lastValue_{out}))"
    );
    let _ = writeln!(o, "    }}\n");

    emit_open_wrapper(o, func, enums);

    // --- open_and_fill ------------------------------------------------------
    // No per-bar output array exists to un-discard (the bank yields one
    // selected scalar per bar), so fill genuinely re-runs history: seed the
    // bank on the first-output-bar prefix, emit that bar, then REPLAY updates
    // over the remaining history selecting the clamped-period slot per bar.
    emit_open_sig(o, func, OutMode::Fill, enums);
    emit_open_validation_head(o, func, OutMode::Fill, enums);
    let _ = writeln!(o, "        // An inverted [min, max] period window is invalid (batch rejects).");
    let _ = writeln!(o, "        if {min} > {max} {{\n            return Err(RetCode::BadParam);\n        }}");
    let _ = writeln!(o, "        let historyLen: usize = {price}.len();");
    let _ = writeln!(o, "        let lookbackTotal: usize = self.{}_lookback({lb_args})?;", common::snake_words(callee));
    let _ = writeln!(
        o,
        "        if historyLen < lookbackTotal + 1 {{\n            return Err(RetCode::InsufficientHistory);\n        }}"
    );
    let _ = writeln!(o, "        let nBank: usize = ({max} - {min} + 1) as usize;");
    if windowed {
        // One batch call per run of equal clamped periods; nothing to replay.
        window_gate(o);
        let _ = writeln!(o, "        if window {{");
        let _ = writeln!(o, "            let mut t: usize = lookbackTotal;");
        let _ = writeln!(o, "            while t < historyLen {{");
        clamp_to(o, "                ", "cp", &format!("{period}[t]"), "");
        let _ = writeln!(o, "                let mut t1: usize = t;");
        let _ = writeln!(o, "                while t1 + 1 < historyLen {{");
        clamp_to(o, "                    ", "cp2", &format!("{period}[t1 + 1]"), "");
        let _ = writeln!(o, "                    if cp2 != cp {{\n                        break;\n                    }}");
        let _ = writeln!(o, "                    t1 += 1;");
        let _ = writeln!(o, "                }}");
        let _ = writeln!(
            o,
            "                self.{callee_sn}(t, t1, {price}, {}, &mut {out}[t - lookbackTotal..=t1 - lookbackTotal])?;",
            opts_of("cp")
        );
        let _ = writeln!(o, "                t = t1 + 1;");
        let _ = writeln!(o, "            }}");
        let _ = writeln!(o, "            let (tape, tapeMask, tapePos) = Core::{fn_sn}_tape_open({price}, lookbackTotal);");
        let _ = writeln!(o, "            let state = {state} {{ {params_join}, bank: Vec::new(), {tape_init}cur_{out}: {out}[historyLen - 1 - lookbackTotal] }};");
        let _ = writeln!(
            o,
            "            return Ok(({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: lookbackTotal, count: historyLen - lookbackTotal }} }}, OutRange {{ beg_idx: lookbackTotal, count: historyLen - lookbackTotal }}));"
        );
        let _ = writeln!(o, "        }}");
    }
    let _ = writeln!(o, "        // Seed each sub-MA at the first output bar (lookbackTotal), NOT the last.");
    open_bank(o, &format!("&{price}[..lookbackTotal + 1]"), "lookbackTotal");
    let _ = writeln!(o, "        // First output bar (lookbackTotal), then replay the remaining history.");
    let _ = writeln!(o, "        let mut cp: i32 = {period}[lookbackTotal] as i32;");
    let _ = writeln!(o, "        if cp < {min} {{\n            cp = {min};\n        }} else if cp > {max} {{\n            cp = {max};\n        }}");
    let _ = writeln!(o, "        {out}[0] = scratch[(cp - {min}) as usize];");
    let _ = writeln!(o, "        let mut state = {state} {{ {params_join}, bank, {tape_init}cur_{out}: {out}[0] }};");
    let _ = writeln!(o, "        let mut t: usize = lookbackTotal + 1;");
    let _ = writeln!(o, "        while t < historyLen {{");
    let _ = writeln!(o, "            {out}[t - lookbackTotal] = Core::{}_step_impl(&mut state, {price}[t], {period}[t]);", snake(func));
    let _ = writeln!(o, "            t += 1;");
    let _ = writeln!(o, "        }}");
    let _ = writeln!(
        o,
        "        Ok(({handle} {{ {cs_ctor}state, out: OutRange {{ beg_idx: lookbackTotal, count: historyLen - lookbackTotal }} }}, OutRange {{ beg_idx: lookbackTotal, count: historyLen - lookbackTotal }}))"
    );
    let _ = writeln!(o, "    }}\n");
    let _ = writeln!(o, "}}\n");

    let window_branch = windowed.then(|| {
        let args = streaming::input_array_names(func).join(", ");
        format!(
            "        if self.state.bank.is_empty() {{\n            let {out} = Core::{fn_sn}_update_window(&mut self.state, {args})?;\n{}            return Ok({out});\n        }}\n",
            advance_out_count("            ")
        )
    });
    emit_update_and_peek(o, func, &split, false, Some(&bank_frame), window_branch.as_deref());
    emit_trait_pin(o, func);
}

// ---------------------------------------------------------------------------
// Composed tier (STOCH class): producer transition + pipeline of owned public
// sub-handles, mirroring c_stream.rs's emit_composed with the Rust
// simplifications the design blesses: RAII replaces every cleanup ladder and
// series-free replay, and the peek frame drives each sub-stream's own public
// `peek` rather than committing anything.
// ---------------------------------------------------------------------------

/// Composed producer name map: identical to [`RustStreamNames`] except the
/// intermediate series' "output" write lands in a `cur_<series>` scalar.
struct RustComposedNames {
    series: String,
}

impl streaming::NameMap for RustComposedNames {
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
            Expr::PointerDeref(name.to_string())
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

/// A composed frame's delay-line locals.
fn emit_lag_step_decls(o: &mut String, pad: &str, cp: &streaming::ComposedPlan, commit: bool) {
    let (reals, ints) = streaming::lag_step_locals(cp, commit);
    for name in &reals {
        let _ = writeln!(o, "{pad}let mut {name}: f64 = 0.0_f64;");
    }
    for name in &ints {
        let _ = writeln!(o, "{pad}let mut {name}: usize = 0;");
    }
}

/// Step render context for the composed step: the producer's sp-aliased ctx
/// (or the plan ctx when loopless) extended with the `cur_*` scalars, the
/// bar-input scalars, map temps, and the delay-line fields.
fn composed_step_ctx(
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    typing: &Typing,
    cur_scalars: &[String],
) -> RustRenderCtx {
    let mut ctx = if let Some(model) = &cp.producer {
        build_step_ctx(func, &[model], typing)
    } else {
        let mut c = typing.ctx.clone();
        c.stream_step = true;
        for p in &func.optional_inputs {
            if p.param_type == ParamType::Real {
                c.real_vars.insert(format!("sp.{}", p.name));
            }
        }
        for bar in streaming::input_array_names(func) {
            c.real_vars.insert(bar);
        }
        c
    };
    for name in cur_scalars {
        // An integer output's `cur_` scalar is i32, so it must NOT join the
        // real set: that set is what decides an untyped-integer initializer
        // gets an `as f64` suffix, which on an i32 target is E0308.
        if !out_is_int(func, name) {
            ctx.real_vars.insert(format!("cur_{name}"));
        }
    }
    let state = cp.map_state.iter().map(|st| (&st.name, &st.ty));
    for (name, ty) in cp.map_temps.iter().map(|(n, t)| (n, t)).chain(state) {
        match ty {
            VarType::Real => {
                ctx.real_vars.insert(name.clone());
            }
            VarType::Integer | VarType::Index => {
                ctx.index_vars.insert(name.clone());
            }
            _ => {}
        }
    }
    for (k, line) in cp.lines.iter().enumerate() {
        use streaming::{lag_line_field, LineField};
        let buf = format!("sp.{}", lag_line_field(k, LineField::Buf));
        ctx.vec_vars.insert(buf.clone());
        ctx.real_array_vars.insert(buf);
        ctx.index_vars.insert(format!("sp.{}", lag_line_field(k, LineField::Pos)));
        ctx.index_vars.insert(format!("sp.{}", lag_line_field(k, LineField::Cap)));
        ctx.index_vars.insert(streaming::lag_cap_local(k));
        ctx.index_vars.insert(streaming::lag_pos_local(k));
        let (p, c) = streaming::lag_hoist_locals(k);
        ctx.index_vars.insert(p);
        ctx.index_vars.insert(c);
        for j in 0..line.taps.len() {
            ctx.index_vars.insert(format!("sp.{}", lag_line_field(k, LineField::Back(j))));
        }
    }
    ctx.real_vars.extend(streaming::lag_fma_reals(cp));
    ctx
}

/// The composed StepImpl: producer transition (writing `cur_<series>`),
/// then the batch-tail pipeline through the owned sub handles, combine maps
/// per bar, delay-line pushes, and the output writes.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_composed_step(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    typing: &Typing,
    split: &StateSplit,
    outputs: &[String],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    frame: bool,
) -> Option<String> {
    // In a frame the body is a block inside `peek`, one level deeper, and the
    // producer's own declarations come from the frame builder instead.
    let indent = if frame { 12 } else { 8 };
    let pad = " ".repeat(indent);
    let mut sink = String::new();
    let o: &mut String = if frame { &mut sink } else { o };
    if !frame {
        // A `Result` comes back through memory; inlined into its caller, the
        // values stay in registers.
        let _ = writeln!(o, "    #[inline]");
        emit_step_sig(o, func, split, true);
        let producer_temps = cp.producer.iter().flat_map(|m| &m.temps);
        split.assert_unshadowed(
            func,
            producer_temps
                .chain(&cp.map_temps)
                .map(|(n, _)| n)
                .chain(cp.map_state.iter().map(|st| &st.name)),
        );
    }
    let cur_scalars = cp.cur_scalars();
    let ctx = composed_step_ctx(func, cp, typing, &cur_scalars);

    if let Some(model) = &cp.producer {
        if !frame {
            for (name, ty) in &model.temps {
                let (rty, default) = field_type_and_default(typing, name, ty, false);
                o.push_str(&decl_line(&pad, name, &rty, default.as_ref()));
            }
        }
    }
    for (name, ty) in &cp.map_temps {
        let (rty, default) = field_type_and_default(typing, name, ty, false);
        o.push_str(&decl_line(&pad, name, &rty, default.as_ref()));
    }
    for name in &cur_scalars {
        let (ty, zero) = if out_is_int(func, name) { ("i32", "0_i32") } else { ("f64", "0.0_f64") };
        let _ = writeln!(o, "{pad}let mut cur_{name}: {ty} = {zero};");
    }
    emit_lag_step_decls(o, &pad, cp, !frame);

    let output_names: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();
    let var_inits: HashMap<String, &Expr> = HashMap::new();

    if let Some(model) = &cp.producer {
        let names = RustComposedNames {
            series: cp.series.clone().expect("producer plan carries a series"),
        };
        if frame {
            o.push_str(&peek_frame_arm(
                func, model, &names, typing, &ctx, enums, registry, helpers, counter, indent, EventFrame::Whole,
            )?);
        } else {
            let transition = streaming::build_transition(model, &names)
                .unwrap_or_else(|e| panic!("streaming transition: {e}"));
            let transition = respell(func, &transition, &ctx, helpers, false);
            let mut body = String::new();
            for st in &transition {
                body.push_str(&render_statement(
                    st, indent, &ctx, &[], &var_inits, &output_names, &opt_real_params, enums,
                    registry, helpers, counter,
                ));
            }
            let step_settings = crate::candle_settings::detect_candle_settings(&model.steady_stmts);
            if !step_settings.is_empty() {
                // A step's settings come from its own parameters, never a `Core`
                // receiver it no longer has (issue #274).
                o.push_str(&crate::candle_settings::emit_rust_unpacking_from(
                    &step_settings,
                    indent,
                    &|s| cs_binding(s),
                ));
            }
            o.push_str(&body);
        }
    }

    // Pipeline: the batch tail, one scalar per bar through the sub handles.
    let verb = if frame { "peek" } else { "update" };
    let tuple_verb = if frame { "peek" } else { "update_sub" };
    let _ = writeln!(o, "\n{pad}// Pipeline the new bar through the sub-streams (batch tail order).");
    let lag_names = RustComposedNames { series: cp.series.clone().unwrap_or_default() };
    let render_all = |o: &mut String, stmts: &[Statement]| {
        for st in &respell(func, stmts, &ctx, helpers, false) {
            o.push_str(&render_statement(
                st, indent, &ctx, &[], &var_inits, &output_names, &opt_real_params, enums,
                registry, helpers, counter,
            ));
        }
    };
    render_all(o, &streaming::lag_snapshots(cp, None, !frame));
    // Loaded after the sub-calls, so nothing holds it across them.
    let mut state_loaded = false;
    for (si, step) in cp.steps.iter().enumerate() {
        match step {
            streaming::UpdateStep::Sub { sub_idx } => {
                let sub = &cp.subs[*sub_idx];
                let (loads, args) = streaming::lower_sub_sources(cp, *sub_idx, &lag_names);
                render_all(o, &loads);
                let arg_str = args.join(", ");
                if sub.dsts.len() == 1 {
                    let d = &sub.dsts[0];
                    let _ = writeln!(o, "{pad}cur_{d} = sp.sub{sub_idx}.{verb}({arg_str})?;");
                } else {
                    let _ = writeln!(o, "{pad}{{");
                    let _ = writeln!(o, "{pad}    let _sub_out = sp.sub{sub_idx}.{tuple_verb}({arg_str})?;");
                    for (k, d) in sub.dsts.iter().enumerate() {
                        let _ = writeln!(o, "{pad}    cur_{d} = _sub_out.{k};");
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
                        let (rty, _) = field_type_and_default(typing, &st.name, &st.ty, false);
                        let mutable = if st.carried { "mut " } else { "" };
                        let _ = writeln!(o, "{pad}let {mutable}{0}: {rty} = sp.{0};", st.name);
                    }
                }
                let _ = writeln!(o, "{pad}// Combine map (batch tail, per bar).");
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
    for out in outputs {
        let _ = writeln!(o, "{pad}(*{out}) = {};", cp.output_storage(out));
    }
    if frame {
        return Some(sink);
    }
    emit_step_end(o, func, true);
    None
}

/// Anchor rendering for a sub-open's startIdx: `max(0, a - b)`-form anchors
/// render as `saturating_sub` (a negative C anchor is clamped to the callee's
/// lookback either way — saturation to 0 lands below the lookback and clamps
/// identically), everything else casts through usize.
fn render_anchor(
    e: &Expr,
    ctx: &RustRenderCtx,
    opt_real_params: &[String],
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    if let Expr::BinOp(a, crate::ir::BinOp::Sub, b) = e {
        let ra = render_expr(a, ctx, opt_real_params, registry, helpers);
        let rb = render_expr(b, ctx, opt_real_params, registry, helpers);
        return format!("(({ra}) as usize).saturating_sub(({rb}) as usize)");
    }
    if let Expr::Neg(b) = e {
        let rb = render_expr(b, ctx, opt_real_params, registry, helpers);
        return format!("0usize.saturating_sub(({rb}) as usize)");
    }
    if matches!(e, Expr::IntLiteral(n) if *n < 0) {
        return "0usize".to_string();
    }
    let r = render_expr(e, ctx, opt_real_params, registry, helpers);
    format!("(({r}) as usize)")
}

/// The transcribed (region, tail) for the composed open: output arrays renamed
/// to their `sc_` scratch Vecs, early returns mapped to the `Result` shape,
/// final tail return dropped. No out-meta rewrite (the open declares real
/// `&mut usize` bindings named `outBegIdx`/`outNBElement`, so batch text
/// renders verbatim) and no malloc null-check blocks (`vec!` aborts on OOM).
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
                    Some(Expr::Var(v)) => Some(Expr::Var(map_return_code(&v))),
                    other => panic!("composed open: unexpected return shape {other:?}"),
                };
                Some(Statement::Return { value: mapped })
            }
            other => Some(other),
        }
    };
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

/// Composed Open (Scalar = `open_internal`, Fill = `open_and_fill`):
/// scratch `sc_` output Vecs + verbatim transcription of the batch body with
/// sub-streams opened at the exact consumption points, then capture.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_composed_open(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    typing: &Typing,
    split: &StateSplit,
    outputs: &[String],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    // The composed fill/scratch path hardcodes f64 Vecs (mirrors C's assert).
    let handle = stream_type_name(func);
    let cs_ctor = cs_ctor_fields(func);
    let sn = snake(func);
    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();

    emit_open_sig(o, func, OutMode::Core, enums);
    emit_open_validation_head(o, func, OutMode::Core, enums);
    emit_open_inits(o, func, outputs, typing, registry, helpers, true);
    if let Some(arm) = &cp.arm {
        emit_open_streamed_arm(o, func, arm, typing, &opt_real_params, registry, helpers);
    }
    // The core already receives real `&mut usize` out-meta under the batch
    // names, so the transcribed tail (deref writes AND sub-call pass-through
    // args) renders exactly like the proven batch text with no shim.

    // At stride 1 the caller's slice is already the destination the transcribed
    // tail writes, so the scratch borrows it instead of owning a `historyLen`
    // Vec that is copied back and dropped (issue #205). C assigns a pointer and
    // Java a reference; Rust needs the scratch to become a `&mut [f64]` that is
    // conditionally the caller's slice or a locally-owned buffer, which is why
    // the owned Vec stays declared (empty, unallocated) in the aliased arm.
    let alias_fill = cp.fill_scratch_may_alias_output(outputs);
    for out in outputs {
        let (ty, zero) = if out_is_int(func, out) { ("i32", "0_i32") } else { ("f64", "0.0_f64") };
        if alias_fill {
            let _ = writeln!(
                o,
                "        let mut owned_sc_{out}: Vec<{ty}> =\n            if outStride == 1 {{ Vec::new() }} else {{ vec![{zero}; historyLen] }};"
            );
            let _ = writeln!(
                o,
                "        let sc_{out}: &mut [{ty}] =\n            if outStride == 1 {{ &mut *{out} }} else {{ &mut owned_sc_{out} }};"
            );
        } else {
            let _ = writeln!(
                o,
                "        let mut sc_{out}: Vec<{ty}> = vec![{zero}; historyLen];"
            );
        }
    }

    for (ty, name, init) in rust_lag_open_locals(cp) {
        let _ = writeln!(o, "        let mut {name}: {ty} = {init};");
    }

    // Sub-open inserts, keyed to combined region++tail indices.
    let (region_stmts, tail_stmts) = build_composed_open_bodies(cp, outputs);
    let region_len = region_stmts.len();
    let lag = RustLagOpen { cp, outputs, typing, opt_real_params: &opt_real_params, registry, helpers };
    let mut inserts: Vec<(usize, u8, String)> = streaming::lag_inserts(cp, region_len, &|t, a| lag.emit(t, a, 8));
    // Combined-body indices whose statement a fused sub-open replaced.
    let mut replaced: HashSet<usize> = HashSet::new();
    for (si, sub) in cp.subs.iter().enumerate() {
        let mut t = String::new();
        let callee = common::snake_words(&sub.callee);
        let anchor = render_anchor(&sub.s_arg, &typing.ctx, &opt_real_params, registry, helpers);
        let e_arg = render_expr(
            &streaming::rewrite_expr(&sub.e_arg, &|e| match e {
                Expr::Var(v) if outputs.contains(&v) => Expr::Var(format!("sc_{v}")),
                other => other,
            }),
            &typing.ctx,
            &opt_real_params,
            registry,
            helpers,
        );
        let srcs: Vec<String> = sub
            .srcs
            .iter()
            .map(|src| {
                let name = if outputs.contains(src) {
                    format!("sc_{src}")
                } else {
                    src.clone()
                };
                format!("&{name}[..(({e_arg}) as usize) + 1]")
            })
            .collect();
        let opts: Vec<String> = sub
            .opt_args
            .iter()
            .map(|a| render_expr(a, &typing.ctx, &opt_real_params, registry, helpers))
            .collect();
        let opt_tail = if opts.is_empty() {
            String::new()
        } else {
            format!(", {}", opts.join(", "))
        };
        let _ = writeln!(
            t,
            "        // Sub-stream {si}: {} over `{}`, warmed from bar 0 up to the",
            sub.callee,
            sub.srcs.join(", ")
        );
        let _ = writeln!(t, "        // sub-call's own startIdx (the seeding point).");
        // Fused (issue #192): one pass that BOTH warms the handle and fills this
        // sub-call's destination, so the batch sub-call transcribed next has
        // nothing left to compute and is dropped. The out-meta and destination
        // arguments come from that very statement — they are not uniformly the
        // dummies, so re-deriving them would feed the wrong lengths downstream.
        let fused = sub.is_fusable()
            .then(|| streaming::batch_call_out_args(&tail_stmts[sub.tail_idx], sub))
            .flatten();
        if let Some((out_meta, dsts)) = fused {
            // Render through the SAME path the batch sub-call used, so a Vec
            // local still becomes `&mut v[..]` and an out-meta local still
            // becomes `&mut n`. Rendering the bare expressions instead compiles
            // to `expected &mut [f64], found Vec<f64>`.
            let arg = |e: &Expr, out_pos: bool| {
                super::rust_lang::render_cross_indicator_arg(
                    e, 2, out_pos, &typing.ctx, &opt_real_params, registry, helpers,
                )
            };
            let metas: Vec<String> = out_meta.iter().map(|e| arg(e, true)).collect();
            let dst_args: Vec<String> = dsts.iter().map(|e| arg(e, true)).collect();
            let _ = writeln!(
                t,
                "        let sub{si} = self.{callee}_open_and_fill_internal({}, {anchor}{opt_tail}, {}, {})?;",
                srcs.join(", "),
                metas.join(", "),
                dst_args.join(", ")
            );
            // Keep `retCode` assigned: the `?` above answers the rejection, so
            // `drop_answered_cross_call_guards` folds the guard that followed,
            // but a guard whose `|| count == 0` half survives still reads it --
            // and the binding stays justified either way.
            if let Statement::Assign { target, .. } = &tail_stmts[sub.tail_idx] {
                let _ = writeln!(
                    t,
                    "        {} = RetCode::Success;",
                    render_expr(target, &typing.ctx, &opt_real_params, registry, helpers)
                );
            }
            replaced.insert(region_len + sub.tail_idx);
        } else {
            let _ = writeln!(
                t,
                "        let (sub{si}, _) = self.{callee}_open_internal({}, {anchor}{opt_tail})?;",
                srcs.join(", ")
            );
        }
        inserts.push((region_len + sub.tail_idx, 2, t));
    }
    let inserts = streaming::order_lag_inserts(inserts);

    let combined: Vec<Statement> = region_stmts
        .into_iter()
        .chain(tail_stmts)
        .collect();
    emit_composed_region(
        o, func, typing, &combined, enums, registry, helpers, counter, &inserts, &replaced,
    );

    // --- capture ------------------------------------------------------------
    let _ = writeln!(o, "\n        // Capture the live producer state + sub handles.");
    let _ = writeln!(
        o,
        "        if *outNBElement < 1 {{\n            return Err(RetCode::InsufficientHistory);\n        }}"
    );
    for (at, action) in &cp.open_actions {
        if *at == streaming::OpenAt::Epilogue {
            lag.emit(o, action, 8);
        }
    }
    // Extra state-literal fields: sub handles + delay lines.
    let mut extra: Vec<String> = Vec::new();
    for (si, _) in cp.subs.iter().enumerate() {
        extra.push(format!("sub{si}"));
    }
    extra.extend(streaming::lag_handle_fields(cp));
    extra.extend(cp.map_state.iter().map(|st| st.name.clone()));
    if let Some(model) = &cp.producer {
        emit_capture(
            o, func, model, &model.state, typing, split, registry, helpers, counter, &extra,
        );
    } else {
        // Loopless pipeline: params + extras + subs/rings only. The value(s)
        // are not produced until the sub-streams have filled below, so `cur_`
        // starts at its default and is seeded once the fill has run.
        let mut f = cur_ctor_defaults(func);
        f.extend(func.optional_inputs.iter().map(|p| p.name.clone()));
        f.extend(func.private_extra_params.iter().map(|(name, _)| name.clone()));
        f.extend(extra);
        o.push_str(&split.literal(func, "        ", "let mut state", &f));
    }
    {
        // Both modes compute into `sc_*`; only the hand-back differs, and it is
        // the ONE place a stride multiply cannot express the difference — a bulk
        // copy takes a base slice, not a subscript.
        {
            // Seed the value accessor from the stride-aware alias BEFORE the
            // hand-back: `sc_<out>` borrows `<out>` at stride 1, so reading it
            // after the copy-out would hold that borrow across the write.
            if cp.producer.is_none() {
                for out in outputs {
                    let _ = writeln!(o, "        {}.cur_{out} = sc_{out}[*outNBElement - 1];", split.scalars("state"));
                }
            }
            for out in outputs {
                if alias_fill {
                    // Stride 1 already wrote through the borrow — nothing to hand
                    // back. The scalar arm reads the value out FIRST so the
                    // scratch's borrow of `{out}` ends (NLL) before `{out}` is
                    // written; assigning straight from the subscript would be a
                    // read and a write of the same borrow in one statement.
                    let _ = writeln!(o, "        if outStride != 1 && *outNBElement > 0 {{");
                    let _ = writeln!(
                        o,
                        "            let last_sc_{out} = sc_{out}[*outNBElement - 1];"
                    );
                    let _ = writeln!(o, "            {out}[0] = last_sc_{out};");
                    let _ = writeln!(o, "        }}");
                } else {
                    let _ = writeln!(o, "        if outStride == 1 {{");
                    let _ = writeln!(
                        o,
                        "            {out}[..*outNBElement].copy_from_slice(&sc_{out}[..*outNBElement]);"
                    );
                    let _ = writeln!(o, "        }} else if *outNBElement > 0 {{");
                    let _ = writeln!(o, "            {out}[0] = sc_{out}[*outNBElement - 1];");
                    let _ = writeln!(o, "        }}");
                }
            }
            let state = if split.armed { format!("state: {}::Composed(state)", run_enum_name(func)) } else { "state".to_string() };
            let _ = writeln!(o, "        Ok({handle} {{ {cs_ctor}{state}, out: OutRange {{ beg_idx: *outBegIdx, count: *outNBElement }} }})");
        }
    }
    let _ = writeln!(o, "    }}\n");
    let _ = sn;
}

/// What the handle of a function with a streamed arm holds: the arm's stream or
/// the composition, never both.
fn run_enum_name(func: &FuncDef) -> String {
    format!("{}StreamRun", common::pascal_words(&func.name))
}

/// The arm's stream, as (base of its entry points, handle type).
fn arm_stream(arm: &streaming::StreamedArm) -> (String, String) {
    match &arm.body {
        streaming::ArmBody::Callee { callee, .. } => (common::snake_words(callee), callee_stream_type(callee)),
        streaming::ArmBody::Own(own) => (snake(own), stream_type_name(own)),
    }
}

/// Retypes the handle just emitted to hold a [`run_enum_name`], and declares it.
fn emit_run_enum(o: &mut String, func: &FuncDef, arm: &streaming::StreamedArm) {
    let (run, state) = (run_enum_name(func), state_type_name(func));
    let field = format!("    state: {state},\n");
    let at = o.rfind(&field).expect("the handle struct just emitted");
    o.replace_range(at..at + field.len(), &format!("    state: {run},\n"));
    let _ = writeln!(o, "#[derive(Debug, Clone)]\nenum {run} {{\n    Arm({}),\n    Composed({state}),\n}}\n", arm_stream(arm).1);
}

/// What `update` and `peek` open with: the arm answers and returns, or the
/// composition is bound to `state`.
fn arm_branches(func: &FuncDef) -> (String, String) {
    let run = run_enum_name(func);
    let bars = streaming::input_array_names(func).join(", ");
    let ret = open_value_tuple_names(func);
    let count = advance_out_count("                ");
    let composed = format!("            {run}::Composed(state) => state,\n        }};\n");
    (
        format!(
            "        let state = match &mut self.state {{\n            {run}::Arm(arm) => {{\n                let {ret} = arm.update({bars})?;\n{count}                return Ok({ret});\n            }}\n{composed}"
        ),
        format!("        let state = match &self.state {{\n            {run}::Arm(arm) => return arm.peek({bars}),\n{composed}"),
    )
}

/// Hands the open to the arm's stream where the guard holds. Its `_open_impl`
/// writes the same sinks at the same stride.
fn emit_open_streamed_arm(
    o: &mut String,
    func: &FuncDef,
    arm: &streaming::StreamedArm,
    typing: &Typing,
    opt_real_params: &[String],
    registry: &Registry,
    helpers: &HelperRegistry,
) {
    let render = |e: &Expr| render_expr(e, &typing.ctx, opt_real_params, registry, helpers);
    let mut args = streaming::input_array_names(func);
    args.push("startIdx".to_string());
    match &arm.body {
        streaming::ArmBody::Callee { opt_args, .. } => args.extend(opt_args.iter().map(render)),
        streaming::ArmBody::Own(own) => args.extend(own.optional_inputs.iter().map(|p| p.name.clone())),
    }
    args.extend(["outBegIdx", "outNBElement"].map(String::from));
    args.extend(func.outputs.iter().map(|out| out.name.clone()));
    args.push("outStride".to_string());
    let _ = writeln!(o, "        if {} {{", render(&arm.guard));
    let _ = writeln!(o, "            let arm = self.{}_open_impl({})?;", arm_stream(arm).0, args.join(", "));
    let _ = writeln!(
        o,
        "            return Ok({} {{ {}state: {}::Arm(arm), out: OutRange {{ beg_idx: *outBegIdx, count: *outNBElement }} }});",
        stream_type_name(func),
        cs_ctor_fields(func),
        run_enum_name(func)
    );
    let _ = writeln!(o, "        }}");
}

/// Whether the `(` opening `r` closes at its last character: `(a) - (b)` starts
/// and ends with a paren but is not one group.
fn encloses_whole(r: &str) -> bool {
    let mut depth = 0usize;
    for (i, c) in r.char_indices() {
        match c {
            '(' => depth += 1,
            ')' => {
                if depth == 0 {
                    return false;
                }
                depth -= 1;
                if depth == 0 {
                    return i == r.len() - 1;
                }
            }
            _ if depth == 0 => return false,
            _ => {}
        }
    }
    false
}

/// Open's delay-line locals as `(type, name, initial value)`. Depths and counts
/// are `i64`, so no check subtracts in `usize`.
fn rust_lag_open_locals(cp: &streaming::ComposedPlan) -> Vec<(&'static str, String, &'static str)> {
    let mut out = Vec::new();
    for name in streaming::lag_handle_fields(cp) {
        if name.starts_with("lagBuf") {
            out.push(("Vec<f64>", name, "Vec::new()"));
        } else {
            out.push(("usize", name, "0"));
        }
    }
    for (k, line) in cp.lines.iter().enumerate() {
        for j in 0..line.taps.len() {
            let init = if cp.tap_under_arm(k, j) { "-1" } else { "0" };
            out.push(("i64", streaming::lag_depth_local(k, j), init));
        }
    }
    for s in 0..cp.snapshots.len() {
        out.push(("i64", streaming::lag_nb_local(s), "0"));
    }
    out
}

/// Renders the composed Open's delay-line actions in Rust.
struct RustLagOpen<'a> {
    cp: &'a streaming::ComposedPlan<'a>,
    outputs: &'a [String],
    typing: &'a Typing,
    opt_real_params: &'a [String],
    registry: &'a Registry,
    helpers: &'a HelperRegistry,
}

impl RustLagOpen<'_> {
    fn batch(&self, e: &Expr) -> String {
        let outs = self.outputs;
        let e = streaming::rewrite_expr(e, &|x| match x {
            Expr::Var(v) if outs.contains(&v) => Expr::Var(format!("sc_{v}")),
            other => other,
        });
        render_expr(&e, &self.typing.ctx, self.opt_real_params, self.registry, self.helpers)
    }

    /// An integer operand as `i64`.
    fn wide(&self, e: &Expr) -> String {
        let r = self.batch(e);
        if r.chars().all(|c| c.is_alphanumeric() || c == '_') || encloses_whole(&r) {
            format!("({r} as i64)")
        } else {
            format!("(({r}) as i64)")
        }
    }

    fn formula(&self, edge: usize) -> String {
        streaming::render_lag_formula(&self.cp.edge_delay_formula(edge), &|t| match t {
            streaming::LagTerm::Nb(s) => streaming::lag_nb_local(*s),
            streaming::LagTerm::Const(k) => k.to_string(),
            streaming::LagTerm::Batch(e) => self.wide(e),
        })
    }

    fn emit(&self, o: &mut String, action: &streaming::OpenAction, indent: usize) {
        use streaming::{lag_line_field, LineField, OpenAction};
        let cp = self.cp;
        let pad = " ".repeat(indent);
        let fail = |o: &mut String, cond: &str, rc: &str| {
            let _ = writeln!(o, "{pad}if {cond} {{\n{pad}    return Err(RetCode::{rc});\n{pad}}}");
        };
        match action {
            OpenAction::Snapshot { def } => {
                let s = cp.snapshot_of(*def).expect("snapshotted definition");
                let _ = writeln!(o, "{pad}{} = {};", streaming::lag_nb_local(s), self.wide(&cp.snapshot_count(*def)));
            }
            OpenAction::EmptyGuard { count, floor } => {
                fail(o, &format!("{} < {floor}", self.wide(count)), "InsufficientHistory");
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
                let (floor, terms) = cp.lag_cap_terms(*line);
                let mut deepest = if floor { "0_i64".to_string() } else { terms[0].clone() };
                for t in terms.iter().skip(usize::from(!floor)) {
                    deepest = format!("{deepest}.max({t})");
                }
                let _ = writeln!(o, "{pad}{cap} = {deepest} as usize;");
                for (j, tap) in l.taps.iter().enumerate() {
                    if tap.back == streaming::TapBack::Field {
                        let d = streaming::lag_depth_local(*line, j);
                        let _ = writeln!(
                            o,
                            "{pad}{} = if {d} < 0 {{ 0 }} else {{ {cap} - ({d} as usize) }};",
                            lag_line_field(*line, LineField::Back(j))
                        );
                    }
                }
                let nb = streaming::lag_nb_local(cp.snapshot_of(l.def).expect("snapshotted line"));
                let src = self.batch(&Expr::Var(cp.defs[l.def].name.clone()));
                let i = streaming::lag_seed_index(*line);
                let _ = writeln!(o, "{pad}{buf} = vec![0.0_f64; {cap}.max(1)];");
                let _ = writeln!(o, "{pad}{{");
                let _ = writeln!(o, "{pad}    let mut {i}: usize = 0;");
                let _ = writeln!(o, "{pad}    while {i} < {cap} {{");
                let _ = writeln!(o, "{pad}        {buf}[{i}] = {src}[({nb} as usize) - {cap} + {i}];");
                let _ = writeln!(o, "{pad}        {i} += 1;");
                let _ = writeln!(o, "{pad}    }}");
                let _ = writeln!(o, "{pad}}}");
                let _ = writeln!(o, "{pad}{pos} = 0;");
            }
            OpenAction::Mirror { cond, then_, else_ } => {
                let _ = writeln!(o, "{pad}if {} {{", self.batch(cond));
                for a in then_ {
                    self.emit(o, a, indent + 4);
                }
                let _ = writeln!(o, "{pad}}} else {{");
                for a in else_ {
                    self.emit(o, a, indent + 4);
                }
                let _ = writeln!(o, "{pad}}}");
            }
        }
    }
}

/// [`emit_open_region`] without a `StreamModel` (the composed tier may be
/// loopless): identical hoisting + rendering, insert-aware.
#[allow(clippy::too_many_arguments)]
fn emit_composed_region(
    o: &mut String,
    func: &FuncDef,
    typing: &Typing,
    body: &[Statement],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    inserts: &[(usize, String)],
    replaced: &HashSet<usize>,
) {
    // The transcribed guard on a cross-call this tier answers itself is dead
    // (#267). Fold it before anything below is derived from the body; the pass
    // is length-preserving, so `inserts` / `replaced` indices into this slice stay valid.
    // This backend's cleanup sequence, explicit so a pass can be made
    // conditional later. C states none: every one of these would be wrong there.
    let admits = |f: &str, a: &[Expr]| super::rust_lang::cross_call_split(f, a, registry).is_some();
    let folded = super::ir_cleanup::drop_answered_cross_call_guards(
        body,
        &admits,
        Some("Err(RetCode::InsufficientHistory)"),
    );
    let folded = super::ir_cleanup::drop_answered_lookback_guards(&folded);
    let folded = super::ir_cleanup::drop_deallocation(&folded);
    let folded = respell(func, &super::ir_cleanup::drop_inert_guards(&folded), &typing.ctx, helpers, true);
    let body: &[Statement] = &folded;
    let ctx = &RustRenderCtx {
        function_scope: true,
        reload_assigns: super::common::reload_coefficient_assigns(body),
        settled_assigns: Vec::new(),
        ..typing.ctx.clone()
    };
    let for_loop_vars = collect_for_loop_vars(body);
    let output_names: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let opt_real_params: Vec<String> = func
        .optional_inputs
        .iter()
        .filter(|p| p.param_type == ParamType::Real)
        .map(|p| p.name.clone())
        .collect();
    let var_inits: HashMap<String, &Expr> = body
        .iter()
        .filter_map(|s| {
            if let Statement::VarDecl { name, init: Some(init), .. } = s {
                Some((name.clone(), init))
            } else {
                None
            }
        })
        .collect();

    for stmt in body {
        if let Statement::CircBuf(CircBuf::Prolog { id, layout, static_size }) = stmt {
            o.push_str(&emit_circbuf_prolog_rust(id, layout, *static_size, CircBufTier::StreamVec));
            continue;
        }
        if let Statement::VarDecl { var_type, name, .. } = stmt {
            if for_loop_vars.contains(name) {
                continue;
            }
            let (rty, default) = field_type_and_default(typing, name, var_type, false);
            o.push_str(&decl_line("        ", name, &rty, default.as_ref()));
        }
    }

    let candle_used = crate::candle_settings::detect_candle_settings(body);
    if !candle_used.is_empty() {
        o.push_str(&crate::candle_settings::emit_rust_unpacking(&candle_used, 8));
    }

    let body_assigned = super::rust_lang::overwritten_before_read(body);
    for stmt in body {
        if let Statement::VarDecl { name, var_type, init: Some(init) } = stmt {
            if for_loop_vars.contains(name) || body_assigned.contains(name) {
                continue;
            }
            let mut hoisted = Vec::new();
            let mut cnt = counter.get();
            let new_init = hoist_block_helpers(init, helpers, &mut hoisted, &mut cnt, super::rust_lang::KEPT_INLINE);
            counter.set(cnt);
            o.push_str(&render_hoisted_blocks(
                &hoisted, 8, ctx, &for_loop_vars, &var_inits, &output_names,
                &opt_real_params, enums, registry, helpers, counter,
            ));
            let rendered = render_expr(&new_init, ctx, &opt_real_params, registry, helpers);
            let wrapped = if (ctx.real_vars.contains(name) || *var_type == VarType::Real)
                && expr_is_untyped_integer(&new_init)
            {
                format!("(({rendered}) as f64)")
            } else {
                rendered
            };
            let _ = writeln!(o, "        {name} = {wrapped};");
        }
    }

    for (i, stmt) in body.iter().enumerate() {
        for (at, text) in inserts {
            if *at == i {
                o.push_str(text);
            }
        }
        if matches!(stmt, Statement::VarDecl { .. }) || replaced.contains(&i) {
            continue;
        }
        o.push_str(&render_statement(
            stmt, 8, ctx, &for_loop_vars, &var_inits, &output_names, &opt_real_params,
            enums, registry, helpers, counter,
        ));
    }
    for (at, text) in inserts {
        if *at == body.len() {
            o.push_str(text);
        }
    }
}

/// The whole composed stream section.
#[allow(clippy::too_many_arguments)]
fn emit_composed(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();

    // Typing over the full transcription (region ++ tail), so inference sees
    // exactly the statement population batch rendering saw.
    let combined: Vec<Statement> = cp
        .region
        .iter()
        .cloned()
        .chain(cp.tail.iter().cloned())
        .collect();
    let models: Vec<&StreamModel> = cp.producer.iter().collect();
    let mut typing = build_typing_from(func, &combined, &models, enums);
    for out in &outputs {
        // `vec_vars` is about the scratch being a Vec and holds for both element
        // types; `real_array_vars` is about the ELEMENT, so an integer output's
        // scratch stays out of it for the same reason its `cur_` scalar does.
        typing.ctx.vec_vars.insert(format!("sc_{out}"));
        if out_is_int(func, out) {
            // The integer counterpart, and it has to be POSITIVE rather than
            // just an omission: the indexed-assignment coercion decides on a
            // name heuristic first (`contains("Int")`), which `sc_outSide` does
            // not trip, so leaving it out of both sets still yields `as f64`.
            typing.ctx.int_vec_vars.insert(format!("sc_{out}"));
        } else {
            typing.ctx.real_array_vars.insert(format!("sc_{out}"));
        }
    }

    // --- handle + state struct ---------------------------------------------
    emit_handle_struct(o, func);
    if let Some(arm) = &cp.arm {
        emit_run_enum(o, func, arm);
    }
    let mut fields: Vec<(String, String, String)> = if let Some(model) = &cp.producer {
        state_fields(func, model, &typing)
    } else {
        let mut f: Vec<(String, String, String)> = Vec::new();
        for p in &func.optional_inputs {
            f.push((
                p.name.clone(),
                opt_param_rust_type(&p.param_type),
                p.name.clone(),
            ));
        }
        for (name, c_type) in &func.private_extra_params {
            f.push((
                name.clone(),
                extra_param_rust_type(c_type).to_string(),
                name.clone(),
            ));
        }
        f
    };
    for (si, sub) in cp.subs.iter().enumerate() {
        fields.push((
            format!("sub{si}"),
            callee_stream_type(&sub.callee),
            // Composed has no identity fast path; the default is never rendered.
            String::new(),
        ));
    }
    for name in streaming::lag_handle_fields(cp) {
        let ty = if name.starts_with("lagBuf") { "Vec<f64>" } else { "usize" };
        fields.push((name, ty.into(), String::new()));
    }
    for st in &cp.map_state {
        let (rty, _) = field_type_and_default(&typing, &st.name, &st.ty, false);
        fields.push((st.name.clone(), rty, String::new()));
    }
    let models: Vec<&StreamModel> = cp.producer.iter().collect();
    let split = StateSplit::of(func, &fields, &models).with_maps(&cp.map_state).with_arm(cp.arm.is_some());
    assert!(
        !split.is_split(),
        "{}: the Rust composed emitters do not split a state; a producer that stores into a \
         buffer inside a loop needs them to, and a SYNTH fixture to prove it",
        func.name
    );
    emit_state_struct_from(o, func, &fields, &split);

    // --- impl Core ----------------------------------------------------------
    let _ = writeln!(o, "impl Core {{");
    emit_composed_step(
        o, func, cp, &typing, &split, &outputs, enums, registry, helpers, counter, false,
    );
    emit_composed_open(
        o, func, cp, &typing, &split, &outputs, enums, registry, helpers, counter,
    );
    emit_open_internal_wrapper_named(o, func, &outputs, false, enums);
    emit_open_wrapper(o, func, enums);
    emit_open_and_fill_wrapper(o, func, enums);
    emit_open_and_fill_internal_wrapper(o, func, enums);
    let _ = writeln!(o, "}}\n");

    let frame = {
        let mut sink = String::new();
        emit_composed_step(
            &mut sink, func, cp, &typing, &split, &outputs, enums, registry, helpers,
            counter, true,
        )
        .map(|body| {
            let mut f = peek_frame_head(func, &split, &body);
            f.push_str(&body);
            let _ = writeln!(f, "        }}");
            f
        })
    };
    let (update_arm, peek_arm) = cp.arm.as_ref().map(|_| arm_branches(func)).unzip();
    let frame = frame.map(|f| peek_arm.unwrap_or_default() + &f);
    emit_update_and_peek(o, func, &split, true, frame.as_deref(), update_arm.as_deref());
    emit_trait_pin(o, func);
}
