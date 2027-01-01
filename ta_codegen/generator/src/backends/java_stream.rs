//! Java stream emitter: appends a `/**** Streaming API *****/` section to each
//! generated per-function Java fragment, which the shipped `Core.java` splice
//! and the JSON-RPC server inline both pick up unchanged.
//!
//! Bit-exactness argument (the same one C and Rust make): the open body
//! transcribes the ENTIRE batch body through the same statement renderer as the
//! batch backend, then captures the still-live locals into the handle; the
//! per-bar step is `streaming::build_transition` rendered through the same
//! walkers. No expression text is hand-built outside the shared renderers.
//!
//! The step is a method on `Core`, not on the handle, so batch rendering
//! conventions — cross-calls, `Math.fma` sites — work
//! verbatim.
//!
//! Deliberate Java shapings vs C/Rust:
//! - Open failures surface as unchecked exceptions, typed by the thin public
//!   wrapper. Inside `OpenImpl` the batch body's rejects stay plain `RetCode`,
//!   because no throw statement may cross the shared renderer; the early
//!   SUCCESS no-data returns are mapped to `InsufficientHistory`
//!   so the one routine, data-dependent condition can be typed
//!   `InsufficientHistoryException` (an `IllegalArgumentException` subclass).
//!   `InternalError` becomes `IllegalStateException`, every other reject a
//!   plain `IllegalArgumentException`. Messages carry the stable prefix
//!   `"<NAME> open:"`, `<NAME>` spelled as the metadata registry spells it —
//!   not C's `TA_`-prefixed symbol, not the Java method name. `update`/`peek`
//!   never throw after a successful open.
//! - There is no `close`: a handle is ordinary heap state and GC suffices.
//!   Handles are deliberately NOT serializable; the sanctioned checkpoint story
//!   is re-opening from retained history.
//! - `peek` runs a non-committing frame against the live handle: what it
//!   allocates per call is bounded by the indicator, never by the period. `clone()` exposes the copy constructor as
//!   an independent stream: arrays clone, sub-streams clone recursively.
//! - Multi-output functions write a per-function `<N>Out` the CALLER owns and
//!   passes in (mutable public fields, batch output order, no equality), so a
//!   reused sink costs nothing per bar. Single-output functions return the
//!   primitive directly.
//! - Candle settings are SNAPSHOTTED into the handle at open, matching Rust's
//!   frozen-by-copy observable semantics — the step never reads the live,
//!   mutable, torn-read-prone `CandleSetting` objects.
use std::cell::Cell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt::Write;

use crate::candle_settings::detect_candle_settings;
use crate::helper_registry::HelperRegistry;
use crate::ir::{BinOp, CircBuf, EnumDef, Expr, FuncDef, ParamType, Statement, VarType};
use crate::registry::Registry;
use crate::streaming::periodic::{self, EventFrame};
use crate::streaming::{self, ArmBody, StreamModel, StreamPlan, StreamedArm};

use super::common;
use super::{countdown, handle_trim};
use super::fma::{self, FmaVarSets};
use super::java::{
    build_matype_map, collect_address_of_vars, collect_double_address_of_vars, collect_matype_vars,
    emit_opt_param_validation, java_type_str, render_expr, render_hoisted_blocks,
    render_statement_ctx, JavaRenderCtx, JAVA_CANDLE_FNS,
};
use crate::helper_registry::hoist_block_helpers;

/// Marker heading the generated stream section (tests slice on it; mirrors C/Rust).
pub const SECTION_MARKER: &str = "/**** Streaming API *****/";

/// Whether a Java stream section is emitted for this function (all six
/// StreamPlan tiers are implemented, so this is simply "declared streamable").
pub fn emits_stream(func: &FuncDef, lookup: &dyn streaming::CalleeLookup) -> bool {
    if !func.streaming {
        return false;
    }
    // Resolve `PRAGMA TA_ALT` here, not at the caller — see the Rust twin.
    streaming::validate_streamable(&func.resolved_for(crate::ir::Lang::Java), lookup).is_ok()
}

/// The YAML `name:` for this function (`SMA`, `MA`, `CDL2CROWS`). Every Java
/// identifier folds from it; callers that want an identifier pass it through
/// `camel_words`/`pascal_words` themselves.
fn base_name(func: &FuncDef) -> String {
    func.name.clone()
}

/// The base every Java *streaming* identifier is spelled from: camelCase,
/// acronym-as-one-word (`SMA` -> `sma`, `HT_TRENDLINE` -> `htTrendline`).
fn method_base(func: &FuncDef) -> String {
    common::camel_words(&func.name)
}

/// Public handle class name, nested in `Core`: `SmaStream`, PascalCase (issue
/// #278) — mirrors C's `TA_SMA_Stream` minus the prefix and legacy casing.
pub fn stream_class_name(func: &FuncDef) -> String {
    format!("{}Stream", common::pascal_words(&func.name))
}

/// The caller-owned output object a multi-output stream writes through.
/// A sibling of the stream class at `Core` level, where C# already puts its
/// equivalent -- it is the type the CALLER allocates, so it should not need the
/// stream class to name it (#310).
pub fn out_class_name(func: &FuncDef) -> String {
    format!("{}Out", common::pascal_words(&func.name))
}

fn out_is_int(func: &FuncDef, name: &str) -> bool {
    func.outputs
        .iter()
        .any(|o| o.name == name && o.param_type == ParamType::Integer)
}

/// `double` / `int` element type of an output.
fn out_java_type(func: &FuncDef, name: &str) -> &'static str {
    if out_is_int(func, name) {
        "int"
    } else {
        "double"
    }
}

/// Whether update/peek/value return the multi-output `Value` class.
fn has_value_class(func: &FuncDef) -> bool {
    func.outputs.len() > 1
}

/// The `Value` field name for an output: `outMACDSignal` → `macdSignal`,
/// `outSlowK` → `slowK`, `outInteger` → `integer`, `outAroonDown` → `aroonDown`.
pub(crate) fn value_field_name(out_name: &str) -> String {
    let stripped = out_name.strip_prefix("out").unwrap_or(out_name);
    let chars: Vec<char> = stripped.chars().collect();
    if chars.is_empty() {
        return out_name.to_string();
    }
    // Lowercase the leading caps run, keeping the last capital when it starts
    // a new word (outMACDSignal → macdSignal; outMAMA → mama; outSlowK → slowK).
    let mut caps_run = 0;
    while caps_run < chars.len() && chars[caps_run].is_ascii_uppercase() {
        caps_run += 1;
    }
    let lower_to = if caps_run <= 1 {
        1
    } else if caps_run == chars.len() {
        caps_run
    } else {
        caps_run - 1
    };
    let head: String = chars[..lower_to].iter().collect::<String>().to_lowercase();
    let tail: String = chars[lower_to..].iter().collect();
    head + &tail
}

/// Java type of an optional parameter (batch convention: enums keep their type).
fn opt_param_java_type(p: &ParamType) -> String {
    match p {
        ParamType::Real => "double".to_string(),
        ParamType::Integer => "int".to_string(),
        ParamType::Enum(name) => name.clone(),
        ParamType::Price(_) => unreachable!("price optional params do not exist"),
    }
}

/// Java type of a private extra param (EMA's k factor): C type string → Java.
fn extra_param_java_type(c_type: &str) -> &'static str {
    match c_type {
        "double" => "double",
        "int" => "int",
        other => panic!("unsupported private extra param type: {other}"),
    }
}

/// The `", double inHigh, double inLow"`-style bar parameter list.
fn bar_params(func: &FuncDef) -> (String, String) {
    let inputs = streaming::input_array_names(func);
    let sig: Vec<String> = inputs.iter().map(|a| format!("double {a}")).collect();
    (sig.join(", "), inputs.join(", "))
}

// ---------------------------------------------------------------------------
// NameMap: state through `sp.`, bars as same-named scalars, outputs as
// `sp.cur_<name>` field writes.
// ---------------------------------------------------------------------------

struct JavaStreamNames;

impl streaming::NameMap for JavaStreamNames {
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
    fn ring_wrap(&self) -> streaming::RingWrap {
        streaming::RingWrap::SignMask
    }
}

/// [`JavaStreamNames`] for a tape frame (#445).
struct JavaTapeNames(streaming::TapeNames);

impl streaming::NameMap for JavaTapeNames {
    fn hoists_wrapped_slot(&self) -> bool {
        true
    }
    fn state(&self, name: &str) -> String {
        streaming::NameMap::state(&JavaStreamNames, name)
    }
    fn bar(&self, array: &str) -> String {
        streaming::NameMap::bar(&JavaStreamNames, array)
    }
    fn output(&self, name: &str) -> Expr {
        streaming::NameMap::output(&JavaStreamNames, name)
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        streaming::NameMap::ring_buf(&JavaStreamNames, var, array)
    }
    fn ring_pos(&self, var: &str) -> String {
        streaming::NameMap::ring_pos(&JavaStreamNames, var)
    }
    fn ring_lag(&self, var: &str) -> String {
        streaming::NameMap::ring_lag(&JavaStreamNames, var)
    }
    fn ring_cap(&self, var: &str) -> String {
        streaming::NameMap::ring_cap(&JavaStreamNames, var)
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        streaming::NameMap::win_buf(&JavaStreamNames, var, array)
    }
    fn win_pos(&self, var: &str) -> String {
        streaming::NameMap::win_pos(&JavaStreamNames, var)
    }
    fn win_cap(&self, var: &str) -> String {
        streaming::NameMap::win_cap(&JavaStreamNames, var)
    }
    fn circ_buf(&self, storage: &str) -> String {
        streaming::NameMap::circ_buf(&JavaStreamNames, storage)
    }
    fn extrema_buf(&self, array: &str) -> String {
        streaming::NameMap::extrema_buf(&JavaStreamNames, array)
    }
    fn extrema_mask(&self) -> String {
        streaming::NameMap::extrema_mask(&JavaStreamNames)
    }
    fn tape(&self) -> Option<streaming::TapeNames> {
        Some(self.0.clone())
    }
    fn ring_wrap(&self) -> streaming::RingWrap {
        streaming::NameMap::ring_wrap(&JavaStreamNames)
    }
}

// ---------------------------------------------------------------------------
// State fields
// ---------------------------------------------------------------------------

/// One handle field: (name, java_type, identity-path default expression).
/// Order mirrors the C stream struct / Rust state struct.
type Field = (String, String, String);

/// Java type + identity-path default for a carried scalar / temp.
fn field_type_and_default(ty: &VarType) -> (String, String) {
    match ty {
        VarType::Real => ("double".into(), "0.0".into()),
        VarType::Integer | VarType::Index => ("int".into(), "0".into()),
        VarType::RetCodeType => ("RetCode".into(), "RetCode.SUCCESS".into()),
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
        fields.push((p.name.clone(), opt_param_java_type(&p.param_type), p.name.clone()));
    }
    for (name, c_type) in &func.private_extra_params {
        fields.push((name.clone(), extra_param_java_type(c_type).to_string(), name.clone()));
    }
    for out in &func.outputs {
        fields.push((format!("cur_{}", out.name), out_java_type(func, &out.name).to_string(), "0".into()));
    }
    fields
}

/// The full ordered field list of the handle's state (loop-tier shape).
/// `step_settings` = candle settings the transition reads (snapshotted).
fn state_fields(func: &FuncDef, model: &StreamModel, step_settings: &BTreeSet<String>) -> Vec<Field> {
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
        fields.push((
            p.name.clone(),
            opt_param_java_type(&p.param_type),
            p.name.clone(),
        ));
    }
    for (name, c_type) in &func.private_extra_params {
        fields.push((
            name.clone(),
            extra_param_java_type(c_type).to_string(),
            name.clone(),
        ));
    }
    for (name, ty) in scalars {
        let (jty, default) = field_type_and_default(ty);
        fields.push((name.clone(), jty, default));
    }
    for name in &model.out_feedback {
        let t = out_java_type(func, name);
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
            fields.push((
                format!("x_{arr}"),
                "double[]".into(),
                "new double[1]".into(),
            ));
        }
    }
    // Candle-settings snapshot: the step reads these primitives, never the
    // live (mutable) CandleSetting objects — frozen-at-open like Rust.
    for s in step_settings {
        fields.push((format!("cs_{s}_rangeType"), "int".into(), "0".into()));
        fields.push((format!("cs_{s}_avgPeriod"), "int".into(), "0".into()));
        fields.push((format!("cs_{s}_factor"), "double".into(), "0.0".into()));
    }
    // The last committed value per output — `value()` reads these; update
    // returns them; open's capture seeds them (the "value at last history bar").
    for out in &func.outputs {
        let t = out_java_type(func, &out.name);
        fields.push((format!("cur_{}", out.name), t.to_string(), "0".to_string()));
    }
    fields
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/// Generate the whole stream section for one function's fragment.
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
    let resolved = func.resolved_for(crate::ir::Lang::Java);
    let func: &FuncDef = &resolved;
    assert!(
        func.streaming,
        "java_stream::generate called without a streaming declaration"
    );
    let plan = streaming::validate_streamable(func, registry)
        .unwrap_or_else(|e| panic!("streaming gate: {e}"));

    let mut stream_fma = stream_fma_sets(func);
    if let StreamPlan::Composed(cp) = &plan {
        stream_fma.real_vars.extend(streaming::lag_fma_reals(cp));
    }

    let counter = Cell::new(0usize);
    let mut o = String::new();
    let leaves = rare_arm(&plan).is_some();

    let _ = writeln!(o, "{SECTION_MARKER}\n");
    if let Some(m) = func.alt_marker(crate::ir::Tier::Stream, crate::ir::Lang::Java) {
        let _ = writeln!(o, "/* {m} */\n");
    }
    match &plan {
        StreamPlan::Loop(model) => {
            emit_loop(&mut o, func, model, &stream_fma, enums, registry, helpers, &counter);
        }
        StreamPlan::DualMode(dmp) => {
            emit_dual_mode(&mut o, func, dmp, &stream_fma, enums, registry, helpers, &counter);
        }
        StreamPlan::Dispatch(dp) => {
            emit_dispatch(&mut o, func, dp, &stream_fma, enums, registry, helpers, &counter);
        }
        StreamPlan::PeriodBank(pb) => {
            emit_period_bank(&mut o, func, pb, registry, helpers, enums);
        }
        StreamPlan::Composed(cp) => {
            emit_composed(&mut o, func, cp, &stream_fma, enums, registry, helpers, &counter);
        }
    }

    if leaves {
        return handle_trim::java_doubles(&countdown::managed(&o, &stream_class_name(func), &countdown::JAVA, countdown::lag_pair_of(&plan).is_some(), &BTreeSet::new()));
    }
    let o = match &plan {
        StreamPlan::Dispatch(_) => countdown::java_dispatch(&o, &stream_class_name(func)),
        // Its window arm calls the batch tier.
        StreamPlan::PeriodBank(_) => return handle_trim::unread(&o, &handle_trim::JAVA),
        _ => o,
    };
    handle_trim::java_doubles(&handle_trim::without_core(&o))
}

/// The arm a period of 1 takes, where `update` leaves its step for it.
fn rare_arm(plan: &StreamPlan) -> Option<periodic::RareArm> {
    match plan {
        StreamPlan::Loop(m) => periodic::rare_exit(m, &JavaStreamNames),
        StreamPlan::DualMode(d) => periodic::rare_mode(d, &JavaStreamNames),
        _ => None,
    }
}

/// Before `StepImpl` in the name of the step `update` runs past its limit.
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
    emit_step_sig(o, func, RARE);
    for (name, ty) in &streaming::temps_used(temps, body) {
        let (jty, _) = field_type_and_default(ty);
        let _ = writeln!(o, "      {jty} {name};");
    }
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    for s in body {
        o.push_str(&render_statement_ctx(s, 6, &ctx, enums, registry, helpers));
    }
    let _ = writeln!(o, "   }}");
}

/// The handle of a function whose only event is its [`periodic::RareArm`]:
/// `update` tests one count, and takes the bars past it behind every check.
fn emit_rare_handle_class(o: &mut String, func: &FuncDef, fields: &[Field], frame: Option<&PeekFrame>) {
    let at = o.len();
    let members = SubMembers { copy: "         this.nextEvent = other.nextEvent;\n".to_string(), arm_update: None };
    emit_handle_class_with_members(o, func, fields, &members, "      private int nextEvent;\n", frame);
    let class = o.split_off(at);
    let base = method_base(func);
    let start = class.find(" update( ").expect("the handle's update");
    let start = start + class[start..].find("{\n").expect("update's body") + 2;
    let end = class[start..].find("\n      }\n").expect("update's end") + start + 1;
    let whole = &class[start..end];
    let ceiling = out_range_ceiling_guard(func, "         ", "update");
    let step = format!("core.{base}StepImpl(");
    assert!(whole.starts_with(&ceiling) && whole.contains(&step), "{base}: update no longer checks the ceiling and steps");
    o.push_str(&class[..start]);
    let _ = writeln!(o, "         if( this.outRangeCount >= this.nextEvent ) {{");
    o.push_str(&indent_block(&whole.replace(&step, &format!("core.{base}{RARE}StepImpl(")), 3));
    if has_value_class(func) {
        let _ = writeln!(o, "            return;");
    }
    let _ = writeln!(o, "         }}");
    o.push_str(&whole[ceiling.len()..]);
    o.push_str(&class[end..]);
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
        format!("{pad}sp.nextEvent = {guard} ? 0 : INDEX_MAX + 1 - sp.outRangeBegIdx;\n")
    });
    o.push_str(&opened);
}

/// FMA fusion sites: same detector recipe as the C stream emitter, so the
/// streamed per-bar code fuses `a*b+c` at the same sites as the batch body
/// (keeps the bitwise batch-vs-stream gate green under FMA). Bar inputs
/// become bare scalar params, so seed them into real_vars explicitly.
///
/// `stream_source()`, not `private_body`: the fusion sets must be derived
/// from the very body these emitters render, and a
/// `PRAGMA TA_ALT={STREAM,...}` alternate is the case where the two stop
/// being the same slice. Deriving them from the batch body would fuse
/// `a*b+c` at different sites than Rust (which types from the stream model),
/// surfacing as a ~1 ULP cross-language mismatch with nothing pointing here.
fn stream_fma_sets(func: &FuncDef) -> FmaVarSets {
    let mut sets = fma::build_fma_var_sets(func.stream_source(), &func.outputs, &fma::INDEX_PARAM_SEEDS);
    for input in streaming::input_array_names(func) {
        sets.real_vars.insert(input);
    }
    sets
}

/// The output-aliasing pairs (#108/#130) as a Java boolean expression, or
/// `None` when a function has nothing to compare. Java is the one managed
/// backend where `out == in` compiles, and only a filling open writes
/// caller-owned arrays. The batch tier's in-place allowance is revoked here not
/// because the fill would compute the wrong answer — measured, it does not — but
/// because the margin between its writes and the capture's seed reads is an
/// accident nothing asserts (rule rS6). Reference equality is complete: two
/// arrays are identical or disjoint, and an `int[]` is never a `double[]`.
fn alias_condition(func: &FuncDef) -> Option<String> {
    let int_input = |name: &str| func.inputs.iter().any(|i| i.name == name && i.param_type == ParamType::Integer);
    let inputs: Vec<(String, bool)> =
        streaming::input_array_names(func).into_iter().map(|n| { let int = int_input(&n); (n, int) }).collect();
    let outs: Vec<(String, bool)> =
        func.outputs.iter().map(|o| (o.name.clone(), o.param_type == ParamType::Integer)).collect();
    let mut pairs: Vec<String> = Vec::new();
    for (i, (out, out_int)) in outs.iter().enumerate() {
        for (other, other_int) in inputs.iter().chain(&outs[i + 1..]) {
            if out_int == other_int {
                pairs.push(format!("{out} == {other}"));
            }
        }
    }
    if pairs.is_empty() { None } else { Some(pairs.join(" || ")) }
}

/// Output mode for the open family (mirrors `c_stream`). `Core` is the strided
/// transcription, `<base>OpenImpl`: output writes are subscripted
/// `out[<idx> * outStride]`, so the filling entries pass stride 1 and the
/// caller's arrays while the plain open passes stride 0 and a one-element sink
/// whose slot 0 ends holding the last history value, unless a sink frame
/// serves the plain open.
/// `Scalar`/`Fill`/`FillInternal` survive as signature selectors for the two
/// exempt tiers (`Dispatch`, `PeriodBank`), which hand-roll a body per entry
/// because theirs differ by more than a stride.
#[derive(Clone, Copy, PartialEq, Eq)]
enum OutMode {
    Scalar,
    Fill,
    /// `Fill` anchored at a caller-supplied `startIdx` — the composed-open
    /// fusion seam (issue #192). Only the Dispatch tier renders a body for it;
    /// every tier that owns a `Core` reaches the same numerics at stride 1.
    FillInternal,
    Core,
}

/// `<idx>` -> `<idx> * outStride`, as IR.
pub(super) fn scale_by_stride(idx: Expr) -> Expr {
    Expr::BinOp(
        Box::new(idx),
        crate::ir::BinOp::Mul,
        Box::new(Expr::Var("outStride".to_string())),
    )
}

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
/// loop tier (`model.body`) and dual-mode (`prologue ++ arm body ++
/// epilogue`).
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
    let event = java_event_cut(model);
    let ev_frame = if event.is_some() { EventFrame::Hot } else { EventFrame::Whole };
    let mut peek_head = String::new();
    let frame = peek_frame_arm_named(
        func, model, &JavaStreamNames, &fields, &step_settings, stream_fma, enums, registry, helpers,
        counter, 9, &BTreeSet::new(), ev_frame, Some(&mut peek_head),
    );
    let frame = frame.map(PeekFrame::falls_through);
    let rare = periodic::rare_exit(model, &JavaStreamNames);
    let class_at = o.len();
    match &event {
        Some(_) => {
            emit_handle_class_with_members(
                o,
                func,
                &fields,
                &SubMembers { copy: "         this.nextEvent = other.nextEvent;\n".to_string(), arm_update: None },
                "",
                frame.as_ref(),
            );
            // Beside outRangeCount, which update reads with it.
            let class = o.split_off(class_at);
            o.push_str(&periodic::after_lines(&class, "private int outRangeCount;", &|pad| {
                format!("{pad}/* The first outRangeCount at which update leaves its fast path: the step\n{pad}   to it lands on a re-sum, or it is the ceiling. */\n{pad}private int nextEvent;\n")
            }));
        }
        None if rare.is_some() => emit_rare_handle_class(o, func, &fields, frame.as_ref()),
        None => emit_handle_class(o, func, &fields, &SubMembers::none(), frame.as_ref()),
    }
    if let Some(ev) = &event {
        let class = o.split_off(class_at);
        o.push_str(&java_event_methods(func, model, ev, &class, stream_fma, enums, registry, helpers, counter));
    }
    o.push_str(&peek_head);
    let step_frame = if rare.is_some() { EventFrame::Hot } else { ev_frame };
    emit_step(o, func, "", model, &step_settings, stream_fma, enums, registry, helpers, counter, step_frame);
    match rare.as_ref().map(|r| &r.body) {
        Some(Some(body)) => emit_rare_step(o, func, body, &model.temps, stream_fma, enums, registry, helpers, counter),
        Some(None) => {
            emit_step(o, func, RARE, model, &step_settings, stream_fma, enums, registry, helpers, counter, EventFrame::Whole);
        }
        None => {}
    }
    let open_at = o.len();
    let sink_frame = emit_open_body(
        o, func, model, body, &fields, &step_settings, stream_fma, enums, registry,
        helpers, counter,
    );
    emit_open_and_fill_internal_wrapper(o, func, true);
    emit_open_wrappers(o, func, true, model.open_needs_last_bar_only(), sink_frame, enums);
    if event.is_some() {
        let opened = o.split_off(open_at);
        o.push_str(&periodic::after_open_count(&opened, &|pad| format!("{pad}sp.runEvents();\n")));
    }
    if let Some(rare) = &rare {
        open_next_event(o, open_at, func, rare, stream_fma, enums, registry, helpers, counter);
    }
    if registry.in_tape_set(&func.name.to_lowercase()) {
        let tier = TapeTier { models: &[model], dual: None, fields: &fields, step_settings: &step_settings };
        emit_tape_entries(o, func, &tier, stream_fma, enums, registry, helpers, counter);
    }
}

/// The periodic event a loop model's step and peek leave out.
fn java_event_cut(model: &StreamModel) -> Option<periodic::EventCut> {
    if model.periodic.is_empty() {
        return None;
    }
    let transition = streaming::build_transition(model, &JavaStreamNames).ok()?;
    periodic::cut(model, &transition, &JavaStreamNames)
}

/// The handle class `class` with `update` taking its fast path only below
/// `nextEvent`, its cold half, `runEvents`, `advance` moving no schedule, and
/// the event's values as static Core methods after the class.
#[allow(clippy::too_many_arguments)]
fn java_event_methods(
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
    let base = method_base(func);
    let cls = stream_class_name(func);
    let multi = has_value_class(func);
    let vt = if multi { "void" } else { out_java_type(func, &func.outputs[0].name) };
    let (sig_bars, fwd_bars) = bar_params(func);
    let (sink, fwd_sink) = if multi { (format!(", {} out", out_class_name(func)), ", out") } else { (String::new(), "") };
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let on_this = |e: &Expr| periodic::rebase_state(&render_expr(e, &ctx, registry, helpers), "sp.", "this.");
    let guard = periodic::live_guard(model, &JavaStreamNames);
    let finite: Vec<String> = streaming::input_array_names(func).iter().map(|b| format!("Double.isFinite({b})")).collect();
    let fast = std::iter::once("this.outRangeCount < this.nextEvent".to_string()).chain(finite).collect::<Vec<_>>().join(" && ");

    let head = format!("      public {vt} update( {sig_bars}{sink} ) {{\n");
    let at = class.find(&head).expect("the handle's update");
    let end = class[at..].find("\n      }\n").expect("update's end") + at + "\n      }\n".len();
    let mut update = head.clone();
    let _ = writeln!(update, "         if( {fast} ) {{");
    update.push_str(&require_sink(func, "            ", "update"));
    let _ = writeln!(update, "            core.{base}StepImpl(this, {fwd_bars});\n            {}", advance_out_range());
    let _ = writeln!(update, "         }} else {{\n            updateEvent({fwd_bars}{fwd_sink});\n         }}");
    if multi {
        update.push_str(&write_out_stmts(func, "out", "this", "         "));
        let _ = writeln!(update, "      }}");
    } else {
        let _ = writeln!(update, "         return {};\n      }}", fresh_value_expr(func, "this"));
    }
    let _ = writeln!(update, "\n      private void runEvents() {{");
    let _ = writeln!(update, "         int nextEvent = INDEX_MAX + 1 - this.outRangeBegIdx;");
    let mut body = String::new();
    for (i, ((due, targets), p)) in ev.calls(model, &JavaStreamNames).into_iter().zip(&model.periodic).enumerate() {
        let due = crate::backends::builtins::strip_unlikely(&due).0.clone();
        let calls: Vec<String> = targets
            .iter()
            .map(|(t, k)| format!("{} = {base}Refresh{}(this);", on_this(t), periodic::refresh_suffix(*k)))
            .collect();
        if let [one] = calls.as_slice() {
            let _ = writeln!(body, "if( {} )\n   {one}", on_this(&due));
        } else {
            let _ = writeln!(body, "if( {} ) {{", on_this(&due));
            for c in &calls {
                let _ = writeln!(body, "   {c}");
            }
            let _ = writeln!(body, "}}");
        }
        let decl = if i == 0 { "int " } else { "" };
        let mask = format!("this.{}", p.mask);
        let residue = p.residue.as_ref().map(|r| format!("this.{r}"));
        let at = periodic::due_residue_text(&format!("this.{}", periodic::ADVANCED), residue.as_deref());
        let next = periodic::next_event_text("this.outRangeCount", &mask, &at);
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
    let _ = writeln!(update, "\n      private void updateEvent( {sig_bars}{sink} ) {{");
    update.push_str(&out_range_ceiling_guard(func, "         ", "update"));
    update.push_str(&require_sink(func, "         ", "update"));
    update.push_str(&finite_bar_check(func, "         ", "update"));
    let _ = writeln!(update, "         core.{base}StepImpl(this, {fwd_bars});\n         {}\n         runEvents();\n      }}", advance_out_range());

    let mut out = String::new();
    out.push_str(&class[..at]);
    out.push_str(&update);
    out.push_str(&class[end..]);
    let adv = out.find("      public void advance() {\n").expect("the handle's advance");
    let count = format!("{}\n", advance_out_range());
    let after = out[adv..].find(&count).expect("advance counts the bar") + adv + count.len();
    out.insert_str(
        after,
        &format!(
            "         this.{}++;\n         if( this.outRangeBegIdx + this.nextEvent <= INDEX_MAX )\n            this.nextEvent++;\n",
            periodic::ADVANCED
        ),
    );
    for (k, event, value) in ev.refreshes() {
        let sfx = periodic::refresh_suffix(k);
        let _ = writeln!(out, "   private static double {base}Refresh{sfx}( {cls} sp )\n   {{");
        for (name, ty) in &streaming::temps_used(&model.temps, &event.body) {
            let (jty, _) = field_type_and_default(ty);
            let _ = writeln!(out, "      {jty} {name};");
        }
        for st in &event.body {
            out.push_str(&render_statement_ctx(st, 6, &ctx, enums, registry, helpers));
        }
        let _ = writeln!(out, "      return {};\n   }}\n", render_expr(value, &ctx, registry, helpers));
    }
    out
}

/// Prefix every non-empty line of `s` with `extra` spaces — cosmetic re-indent
/// of a shared-emitter block nested inside an arm branch (mirrors rust_stream).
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
/// -> `sp.optInTimePeriod`): steps re-derive their predicates from the stored
/// immutable param — no mode tag is ever stored.
fn params_on_state(func: &FuncDef, e: &Expr) -> Expr {
    let params: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    streaming::rewrite_expr(e, &|x| match x {
        Expr::Var(v) if params.contains(&v) => Expr::Var(format!("sp.{v}")),
        other => other,
    })
}

/// Render a C-truthy predicate as a Java boolean condition (the same `!= 0`
/// wrap the shared statement walker applies to `if` conditions).
fn render_predicate(
    e: &Expr,
    ctx: &JavaRenderCtx,
    registry: &Registry,
    helpers: &HelperRegistry,
) -> String {
    let s = render_expr(e, ctx, registry, helpers);
    if super::java::is_boolean_expr(e, helpers) {
        s
    } else {
        format!("({s}) != 0")
    }
}

// ---------------------------------------------------------------------------
// Handle class
// ---------------------------------------------------------------------------

/// The tier-owned members of a handle beyond `fields`: the statements that
/// deep-copy them into a fresh handle. Raw Java; the loop tier owns none and
/// passes [`SubMembers::none`].
struct SubMembers {
    /// Deep-copy statements for the copy constructor.
    copy: String,
    /// What `update` runs in place of the step where the handle's `arm` is set.
    arm_update: Option<String>,
}

impl SubMembers {
    fn none() -> Self {
        Self { copy: String::new(), arm_update: None }
    }
}

/// A rendered peek frame and whether it returns on every path. A terminal
/// frame owns its exits, so the tail read of `cur_*` must NOT follow it:
/// javac rejects the unreachable statement outright (JLS 14.22), and a
/// multi-output frame would skip the caller's sink write instead.
struct PeekFrame {
    body: String,
    terminal: bool,
}

impl PeekFrame {
    fn falls_through(body: String) -> Self {
        Self { body, terminal: false }
    }
}

/// Emit the nested handle class. `subs` holds the tier-owned members
/// (sub-handle copies); loop tier passes [`SubMembers::none`].
fn emit_handle_class(
    o: &mut String,
    func: &FuncDef,
    fields: &[Field],
    subs: &SubMembers,
    frame: Option<&PeekFrame>,
) {
    emit_handle_class_with_members(o, func, fields, subs, "", frame);
}

/// [`emit_handle_class`] with additional raw member declarations (dispatch's
/// `Object sub;`, composed/period-bank sub-handle fields).
fn emit_handle_class_with_members(
    o: &mut String,
    func: &FuncDef,
    fields: &[Field],
    subs: &SubMembers,
    extra_members: &str,
    frame: Option<&PeekFrame>,
) {
    let class = stream_class_name(func);
    let jbase = method_base(func);
    let n = func.name.to_uppercase();

    let _ = writeln!(
        o,
        "   /**\n\
         \x20   * A live {n} stream (unrelated to {{@code java.util.stream}}): one value per\n\
         \x20   * closed bar, bit-identical to {{@link Core#{jbase}}} over the same series.\n\
         \x20   * Open with {{@link Core#{jbase}Open}}; there is no close — the handle is\n\
         \x20   * ordinary heap state, unreferenced handles are simply garbage-collected.\n\
         \x20   * <p>Concurrency: a handle is single-writer — {{@code update}}, {{@code peek}},\n\
         \x20   * {{@code value}} and {{@code clone}} must not race with an {{@code update}} on\n\
         \x20   * the same handle. With no concurrent {{@code update}}, {{@code peek}}/\n\
         \x20   * {{@code value}}/{{@code clone}} never write the stream and may be called\n\
         \x20   * concurrently after safe publication. Independent streams (a\n\
         \x20   * {{@code clone()}} result included) are fully independent.\n\
         \x20   * <p>Not serializable by design: to checkpoint, retain the history and\n\
         \x20   * re-open — the result is bit-identical by contract.\n\
         \x20   */"
    );
    let _ = writeln!(o, "   public static final class {class} {{");
    let _ = writeln!(o, "      private Core core;");
    for (name, jty, _) in fields {
        let _ = writeln!(o, "      private {jty} {name};");
    }
    o.push_str(extra_members);
    // The bars this handle has an output for (issue #241). Two ints
    // rather than an `OutRange`: `update` runs on every bar, so the record is
    // built in the accessor instead of replaced per bar.
    let _ = writeln!(o, "      private int outRangeBegIdx;");
    let _ = writeln!(o, "      private int outRangeCount;");
    let _ = writeln!(o, "\n      private {class}( Core core ) {{ this.core = core; }}");
    let _ = writeln!(
        o,
        "\n      /**\n\
         \x20      * The bars this stream has an output for, in the input series'\n\
         \x20      * coordinates: {{@code [begIdx, begIdx + count)}}.\n\
         \x20      * <p>It is what {{@link Core#{jbase}}} reports over the same bars: the\n\
         \x20      * opener sets it to {{@code (lookback, historyLen - lookback)}}, every\n\
         \x20      * accepted {{@code update}} adds one to the count — a rejected one\n\
         \x20      * changes nothing, and neither does {{@code peek}} — and\n\
         \x20      * {{@code clone()}} carries it verbatim. A plain\n\
         \x20      * {{@code open}} hands back only the last value, a subset of this range,\n\
         \x20      * because the caller chose not to take the fill.\n\
         \x20      * <p>The last bar it can reach is {{@link Core#INDEX_MAX}}; past that\n\
         \x20      * {{@code update}} and {{@code advance}} throw\n\
         \x20      * {{@link IndexOutOfBoundsException}}.\n\
         \x20      */\n\
         \x20     public OutRange outRange() {{ return new OutRange(outRangeBegIdx, outRangeCount); }}",
        jbase = method_base(func)
    );
    let _ = writeln!(
        o,
        "\n      /**\n\
         \x20      * Count one bar this stream was not fed: {{@link #outRange()}} advances\n\
         \x20      * by one and nothing else moves — {vlink} keeps answering the previous\n\
         \x20      * output, which is this bar's output too.\n\
         \x20      * <p>For a bar the caller leaves out: one an {{@code update}} rejected\n\
         \x20      * and that will not be re-fed, or a session with no print. Without it\n\
         \x20      * two handles on one feed drift a bar apart when only one of them skips.\n\
         \x20      * <p>Throws {{@link IndexOutOfBoundsException}} once {{@link #outRange()}}\n\
         \x20      * has reached bar {{@link Core#INDEX_MAX}}, the last one the batch tier\n\
         \x20      * can address and the last this handle will count. {{@code update}}\n\
         \x20      * throws the same there.\n\
         \x20      */\n\
         \x20     public void advance() {{\n\
         {}\
         \x20        {}\n\
         \x20     }}",
        out_range_ceiling_guard(func, "         ", "advance"),
        advance_out_range(),
        vlink = value_link(func)
    );

    // Deep-copy constructor: scalars assign, arrays clone (element-wise for
    // sub-handle arrays via copy_extra), sub-handles copy recursively.
    let _ = writeln!(o, "\n      private {class}( {class} other ) {{");
    let _ = writeln!(o, "         this.core = other.core;");
    emit_field_copies(o, fields);
    o.push_str(&subs.copy);
    // The fork starts from the same produced range and diverges from there.
    let _ = writeln!(o, "         this.outRangeBegIdx = other.outRangeBegIdx;");
    let _ = writeln!(o, "         this.outRangeCount = other.outRangeCount;");
    let _ = writeln!(o, "      }}");

    emit_update_peek_value_copy(o, func, subs, frame);

    let _ = writeln!(o, "   }}");

    // At Core level, a sibling of the stream class: it is the type the CALLER
    // allocates, so it should not need the stream class to name it (#310).
    emit_out_class(o, func);
}

fn emit_field_copies(o: &mut String, fields: &[Field]) {
    for (name, jty, _) in fields {
        if jty.ends_with("[]") {
            let _ = writeln!(o, "         this.{name} = other.{name}.clone();");
        } else {
            let _ = writeln!(o, "         this.{name} = other.{name};");
        }
    }
}

/// The caller-owned sink a multi-output stream writes (batch output order,
/// fields named after the outputs: `outSlowK` → `slowK`).
fn emit_out_class(o: &mut String, func: &FuncDef) {
    if !has_value_class(func) {
        return;
    }
    let cls = out_class_name(func);
    let _ = writeln!(o, "\n   /**");
    let _ = writeln!(
        o,
        "    * The outputs of one {} bar, written by the stream into an object the\n\
         \x20   * CALLER owns. Allocate one and reuse it: {{@code update}}, {{@code peek}}\n\
         \x20   * and {{@code value}} overwrite its fields, so the sink itself costs\n\
         \x20   * nothing per bar.\n\
         \x20   *\n\
         \x20   * <p><b>Its contents are only valid until the next call that writes it.</b>\n\
         \x20   * It is a mutable buffer, not a reading: a reference kept past that call,\n\
         \x20   * or one put in a collection, sees the value change underneath it. Copy the\n\
         \x20   * fields out if the reading has to outlive the call.\n\
         \x20   *\n\
         \x20   * <p>Deliberately no {{@code equals}} or {{@code hashCode}}: a mutable type\n\
         \x20   * with value equality breaks the {{@code HashMap}}/{{@code HashSet}}\n\
         \x20   * invariant the moment a reused instance becomes a key. Compare the fields.\n\
         \x20   */",
        func.name
    );
    let _ = writeln!(o, "   public static final class {cls} {{");
    for out in &func.outputs {
        let desc = func
            .doc
            .as_ref()
            .map_or_else(|| "Output values.".to_string(), |d| super::java_doc::output_desc(out, d));
        let _ = writeln!(o, "      /** {desc} */");
        let _ = writeln!(
            o,
            "      public {} {};",
            out_java_type(func, &out.name),
            value_field_name(&out.name)
        );
    }
    let _ = writeln!(o, "   }}");
}

/// Statements writing the current outputs into a caller-owned sink. `src` names
/// where the values are read from -- `this` for a committed handle, `""` for a
/// peek frame whose outputs are locals.
fn write_out_stmts(func: &FuncDef, sink: &str, src: &str, indent: &str) -> String {
    let mut o = String::new();
    for out in &func.outputs {
        let rhs = if src.is_empty() {
            format!("cur_{}", out.name)
        } else {
            format!("{src}.cur_{}", out.name)
        };
        let _ = writeln!(o, "{indent}{sink}.{} = {rhs};", value_field_name(&out.name));
    }
    o
}

/// The value expression reading the current outputs off a handle variable.
/// The frame's outputs are locals — `cur_<out>` is a state field, so localizing
/// the stores makes it one — which is what `peek` answers with.
fn fresh_value_expr_local(func: &FuncDef) -> String {
    // A multi-output `peek` returns void and writes the caller's sink AFTER the
    // frame, so an early `return` inside the frame would exit having written
    // nothing -- silently, since the value it skips is not in the signature.
    // No shipped multi-output function has such an exit; the day one does, this
    // must grow a sink write per exit rather than the generator emitting it.
    assert_single_output(func, "peek frame early exit");
    format!("cur_{}", func.outputs[0].name)
}

fn fresh_value_expr(func: &FuncDef, handle_var: &str) -> String {
    assert_single_output(func, "value expression");
    format!("{handle_var}.cur_{}", func.outputs[0].name)
}

/// `{@link #value(...)}` spelled for whichever overload this function has: a
/// multi-output handle's is `value(<N>Out)`, and an @link naming a signature
/// that does not exist fails the pom's `-Xdoclint:all,-missing` build gate.
fn value_link(func: &FuncDef) -> String {
    if has_value_class(func) {
        format!("{{@link #value({})}}", out_class_name(func))
    } else {
        "{@link #value()}".to_string()
    }
}

/// The absent-sink rejection, first in the method body. Without it a null sink
/// reaches `update` AFTER the step has committed the bar, so the caller gets a
/// raw NullPointerException and a handle that silently advanced.
fn require_sink(func: &FuncDef, indent: &str, verb: &str) -> String {
    if !has_value_class(func) {
        return String::new();
    }
    format!(
        "{indent}requireArgument(\"{} {verb}\", \"out\", out);\n",
        func.name
    )
}

fn assert_single_output(func: &FuncDef, site: &str) {
    assert!(
        !has_value_class(func),
        "{}: {site} has no multi-output spelling -- those write a caller-owned \
         {} instead of answering a value (#310)",
        func.name,
        out_class_name(func)
    );
}

/// Rule rU4 — the opener's index-pair check read on a live handle, one bar at a
/// time. Why a sub-handle cannot answer it before its parent: rationale rU4 in
/// `docs/spec-conformance.md`.
///
/// `>` and not `>=`: an opener may legally take `INDEX_MAX + 1` bars (rule rS2),
/// so a handle can be born holding the last bar in the domain and it is the NEXT
/// one that has nowhere to go.
///
/// Through `failure(...)`, so the code is spelled here exactly as
/// `requireHistory` spells it for rule rS2 and not as a fourth exception type.
fn out_range_ceiling_guard(func: &FuncDef, indent: &str, verb: &str) -> String {
    format!(
        "{indent}if( this.outRangeBegIdx + this.outRangeCount > INDEX_MAX )\n\
         {indent}   throw failure(\"{} {verb}\", RetCode.OUT_OF_RANGE_END_INDEX);\n",
        func.name
    )
}

/// The one spelling of the `outRange` advance. Unconditional: every site that
/// reaches it has already answered [`out_range_ceiling_guard`], which is what
/// bounds the count.
fn advance_out_range() -> &'static str {
    "this.outRangeCount++;"
}

/// The per-bar finite-input rejection for `update`/`peek`: one `Double.isFinite`
/// per scalar bar input, before the handle's state is touched.
///
/// The streaming tier's half of the boundary contract (see
/// `docs/streaming-api-design.md`). Batch does not filter — it computes on
/// whatever it is handed. A handle cannot do that, because its state is
/// retained: one non-finite bar poisons every recursive accumulator in it for
/// the rest of its life, long after the feed recovers.
///
/// The rejection changes nothing at all — the produced-bar count included.
/// Counting a bar the caller declined to commit is `advance()`'s job.
///
/// `IllegalArgumentException` carrying the same `"<NAME> <what>: "` prefix the
/// open rejections use, so one catch clause covers the whole tier. The
/// condition stays one test; which input failed is worked out only on the throw
/// path, so the accepting path is unchanged.
fn finite_bar_check(func: &FuncDef, indent: &str, what: &str) -> String {
    let bars = streaming::input_array_names(func);
    if bars.is_empty() {
        return String::new();
    }
    let n = base_name(func);
    let conds: Vec<String> = bars.iter().map(|b| format!("!Double.isFinite({b})")).collect();
    let cond = conds.join(" || ");
    let (last, rest) = bars.split_last().expect("non-empty");
    let mut name = format!("\"{last}\"");
    for b in rest.iter().rev() {
        name = format!("!Double.isFinite({b}) ? \"{b}\" : {name}");
    }
    let throw = format!("throw nonFiniteBar(\"{n} {what}\", {name});");
    format!("{indent}if( {cond} )\n{indent}   {throw}\n")
}


fn emit_update_peek_value_copy(o: &mut String, func: &FuncDef, subs: &SubMembers, frame: Option<&PeekFrame>) {
    emit_update_method(o, func, subs.arm_update.as_deref());
    emit_peek_method(o, func, frame);
    emit_value_method(o, func);
    emit_copy_method(o, func);
}

// --- update --------------------------------------------------------------------
fn emit_update_method(o: &mut String, func: &FuncDef, arm_update: Option<&str>) {
    let multi = has_value_class(func);
    let vt = if multi {
        "void".to_string()
    } else {
        out_java_type(func, &func.outputs[0].name).to_string()
    };
    let sink = if multi {
        format!(", {} out", out_class_name(func))
    } else {
        String::new()
    };
    let base = method_base(func);
    let (sig_bars, fwd_bars) = bar_params(func);

    let answers = if multi {
        "writing the new current values into the {@code out} the CALLER owns".to_string()
    } else {
        "returning the new current value".to_string()
    };
    let vlink = value_link(func);
    let _ = writeln!(
        o,
        "\n      /**\n\
         \x20      * Commit one closed bar, {answers}.\n\
         \x20      * <p>Throws {{@link IllegalArgumentException}} if any bar value is not\n\
         \x20      * finite (NaN or an infinity). That check runs before anything is\n\
         \x20      * written, so nothing moves — {{@link #outRange()}} included — and\n\
         \x20      * {vlink} still answers the previous value. Re-feed the bar when a\n\
         \x20      * corrected value arrives, or call {{@link #advance()}} to count it and\n\
         \x20      * carry on; two handles on one feed drift a bar apart if neither\n\
         \x20      * happens.\n\
         \x20      * This is the one place the streaming tier is stricter than\n\
         \x20      * the batch API, which computes on whatever it is given: a handle\n\
         \x20      * retains its state, so a single non-finite bar would poison every\n\
         \x20      * later value it produces.\n\
         \x20      * <p>Throws {{@link IndexOutOfBoundsException}} once {{@link #outRange()}}\n\
         \x20      * has reached bar {{@link Core#INDEX_MAX}}, which no re-feed clears: the\n\
         \x20      * handle has run out of index domain and only a shorter history can\n\
         \x20      * start a new one.\n\
         \x20      */"
    );
    let _ = writeln!(o, "      public {vt} update( {sig_bars}{sink} ) {{");
    // rU4 first, then rU2 before rU3: the index domain ahead of the call's
    // arguments, as an opener answers rS2 ahead of rS4; and an absent sink is a
    // fault in the call, not in the bar.
    o.push_str(&out_range_ceiling_guard(func, "         ", "update"));
    o.push_str(&require_sink(func, "         ", "update"));
    o.push_str(&finite_bar_check(func, "         ", "update"));
    let step = format!("core.{base}StepImpl(this, {fwd_bars});");
    let _ = match arm_update {
        Some(arm) => writeln!(o, "         if( this.arm != null ) {{\n{arm}         }} else {{\n            {step}\n         }}"),
        None => writeln!(o, "         {step}"),
    };
    // After the step, so a bar the step throws out of is not counted.
    let _ = writeln!(o, "         {}", advance_out_range());
    if multi {
        o.push_str(&write_out_stmts(func, "out", "this", "         "));
    } else {
        let _ = writeln!(o, "         return {};", fresh_value_expr(func, "this"));
    }
    let _ = writeln!(o, "      }}");
}

// --- peek ------------------------------------------------------------------------
fn emit_peek_method(o: &mut String, func: &FuncDef, frame: Option<&PeekFrame>) {
    let class = stream_class_name(func);
    let multi = has_value_class(func);
    let vt = if multi {
        "void".to_string()
    } else {
        out_java_type(func, &func.outputs[0].name).to_string()
    };
    let sink = if multi {
        format!(", {} out", out_class_name(func))
    } else {
        String::new()
    };
    let (sig_bars, _) = bar_params(func);
    let verb = if multi { "write" } else { "return" };

    let _ = writeln!(
        o,
        "\n      /**\n\
         \x20      * Evaluate a forming bar without committing — bit-identical to what the\n\
         \x20      * next {{@code update}} with the same bar would {verb} — the same\n\
         \x20      * transition, with every store it would make carried in a local instead.\n\
         \x20      * Never writes this handle, so peeks may run concurrently with each other.\n\
         \x20      * <p>It counts no bar, so it keeps answering past the\n\
         \x20      * {{@link Core#INDEX_MAX}} ceiling {{@code update}} stops at.\n\
         \x20      */"
    );
    let _ = writeln!(o, "      public {vt} peek( {sig_bars}{sink} ) {{");
    // Ahead of the frame, not left to the transition: a rejected bar must not
    // run any of it.
    o.push_str(&require_sink(func, "         ", "peek"));
    o.push_str(&finite_bar_check(func, "         ", "peek"));
    let frame = frame.expect("every tier emits a peek frame");
    let _ = writeln!(o, "         {class} sp = this;");
    o.push_str(&frame.body);
    if frame.terminal {
        assert!(!multi, "a terminal peek frame would skip the caller's sink write");
    } else if multi {
        o.push_str(&write_out_stmts(func, "out", "", "         "));
    } else {
        let _ = writeln!(o, "         return {};", fresh_value_expr_local(func));
    }
    let _ = writeln!(o, "      }}");
}

// --- value -----------------------------------------------------------------------
fn emit_value_method(o: &mut String, func: &FuncDef) {
    let multi = has_value_class(func);
    let vt = if multi {
        "void".to_string()
    } else {
        out_java_type(func, &func.outputs[0].name).to_string()
    };
    let sink = if multi { format!(" {} out ", out_class_name(func)) } else { String::new() };
    let (past_verb, write_note) = if multi {
        ("wrote", " Overwrites {@code out}.")
    } else {
        ("returned", "")
    };

    let _ = writeln!(
        o,
        "\n      /**\n\
         \x20      * The value at the last bar this stream counted — the bar\n\
         \x20      * {{@link #outRange()}} ends on. The last history bar right after open,\n\
         \x20      * then whatever the latest accepted {{@code update}} {past_verb}.\n\
         \x20      * A pure field read; {{@code peek}} does not change it.{write_note}\n\
         \x20      */"
    );
    let _ = writeln!(o, "      public {vt} value({sink}) {{");
    o.push_str(&require_sink(func, "         ", "value"));
    if multi {
        o.push_str(&write_out_stmts(func, "out", "this", "         "));
    } else {
        let _ = writeln!(o, "         return {};", fresh_value_expr(func, "this"));
    }
    let _ = writeln!(o, "      }}");
}

// --- copy ------------------------------------------------------------------------
fn emit_copy_method(o: &mut String, func: &FuncDef) {
    let class = stream_class_name(func);

    let _ = writeln!(
        o,
        "\n      /**\n\
         \x20      * An independent fork of this stream: both evolve separately from here\n\
         \x20      * on. Buffers are copied and sub-streams cloned recursively; the\n\
         \x20      * {{@link Core}} reference is shared, since a {{@code Core}} is immutable\n\
         \x20      * for a stream's lifetime.\n\
         \x20      *\n\
         \x20      * <p>Not the {{@code Cloneable}} protocol: this calls a copy constructor,\n\
         \x20      * never {{@code super.clone()}}, so it throws nothing.\n\
         \x20      *\n\
         \x20      * @return an independent stream at the same bar\n\
         \x20      */"
    );
    let _ = writeln!(o, "      @Override");
    let _ = writeln!(o, "      public {class} clone() {{");
    let _ = writeln!(o, "         return new {class}(this);");
    let _ = writeln!(o, "      }}");
}

// ---------------------------------------------------------------------------
// StepImpl
// ---------------------------------------------------------------------------

/// Build the render context for stream-owned code (step bodies, captures).
/// Java needs no type-inference oracle — only the FMA sets matter here; the
/// address-of sets are empty (transitions carry no out-params).
fn stream_ctx<'a>(
    empty: &'a HashSet<String>,
    counter: &'a Cell<usize>,
    fma_sets: &'a FmaVarSets,
    enums: &HashMap<String, EnumDef>,
) -> JavaRenderCtx<'a> {
    JavaRenderCtx {
        single_precision: false,
        address_of_vars: empty,
        double_address_of_vars: empty,
        float_input_params: empty,
        inline_counter: counter,
        fma: Some(fma_sets),
        key_slots: None,
        // Open code transcribes the batch prefix, which may compare a setting
        // or an MA type to an `enums.yaml` constant.
        matype_map: build_matype_map(enums, crate::ir::Lang::Java),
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
pub(super) fn localize_state_writes(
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
    let st = streaming::identity_peek_branch(model, &JavaStreamNames)?;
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
                value: Some(Expr::Var(fresh_value_expr_local(func))),
            }),
            other => Some(other),
        },
    ))
}


/// The dispatch tier's peek frame: the step's switch with each arm entering the
/// callee's PUBLIC `peek`. The sub-handle is only read, which is the point —
/// nothing here commits, so there is no copy to make.
fn build_dispatch_peek_frame(
    func: &FuncDef,
    dp: &streaming::DispatchPlan,
    outputs: &[String],
    bar_args: &str,
    registry: &Registry,
) -> PeekFrame {
    // Arms return straight out of the switch rather than accumulating, to keep
    // the frame under C2's default `FreqInlineSize` (325 bytes of bytecode):
    // over it, every caller holding an MA sub-handle loses inlining. The
    // accumulating shape measured 345, this one 286, and each further MAType
    // arm costs 16.
    let terminal = func.outputs.len() == 1;
    let mut f = String::new();
    if !terminal {
        for out in &func.outputs {
            let jty = out_java_type(func, &out.name);
            let zero = if jty == "int" { "0" } else { "0.0" };
            let _ = writeln!(f, "         {jty} cur_{} = {zero};", out.name);
        }
    }
    let _ = writeln!(f, "         Object sub = sp.sub;\n         switch( sp.arm )\n         {{");
    if let Some(idp) = &dp.identity {
        let _ = writeln!(f, "         case {IDENTITY_TAG}:");
        if terminal {
            let (_, inp) = &idp.pairs[0];
            let _ = writeln!(f, "            return {inp};");
        } else {
            for (out, inp) in &idp.pairs {
                let _ = writeln!(f, "            cur_{out} = {inp};");
            }
            let _ = writeln!(f, "            return {};", fresh_value_expr_local(func));
        }
    }
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let label = arm_tag(dp, arm);
        let cls = callee_stream_class(registry, &arm.callee);
        let ocls = callee_out_class(registry, &arm.callee);
        let _ = writeln!(f, "         case {label}: {{");
        let mut returned = false;
        if arm.out_map.len() == 1 {
            let streaming::OutSlot::Forward(k) = arm.out_map[0] else {
                panic!("single-output arm cannot discard its only slot")
            };
            let call = format!("(({cls}) sub).peek({bar_args})");
            if terminal {
                let _ = writeln!(f, "            return {call};");
                returned = true;
            } else {
                let _ = writeln!(f, "            cur_{} = {call};", outputs[k]);
            }
        } else {
            let _ = writeln!(
                f,
                "            {ocls} subValue = new {ocls}();\n\
                 \x20           (({cls}) sub).peek({bar_args}, subValue);"
            );
            for (i, slot) in arm.out_map.iter().enumerate() {
                if let streaming::OutSlot::Forward(k) = slot {
                    let field = callee_value_field(registry, &arm.callee, i);
                    if terminal {
                        let _ = writeln!(f, "            return subValue.{field};");
                        returned = true;
                    } else {
                        let _ = writeln!(f, "            cur_{} = subValue.{field};", outputs[*k]);
                    }
                }
            }
        }
        if terminal {
            // Without a forwarded slot the arm emits no exit at all and falls
            // into the next case, which casts this arm's sub-handle to the next
            // arm's class.
            assert!(returned, "dispatch arm {label} forwards no output");
        } else {
            let _ = writeln!(f, "            break;");
        }
        let _ = writeln!(f, "         }}");
    }
    let _ = writeln!(f, "         default:");
    let _ = writeln!(
        f,
        "            throw new IllegalStateException(\"unreachable: open rejects arms without a sub-stream\");"
    );
    let _ = writeln!(f, "         }}");
    PeekFrame { body: f, terminal }
}

fn call_text(call: &Expr) -> &str {
    let Expr::Var(text) = call else { unreachable!("a call is spelled as a name") };
    text
}

/// Whether a peek is cheaper with its rescans in methods of their own: a rescan
/// left inside takes registers from every call. Not where the peek also carries
/// averages, which C2 then keeps on the stack across the call
/// (SMI: 9% slower).
fn rescans_apart(body: &[Statement], state: &BTreeSet<String>) -> bool {
    let averages = body.iter().any(|s| {
        let Statement::Assign { target: Expr::Var(v), value, .. } = s else { return false };
        state.contains(v) && super::local_init::names_in(&[Statement::Return { value: Some(value.clone()) }]).contains(v)
    });
    !averages && body.iter().any(rescans)
}

/// A loop that looks for a new extreme where the old one left the window.
fn rescans(s: &Statement) -> bool {
    matches!(s, Statement::While { condition: Expr::BinOp(l, BinOp::Less, _), .. } if matches!(l.as_ref(), Expr::PreIncrement(_)))
        || streaming::nested_bodies(s).0.iter().any(|b| b.iter().any(rescans))
}

/// Whether another function's stream holds `func`'s and reads two or more outputs
/// of its peek through a result object.
fn is_held_tuple(func: &FuncDef, registry: &Registry) -> bool {
    func.outputs.len() >= 2 && registry.is_tuple_sub(&func.name.to_lowercase(), crate::ir::Lang::Java)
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
        func, model, &JavaStreamNames, fields, step_settings, stream_fma, enums, registry, helpers,
        counter, indent, predeclared, EventFrame::Whole, None,
    )
}

/// One model's peek frame: the transition rewritten to commit nothing, run
/// against the live handle at `indent`. `None` where it cannot be built, which
/// the caller turns into a panic — every tier emits a frame. `outlined` takes the
/// methods the frame's long parts move to: an arm holding a loop or, in a peek
/// held for its tuple, the start of the frame where one double is all it leaves
/// behind.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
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
    outlined: Option<&mut String>,
) -> Option<String> {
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
    let body_ir = super::block_extremes::compared(body_ir);
    // The transition's own early exit — the param-degenerate identity
    // short-circuit — is valueless, because a step returns `void`. Inline in
    // `peek` it exits a method that answers a value.
    let body_ir = streaming::rewrite_stmts(&body_ir, &|e| e, &|st| match st {
        Statement::Return { value: None } => Some(Statement::Return {
            value: Some(Expr::Var(fresh_value_expr_local(func))),
        }),
        other => Some(other),
    });
    let types: HashMap<&str, &str> =
        fields.iter().map(|(n, t, _)| (n.as_str(), t.as_str())).collect();

    // A peek commits nothing, so the previous bar's output is never an input
    // to the transition (issue #343): only what the frame may read before
    // writing it takes a value here.
    let outputs: BTreeSet<String> = func.outputs.iter().map(|o| format!("cur_{}", o.name)).collect();
    let frame_locals: BTreeSet<String> = model.temps.iter().map(|(n, _)| n.clone())
        .chain(locals.iter().filter(|n| !predeclared.contains(*n)).cloned())
        .chain(pt.shadows.iter().flat_map(|sh| [sh.slot_var.clone(), sh.val_var.clone()]))
        .chain(pt.slot_temps.iter().cloned())
        .collect();
    let read_at_end: BTreeSet<String> = outputs.union(predeclared).cloned().collect();
    let body_ir = super::local_init::drop_dead_stores(&body_ir, &frame_locals, &read_at_end);
    let text = |body_ir: &[Statement], outputs: &BTreeSet<String>, indent: usize, counter: &Cell<usize>| -> Option<String> {
        let pad = " ".repeat(indent);
        let mut out = String::new();
        let mentioned = super::local_init::names_in(body_ir);
        let unassigned = super::local_init::read_unassigned(body_ir, outputs, outputs);
        let value = |name: &str, v: &str| if unassigned.contains(name) { format!(" = {v}") } else { String::new() };
        for (name, ty) in &streaming::temps_used(&model.temps, body_ir) {
            let (jty, default) = field_type_and_default(ty);
            let _ = writeln!(out, "{pad}{jty} {name}{};", value(name, &default));
        }
        for name in &locals {
            if predeclared.contains(name) || !(mentioned.contains(name) || outputs.contains(name)) {
                continue;
            }
            let jty = types.get(name.as_str()).copied()?;
            // A Java array field is a reference: taking it plain would write the
            // handle through it.
            let init = if jty.ends_with("[]") { format!("sp.{name}.clone()") } else { format!("sp.{name}") };
            let _ = writeln!(out, "{pad}{jty} {name}{};", value(name, &init));
        }
        for (k, sh) in pt.shadows.iter().enumerate() {
            let (t, z) = if sh.int_elem { ("int", "0") } else { ("double", "0.0") };
            if streaming::declares_slot(&pt.shadows, k) && mentioned.contains(&sh.slot_var) {
                let _ = writeln!(out, "{pad}int {}{};", sh.slot_var, value(&sh.slot_var, "-1"));
            }
            if mentioned.contains(&sh.val_var) {
                let _ = writeln!(out, "{pad}{t} {}{};", sh.val_var, value(&sh.val_var, z));
            }
        }
        for t in pt.slot_temps.iter().filter(|t| mentioned.contains(*t)) {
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
        for s in body_ir {
            out.push_str(&render_statement_ctx(s, indent, &ctx, enums, registry, helpers));
        }
        Some(out)
    };
    let held = is_held_tuple(func, registry);
    let state = locals.iter().cloned().collect();
    if let Some(o) = outlined.filter(|_| held || rescans_apart(&body_ir, &state)) {
        let (base, class, (sig_bars, fwd_bars)) = (method_base(func), stream_class_name(func), bar_params(func));
        let call = |method: &str| Expr::Var(format!("core.{base}Peek{method}(sp, {fwd_bars})"));
        let mut method = |name: &str, body: &[Statement], result: &str| -> Option<()> {
            let result = BTreeSet::from([result.to_string()]);
            let body = super::local_init::drop_dead_stores(body, &frame_locals, &result);
            let returned = result.first()?;
            let declared = if predeclared.contains(returned) {
                assert_eq!(out_java_type(func, returned), "double", "{}: peek is cut at a double", func.name);
                let kept = super::local_init::read_unassigned(&body, &result, &result).contains(returned);
                format!("      double {returned}{};\n", if kept { " = 0.0" } else { "" })
            } else {
                String::new()
            };
            let kind = types.get(returned.as_str()).copied().unwrap_or("double");
            let why = if held {
                "so that C2 inlines the rest of it where it is hot,\n      and drops the `out` of a stream that holds this one"
            } else {
                "for C2: a rescan inside it takes registers from every call"
            };
            let _ = write!(
                o,
                "   /* Apart from peek {why}. */\n   \
                 private {kind} {base}Peek{name}( {class} sp, {sig_bars} )\n   {{\n{declared}{}      return {returned};\n   }}\n",
                text(&body, &result, 6, counter)?,
            );
            Some(())
        };
        let arm_name = |result: &str| format!("Arm{}{}", result[..1].to_uppercase(), &result[1..]);
        let (rest, arms) = super::local_init::outline_loop_arms(&body_ir, &frame_locals, &read_at_end, &|r| call(&arm_name(r)));
        if !arms.is_empty() {
            for arm in &arms {
                method(&arm_name(&arm.result), &arm.body, &arm.result)?;
            }
            return text(&rest, &outputs, indent, counter);
        }
        if !held {
            return text(&body_ir, &outputs, indent, counter);
        }
        let bars = streaming::input_array_names(func);
        if let Some(cut) = super::local_init::single_result_cut(&body_ir, &frame_locals, &read_at_end, &|v| bars.iter().any(|b| b == v)) {
            method("Head", &cut.head, &cut.result)?;
            // Ahead of the frame's own loads, which a call after them would spill.
            let store = Statement::Assign { target: Expr::Var(cut.result.clone()), value: call("Head"), compound: false };
            let rest = text(&[&[store][..], &cut.rest].concat(), &outputs, indent, counter)?;
            let pad = " ".repeat(indent);
            let (declared, stored) = (format!("{pad}double {};\n", cut.result), format!("{pad}{} = {};\n", cut.result, call_text(&call("Head"))));
            if !rest.contains(&declared) {
                return Some(rest);
            }
            let rest = rest.replacen(&declared, "", 1).replacen(&stored, "", 1);
            return Some(format!("{pad}double {}{rest}", stored.trim_start()));
        }
    }
    text(&body_ir, &outputs, indent, counter)
}

#[allow(clippy::too_many_arguments)]
fn emit_step(
    o: &mut String,
    func: &FuncDef,
    which: &str,
    model: &StreamModel,
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    ev: EventFrame,
) {
    emit_step_sig(o, func, which);
    emit_step_body(
        o, func, model, step_settings, stream_fma, enums, registry, helpers, counter, 6, None, ev,
    );
    let _ = writeln!(o, "   }}");
}

/// The step signature line, shared by every tier (dispatch/period-bank steps
/// hand-roll their bodies but keep the identical surface).
fn emit_step_sig(o: &mut String, func: &FuncDef, which: &str) {
    let base = method_base(func);
    let class = stream_class_name(func);
    let (sig_bars, _) = bar_params(func);
    let _ = writeln!(o, "   private void {base}{which}StepImpl( {class} sp, {sig_bars} )\n   {{");
}

/// One model's per-bar step body at a given indent: temp decls, the
/// candle-snapshot unpacking, and the rendered transition. Called
/// once by the loop tier (indent 6) and once per arm by the dual-mode step.
#[allow(clippy::too_many_arguments)]
fn emit_step_body(
    o: &mut String,
    _func: &FuncDef,
    model: &StreamModel,
    step_settings: &BTreeSet<String>,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    indent: usize,
    tape: Option<&streaming::TapeNames>,
    ev: EventFrame,
) {
    let pad = " ".repeat(indent);
    let tape_names = tape.map(|t| JavaTapeNames(t.clone()));
    let names: &dyn streaming::NameMap = match &tape_names {
        Some(t) => t,
        None => &JavaStreamNames,
    };
    let transition = streaming::build_transition(model, names)
        .unwrap_or_else(|e| panic!("streaming transition: {e}"));
    let transition = periodic::frame_transition(model, transition, names, ev);
    let unassigned = super::local_init::read_unassigned(&transition, &BTreeSet::new(), &BTreeSet::new());
    let mut temps = streaming::step_temps(model, tape);
    if ev == EventFrame::Hot {
        temps = streaming::temps_used(&temps, &transition);
    }
    for (name, ty) in &temps {
        let (jty, default) = field_type_and_default(ty);
        let value = if unassigned.contains(name) { format!(" = {default}") } else { String::new() };
        let _ = writeln!(o, "{pad}{jty} {name}{value};");
    }
    // Candle settings from the open-time snapshot (never the live objects).
    for s in step_settings {
        let _ = writeln!(o, "{pad}int {s}_rangeType = sp.cs_{s}_rangeType;");
        let _ = writeln!(o, "{pad}int {s}_avgPeriod = sp.cs_{s}_avgPeriod;");
        let _ = writeln!(o, "{pad}double {s}_factor = sp.cs_{s}_factor;");
    }

    // The tape step counts the bar after the body, so an exit inside it would
    // leave the count behind.
    assert!(
        tape.is_none() || !has_return(&transition),
        "{}: a tape step cannot render an early exit",
        model.func.name
    );
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    for s in &transition {
        o.push_str(&render_statement_ctx(s, indent, &ctx, enums, registry, helpers));
    }
}

/// The identity short-circuit at the top of a dual-mode step, above the mode
/// predicate — the one place it belongs, since it holds for the whole function
/// (the arms are marked `identity_hoisted`, so they no longer carry a copy).
fn emit_identity_step_branch(
    o: &mut String,
    model: &StreamModel,
    ctx: &JavaRenderCtx,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    indent: usize,
) {
    if let Some(s) = streaming::identity_step_branch(model, &JavaStreamNames) {
        o.push_str(&render_statement_ctx(&s, indent, ctx, enums, registry, helpers));
    }
}

pub(super) fn has_return(stmts: &[Statement]) -> bool {
    let found = Cell::new(false);
    streaming::rewrite_stmts(stmts, &|e| e, &|st| {
        if matches!(st, Statement::Return { .. }) {
            found.set(true);
        }
        Some(st)
    });
    found.get()
}

// ---------------------------------------------------------------------------
// Tape entries (#445): the step, peek and detach a period bank drives each slot
// through, every slot reading its price history from the bank's one tape.
// ---------------------------------------------------------------------------

/// The tape frame's parameters, after the handle.
const TAPE_PARAMS: &str = "double[] tape, int tapeBase, int tapeMask";

/// A Loop or DualMode tier as its tape entries need it.
struct TapeTier<'a> {
    models: &'a [&'a StreamModel<'a>],
    dual: Option<&'a streaming::DualModePlan<'a>>,
    fields: &'a [Field],
    step_settings: &'a BTreeSet<String>,
}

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

/// The return type and trailing sink parameter of a tape peek: the shape of the
/// function's own `peek`. The step has no sink: it commits, so a multi-output
/// caller reads the handle's `cur_*`.
fn tape_value_shape(func: &FuncDef) -> (&'static str, String) {
    if has_value_class(func) {
        ("void", format!(", {} out", out_class_name(func)))
    } else {
        ("double", String::new())
    }
}

/// `<n>StepTape`, `<n>PeekTape` and `<n>TapeDetach` of a Loop or DualMode
/// function a period bank steps. The step does none of `update`'s checks, which
/// the bank has made; the peek only reads the tape. A function none of whose
/// models keeps history of the input delegates to its ordinary step and peek.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_tape_entries(
    o: &mut String,
    func: &FuncDef,
    tier: &TapeTier,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let base = method_base(func);
    let class = stream_class_name(func);
    let (sig_bars, fwd_bars) = bar_params(func);
    let input = tape_input(func);
    let tape = streaming::TapeNames::new(&input);
    let mut detach: Vec<String> = Vec::new();
    for m in tier.models {
        streaming::check_tape_eligible(m, &input).unwrap_or_else(|e| panic!("{e}"));
        let n = &JavaStreamNames;
        for r in streaming::tape_covered_rings(m, &input) {
            let (buf, cap) = (streaming::NameMap::ring_buf(n, &r.var, &input), streaming::NameMap::ring_cap(n, &r.var));
            detach.push(format!("      {buf} = new double[0];"));
            detach.push(format!("      if( {cap} > reach ) {{\n         reach = {cap};\n      }}"));
        }
        for w in streaming::tape_covered_windows(m, &input) {
            let (buf, cap) = (streaming::NameMap::win_buf(n, &w.var, &input), streaming::NameMap::win_cap(n, &w.var));
            detach.push(format!("      {buf} = new double[0];"));
            detach.push(format!("      if( {cap} - 1 > reach ) {{\n         reach = {cap} - 1;\n      }}"));
        }
    }
    let mut seen = BTreeSet::new();
    detach.retain(|l| seen.insert(l.clone()));
    let (ret, sink) = tape_value_shape(func);
    let multi = has_value_class(func);
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let pred = tier.dual.map(|d| render_predicate(&params_on_state(func, &d.predicate), &ctx, registry, helpers));
    let event = registry.tape_event(&func.name.to_lowercase());

    // --- StepTape -------------------------------------------------------------
    let _ = writeln!(
        o,
        "   private {ret} {base}StepTape( {class} sp, {TAPE_PARAMS}, {sig_bars} )\n   {{"
    );
    if detach.is_empty() {
        let rare = match tier.dual {
            Some(d) => periodic::rare_mode(d, &JavaStreamNames),
            None => periodic::rare_exit(tier.models[0], &JavaStreamNames),
        };
        if let Some(rare) = rare {
            let guard = render_predicate(&params_on_state(func, &rare.guard), &ctx, registry, helpers);
            let _ = writeln!(o, "      if( {guard} )\n         {base}{RARE}StepImpl(sp, {fwd_bars});\n      else\n         {base}StepImpl(sp, {fwd_bars});");
        } else {
            let _ = writeln!(o, "      {base}StepImpl(sp, {fwd_bars});");
        }
    } else if let Some(pred) = &pred {
        let _ = writeln!(o, "      if( {pred} ) {{");
        emit_step_body(o, func, tier.models[0], tier.step_settings, stream_fma, enums, registry, helpers, counter, 9, Some(&tape), EventFrame::Whole);
        let _ = writeln!(o, "      }} else {{");
        emit_step_body(o, func, tier.models[1], tier.step_settings, stream_fma, enums, registry, helpers, counter, 9, Some(&tape), EventFrame::Whole);
        let _ = writeln!(o, "      }}");
    } else {
        let ev = if event { EventFrame::Hot } else { EventFrame::Whole };
        emit_step_body(o, func, tier.models[0], tier.step_settings, stream_fma, enums, registry, helpers, counter, 6, Some(&tape), ev);
    }
    let _ = writeln!(o, "      sp.outRangeCount++;");
    if !multi {
        let _ = writeln!(o, "      return {};", fresh_value_expr(func, "sp"));
    }
    let _ = writeln!(o, "   }}");
    if event {
        emit_tape_event(o, func, tier.models[0], &tape, stream_fma, enums, registry, helpers, counter);
    }

    // --- PeekTape -------------------------------------------------------------
    let _ = writeln!(
        o,
        "   private {ret} {base}PeekTape( {class} sp, {TAPE_PARAMS}, {sig_bars}{sink} )\n   {{"
    );
    if detach.is_empty() {
        if multi {
            let _ = writeln!(o, "      sp.peek({fwd_bars}, out);");
        } else {
            let _ = writeln!(o, "      return sp.peek({fwd_bars});");
        }
    } else {
        let names = JavaTapeNames(tape.clone());
        let ev = if event { EventFrame::Hot } else { EventFrame::Whole };
        let frame = |model: &StreamModel, indent: usize, predeclared: &BTreeSet<String>| {
            peek_frame_arm_named(
                func, model, &names, tier.fields, tier.step_settings, stream_fma, enums, registry,
                helpers, counter, indent, predeclared, ev, None,
            )
            .unwrap_or_else(|| panic!("{}: no tape peek frame", func.name))
        };
        if let Some(pred) = &pred {
            let outs: BTreeSet<String> = func.outputs.iter().map(|x| format!("cur_{}", x.name)).collect();
            for out in &func.outputs {
                let jty = out_java_type(func, &out.name);
                let zero = if jty == "int" { "0" } else { "0.0" };
                let _ = writeln!(o, "      {jty} cur_{} = {zero};", out.name);
            }
            let _ = writeln!(o, "      if( {pred} ) {{");
            o.push_str(&frame(tier.models[0], 9, &outs));
            let _ = writeln!(o, "      }} else {{");
            o.push_str(&frame(tier.models[1], 9, &outs));
            let _ = writeln!(o, "      }}");
        } else {
            o.push_str(&frame(tier.models[0], 6, &BTreeSet::new()));
        }
        if multi {
            o.push_str(&write_out_stmts(func, "out", "", "      "));
        } else {
            let _ = writeln!(o, "      return {};", fresh_value_expr_local(func));
        }
    }
    let _ = writeln!(o, "   }}");

    // --- TapeDetach -----------------------------------------------------------
    let _ = writeln!(o, "   private int {base}TapeDetach( {class} sp )\n   {{");
    if detach.is_empty() {
        let _ = writeln!(o, "      return 0;");
    } else {
        let _ = writeln!(o, "      int reach = 0;");
        for l in &detach {
            let _ = writeln!(o, "{l}");
        }
        let _ = writeln!(o, "      return reach;");
    }
    let _ = writeln!(o, "   }}");
}


/// `<n>TapeEvent`: the event a bank runs after `<n>StepTape` when its
/// countdown runs out, with `tapeBase` where the next bar goes; returns how
/// many later steps may skip it.
#[allow(clippy::too_many_arguments)]
fn emit_tape_event(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    tape: &streaming::TapeNames,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let base = method_base(func);
    let class = stream_class_name(func);
    let names = JavaTapeNames(tape.clone());
    let transition = streaming::build_transition(model, &names).unwrap_or_else(|e| panic!("streaming transition: {e}"));
    let ev = periodic::cut(model, &transition, &names).expect("a tape event is cut");
    let (ev_body, target, value) = ev.single();
    let p = &model.periodic[0];
    let mask = streaming::NameMap::state(&names, &p.mask);
    let count = streaming::NameMap::out_count(&names);
    let mut then_body = ev_body.to_vec();
    then_body.push(Statement::Assign { target: target.clone(), value: value.clone(), compound: false });
    let due = periodic::due(model, &names).expect("a tape event is periodic");
    let event = Statement::If { condition: due, then_body, else_body: Vec::new(), cond_comments: Vec::new() };
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let _ = writeln!(o, "   private static int {base}TapeEvent( {class} sp, {TAPE_PARAMS} )\n   {{");
    for (name, ty) in &streaming::temps_used(&model.temps, ev_body) {
        let (jty, _) = field_type_and_default(ty);
        let _ = writeln!(o, "      {jty} {name};");
    }
    o.push_str(&render_statement_ctx(&event, 6, &ctx, enums, registry, helpers));
    let advanced = streaming::NameMap::state(&names, periodic::ADVANCED);
    let _ = writeln!(o, "      int next = {count} + 1;\n      return {};\n   }}", periodic::steps_to_due_text("next", &mask, &advanced));
}

// ---------------------------------------------------------------------------
// Open transcription
// ---------------------------------------------------------------------------

/// Map a batch return-code variable for the open body. Early SUCCESS returns
/// (the no-data guard) become
/// `InsufficientHistory` — the wrapper types it as
/// `InsufficientHistoryException`. Everything else passes through (BAD_PARAM /
/// ALLOC_ERR / INTERNAL_ERROR render natively; `retCode` locals propagate a
/// failed cross-call).
pub(super) fn map_open_return(v: &str) -> String {
    match v {
        "SUCCESS" | "TA_SUCCESS" => "InsufficientHistory".to_string(),
        other => other.to_string(),
    }
}

/// Transcribe a batch body region for the Java open: output-array writes to
/// `lastValue_*` scalars (Scalar) or kept (Fill), previous-output feedback
/// reads to `lastValue_*` (Scalar), early-success returns mapped, the final
/// top-level return dropped (capture + `return RetCode.SUCCESS` replace it),
/// and the body's own dead identity branch deleted (its whole-range copies
/// reference output arrays that do not exist in Scalar mode).
pub(super) fn build_open_body_java(model: &StreamModel, body: &[Statement]) -> Vec<Statement> {
    open_body_java(model, body, true)
}

/// [`build_open_body_java`], every output index left plain unless `strided`.
fn open_body_java(model: &StreamModel, body: &[Statement], strided: bool) -> Vec<Statement> {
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

/// The open-body emitter: `private RetCode <base>OpenImpl(sp, in..., startIdx,
/// opts..., outBegIdx, outNBElement, outs..., outStride)` for a merged tier
/// (`Core`), or the exempt tiers' `OpenImpl` / `OpenAndFillImpl` signatures. `body` is the
/// transcribed batch region (loop tier: `model.body`; dual-mode:
/// `prologue ++ general arm ++ epilogue`). Answers whether it also emitted a
/// sink frame.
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
    let open_body = cleanup_open_body(&build_open_body_java(model, body), registry);
    super::java::emit_inside_jit_limit(o, counter, |o| {
        emit_open_body_sig(o, func, OutMode::Core);
        emit_open_prologue(o, func, &open_body, model, enums, registry, helpers, counter, stream_fma);
        emit_identity_fast_path(o, func, model, fields, registry, helpers, stream_fma, counter, enums);
        emit_open_region(o, func, &open_body, enums, registry, helpers, counter, stream_fma, &[], &HashSet::new());
        let cur_source = CurSource::StridedArray;
        emit_capture(
            o, func, model, &model.state, step_settings, registry, helpers, stream_fma, counter, Some(cur_source), "", enums,
        );
        let _ = writeln!(o, "      return RetCode.SUCCESS;");
        let _ = writeln!(o, "   }}");
    });
    let Some(sink) = sink else { return false };
    emit_sink_frame(o, func, model, &sink, step_settings, stream_fma, enums, registry, helpers, counter);
    true
}

/// An opener's stride-0 body, from [`super::open_frames::sink_body`]
/// over its unstrided body. `None` leaves stride 0 to the strided body.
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
    let fill = cleanup_open_body(&open_body_java(model, body, false), registry);
    let outputs: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let pure = |n: &str| super::open_frames::is_pure_call(n, helpers);
    super::open_frames::sink_body(&fill, &outputs, &pure)
}

/// `<base>OpenSinkFrame`: `OpenInternal`'s opener, which runs `OpenImpl`'s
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
    super::java::emit_inside_jit_limit(o, counter, |o| {
        emit_frame_sig(o, func);
        emit_body_decls(o, func, sink);
        emit_open_head(o, func, &model.outputs);
        emit_open_validation(o, func, OutMode::Core, enums);
        emit_anchor_guard(o);
        emit_extras_and_candle(o, func, sink, registry, helpers, counter, stream_fma, enums);
        emit_open_region(o, func, sink, enums, registry, helpers, counter, stream_fma, &[], &HashSet::new());
        emit_capture(
            o, func, model, &model.state, step_settings, registry, helpers, stream_fma, counter, Some(CurSource::Sink), "", enums,
        );
        let _ = writeln!(o, "      return RetCode.SUCCESS;");
        let _ = writeln!(o, "   }}");
    });
}

/// The sink frame's signature: the merged one without the stride.
fn emit_frame_sig(o: &mut String, func: &FuncDef) {
    let mut params: Vec<String> = vec![format!("{} sp", stream_class_name(func))];
    for input in streaming::input_array_names(func) {
        params.push(format!("double {input}[]"));
    }
    params.push("int startIdx".to_string());
    for p in &func.optional_inputs {
        params.push(format!("{} {}", opt_param_java_type(&p.param_type), p.name));
    }
    params.push("MInteger outBegIdx".to_string());
    params.push("MInteger outNBElement".to_string());
    for out in &func.outputs {
        params.push(format!("{} {}[]", out_java_type(func, &out.name), out.name));
    }
    let _ = writeln!(o, "   private RetCode {}OpenSinkFrame( {} )\n   {{", method_base(func), params.join(", "));
}

/// The open-body signature. Scalar: sp + inputs + startIdx + opts. Fill: sp +
/// inputs + opts + batch output tail (no startIdx — pinning bar 0 is what
/// makes the fill bit-exact).
fn emit_open_body_sig(o: &mut String, func: &FuncDef, mode: OutMode) {
    let base = method_base(func);
    let class = stream_class_name(func);
    let mut params: Vec<String> = vec![format!("{class} sp")];
    for input in streaming::input_array_names(func) {
        params.push(format!("double {input}[]"));
    }
    if mode == OutMode::Scalar || mode == OutMode::Core {
        params.push("int startIdx".to_string());
    }
    for p in &func.optional_inputs {
        params.push(format!("{} {}", opt_param_java_type(&p.param_type), p.name));
    }
    let name = match mode {
        // Exempt tiers only: their plain-open body IS their numerics, so it
        // wears the same `OpenImpl` name a merged tier's `Core` does. The two
        // are never emitted for the same function.
        OutMode::Scalar => format!("{base}OpenImpl"),
        // The merged worker: every entry point's inputs, plus the stride that
        // selects where the per-bar writes land.
        OutMode::Core => {
            params.push("MInteger outBegIdx".to_string());
            params.push("MInteger outNBElement".to_string());
            for out in &func.outputs {
                params.push(format!("{} {}[]", out_java_type(func, &out.name), out.name));
            }
            params.push("int outStride".to_string());
            format!("{base}OpenImpl")
        }
        OutMode::Fill => {
            params.push("MInteger outBegIdx".to_string());
            params.push("MInteger outNBElement".to_string());
            for out in &func.outputs {
                params.push(format!("{} {}[]", out_java_type(func, &out.name), out.name));
            }
            format!("{base}OpenAndFillImpl")
        }
        OutMode::FillInternal => {
            params.insert(1 + streaming::input_array_names(func).len(), "int startIdx".to_string());
            params.push("MInteger outBegIdx".to_string());
            params.push("MInteger outNBElement".to_string());
            for out in &func.outputs {
                params.push(format!("{} {}[]", out_java_type(func, &out.name), out.name));
            }
            format!("{base}OpenAndFillInternalImpl")
        }
    };
    let _ = writeln!(o, "   private RetCode {name}( {} )\n   {{", params.join(", "));
}

/// Declarations + validation head shared by both open bodies: the transcribed
/// body's VarDecls (address-of / MAType aware, mirroring the batch renderer),
/// Scalar-mode MInteger sinks and `lastValue_*` scalars, history metadata,
/// input-length validation, optional-param validation, Fill-mode aliasing
/// guards (#108 — Java is the one managed backend where `out == in` compiles),
/// private-extra-param locals, candle unpacking, and VarDecl initializations.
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
    let _ = writeln!(o, "         outBegIdx.value = 0;");
    let _ = writeln!(o, "         outNBElement.value = 0;");
    let _ = writeln!(o, "         return RetCode.INSUFFICIENT_HISTORY;");
    let _ = writeln!(o, "      }}");
}

/// The transcribed body's VarDecls (address-of / MAType aware, mirroring the
/// batch renderer's decl pass), including CIRCBUF prologs.
fn emit_body_decls(o: &mut String, func: &FuncDef, open_body: &[Statement]) {
    let mut address_of_vars = collect_address_of_vars(open_body);
    let matype_params: HashSet<String> = func
        .optional_inputs
        .iter()
        .filter(|p| matches!(&p.param_type, ParamType::Enum(n) if n == "MAType"))
        .map(|p| p.name.clone())
        .collect();
    let matype_vars = collect_matype_vars(open_body, &matype_params);
    let double_address_of_vars = collect_double_address_of_vars(open_body, &address_of_vars);
    for name in &double_address_of_vars {
        address_of_vars.remove(name);
    }

    // Every local may be copied into the handle once the body is done.
    let declared: std::collections::BTreeSet<String> =
        open_body.iter().filter_map(|s| if let Statement::VarDecl { name, .. } = s { Some(name.clone()) } else { None }).collect();
    let unassigned = super::local_init::read_unassigned(open_body, &declared, &std::collections::BTreeSet::new());
    for stmt in open_body {
        if let Statement::CircBuf(CircBuf::Prolog { id, layout, static_size }) = stmt {
            for (arr, t) in super::java::circbuf_arrays(id, layout) {
                let elem = if matches!(t, VarType::Integer) { "int" } else { "double" };
                let _ = writeln!(o, "      {elem}[] {arr};");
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
            let java_decl = if matype_vars.contains(name) {
                format!("MAType {name}")
            } else if address_of_vars.contains(name)
                && matches!(var_type, VarType::Integer | VarType::Index)
            {
                format!("MInteger {name} = new MInteger()")
            } else if double_address_of_vars.contains(name) {
                format!("double[] {name} = new double[1]")
            } else {
                match var_type {
                    VarType::Real => format!("double {name}{zero}"),
                    VarType::Integer | VarType::Index => format!("int {name}{zero}"),
                    VarType::RealArray(size) => format!("double[] {name} = new double[{size}]"),
                    VarType::IntArray(size) => format!("int[] {name} = new int[{size}]"),
                    _ => format!("{} {name}", java_type_str(var_type)),
                }
            };
            let _ = writeln!(o, "      {java_decl};");
        }
    }
}

/// Scalar-mode MInteger sinks + `lastValue_*` scalars, history metadata.
fn emit_open_head(o: &mut String, func: &FuncDef, _outputs: &[String]) {
    let inputs = streaming::input_array_names(func);
    let first = &inputs[0];
    // startIdx is a parameter of the core, and the out-meta are real parameters
    // too, so the core declares neither.
    let _ = writeln!(o, "      int historyLen = {first}.length;");
    let _ = writeln!(o, "      int endIdx = historyLen - 1;");
}

/// Input-length + optional-param validation, and the Fill-mode aliasing guards.
fn emit_open_validation(o: &mut String, func: &FuncDef, mode: OutMode, enums: &HashMap<String, EnumDef>) {
    let inputs = streaming::input_array_names(func);
    let first = &inputs[0];
    // An empty history is not refused here: it is rule rS7, answered after
    // every argument check by the anchor guard or the tier's own history check.
    // The fill covers bars 0..historyLen-1, so its last bar is an index like any
    // other and INDEX_MAX bounds it too (#180). Without this the streaming
    // entry points would compute over exactly the ranges the batch call refuses,
    // and the two are required to agree bit for bit.
    let _ = writeln!(o, "      if( historyLen > INDEX_MAX + 1 ) {{");
    let _ = writeln!(o, "         return RetCode.OUT_OF_RANGE_END_INDEX;");
    let _ = writeln!(o, "      }}");
    let mismatches: Vec<String> = inputs[1..]
        .iter()
        .map(|extra| format!("{extra}.length != {first}.length"))
        .collect();
    if !mismatches.is_empty() {
        let _ = writeln!(o, "      if( {} ) {{", mismatches.join(" || "));
        let _ = writeln!(o, "         return RetCode.BAD_PARAM;");
        let _ = writeln!(o, "      }}");
    }
    o.push_str(&emit_opt_param_validation(func, "RetCode.BAD_PARAM", enums));
    if mode == OutMode::Fill {
        // FILL ONLY, and exempt tiers only: a merged tier carries this guard in
        // its public `OpenAndFill`, which throws directly rather than answering
        // a code (see `emit_open_wrappers`). The two exempt tiers hand-roll a
        // RetCode-returning fill body, so theirs stays here.
        if let Some(cond) = alias_condition(func) {
            let _ = writeln!(o, "      if( {cond} ) {{");
            let _ = writeln!(o, "         return RetCode.BAD_PARAM;");
            let _ = writeln!(o, "      }}");
        }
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
        let _ = writeln!(o, "      {} {name} = {init};", extra_param_java_type(c_type));
    }
    let candle_used = detect_candle_settings(open_body);
    if !candle_used.is_empty() {
        o.push_str(&crate::candle_settings::emit_java_unpacking(&candle_used, 6));
    }
}

/// This backend's IR cleanup sequence, explicit so a pass can be made
/// conditional later. C states none: every one of these would be wrong there.
///
/// Run where the open body is BUILT, not where it is rendered: the declarations
/// and the statements have to be derived from the same body, or a local whose
/// only address-of use sits inside a folded guard is declared wrapped and used
/// plain (issue #271 item 5). Every pass is length-preserving, so the callers'
/// `inserts` / `replaced` statement indices survive it.
///
/// `InsufficientHistory` is what the surviving `count == 0` half of a folded
/// guard answers — an opener that produced nothing is rule rS7, not a success.
/// Spelled as the RetCode member, the same name `map_open_return` hands the
/// renderer for the body's own early-success returns.
fn cleanup_open_body(body: &[Statement], registry: &Registry) -> Vec<Statement> {
    let admits = |f: &str, a: &[Expr]| super::java::cross_call_split(f, a, registry).is_some();
    let folded =
        super::ir_cleanup::drop_answered_cross_call_guards(body, &admits, Some("InsufficientHistory"));
    let folded = super::ir_cleanup::drop_deallocation(&folded);
    super::ir_cleanup::drop_inert_guards(&folded)
}

/// Render the transcribed open region: VarDecl initializations then the
/// statements, with tier inserts (composed sub-opens) spliced by index.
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
) {
    let mut address_of_vars = collect_address_of_vars(open_body);
    let matype_params: HashSet<String> = func
        .optional_inputs
        .iter()
        .filter(|p| matches!(&p.param_type, ParamType::Enum(n) if n == "MAType"))
        .map(|p| p.name.clone())
        .collect();
    let _ = collect_matype_vars(open_body, &matype_params);
    let double_address_of_vars = collect_double_address_of_vars(open_body, &address_of_vars);
    for name in &double_address_of_vars {
        address_of_vars.remove(name);
    }
    let empty = HashSet::new();
    let ctx = JavaRenderCtx {
        single_precision: false,
        key_slots: None,
        address_of_vars: &address_of_vars,
        double_address_of_vars: &double_address_of_vars,
        float_input_params: &empty,
        inline_counter: counter,
        fma: Some(stream_fma),
        matype_map: build_matype_map(enums, crate::ir::Lang::Java),
    };

    // VarDecl initializations (mirrors gen_func_inner).
    for stmt in open_body {
        if let Statement::VarDecl { name, init: Some(init), .. } = stmt {
            let mut hoisted_vec = Vec::new();
            let mut cnt = counter.get();
            let new_init = hoist_block_helpers(init, helpers, &mut hoisted_vec, &mut cnt, JAVA_CANDLE_FNS);
            counter.set(cnt);
            o.push_str(&render_hoisted_blocks(&hoisted_vec, 6, &ctx, enums, registry, helpers));
            let init_str = render_expr(&new_init, &ctx, registry, helpers);
            if address_of_vars.contains(name) {
                let _ = writeln!(o, "      {name}.value = {init_str};");
            } else if double_address_of_vars.contains(name) {
                let _ = writeln!(o, "      {name}[0] = {init_str};");
            } else {
                let _ = writeln!(o, "      {name} = {init_str};");
            }
        }
    }

    for (i, stmt) in open_body.iter().enumerate() {
        // Composed tier: sub-stream opens splice in IMMEDIATELY before the
        // batch call that consumes their series (order is the contract —
        // in-place smoothing overwrites the raw series right after).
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
}

/// The param==1 identity fast path in the open head (mirrors C/Rust).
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
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let cond = render_expr(&idp.condition, &ctx, registry, helpers);
    let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let lb_call = format!("{}Lookback({})", method_base(func), lb_args.join(", "));
    let _ = writeln!(o, "      if( {cond} ) {{");
    // batch( startIdx, .. ) begins at max(startIdx, lookback), and the anchored
    // `Open*Internal` variants are the batch call over that same range. The
    // public entry points pass 0, so the clamp is a no-op for them — it is the
    // composition seams that were reporting (and filling) from the raw lookback.
    let _ = writeln!(o, "         int fillLb = {lb_call};");
    let _ = writeln!(o, "         if( startIdx > fillLb ) fillLb = startIdx;");
    let _ = writeln!(o, "         if( historyLen < fillLb + 1 ) {{");
    let _ = writeln!(o, "            return RetCode.INSUFFICIENT_HISTORY;");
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
    let _ = writeln!(o, "         outBegIdx.value = fillLb;");
    let _ = writeln!(o, "         outNBElement.value = historyLen - fillLb;");
    let _ = writeln!(o, "         if( outStride == 0 ) {{");
    for (out, inp) in &idp.pairs {
        let _ = writeln!(o, "            {out}[0] = {inp}[historyLen - 1];");
    }
    let _ = writeln!(o, "         }} else {{");
    let _ = writeln!(o, "            for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {{");
    for (out, inp) in &idp.pairs {
        let _ = writeln!(o, "               {out}[fillIdx] = {inp}[fillLb + fillIdx];");
    }
    let _ = writeln!(o, "            }}");
    let _ = writeln!(o, "         }}");
    for (out, _inp) in &idp.pairs {
        let _ = writeln!(o, "         sp.cur_{out} = {out}[(outNBElement.value - 1) * outStride];");
    }
    let _ = writeln!(o, "         return RetCode.SUCCESS;");
    let _ = writeln!(o, "      }}");
}


// ---------------------------------------------------------------------------
// State capture
// ---------------------------------------------------------------------------

/// Derived ring (#229): `open` evaluates f(bar) over the history instead of
/// copying a raw column, which no longer exists under that name. Mirrors
/// `derived_fill_expr` (C) and `derived_fill_expr_rust`.
fn derived_fill_expr_java(
    dr: &streaming::DerivedRing,
    idx_var: &str,
    ctx: &JavaRenderCtx,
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
        let _ = writeln!(o, "         return RetCode.INTERNAL_ERROR;");
        let _ = writeln!(o, "      }}");
    }
}

/// The capture epilogue: compute ring/window/extrema capacities NUMERICALLY
/// from the still-live batch locals (int arithmetic — C's int, no widening
/// needed in Java), build the buffers, then store every handle field.
/// CIRCBUF capture MOVES the batch-materialized storage reference (contents
/// AND rotation phase — the CCI-class summation-order requirement).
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
            let _ = writeln!(o, "         return RetCode.INTERNAL_ERROR;");
            let _ = writeln!(o, "      }}");
        } else {
            let _ = writeln!(o, "      int cap_{v} = {c} - {v};");
            let _ = writeln!(
                o,
                "      if( cap_{v} < {min} || cap_{v} > historyLen ) {{",
                min = i32::from(ring.lag_ge1)
            );
            let _ = writeln!(o, "         return RetCode.INTERNAL_ERROR;");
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
                derived_fill_expr_java(dr, "fillJ", &fill_ctx, registry, helpers)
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
                    "      System.arraycopy({arr}, historyLen - cap_{v}, capRing_{v}_{arr}, 0, cap_{v});"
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
        let _ = writeln!(o, "         return RetCode.INTERNAL_ERROR;");
        let _ = writeln!(o, "      }}");
        for arr in &win.arrays {
            let _ = writeln!(o, "      double[] capWin_{v}_{arr} = new double[{}];", win.slots(&format!("cap_{v}")));
            let _ = writeln!(
                o,
                "      System.arraycopy({arr}, historyLen - cap_{v}, capWin_{v}_{arr}, 0, cap_{v});"
            );
        }
    }
    if let Some(ex) = model.extrema() {
        let c = &model.cursor;
        let t = &ex.trailing;
        let _ = writeln!(o, "      int capX = {c} - {t} + 1;");
        let _ = writeln!(o, "      if( capX < 1 || capX > historyLen ) {{");
        let _ = writeln!(o, "         return RetCode.INTERNAL_ERROR;");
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
        let _ = writeln!(o, "      for( int fillJ = historyLen - capX; fillJ < historyLen; fillJ++ ) {{");
        for arr in &ex.arrays {
            let _ = writeln!(o, "         capX_{arr}[fillJ & (physX - 1)] = {arr}[fillJ];");
        }
        let _ = writeln!(o, "      }}");
    }
    for circ in model.circs() {
        let id = &circ.id;
        let _ = writeln!(o, "      int capCb_{id} = maxIdx_{id} + 1;");
        let _ = writeln!(o, "      if( {} > historyLen + 1 ) {{", circ.bars(&format!("capCb_{id}")));
        let _ = writeln!(o, "         return RetCode.INTERNAL_ERROR;");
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
    for name in &model.out_feedback {
        let _ = writeln!(o, "      sp.lastOut_{name} = {};", CurSource::feedback_slot(cur_source, name));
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
    /// The merged core's output slot, stride-scaled: the caller array's last
    /// valid element at stride 1, the one-element sink's slot 0 at stride 0.
    StridedArray,
    /// The composed tier's `sc_<out>` scratch array.
    Scratch,
    /// The stride-0 frame's one-element sink.
    Sink,
}

impl CurSource {
    /// The element of output `out` that holds the last bar.
    fn slot(self, out: &str) -> String {
        match self {
            CurSource::StridedArray => format!("{out}[(outNBElement.value - 1) * outStride]"),
            CurSource::Scratch => format!("sc_{out}[outNBElement.value - 1]"),
            CurSource::Sink => format!("{out}[0]"),
        }
    }

    /// The element of fed-back output `out` that holds the last bar: the sink
    /// frame's own, else the strided one.
    fn feedback_slot(source: Option<CurSource>, out: &str) -> String {
        match source {
            Some(CurSource::Sink) => CurSource::Sink.slot(out),
            _ => CurSource::StridedArray.slot(out),
        }
    }
}

/// Seed `sp.cur_*` at the end of an open body.
fn emit_cur_capture(o: &mut String, outputs: &[String], source: CurSource) {
    for out in outputs {
        let _ = writeln!(o, "      sp.cur_{out} = {};", source.slot(out));
    }
}

// ---------------------------------------------------------------------------
// Public wrappers
// ---------------------------------------------------------------------------

/// `<base>Lookback(<optIns>)`.
fn lookback_call(func: &FuncDef) -> String {
    let opts: Vec<&str> = func.optional_inputs.iter().map(|p| p.name.as_str()).collect();
    format!("{}Lookback({})", method_base(func), opts.join(", "))
}

/// The reject-conversion tail shared by openInternal / openAndFill: rule rS7
/// with its counts, then `Core.streamFailure` for every other code, which
/// single-sources the stable message prefix. `anchor` is the seam's
/// `startIdx`, or `None` at a public frame (anchor 0).
fn emit_reject_conversion(o: &mut String, func: &FuncDef, what: &str, anchor: Option<&str>, on_success: &str) {
    let n = func.name.to_uppercase();
    let history = &streaming::input_array_names(func)[0];
    let lookback = lookback_call(func);
    let anchor = anchor.unwrap_or("0");
    let _ = writeln!(o, "      if( retCode == RetCode.SUCCESS ) {{");
    o.push_str(on_success);
    let _ = writeln!(o, "         return sp;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      if( retCode == RetCode.INSUFFICIENT_HISTORY ) {{");
    let _ = writeln!(
        o,
        "         throw insufficientHistory(\"{n} {what}\", {history}.length, {anchor}, {lookback});"
    );
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      throw streamFailure(\"{n} {what}\", retCode);");
}

/// `<base>OpenInternal`: the `startIdx`-anchored plain open, package-private.
///
/// It is the composition seam for a scalar sub-open, and the entry the JSON-RPC
/// server drives to check an anchored range against the batch — 176 call sites,
/// one per function, which is why it is emitted for every tier and not only the
/// ones something composes over.
#[allow(clippy::too_many_arguments)]
fn emit_open_internal_seam(
    o: &mut String,
    func: &FuncDef,
    merged: bool,
    last_bar_only: bool,
    sink_frame: bool,
    in_sig: &[String],
    in_fwd: &[String],
    opt_sig_str: &str,
    opt_fwd_str: &str,
) {
    let base = method_base(func);
    let class = stream_class_name(func);
    let _ = writeln!(
        o,
        "   /* Internal startIdx-anchored open behind {base}Open (composition seam). */"
    );
    let _ = writeln!(
        o,
        "   {class} {base}OpenInternal( {}, int startIdx{opt_sig_str} )\n   {{",
        in_sig.join(", ")
    );
    let _ = writeln!(o, "      {class} sp = new {class}(this);");
    let mut on_success = String::new();
    if merged {
        let _ = writeln!(o, "      MInteger outBegIdx = new MInteger();");
        let _ = writeln!(o, "      MInteger outNBElement = new MInteger();");
        let mut args: Vec<String> = vec!["sp".to_string()];
        args.extend(in_fwd.iter().cloned());
        let history = &in_fwd[0];
        args.push(if last_bar_only {
            format!("startIdx + 1 < {history}.length ? {history}.length - 1 : startIdx")
        } else {
            "startIdx".to_string()
        });
        for p in &func.optional_inputs { args.push(p.name.clone()); }
        args.push("outBegIdx".to_string());
        args.push("outNBElement".to_string());
        for out in &func.outputs {
            let t = out_java_type(func, &out.name);
            let _ = writeln!(o, "      {t}[] sink_{} = new {t}[1];", out.name);
            args.push(format!("sink_{}", out.name));
        }
        // Stride 0 lands every per-bar write on slot 0, so after the replay it
        // holds the last history value — what `sp.cur_*` is seeded from.
        let call = if sink_frame {
            format!("{base}OpenSinkFrame({})", args.join(", "))
        } else {
            format!("{base}OpenImpl({}, 0)", args.join(", "))
        };
        let _ = writeln!(o, "      RetCode retCode = {call};");
        if last_bar_only {
            let _ = writeln!(on_success, "         sp.outRangeBegIdx = Math.max(startIdx, {});", lookback_call(func));
            let _ = writeln!(on_success, "         sp.outRangeCount = {history}.length - sp.outRangeBegIdx;");
        } else {
            // The numerics report their range through the pair whatever the stride,
            // so the plain open gets the same numbers a fill would — read back
            // rather than re-derived from the lookback (issue #241).
            let _ = writeln!(o, "      sp.outRangeBegIdx = outBegIdx.value;");
            let _ = writeln!(o, "      sp.outRangeCount = outNBElement.value;");
        }
    } else {
        let _ = writeln!(
            o,
            "      RetCode retCode = {base}OpenImpl(sp, {}, startIdx{opt_fwd_str});",
            in_fwd.join(", ")
        );
    }
    emit_reject_conversion(o, func, "open", Some("startIdx"), &on_success);
    let _ = writeln!(o, "   }}");

}

/// Rule rS4 at the PUBLIC opener, with rule rS2 in the middle of it.
///
/// **Exactly one presence check precedes rS2**: the FIRST input's, because
/// that is the array `historyLen` is read from and a length cannot be taken from
/// an array that is not there. Every other argument — the remaining price legs
/// included — is checked after, as C checks `historyLen` ahead of its NULL
/// tests (footnote [4] of `docs/spec-conformance.md`). An empty history is
/// rule rS7, left to the core, which answers it after every argument check.
///
/// `<N>OpenImpl` answers rS2 too; this runs first only to fix the ORDER,
/// exactly as `Core.requireIndexRange` does in the batch tier. Without it a
/// null input reached `inReal.length` and surfaced as a bare
/// `NullPointerException` naming nothing.
fn emit_public_open_guards(o: &mut String, func: &FuncDef, verb: &str, with_outputs: bool) {
    let n = func.name.to_uppercase();
    let inputs = streaming::input_array_names(func);
    let history = &inputs[0];
    let _ = writeln!(o, "      requireArgument(\"{n} {verb}\", \"{history}\", {history});");
    let _ = writeln!(o, "      requireHistory(\"{n} {verb}\", {history}.length);");
    // An enum parameter's domain excludes null, and Java is the only backend
    // where that is expressible (rule rS3). It precedes the remaining presence
    // checks because rS3 precedes rS4 — the order the batch wrapper was given in
    // Appendix D items 2 and 3 — and it must in any case precede the
    // `_Lookback` call below, which is where a null one is first switched on.
    for p in &func.optional_inputs {
        if matches!(p.param_type, ParamType::Enum(_)) {
            let _ = writeln!(
                o,
                "      requireArgument(\"{n} {verb}\", \"{0}\", {0});",
                p.name
            );
        }
    }
    for input in &inputs[1..] {
        let _ = writeln!(o, "      requireArgument(\"{n} {verb}\", \"{input}\", {input});");
    }
    if with_outputs {
        // Rule rS3 first, in the shape the buffer rules need it: `<N>_Lookback`
        // answers `-1` for an out-of-domain parameter and `openFillCount` raises
        // on it, so a bad parameter is reported as a bad parameter rather than
        // as whatever the buffer rules would have said about a call it made no
        // sense to size. Same thing `clampedStart` does one tier over.
        let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
        let _ = writeln!(
            o,
            "      int guardOutLen = openFillCount(\"{n} {verb}\", {}.length, {}Lookback({}));",
            history,
            method_base(func),
            lb_args.join(", ")
        );
        // Rule rS5, input half before output half — rB5 states the two as one
        // rule, in that order, and this is rB5 over `[0, historyLen - 1]`. The
        // core tests the inputs too, but only after the capacity bound below
        // would have answered, so a short input series was reported as an
        // output-capacity fault.
        o.push_str(&history_length_guards(func, &n, verb));
        // …then the outputs. `requireLength` carries rS4 and rS5 in one call,
        // exactly as the batch wrapper's does.
        for out in &func.outputs {
            let _ = writeln!(
                o,
                "      requireLength(\"{n} {verb}\", \"{0}\", {0}, guardOutLen);",
                out.name
            );
        }
    } else {
        // Rule rS5's input half, which is the whole of rS5 here — the plain open
        // writes nothing, so there is no output capacity to bound. It belongs
        // on this frame for the same reason the fill's does: the core makes the
        // test, but answers it as a bare `BadParam` naming nothing, where the
        // same fault at `OpenAndFill` named the leg (issue #271 item 1).
        o.push_str(&open_lookback_guard(func, &n, verb));
        o.push_str(&history_length_guards(func, &n, verb));
    }
}

/// A lookback that can refuse in-range parameters is asked before the core
/// judges the history: a rejected parameter outranks a short history.
fn open_lookback_guard(func: &FuncDef, n: &str, verb: &str) -> String {
    if !super::common::lookback_can_reject(func) {
        return String::new();
    }
    format!(
        "      if( {} < 0 ) {{\n         throw streamFailure(\"{n} {verb}\", RetCode.BAD_PARAM);\n      }}\n",
        lookback_call(func)
    )
}

/// Rule rS5's input half, the same at both openers: the history's own length IS
/// the range, so every other declared input must AGREE with it rather than
/// merely reach it.
fn history_length_guards(func: &FuncDef, n: &str, verb: &str) -> String {
    let inputs = streaming::input_array_names(func);
    let history = &inputs[0];
    let mut s = String::new();
    for input in &inputs[1..] {
        let _ = writeln!(
            s,
            "      requireHistoryLength(\"{n} {verb}\", \"{input}\", {input}.length, {history}.length);"
        );
    }
    s
}

/// The public opener's javadoc block.
fn emit_public_open_doc(
    o: &mut String,
    func: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    n: &str,
    base: &str,
) {
    let params = default_sentinel_clause(func, enums);
    let _ = writeln!(
        o,
        "   /**\n\
         \x20   * Open a live {n} stream over the warm-up history; the handle's\n\
         \x20   * {{@code value()}} starts at the last history bar's value — bit-identical\n\
         \x20   * to {{@link Core#{base}}} at that bar.\n\
         \x20   * <p>The history must hold at least {{@code {base}Lookback(...) + 1}} bars\n\
         \x20   * (unstable-period aware), or {{@link InsufficientHistoryException}} is\n\
         \x20   * thrown, an empty history included.{params} A null argument throws\n\
         \x20   * {{@link IllegalArgumentException}}, ahead of everything above.\n\
         \x20   */"
    );
}

/// The opener's sentence about out-of-range parameters, wrapped and ready to
/// splice — empty where the function takes no optional parameter, since both
/// halves of the sentence then describe nothing.
fn default_sentinel_clause(func: &FuncDef, enums: &HashMap<String, EnumDef>) -> String {
    let sentinels = default_sentinels(func, enums);
    let (list, verb) = match sentinels.split_last() {
        None => return String::new(),
        Some((last, [])) => (last.clone(), "selects"),
        Some((last, rest)) => (format!("{} and {last}", rest.join(", ")), "select"),
    };
    format!(
        " Out-of-range parameters throw {{@link IllegalArgumentException}}\n{}",
        javadoc_wrap(&format!(
            "({list} {verb} a parameter's documented default, as in the batch API)."
        ))
    )
}

/// The spellings of "use this parameter's documented default" that THIS
/// function's parameters accept.
fn default_sentinels(func: &FuncDef, enums: &HashMap<String, EnumDef>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for opt in &func.optional_inputs {
        let spelling = match &opt.param_type {
            ParamType::Integer => "{@link Integer#MIN_VALUE}".to_string(),
            ParamType::Real => "{@link Core#REAL_DEFAULT}".to_string(),
            ParamType::Enum(name) => match common::enum_default_variant(enums, name) {
                Some(v) => format!("{{@link {name}#{}}}", enums[name].member_ident(&v.name, crate::ir::Lang::Java)),
                None => continue,
            },
            ParamType::Price(_) => continue,
        };
        if !out.contains(&spelling) {
            out.push(spelling);
        }
    }
    out
}

/// Fold prose into javadoc continuation lines at the width the surrounding
/// block already uses.
fn javadoc_wrap(text: &str) -> String {
    super::java_doc::wrap(text, 70)
        .into_iter()
        .map(|l| format!("    * {l}"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// `openInternal` (the anchored plain open), the public `<base>Open`, and the
/// public `<base>OpenAndFill`.
///
/// `merged` says whether this function owns a `Core`, one stride-parameterized
/// `<base>OpenImpl`. When it does, the two package-private seams ARE the
/// implementation: `OpenInternal` synthesizes a one-element sink per output and
/// calls the numerics at stride 0, or the sink frame where there is one, and the
/// public `OpenAndFill` hoists the aliasing guard and then delegates to
/// `OpenAndFillInternal`, exactly the way `Open` delegates to `OpenInternal`.
/// That symmetry is what makes the anchored fill seam reachable for every
/// function rather than only the ones something composes over.
///
/// The two exempt tiers (`Dispatch`, `PeriodBank`) hand-roll a RetCode-returning
/// body per entry point — theirs differ by which callee tier they call and by an
/// anchor clamp, not by a stride — so their wrappers stay thin over those.
fn emit_open_wrappers(
    o: &mut String,
    func: &FuncDef,
    merged: bool,
    last_bar_only: bool,
    sink_frame: bool,
    enums: &HashMap<String, EnumDef>,
) {
    let jbase = method_base(func);
    let class = stream_class_name(func);
    let n = func.name.to_uppercase();

    let mut in_sig: Vec<String> = Vec::new();
    let mut in_fwd: Vec<String> = Vec::new();
    for input in streaming::input_array_names(func) {
        in_sig.push(format!("double {input}[]"));
        in_fwd.push(input.clone());
    }
    let mut opt_sig: Vec<String> = Vec::new();
    let mut opt_fwd: Vec<String> = Vec::new();
    for p in &func.optional_inputs {
        opt_sig.push(format!("{} {}", opt_param_java_type(&p.param_type), p.name));
        opt_fwd.push(p.name.clone());
    }
    let opt_sig_str = if opt_sig.is_empty() { String::new() } else { format!(", {}", opt_sig.join(", ")) };
    let opt_fwd_str = if opt_fwd.is_empty() { String::new() } else { format!(", {}", opt_fwd.join(", ")) };

    emit_open_internal_seam(o, func, merged, last_bar_only, sink_frame, &in_sig, &in_fwd, &opt_sig_str, &opt_fwd_str);

    emit_public_open_doc(o, func, enums, &n, &jbase);
    let _ = writeln!(
        o,
        "   public {class} {jbase}Open( {}{opt_sig_str} )\n   {{",
        in_sig.join(", ")
    );
    emit_public_open_guards(o, func, "open", false);
    let _ = writeln!(
        o,
        "      return {jbase}OpenInternal({}, 0{opt_fwd_str});",
        in_fwd.join(", ")
    );
    let _ = writeln!(o, "   }}");

    // Public openAndFill. The filled range is reported on the handle
    // (`outRange()`), not through a pair of caller-supplied out-params.
    let mut fill_sig: Vec<String> = in_sig.clone();
    for p in &opt_sig {
        fill_sig.push(p.clone());
    }
    let mut fill_fwd: Vec<String> = in_fwd.clone();
    for p in &opt_fwd {
        fill_fwd.push(p.clone());
    }
    fill_fwd.push("outBegIdx".to_string());
    fill_fwd.push("outNBElement".to_string());
    for out in &func.outputs {
        fill_sig.push(format!("{} {}[]", out_java_type(func, &out.name), out.name));
        fill_fwd.push(out.name.clone());
    }
    let _ = writeln!(
        o,
        "   /**\n\
         \x20   * {{@link Core#{jbase}Open}} that also fills the output array(s) bit-identically\n\
         \x20   * to {{@link Core#{jbase}}} over the whole history in the same single pass\n\
         \x20   * (no separate batch call needed for the warm-up plot). Output arrays must\n\
         \x20   * not alias the inputs or each other, and must hold\n\
         \x20   * {{@code historyLen - lookback}} values — both checked before anything is\n\
         \x20   * written, so an undersized array is an {{@link IllegalArgumentException}}\n\
         \x20   * naming it rather than a fault from inside the fill.\n\
         \x20   * <p>The range written is on the returned handle:\n\
         \x20   * {{@link {class}#outRange()}}.\n\
         \x20   */"
    );
    let _ = writeln!(
        o,
        "   public {class} {jbase}OpenAndFill( {} )\n   {{",
        fill_sig.join(", ")
    );
    emit_public_open_guards(o, func, "openAndFill", true);
    if merged {
        // The guard the anchored seam deliberately omits: every composed
        // sub-call passes a destination that aliases neither its sources nor
        // each other, so it belongs on the public frame, not the hot one. It
        // throws through the same mapping as the opener's tail, so it reads as
        // the tail's BAD_PARAM does.
        if let Some(cond) = alias_condition(func) {
            let _ = writeln!(o, "      if( {cond} ) {{");
            let _ = writeln!(
                o,
                "         throw streamFailure(\"{n} openAndFill\", RetCode.BAD_PARAM);"
            );
            let _ = writeln!(o, "      }}");
        }
        let _ = writeln!(o, "      MInteger outBegIdx = new MInteger();");
        let _ = writeln!(o, "      MInteger outNBElement = new MInteger();");
        let mut args: Vec<String> = in_fwd.clone();
        args.push("0".to_string());
        args.extend(opt_fwd.iter().cloned());
        args.push("outBegIdx".to_string());
        args.push("outNBElement".to_string());
        for out in &func.outputs {
            args.push(out.name.clone());
        }
        let _ = writeln!(
            o,
            "      return {jbase}OpenAndFillInternal({});",
            args.join(", ")
        );
    } else {
        let _ = writeln!(o, "      {class} sp = new {class}(this);");
        let _ = writeln!(o, "      MInteger outBegIdx = new MInteger();");
        let _ = writeln!(o, "      MInteger outNBElement = new MInteger();");
        let _ = writeln!(
            o,
            "      RetCode retCode = {jbase}OpenAndFillImpl(sp, {});",
            fill_fwd.join(", ")
        );
        let _ = writeln!(o, "      sp.outRangeBegIdx = outBegIdx.value;");
        let _ = writeln!(o, "      sp.outRangeCount = outNBElement.value;");
        emit_reject_conversion(o, func, "openAndFill", None, "");
    }
    let _ = writeln!(o, "   }}");
}

// ---------------------------------------------------------------------------
// Dual-mode tier (DI/DM scalar, TRIMA ring): two param-selected arms sharing
// one union handle. Mirrors rust_stream::emit_dual_mode.
// ---------------------------------------------------------------------------

/// The type-checked union of both modes' carried scalars: mode-A order first,
/// dedup by name, conflicting `VarType`s are a hard error. A mode-B-only field
/// is captured from the arm's untouched prologue-declared local under mode A
/// (both are the type default).
pub(super) fn dual_scalar_union(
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
/// array). A name both lists carry must agree on type (mirrors Rust).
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

/// `sp.<field> = <default>;` for the OTHER mode's exclusive ARRAY fields —
/// scalars stay at Java's zero default, but an array left null would NPE in
/// the deep-copy constructor (peek/copy clone every array field).
fn dual_complement_capture(own: &[Field], other: &[Field]) -> String {
    let own_names: HashSet<&String> = own.iter().map(|(n, _, _)| n).collect();
    let mut s = String::new();
    for (name, jty, default) in other {
        if !own_names.contains(name) && jty.ends_with("[]") {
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
    // the inactive mode's arrays are seeded to their 1-slot defaults in the
    // arm capture (the deep-copy constructor clones every array — mirrors
    // C/Rust's union struct).
    let fields_a = state_fields_from(func, ma, &union_scalars, &step_settings);
    let fields_b = state_fields_from(func, mb, &union_scalars, &step_settings);
    let fields = dual_union_fields(func, &fields_a, &fields_b);

    // The peek frame: the identity short-circuit, then one frame per mode. Each
    // arm's locals live in its own block, so two modes carrying the same field
    // name never share one.
    let dual_frame = {
        let no_locals = HashSet::new();
        let ctx = stream_ctx(&no_locals, counter, stream_fma, enums);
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
                let jty = out_java_type(func, &out.name);
                let zero = if jty == "int" { "0" } else { "0.0" };
                let _ = writeln!(f, "         {jty} cur_{} = {zero};", out.name);
            }
            if let Some(ident) = identity_branch_as_frame(func, ma) {
                for st in &ident {
                    f.push_str(&render_statement_ctx(st, 9, &ctx, enums, registry, helpers));
                }
            }
            let pred = params_on_state(func, &dmp.predicate);
            let pred = render_predicate(&pred, &ctx, registry, helpers);
            let _ = writeln!(f, "         if( {pred} ) {{");
            f.push_str(&a);
            let _ = writeln!(f, "         }} else {{");
            f.push_str(&b);
            let _ = writeln!(f, "         }}");
            f
        })
    };
    let dual_frame = dual_frame.map(PeekFrame::falls_through);
    let rare = periodic::rare_mode(dmp, &JavaStreamNames);
    if rare.is_some() {
        emit_rare_handle_class(o, func, &fields, dual_frame.as_ref());
    } else {
        emit_handle_class(o, func, &fields, &SubMembers::none(), dual_frame.as_ref());
    }

    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    // --- step: one function, the mode re-derived from the stored param ------
    if let Some(body) = rare.as_ref().and_then(|r| r.body.as_deref()) {
        emit_step(o, func, "", mb, &step_settings, stream_fma, enums, registry, helpers, counter, EventFrame::Whole);
        emit_rare_step(o, func, body, &ma.temps, stream_fma, enums, registry, helpers, counter);
    } else {
        emit_step_sig(o, func, "");
        // Identity (HMA period 1) short-circuits ahead of the predicate, as it does
        // in the batch and in the opens: it is a property of the function, not of a
        // mode.
        emit_identity_step_branch(o, ma, &ctx, enums, registry, helpers, 6);
        let pred_sp = params_on_state(func, &dmp.predicate);
        let pred_sp = render_predicate(&pred_sp, &ctx, registry, helpers);
        let _ = writeln!(o, "      if( {pred_sp} ) {{");
        emit_step_body(o, func, ma, &step_settings, stream_fma, enums, registry, helpers, counter, 9, None, EventFrame::Whole);
        let _ = writeln!(o, "      }} else {{");
        emit_step_body(o, func, mb, &step_settings, stream_fma, enums, registry, helpers, counter, 9, None, EventFrame::Whole);
        let _ = writeln!(o, "      }}");
        let _ = writeln!(o, "   }}");
    }

    let open_at = o.len();
    // --- opens: shared head, then one predicate branch per mode, each
    // transcribing `prologue ++ its arm ++ epilogue` and capturing into the
    // union (both branches return; nothing follows the if/else) --------------
    {
        emit_open_body_sig(o, func, OutMode::Core);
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
            // defaults == C's memset zeros).
            let mut body: Vec<Statement> = dmp.prologue.to_vec();
            body.extend_from_slice(arm.body);
            body.extend_from_slice(dmp.epilogue);
            let open_body = cleanup_open_body(&build_open_body_java(arm, &body), registry);
            let mut s = String::new();
            emit_body_decls(&mut s, func, &open_body);
            emit_extras_and_candle(&mut s, func, &open_body, registry, helpers, counter, stream_fma, enums);
            emit_open_region(&mut s, func, &open_body, enums, registry, helpers, counter, stream_fma, &[], &HashSet::new());
            let cur_source = CurSource::StridedArray;
            let (own, other) = if k == 0 { (&fields_a, &fields_b) } else { (&fields_b, &fields_a) };
            let complement = dual_complement_capture(own, other);
            emit_capture(
                &mut s, func, arm, &union_scalars, &step_settings, registry, helpers,
                stream_fma, counter, Some(cur_source), &complement, enums,
            );
            let _ = writeln!(s, "      return RetCode.SUCCESS;");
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
    if registry.in_tape_set(&func.name.to_lowercase()) {
        let tier = TapeTier { models: &[ma, mb], dual: Some(dmp), fields: &fields, step_settings: &step_settings };
        emit_tape_entries(o, func, &tier, stream_fma, enums, registry, helpers, counter);
    }
}

// ---------------------------------------------------------------------------
// Dispatch tier (MA): params + an `Object sub` tagged by the stored enum
// param (the C `void *sub` model — Java has no payload enums at release 9).
// ---------------------------------------------------------------------------

/// `SmaStream` for callee `sma` — from the callee's own base name, the same
/// authority as the callee's generated handle.
fn callee_stream_class(registry: &Registry, callee: &str) -> String {
    format!("{}Stream", common::pascal_words(&registry.name_of(callee)))
}

fn callee_out_class(registry: &Registry, callee: &str) -> String {
    format!("{}Out", common::pascal_words(&registry.name_of(callee)))
}

/// `sp.cur_<out>` / `Value` member routing for one forwarded callee slot.
fn callee_value_field(registry: &Registry, callee: &str, slot: usize) -> String {
    value_field_name(&registry.callee_outputs(callee)[slot])
}

/// The per-case body wiring a freshly opened `sub` into the handle: store the
/// sub and copy the forwarded open value(s) off the callee's `cur_*` fields.
fn dispatch_store_sub(
    o: &mut String,
    registry: &Registry,
    arm: &streaming::DispatchArm,
    outputs: &[String],
    pad: &str,
    tag: usize,
) {
    let _ = writeln!(o, "{pad}sp.sub = sub;");
    let _ = writeln!(o, "{pad}sp.arm = {tag};");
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

/// The number open stores in a dispatch handle's `arm` for this arm, and the case
/// label every per-bar frame switches on: its index among the supported arms. An
/// int switch skips the enum's ordinal lookup, and the identity path takes
/// `IDENTITY_TAG`, which spares each frame the identity test.
fn arm_tag(dp: &streaming::DispatchPlan, arm: &streaming::DispatchArm) -> usize {
    dp.arms.iter().filter(|a| a.supported).position(|a| a.label == arm.label).expect("a supported arm")
}

const IDENTITY_TAG: &str = "-1";

/// How many dispatch arms, in tag order, a dispatcher's committing step and its
/// tape step and peek route themselves before handing the rest to a second
/// frame. C2 inlines no frame past `FreqInlineSize` (325 bytes by default), and
/// an arm costs 18 to 22 of them.
const FRAME_ARMS: usize = 7;

fn split_frame<T>(arms: &[T]) -> (&[T], &[T]) {
    arms.split_at(arms.len().min(FRAME_ARMS))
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
    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);
    let lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let lb_call = format!("{}Lookback({})", method_base(func), lb_args.join(", "));

    // --- handle class -------------------------------------------------------
    let fields = base_fields(func);
    let extra_members = format!(
        "      // The sub-stream {} picked at open, and its arm's tag, which every\n      // per-bar frame routes on; null and {IDENTITY_TAG} on the identity path.\n      private Object sub;\n      private int arm;\n",
        dp.param
    );
    // Deep copy of the tagged sub: switch on the stored enum param, invoke the
    // callee's copy constructor (generated from the same arm table as the
    // step/open switches, so a new MAType cannot be handled in one and missed
    // in the other).
    let mut copy_extra = String::new();
    let _ = writeln!(copy_extra, "         this.arm = other.arm;");
    let _ = writeln!(copy_extra, "         if( other.sub == null ) {{");
    let _ = writeln!(copy_extra, "            this.sub = null;");
    let _ = writeln!(copy_extra, "         }} else {{");
    let _ = writeln!(copy_extra, "            switch( this.{} )", dp.param);
    let _ = writeln!(copy_extra, "            {{");
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let label = super::java::render_java_switch_label(&arm.label, enums);
        let cls = callee_stream_class(registry, &arm.callee);
        let _ = writeln!(copy_extra, "            case {label}:");
        let _ = writeln!(copy_extra, "               this.sub = new {cls}(({cls}) other.sub);");
        let _ = writeln!(copy_extra, "               break;");
    }
    let _ = writeln!(copy_extra, "            default:");
    let _ = writeln!(
        copy_extra,
        "               throw new IllegalStateException(\"unreachable: open rejects arms without a sub-stream\");"
    );
    let _ = writeln!(copy_extra, "            }}");
    let _ = writeln!(copy_extra, "         }}");
    // The dispatch arm is an `MAType` chosen at run time, so what the sub owns
    // is not knowable here.
    let subs = SubMembers { copy: copy_extra, arm_update: None };
    // The peek frame: the same routing, into each callee's PUBLIC peek. Nothing
    // here commits, so the dispatch tier needs no copy of the handle it
    // delegates to.
    let dispatch_frame = build_dispatch_peek_frame(func, dp, &outputs, &bar_args, registry);
    let class_at = o.len();
    emit_handle_class_with_members(o, func, &fields, &subs, &extra_members, Some(&dispatch_frame));
    // The sub-stream already stores the output of the bar, and a second store of it
    // here is one too many for a core that makes one a cycle: `update` passes the
    // value on. The openers must still store it: a period bank reads it there.
    let base = method_base(func);
    assert_single_output(func, "a dispatcher's step");
    let cur = format!("cur_{}", outputs[0]);
    for (from, to) in [
        (
            format!("         core.{base}StepImpl(this, {bar_args});\n         this.outRangeCount++;\n         return this.{cur};\n"),
            format!("         double value = core.{base}StepImpl(this, {bar_args});\n         this.outRangeCount++;\n         return value;\n"),
        ),
        (
            format!(" value() {{\n         return this.{cur};\n"),
            format!(" value() {{\n         return Core.{base}Value(this);\n"),
        ),
        ("A pure field read; {@code peek} does not".to_string(), "{@code peek} does not".to_string()),
    ] {
        assert!(o[class_at..].matches(&from).count() == 1, "{}: no single {from}", func.name);
        let class = o.split_off(class_at);
        o.push_str(&class.replacen(&from, &to, 1));
    }

    // --- step ---------------------------------------------------------------
    let emit_step_case = |o: &mut String, arm: &streaming::DispatchArm| {
        let label = arm_tag(dp, arm);
        let cls = callee_stream_class(registry, &arm.callee);
        let _ = writeln!(o, "      case {label}: {{");
        // Route callee output slots through the arm's OutSlot map: Forward(k)
        // lands in the dispatch func's output k, Discard drops the slot.
        if arm.out_map.len() == 1 {
            let streaming::OutSlot::Forward(k) = arm.out_map[0] else {
                panic!("single-output arm cannot discard its only slot");
            };
            assert!(k == 0, "a dispatcher's step has one output");
            let _ = writeln!(o, "         return (({cls}) sub).update({bar_args});");
        } else {
            // C2 drops the object where the call is hot: it inlines `update`, whose
            // step is a method of its own.
            let ocls = callee_out_class(registry, &arm.callee);
            let _ = writeln!(o, "         {ocls} subOut = new {ocls}();");
            let _ = writeln!(o, "         (({cls}) sub).update({bar_args}, subOut);");
            let slot = arm.out_map.iter().position(|s| matches!(s, streaming::OutSlot::Forward(_))).expect("an arm forwards an output");
            let _ = writeln!(o, "         return subOut.{};", callee_value_field(registry, &arm.callee, slot));
        }
        let _ = writeln!(o, "      }}");
    };
    let unreachable = "throw new IllegalStateException(\"unreachable: open rejects arms without a sub-stream\");";
    let step_arms: Vec<_> = dp.arms.iter().filter(|a| a.supported).collect();
    let (head, rest) = split_frame(&step_arms);
    let (sig_bars, _) = bar_params(func);
    let class = stream_class_name(func);
    let _ = writeln!(o, "   private double {base}StepImpl( {class} sp, {sig_bars} )\n   {{");
    let _ = writeln!(o, "      Object sub = sp.sub;\n      switch( sp.arm )\n      {{");
    if let Some(idp) = &dp.identity {
        let _ = writeln!(o, "      case {IDENTITY_TAG}:");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "         sp.cur_{out} = {inp};\n         return {inp};");
        }
    }
    for arm in head {
        emit_step_case(o, arm);
    }
    let default = if rest.is_empty() {
        unreachable.to_string()
    } else {
        format!("return {base}StepImplRest(sp, {bar_args});")
    };
    let _ = writeln!(o, "      default:\n         {default}\n      }}\n   }}");
    if !rest.is_empty() {
        let _ = writeln!(o, "   private double {base}StepImplRest( {class} sp, {sig_bars} )\n   {{");
        let _ = writeln!(o, "      Object sub = sp.sub;\n      switch( sp.arm )\n      {{");
        for arm in rest {
            emit_step_case(o, arm);
        }
        let _ = writeln!(o, "      default:\n         {unreachable}\n      }}\n   }}");
    }

    // --- value --------------------------------------------------------------
    let _ = writeln!(o, "   private static double {base}Value( {class} sp )\n   {{");
    let _ = writeln!(o, "      Object sub = sp.sub;\n      switch( sp.arm )\n      {{");
    for arm in &step_arms {
        let slot = arm.out_map.iter().position(|s| matches!(s, streaming::OutSlot::Forward(_))).expect("an arm forwards an output");
        let _ = writeln!(
            o,
            "      case {}:\n         return (({}) sub).{};",
            arm_tag(dp, arm),
            callee_stream_class(registry, &arm.callee),
            if arm.out_map.len() == 1 { "value()".to_string() } else { format!("cur_{}", registry.callee_outputs(&arm.callee)[slot]) }
        );
    }
    let _ = writeln!(o, "      default:\n         return sp.{cur};\n      }}\n   }}");

    // --- open bodies (Scalar delegates to openInternal; Fill to openAndFill) -
    for mode in [OutMode::Scalar, OutMode::Fill, OutMode::FillInternal] {
        emit_open_body_sig(o, func, mode);
        let first = &inputs[0];
        let _ = writeln!(o, "      int historyLen = {first}.length;");
        emit_open_validation(o, func, mode, enums);
        // Own-lookback precheck BEFORE delegating: the callee's open would
        // reject too, but with ITS message prefix ("SMA open:" for a MA call)
        // — the documented stable "<NAME> open:" contract requires the reject
        // to carry this function's name.
        let _ = writeln!(o, "      if( historyLen < {lb_call} + 1 ) {{");
        let _ = writeln!(o, "         return RetCode.INSUFFICIENT_HISTORY;");
        let _ = writeln!(o, "      }}");
        if let Some(idp) = &dp.identity {
            // The identity path FIRST (batch order — it applies to every arm).
            let cond = render_predicate(&idp.condition, &ctx, registry, helpers);
            let _ = writeln!(o, "      if( {cond} ) {{");
            let _ = writeln!(o, "         if( historyLen < {lb_call} + 1 ) {{");
            let _ = writeln!(o, "            return RetCode.INSUFFICIENT_HISTORY;");
            let _ = writeln!(o, "         }}");
            for p in &func.optional_inputs {
                let _ = writeln!(o, "         sp.{0} = {0};", p.name);
            }
            let _ = writeln!(o, "         sp.sub = null;");
            let _ = writeln!(o, "         sp.arm = {IDENTITY_TAG};");
            match mode {
                // The dispatch tier is exempt from the Open merge (it hands the
                // fill to a sub's public OpenAndFill), so it only ever renders
                // the two original modes.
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
                    let _ = writeln!(o, "            return RetCode.INSUFFICIENT_HISTORY;");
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
                        let _ = writeln!(o, "            return RetCode.INSUFFICIENT_HISTORY;");
                        let _ = writeln!(o, "         }}");
                    }
                    let _ = writeln!(o, "         outBegIdx.value = fillLb;");
                    let _ = writeln!(o, "         outNBElement.value = historyLen - fillLb;");
                    let _ = writeln!(
                        o,
                        "         for( int fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ ) {{"
                    );
                    for (out, inp) in &idp.pairs {
                        let _ = writeln!(o, "            {out}[fillIdx] = {inp}[fillLb + fillIdx];");
                    }
                    let _ = writeln!(o, "         }}");
                    for (out, _) in &idp.pairs {
                        let _ = writeln!(o, "         sp.cur_{out} = {out}[outNBElement.value - 1];");
                    }
                }
            }
            let _ = writeln!(o, "         return RetCode.SUCCESS;");
            let _ = writeln!(o, "      }}");
        }
        let _ = writeln!(o, "      switch( {} )", dp.param);
        let _ = writeln!(o, "      {{");
        for arm in &dp.arms {
            let label = super::java::render_java_switch_label(&arm.label, enums);
            if arm.supported {
                let cls = callee_stream_class(registry, &arm.callee);
                let callee_base = common::camel_words(&registry.name_of(&arm.callee));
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
                        let _ = writeln!(o, "         sp.outRangeBegIdx = sub.outRange().begIdx();");
                        let _ = writeln!(o, "         sp.outRangeCount = sub.outRange().count();");
                    }
                    OutMode::Fill | OutMode::FillInternal => {
                        let callee_outs = registry.def(&arm.callee).map(|d| &d.outputs);
                        let fill_outs: String = arm
                            .out_map
                            .iter()
                            .enumerate()
                            .map(|(slot_idx, slot)| match slot {
                                streaming::OutSlot::Forward(k) => outputs[*k].clone(),
                                streaming::OutSlot::Discard => {
                                    let ty = match callee_outs.and_then(|o| o.get(slot_idx)).map(|o| &o.param_type) {
                                        Some(ParamType::Integer) => "int",
                                        _ => "double",
                                    };
                                    format!("new {ty}[historyLen]")
                                }
                            })
                            .collect::<Vec<_>>()
                            .join(", ");
                        let opts = if opts.is_empty() {
                            String::new()
                        } else {
                            format!("{}, ", opts.join(", "))
                        };
                        // The callee's public openAndFill reports its filled
                        // range on the handle; this body still owes its caller
                        // the MInteger pair, so copy it back out.
                        if mode == OutMode::FillInternal {
                            // The internal variant takes the out-meta directly,
                            // so there is no range to copy back.
                            let _ = writeln!(
                                o,
                                "         {cls} sub = {callee_base}OpenAndFillInternal({bar_args}, startIdx, {opts}outBegIdx, outNBElement, {fill_outs});"
                            );
                            dispatch_store_sub(o, registry, arm, &outputs, "         ", arm_tag(dp, arm));
                            let _ = writeln!(o, "         break;");
                            let _ = writeln!(o, "      }}");
                            continue;
                        }
                        let _ = writeln!(
                            o,
                            "         {cls} sub = {callee_base}OpenAndFill({bar_args}, {opts}{fill_outs});"
                        );
                        let _ = writeln!(o, "         outBegIdx.value = sub.outRange().begIdx();");
                        let _ = writeln!(
                            o,
                            "         outNBElement.value = sub.outRange().count();"
                        );
                    }
                }
                dispatch_store_sub(o, registry, arm, &outputs, "         ", arm_tag(dp, arm));
                let _ = writeln!(o, "         break;");
                let _ = writeln!(o, "      }}");
            } else {
                let what = if arm.callee.is_empty() { "delegation" } else { arm.callee.as_str() };
                let _ = writeln!(o, "      case {label}:");
                let _ = writeln!(o, "         return RetCode.BAD_PARAM; /* no {what} stream */");
            }
        }
        let _ = writeln!(o, "      default:");
        let _ = writeln!(o, "         return RetCode.BAD_PARAM;");
        let _ = writeln!(o, "      }}");
        for p in &func.optional_inputs {
            let _ = writeln!(o, "      sp.{0} = {0};", p.name);
        }
        let _ = writeln!(o, "      return RetCode.SUCCESS;");
        let _ = writeln!(o, "   }}");
    }

    emit_open_wrappers(o, func, false, false, false, enums);
    emit_open_and_fill_internal_wrapper(o, func, false);
    if registry.in_tape_set(&func.name.to_lowercase()) {
        emit_dispatch_tape(o, func, dp, registry);
    }
}

/// A dispatcher's tape entries (#445): route each to the arm's own, and answer
/// the identity path here, which is why the arms' tape frames drop theirs.
#[allow(clippy::too_many_lines)]
fn emit_dispatch_tape(
    o: &mut String,
    func: &FuncDef,
    dp: &streaming::DispatchPlan,
    registry: &Registry,
) {
    assert_single_output(func, "a dispatcher's tape entries");
    let base = method_base(func);
    let class = stream_class_name(func);
    let (sig_bars, bar_args) = bar_params(func);
    let out = &func.outputs[0].name;
    let identity = dp.identity.as_ref().map(|idp| idp.pairs[0].1.clone());
    let arms: Vec<_> = dp.arms.iter().filter(|a| a.supported && !a.callee.is_empty()).collect();
    let (head, rest) = split_frame(&arms);
    let label = |arm: &streaming::DispatchArm| arm_tag(dp, arm);
    let tape_args = format!("tape, tapeBase, tapeMask, {bar_args}");
    let params = format!("{class} sp, {TAPE_PARAMS}, {sig_bars}");
    let fwd = format!("sp, {tape_args}");
    // The arm's value as one expression, or the statements that leave it in
    // reach when a multi-output arm has one: in the committed handle on a step,
    // in a sink named `var` on a peek.
    let arm_value = |arm: &streaming::DispatchArm, verb: &str, var: &str| -> (String, String) {
        let cb = common::camel_words(&registry.name_of(&arm.callee));
        let cls = callee_stream_class(registry, &arm.callee);
        let call = format!("{cb}{verb}Tape(({cls}) sp.sub, {tape_args}");
        if arm.out_map.len() == 1 {
            return (String::new(), format!("{call})"));
        }
        let slot = arm
            .out_map
            .iter()
            .position(|s| matches!(s, streaming::OutSlot::Forward(_)))
            .unwrap_or_else(|| panic!("dispatch arm {} forwards no output", arm.label));
        if verb == "Step" {
            let out = &registry.callee_outputs(&arm.callee)[slot];
            return (
                format!("{cls} sub = ({cls}) sp.sub;\n{cb}StepTape(sub, {tape_args});\n"),
                format!("sub.cur_{out}"),
            );
        }
        let ocls = callee_out_class(registry, &arm.callee);
        let field = callee_value_field(registry, &arm.callee, slot);
        (format!("{ocls} {var} = new {ocls}();\n{call}, {var});\n"), format!("{var}.{field}"))
    };
    let emit_case = |o: &mut String, pad: &str, arm: &streaming::DispatchArm, verb: &str, var: &str, tail: &dyn Fn(&str) -> String| {
        let (pre, value) = arm_value(arm, verb, var);
        if pre.is_empty() {
            let _ = writeln!(o, "{pad}case {}:", label(arm));
            for l in tail(&value).lines() {
                let _ = writeln!(o, "{pad}   {l}");
            }
        } else {
            let _ = writeln!(o, "{pad}case {}: {{", label(arm));
            for l in pre.lines().chain(tail(&value).lines()) {
                let _ = writeln!(o, "{pad}   {l}");
            }
            let _ = writeln!(o, "{pad}}}");
        }
    };
    let unreachable =
        "throw new IllegalStateException(\"unreachable: open rejects arms without a sub-stream\");";
    // The second frame: the arms past the first, answering the value.
    let emit_rest = |o: &mut String, verb: &str, var: &str| {
        let _ = writeln!(o, "   private double {base}{verb}TapeRest( {params} )\n   {{");
        let _ = writeln!(o, "      switch( sp.arm )\n      {{");
        for arm in rest {
            emit_case(o, "      ", arm, verb, var, &|v| format!("return {v};"));
        }
        let _ = writeln!(o, "      default:\n         {unreachable}\n      }}\n   }}");
    };

    // --- StepTape -------------------------------------------------------------
    let _ = writeln!(o, "   private double {base}StepTape( {params} )\n   {{");
    let pad = "      ";
    let _ = writeln!(o, "{pad}switch( sp.arm )\n{pad}{{");
    if let Some(inp) = &identity {
        let _ = writeln!(o, "{pad}case {IDENTITY_TAG}:\n{pad}   sp.cur_{out} = {inp};\n{pad}   break;");
    }
    for arm in head {
        emit_case(o, pad, arm, "Step", "subOut", &|v| format!("sp.cur_{out} = {v};\nbreak;"));
    }
    let _ = writeln!(o, "{pad}default:");
    if rest.is_empty() {
        let _ = writeln!(o, "{pad}   break; /* unreachable: open rejects arms without a sub-stream */");
    } else {
        let _ = writeln!(o, "{pad}   sp.cur_{out} = {base}StepTapeRest({fwd});");
        let _ = writeln!(o, "{pad}   break;");
    }
    let _ = writeln!(o, "{pad}}}");
    let _ = writeln!(o, "      sp.outRangeCount++;");
    let _ = writeln!(o, "      return sp.cur_{out};");
    let _ = writeln!(o, "   }}");
    if !rest.is_empty() {
        emit_rest(o, "Step", "subOut");
    }

    // --- PeekTape -------------------------------------------------------------
    let _ = writeln!(o, "   private double {base}PeekTape( {params} )\n   {{");
    let _ = writeln!(o, "      switch( sp.arm )\n      {{");
    if let Some(inp) = &identity {
        let _ = writeln!(o, "      case {IDENTITY_TAG}:\n         return {inp};");
    }
    for arm in head {
        emit_case(o, "      ", arm, "Peek", "subValue", &|v| format!("return {v};"));
    }
    let _ = writeln!(o, "      default:");
    if rest.is_empty() {
        let _ = writeln!(o, "         {unreachable}");
    } else {
        let _ = writeln!(o, "         return {base}PeekTapeRest({fwd});");
    }
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "   }}");
    if !rest.is_empty() {
        emit_rest(o, "Peek", "subValue");
    }

    // --- TapeEvent ------------------------------------------------------------
    if registry.tape_event(&func.name.to_lowercase()) {
        let _ = writeln!(o, "   private int {base}TapeEvent( {class} sp, {TAPE_PARAMS} )\n   {{");
        for arm in arms.iter().filter(|a| registry.tape_event(&a.callee)) {
            let cb = common::camel_words(&registry.name_of(&arm.callee));
            let cls = callee_stream_class(registry, &arm.callee);
            let _ = writeln!(o, "      if( sp.arm == {} ) {{\n         return {cb}TapeEvent(({cls}) sp.sub, tape, tapeBase, tapeMask);\n      }}", label(arm));
        }
        let _ = writeln!(o, "      return Integer.MAX_VALUE;\n   }}");
    }

    // --- TapeDetach -----------------------------------------------------------
    let _ = writeln!(o, "   private int {base}TapeDetach( {class} sp )\n   {{");
    let _ = writeln!(o, "      switch( sp.arm )\n      {{");
    for arm in &arms {
        let cb = common::camel_words(&registry.name_of(&arm.callee));
        let cls = callee_stream_class(registry, &arm.callee);
        let _ = writeln!(o, "      case {}:", label(arm));
        let _ = writeln!(o, "         return {cb}TapeDetach(({cls}) sp.sub);");
    }
    let _ = writeln!(o, "      default:");
    let _ = writeln!(o, "         return 0;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "   }}");
}

// ---------------------------------------------------------------------------
// Period-bank tier (MAVP): a bank of sub-MA streams advanced in lockstep,
// selected per bar by the clamped variable period, every slot reading its
// price history from one tape the bank owns (#445).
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
    // Raw, for the callee's unchanged batch `_Lookback`; `callee_camel` (below)
    // is the recased base for the callee's streaming family.
    let callee_base = registry.name_of(callee);
    let callee_camel = common::camel_words(&callee_base);
    let subty = callee_stream_class(registry, callee);
    let callee_out0 = registry.callee_outputs(callee)[0].clone();
    let base = method_base(func);
    let class = stream_class_name(func);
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
    let clamp_to = |o: &mut String, pad: &str, var: &str, x: &str, h: &str| {
        let _ = writeln!(o, "{pad}int {var} = (int){x};");
        let _ = writeln!(o, "{pad}if( {var} < {h}{min} ) {{");
        let _ = writeln!(o, "{pad}   {var} = {h}{min};");
        let _ = writeln!(o, "{pad}}} else if( {var} > {h}{max} ) {{");
        let _ = writeln!(o, "{pad}   {var} = {h}{max};");
        let _ = writeln!(o, "{pad}}}");
    };
    let clamp = |o: &mut String, pad: &str, x: &str, h: &str| clamp_to(o, pad, "cp", x, h);
    // MATypes whose value is the callee's batch over the tape tail keep no
    // bank: see streaming::window_evaluable.
    let window_labels = registry.window_labels(&func.name.to_lowercase());
    let windowed = !window_labels.is_empty();
    let matype = plan.matype_param.as_str();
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
    // A window-mode open starts from Lookback(max) like the bank does, so every
    // selected period's window must fit inside it; a band where one does not
    // falls back to the bank.
    let window_gate = |o: &mut String| {
        let _ = writeln!(o, "      boolean window = {base}WindowMode({matype});");
        let _ = writeln!(o, "      if( {max} - {min} + 1 < {} ) window = false;", crate::streaming::WINDOW_MIN_BAND);
        let _ = writeln!(o, "      if( window ) {{");
        let _ = writeln!(o, "         for( int bankIdx = 0; bankIdx < nBank; bankIdx++ ) {{");
        let _ = writeln!(
            o,
            "            if( {callee_camel}Lookback({}) > lookbackTotal ) {{",
            callee_args(&format!("{min} + bankIdx"), matype)
        );
        let _ = writeln!(o, "               window = false;");
        let _ = writeln!(o, "               break;");
        let _ = writeln!(o, "            }}");
        let _ = writeln!(o, "         }}");
        let _ = writeln!(o, "      }}");
    };
    let store_window_handle = |o: &mut String| {
        for p in &func.optional_inputs {
            let _ = writeln!(o, "         sp.{0} = {0};", p.name);
        }
        let _ = writeln!(o, "         sp.bank = new {subty}[0];");
    };
    // Every slot opened, then detached from its own history at once, so the
    // opener never holds more than one slot's copy; the tape is sized by the
    // deepest lag any slot reads.
    let open_bank = |o: &mut String, hist: &str, anchor: &str| {
        let _ = writeln!(o, "      {subty}[] bank = new {subty}[nBank];");
        let _ = writeln!(o, "      int reach = 0;");
        let _ = writeln!(o, "      for( int bankIdx = 0; bankIdx < nBank; bankIdx++ ) {{");
        let _ = writeln!(o, "         bank[bankIdx] = {callee_camel}OpenInternal({hist}, {anchor}, {open_opts});");
        let _ = writeln!(o, "         int slotReach = {callee_camel}TapeDetach(bank[bankIdx]);");
        let _ = writeln!(o, "         if( slotReach > reach ) {{");
        let _ = writeln!(o, "            reach = slotReach;");
        let _ = writeln!(o, "         }}");
        let _ = writeln!(o, "      }}");
    };
    let store_handle = |o: &mut String| {
        for p in &func.optional_inputs {
            let _ = writeln!(o, "      sp.{0} = {0};", p.name);
        }
        let _ = writeln!(o, "      sp.bank = bank;");
    };

    // --- handle class -------------------------------------------------------
    let mut fields = base_fields(func);
    fields.push(("tapeMask".into(), "int".into(), "0".into()));
    fields.push(("tapePos".into(), "int".into(), "0".into()));
    fields.push(("tape".into(), "double[]".into(), "new double[0]".into()));
    let event = registry.tape_event(callee);
    let mut extra_members = format!(
        "      // {}ne sub-{} stream per period in [{min}, {max}], advanced in lockstep.\n      private {subty}[] bank;\n",
        if windowed { "Empty in window mode; otherwise o" } else { "O" },
        callee.to_uppercase()
    );
    if event {
        let _ = writeln!(extra_members, "      // Bank steps left before one lands on a {callee_camel}TapeEvent; 0 is always safe.\n      private int bankEventCountdown;");
    }
    // Object-array clone is SHALLOW: the bank must copy element-wise or a peek
    // would advance the live handle's sub-streams through the aliased slots.
    let mut copy_extra = String::new();
    let _ = writeln!(copy_extra, "         this.bank = new {subty}[other.bank.length];");
    let _ = writeln!(copy_extra, "         for( int bankIdx = 0; bankIdx < other.bank.length; bankIdx++ ) {{");
    let _ = writeln!(copy_extra, "            this.bank[bankIdx] = new {subty}(other.bank[bankIdx]);");
    let _ = writeln!(copy_extra, "         }}");
    if event {
        let _ = writeln!(copy_extra, "         this.bankEventCountdown = other.bankEventCountdown;");
    }
    let subs = SubMembers { copy: copy_extra, arm_update: None };
    // The peek frame: only the SELECTED slot is peeked. The other slots' next
    // values are not this bar's answer and peeking is non-committing per
    // handle, so advancing them would be work thrown away — which is why the
    // step advances all of them and the frame does not.
    let mut bank_frame = String::new();
    clamp(&mut bank_frame, "         ", period, "sp.");
    let _ = writeln!(bank_frame, "         int slot = cp - sp.{min};");
    let window_peek = if windowed {
        format!("sp.bank.length == 0 ? core.{base}EvalWindow(sp, {price}, cp) : ")
    } else {
        String::new()
    };
    let _ = writeln!(
        bank_frame,
        "         double cur_{out} = {window_peek}core.{callee_camel}PeekTape(sp.bank[slot], sp.tape, ((sp.tapePos + 1) & sp.tapeMask) + sp.tapeMask + 1, sp.tapeMask, {price});"
    );
    let bank_frame = PeekFrame::falls_through(bank_frame);
    emit_handle_class_with_members(o, func, &fields, &subs, &extra_members, Some(&bank_frame));

    // --- step: the bar into the tape, then ALL slots; output the clamped-period
    // slot --------------------------------------------------------------------
    emit_step_sig(o, func, "");
    if windowed {
        // The tape takes the bar only once the value exists: a failure changes
        // nothing.
        let _ = writeln!(o, "      if( sp.bank.length == 0 ) {{");
        clamp(o, "         ", period, "sp.");
        let _ = writeln!(o, "         double v = {base}EvalWindow(sp, {price}, cp);");
        let _ = writeln!(o, "         sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;");
        let _ = writeln!(o, "         sp.tape[sp.tapePos] = {price};");
        let _ = writeln!(o, "         sp.cur_{out} = v;");
        let _ = writeln!(o, "         return;");
        let _ = writeln!(o, "      }}");
    }
    clamp(o, "      ", period, "sp.");
    let _ = writeln!(o, "      int slot = cp - sp.{min};");
    let _ = writeln!(o, "      sp.tapePos = (sp.tapePos + 1) & sp.tapeMask;");
    let _ = writeln!(o, "      sp.tape[sp.tapePos] = {price};");
    let _ = writeln!(o, "      int tapeBase = sp.tapePos + sp.tapeMask + 1;");
    let _ = writeln!(o, "      for( int bankIdx = 0; bankIdx < sp.bank.length; bankIdx++ ) {{");
    let _ = writeln!(
        o,
        "         double subValue = {callee_camel}StepTape(sp.bank[bankIdx], sp.tape, tapeBase, sp.tapeMask, {price});"
    );
    let _ = writeln!(o, "         if( bankIdx == slot ) {{");
    let _ = writeln!(o, "            sp.cur_{out} = subValue;");
    let _ = writeln!(o, "         }}");
    let _ = writeln!(o, "      }}");
    if event {
        let _ = writeln!(o, "      if( sp.bankEventCountdown == 0 ) {{\n         {base}BankEvent(sp, tapeBase + 1);\n      }} else {{\n         sp.bankEventCountdown--;\n      }}");
    }
    let _ = writeln!(o, "   }}");
    if event {
        let _ = writeln!(o, "   private void {base}BankEvent( {class} sp, int tapeBase )\n   {{");
        let _ = writeln!(o, "      int next = Integer.MAX_VALUE;");
        let _ = writeln!(o, "      for( int bankIdx = 0; bankIdx < sp.bank.length; bankIdx++ ) {{");
        let _ = writeln!(o, "         int n = {callee_camel}TapeEvent(sp.bank[bankIdx], sp.tape, tapeBase, sp.tapeMask);");
        let _ = writeln!(o, "         if( n < next ) {{\n            next = n;\n         }}\n      }}");
        let _ = writeln!(o, "      sp.bankEventCountdown = next;\n   }}");
    }

    // --- tape open: bar b at slot b & tapeMask -------------------------------
    let _ = writeln!(
        o,
        "   private void {base}TapeOpen( {class} sp, double {price}[], int historyLen, int reach )\n   {{"
    );
    // Strictly above: at size == reach the deepest read lands on the current
    // bar's slot and returns the wrong bar with no other symptom.
    let _ = writeln!(o, "      int size = 1;");
    let _ = writeln!(o, "      while( size <= reach ) {{");
    let _ = writeln!(o, "         size <<= 1;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      sp.tape = new double[size];");
    let _ = writeln!(o, "      sp.tapeMask = size - 1;");
    let _ = writeln!(o, "      for( int b = historyLen > size ? historyLen - size : 0; b < historyLen; b++ ) {{");
    let _ = writeln!(o, "         sp.tape[b & sp.tapeMask] = {price}[b];");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      sp.tapePos = (historyLen - 1) & sp.tapeMask;");
    let _ = writeln!(o, "   }}");

    if windowed {
        let enum_ty = func
            .optional_inputs
            .iter()
            .find_map(|p| match &p.param_type {
                ParamType::Enum(n) if p.name == matype => Some(n.as_str()),
                _ => None,
            })
            .expect("a period bank's type selector is an enum parameter");
        let _ = writeln!(o, "   private static boolean {base}WindowMode( {enum_ty} t )\n   {{");
        if window_labels.iter().any(|l| l == "*") {
            let _ = writeln!(o, "      return true;");
        } else {
            let _ = writeln!(o, "      switch( t )\n      {{");
            for label in window_labels {
                let _ = writeln!(o, "      case {}:", super::java::render_java_switch_label(label, enums));
            }
            let _ = writeln!(o, "         return true;");
            let _ = writeln!(o, "      default:");
            let _ = writeln!(o, "         return false;");
            let _ = writeln!(o, "      }}");
        }
        let _ = writeln!(o, "   }}");

        // The window is the `lb` committed bars before the incoming one, read
        // from the tape, then that bar: the same values, in the same order, as
        // the batch reads for it.
        let _ = writeln!(o, "   private double {base}EvalWindow( {class} sp, double {price}, int cp )\n   {{");
        let _ = writeln!(o, "      int lb = {callee_camel}Lookback({});", callee_args("cp", &format!("sp.{matype}")));
        let _ = writeln!(o, "      double[] win = new double[lb + 1];");
        let _ = writeln!(o, "      for( int i = 0; i < lb; i++ ) {{");
        let _ = writeln!(o, "         win[i] = sp.tape[(sp.tapePos + sp.tapeMask + 2 - lb + i) & sp.tapeMask];");
        let _ = writeln!(o, "      }}");
        let _ = writeln!(o, "      win[lb] = {price};");
        let _ = writeln!(o, "      double[] out1 = new double[1];");
        let _ = writeln!(
            o,
            "      {callee_camel}(lb, lb, win, {}, out1);",
            callee_args("cp", &format!("sp.{matype}"))
        );
        let _ = writeln!(o, "      return out1[0];");
        let _ = writeln!(o, "   }}");
    }

    // --- open body (Scalar) -------------------------------------------------
    let own_lb_args: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let own_lb_call = format!("{}Lookback({})", method_base(func), own_lb_args.join(", "));
    emit_open_body_sig(o, func, OutMode::Scalar);
    let _ = writeln!(o, "      int historyLen = {price}.length;");
    emit_open_validation(o, func, OutMode::Scalar, enums);
    let _ = writeln!(o, "      /* An inverted [min, max] period window is invalid (batch rejects). */");
    let _ = writeln!(o, "      if( {min} > {max} ) {{");
    let _ = writeln!(o, "         return RetCode.BAD_PARAM;");
    let _ = writeln!(o, "      }}");
    // Own-lookback precheck BEFORE opening the bank: a bank sub's reject would
    // carry the callee's message prefix, not this function's (stable-prefix
    // contract; the Fill body below has the equivalent check).
    let _ = writeln!(o, "      if( historyLen < {own_lb_call} + 1 ) {{");
    let _ = writeln!(o, "         return RetCode.INSUFFICIENT_HISTORY;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(
        o,
        "      /* Seed EVERY sub at the SHARED max-period lookback, exactly as batch\n\
         \x20      * does: it clamps startIdx up to lookback(maxPeriod) and calls the callee\n\
         \x20      * with that same start for every period. Seeding each sub at its own\n\
         \x20      * (smaller) lookback would seed the recurrence from a different bar and\n\
         \x20      * diverge for every period < maxPeriod. */"
    );
    let _ = writeln!(o, "      int lookbackTotal = {callee_camel}Lookback({lb_args});");
    let _ = writeln!(o, "      int subStart = (startIdx < lookbackTotal)? lookbackTotal : startIdx;");
    // The bank is opened at `subStart`, so the history has to reach it.
    let _ = writeln!(o, "      if( historyLen < subStart + 1 ) {{");
    let _ = writeln!(o, "         return RetCode.INSUFFICIENT_HISTORY;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      int nBank = {max} - {min} + 1;");
    if windowed {
        window_gate(o);
        let _ = writeln!(o, "      if( window ) {{");
        clamp(o, "         ", &format!("{period}[historyLen - 1]"), "");
        store_window_handle(o);
        let _ = writeln!(o, "         {base}TapeOpen(sp, {price}, historyLen, lookbackTotal);");
        let _ = writeln!(o, "         double[] out1 = new double[1];");
        let _ = writeln!(
            o,
            "         {callee_camel}(historyLen - 1, historyLen - 1, {price}, {}, out1);",
            callee_args("cp", matype)
        );
        let _ = writeln!(o, "         sp.cur_{out} = out1[0];");
        let _ = writeln!(o, "         sp.outRangeBegIdx = subStart;");
        let _ = writeln!(o, "         sp.outRangeCount = historyLen - subStart;");
        let _ = writeln!(o, "         return RetCode.SUCCESS;");
        let _ = writeln!(o, "      }}");
    }
    open_bank(o, price, "subStart");
    clamp(o, "      ", &format!("{period}[historyLen - 1]"), "");
    store_handle(o);
    let _ = writeln!(o, "      {base}TapeOpen(sp, {price}, historyLen, reach);");
    let _ = writeln!(o, "      sp.cur_{out} = bank[cp - {min}].cur_{callee_out0};");
    // `subStart` is the resolved max(startIdx, lookback) the whole bank was
    // opened at, which is the range's start by definition (issue #241).
    let _ = writeln!(o, "      sp.outRangeBegIdx = subStart;");
    let _ = writeln!(o, "      sp.outRangeCount = historyLen - subStart;");
    let _ = writeln!(o, "      return RetCode.SUCCESS;");
    let _ = writeln!(o, "   }}");

    // --- open body (Fill): no per-bar array exists to un-discard (the bank
    // yields one selected scalar per bar), so fill genuinely re-runs history:
    // seed the bank on the first-output-bar prefix, emit that bar, then replay
    // the step over the remaining history. ----------------------------------
    emit_open_body_sig(o, func, OutMode::Fill);
    let _ = writeln!(o, "      int historyLen = {price}.length;");
    emit_open_validation(o, func, OutMode::Fill, enums);
    let _ = writeln!(o, "      /* An inverted [min, max] period window is invalid (batch rejects). */");
    let _ = writeln!(o, "      if( {min} > {max} ) {{");
    let _ = writeln!(o, "         return RetCode.BAD_PARAM;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      int lookbackTotal = {callee_camel}Lookback({lb_args});");
    let _ = writeln!(o, "      if( historyLen < lookbackTotal + 1 ) {{");
    let _ = writeln!(o, "         return RetCode.INSUFFICIENT_HISTORY;");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      int nBank = {max} - {min} + 1;");
    if windowed {
        // One batch call per run of equal clamped periods.
        window_gate(o);
        let _ = writeln!(o, "      if( window ) {{");
        let _ = writeln!(o, "         double[] run = new double[historyLen - lookbackTotal];");
        let _ = writeln!(o, "         int t1;");
        let _ = writeln!(o, "         for( int t = lookbackTotal; t < historyLen; t = t1 + 1 ) {{");
        clamp(o, "            ", &format!("{period}[t]"), "");
        let _ = writeln!(o, "            for( t1 = t; t1 + 1 < historyLen; t1++ ) {{");
        clamp_to(o, "               ", "cp2", &format!("{period}[t1 + 1]"), "");
        let _ = writeln!(o, "               if( cp2 != cp ) {{");
        let _ = writeln!(o, "                  break;");
        let _ = writeln!(o, "               }}");
        let _ = writeln!(o, "            }}");
        let _ = writeln!(o, "            {callee_camel}(t, t1, {price}, {}, run);", callee_args("cp", matype));
        let _ = writeln!(o, "            System.arraycopy(run, 0, {out}, t - lookbackTotal, t1 - t + 1);");
        let _ = writeln!(o, "         }}");
        store_window_handle(o);
        let _ = writeln!(o, "         {base}TapeOpen(sp, {price}, historyLen, lookbackTotal);");
        let _ = writeln!(o, "         outBegIdx.value = lookbackTotal;");
        let _ = writeln!(o, "         outNBElement.value = historyLen - lookbackTotal;");
        let _ = writeln!(o, "         sp.cur_{out} = {out}[outNBElement.value - 1];");
        let _ = writeln!(o, "         return RetCode.SUCCESS;");
        let _ = writeln!(o, "      }}");
    }
    let _ = writeln!(o, "      /* Seed each sub at the first output bar (lookbackTotal), NOT the last. */");
    let _ = writeln!(
        o,
        "      double[] seedPrefix = java.util.Arrays.copyOfRange({price}, 0, lookbackTotal + 1);"
    );
    open_bank(o, "seedPrefix", "lookbackTotal");
    let _ = writeln!(o, "      /* First output bar (lookbackTotal), then replay the remaining history. */");
    clamp(o, "      ", &format!("{period}[lookbackTotal]"), "");
    store_handle(o);
    let _ = writeln!(o, "      {base}TapeOpen(sp, seedPrefix, lookbackTotal + 1, reach);");
    let _ = writeln!(o, "      {out}[0] = bank[cp - {min}].cur_{callee_out0};");
    let _ = writeln!(o, "      for( int t = lookbackTotal + 1; t < historyLen; t++ ) {{");
    let _ = writeln!(o, "         {base}StepImpl(sp, {price}[t], {period}[t]);");
    let _ = writeln!(o, "         {out}[t - lookbackTotal] = sp.cur_{out};");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      outBegIdx.value = lookbackTotal;");
    let _ = writeln!(o, "      outNBElement.value = historyLen - lookbackTotal;");
    let _ = writeln!(o, "      sp.cur_{out} = {out}[outNBElement.value - 1];");
    let _ = writeln!(o, "      return RetCode.SUCCESS;");
    let _ = writeln!(o, "   }}");

    emit_open_wrappers(o, func, false, false, false, enums);
}

// ---------------------------------------------------------------------------
// Composed tier (STOCH class): producer transition + pipeline of owned public
// sub-handles, mirroring rust_stream's emit_composed with the managed-language
// simplifications: GC replaces every cleanup ladder and series-free replay,
// and the peek frame drives each sub-stream's own public peek rather than
// committing anything.
// ---------------------------------------------------------------------------

/// Composed producer name map: identical to [`JavaStreamNames`] except the
/// intermediate series' "output" write lands in a `cur_<series>` local.
struct JavaComposedNames {
    series: String,
}

impl streaming::NameMap for JavaComposedNames {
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
    fn ring_wrap(&self) -> streaming::RingWrap {
        streaming::RingWrap::SignMask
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
            let (jty, default) = field_type_and_default(ty);
            let _ = writeln!(o, "{pad}{jty} {name} = {default};");
        }
    }
    for (name, ty) in &cp.map_temps {
        let (jty, default) = field_type_and_default(ty);
        let _ = writeln!(o, "{pad}{jty} {name} = {default};");
    }
    for name in cur_scalars {
        let ty = out_java_type(func, name);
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

/// The composed StepImpl: producer transition (writing `cur_<series>`), then
/// the batch-tail pipeline through the owned sub handles, combine maps per
/// bar, delay-line pushes, and the `sp.cur_*` output stores. No peek flag: peek
/// is the universal deep-copy of the whole tree.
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
    peek_head: &mut String,
) -> Option<String> {
    // In a frame the body is the peek method's, three columns deeper.
    let indent = if frame { 9 } else { 6 };
    let pad = " ".repeat(indent);
    let mut sink = String::new();
    let o: &mut String = if frame { &mut sink } else { o };
    if !frame {
        emit_step_sig(o, func, "");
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
                let ty = out_java_type(func, out);
                let zero = if ty == "int" { "0" } else { "0.0" };
                let _ = writeln!(o, "{pad}{ty} cur_{out} = {zero};");
                aliased.push(out.clone());
            }
        }
    }

    let empty = HashSet::new();
    let ctx = stream_ctx(&empty, counter, stream_fma, enums);

    if let Some(model) = &cp.producer {
        let names = JavaComposedNames {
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
                counter, indent, &declared, EventFrame::Whole, Some(peek_head),
            )?);
        } else {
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
    let verb = if frame { "peek" } else { "update" };
    let _ = writeln!(o, "{pad}/* Pipeline the new bar through the sub-streams (batch tail order). */");
    let lag_names = JavaComposedNames { series: cp.series.clone().unwrap_or_default() };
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
                    // Java has no out-params, so N outputs leave a call in an
                    // object. C2 allocates it unless it inlines the callee's verb,
                    // which `peek_frame_arm_named`'s `outlined` keeps short.
                    let ocls = callee_out_class(registry, &callee_key);
                    let _ = writeln!(o, "{pad}{{");
                    let _ = writeln!(o, "{pad}   {ocls} subOut{sub_idx} = new {ocls}();");
                    let _ = writeln!(o, "{pad}   sp.sub{sub_idx}.{verb}({arg_str}, subOut{sub_idx});");
                    for (k, d) in sub.dsts.iter().enumerate() {
                        let _ = writeln!(
                            o,
                            "{pad}   cur_{d} = subOut{sub_idx}.{};",
                            callee_value_field(registry, &callee_key, k)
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
                        let (jty, _) = field_type_and_default(&st.ty);
                        let _ = writeln!(o, "{pad}{jty} {0} = sp.{0};", st.name);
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
/// (Scalar mode declares local MInteger boxes under the batch names).
pub(super) fn build_composed_open_bodies(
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

/// Composed open body (the merged `Core`, reached at stride 0 and stride 1):
/// scratch `sc_` output arrays + verbatim transcription of the batch body with
/// sub-streams opened at the exact consumption points, then capture.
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
    // The composed fill/scratch path hardcodes double arrays (mirrors C/Rust).
    let empty = HashSet::new();

    if let Some(arm) = &cp.arm {
        emit_open_streamed_arm(o, func, arm, stream_fma, enums, registry, helpers, counter);
    }
    emit_open_body_sig(o, func, OutMode::Core);
    let (region_stmts, tail_stmts) = build_composed_open_bodies(cp, outputs);
    let combined: Vec<Statement> = cleanup_open_body(
        &region_stmts.iter().cloned().chain(tail_stmts.iter().cloned()).collect::<Vec<_>>(),
        registry,
    );
    if cp.arm.is_none() {
        emit_body_decls(o, func, &combined);
    }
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
    // error, so it surfaces as the IllegalStateException the reject-conversion
    // tail already maps InternalError to rather than being silently reported as
    // the sub's insufficient history.
    //
    // Cost: one lookback call per OPEN, on a path that already allocates
    // `historyLen` doubles per output; `update` is untouched. The rejecting path
    // is cheaper for it -- the scratch allocations below never happen.
    {
        let lb_args: Vec<String> =
            func.optional_inputs.iter().map(|p| p.name.clone()).collect();
        let lb_call = format!("{}Lookback({})", method_base(func), lb_args.join(", "));
        let _ = writeln!(o, "      if( historyLen < {lb_call} + 1 ) {{");
        let _ = writeln!(o, "         return RetCode.INSUFFICIENT_HISTORY;");
        let _ = writeln!(o, "      }}");
    }
    if let Some(arm) = &cp.arm {
        let guard = render_expr(&arm.guard, &stream_ctx(&empty, counter, stream_fma, enums), registry, helpers);
        let _ = writeln!(o, "      if( {guard} ) {{");
        let _ = writeln!(o, "         return {}OpenArm(sp, {}, outStride);", method_base(func), open_args(func).join(", "));
        let _ = writeln!(o, "      }}");
        emit_body_decls(o, func, &combined);
    }
    emit_extras_and_candle(o, func, &combined, registry, helpers, counter, stream_fma, enums);
    // At stride 1 the caller's array is already the destination the transcribed
    // tail writes, so the scratch aliases it instead of being allocated and
    // copied back (issue #205). Only the scalar sink still needs its own
    // buffer. See `fill_scratch_may_alias_output` for when this is unsound.
    let alias_fill = cp.fill_scratch_may_alias_output(outputs);
    for out in outputs {
        let ty = out_java_type(func, out);
        if alias_fill {
            let _ = writeln!(
                o,
                "      {ty}[] sc_{out} = outStride == 1 ? {out} : new {ty}[historyLen];"
            );
        } else {
            let _ = writeln!(o, "      {ty}[] sc_{out} = new {ty}[historyLen];");
        }
    }
    for (ty, name, init) in managed_lag_open_locals(cp, "double[]", "null") {
        let _ = writeln!(o, "      {ty} {name} = {init};");
    }

    // Sub-open inserts, keyed to combined region++tail indices. The sub reads
    // the produced series only up to the sub-call's endIdx, so pass a truncated
    // copy; a negative anchor clamps inside the callee exactly like batch.
    // Anchor/endIdx expressions may read MInteger locals of the transcribed
    // region (MACDEXT's outNbElement1), so render them with the region's
    // address-of sets.
    let mut ins_address_of = collect_address_of_vars(&combined);
    let ins_double_address_of = collect_double_address_of_vars(&combined, &ins_address_of);
    for name in &ins_double_address_of {
        ins_address_of.remove(name);
    }
    let ins_ctx = JavaRenderCtx {
        single_precision: false,
        key_slots: None,
        address_of_vars: &ins_address_of,
        double_address_of_vars: &ins_double_address_of,
        float_input_params: &empty,
        inline_counter: counter,
        fma: Some(stream_fma),
        matype_map: build_matype_map(enums, crate::ir::Lang::Java),
    };
    let region_len = region_stmts.len();
    // Own inputs are exactly `historyLen` long — `emit_open_validation` above
    // rejects any input whose length differs from the first one's, and
    // `endIdx` is `historyLen - 1` — so a copy of `[0, endIdx]` out of one of
    // them reproduces the array it was taken from. See the elision below.
    let own_inputs: HashSet<String> = streaming::input_array_names(func).into_iter().collect();
    let lag = JavaLagOpen { cp, outputs, ctx: &ins_ctx, registry, helpers };
    let mut inserts: Vec<(usize, u8, String)> = streaming::lag_inserts(cp, region_len, &|t, a| lag.emit(t, a, 6));
    // Combined-body indices whose statement a fused sub-open replaced.
    let mut replaced: HashSet<usize> = HashSet::new();
    for (si, sub) in cp.subs.iter().enumerate() {
        let mut t = String::new();
        let callee_key = sub.callee.to_lowercase();
        let cls = callee_stream_class(registry, &callee_key);
        let callee_base = common::camel_words(&registry.name_of(&callee_key));
        let sc_rewrite = |e: &Expr| -> Expr {
            streaming::rewrite_expr(e, &|x| match x {
                Expr::Var(v) if outputs.contains(&v) => Expr::Var(format!("sc_{v}")),
                other => other,
            })
        };
        let anchor = render_expr(&sc_rewrite(&sub.s_arg), &ins_ctx, registry, helpers);
        let e_arg = render_expr(&sc_rewrite(&sub.e_arg), &ins_ctx, registry, helpers);
        let srcs: Vec<String> = sub
            .srcs
            .iter()
            .map(|src| {
                let name = if outputs.contains(src) {
                    format!("sc_{src}")
                } else {
                    src.clone()
                };
                // Java has no slice type, so the range the callee may read is
                // conveyed by materializing it. Where the range is the whole
                // array the copy conveys nothing the array does not already
                // say, and it is a `historyLen`-element allocate-copy-discard
                // per sub-open (issue #203). Both halves of the condition are
                // decidable here: the source is one of our own inputs (so its
                // length is `historyLen`, checked above) and the range ends at
                // `endIdx` (`historyLen - 1`). Nothing mutates the argument —
                // the same parameter is `const double[]` in the C prototype
                // and `&[f64]` in Rust — so the copy was never a defence.
                if own_inputs.contains(&name) && e_arg == "endIdx" {
                    name
                } else {
                    format!("java.util.Arrays.copyOfRange({name}, 0, ({e_arg}) + 1)")
                }
            })
            .collect();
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
        // Fused (issue #192): one pass that BOTH warms the handle and fills this
        // sub-call's destination, so the batch sub-call transcribed next has
        // nothing left to compute and is dropped.
        let fused = sub.is_fusable()
            .then(|| streaming::batch_call_out_args(&tail_stmts[sub.tail_idx], sub))
            .flatten();
        if let Some((out_meta, dsts)) = fused {
            let rend = |e: &Expr| render_expr(&sc_rewrite(e), &ins_ctx, registry, helpers);
            let metas: Vec<String> = out_meta.iter().map(|e| rend(e)).collect();
            let dst_args: Vec<String> = dsts.iter().map(|e| rend(e)).collect();
            let _ = writeln!(
                t,
                "      {cls} sub{si} = {callee_base}OpenAndFillInternal({}, {anchor}{opt_tail}, {}, {});",
                srcs.join(", "),
                metas.join(", "),
                dst_args.join(", ")
            );
            // Keep the assignment the transcribed error handling reads.
            if let Statement::Assign { target, .. } = &tail_stmts[sub.tail_idx] {
                let _ = writeln!(
                    t,
                    "      {} = RetCode.SUCCESS;",
                    render_expr(&sc_rewrite(target), &ins_ctx, registry, helpers)
                );
            }
            replaced.insert(region_len + sub.tail_idx);
        } else {
            let _ = writeln!(
                t,
                "      {cls} sub{si} = {callee_base}OpenInternal({}, {anchor}{opt_tail});",
                srcs.join(", ")
            );
        }
        inserts.push((region_len + sub.tail_idx, 2, t));
    }
    let inserts = streaming::order_lag_inserts(inserts);

    emit_open_region(o, func, &combined, enums, registry, helpers, counter, stream_fma, &inserts, &replaced);

    // --- capture ------------------------------------------------------------
    let _ = writeln!(o, "      /* Capture the live producer state + sub handles. */");
    let _ = writeln!(o, "      if( outNBElement.value < 1 ) {{");
    let _ = writeln!(o, "         return RetCode.INSUFFICIENT_HISTORY;");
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
        // The producer's own "output" is the intermediate series, so its
        // cur seeding is suppressed; the real outputs seed from sc_ below.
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
    emit_cur_capture(o, outputs, CurSource::Scratch);
    // Both modes compute into `sc_*` and seed `sp.cur_*` from it above; only the
    // hand-back differs, and it is the ONE place a stride multiply cannot express
    // the difference — a bulk copy takes a base array, not a subscript. At stride
    // 0 there is nothing to hand back: the scalar sink is one element and the
    // handle already carries the value.
    if !alias_fill {
        for out in outputs {
            let _ = writeln!(
                o,
                "      if( outStride == 1 ) System.arraycopy(sc_{out}, 0, {out}, 0, outNBElement.value);"
            );
        }
    }
    let _ = writeln!(o, "      return RetCode.SUCCESS;");
    let _ = writeln!(o, "   }}");
}

/// Open's delay-line locals as `(type, name, initial value)`, for the Java-shaped
/// backends; `buf_ty`/`buf_init` spell the buffer local.
pub(super) fn managed_lag_open_locals(
    cp: &streaming::ComposedPlan,
    buf_ty: &'static str,
    buf_init: &'static str,
) -> Vec<(&'static str, String, &'static str)> {
    let mut out = Vec::new();
    for name in streaming::lag_handle_fields(cp) {
        if name.starts_with("lagBuf") {
            out.push((buf_ty, name, buf_init));
        } else {
            out.push(("int", name, "0"));
        }
    }
    for (k, line) in cp.lines.iter().enumerate() {
        for j in 0..line.taps.len() {
            let init = if cp.tap_under_arm(k, j) { "-1" } else { "0" };
            out.push(("int", streaming::lag_depth_local(k, j), init));
        }
    }
    for s in 0..cp.snapshots.len() {
        out.push(("int", streaming::lag_nb_local(s), "0"));
    }
    out
}

/// Renders the composed Open's delay-line actions in Java.
struct JavaLagOpen<'a> {
    cp: &'a streaming::ComposedPlan<'a>,
    outputs: &'a [String],
    ctx: &'a JavaRenderCtx<'a>,
    registry: &'a Registry,
    helpers: &'a HelperRegistry,
}

impl JavaLagOpen<'_> {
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
                fail(o, &format!("{} < {floor}", self.batch(count)), "INSUFFICIENT_HISTORY");
            }
            OpenAction::Presume { edge } => {
                fail(o, &format!("{} != 0", self.formula(*edge)), "INTERNAL_ERROR");
            }
            OpenAction::Capture { line, tap } => {
                let t = &cp.lines[*line].taps[*tap];
                let d = streaming::lag_depth_local(*line, *tap);
                let nb = streaming::lag_nb_local(cp.snapshot_of(cp.lines[*line].def).expect("snapshotted line"));
                let _ = writeln!(o, "{pad}{d} = {};", self.formula(t.edge));
                fail(o, &format!("{d} < {} || {d} > {nb} - 1", t.capture_floor()), "INTERNAL_ERROR");
            }
            OpenAction::Seed { line } => {
                let l = &cp.lines[*line];
                let (buf, cap, pos) = (
                    lag_line_field(*line, LineField::Buf),
                    lag_line_field(*line, LineField::Cap),
                    lag_line_field(*line, LineField::Pos),
                );
                let _ = writeln!(o, "{pad}{cap} = {};", managed_lag_cap(cp, *line, Some("Math.max")));
                for (j, tap) in l.taps.iter().enumerate() {
                    if tap.back == streaming::TapBack::Field {
                        let d = streaming::lag_depth_local(*line, j);
                        let _ = writeln!(o, "{pad}{} = ({d} < 0) ? 0 : {cap} - {d};", lag_line_field(*line, LineField::Back(j)));
                    }
                }
                let nb = streaming::lag_nb_local(cp.snapshot_of(l.def).expect("snapshotted line"));
                let src = self.batch(&Expr::Var(cp.defs[l.def].name.clone()));
                let _ = writeln!(o, "{pad}{buf} = new double[Math.max({cap}, 1)];");
                let _ = writeln!(o, "{pad}System.arraycopy({src}, {nb} - {cap}, {buf}, 0, {cap});");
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

/// A line's capacity through the backend's two-argument `max`, or a select
/// where the backend has none that matches C.
pub(super) fn managed_lag_cap(cp: &streaming::ComposedPlan, k: usize, max: Option<&str>) -> String {
    let (floor, mut terms) = cp.lag_cap_terms(k);
    if floor {
        terms.insert(0, "0".to_string());
    }
    let mut acc = terms.remove(0);
    for t in terms {
        acc = match max {
            Some(m) => format!("{m}({acc}, {t})"),
            None => format!("({acc} > {t} ? {acc} : {t})"),
        };
    }
    acc
}

/// `MacdStream` or `PpoArmStream`: the stream an arm runs.
fn arm_stream_class(arm: &StreamedArm, registry: &Registry) -> String {
    match &arm.body {
        ArmBody::Callee { callee, .. } => callee_stream_class(registry, callee),
        ArmBody::Own(own) => stream_class_name(own),
    }
}

/// The names an open core takes between its handle and its stride.
fn open_args(func: &FuncDef) -> Vec<String> {
    let mut args = streaming::input_array_names(func);
    args.push("startIdx".to_string());
    args.extend(func.optional_inputs.iter().map(|p| p.name.clone()));
    args.extend(["outBegIdx".to_string(), "outNBElement".to_string()]);
    args.extend(func.outputs.iter().map(|out| out.name.clone()));
    args
}

/// The stream of an arm that has a loop of its own, private to `Core`: the
/// handle holds the carried state and the last values, and its range is the
/// public handle's.
fn emit_arm_stream(
    o: &mut String,
    own: &FuncDef,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    assert_single_output(own, "a private arm stream");
    let Ok(StreamPlan::Loop(model)) = streaming::validate_streamable(own, registry) else {
        panic!("{}: a streamed arm is one loop", own.name)
    };
    let stream_fma = stream_fma_sets(own);
    let step_settings = detect_candle_settings(&model.steady_stmts);
    let fields = state_fields(own, &model, &step_settings);
    let frame = peek_frame_arm_named(
        own, &model, &JavaStreamNames, &fields, &step_settings, &stream_fma, enums, registry, helpers,
        counter, 9, &BTreeSet::new(), EventFrame::Whole, None,
    )
    .unwrap_or_else(|| panic!("{}: no peek frame", own.name));
    let class = stream_class_name(own);
    let _ = writeln!(o, "   private static final class {class} {{");
    for (name, jty, _) in &fields {
        let _ = writeln!(o, "      private {jty} {name};");
    }
    let _ = writeln!(o, "\n      private {class}() {{}}");
    let _ = writeln!(o, "\n      private {class}( {class} other ) {{");
    emit_field_copies(o, &fields);
    let _ = writeln!(o, "      }}");
    let (sig_bars, _) = bar_params(own);
    let _ = writeln!(o, "\n      private {} peek( {sig_bars} ) {{", out_java_type(own, &own.outputs[0].name));
    let _ = writeln!(o, "         {class} sp = this;");
    o.push_str(&frame);
    let _ = writeln!(o, "         return {};\n      }}\n   }}", fresh_value_expr_local(own));
    emit_step(o, own, "", &model, &step_settings, &stream_fma, enums, registry, helpers, counter, EventFrame::Whole);
    let sink_frame = emit_open_body(
        o, own, &model, model.body, &fields, &step_settings, &stream_fma, enums, registry, helpers, counter,
    );
    assert!(!sink_frame, "{}: `OpenArm` must run the sink frame at stride 0", own.name);
}

/// The body of `if( arm != null )` in the public handle's update or peek.
fn arm_bar(func: &FuncDef, arm: &StreamedArm, registry: &Registry, peek: bool) -> String {
    let (_, bars) = bar_params(func);
    let first = &func.outputs[0].name;
    let mut o = String::new();
    match &arm.body {
        ArmBody::Callee { callee, .. } if has_value_class(func) => {
            let ocls = callee_out_class(registry, callee);
            let on = if peek { "sp.arm.peek" } else { "this.arm.update" };
            let _ = writeln!(o, "            {ocls} armOut = new {ocls}();");
            let _ = writeln!(o, "            {on}({bars}, armOut);");
            for (k, out) in func.outputs.iter().enumerate() {
                let to = if peek { format!("out.{}", value_field_name(&out.name)) } else { format!("this.cur_{}", out.name) };
                let _ = writeln!(o, "            {to} = armOut.{};", callee_value_field(registry, callee, k));
            }
            if peek {
                let _ = writeln!(o, "            return;");
            }
        }
        _ if peek => {
            let _ = writeln!(o, "            return sp.arm.peek({bars});");
        }
        ArmBody::Callee { .. } => {
            let _ = writeln!(o, "            this.cur_{first} = this.arm.update({bars});");
        }
        ArmBody::Own(own) => {
            let _ = writeln!(o, "            core.{}StepImpl(this.arm, {bars});", method_base(own));
            let _ = writeln!(o, "            this.cur_{first} = this.arm.cur_{first};");
        }
    }
    o
}

/// `<base>OpenArm`: opens the arm's stream into a handle that holds no
/// sub-stream.
#[allow(clippy::too_many_arguments)]
fn emit_open_streamed_arm(
    o: &mut String,
    func: &FuncDef,
    arm: &StreamedArm,
    stream_fma: &FmaVarSets,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let mut sig = String::new();
    emit_open_body_sig(&mut sig, func, OutMode::Core);
    o.push_str(&sig.replacen("OpenImpl(", "OpenArm(", 1));
    let class = arm_stream_class(arm, registry);
    let arm_outputs = match &arm.body {
        ArmBody::Callee { callee, opt_args } => {
            let base = common::camel_words(&registry.name_of(callee));
            let empty = HashSet::new();
            let ctx = stream_ctx(&empty, counter, stream_fma, enums);
            let mut args = streaming::input_array_names(func);
            args.push("startIdx".to_string());
            args.extend(opt_args.iter().map(|a| render_expr(a, &ctx, registry, helpers)));
            let args = args.join(", ");
            let outs = func.outputs.iter().map(|out| out.name.clone()).collect::<Vec<_>>().join(", ");
            let _ = writeln!(o, "      {class} arm;");
            let _ = writeln!(o, "      if( outStride == 1 ) {{");
            let _ = writeln!(o, "         arm = {base}OpenAndFillInternal({args}, outBegIdx, outNBElement, {outs});");
            let _ = writeln!(o, "      }} else {{");
            let _ = writeln!(o, "         arm = {base}OpenInternal({args});");
            let _ = writeln!(o, "         outBegIdx.value = arm.outRange().begIdx();");
            let _ = writeln!(o, "         outNBElement.value = arm.outRange().count();");
            let _ = writeln!(o, "      }}");
            registry.callee_outputs(callee).to_vec()
        }
        ArmBody::Own(own) => {
            let base = method_base(own);
            let args = open_args(own).join(", ");
            let _ = writeln!(o, "      {class} arm = new {class}();");
            let _ = writeln!(o, "      RetCode retCode = {base}OpenImpl(arm, {args}, outStride);");
            let _ = writeln!(o, "      if( retCode != RetCode.SUCCESS ) {{\n         return retCode;\n      }}");
            own.outputs.iter().map(|out| out.name.clone()).collect()
        }
    };
    let _ = writeln!(o, "      sp.arm = arm;");
    for p in &func.optional_inputs {
        let _ = writeln!(o, "      sp.{0} = {0};", p.name);
    }
    for (out, from) in func.outputs.iter().zip(&arm_outputs) {
        let _ = writeln!(o, "      sp.cur_{} = arm.cur_{from};", out.name);
    }
    let _ = writeln!(o, "      return RetCode.SUCCESS;\n   }}");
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
    // Delay lines ride the field list (primitive arrays auto-clone in the copy
    // constructor); sub handles need per-callee copy constructors (copy_extra).
    for name in streaming::lag_handle_fields(cp) {
        if name.starts_with("lagBuf") {
            fields.push((name, "double[]".into(), "new double[1]".into()));
        } else {
            fields.push((name, "int".into(), "0".into()));
        }
    }
    for st in &cp.map_state {
        let (jty, default) = field_type_and_default(&st.ty);
        fields.push((st.name.clone(), jty, default));
    }
    let mut extra_members = String::new();
    let mut copy_extra = String::new();
    for (si, sub) in cp.subs.iter().enumerate() {
        let callee_key = sub.callee.to_lowercase();
        let cls = callee_stream_class(registry, &callee_key);
        let _ = writeln!(extra_members, "      private {cls} sub{si};");
        // Beside an arm, whichever of the two is not open is null.
        let absent = if cp.arm.is_some() { format!("other.sub{si} == null ? null : ") } else { String::new() };
        let _ = writeln!(copy_extra, "         this.sub{si} = {absent}new {cls}(other.sub{si});");
    }
    if let Some(arm) = &cp.arm {
        let cls = arm_stream_class(arm, registry);
        let _ = writeln!(extra_members, "      private {cls} arm;");
        let _ = writeln!(copy_extra, "         this.arm = other.arm == null ? null : new {cls}(other.arm);");
    }
    let subs = SubMembers {
        copy: copy_extra,
        arm_update: cp.arm.as_ref().map(|arm| arm_bar(func, arm, registry, false)),
    };
    let mut peek_head = String::new();
    let frame = {
        let mut sink = String::new();
        emit_composed_step(
            &mut sink, func, cp, &step_settings, stream_fma, registry, &outputs, enums,
            helpers, counter, &fields, true, &mut peek_head,
        )
    };
    let frame = frame.map(|body| match &cp.arm {
        Some(arm) => format!("         if( sp.arm != null ) {{\n{}         }}\n{body}", arm_bar(func, arm, registry, true)),
        None => body,
    });
    let frame = frame.map(PeekFrame::falls_through);
    emit_handle_class_with_members(o, func, &fields, &subs, &extra_members, frame.as_ref());

    o.push_str(&peek_head);
    emit_composed_step(
        o, func, cp, &step_settings, stream_fma, registry, &outputs, enums, helpers,
        counter, &fields, false, &mut peek_head,
    );
    emit_composed_open(
        o, func, cp, &step_settings, stream_fma, &outputs, enums, registry, helpers, counter,
    );
    emit_open_and_fill_internal_wrapper(o, func, true);
    emit_open_wrappers(o, func, true, false, false, enums);
    if let Some(ArmBody::Own(own)) = cp.arm.as_ref().map(|arm| &arm.body) {
        emit_arm_stream(o, own, enums, registry, helpers, counter);
    }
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
    let base = method_base(func);
    let class = stream_class_name(func);
    let in_sig: Vec<String> = streaming::input_array_names(func)
        .iter()
        .map(|a| format!("double {a}[]"))
        .collect();
    let in_fwd: Vec<String> = streaming::input_array_names(func);
    let outs: Vec<String> = func.outputs.iter().map(|out| out.name.clone()).collect();
    let mut fi_sig: Vec<String> = in_sig.clone();
    fi_sig.push("int startIdx".to_string());
    for p in &func.optional_inputs {
        fi_sig.push(format!("{} {}", opt_param_java_type(&p.param_type), p.name));
    }
    fi_sig.push("MInteger outBegIdx".to_string());
    fi_sig.push("MInteger outNBElement".to_string());
    for out in &outs {
        fi_sig.push(format!("{} {}[]", out_java_type(func, out), out));
    }
    let _ = writeln!(
        o,
        "   /* {base}OpenAndFill anchored at startIdx — the composed-open fusion seam. */"
    );
    let _ = writeln!(
        o,
        "   {class} {base}OpenAndFillInternal( {} )\n   {{",
        fi_sig.join(", ")
    );
    let _ = writeln!(o, "      {class} sp = new {class}(this);");
    let mut fi_args: Vec<String> = vec!["sp".to_string()];
    fi_args.extend(in_fwd.iter().cloned());
    fi_args.push("startIdx".to_string());
    for p in &func.optional_inputs {
        fi_args.push(p.name.clone());
    }
    fi_args.push("outBegIdx".to_string());
    fi_args.push("outNBElement".to_string());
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
    let _ = writeln!(o, "      sp.outRangeBegIdx = outBegIdx.value;");
    let _ = writeln!(o, "      sp.outRangeCount = outNBElement.value;");
    emit_reject_conversion(o, func, "openAndFill", Some("startIdx"), "");
    let _ = writeln!(o, "   }}");
}
