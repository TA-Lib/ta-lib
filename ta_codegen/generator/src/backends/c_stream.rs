//! C emitter for the streaming (incremental) API — docs/streaming-api-design.md.
//!
//! For every function whose YAML declares a `streaming:` tier, the generated
//! `src/ta_func/ta_<NAME>.c` gains a stream section after the batch variants:
//!
//! - `struct TA_<NAME>_Stream` — params, carried scalars, lag slots;
//! - `static void TA_<NAME>_StepImpl(...)` — the transition function (the batch
//!   steady-loop body on rewritten IR) that `Update` runs on the live state;
//!   `Peek` inlines the same transition rewritten to commit nothing, against a
//!   `const` binding of the caller's own handle;
//! - `TA_LIB_API TA_RetCode TA_<NAME>_Open/Update/Peek/Close` — the public
//!   lifecycle (proposal §"API shape per backend").
//!
//! `Open` transcribes the ENTIRE batch body (startIdx=0, endIdx=historyLen-1,
//! output writes redirected to `lastValue_*` scalars) and then captures the
//! still-live locals into the freshly allocated state struct — batch-equal
//! state by construction, seeding/unstable-period handling
//! carried verbatim. Bit-exactness versus `batch(startIdx=0)` follows because
//! every rewritten statement renders through the same [`super::c`] renderer
//! in the same order.

use std::cell::Cell;
use std::collections::{BTreeSet, HashMap};
use std::fmt::Write as _;

use crate::helper_registry::HelperRegistry;
use crate::ir::{EnumDef, Expr, FuncDef, ParamType, Statement, VarType};
use crate::registry::Registry;
use crate::streaming::periodic::{self, EventFrame};
use crate::streaming::{self, circ_storages, CircState, DispatchPlan, StreamModel, StreamPlan};

use super::c::{
    c_decl, emit_opt_param_validation, render_c_switch_label, render_expression,
    render_statement, render_statement_stream,
};
use super::countdown;
use super::fma;
use super::handle_layout;

/// C name mapping for the transition rewrite: state fields through the
/// handle pointer, current bars as same-named scalar params, outputs as
/// same-named out-pointers.
struct CNames;

impl streaming::NameMap for CNames {
    fn tests_slot_offset(&self) -> bool {
        true
    }
    fn state(&self, name: &str) -> String {
        format!("sp->{name}")
    }
    fn bar(&self, array: &str) -> String {
        array.to_string()
    }
    fn output(&self, name: &str) -> Expr {
        Expr::PointerDeref(name.to_string())
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        format!("sp->ring_{var}_{array}")
    }
    fn ring_pos(&self, var: &str) -> String {
        format!("sp->ringPos_{var}")
    }
    fn ring_lag(&self, var: &str) -> String {
        format!("sp->ringLag_{var}")
    }
    fn ring_cap(&self, var: &str) -> String {
        format!("sp->ringCap_{var}")
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        format!("sp->win_{var}_{array}")
    }
    fn win_pos(&self, var: &str) -> String {
        format!("sp->winPos_{var}")
    }
    fn win_cap(&self, var: &str) -> String {
        format!("sp->winCap_{var}")
    }
    fn circ_buf(&self, storage: &str) -> String {
        format!("sp->cb_{storage}")
    }
    fn extrema_buf(&self, array: &str) -> String {
        format!("sp->x_{array}")
    }
    fn extrema_mask(&self) -> String {
        "sp->xMask".to_string()
    }
}

/// [`CNames`] for a tape frame (#445).
struct CTapeNames(streaming::TapeNames);

impl streaming::NameMap for CTapeNames {
    fn tests_slot_offset(&self) -> bool {
        true
    }
    fn state(&self, name: &str) -> String {
        streaming::NameMap::state(&CNames, name)
    }
    fn bar(&self, array: &str) -> String {
        streaming::NameMap::bar(&CNames, array)
    }
    fn output(&self, name: &str) -> Expr {
        streaming::NameMap::output(&CNames, name)
    }
    fn ring_buf(&self, var: &str, array: &str) -> String {
        streaming::NameMap::ring_buf(&CNames, var, array)
    }
    fn ring_pos(&self, var: &str) -> String {
        streaming::NameMap::ring_pos(&CNames, var)
    }
    fn ring_lag(&self, var: &str) -> String {
        streaming::NameMap::ring_lag(&CNames, var)
    }
    fn ring_cap(&self, var: &str) -> String {
        streaming::NameMap::ring_cap(&CNames, var)
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        streaming::NameMap::win_buf(&CNames, var, array)
    }
    fn win_pos(&self, var: &str) -> String {
        streaming::NameMap::win_pos(&CNames, var)
    }
    fn win_cap(&self, var: &str) -> String {
        streaming::NameMap::win_cap(&CNames, var)
    }
    fn circ_buf(&self, storage: &str) -> String {
        streaming::NameMap::circ_buf(&CNames, storage)
    }
    fn extrema_buf(&self, array: &str) -> String {
        streaming::NameMap::extrema_buf(&CNames, array)
    }
    fn extrema_mask(&self) -> String {
        streaming::NameMap::extrema_mask(&CNames)
    }
    fn tape(&self) -> Option<streaming::TapeNames> {
        Some(self.0.clone())
    }
}

/// C type of an optional parameter.
fn opt_param_c_type(p: &ParamType) -> &'static str {
    match p {
        ParamType::Real => "double",
        ParamType::Integer => "int",
        ParamType::Enum(_) => "TA_MAType",
        ParamType::Price(_) => unreachable!("price optional params do not exist"),
    }
}

/// `TA_<NAME>` in upper case.
fn uname(func: &FuncDef) -> String {
    func.name.to_uppercase()
}

/// The scratch a dispatch arm's `Discard` slot (the analyzer admits at most one)
/// writes into: its C element type and a name built from the callee output
/// (`outFAMA` -> `famaScratch`).
fn arm_scratch(arm: &streaming::DispatchArm, registry: &Registry) -> Option<(&'static str, String)> {
    let def = registry.def(&arm.callee);
    arm.out_map
        .iter()
        .position(|slot| *slot == streaming::OutSlot::Discard)
        .map(|k| {
            let out = def.and_then(|d| d.outputs.get(k));
            let ty = match out.map(|o| &o.param_type) {
                Some(ParamType::Integer) => "int",
                _ => "double",
            };
            let base = out.map_or("discard", |o| o.name.strip_prefix("out").unwrap_or(&o.name));
            let stem = if base.chars().all(|c| !c.is_ascii_lowercase()) {
                base.to_ascii_lowercase()
            } else {
                let mut c = base.chars();
                c.next().map_or_else(String::new, |f| std::iter::once(f.to_ascii_lowercase()).chain(c).collect())
            };
            (ty, format!("{stem}Scratch"))
        })
}

/// The callee output-argument list for one supported dispatch arm, built from
/// its [`streaming::OutSlot`] map: `Forward(k)` passes the dispatch func's own
/// output `k`, `Discard` its [`arm_scratch`] — by address where the sink is a
/// scalar. For a same-arity arm (every single-output MA) this is exactly
/// `outputs.join(", ")`.
fn dispatch_arm_out_args(
    arm: &streaming::DispatchArm,
    outputs: &[String],
    registry: &Registry,
    scalar: bool,
) -> String {
    let scratch = arm_scratch(arm, registry);
    arm.out_map
        .iter()
        .map(|slot| match (slot, &scratch) {
            (streaming::OutSlot::Forward(k), _) => outputs[*k].clone(),
            (streaming::OutSlot::Discard, Some((_, name))) => {
                if scalar { format!("&{name}") } else { name.clone() }
            }
            (streaming::OutSlot::Discard, None) => unreachable!("a Discard slot has a scratch"),
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// The optional-parameter piece of Open's signature: `int optInTimePeriod, `...
fn opt_params_sig(func: &FuncDef) -> String {
    let mut s = String::new();
    for p in &func.optional_inputs {
        let _ = write!(s, "{} {}, ", opt_param_c_type(&p.param_type), p.name);
    }
    s
}

/// C element type of an output.
fn out_c_type(func: &FuncDef, name: &str) -> &'static str {
    let is_int = func
        .outputs
        .iter()
        .any(|o| o.name == name && o.param_type == ParamType::Integer);
    if is_int { "int" } else { "double" }
}

/// The per-output out-pointer piece: `double *outReal, int *outInteger, ...`.
fn out_params_sig(func: &FuncDef) -> String {
    func.outputs
        .iter()
        .map(|o| format!("{} *{}", out_c_type(func, &o.name), o.name))
        .collect::<Vec<_>>()
        .join(", ")
}

/// `Open` and `OpenAndFill` are ONE emission: `TA_<N>_OpenImpl`, whose per-bar
/// output writes are subscripted `out[(<idx>) * outStride]`.
///
/// `OpenAndFill` passes stride 1 and the caller's array, so the array is
/// bit-identical to `batch(startIdx=0, endIdx=len-1)`. `OpenInternal` passes
/// stride 0 and a one-element scalar sink: every write collapses onto slot 0, so
/// after the replay that slot holds the last history value — which is also what
/// makes the previous-output feedback reads (`out[outIdx - 1]`) and the capture
/// epilogue's `out[*outNBElement - 1]` resolve with no special case. Both leave
/// the same handle (one capture epilogue). See docs/streaming-api-design.md.
///
/// Exempt tiers keep two hand-written bodies and never used this machinery:
/// `Dispatch` (MA) hands the fill to a sub's public `OpenAndFill`, and
/// `PeriodBank` (MAVP) runs a genuinely different warm-up per mode.
pub(crate) const OUT_STRIDE: &str = "outStride";

/// The stride-scaled subscript for an output write/read inside the core.
fn stride_index(idx: &str) -> String {
    format!("({idx}) * {OUT_STRIDE}")
}

/// `<idx>` -> `<idx> * outStride`, as IR. Applied to EVERY output subscript in
/// the transcribed body — writes and previous-output feedback reads alike — so
/// the one body serves both entry points. The index may carry a side effect
/// (`outIdx++`); multiplying leaves it evaluated exactly once.
fn scale_by_stride(idx: Expr) -> Expr {
    Expr::BinOp(
        Box::new(idx),
        crate::ir::BinOp::Mul,
        Box::new(Expr::Var(OUT_STRIDE.to_string())),
    )
}

/// The per-output array piece of `OpenAndFill`: `double outReal[], int outInteger[], ...`.
fn out_fill_arrays_sig(func: &FuncDef) -> String {
    func.outputs
        .iter()
        .map(|o| format!("{} {}[]", out_c_type(func, &o.name), o.name))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Public `OpenAndFill` prototype (no trailing `;`). Same input head as `Open`
/// (`stream**`, history arrays, `historyLen`, optional params — startIdx is
/// implicitly 0), then the batch API's own output tail (`int *outBegIdx`,
/// `int *outNBElement`, one caller-owned array per output). One pass fills the
/// full history AND leaves a live handle. Shared by the header emitter and the
/// definition so the two can never drift (MSVC C2375).
pub fn open_and_fill_signature(func: &FuncDef) -> String {
    let n = uname(func);
    let mut history = String::new();
    for a in streaming::input_array_names(func) {
        let _ = write!(history, "const double {a}[], ");
    }
    format!(
        "TA_LIB_API TA_RetCode TA_{n}_OpenAndFill( TA_{n}_Stream **stream, {}int historyLen, {}int *outBegIdx, int *outNBElement, {} )",
        history,
        opt_params_sig(func),
        out_fill_arrays_sig(func)
    )
}

/// `OpenAndFillInternal` prototype (no trailing `;`): `OpenAndFill` anchored at
/// a caller-supplied `startIdx` instead of an implicit 0.
///
/// This is what lets a COMPOSED Open warm a sub-handle and fill that sub-call's
/// destination in ONE pass (issue #192). Before it, the composed tier opened the
/// sub-stream over the history AND re-ran the transcribed batch sub-call over
/// the same range — the same numbers computed twice, which measured as
/// `TA_STDDEV_Open` costing 1.49x its own batch pass while every direct stream
/// sat at 1.0.
///
/// It carries NO aliasing rejection, unlike the public wrapper. That is not an
/// oversight: the generator emits a call to it only for a sub-call whose
/// destinations alias neither its sources nor each other
/// ([`streaming::SubCallStep::is_fusable`]), so the check could never fire, and the
/// one sub-call that DOES write in place (STOCH's slow-K `TA_MA` over
/// `tempBuffer`) keeps the unfused two-pass form precisely because this wrapper
/// would be unsound there.
pub fn open_and_fill_internal_signature(func: &FuncDef) -> String {
    let n = uname(func);
    let mut history = String::new();
    for a in streaming::input_array_names(func) {
        let _ = write!(history, "const double {a}[], ");
    }
    format!(
        "TA_RetCode TA_{n}_OpenAndFillInternal( struct TA_{n}_Stream **stream, {}int startIdx, int historyLen, {}int *outBegIdx, int *outNBElement, {} )",
        history,
        opt_params_sig(func),
        out_fill_arrays_sig(func)
    )
}

/// The merged `<N>_OpenImpl` prototype (no trailing `;`): the union of both public
/// entry points' inputs — history arrays, `startIdx` (a parameter, as
/// `OpenInternal` needs for sub-stream composition), the batch output triplet,
/// and `outStride`. File-static: with two call sites the compiler decides per
/// function whether to share the body or inline it into both wrappers, and when
/// it inlines, `outStride` constant-folds to 0/1 and the arm is exactly what a
/// separate body per entry point would be. Forcing `noinline` measured LARGER.
fn open_core_signature(func: &FuncDef) -> String {
    let n = uname(func);
    let mut history = String::new();
    for a in streaming::input_array_names(func) {
        let _ = write!(history, "const double {a}[], ");
    }
    format!(
        "static TA_RetCode TA_{n}_OpenImpl( struct TA_{n}_Stream **stream, {}int startIdx, int historyLen, {}int *outBegIdx, int *outNBElement, {}, int {OUT_STRIDE} )",
        history,
        opt_params_sig(func),
        out_fill_arrays_sig(func)
    )
}

/// The argument list both wrappers pass to `<N>_OpenImpl`, up to (not including) the
/// output triplet: `stream, <inputs>, <startIdx>, historyLen, <opts>`.
fn open_core_call_head(func: &FuncDef, start_idx: &str) -> String {
    let mut s = String::from("stream, ");
    for a in streaming::input_array_names(func) {
        let _ = write!(s, "{a}, ");
    }
    let _ = write!(s, "{start_idx}, historyLen, ");
    for p in &func.optional_inputs {
        let _ = write!(s, "{}, ", p.name);
    }
    s
}

/// The scalar bar-input piece of Update/Peek: `double inHigh, double inLow, `...
fn bar_params_sig(func: &FuncDef) -> String {
    let mut s = String::new();
    for a in streaming::input_array_names(func) {
        let _ = write!(s, "double {a}, ");
    }
    s
}

/// Public `Open` prototype (no trailing `;`). Shared by the header emitter
/// and the definition so the two can never drift (MSVC C2375).
pub fn open_signature(func: &FuncDef) -> String {
    let n = uname(func);
    let mut history = String::new();
    for a in streaming::input_array_names(func) {
        let _ = write!(history, "const double {a}[], ");
    }
    format!(
        "TA_LIB_API TA_RetCode TA_{n}_Open( TA_{n}_Stream **stream, {}int historyLen, {}{} )",
        history,
        opt_params_sig(func),
        out_params_sig(func)
    )
}

/// Internal `OpenInternal` prototype (no trailing `;`). The scalar-sink entry
/// point onto `<N>_OpenImpl`: it takes an extra `startIdx` — the bar within the
/// history buffer at which warm-up begins (0 = warm from the very first bar).
/// The public `Open` is a thin wrapper that calls this with 0; only a generated
/// function opening a sub-stream passes a non-zero startIdx, handing the sub the
/// FULL buffer from bar 0 so it seeds itself exactly as its batch would. The
/// seeding stays inside each callee's own body; the composer never reasons about
/// MA types. Kept out of the public header so the public API stays simple and
/// this entry point can grow new knobs internally.
pub fn open_internal_signature(func: &FuncDef) -> String {
    let n = uname(func);
    let mut history = String::new();
    for a in streaming::input_array_names(func) {
        let _ = write!(history, "const double {a}[], ");
    }
    // Uses `struct TA_<n>_Stream` (not the typedef) so the internal header does
    // not depend on ta_func.h being included first. The tag is forward-declared
    // at file scope in the internal header, so this refers to the same struct as
    // the definition (a bare `struct X` first seen in a prototype would otherwise
    // get prototype scope and collide).
    format!(
        "TA_RetCode TA_{n}_OpenInternal( struct TA_{n}_Stream **stream, {}int startIdx, int historyLen, {}{} )",
        history,
        opt_params_sig(func),
        out_params_sig(func)
    )
}

/// The per-bar finite-input rejection for `Update`/`Peek`: every scalar bar
/// input, before the handle is touched.
///
/// This is the streaming tier's half of the boundary contract (see
/// `docs/streaming-api-design.md`). Batch does not filter — it computes on
/// whatever it is handed and reports NaN back out. A stream handle cannot do
/// that, because its state is retained: one non-finite bar poisons every
/// recursive accumulator in it for the rest of the handle's life, long after the
/// feed recovers. So the streaming tier rejects instead, and rejects *before*
/// mutating any state, leaving the handle — its produced-bar count included —
/// exactly as it was. Counting a bar the caller declined to commit is
/// `TA_<N>_Advance`'s job, not this one's.
fn finite_bar_check(func: &FuncDef, indent: &str, fail: &str) -> String {
    let bars = streaming::input_array_names(func);
    if bars.is_empty() {
        return String::new();
    }
    let conds: Vec<String> = bars.iter().map(|b| format!("!TA_IS_FINITE( {b} )")).collect();
    format!("{indent}if( {} ) return {fail};\n", conds.join(" || "))
}

/// Gives the functions whose `Update` leaves for a [`periodic::RareArm`] the
/// shorter test of their bars. No other function: which register clang converts
/// an integer through moves with this test, and a stale one makes every call
/// wait for the call before it.
fn shorten_bar_check(o: &mut String, func: &FuncDef, slots: bool) {
    let bars = streaming::input_array_names(func);
    let conds: Vec<String> = bars
        .chunks(2)
        .map(|pair| match pair {
            [one] => format!("!TA_BAR_IS_FINITE( {one} )"),
            two => format!("!TA_BARS_ARE_FINITE( {} )", two.join(", ")),
        })
        .collect();
    let long = finite_bar_check(func, "   ", "TA_BAD_PARAM");
    assert_eq!(o.matches(&long).count(), 3, "{}: Update, its event and Peek test the bar", func.name);
    // Peek comes last. Over one bar it keeps isfinite, which is no slower on ARM64
    // and up to 5% faster (SSF), but for an average in slots, which it slows by 3%.
    let tests = if slots || bars.len() > 1 { 3 } else { 2 };
    *o = o.replacen(&long, &format!("   if( {} ) return TA_BAD_PARAM;\n", conds.join(" || ")), tests);
}

/// Rule rS2 runs first, ahead of every presence check, answering
/// `TA_OUT_OF_RANGE_END_INDEX` (`https://ta-lib.org/spec/streaming/#rs2`). Only
/// `!stream` may precede it: the "`*stream` is NULL on any failure" contract is
/// published through that pointer, so it is a precondition for reporting
/// anything at all rather than an argument competing with the bound. An empty
/// history is rS7, answered last by [`emit_anchor_guard`].
///
/// The ceiling is `TA_INDEX_MAX + 1` because the implied `endIdx` is
/// `historyLen - 1`. Without it the streaming entry points would compute over
/// exactly the ranges the batch call refuses, and the two are required to agree
/// bit for bit (#180).
fn index_pair_guards() -> &'static str {
    "   if( historyLen > TA_INDEX_MAX + 1 ) return TA_OUT_OF_RANGE_END_INDEX;\n"
}

/// Rule rU4 — [`index_pair_guards`] read on a live handle, one bar at a time.
/// Why a sub-handle cannot answer it before its parent: rationale rU4 in
/// `docs/spec-conformance.md`.
///
/// `>` and not `>=`: an opener may legally take `TA_INDEX_MAX + 1` bars (rule
/// rS2), so a handle can be born holding the last bar in the domain and it is the
/// NEXT one that has nowhere to go.
fn step_index_guard() -> &'static str {
    concat!(
        "   if( stream->outRangeBegIdx + stream->outRangeCount > TA_INDEX_MAX )\n",
        "      return TA_OUT_OF_RANGE_END_INDEX;\n"
    )
}

/// The whole `Update` / `Peek` prologue, in the opener's order. One producer for
/// every shape, because the order is the contract and a shape that assembles it
/// itself can reorder it silently — every clause answers a different code.
///
/// `ceiling` is false for `Peek`, which counts no bar and so has no index to
/// leave the domain (rule rU4).
fn step_prologue(func: &FuncDef, frame: Frame, ceiling: bool) -> String {
    let mut s = String::new();
    if ceiling {
        // rU4 dereferences the handle, so its own check has to stand alone in
        // front of it rather than share the presence clause.
        s.push_str("   if( !stream ) return TA_BAD_PARAM;\n");
        s.push_str(step_index_guard());
        s.push_str(&presence_guard(func, frame));
    } else {
        s.push_str(&presence_guard_handled(func, frame));
    }
    s.push_str(&finite_bar_check(func, "   ", "TA_BAD_PARAM"));
    s
}

/// Which frame is asking [`presence_guard`] what it must find present.
#[derive(Clone, Copy, PartialEq)]
enum Frame {
    /// `Open`, and `<N>_OpenImpl` behind it. The handle is checked separately,
    /// ahead of the `*stream = NULL` that publishes "no handle on any failure".
    Open,
    /// `OpenAndFill`: the same, plus the range out-parameters it writes through.
    OpenAndFill,
    /// `Update` / `Peek`: bars arrive by value, so there are no input arrays.
    Step,
}

/// Rule rS4 / rU2 — everything a C frame must find present, in one order: the
/// declared inputs, the range out-parameters, then the outputs. It is the batch
/// prologue's order too, so both tiers state the same contract the same way.
///
/// The handle is NOT in the list. Every frame checks it first and on its own,
/// because reading the index domain (rS2 at an opener, rU4 at a step) is a
/// dereference and so has to follow it.
///
/// One producer, because it is one decision and every frame makes it. Hand-rolled
/// it had already split three ways: the merged tier put the out-meta first and
/// the two exempt tiers put them last. Nothing could see any of it: they all
/// answer `TA_BAD_PARAM`.
fn required_args(func: &FuncDef, frame: Frame) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    if matches!(frame, Frame::Open | Frame::OpenAndFill) {
        names.extend(streaming::input_array_names(func));
    }
    if frame == Frame::OpenAndFill {
        names.push("outBegIdx".to_string());
        names.push("outNBElement".to_string());
    }
    names.extend(func.outputs.iter().map(|o| o.name.clone()));
    names
}

/// One alias comparison.
fn alias_term(a: &str, b: &str) -> String {
    format!("(const void *){a} == (const void *){b}")
}

/// [`presence_guard`] with the handle fused into the same clause. The two are
/// one test wherever nothing has to read the handle between them, which is every
/// frame except a step that answers rule rU4 first.
fn presence_guard_handled(func: &FuncDef, frame: Frame) -> String {
    let nulls: Vec<String> = std::iter::once("stream".to_string())
        .chain(required_args(func, frame))
        .map(|a| format!("!{a}"))
        .collect();
    format!("   if( {} ) return TA_BAD_PARAM;\n", nulls.join(" || "))
}

/// [`required_args`] as the single rejection every C frame emits for it.
///
/// `<N>_OpenImpl` makes the same test, so the public frames read like duplicates.
/// They are not: `Open` delegates through `OpenInternal`, which hands the core a
/// private `sink_outReal` and copies it out afterwards, so the core's `!outReal`
/// never sees the CALLER's pointer — without the check here,
/// `TA_<N>_Open( &s, data, n, p, NULL )` runs to completion and then dereferences
/// NULL on the copy-out. `OpenAndFill` does pass the caller's arrays straight
/// down, so there the repeat is real, and cheaper than teaching the frame which
/// of its arguments the callee will see.
fn presence_guard(func: &FuncDef, frame: Frame) -> String {
    let nulls: Vec<String> = required_args(func, frame)
        .into_iter()
        .map(|a| format!("!{a}"))
        .collect();
    if nulls.is_empty() {
        return String::new();
    }
    format!("   if( {} ) return TA_BAD_PARAM;\n", nulls.join(" || "))
}

/// The dispatch fill's aliasing rejection: every output distinct from every
/// input and from each other.
fn dispatch_alias_guard(inputs: &[String], outputs: &[String]) -> String {
    let mut alias: Vec<String> = Vec::new();
    for outp in outputs {
        for inp in inputs {
            alias.push(alias_term(outp, inp));
        }
    }
    for (i, a) in outputs.iter().enumerate() {
        for b in &outputs[i + 1..] {
            alias.push(alias_term(a, b));
        }
    }
    if alias.is_empty() {
        return String::new();
    }
    format!("   if( {} ) return TA_BAD_PARAM;\n", alias.join(" || "))
}

/// The dispatch fill's short-history answer, ahead of its allocation.
fn dispatch_fill_history_guard(func: &FuncDef) -> String {
    let opts: Vec<&str> = func.optional_inputs.iter().map(|p| p.name.as_str()).collect();
    format!(
        "   if( historyLen < TA_{}_Lookback( {} ) + 1 ) {{ *outBegIdx = 0; *outNBElement = 0; return TA_INSUFFICIENT_HISTORY; }}\n",
        uname(func),
        opts.join(", ")
    )
}

/// A lookback that can refuse in-range parameters is asked before anything
/// judges the history: a rejected parameter outranks a short history.
fn lookback_rejection_guard(func: &FuncDef) -> String {
    if !super::common::lookback_can_reject(func) {
        return String::new();
    }
    let opts: Vec<&str> = func.optional_inputs.iter().map(|p| p.name.as_str()).collect();
    format!("   if( TA_{}_Lookback( {} ) < 0 ) return TA_BAD_PARAM;\n", uname(func), opts.join(", "))
}

/// Emit the public `Open` as a thin wrapper delegating to `OpenInternal` with
/// startIdx = 0 (the standalone/public default).
fn emit_open_wrapper(o: &mut String, func: &FuncDef) {
    let n = uname(func);
    let mut hist = String::new();
    for a in streaming::input_array_names(func) {
        let _ = write!(hist, "{a}, ");
    }
    let mut opts = String::new();
    for p in &func.optional_inputs {
        let _ = write!(opts, "{}, ", p.name);
    }
    let outputs: String = func
        .outputs
        .iter()
        .map(|out| out.name.clone())
        .collect::<Vec<_>>()
        .join(", ");
    let _ = writeln!(o, "{}\n{{", open_signature(func));
    // The handle is published as NULL before anything can reject, so the
    // documented "*stream is NULL on any failure" holds on these paths too —
    // OpenImpl, which normally does it, is not reached.
    let _ = writeln!(o, "   if( !stream ) return TA_BAD_PARAM;");
    let _ = writeln!(o, "   *stream = NULL;");
    o.push_str(index_pair_guards());
    o.push_str(&presence_guard(func, Frame::Open));
    o.push_str(&lookback_rejection_guard(func));
    let _ = writeln!(o, "   return TA_{n}_OpenInternal( stream, {hist}0, historyLen, {opts}{outputs} );");
    let _ = writeln!(o, "}}\n");
}

/// `OpenInternal`: the scalar wrapper. One stack slot per output stands in for
/// the caller's array; at stride 0 every per-bar write lands on slot 0, so after
/// the replay it holds the last history value. Copied out only on success, which
/// is what the two separate bodies did (an error path left `*out` untouched).
fn emit_open_internal_wrapper(o: &mut String, func: &FuncDef, last_bar_only: bool) {
    let n = uname(func);
    let _ = writeln!(o, "/* Private function, not in public API. */\n{}\n{{", open_internal_signature(func));
    let _ = writeln!(o, "   TA_RetCode retCode;");
    if last_bar_only {
        let _ = writeln!(o, "   int begIdx;");
    }
    let _ = writeln!(o, "   int dummyBegIdx = 0;");
    let _ = writeln!(o, "   int dummyNBElement = 0;");
    for out in &func.outputs {
        let ty = out_c_type(func, &out.name);
        let init = if ty == "int" { "0" } else { "0.0" };
        let _ = writeln!(o, "   {ty} sink_{} = {init};", out.name);
    }
    let sinks: Vec<String> = func.outputs.iter().map(|out| format!("&sink_{}", out.name)).collect();
    // `historyLen` is unchecked here: no arithmetic on it may overflow.
    let start = if last_bar_only { "startIdx + 1 < historyLen ? historyLen - 1 : startIdx" } else { "startIdx" };
    let _ = writeln!(
        o,
        "   retCode = TA_{n}_OpenImpl( {}&dummyBegIdx, &dummyNBElement, {}, 0 );",
        open_core_call_head(func, start),
        sinks.join(", ")
    );
    let _ = writeln!(o, "   if( retCode == TA_SUCCESS )\n   {{");
    if last_bar_only {
        let opts: Vec<&str> = func.optional_inputs.iter().map(|p| p.name.as_str()).collect();
        let _ = writeln!(o, "      begIdx = TA_{n}_Lookback( {} );", opts.join(", "));
        let _ = writeln!(o, "      if( begIdx < startIdx ) begIdx = startIdx;");
        let _ = writeln!(o, "      (*stream)->outRangeBegIdx = begIdx;");
        let _ = writeln!(o, "      (*stream)->outRangeCount = historyLen - begIdx;");
    }
    for out in &func.outputs {
        let _ = writeln!(o, "      *{0} = sink_{0};", out.name);
    }
    let _ = writeln!(o, "   }}");
    let _ = writeln!(o, "   return retCode;\n}}\n");
}

/// `OpenAndFill`: the fill wrapper. Carries the validation the scalar path has
/// no need of — the out-meta pointers, and the aliasing rejections (#108/#130).
/// Those are NOT stylistic, but the reason is not the obvious one: the fill's
/// writes stop where the capture's warm-up seeds begin, or overlap them by the
/// single slot the next `Update` rewrites first, so in-place computes the right
/// answer today. It is forbidden because that margin is an accident of each
/// body's arithmetic that nothing asserts. `Open` writes only to its own stack
/// slots and never has the hazard, so making it pay the check would be pure cost.
fn emit_open_and_fill_wrapper(o: &mut String, func: &FuncDef) {
    let n = uname(func);
    let inputs = streaming::input_array_names(func);
    let outs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let _ = writeln!(o, "{}\n{{", open_and_fill_signature(func));
    let _ = writeln!(o, "   if( !stream ) return TA_BAD_PARAM;");
    let _ = writeln!(o, "   *stream = NULL;");
    o.push_str(index_pair_guards());
    o.push_str(&presence_guard(func, Frame::OpenAndFill));
    // Cast to `const void *` so the comparison is well-typed for any output
    // element type (an integer output vs double inputs would otherwise warn
    // "comparison of distinct pointer types lacks a cast").
    let mut alias: Vec<String> = Vec::new();
    for out in &outs {
        for inp in &inputs {
            alias.push(alias_term(out, inp));
        }
    }
    for (i, a) in outs.iter().enumerate() {
        for b in &outs[i + 1..] {
            alias.push(alias_term(a, b));
        }
    }
    if !alias.is_empty() {
        let _ = writeln!(o, "   if( {} ) return TA_BAD_PARAM;", alias.join(" || "));
    }
    o.push_str(&lookback_rejection_guard(func));
    // Straight to the anchored seam at 0, not to `_OpenImpl`, so the seam has a
    // caller for every function instead of only the sixteen something composes
    // over. The guard above is the difference between the two frames.
    let _ = writeln!(
        o,
        "   return TA_{n}_OpenAndFillInternal( {}outBegIdx, outNBElement, {} );",
        open_core_call_head(func, "0"),
        outs.join(", ")
    );
    let _ = writeln!(o, "}}\n");
}

/// `OpenAndFillInternal` for every tier that owns an `<N>_OpenImpl`: the same single
/// pass as the public `OpenAndFill`, at the caller's `startIdx`. See
/// [`open_and_fill_internal_signature`] for why it carries no aliasing guard.
fn emit_open_and_fill_internal_wrapper(o: &mut String, func: &FuncDef) {
    let n = uname(func);
    let outs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let _ = writeln!(o, "/* Private function, not in public API. */\n{}\n{{", open_and_fill_internal_signature(func));
    let _ = writeln!(
        o,
        "   return TA_{n}_OpenImpl( {}outBegIdx, outNBElement, {}, 1 );",
        open_core_call_head(func, "startIdx"),
        outs.join(", ")
    );
    let _ = writeln!(o, "}}\n");
}

/// Public `Update` prototype (no trailing `;`).
pub fn update_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!(
        "TA_LIB_API TA_RetCode TA_{n}_Update( TA_{n}_Stream *stream, {}{} )",
        bar_params_sig(func),
        out_params_sig(func)
    )
}

/// Public `Peek` prototype (no trailing `;`) — logically const handle.
pub fn peek_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!(
        "TA_LIB_API TA_RetCode TA_{n}_Peek( const TA_{n}_Stream *stream, {}{} )",
        bar_params_sig(func),
        out_params_sig(func)
    )
}

/// Public `Close` prototype (no trailing `;`).
pub fn close_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!("TA_LIB_API TA_RetCode TA_{n}_Close( TA_{n}_Stream *stream )")
}

/// Public `Clone` prototype (no trailing `;`). Handle leads, out-handle after —
/// the `Update`/`Peek` order; `Open` leads with its out-handle only because it
/// has no in-handle to lead with.
pub fn clone_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!(
        "TA_LIB_API TA_RetCode TA_{n}_Clone( const TA_{n}_Stream *stream, TA_{n}_Stream **clone )"
    )
}

/// The owned-heap inventory of one model as (disown, duplicate) line pairs.
///
/// Mirrors [`release_free_lines`] field for field, and that is the invariant:
/// a buffer freed there and not duplicated here is a fork that shares state
/// with its original. The disown half runs before the first allocation so a
/// mid-way failure frees the COPY's buffers and never the source's.
fn clone_buffer_lines(model: &StreamModel, n: &str) -> (Vec<String>, Vec<String>) {
    let mut disown: Vec<String> = Vec::new();
    let mut dup: Vec<String> = Vec::new();
    let one = |field: String, count: String, ty: &str, disown: &mut Vec<String>, dup: &mut Vec<String>| {
        disown.push(format!("   sp->{field} = NULL;"));
        // NULL-guarded, exactly as `release_free_lines` guards every free and
        // for the same reason: a buffer the active mode never allocated is NULL
        // (the dual-mode union carries both arms' fields, and a cap can be 0),
        // and a NULL source duplicates as NULL rather than as a read of nothing.
        dup.push(format!(
            "   if( stream->{field} )\n   {{ size_t copyN = (size_t)({count});\n     \
             sp->{field} = ({ty} *)TA_Malloc( sizeof({ty}) * copyN );\n     \
             if( !sp->{field} ) {{ TA_{n}_Close( sp ); return TA_ALLOC_ERR; }}\n     \
             memcpy( sp->{field}, stream->{field}, sizeof({ty}) * copyN ); }}"
        ));
    };
    for ring in model.rings() {
        let v = &ring.var;
        for arr in &ring.arrays {
            one(
                format!("ring_{v}_{arr}"),
                format!("sp->ringCap_{v} > 0 ? sp->ringCap_{v} : 1"),
                "double",
                &mut disown,
                &mut dup,
            );
        }
    }
    for win in model.windows() {
        let v = &win.var;
        for arr in &win.arrays {
            one(format!("win_{v}_{arr}"), win.slots(&format!("sp->winCap_{v}")), "double", &mut disown, &mut dup);
        }
    }
    for circ in model.circs() {
        let id = &circ.id;
        for (storage, ty) in circ_storages(circ) {
            let et = if matches!(ty, crate::ir::VarType::Integer) { "int" } else { "double" };
            one(format!("cb_{storage}"), format!("sp->cbSize_{id}"), et, &mut disown, &mut dup);
        }
    }
    if let Some(ex) = model.extrema() {
        for arr in &ex.arrays {
            one(format!("x_{arr}"), "sp->xPhys".to_string(), "double", &mut disown, &mut dup);
        }
    }
    (disown, dup)
}

/// `TA_<N>_Clone`: an independent fork of a live handle, at the same bar.
///
/// The mirror of `TA_<N>_Close`, NOT of `TA_<N>_ReleaseImpl` — Release is only
/// the leaf-buffer traversal and two tiers do not even have one, so Close is
/// the total inventory of what a handle owns and therefore of what a fork has
/// to duplicate. `*sp = *stream` carries the scalars and the fixed arrays; every
/// pointer it also carried is disowned before the first allocation, so the
/// failure path can hand the half-built copy to `Close` without touching the
/// source's buffers.
fn emit_clone(
    o: &mut String,
    func: &FuncDef,
    plan: &StreamPlan,
    enums: &HashMap<String, EnumDef>,
) {
    let n = uname(func);
    let (disown, dup) = clone_owned_lines(plan, &n, enums);
    let _ = writeln!(o, "{}\n{{", clone_signature(func));
    let _ = writeln!(o, "   struct TA_{n}_Stream *sp;\n");
    let _ = writeln!(o, "   if( !clone ) return TA_BAD_PARAM;");
    let _ = writeln!(o, "   *clone = NULL;");
    let _ = writeln!(o, "   if( !stream ) return TA_BAD_PARAM;");
    let _ = writeln!(o, "   sp = (struct TA_{n}_Stream *)TA_Malloc( sizeof(*sp) );");
    let _ = writeln!(o, "   if( !sp ) return TA_ALLOC_ERR;");
    let _ = writeln!(o, "   *sp = *stream;");
    for line in disown.iter().chain(dup.iter()) {
        let _ = writeln!(o, "{line}");
    }
    let _ = writeln!(o, "   *clone = sp;");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

/// Everything a handle of this tier owns, as (disown, duplicate) line lists.
fn clone_owned_lines(
    plan: &StreamPlan,
    n: &str,
    enums: &HashMap<String, EnumDef>,
) -> (Vec<String>, Vec<String>) {
    let mut disown: Vec<String> = Vec::new();
    let mut dup: Vec<String> = Vec::new();

    let add_model = |m: &StreamModel, disown: &mut Vec<String>, dup: &mut Vec<String>| {
        let (d, c) = clone_buffer_lines(m, n);
        disown.extend(d);
        dup.extend(c);
    };

    match plan {
        StreamPlan::Loop(model) => add_model(model, &mut disown, &mut dup),
        StreamPlan::DualMode(dmp) => {
            // One handle, the union of both arms' buffers — the inactive arm's
            // pointers are NULL, and a NULL source duplicates as NULL.
            let (d, c) = clone_buffer_lines(&dmp.mode_a, n);
            disown.extend(d);
            dup.extend(c);
            let seen: std::collections::BTreeSet<String> = disown.iter().cloned().collect();
            let (d2, c2) = clone_buffer_lines(&dmp.mode_b, n);
            for (i, line) in d2.iter().enumerate() {
                if !seen.contains(line) {
                    disown.push(line.clone());
                    dup.push(c2[i].clone());
                }
            }
        }
        StreamPlan::Composed(cp) => {
            if let Some(m) = &cp.producer {
                add_model(m, &mut disown, &mut dup);
            }
            for k in 0..cp.lines.len() {
                let buf = streaming::lag_line_field(k, streaming::LineField::Buf);
                let cap = streaming::lag_line_field(k, streaming::LineField::Cap);
                disown.push(format!("   sp->{buf} = NULL;"));
                dup.push(format!(
                    "   if( stream->{buf} )\n   {{ size_t copyN = (size_t)(sp->{cap} > 0 ? sp->{cap} : 1);\n     \
                     sp->{buf} = (double *)TA_Malloc( sizeof(double) * copyN );\n     \
                     if( !sp->{buf} ) {{ TA_{n}_Close( sp ); return TA_ALLOC_ERR; }}\n     \
                     memcpy( sp->{buf}, stream->{buf}, sizeof(double) * copyN ); }}"
                ));
            }
            for (field, pre) in composed_sub_handles(cp) {
                disown.push(format!("   sp->{field} = NULL;"));
                dup.push(format!(
                    "   if( stream->{field} )\n   {{ TA_RetCode subRc = {pre}_Clone( stream->{field}, &sp->{field} );\n     \
                     if( subRc != TA_SUCCESS ) {{ TA_{n}_Close( sp ); return subRc; }} }}"
                ));
            }
        }
        StreamPlan::Dispatch(dp) => {
            disown.push("   sp->sub = NULL;".to_string());
            let mut sw = String::new();
            let _ = writeln!(sw, "   if( stream->sub )\n   {{");
            let _ = writeln!(sw, "      TA_RetCode subRc;");
            let _ = writeln!(sw, "      switch( stream->{} )\n      {{", dp.param);
            for arm in dp.arms.iter().filter(|a| a.supported) {
                let pre = callee_prefix(&arm.callee);
                let _ = writeln!(sw, "      case {}:", render_c_switch_label(&arm.label, enums));
                // Through a typed local, not `({pre}_Stream **)&sp->sub`:
                // writing a typed pointer through a cast `void **` is a
                // representation the standard does not promise, and the local
                // costs nothing.
                let _ = writeln!(sw, "         {{");
                let _ = writeln!(sw, "            {pre}_Stream *subClone = NULL;");
                let _ = writeln!(
                    sw,
                    "            subRc = {pre}_Clone( (const {pre}_Stream *)stream->sub, &subClone );"
                );
                let _ = writeln!(sw, "            sp->sub = subClone;");
                let _ = writeln!(sw, "         }}");
                let _ = writeln!(sw, "         break;");
            }
            let _ = writeln!(sw, "      default:");
            let _ = writeln!(sw, "         subRc = TA_SUCCESS; /* identity arm: no sub-stream */");
            let _ = writeln!(sw, "         break;");
            let _ = writeln!(sw, "      }}");
            let _ = writeln!(sw, "      if( subRc != TA_SUCCESS ) {{ TA_{n}_Close( sp ); return subRc; }}");
            let _ = write!(sw, "   }}");
            dup.push(sw);
        }
        StreamPlan::PeriodBank(pbp) => period_bank_clone_lines(pbp, n, &mut disown, &mut dup),
    }

    (disown, dup)
}

/// Public `Value` prototype (no trailing `;`). Const source, one out-pointer
/// per output — the `Peek`/`Update` out-parameter shape, minus the bar.
pub fn value_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!(
        "TA_LIB_API TA_RetCode TA_{n}_Value( const TA_{n}_Stream *stream, {} )",
        out_params_sig(func)
    )
}

/// A period bank owns its slots, their scratch and the tape.
fn period_bank_clone_lines(
    pbp: &streaming::PeriodBankPlan,
    n: &str,
    disown: &mut Vec<String>,
    dup: &mut Vec<String>,
) {
    let pre = callee_prefix(&pbp.callee);
    disown.push("   sp->bank = NULL;".to_string());
    disown.push("   sp->scratch = NULL;".to_string());
    dup.push(format!(
        "   if( stream->bank )\n   {{ int k;\n     \
         sp->bank = (struct {pre}_Stream **)TA_Malloc( sizeof(struct {pre}_Stream *) * (size_t)sp->nBank );\n     \
         if( !sp->bank ) {{ TA_{n}_Close( sp ); return TA_ALLOC_ERR; }}\n     \
         for( k = 0; k < sp->nBank; k++ ) sp->bank[k] = NULL;\n     \
         for( k = 0; k < sp->nBank; k++ )\n     \
         {{\n        if( !stream->bank[k] ) continue;\n        TA_RetCode subRc = {pre}_Clone( stream->bank[k], &sp->bank[k] );\n        \
         if( subRc != TA_SUCCESS ) {{ TA_{n}_Close( sp ); return subRc; }}\n     }} }}"
    ));
    dup.push(format!(
        "   if( stream->scratch )\n   {{ size_t copyN = (size_t)sp->nBank;\n     \
         sp->scratch = (double *)TA_Malloc( sizeof(double) * copyN );\n     \
         if( !sp->scratch ) {{ TA_{n}_Close( sp ); return TA_ALLOC_ERR; }}\n     \
         memcpy( sp->scratch, stream->scratch, sizeof(double) * copyN ); }}"
    ));
    disown.push("   sp->tape = NULL;".to_string());
    dup.push(format!(
        "   if( stream->tape )\n   {{ size_t copyN = (size_t)sp->tapeMask + 1;\n     \
         sp->tape = (double *)TA_Malloc( sizeof(double) * copyN );\n     \
         if( !sp->tape ) {{ TA_{n}_Close( sp ); return TA_ALLOC_ERR; }}\n     \
         memcpy( sp->tape, stream->tape, sizeof(double) * copyN ); }}"
    ));
}

/// `TA_<N>_Value`: the value(s) at the last bar the stream counted, read back
/// without recomputing. Tier-independent — every tier retains into the same
/// `cur_` fields — so it is emitted once for all five rather than per arm.
///
/// Total on a live handle: an Open that returned `TA_SUCCESS` produced at least
/// one value and seeded these fields, so there is no "before the first update"
/// answer to invent.
fn emit_value(o: &mut String, func: &FuncDef) {
    let _ = writeln!(o, "{}\n{{", value_signature(func));
    let mut guard = String::from("   if( !stream");
    for out in &func.outputs {
        let _ = write!(guard, " || !{}", out.name);
    }
    guard.push_str(" ) return TA_BAD_PARAM;");
    let _ = writeln!(o, "{guard}");
    for out in &func.outputs {
        let _ = writeln!(o, "   *{0} = stream->cur_{0};", out.name);
    }
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

/// Public `OutRange` prototype (no trailing `;`). Const source — reading the
/// range commits nothing.
pub fn out_range_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!(
        "TA_LIB_API TA_RetCode TA_{n}_OutRange( const TA_{n}_Stream *stream, int *outBegIdx, int *outNBElement )"
    )
}

/// Public `Advance` prototype (no trailing `;`). Mutates the handle, so the
/// receiver is not const.
pub fn advance_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!("TA_LIB_API TA_RetCode TA_{n}_Advance( TA_{n}_Stream *stream )")
}

/// `TA_<N>_OutRange`: the range head, read out by name inside the translation
/// unit that defines the struct.
fn emit_out_range(o: &mut String, func: &FuncDef) {
    let _ = writeln!(o, "{}\n{{", out_range_signature(func));
    let _ = writeln!(
        o,
        "   if( !stream || !outBegIdx || !outNBElement ) return TA_BAD_PARAM;"
    );
    let _ = writeln!(o, "   *outBegIdx = stream->outRangeBegIdx;");
    let _ = writeln!(o, "   *outNBElement = stream->outRangeCount;");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

/// `TA_<N>_Advance`: count a bar the caller declined to feed. Shares `Update`'s
/// producer for the increment, so the two ways a handle counts a bar cannot
/// drift apart at the ceiling.
fn emit_advance(o: &mut String, func: &FuncDef, event: bool) {
    let _ = writeln!(o, "{}\n{{", advance_signature(func));
    let _ = writeln!(o, "   if( !stream ) return TA_BAD_PARAM;");
    o.push_str(step_index_guard());
    emit_range_head_advance(o, "   ", "stream");
    if event {
        let _ = writeln!(
            o,
            "   stream->{}++;\n   if( stream->outRangeBegIdx + stream->nextEvent <= TA_INDEX_MAX )\n      stream->nextEvent++;",
            periodic::ADVANCED
        );
    }
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

/// Header declarations for one streamable function (opaque handle typedef +
/// the four lifecycle prototypes). Emitted into include/ta_func.h.
/// Dispatch functions with unsupported arms (MA while TRIMA/MAMA lack
/// streams) get a derived capability note: a batch-valid enum value being
/// stream-rejected is user-visible API behavior and must be documented at
/// the declaration, not only in the proposal. The note regenerates from the
/// plan, so it updates itself when a callee gains its stream.
pub fn header_decls(func: &FuncDef, lookup: &dyn streaming::CalleeLookup) -> String {
    let n = uname(func);
    let mut note = String::new();
    if let Ok(StreamPlan::Dispatch(dp)) = streaming::validate_streamable(func, lookup) {
        let unsupported = dp.unsupported_labels();
        if !unsupported.is_empty() {
            let consts: Vec<String> = unsupported
                .iter()
                .map(|l| {
                    if l.starts_with("TA_") {
                        (*l).to_string()
                    } else {
                        format!("TA_{l}")
                    }
                })
                .collect();
            let _ = write!(
                note,
                " * Note: {} values whose underlying function has no stream yet\n * ({}) are rejected at Open with TA_BAD_PARAM; they gain\n * streams automatically when the underlying function does.\n",
                dp.param,
                consts.join(", ")
            );
            if let Some(idp) = &dp.identity {
                if let Some(g) = identity_guard_text(&idp.condition) {
                    let _ = writeln!(
                        note,
                        " * The {g} identity path streams for every {} value.",
                        dp.param
                    );
                }
            }
        }
    }
    // Every streamable function has an OpenAndFill (all StreamPlan tiers emit
    // one). A new tier that could not would fail loudly in `generate`, never
    // silently skip — so the declaration is unconditional, not gated.
    let open_and_fill = format!(
        "\n/*\n * OpenAndFill: like Open, but a single pass ALSO fills the caller's arrays\n * with the whole warm-up history. The fill is bit-identical to\n * TA_{n}( 0, historyLen-1, ... ).\n */\n{};\n",
        open_and_fill_signature(func)
    );
    // Clone: an independent fork at the same bar. Declared unconditionally —
    // every tier can duplicate what it owns.
    let clone = format!(
        "\n/*\n * Clone: fork the stream. The fork is an independent stream at the same bar,\n * owning its own copy of everything the original owns. Both must be closed.\n * The fork carries the value and the range verbatim.\n */\n{};\n",
        clone_signature(func)
    );
    // Value: declared unconditionally beside the rest — every tier retains the
    // `cur_` fields, so there is no shape that could lack it.
    let value = format!(
        "\n/*\n * Value: the value(s) at the last bar the stream counted (the bar\n * TA_{n}_OutRange ends on), without recomputing. Seeded by Open, refreshed by\n * every accepted Update, left alone by Peek.\n */\n{};\n",
        value_signature(func)
    );
    // OutRange / Advance: declared unconditionally too — every tier's struct
    // leads with the range head these two read.
    let out_range = format!(
        "\n/*\n * OutRange: the bars this stream has an output for, in the input series'\n * coordinates. That is [*outBegIdx, *outBegIdx + *outNBElement), the range\n * TA_{n} reports over the same bars. Open seeds it; every accepted Update and every\n * TA_{n}_Advance adds one; a rejected Update and a Peek change nothing. The\n * last bar it can reach is TA_INDEX_MAX: past that Update and Advance answer\n * TA_OUT_OF_RANGE_END_INDEX, and the handle is done.\n */\n{};\n",
        out_range_signature(func)
    );
    let advance = format!(
        "\n/*\n * Advance: count one bar this stream was not fed (one an Update rejected and\n * that will not be re-fed, or a session with no print). The range moves by one\n * and nothing else does, so TA_{n}_Value keeps answering the previous output,\n * which is this bar's output too. TA_OUT_OF_RANGE_END_INDEX once the range has\n * reached TA_INDEX_MAX.\n */\n{};\n",
        advance_signature(func)
    );
    format!(
        "\n/*\n * Streaming API for TA_{n}: incremental per-bar evaluation.\n{note} */\ntypedef struct TA_{n}_Stream TA_{n}_Stream;\n\n{};\n\n{};\n\n{};\n\n{};\n{}{}{}{}{}",
        open_signature(func),
        update_signature(func),
        peek_signature(func),
        close_signature(func),
        open_and_fill,
        value,
        out_range,
        advance,
        clone
    )
}

/// Text form of a recognized identity guard (`<param> == 1` / `<param> <= 1`
/// — the closed shape the identity detector accepts).
fn identity_guard_text(cond: &Expr) -> Option<String> {
    use crate::ir::BinOp;
    if let Expr::BinOp(l, op, r) = cond {
        if let (Expr::Var(v), Expr::IntLiteral(k)) = (l.as_ref(), r.as_ref()) {
            let op_s = match op {
                BinOp::Eq => "==",
                BinOp::LessEq => "<=",
                _ => return None,
            };
            return Some(format!("{v} {op_s} {k}"));
        }
    }
    None
}

/// Generate the whole stream section for one function's `.c` file.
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
    // Resolve `PRAGMA TA_ALT` here as well as at the language backend's own
    // entry: `generate` is called directly by tests and tools, and resolving
    // twice is idempotent while forgetting once is silent.
    let resolved = func.resolved_for(crate::ir::Lang::C);
    let func: &FuncDef = &resolved;
    // Same reason, for the same two callers: the internal-error site ids the
    // guards below ask for are keyed by function name. `c::generate` has
    // already named it; this nests inside that one and restores it.
    let _site_scope = crate::internal_error_ids::FuncScope::new(&func.name);
    assert!(
        func.streaming,
        "c_stream::generate called without a streaming declaration"
    );
    let plan = streaming::validate_streamable(func, registry)
        .unwrap_or_else(|e| panic!("streaming gate: {e}"));

    // Rendered before the guard below installs this function's own sets.
    let arm = match &plan {
        StreamPlan::Composed(cp) => arm_stream_text(cp, enums, registry, helpers),
        _ => String::new(),
    };

    // Install this function's FMA fusion sets for the crate-public render entry
    // points (render_statement*/render_expression) used throughout this call, so
    // the streamed per-bar code fuses `a*b+c` at the same sites as the batch body
    // (keeps the bitwise batch-vs-stream stream_verify gate green under FMA). The
    // detector strips the transition rewrite's `sp->`/`cur_` qualifiers (see
    // fma::stream_base), so state/series operands classify by their batch name;
    // the per-bar bar inputs become bare scalar params (`inClose[i]` -> `inClose`)
    // that carry no prefix, so seed them into real_vars explicitly — else a
    // non-power-of-two input weight would fuse in the batch/Open replay but not in
    // Update. Cleared when the guard drops.
    //
    // `stream_source()`, not `private_body`: the fusion sets must be derived
    // from the very body these emitters render, and a
    // `PRAGMA TA_ALT={STREAM,...}` alternate is the case where the two stop
    // being the same slice. Deriving them from the batch body would fuse
    // `a*b+c` at different sites than Rust (which types from the stream model),
    // surfacing as a ~1 ULP cross-language mismatch with nothing pointing here.
    let mut stream_fma = fma::build_fma_var_sets(
        func.stream_source(),
        &func.outputs,
        &fma::INDEX_PARAM_SEEDS,
    );
    for input in streaming::input_array_names(func) {
        stream_fma.real_vars.insert(input);
    }
    if let StreamPlan::Composed(cp) = &plan {
        stream_fma.real_vars.extend(streaming::lag_fma_reals(cp));
    }
    let _stream_fma_guard = super::c::StreamFmaGuard::new(stream_fma);

    let counter = Cell::new(0usize);
    let mut o = String::new();
    let mut leaves = false;

    let _ = writeln!(o, "/**** Streaming API *****/\n");
    if let Some(m) = func.alt_marker(crate::ir::Tier::Stream, crate::ir::Lang::C) {
        let _ = writeln!(o, "/* {m} */\n");
    }
    o.push_str(&arm);

    match &plan {
        StreamPlan::Loop(model) => {
            emit_state_struct(&mut o, func, model);
            emit_release(&mut o, func, model);
            emit_step(&mut o, func, model, enums, registry, helpers, &counter);
            let open_at = o.len();
            emit_open_core_body(&mut o, func, model, model.body, enums, registry, helpers, &counter);
            if event_cut(model).is_some() {
                let n = uname(func);
                let opened = o.split_off(open_at).replace(
                    "sp->outRangeCount = *outNBElement;\n",
                    &format!("sp->outRangeCount = *outNBElement;\n      TA_{n}_RunEvents( sp );\n"),
                );
                o.push_str(&opened);
                emit_update_event(&mut o, func);
                emit_update_hot(&mut o, func);
            } else if let Some(rare) = periodic::rare_exit(model, &CNames) {
                leaves = true;
                open_next_event(&mut o, open_at, &rare, registry, helpers, &counter);
                emit_update_rare(&mut o, func, &rare, model, &[], enums, registry, helpers, &counter);
                emit_update_hot(&mut o, func);
            } else {
                emit_update(&mut o, func, false);
            }
            emit_peek_loop(&mut o, func, model, enums, registry, helpers, &counter);
            emit_close(&mut o, func, model);
            if registry.in_tape_set(&func.name.to_lowercase()) {
                emit_tape_entries(&mut o, func, &[model], None, enums, registry, helpers, &counter);
            }
        }
        StreamPlan::Dispatch(dp) => {
            emit_dispatch(&mut o, func, dp, enums, registry, helpers, &counter);
        }
        StreamPlan::Composed(cp) => {
            emit_composed(&mut o, func, cp, enums, registry, helpers, &counter);
        }
        StreamPlan::DualMode(dmp) => {
            leaves = emit_dual_mode(&mut o, func, dmp, enums, registry, helpers, &counter);
            if registry.in_tape_set(&func.name.to_lowercase()) {
                emit_tape_entries(&mut o, func, &[&dmp.mode_a, &dmp.mode_b], Some(dmp), enums, registry, helpers, &counter);
            }
        }
        StreamPlan::PeriodBank(pbp) => {
            emit_period_bank(&mut o, func, pbp, registry, helpers, &counter, enums);
        }
    }

    // Tier-independent: every tier retains into the same `cur_` fields and
    // leads its struct with the same range head, so one call here covers all
    // five and a new tier gets them without being asked.
    emit_value(&mut o, func);
    emit_out_range(&mut o, func);
    emit_advance(&mut o, func, matches!(&plan, StreamPlan::Loop(m) if event_cut(m).is_some()));
    // Tier-DEPENDENT: what a handle owns differs per tier, so `emit_clone` takes
    // the plan. It is still emitted here rather than per arm so that a tier
    // cannot be added without one.
    emit_clone(&mut o, func, &plan, enums);

    mark_fma_multiversion(&mut o, func);
    mark_rare_arm_step(&mut o, func);
    if !arm.is_empty() && arm.contains("fma(") {
        // The arm's step and peek are inlined into these two.
        for sig in [update_signature(func), peek_signature(func)] {
            let line = def_line(&o, &sig).unwrap_or_else(|| panic!("no `{sig}`"));
            o.insert_str(line, "TA_FMA_MULTIVERSION\n");
        }
    }
    split_open_body(&mut o, func);
    if leaves {
        let lag = countdown::lag_pair_of(&plan);
        shorten_bar_check(&mut o, func, lag.is_some());
        o = countdown::c(&o, &uname(func), lag.as_ref());
    }

    without_waits(&uname(func), o)
}

/// The functions whose step was measured to wait on a conversion with clang on
/// x86-64. Time one before adding it: most lose by it.
const WAITING: [&str; 6] = ["DOSC", "FOSC", "LINEARREG", "LINEARREG_ANGLE", "LINEARREG_INTERCEPT", "TSF"];

fn without_waits(name: &str, text: String) -> String {
    if !WAITING.contains(&name) {
        return text;
    }
    let converted = convert_periods(&text);
    assert_ne!(converted, text, "TA_{name}: no period to convert");
    converted
}

/// `text` with the `int` periods a step scales a real by converted through
/// `TA_INT_TO_REAL`: the same value, and but for clang on x86-64 the same machine
/// code. Without a cast, only where it multiplies a name declared `double`.
fn convert_periods(text: &str) -> String {
    let re = |p: &str| regex::Regex::new(p).expect("a valid pattern");
    let declared = |text: &str, ty: &str| -> BTreeSet<String> { re(&format!(r"\b{ty} (\w+)")).captures_iter(text).map(|c| c[1].to_string()).collect() };
    let (reals, ints) = (declared(text, "double"), declared(text, "int"));
    let real = |name: &str| reals.contains(name) && !ints.contains(name);
    let fields = re(r"(?ms)^struct TA_\w+_Stream \{.*?^\}").find(text).map_or(BTreeSet::new(), |s| declared(s.as_str(), "int"));
    let period = |name: &str| (name.ends_with("Period") || name == "lookbackTotal") && fields.contains(name) && !reals.contains(name);

    let hot = re(r"(?ms)^(?:static )?[\w ]*\bTA_[A-Z0-9_]+_(?:Step|Update|Peek|RunEvents)\w*\([^;{]*\)\s*^\{.*?^\}");
    let cast = re(r"\(double\)(?:sp->(\w+)|\(sp->(\w+) [-+] \d+\))");
    let scales = re(r"([=(+-] ?)sp->(\w+) \* ((?:sp->)?(\w+))");
    hot.replace_all(text, |f: &regex::Captures| {
        let o = cast.replace_all(&f[0], |c: &regex::Captures| {
            if !period(c.get(1).or(c.get(2)).unwrap().as_str()) {
                return c[0].to_string();
            }
            let x = &c[0]["(double)".len()..];
            format!("TA_INT_TO_REAL({})", x.strip_prefix('(').and_then(|x| x.strip_suffix(')')).unwrap_or(x))
        });
        scales
            .replace_all(&o, |c: &regex::Captures| {
                if period(&c[2]) && real(&c[4]) {
                    format!("{}TA_INT_TO_REAL(sp->{}) * {}", &c[1], &c[2], &c[3])
                } else {
                    c[0].to_string()
                }
            })
            .into_owned()
    })
    .into_owned()
}

/// `TA_<CALLEE>` or `TA_<N>_ARM`: the stream an arm runs.
fn arm_prefix(arm: &streaming::StreamedArm) -> String {
    match &arm.body {
        streaming::ArmBody::Callee { callee, .. } => callee_prefix(callee),
        streaming::ArmBody::Own(own) => format!("TA_{}", uname(own)),
    }
}

/// The stream of an arm that has a loop of its own, file-static: only the
/// entry points the public handle calls.
fn arm_stream_text(cp: &streaming::ComposedPlan, enums: &HashMap<String, EnumDef>, registry: &Registry, helpers: &HelperRegistry) -> String {
    let Some(streaming::ArmBody::Own(own)) = cp.arm.as_ref().map(|a| &a.body) else {
        return String::new();
    };
    let n = uname(own);
    let mut o = generate(own, enums, registry, helpers).replace("/**** Streaming API *****/\n\n", "").replace("TA_FMA_MULTIVERSION\n", "");
    let sink = format!("TA_FMA_OPEN_CLONE static TA_RetCode TA_{n}_OpenSinkFma(");
    for dropped in [sink, open_signature(own), open_and_fill_signature(own), value_signature(own), advance_signature(own)] {
        let Some(line) = def_line(&o, &dropped) else {
            assert!(dropped.contains("_OpenSinkFma("), "{n}: no `{dropped}`");
            continue;
        };
        let end = line + o[line..].find("\n}\n").expect("a definition closes") + 3;
        let end = end + usize::from(o[end..].starts_with('\n'));
        o.replace_range(line..end, "");
    }
    // A static `target_clones` symbol would still be exported, so the callers
    // carry the attribute and inline these two.
    for hot in [update_signature(own), peek_signature(own)] {
        let private = hot.replacen("TA_LIB_API ", "static TA_FMA_STEP_INLINE ", 1);
        o = o.replacen(&hot, &private, 1);
    }
    for seam in [open_internal_signature(own), open_and_fill_internal_signature(own)] {
        o = o.replacen(&format!("/* Private function, not in public API. */\n{seam}"), &format!("static {seam}"), 1);
    }
    let o = o.replace("TA_LIB_API ", "static ");
    format!("typedef struct TA_{n}_Stream TA_{n}_Stream;\n\n{}", o.trim_start())
}

/// Opens the arm's stream into a handle that holds nothing else.
fn emit_open_streamed_arm(o: &mut String, func: &FuncDef, arm: &streaming::StreamedArm, registry: &Registry, helpers: &HelperRegistry, counter: &Cell<usize>) {
    let n = uname(func);
    let pre = arm_prefix(arm);
    let inputs = streaming::input_array_names(func).join(", ");
    let opts: Vec<String> = match &arm.body {
        streaming::ArmBody::Callee { opt_args, .. } => opt_args.iter().map(|a| render_expression(a, registry, helpers, counter)).collect(),
        streaming::ArmBody::Own(own) => own.optional_inputs.iter().map(|p| p.name.clone()).collect(),
    };
    let opts = opts.join(", ");
    let fills = func.outputs.iter().map(|x| x.name.clone()).collect::<Vec<_>>().join(", ");
    let sig = open_core_signature(func).replacen("_OpenImpl(", "_OpenArm(", 1);
    let _ = writeln!(o, "{sig}\n{{");
    let _ = writeln!(o, "   struct TA_{n}_Stream *sp;\n   TA_RetCode retCode;\n");
    let _ = writeln!(o, "   sp = (struct TA_{n}_Stream *)TA_Malloc( sizeof(*sp) );");
    let _ = writeln!(o, "   if( !sp ) return TA_ALLOC_ERR;");
    let _ = writeln!(o, "   memset( sp, 0, sizeof(*sp) );");
    for p in &func.optional_inputs {
        let _ = writeln!(o, "   sp->{0} = {0};", p.name);
    }
    let _ = writeln!(o, "   if( {OUT_STRIDE} )");
    let _ = writeln!(o, "      retCode = {pre}_OpenAndFillInternal( &sp->arm, {inputs}, startIdx, historyLen, {opts}, outBegIdx, outNBElement, {fills} );");
    let _ = writeln!(o, "   else\n   {{");
    let _ = writeln!(o, "      retCode = {pre}_OpenInternal( &sp->arm, {inputs}, startIdx, historyLen, {opts}, {fills} );");
    let _ = writeln!(o, "      if( retCode == TA_SUCCESS )");
    let _ = writeln!(o, "         retCode = {pre}_OutRange( sp->arm, outBegIdx, outNBElement );\n   }}");
    let _ = writeln!(o, "   if( retCode != TA_SUCCESS )\n   {{");
    let _ = writeln!(o, "      *outBegIdx = 0;\n      *outNBElement = 0;\n      TA_{n}_Close( sp );\n      return retCode;\n   }}");
    emit_range_head_capture(o, "   ");
    emit_cur_capture(o, "   ", func, true);
    let _ = writeln!(o, "   *stream = sp;\n   return TA_SUCCESS;\n}}\n");
}

/// Every strided `_OpenImpl` not already behind FMA frames keeps only its
/// argument checks and calls one of two never-inlined frames, each with the
/// body inlined at a constant stride. The loop's code then depends on the body
/// and that stride alone: sharing a function with the checks, an edit to them
/// reshuffles the loop's registers. The sink frame owns its sinks, which is what
/// lets the compiler drop a stateless loop that only the last bar survives.
/// A body without `outStride` hand-rolls one per entry point and is left alone.
fn split_open_body(o: &mut String, func: &FuncDef) {
    let n = uname(func);
    let sig = format!("static TA_RetCode TA_{n}_OpenImpl(");
    let Some(line) = def_line(o, &sig) else {
        return;
    };
    let params_from = line + sig.len();
    let params_to = params_from + o[params_from..].find(" )\n").expect("an `_OpenImpl` signature closes its line");
    let params = o[params_from..params_to].trim().to_string();
    let Some(framed) = params.strip_suffix(", int outStride") else {
        return;
    };
    let open_brace = params_to + " )\n{\n".len();
    assert_eq!(&o[params_to..open_brace], " )\n{\n", "{n}: `_OpenImpl` body does not open on its own line");
    let end = line + o[line..].find("\n}\n").expect("a definition closes") + 3;
    let decls_end = open_brace + o[open_brace..end].find("\n\n").expect("declarations end at a blank line") + 1;
    let split = "   endIdx = historyLen - 1;\n";
    let body_at = decls_end + o[decls_end..end].find(split).unwrap_or_else(|| panic!("{n}: no `{split}` after the checks"));
    let checks = o[decls_end + 1..body_at].trim_end().to_string();
    let decls = &o[open_brace..decls_end];
    let rest = &o[body_at..end];

    let list: Vec<&str> = framed.split(", ").collect();
    let after_meta = list.iter().position(|p| *p == "int *outNBElement").expect("an `_OpenImpl` takes outNBElement") + 1;
    let names: Vec<&str> = list.iter().map(|p| p.rsplit([' ', '*']).next().unwrap_or(p).trim_end_matches("[]")).collect();
    let mut sinks = String::new();
    let mut copies = String::new();
    let mut sink_args = Vec::new();
    for (i, p) in list.iter().enumerate() {
        if i >= after_meta {
            let ty = p.split(' ').next().expect("a typed parameter");
            let nm = names[i];
            let _ = writeln!(sinks, "   {ty} sink_{nm} = 0;");
            let _ = writeln!(copies, "      if( {nm} ) *{nm} = sink_{nm};");
            sink_args.push(format!("&sink_{nm}"));
        } else {
            sink_args.push(names[i].to_string());
        }
    }
    let args = names.join(", ");
    let sink_args = sink_args.join(", ");
    let text = format!(
        "static TA_OPEN_INLINE TA_RetCode TA_{n}_OpenBody( {params} )\n{{\n{decls}\n{rest}\n\
         static TA_OPEN_BODY TA_RetCode TA_{n}_OpenFillFrame( {framed} )\n{{\n   return TA_{n}_OpenBody( {args}, 1 );\n}}\n\n\
         static TA_OPEN_BODY TA_RetCode TA_{n}_OpenSinkFrame( {framed} )\n{{\n{sinks}   TA_RetCode retCode = TA_{n}_OpenBody( {sink_args}, 0 );\n   if( retCode == TA_SUCCESS )\n   {{\n{copies}   }}\n   return retCode;\n}}\n\n\
         static TA_RetCode TA_{n}_OpenImpl( {params} )\n{{\n{checks}\n\n   return outStride ? TA_{n}_OpenFillFrame( {args} ) : TA_{n}_OpenSinkFrame( {args} );\n}}\n"
    );
    o.replace_range(line..end, &text);
}

/// FMA runtime CPU dispatch for `Peek`, `Update` and the open tier.
///
/// `target_clones` only pays when the fused arithmetic is inside the attributed
/// function. `Peek` inlines its own copy of the step. `Update` delegates to the
/// `static` `_StepImpl`, which the clones would not inline on size, so a fused
/// step is marked `TA_FMA_STEP_INLINE` (force-inline wherever the attribute is
/// real) and every caller, the tape step included, carries its own copy.
/// Attributing the static itself would put an IFUNC hop on every bar.
fn mark_fma_multiversion(o: &mut String, func: &FuncDef) {
    if !fma::EMIT_FMA {
        return;
    }
    let n = uname(func);
    // Public entries only: a `target_clones` symbol is exported from the shared
    // library whatever its visibility, so a private one (a tape step) would leak.
    let mut step_fuses = false;
    for ret in ["void", "TA_RetCode"] {
        if let Some(line) = fuses_at(o, &format!("static {ret} TA_{n}_StepImpl(")) {
            o.replace_range(line..line + "static ".len(), "static TA_FMA_STEP_INLINE ");
            step_fuses = true;
        }
    }
    if step_fuses {
        if let Some(line) = def_line(o, &update_signature(func)) {
            o.insert_str(line, "TA_FMA_MULTIVERSION\n");
        }
    }
    if let Some(line) = fuses_at(o, &peek_signature(func)) {
        o.insert_str(line, "TA_FMA_MULTIVERSION\n");
    }
    dispatch_fused_open(o, func);
}

/// Marks a step holding a `TA_UNLIKELY` arm `TA_STEP_INLINE`, so the arm's size
/// does not push the step out of line in `Update`. A fused step is already
/// force-inlined.
fn mark_rare_arm_step(o: &mut String, func: &FuncDef) {
    let n = uname(func);
    for ret in ["void", "TA_RetCode"] {
        let Some(line) = def_line(o, &format!("static {ret} TA_{n}_StepImpl(")) else {
            continue;
        };
        let end = o[line..].find("\n}\n").map_or(o.len(), |e| line + e);
        if o[line..end].contains("TA_UNLIKELY(") {
            o.replace_range(line..line + "static ".len(), "static TA_STEP_INLINE ");
        }
    }
}

/// The open tier's hardware-FMA clone: a fused `_OpenImpl` is force-inlined
/// into file-static frames and each seam picks one on the running CPU.
///
/// The public `Open` has an FMA frame of its own, which declares the sinks: a
/// frame handed its sinks and a run-time stride computes and stores every
/// output on every bar only to keep the last. Both seams keep calling the
/// shared frame, one per stride: how the compiler specialises that frame
/// depends on the strides it is called with, and the fill's loop with it.
fn dispatch_fused_open(o: &mut String, func: &FuncDef) {
    let n = &uname(func);
    let sig = format!("static TA_RetCode TA_{n}_OpenImpl(");
    let Some(line) = fuses_at(o, &sig) else {
        return;
    };
    let end = line + o[line..].find("\n}\n").expect("fuses_at found the body") + 3;
    let params_from = line + sig.len();
    let params_to = params_from + o[params_from..].find(" )\n").expect("an `_OpenImpl` signature closes its line");
    let params = o[params_from..params_to].trim().to_string();
    let args = arg_names(&params);
    let mut frames = String::new();
    for (attr, suffix) in [("TA_FMA_OPEN_CLONE", "Fma"), ("TA_FMA_OPEN_PLAIN", "Plain")] {
        let _ = write!(
            frames,
            "\n{attr} static TA_RetCode TA_{n}_OpenImpl{suffix}( {params} )\n{{\n   return TA_{n}_OpenImpl( {args} );\n}}\n"
        );
    }
    let tail = o.split_off(end);

    // The sink frame is `_OpenInternal` as emitted, under another name.
    let internal_sig = open_internal_signature(func);
    let internal_at =
        def_line(&tail, &internal_sig).unwrap_or_else(|| panic!("{n}: no _OpenInternal after its fused _OpenImpl"));
    let internal_end = internal_at + tail[internal_at..].find("\n}\n").expect("a definition closes") + 3;
    let internal_head = format!("TA_RetCode TA_{n}_OpenInternal( ");
    let sink_frame = format!(
        "\nTA_FMA_OPEN_CLONE static TA_RetCode TA_{n}_OpenSinkFma( {}",
        &tail[internal_at + internal_head.len()..internal_end]
    );
    let delegate = format!("   return TA_{n}_OpenInternal( ");
    assert!(tail.matches(&delegate).count() == 1, "{n}: the public Open does not delegate to _OpenInternal exactly once");
    let (before, after) = tail.split_once(&delegate).expect("counted above");
    let (delegate_args, rest) = after.split_once(" );\n").expect("the delegation closes its line");
    let tail = format!(
        "{before}   return TA_FMA_AVAILABLE ? TA_{n}_OpenSinkFma( {delegate_args} ) : TA_{n}_OpenInternal( {delegate_args} );\n{rest}"
    );

    let mut calls = 0;
    let seams = tail.replace(&format!(" TA_{n}_OpenImpl( "), "\u{0}");
    let mut rewritten = String::with_capacity(tail.len());
    for (i, piece) in seams.split('\u{0}').enumerate() {
        if i > 0 {
            // `<lead> TA_<N>_OpenImpl( <args> );` to the end of its line.
            let (call_args, rest) = piece.split_once(" );\n").expect("an `_OpenImpl` call closes its line");
            let _ = write!(
                rewritten,
                " TA_FMA_AVAILABLE ? TA_{n}_OpenImplFma( {call_args} ) : TA_{n}_OpenImplPlain( {call_args} );\n{rest}"
            );
            calls += 1;
        } else {
            rewritten.push_str(piece);
        }
    }
    assert!(calls == 2, "{n}: {calls} call(s) of a fused _OpenImpl were routed to its FMA frames, not both seams");
    o.push_str(&frames);
    o.push_str(&sink_frame);
    o.push_str(&rewritten);
    o.replace_range(line..line + "static ".len(), "static TA_FMA_STEP_INLINE ");
}

/// The argument list that forwards the parameter list `params`.
fn arg_names(params: &str) -> String {
    let names: Vec<&str> = params
        .split(", ")
        .map(|p| p.rsplit([' ', '*']).next().unwrap_or(p).trim_end_matches("[]"))
        .collect();
    names.join(", ")
}

/// Start of the line holding the definition that begins with `sig`.
fn def_line(o: &str, sig: &str) -> Option<usize> {
    o.find(&format!("\n{sig}")).map(|i| i + 1)
}

/// [`def_line`] of `sig`, when that definition's body calls `fma(`.
fn fuses_at(o: &str, sig: &str) -> Option<usize> {
    let line = def_line(o, sig)?;
    // Every generated body indents, so `"\n}\n"` closes this definition.
    let end = o[line..].find("\n}\n").map(|e| line + e + 3)?;
    o[line..end].contains("fma(").then_some(line)
}

/// The `struct TA_<N>_Stream { ... };` text for one streaming function —
/// byte-identical to the block [`generate`] emits, because it calls the same
/// per-tier emitters.
///
/// Two consumers, one emitter: the shipped `.c`, and the C server's
/// state-equivalence comparators, which are generated by reading these field
/// declarations back. A comparator built from a second, hand-kept field model
/// would drift silently the first time a tier grew a field; this cannot.
///
/// Needs no `Registry`/`HelperRegistry`: a state field's declaration is
/// derived from the stream model alone, never from a rendered expression.
///
/// `tape_event` answers [`Registry::tape_event`] for a period bank's callee.
pub fn state_struct_text(func: &FuncDef, lookup: &dyn streaming::CalleeLookup, tape_event: &dyn Fn(&str) -> bool) -> String {
    let resolved = func.resolved_for(crate::ir::Lang::C);
    let func: &FuncDef = &resolved;
    let plan = streaming::validate_streamable(func, lookup)
        .unwrap_or_else(|e| panic!("streaming gate: {e}"));
    let mut o = String::new();
    match &plan {
        StreamPlan::Loop(model) => emit_state_struct(&mut o, func, model),
        StreamPlan::Dispatch(dp) => emit_dispatch_struct(&mut o, func, dp),
        StreamPlan::Composed(cp) => {
            let extra = composed_extra_fields(cp);
            match &cp.producer {
                Some(model) => emit_state_struct_ex(&mut o, func, model, extra, false, &BTreeSet::new()),
                None => emit_composed_struct_noproducer(&mut o, func, extra),
            }
        }
        StreamPlan::DualMode(dmp) => emit_dual_state_struct(&mut o, func, dmp),
        StreamPlan::PeriodBank(pbp) => emit_period_bank_struct(&mut o, func, pbp, tape_event(&pbp.callee)),
    }
    let leaves = match &plan {
        StreamPlan::Loop(m) => periodic::rare_exit(m, &CNames).is_some(),
        StreamPlan::DualMode(d) => periodic::rare_mode(d, &CNames).is_some(),
        _ => false,
    };
    if leaves { countdown::c_struct(&o, &uname(func), countdown::lag_pair_of(&plan).as_ref()) } else { o }
}

// ---------------------------------------------------------------------------
// Composed emission (STOCH class): producer loop + pipeline over the
// callees' PUBLIC streams. See streaming::ComposedPlan.
// ---------------------------------------------------------------------------

/// C name mapping for the composed producer transition: identical to the
/// loop tier except the intermediate series' "output" write lands in a
/// local scalar (`cur_<series>`) the pipeline then consumes.
struct ComposedNames {
    series: String,
}

impl streaming::NameMap for ComposedNames {
    fn tests_slot_offset(&self) -> bool {
        true
    }
    fn state(&self, name: &str) -> String {
        format!("sp->{name}")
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
        format!("sp->ring_{var}_{array}")
    }
    fn ring_pos(&self, var: &str) -> String {
        format!("sp->ringPos_{var}")
    }
    fn ring_lag(&self, var: &str) -> String {
        format!("sp->ringLag_{var}")
    }
    fn ring_cap(&self, var: &str) -> String {
        format!("sp->ringCap_{var}")
    }
    fn win_buf(&self, var: &str, array: &str) -> String {
        format!("sp->win_{var}_{array}")
    }
    fn win_pos(&self, var: &str) -> String {
        format!("sp->winPos_{var}")
    }
    fn win_cap(&self, var: &str) -> String {
        format!("sp->winCap_{var}")
    }
    fn circ_buf(&self, storage: &str) -> String {
        format!("sp->cb_{storage}")
    }
    fn extrema_buf(&self, array: &str) -> String {
        format!("sp->x_{array}")
    }
    fn extrema_mask(&self) -> String {
        "sp->xMask".to_string()
    }
}

/// Cleanup text for Open failure paths BEFORE the handle exists: close every
/// sub handle opened so far (Close(NULL) is a no-op) and free the scratch
/// output arrays. No trailing semicolon (rendered contexts add their own).
fn composed_cleanup(cp: &streaming::ComposedPlan, outputs: &[String]) -> String {
    let mut s = String::new();
    for (i, sub) in cp.subs.iter().enumerate() {
        let _ = write!(s, "{}_Close( sub{i} ); ", callee_prefix(&sub.callee));
    }
    let alias_fill = cp.fill_scratch_may_alias_output(outputs);
    for out in outputs {
        // `sc_<out>` is the caller's own output array when OUT_STRIDE (#205) —
        // only free it when it was actually allocated (the scalar-sink mode).
        if alias_fill {
            let _ = write!(s, "if( !{OUT_STRIDE} ) TA_Free( sc_{out} ); ");
        } else {
            let _ = write!(s, "TA_Free( sc_{out} ); ");
        }
    }
    for k in 0..cp.lines.len() {
        let _ = write!(s, "TA_Free( {} ); ", streaming::lag_line_field(k, streaming::LineField::Buf));
    }
    s.trim_end().trim_end_matches(';').to_string()
}

/// The composed StepImpl / PeekImpl: the producer transition (when present)
/// writes the intermediate series' scalar, which pipelines through the sub
/// handles; combine maps run per-bar. The peek frame calls each sub's `Peek`,
/// which is why `update` no longer tests a routing flag per sub-call.
#[allow(clippy::too_many_lines, clippy::too_many_arguments)]
fn emit_composed_frame_body(
    decls: &mut String,
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    outputs: &[String],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    frame: StepFrame,
) {
    for (name, ty) in &cp.map_temps {
        let _ = writeln!(decls, "   {};", c_decl(ty, name));
    }
    for st in &cp.map_state {
        let _ = writeln!(decls, "   {};", c_decl(&st.ty, &st.name));
    }
    let cur_scalars = cp.cur_scalars();
    for name in &cur_scalars {
        // An output's own element type, `double` for every other definition
        // (the analyzer refuses an integer one). C narrows silently on
        // `*{out} = cur_{out}`, so a wrong type here builds and truncates.
        let cur_ty = out_c_type(func, name);
        // Initialized: a sub handed a non-finite intermediate returns without
        // writing its output, and the step still reads it.
        let zero = if cur_ty == "int" { "0" } else { "0.0" };
        let _ = writeln!(decls, "   {cur_ty} cur_{name} = {zero};");
    }
    let (lag_reals, lag_ints) = streaming::lag_step_locals(cp, frame == StepFrame::Commit);
    for name in &lag_reals {
        let _ = writeln!(decls, "   double {name} = 0.0;");
    }
    for name in &lag_ints {
        let _ = writeln!(decls, "   int {name} = 0;");
    }
    let lag_names = ComposedNames { series: cp.series.clone().unwrap_or_default() };
    let render_all = |o: &mut String, stmts: &[Statement]| {
        for st in stmts {
            o.push_str(&render_statement_stream(st, 3, enums, registry, helpers, counter));
        }
    };

    if let Some(model) = &cp.producer {
        let names = ComposedNames {
            series: cp.series.clone().expect("producer plan carries a series"),
        };
        let transition = streaming::build_transition(model, &names)
            .unwrap_or_else(|e| panic!("streaming transition: {e}"));
        let (transition, temps, shadow_decls, locals) = match frame {
            StepFrame::Commit => (transition, model.temps.clone(), String::new(), Vec::new()),
            StepFrame::Peek => {
                let pt = streaming::peek_transition_widest(model, &names, &transition, None)
                    .unwrap_or_else(|e| panic!("{}: {e}", func.name));
                let answered = answer_bare_returns(&pt.body);
                let (locals, pt) = peek_localized(model, &names, pt, &answered);
                let temps = streaming::temps_used(&model.temps, &pt.body);
                (pt.body, temps, peek_shadow_decls(&pt.shadows, &pt.slot_temps, 3), locals)
            }
        };
        for (name, ty) in &temps {
            let _ = writeln!(decls, "   {};", c_decl(ty, name));
        }
        for (name, ty) in &locals {
            let _ = writeln!(decls, "   {};", c_decl(ty, name));
        }
        decls.push_str(&shadow_decls);
        for (name, ty) in &locals {
            o.push_str(&peek_seed("   ", name, ty, &streaming::NameMap::state(&names, name)));
        }
        let mut body_c = String::new();
        for s in &transition {
            body_c.push_str(&render_statement_stream(s, 3, enums, registry, helpers, counter));
        }
        let step_settings = crate::candle_settings::detect_candle_settings(&model.steady_stmts);
        if !step_settings.is_empty() {
            o.push_str(&emit_used_candle_unpacking(&step_settings, &body_c, 3));
        }
        o.push_str(&body_c);
    }

    // Pipeline: the batch tail, one scalar per bar through the sub handles.
    let _ = writeln!(o, "\n   /* Pipeline the new bar through the sub-streams (batch tail order). */");
    render_all(o, &streaming::lag_snapshots(cp, None, frame == StepFrame::Commit));
    // Loaded after the sub-calls, so nothing holds it across them.
    let mut state_loaded = false;
    for (si, step) in cp.steps.iter().enumerate() {
        match step {
            streaming::UpdateStep::Sub { sub_idx } => {
                let sub = &cp.subs[*sub_idx];
                let cpfx = callee_prefix(&sub.callee);
                let (loads, mut args) = streaming::lower_sub_sources(cp, *sub_idx, &lag_names);
                render_all(o, &loads);
                for d in &sub.dsts {
                    args.push(format!("&cur_{d}"));
                }
                let arg_str = args.join(", ");
                // The return code is CHECKED, not discarded. A sub-stream is
                // fed a library-computed intermediate here, and `Update`/`Peek`
                // now reject a non-finite bar — so this call can fail without
                // the caller having done anything wrong. Swallowing it would
                // leave `cur_*` at its initializer and report TA_SUCCESS on a
                // value that was never computed; C is the only backend where
                // that was expressible, since Rust propagates with `?` and
                // Java/C# throw. Reachable only where an intermediate overflows
                // to +/-Inf, i.e. input magnitudes the library already declares
                // out of scope (#191) -- but silently wrong is not an option.
                let call = match frame {
                    StepFrame::Commit => {
                        format!("{cpfx}_Update( sp->sub{sub_idx}, {arg_str} )")
                    }
                    StepFrame::Peek => format!(
                        "{cpfx}_Peek( (const {cpfx}_Stream *)sp->sub{sub_idx}, {arg_str} )"
                    ),
                };
                let _ = writeln!(o, "   {{");
                let _ = writeln!(o, "      TA_RetCode subRc = {call};");
                let _ = writeln!(o, "      if( subRc != TA_SUCCESS ) return subRc;");
                let _ = writeln!(o, "   }}");
            }
            streaming::UpdateStep::Align { .. } => {
                render_all(o, &streaming::lower_align_step(cp, si, &lag_names));
            }
            streaming::UpdateStep::Map { .. } => {
                if !std::mem::replace(&mut state_loaded, true) {
                    for st in &cp.map_state {
                        let _ = writeln!(o, "   {0} = sp->{0};", st.name);
                    }
                }
                let _ = writeln!(o, "   /* Combine map (batch tail, per bar). */");
                render_all(o, &streaming::lower_map_step(cp, si, &lag_names));
            }
        }
        render_all(o, &streaming::lag_snapshots(cp, Some(si), frame == StepFrame::Commit));
    }
    if frame == StepFrame::Commit {
        for k in 0..cp.lines.len() {
            render_all(o, &streaming::lag_push(k, &lag_names));
        }
        for st in cp.map_state.iter().filter(|st| st.carried) {
            let _ = writeln!(o, "   sp->{0} = {0};", st.name);
        }
    }
    for out in outputs {
        let _ = writeln!(o, "   *{out} = {};", cp.output_storage(out));
    }
    let _ = writeln!(o, "   return TA_SUCCESS;");
}

/// Composed Close: release the sub handles, then the producer buffers + handle
/// (a loopless pipeline has no producer buffers, so a plain free suffices).
fn emit_composed_close(o: &mut String, func: &FuncDef, cp: &streaming::ComposedPlan) {
    let n = uname(func);
    let _ = writeln!(o, "{}\n{{", close_signature(func));
    let _ = writeln!(o, "   if( !stream ) return TA_SUCCESS;");
    for (field, pre) in composed_sub_handles(cp) {
        let _ = writeln!(o, "   {pre}_Close( stream->{field} );");
    }
    for k in 0..cp.lines.len() {
        let _ = writeln!(o, "   TA_Free( stream->{} );", streaming::lag_line_field(k, streaming::LineField::Buf));
    }
    let has_buffers = cp.producer.as_ref().is_some_and(StreamModel::needs_release);
    if has_buffers {
        let _ = writeln!(o, "   TA_{n}_ReleaseImpl( stream );");
    } else {
        let _ = writeln!(o, "   TA_Free( stream );");
    }
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

fn emit_composed(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let n = uname(func);
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let cleanup = composed_cleanup(cp, &outputs);

    // --- state struct: producer fields (if any) + peek mode + sub handles ---
    let extra = composed_extra_fields(cp);
    match &cp.producer {
        Some(model) => {
            emit_state_struct_ex(o, func, model, extra, false, &BTreeSet::new());
            emit_release(o, func, model);
        }
        None => emit_composed_struct_noproducer(o, func, extra),
    }

    // --- StepImpl -----------------------------------------------------------
    {
        let bars = bar_params_sig(func);
        let outs = out_params_sig(func);
        let _ = writeln!(
            o,
            "/* Private function, not in public API. */\nstatic TA_RetCode TA_{n}_StepImpl( struct TA_{n}_Stream *sp, {bars}{outs} )\n{{"
        );
        let (mut decls, mut body) = (String::new(), String::new());
        emit_composed_frame_body(
            &mut decls, &mut body, func, cp, &outputs, enums, registry, helpers, counter,
            StepFrame::Commit,
        );
        o.push_str(&decls);
        if !decls.is_empty() {
            let _ = writeln!(o);
        }
        o.push_str(&body);
        let _ = writeln!(o, "}}\n");
    }

    // --- Open ------------------------------------------------------------------
    emit_composed_open(o, func, cp, &outputs, &cleanup, enums, registry, helpers, counter);
    emit_open_internal_wrapper(o, func, false);
    emit_open_wrapper(o, func);
    emit_open_and_fill_wrapper(o, func);
    emit_open_and_fill_internal_wrapper(o, func);

    // --- Update / Peek / Close ---------------------------------------------------
    emit_update_ex(o, func, true, cp.arm.as_ref());
    // Peek: the frame keeps every buffer behind the sub-handle pointers
    // read-only, and routes each sub-call to the callee's own `Peek`.
    {
        let (mut decls, mut body) = (String::new(), String::new());
        emit_composed_frame_body(
            &mut decls, &mut body, func, cp, &outputs, enums, registry, helpers, counter,
            StepFrame::Peek,
        );
        if let Some(arm) = &cp.arm {
            let args = arg_names(&format!("{}{}", bar_params_sig(func), out_params_sig(func)));
            body.insert_str(0, &format!("   if( sp->arm ) return {}_Peek( sp->arm, {args} );\n", arm_prefix(arm)));
        }
        emit_peek(o, func, &decls, &body, true);
    }
    emit_composed_close(o, func, cp);
}

/// Every stream a composed handle holds, as (field, callee prefix).
fn composed_sub_handles(cp: &streaming::ComposedPlan) -> Vec<(String, String)> {
    let subs = cp.subs.iter().enumerate().map(|(i, sub)| (format!("sub{i}"), callee_prefix(&sub.callee)));
    subs.chain(cp.arm.iter().map(|a| ("arm".to_string(), arm_prefix(a)))).collect()
}

/// The trailing struct fields every composed tier carries after the producer's
/// own: one typed handle per sub-stream, then the delay lines.
fn composed_extra_fields(cp: &streaming::ComposedPlan) -> Vec<StructLine> {
    use streaming::{lag_line_field, LineField};
    let mut extra = Vec::new();
    for (field, pre) in composed_sub_handles(cp) {
        extra.push(StructLine::other(&format!("{pre}_Stream *"), &field));
    }
    for (k, line) in cp.lines.iter().enumerate() {
        extra.push(StructLine::typed(&VarType::Integer, &lag_line_field(k, LineField::Pos), true));
        extra.push(StructLine::typed(&VarType::Integer, &lag_line_field(k, LineField::Cap), false));
        extra.push(StructLine::typed(&VarType::RealPointer, &lag_line_field(k, LineField::Buf), false));
        for (j, tap) in line.taps.iter().enumerate() {
            if tap.back == streaming::TapBack::Field {
                extra.push(StructLine::typed(&VarType::Integer, &lag_line_field(k, LineField::Back(j)), false));
            }
        }
    }
    for st in &cp.map_state {
        extra.push(StructLine::typed(&st.ty, &st.name, st.carried));
    }
    extra
}

/// State struct for a loopless composed pipeline (no producer loop): the
/// optional params (referenced by combine maps as `sp-><param>`), plus the
/// peek flag and typed sub handles. Dispatch-style — no ring/window/circ/
/// extrema fields, so no `ReleaseImpl`.
fn emit_composed_struct_noproducer(o: &mut String, func: &FuncDef, extra: Vec<StructLine>) {
    let mut lines = handle_head_lines(func);
    lines.extend(private_extra_lines(func));
    lines.extend(extra);
    render_state_struct(o, func, lines, &BTreeSet::new());
}

/// Open one sub-stream on its source series at the anchor
/// `max(0, sArg − callee_lookback)`, IMMEDIATELY before the batch call that
/// consumes it. Multi-input callees receive one `&src[subOff]` per input (all
/// sharing the single anchor — every batch body is startIdx-relative after
/// clamping, and the anchor is time-invariant in composed bodies), and
/// multi-output callees get one `&subOpenDummy` per output. On failure, the
/// inserted return replays every intermediate free the batch performs LATER
/// than this call (`series_frees` with a greater tail index): those series are
/// live here, and only an inserted return — not the batch's own early returns —
/// must free them (LeakSanitizer caught the omission on honest-rejection legs).
#[allow(clippy::too_many_arguments)]
fn emit_composed_sub_open(
    o: &mut String,
    cp: &streaming::ComposedPlan,
    sub: &streaming::SubCallStep,
    si: usize,
    outputs: &[String],
    cleanup: &str,
    open_map: &dyn Fn(Expr) -> Expr,
    batch_stmt: &Statement,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) -> bool {
    let cpfx = callee_prefix(&sub.callee);
    let opt_str: String = sub.opt_args.iter().fold(String::new(), |mut s, a| {
        let _ = write!(s, "{}, ", render_expression(a, registry, helpers, counter));
        s
    });
    let s_arg = render_expression(
        &streaming::rewrite_expr(&sub.s_arg, open_map),
        registry,
        helpers,
        counter,
    );
    let e_arg = render_expression(
        &streaming::rewrite_expr(&sub.e_arg, open_map),
        registry,
        helpers,
        counter,
    );
    // One source pointer per callee input, from bar 0 (caller outputs live in
    // the scratch arrays; materialized intermediates and bar inputs keep their
    // name). The sub sees the FULL history from the origin and warms up at the
    // sub-call's own startIdx, so it seeds exactly as its batch would — the
    // seeding stays inside the callee's own Open, no anchor arithmetic here.
    let src_ptrs: String = sub
        .srcs
        .iter()
        .map(|src| {
            if outputs.contains(src) {
                format!("sc_{src}")
            } else {
                src.clone()
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    // One initial-output dummy per callee output.
    let out_dummies: String = std::iter::repeat_n("&subOpenDummy", sub.dsts.len())
        .collect::<Vec<_>>()
        .join(", ");
    let _ = writeln!(
        o,
        "      /* Sub-stream {si}: {} over `{}`, warmed from bar 0 up to the",
        sub.callee,
        sub.srcs.join(", ")
    );
    let _ = writeln!(o, "       * sub-call's own startIdx (the seeding point). */");
    let _ = writeln!(o, "      {{");
    // Fused form (issue #192): one pass that BOTH warms the handle and fills
    // this sub-call's destination, so the batch sub-call the caller transcribed
    // next has nothing left to compute. The out-meta and destination arguments
    // are taken from that very statement rather than re-derived — they are not
    // uniformly the dummies (MACDEXT reads `outNbElement1`, APO/PPO/PVO read
    // `fastNb`, STOCHRSI mixes `outBegIdx2` with `dummyNBElement`), and getting
    // them from anywhere else would silently feed the wrong lengths downstream.
    let fused = sub.is_fusable() && streaming::batch_call_out_args(batch_stmt, sub).is_some();
    if fused {
        let (out_meta, dsts) = streaming::batch_call_out_args(batch_stmt, sub).unwrap();
        let rend = |e: &Expr| render_expression(e, registry, helpers, counter);
        let out_args: String = out_meta
            .iter()
            .chain(dsts.iter())
            .map(|e| rend(e))
            .collect::<Vec<_>>()
            .join(", ");
        let _ = writeln!(
            o,
            "         subRc = {cpfx}_OpenAndFillInternal( &sub{si}, {src_ptrs}, ({s_arg}), ({e_arg}) + 1, {opt_str}{out_args} );"
        );
    } else {
        let _ = writeln!(
            o,
            "         subRc = {cpfx}_OpenInternal( &sub{si}, {src_ptrs}, ({s_arg}), ({e_arg}) + 1, {opt_str}{out_dummies} );"
        );
    }
    let _ = writeln!(o, "         if( TA_UNLIKELY(subRc != TA_SUCCESS) )");
    let _ = writeln!(o, "         {{");
    for sf in &cp.series_frees {
        if sf.tail_idx > sub.tail_idx {
            o.push_str(&render_statement(&sf.stmt, 12, false, enums, registry, helpers, counter));
        }
    }
    let _ = writeln!(o, "            {cleanup};");
    let _ = writeln!(o, "            return subRc;");
    let _ = writeln!(o, "         }}");
    let _ = writeln!(o, "      }}");
    fused
}

/// Composed Open: scratch output arrays + verbatim transcription of the
/// batch body with sub-streams opened on the materialized series at the
/// exact points batch consumes them, then producer-state capture.
#[allow(clippy::too_many_arguments)]
fn emit_composed_open(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    outputs: &[String],
    cleanup: &str,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let mut body = String::new();
    emit_composed_open_body(
        &mut body, func, cp, outputs, cleanup, enums, registry, helpers, counter,
    );
    let mut to_arm = String::new();
    if let Some(arm) = &cp.arm {
        emit_open_streamed_arm(o, func, arm, registry, helpers, counter);
        let sig = open_core_signature(func);
        let params = &sig[sig.find("( ").expect("a parameter list") + 2..sig.len() - 2];
        let _ = writeln!(to_arm, "   if( {} )", render_expression(&arm.guard, registry, helpers, counter));
        let _ = writeln!(to_arm, "      return TA_{}_OpenArm( {} );", uname(func), arg_names(params));
    }
    emit_composed_open_head(o, func, cp, outputs, enums, &body, &to_arm);
    o.push_str(&body);
}

/// The scaffolding locals an Open head declares — `(type, name, initializer)`
/// triples — narrowed to the ones the already-rendered body mentions. A head that
/// calls this is emitted AFTER its body for exactly that reason: `c_hygiene` can
/// walk back a `(void)` cast over finished text, but not the declaration behind
/// it — dropping one the body reads is a compile error rather than a warning.
fn open_scaffold<'a>(
    body: &str,
    all: &[(&'a str, &'a str, &'a str)],
) -> Vec<(&'a str, &'a str, &'a str)> {
    all.iter().copied().filter(|(_, name, _)| body.contains(name)).collect()
}

/// `(void)startIdx` plus one share per scaffolding local kept. A share survives
/// `c_hygiene` only where the body merely WRITES the local, which is the one shape
/// that would otherwise warn.
fn open_void_line(scaffold: &[(&str, &str, &str)]) -> String {
    scaffold.iter().fold(String::from("   (void)startIdx;"), |mut s, (_, name, _)| {
        let _ = write!(s, " (void){name};");
        s
    })
}

/// Signature, declarations, validation and the scratch output arrays, emitted
/// against the already-rendered transcription in `body`.
fn emit_composed_open_head(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    outputs: &[String],
    enums: &HashMap<String, EnumDef>,
    body: &str,
    to_arm: &str,
) {
    let n = uname(func);
    let scaffold = open_scaffold(
        body,
        &[
            ("int", "dummyBegIdx", "0"),
            ("int", "dummyNBElement", "0"),
            ("TA_RetCode", "subRc", "TA_SUCCESS"),
            ("double", "subOpenDummy", "0.0"),
        ],
    );
    // The composed fill path hardcodes `double` scratch arrays + memcpy (sc_<out>
    // is `double *`, the fill copy is sizeof(double)). Every composed function is
    // real-output today; fail LOUD at generation time if that ever changes, so the
    // sc_/memcpy element type gets threaded through out_c_type rather than
    // silently truncating an integer output.
    let _ = writeln!(o, "{}\n{{", open_core_signature(func));
    let _ = writeln!(o, "   struct TA_{n}_Stream *sp;");
    let _ = writeln!(o, "   int endIdx;");
    for (ty, name, _) in &scaffold {
        let _ = writeln!(o, "   {ty} {name};");
    }
    for out in outputs {
        let _ = writeln!(o, "   {} *sc_{out};", out_c_type(func, out));
    }
    for (i, sub) in cp.subs.iter().enumerate() {
        let _ = writeln!(o, "   {}_Stream *sub{i};", callee_prefix(&sub.callee));
    }
    let lag_locals = lag_open_locals(cp);
    for (ty, name, _) in &lag_locals {
        let _ = writeln!(o, "   {ty} {name};");
    }

    emit_open_validation(o, func, enums);

    // startIdx arrives as a parameter: 0 for both public entry points, the
    // caller's own startIdx when a composed function opens this as a sub-stream.
    let _ = writeln!(o, "\n   endIdx = historyLen - 1;");
    for (_, name, init) in &scaffold {
        let _ = writeln!(o, "   {name} = {init};");
    }
    for (i, _) in cp.subs.iter().enumerate() {
        let _ = writeln!(o, "   sub{i} = NULL;");
    }
    for (_, name, init) in &lag_locals {
        let _ = writeln!(o, "   {} = {init};", name.trim_start_matches('*'));
    }
    let _ = writeln!(o, "{}", open_void_line(&scaffold));
    o.push_str(to_arm);
    // Scratch output arrays: the batch tail writes REAL arrays (sub-call
    // out args, memmoves) — a last-value scalar cannot stand in here. When
    // the caller wants the whole range (OpenAndFill), its own output array
    // IS the historyLen-sized destination the batch tail needs, so `sc_<out>`
    // aliases it directly instead of allocating a throwaway copy that would
    // only be memcpy'd back at the end (issue #205: 938 KB / 6 mmap'd blocks,
    // about half of TA_BBANDS_OpenAndFill's own time). Only the scalar-sink
    // mode (`!outStride`, the caller's array is a single `double`) still
    // needs its own history-sized scratch.
    let alias_fill = cp.fill_scratch_may_alias_output(outputs);
    for (k, out) in outputs.iter().enumerate() {
        let prior: String = outputs[..k]
            .iter()
            .fold(String::new(), |mut s, p| {
                let _ = write!(s, "TA_Free( sc_{p} ); ");
                s
            });
        let ty = out_c_type(func, out);
        if alias_fill {
            let _ = writeln!(o, "   if( {OUT_STRIDE} ) sc_{out} = {out};");
            let _ = writeln!(o, "   else");
            let _ = writeln!(o, "   {{");
            let _ = writeln!(
                o,
                "      sc_{out} = ({ty} *)TA_Malloc( sizeof({ty}) * (size_t)historyLen );"
            );
            let _ = writeln!(o, "      if( !sc_{out} ) {{ {prior}return TA_ALLOC_ERR; }}");
            let _ = writeln!(o, "   }}");
        } else {
            let _ = writeln!(
                o,
                "   sc_{out} = ({ty} *)TA_Malloc( sizeof({ty}) * (size_t)historyLen );"
            );
            let _ = writeln!(o, "   if( !sc_{out} ) {{ {prior}return TA_ALLOC_ERR; }}");
        }
    }
}

/// The transcription proper: the batch region, then the tail with each
/// sub-stream opened where batch consumes it, then producer-state capture.
#[allow(clippy::too_many_arguments, clippy::too_many_lines)]
fn emit_composed_open_body(
    o: &mut String,
    func: &FuncDef,
    cp: &streaming::ComposedPlan,
    outputs: &[String],
    cleanup: &str,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let n = uname(func);
    let alias_fill = cp.fill_scratch_may_alias_output(outputs);
    let _ = writeln!(o, "\n   {{");
    let (region_stmts, tail_stmts) = build_composed_open_bodies(cp, outputs, cleanup);
    let reload = super::common::reload_coefficient_assigns(&[region_stmts.as_slice(), tail_stmts.as_slice()].concat());
    let mut region_c = String::new();
    for s in &region_stmts {
        region_c.push_str(&super::c::render_open_statement(s, 6, &reload, enums, registry, helpers, counter));
    }
    let open_settings = crate::candle_settings::detect_candle_settings(&cp.region);
    if !open_settings.is_empty() {
        o.push_str(&emit_used_candle_unpacking(&open_settings, &region_c, 6));
    }
    o.push_str(&region_c);

    // Tail: statement by statement, opening each sub-stream on its source
    // series IMMEDIATELY BEFORE the batch call that consumes it (in-place
    // smoothing overwrites the raw series right here — order is the whole
    // point; the spike's wrong-order sabotage fails 4,394 legs).
    let open_map = composed_open_expr_fn(outputs);
    let lag = LagOpenCtx { cp, cleanup, open_map: &open_map, enums, registry, helpers, counter };
    for (i, stmt) in tail_stmts.iter().enumerate() {
        lag.emit_at(o, streaming::OpenAt::BeforeStmt(i), Some(i));
        let mut fused = false;
        for (si, sub) in cp.subs.iter().enumerate() {
            if sub.tail_idx == i {
                fused |= emit_composed_sub_open(
                    o, cp, sub, si, outputs, cleanup, &open_map, stmt, enums, registry, helpers,
                    counter,
                );
            }
        }
        lag.emit_at(o, streaming::OpenAt::AfterSubOpen(i), Some(i + 1));
        // A fused sub-open already produced this statement's outputs. Keep only
        // its assignment, so the error handling the batch transcribed right
        // after it still reads a retCode — and reads the SAME one, since the
        // fused call returns what the batch call would have.
        if fused {
            if let Statement::Assign { target, .. } = stmt {
                let _ = writeln!(
                    o,
                    "      {} = subRc;",
                    render_expression(target, registry, helpers, counter)
                );
            }
        } else {
            o.push_str(&super::c::render_open_statement(stmt, 6, &reload, enums, registry, helpers, counter));
        }
        lag.emit_at(o, streaming::OpenAt::AfterStmt(i), Some(i + 1));
    }

    // --- capture ----------------------------------------------------------------
    let _ = writeln!(o, "\n      /* Capture the live producer state + sub handles. */");
    let _ = writeln!(
        o,
        "      if( dummyNBElement < 1 ) {{ *outBegIdx = 0; *outNBElement = 0; {cleanup}; return TA_INSUFFICIENT_HISTORY; }}"
    );
    lag.emit_at(o, streaming::OpenAt::Epilogue, None);
    if let Some(model) = &cp.producer {
        o.push_str(&alloc_and_capture(
            func, model, "      ", /*with_state=*/ true, cleanup, registry, helpers, counter,
        ));
        for lag in &model.lags {
            for k in 1..=lag.depth {
                let _ = writeln!(
                    o,
                    "      sp->{} = {}[historyLen - {k}];",
                    StreamModel::lag_field(&lag.array, k),
                    lag.array
                );
            }
        }
    } else {
        // Loopless pipeline: no producer state to capture, just the params.
        let _ = writeln!(o, "      sp = (struct TA_{n}_Stream *)TA_Malloc( sizeof(*sp) );");
        let _ = writeln!(o, "      if( !sp ) {{ {cleanup}; return TA_ALLOC_ERR; }}");
        let _ = writeln!(o, "      memset( sp, 0, sizeof(*sp) );");
        for p in &func.optional_inputs {
            let _ = writeln!(o, "      sp->{0} = {0};", p.name);
        }
        for (name, _) in &func.private_extra_params {
            let _ = writeln!(o, "      sp->{name} = {name};");
        }
    }
    for st in &cp.map_state {
        let _ = writeln!(o, "      sp->{0} = {0};", st.name);
    }
    for (i, _) in cp.subs.iter().enumerate() {
        let _ = writeln!(o, "      sp->sub{i} = sub{i};");
    }
    for name in streaming::lag_handle_fields(cp) {
        let _ = writeln!(o, "      sp->{name} = {name};");
    }
    // Fill mode: `sc_<out>` already IS the caller's `<out>` (aliased above,
    // #205), so the batch tail's writes landed there directly — nothing left
    // to hand back. Scalar-sink mode: `sc_<out>` is the owned history-sized
    // scratch; take its last element and free it.
    let _ = writeln!(o, "      *outBegIdx = dummyBegIdx;");
    let _ = writeln!(o, "      *outNBElement = dummyNBElement;");
    for out in outputs {
        if alias_fill {
            let _ = writeln!(o, "      if( !{OUT_STRIDE} ) {out}[0] = sc_{out}[dummyNBElement - 1];");
        } else {
            let _ = writeln!(
                o,
                "      if( {OUT_STRIDE} ) memcpy( {out}, sc_{out}, sizeof({}) * (size_t)dummyNBElement );",
                out_c_type(func, out)
            );
            let _ = writeln!(o, "      else {out}[0] = sc_{out}[dummyNBElement - 1];");
        }
    }
    for out in outputs {
        if alias_fill {
            let _ = writeln!(o, "      if( !{OUT_STRIDE} ) TA_Free( sc_{out} );");
        } else {
            let _ = writeln!(o, "      TA_Free( sc_{out} );");
        }
    }
    emit_range_head_capture(o, "      ");
    emit_cur_capture(o, "      ", func, true);
    let _ = writeln!(o, "      *stream = sp;");
    let _ = writeln!(o, "      return TA_SUCCESS;");
    let _ = writeln!(o, "   }}\n}}\n");
}

/// Open's delay-line locals as `(type, name, initial value)`: a tap under a
/// variant arm starts at depth -1, so the arm Open does not select captures nothing.
fn lag_open_locals(cp: &streaming::ComposedPlan) -> Vec<(&'static str, String, &'static str)> {
    use streaming::{lag_line_field, LineField};
    let mut out = Vec::new();
    for (k, line) in cp.lines.iter().enumerate() {
        out.push(("double", format!("*{}", lag_line_field(k, LineField::Buf)), "NULL"));
        out.push(("int", lag_line_field(k, LineField::Cap), "0"));
        out.push(("int", lag_line_field(k, LineField::Pos), "0"));
        for (j, tap) in line.taps.iter().enumerate() {
            let init = if cp.tap_under_arm(k, j) { "-1" } else { "0" };
            out.push(("int", streaming::lag_depth_local(k, j), init));
            if tap.back == streaming::TapBack::Field {
                out.push(("int", lag_line_field(k, LineField::Back(j)), "0"));
            }
        }
    }
    for s in 0..cp.snapshots.len() {
        out.push(("int", streaming::lag_nb_local(s), "0"));
    }
    out
}

/// Renders the composed Open's delay-line actions.
struct LagOpenCtx<'a> {
    cp: &'a streaming::ComposedPlan<'a>,
    cleanup: &'a str,
    open_map: &'a dyn Fn(Expr) -> Expr,
    enums: &'a HashMap<String, EnumDef>,
    registry: &'a Registry,
    helpers: &'a HelperRegistry,
    counter: &'a Cell<usize>,
}

impl LagOpenCtx<'_> {
    /// Every action placed at `at`. A failure replays the series frees from tail
    /// index `replay_from` on, which the batch has not reached there.
    fn emit_at(&self, o: &mut String, at: streaming::OpenAt, replay_from: Option<usize>) {
        for (pos, action) in &self.cp.open_actions {
            if *pos == at {
                self.emit(o, action, replay_from, 6);
            }
        }
    }

    fn batch(&self, e: &Expr) -> String {
        render_expression(&streaming::rewrite_expr(e, self.open_map), self.registry, self.helpers, self.counter)
    }

    fn formula(&self, edge: usize) -> String {
        streaming::render_lag_formula(&self.cp.edge_delay_formula(edge), &|t| match t {
            streaming::LagTerm::Nb(s) => streaming::lag_nb_local(*s),
            streaming::LagTerm::Const(k) => k.to_string(),
            streaming::LagTerm::Batch(e) => self.batch(e),
        })
    }

    fn fail(&self, o: &mut String, pad: &str, replay_from: Option<usize>, pre: &str, rc: &str) {
        let _ = writeln!(o, "{pad}{{");
        if let Some(from) = replay_from {
            for sf in self.cp.series_frees.iter().filter(|sf| sf.tail_idx >= from) {
                o.push_str(&render_statement(
                    &sf.stmt,
                    pad.len() + 3,
                    false,
                    self.enums,
                    self.registry,
                    self.helpers,
                    self.counter,
                ));
            }
        }
        let _ = writeln!(o, "{pad}   {pre}{};", self.cleanup);
        let _ = writeln!(o, "{pad}   return {rc};");
        let _ = writeln!(o, "{pad}}}");
    }

    /// The guards a delay line or a presumption adds, like the sub-open checks,
    /// are predicted unlikely: gcc's static profile otherwise takes each one often
    /// enough that a later map loop falls under its hot threshold and silently
    /// stays scalar, the more so in the single-TU `-flto` server build, which
    /// inlines the callees' checks.
    fn emit(&self, o: &mut String, action: &streaming::OpenAction, replay_from: Option<usize>, indent: usize) {
        use streaming::{lag_line_field, LineField, OpenAction};
        let cp = self.cp;
        let pad = " ".repeat(indent);
        match action {
            OpenAction::Snapshot { def } => {
                let s = cp.snapshot_of(*def).expect("snapshotted definition");
                let _ = writeln!(o, "{pad}{} = {};", streaming::lag_nb_local(s), self.batch(&cp.snapshot_count(*def)));
            }
            OpenAction::EmptyGuard { count, floor } => {
                let _ = writeln!(o, "{pad}if( TA_UNLIKELY({} < {floor}) )", self.batch(count));
                self.fail(o, &pad, replay_from, "*outBegIdx = 0; *outNBElement = 0; ", "TA_INSUFFICIENT_HISTORY");
            }
            OpenAction::Presume { edge } => {
                let streaming::EdgeClass::ZeroPresumed { key } = &cp.edges[*edge].class else {
                    panic!("{}: a presumption on an edge that is not ZeroPresumed", cp.func.name);
                };
                let _ = writeln!(o, "{pad}if( TA_UNLIKELY({} != 0) )", self.formula(*edge));
                let rc = format!("TA_INTERNAL_ERROR({})", crate::internal_error_ids::site(key));
                self.fail(o, &pad, replay_from, "", &rc);
            }
            OpenAction::Capture { line, tap } => {
                let t = &cp.lines[*line].taps[*tap];
                let d = streaming::lag_depth_local(*line, *tap);
                let nb = streaming::lag_nb_local(cp.snapshot_of(cp.lines[*line].def).expect("snapshotted line"));
                let _ = writeln!(o, "{pad}{d} = {};", self.formula(t.edge));
                let _ = writeln!(o, "{pad}if( TA_UNLIKELY({d} < {} || {d} > {nb} - 1) )", t.capture_floor());
                let rc = format!("TA_INTERNAL_ERROR({})", crate::internal_error_ids::site(&t.key));
                self.fail(o, &pad, replay_from, "", &rc);
            }
            OpenAction::Seed { line } => {
                let l = &cp.lines[*line];
                let (buf, cap, pos) = (
                    lag_line_field(*line, LineField::Buf),
                    lag_line_field(*line, LineField::Cap),
                    lag_line_field(*line, LineField::Pos),
                );
                let _ = writeln!(o, "{pad}{cap} = {};", lag_cap_text(cp, *line));
                for (j, tap) in l.taps.iter().enumerate() {
                    if tap.back == streaming::TapBack::Field {
                        let d = streaming::lag_depth_local(*line, j);
                        let _ = writeln!(o, "{pad}{} = ({d} < 0) ? 0 : {cap} - {d};", lag_line_field(*line, LineField::Back(j)));
                    }
                }
                let _ = writeln!(o, "{pad}{buf} = (double *)TA_Malloc( sizeof(double) * (size_t)({cap} > 0 ? {cap} : 1) );");
                let _ = writeln!(o, "{pad}if( TA_UNLIKELY(!{buf}) )");
                self.fail(o, &pad, replay_from, "", "TA_ALLOC_ERR");
                let nb = streaming::lag_nb_local(cp.snapshot_of(l.def).expect("snapshotted line"));
                let src = self.batch(&Expr::Var(cp.defs[l.def].name.clone()));
                let _ = writeln!(o, "{pad}{buf}[0] = 0.0;");
                let _ = writeln!(o, "{pad}memcpy( {buf}, {src} + ({nb} - {cap}), sizeof(double) * (size_t){cap} );");
                let _ = writeln!(o, "{pad}{pos} = 0;");
            }
            OpenAction::Mirror { cond, then_, else_ } => {
                let _ = writeln!(o, "{pad}if( {} )\n{pad}{{", self.batch(cond));
                for a in then_ {
                    self.emit(o, a, replay_from, indent + 3);
                }
                let _ = writeln!(o, "{pad}}}\n{pad}else\n{pad}{{");
                for a in else_ {
                    self.emit(o, a, replay_from, indent + 3);
                }
                let _ = writeln!(o, "{pad}}}");
            }
        }
    }
}

/// A line's capacity in C.
fn lag_cap_text(cp: &streaming::ComposedPlan, k: usize) -> String {
    let (floor, mut terms) = cp.lag_cap_terms(k);
    if floor {
        terms.insert(0, "0".to_string());
    }
    let mut acc = terms.remove(0);
    for t in terms {
        acc = format!("({acc} > {t} ? {acc} : {t})");
    }
    acc
}

/// The composed-Open expression mapping: out-meta pointers to the dummies —
/// in BOTH forms: `*outNBElement` reads/writes (deref) AND `outNBElement`
/// passed through as a pointer argument to the batch sub-calls — plus
/// output arrays renamed to their scratch names (`outX` -> `sc_outX`, both
/// bare Var pointer uses and ArrayAccess bases).
fn composed_open_expr_fn(outputs: &[String]) -> impl Fn(Expr) -> Expr + '_ {
    move |e: Expr| -> Expr {
        match e {
            Expr::PointerDeref(nm) if nm == "outBegIdx" => Expr::Var("dummyBegIdx".into()),
            Expr::PointerDeref(nm) if nm == "outNBElement" => {
                Expr::Var("dummyNBElement".into())
            }
            Expr::Var(v) if v == "outBegIdx" => {
                Expr::AddressOf(Box::new(Expr::Var("dummyBegIdx".into())))
            }
            Expr::Var(v) if v == "outNBElement" => {
                Expr::AddressOf(Box::new(Expr::Var("dummyNBElement".into())))
            }
            Expr::Var(v) if outputs.contains(&v) => Expr::Var(format!("sc_{v}")),
            Expr::ArrayAccess(name, idx) if outputs.contains(&name) => {
                Expr::ArrayAccess(format!("sc_{name}"), idx)
            }
            other => other,
        }
    }
}

/// `name = malloc(...); if (!name) { cleanup; return ALLOC_ERR; }` — the batch
/// bodies malloc intermediate series without a NULL check (a pre-existing batch
/// defect that surfaces as UB on this NEW API surface). The `= malloc` is
/// lowered to a plain assignment so the declaration-with-initializer form
/// (STOCHRSI's `double *tempRSIBuffer = malloc(...)`) does not re-declare a
/// series the body already declares elsewhere — matching what the batch
/// backend's decl-hoisting does.
fn malloc_null_check_block(name: &str, call: Expr, cleanup: &str) -> Statement {
    Statement::Block {
        body: vec![
            Statement::Assign {
                target: Expr::Var(name.to_string()),
                value: call,
                compound: false,
            },
            Statement::If {
                condition: Expr::Not(Box::new(Expr::Var(name.to_string()))),
                then_body: vec![
                    Statement::Expr(Expr::Var(cleanup.to_string())),
                    Statement::Return {
                        value: Some(Expr::Var("ALLOC_ERR".into())),
                    },
                ],
                else_body: vec![],
                cond_comments: vec![],
            },
        ],
    }
}

/// The pointer a NULL check tests: `!x`, `x == NULL`, `x == 0`. An unrecognized
/// spelling (`NULL == x`, a cast) yields `None`, which keeps both blocks — the
/// pre-existing duplicate, never a dropped check.
fn null_check_var(cond: &Expr) -> Option<&str> {
    match cond {
        Expr::Not(inner) => match inner.as_ref() {
            Expr::Var(v) => Some(v.as_str()),
            _ => None,
        },
        Expr::BinOp(lhs, crate::ir::BinOp::Eq, rhs) => match (lhs.as_ref(), rhs.as_ref()) {
            (Expr::Var(v), Expr::Var(n)) if n == "NULL" => Some(v.as_str()),
            (Expr::Var(v), Expr::IntLiteral(0)) => Some(v.as_str()),
            _ => None,
        },
        _ => None,
    }
}

/// Whether a rewritten `then` body exits with `TA_ALLOC_ERR`. Both shapes are
/// accepted: the bare `Return`, and the cleanup `Block` the early-return arm
/// wraps it in (children are rewritten before their parent, so in practice the
/// wrapped one is what arrives here). Only `Block` is descended into — a return
/// nested inside a further conditional is not an unconditional exit.
fn returns_alloc_err(body: &[Statement]) -> bool {
    body.iter().any(|s| match s {
        Statement::Return {
            value: Some(Expr::Var(v)),
        } => matches!(v.as_str(), "ALLOC_ERR" | "TA_ALLOC_ERR"),
        Statement::Block { body } => returns_alloc_err(body),
        _ => false,
    })
}

/// The transcribed (region, tail) statement lists for the composed Open:
/// out-meta pointers to dummies, output arrays renamed to scratch, early
/// returns mapped (success -> BAD_PARAM) with the cleanup prepended, final
/// tail return dropped.
fn build_composed_open_bodies(
    cp: &streaming::ComposedPlan,
    outputs: &[String],
    cleanup: &str,
) -> (Vec<Statement>, Vec<Statement>) {
    let fe = composed_open_expr_fn(outputs);
    let cleanup_owned = cleanup.to_string();
    let intermediates: std::collections::BTreeSet<String> =
        cp.intermediates.iter().cloned().collect();
    // Each intermediate's malloc-failure cleanup must free every intermediate
    // allocated BEFORE it (BBANDS allocates tempBuffer1 then tempBuffer2 — if
    // tempBuffer2's malloc fails, tempBuffer1 must be freed or it leaks). Track
    // them in the order the region allocates them; a malloc's cleanup prepends
    // `free()` of the ones already live. The base cleanup (close subs + free
    // scratch) is enough for a plain early `Return`, whose source already frees
    // its own intermediates explicitly.
    let cleanup_for_malloc = cleanup_owned.clone();
    let allocated_before: std::cell::RefCell<Vec<String>> = std::cell::RefCell::new(Vec::new());
    // "Control cannot reach here with this pointer NULL." Set ONLY by the
    // injection below, so an allocation form the alloc arms do not recognize
    // leaves the pointer unproven and its source check is kept. Killed by any
    // other write to the pointer, and by every statement that is not a leaf
    // (see the default arm), so a proof established inside a branch cannot
    // escape it. Every kill errs toward keeping a redundant block; only the
    // reverse could drop a live check.
    let proven: std::cell::RefCell<std::collections::BTreeSet<String>> =
        std::cell::RefCell::new(std::collections::BTreeSet::new());
    let malloc_cleanup = move |name: &str| -> String {
        let prior: String =
            allocated_before
                .borrow()
                .iter()
                .fold(String::new(), |mut s, n: &String| {
                    let _ = std::fmt::Write::write_fmt(&mut s, format_args!("free( {n} ); "));
                    s
                });
        allocated_before.borrow_mut().push(name.to_string());
        format!("{prior}{cleanup_for_malloc}")
    };
    let fs = move |s: Statement| -> Option<Statement> {
        match s {
            // Assignment form (`tempBuffer = malloc(...)`, STOCH). A
            // cast-wrapped or TA_Malloc allocation is recognized too.
            Statement::Assign {
                target: Expr::Var(v),
                value,
                ..
            } if intermediates.contains(&v) && streaming::expr_allocates(&value) => {
                let cu = malloc_cleanup(&v);
                proven.borrow_mut().insert(v.clone());
                Some(malloc_null_check_block(&v, value, &cu))
            }
            // Declaration-with-initializer form
            // (`double *tempRSIBuffer = malloc(...)`, STOCHRSI).
            Statement::VarDecl {
                name,
                init: Some(init),
                ..
            } if intermediates.contains(&name) && streaming::expr_allocates(&init) => {
                let cu = malloc_cleanup(&name);
                proven.borrow_mut().insert(name.clone());
                Some(malloc_null_check_block(&name, init, &cu))
            }
            // Any OTHER write to a pointer already proven non-NULL invalidates
            // the proof (`tempBuffer = someOtherBuffer;` re-points it). Below
            // both alloc arms, so an allocating write still injects and re-proves.
            Statement::Assign {
                target: Expr::Var(ref v),
                ..
            }
            | Statement::VarDecl { name: ref v, .. }
                if proven.borrow().contains(v) =>
            {
                proven.borrow_mut().remove(v);
                Some(s)
            }
            // The source's OWN NULL check for a pointer already proven
            // non-NULL — every composed input that allocates an intermediate
            // writes one today. The injected check carries the cascading
            // `free()` of everything allocated before it that the source's does
            // not, so the source's is redundant on every path reaching it and
            // renders as a second, unreachable copy of the same block. Keyed on
            // the proof, not on adjacency: an intervening comment or an
            // `x == NULL` spelling must not resurrect the duplicate.
            //
            // An `else` arm is required to be empty — dropping the `If` drops
            // the `else` with it, and that would be a silent loss rather than a
            // redundancy. No input has one.
            //
            // ORDER: must precede the non-leaf default at the bottom, which
            // would otherwise swallow every `If` before this arm is reached.
            Statement::If {
                ref condition,
                ref then_body,
                ref else_body,
                ..
            } if else_body.is_empty()
                && null_check_var(condition).is_some_and(|v| proven.borrow().contains(v))
                && returns_alloc_err(then_body) =>
            {
                None
            }
            // Close the subs opened so far and free the scratch arrays on every
            // early exit (Close(NULL) is a no-op, so one uniform cleanup text is
            // safe on every path). The region's own out-meta writes land on
            // `dummyBegIdx`/`dummyNBElement` (see `composed_open_expr_fn`), so an
            // INSUFFICIENT_HISTORY exit must ALSO zero the caller's real pair.
            Statement::Return { value: Some(Expr::Var(v)) } if matches!(v.as_str(), "SUCCESS" | "TA_SUCCESS") => {
                Some(Statement::Block {
                    body: vec![
                        Statement::Expr(Expr::Var("*outBegIdx = 0; *outNBElement = 0".into())),
                        Statement::Expr(Expr::Var(cleanup_owned.clone())),
                        Statement::Return { value: Some(Expr::Var("INSUFFICIENT_HISTORY".into())) },
                    ],
                })
            }
            Statement::Return { value } => Some(Statement::Block {
                body: vec![
                    Statement::Expr(Expr::Var(cleanup_owned.clone())),
                    Statement::Return { value },
                ],
            }),
            // Statements that cannot contain a nested body: the proof carries
            // straight across them.
            Statement::Assign { .. }
            | Statement::VarDecl { .. }
            | Statement::UnrollHint { .. }
            | Statement::Break
            | Statement::Continue
            | Statement::Expr(_)
            | Statement::CircBuf(_)
            | Statement::Comment(_) => Some(s),
            // Everything else has a body, and `rewrite_stmts` hands `fs` such a
            // statement only AFTER its children — so anything proven inside was
            // proven on a single path and must not outlive it. Blunt: it also
            // discards proofs established BEFORE the statement, which do
            // dominate it. That is the safe direction (a kept redundant block,
            // never a dropped live check), and writing it as the DEFAULT rather
            // than as a list of body-bearing variants is what keeps it safe
            // when a new `Statement` variant is added — an unknown statement
            // clears rather than silently letting a proof leak out of a branch.
            other => {
                proven.borrow_mut().clear();
                Some(other)
            }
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

// ---------------------------------------------------------------------------
// Dispatch emission (MA): a tagged handle over the callees' PUBLIC streams.
// ---------------------------------------------------------------------------

/// `TA_<CALLEE>` for an input-level callee name (`sma` -> `TA_SMA`).
fn callee_prefix(callee: &str) -> String {
    format!("TA_{}", callee.to_uppercase())
}

/// The identity condition with the caller's optional params redirected
/// through the handle (`optInTimePeriod == 1` -> `stream->optInTimePeriod == 1`).
fn dispatch_identity_cond_on_handle(
    func: &FuncDef,
    dp: &DispatchPlan,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) -> Option<String> {
    let idp = dp.identity.as_ref()?;
    let params: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let cond = streaming::rewrite_expr(&idp.condition, &|e| match e {
        Expr::Var(v) if params.contains(&v) => Expr::Var(format!("stream->{v}")),
        other => other,
    });
    Some(render_expression(&cond, registry, helpers, counter))
}

/// Which of the dispatch tier's three open entry points a body is being
/// emitted for.
///
/// The three differ in exactly four places — the signature, which pointers are
/// checked, what the identity path hands back, and which callee entry point
/// each arm delegates to. Everything else (the `TA_INDEX_MAX` bound, the
/// optional-param validation, the handle allocation, the arm switch and the
/// cleanup tail) is one text emitted once, so a fourth mode costs a variant
/// and four arms rather than a fourth copy of the body.
#[derive(Clone, Copy, PartialEq, Eq)]
enum DispatchOpen {
    /// `OpenInternal` (plus the public `Open` wrapper over it): warm the
    /// handle and hand back the last bar only.
    Scalar,
    /// `OpenAndFill`: public, anchored at bar 0, fills the caller's arrays.
    Fill,
    /// `OpenAndFillInternal`: the same fill anchored at the caller's `startIdx`
    /// and without the aliasing rejection — what a composed `Open` fuses into
    /// (issue #192). MA is the callee of 13 of the 18 shipped composed
    /// sub-calls, so without this variant the fusion would reach almost none
    /// of them.
    ///
    /// Dispatching to the arm's *public* `OpenAndFill` here would be wrong
    /// twice over: it has no `startIdx`, and it carries the aliasing guard the
    /// internal path deliberately drops.
    FillInternal,
}

impl DispatchOpen {
    /// Whether this mode writes the caller's output arrays over the whole
    /// history (and so carries the batch API's `outBegIdx`/`outNBElement`
    /// pair) rather than handing back one value per output.
    fn fills(self) -> bool {
        self != Self::Scalar
    }
}

/// One of the dispatch tier's open bodies (MA): dispatch to the selected arm's
/// matching entry point, with the identity path served in place; unsupported
/// arms (a callee with no stream) reject. Handle layout is the same in every
/// mode, so Update/Peek/Close are shared.
#[allow(clippy::too_many_lines, clippy::too_many_arguments)]
fn emit_dispatch_open(
    o: &mut String,
    func: &FuncDef,
    dp: &DispatchPlan,
    mode: DispatchOpen,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let n = uname(func);
    let inputs = streaming::input_array_names(func);
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let bar_args: String = inputs.join(", ");
    let case_of = |label: &str| render_c_switch_label(label, enums);

    if mode != DispatchOpen::Fill {
        let _ = writeln!(o, "/* Private function, not in public API. */");
    }
    let _ = writeln!(
        o,
        "{}\n{{",
        match mode {
            DispatchOpen::Scalar => open_internal_signature(func),
            DispatchOpen::Fill => open_and_fill_signature(func),
            DispatchOpen::FillInternal => open_and_fill_internal_signature(func),
        }
    );
    let _ = writeln!(o, "   struct TA_{n}_Stream *sp;");
    let _ = writeln!(o, "   TA_RetCode retCode;");
    let _ = writeln!(o, "\n   if( !stream ) return TA_BAD_PARAM;");
    let _ = writeln!(o, "   *stream = NULL;");
    o.push_str(index_pair_guards());
    o.push_str(&presence_guard(
        func,
        if mode.fills() { Frame::OpenAndFill } else { Frame::Open },
    ));
    if mode == DispatchOpen::Scalar {
        // The arms forward it, but an identity-only or all-rejecting dispatch
        // would leave it unread.
        let _ = writeln!(o, "   (void)startIdx;");
    }
    if mode == DispatchOpen::Fill {
        // Aliasing: fill writes the caller's arrays, so they must be distinct
        // from every input and from each other (the callee OpenAndFill also
        // guards, but the identity path below fills directly). The internal
        // variant deliberately carries no such guard — see [`DispatchOpen`].
        o.push_str(&dispatch_alias_guard(&inputs, &outputs));
    }
    o.push_str(&emit_opt_param_validation(func, "TA_BAD_PARAM", enums));
    if mode.fills() {
        // Ahead of every allocation: an arm's discarded scratch outputs are
        // sized `historyLen`, and malloc(0) may answer NULL.
        o.push_str(&dispatch_fill_history_guard(func));
    }
    let _ = writeln!(o, "\n   sp = (struct TA_{n}_Stream *)TA_Malloc( sizeof(*sp) );");
    let _ = writeln!(o, "   if( !sp ) return TA_ALLOC_ERR;");
    let _ = writeln!(o, "   memset( sp, 0, sizeof(*sp) );");
    for p in &func.optional_inputs {
        let _ = writeln!(o, "   sp->{0} = {0};", p.name);
    }
    if let Some(idp) = &dp.identity {
        // The batch checks the identity path BEFORE the dispatch, for every
        // arm value — mirror the order (min_history holds: the lookback is 0
        // on this path for every arm).
        let cond = render_expression(&idp.condition, registry, helpers, counter);
        let lookback_args: Vec<String> =
            func.optional_inputs.iter().map(|p| p.name.clone()).collect();
        let lb_call = format!("TA_{n}_Lookback( {} )", lookback_args.join(", "));
        let _ = writeln!(o, "\n   if( {cond} )\n   {{");
        // One anchor for every mode. batch( startIdx, .. ) begins at
        // max(startIdx, lookback), so the two variants that carry a startIdx
        // clamp to it — and then the history check has to be re-made against
        // the CLAMPED anchor, or an anchor past the history publishes a handle
        // whose count is negative (usize underflow in Rust). The public fill
        // has no startIdx parameter to clamp with.
        let _ = writeln!(o, "      int fillLb = {lb_call};");
        if mode != DispatchOpen::Fill {
            let _ = writeln!(o, "      if( startIdx > fillLb ) fillLb = startIdx;");
        }
        if mode.fills() {
            let _ = writeln!(
                o,
                "      if( historyLen < fillLb + 1 ) {{ *outBegIdx = 0; *outNBElement = 0; TA_Free( sp ); return TA_INSUFFICIENT_HISTORY; }}"
            );
        } else {
            let _ = writeln!(
                o,
                "      if( historyLen < fillLb + 1 ) {{ TA_Free( sp ); return TA_INSUFFICIENT_HISTORY; }}"
            );
        }
        if mode.fills() {
            let _ = writeln!(o, "      {{");
            let _ = writeln!(o, "         int fillIdx;");
            let _ = writeln!(o, "         *outBegIdx = fillLb;");
            let _ = writeln!(o, "         *outNBElement = historyLen - fillLb;");
            let _ = writeln!(o, "         for( fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ )");
            let _ = writeln!(o, "         {{");
            for (out, inp) in &idp.pairs {
                let _ = writeln!(o, "            {out}[fillIdx] = {inp}[fillLb + fillIdx];");
            }
            let _ = writeln!(o, "         }}");
            let _ = writeln!(o, "      }}");
        } else {
            for (out, inp) in &idp.pairs {
                let _ = writeln!(o, "      *{out} = {inp}[historyLen - 1];");
            }
        }
        if mode.fills() {
            emit_range_head_capture(o, "      ");
            // The identity arm hands its input straight back, and this path has
            // no stride variable to index the output with — seed from the same
            // bar the fill above wrote.
            for (out, inp) in &idp.pairs {
                let _ = writeln!(o, "      sp->cur_{out} = {inp}[historyLen - 1];");
            }
        } else {
            // Scalar has no out-param pair to copy, so the range is the anchor
            // resolved above — the same one the fills report.
            let _ = writeln!(o, "      sp->outRangeBegIdx = fillLb;");
            let _ = writeln!(o, "      sp->outRangeCount = historyLen - fillLb;");
            for (out, inp) in &idp.pairs {
                let _ = writeln!(o, "      sp->cur_{out} = {inp}[historyLen - 1];");
            }
        }
        let _ = writeln!(o, "      *stream = sp;");
        let _ = writeln!(o, "      return TA_SUCCESS;");
        let _ = writeln!(o, "   }}");
    }
    let _ = writeln!(o, "\n   retCode = TA_BAD_PARAM;");
    let _ = writeln!(o, "   switch( {} )", dp.param);
    let _ = writeln!(o, "   {{");
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let cp = callee_prefix(&arm.callee);
        let opt_str = arm.opt_args.iter().fold(String::new(), |mut s, e| {
            let _ = write!(s, "{}, ", render_expression(e, registry, helpers, counter));
            s
        });
        let arm_out_args = dispatch_arm_out_args(arm, &outputs, registry, !mode.fills());
        let scratch = arm_scratch(arm, registry);
        // Each mode delegates to the callee's matching entry point: the fills
        // hand the caller's arrays and out-meta straight down, and only the
        // startIdx-anchored modes forward a startIdx.
        let call = match mode {
            DispatchOpen::Scalar => format!(
                "{cp}_OpenInternal( &sub, {bar_args}, startIdx, historyLen, {opt_str}{arm_out_args} )"
            ),
            DispatchOpen::Fill => format!(
                "{cp}_OpenAndFill( &sub, {bar_args}, historyLen, {opt_str}outBegIdx, outNBElement, {arm_out_args} )"
            ),
            DispatchOpen::FillInternal => format!(
                "{cp}_OpenAndFillInternal( &sub, {bar_args}, startIdx, historyLen, {opt_str}outBegIdx, outNBElement, {arm_out_args} )"
            ),
        };
        let _ = writeln!(o, "   case {}:", case_of(&arm.label));
        let _ = writeln!(o, "      {{");
        let _ = writeln!(o, "         {cp}_Stream *sub = NULL;");
        emit_open_arm_scratch(o, scratch.as_ref(), mode.fills());
        let _ = writeln!(o, "         retCode = {call};");
        if let (Some((_, name)), true) = (&scratch, mode.fills()) {
            let _ = writeln!(o, "         TA_Free( {name} );");
        }
        let _ = writeln!(o, "         sp->sub = sub;");
        if !mode.fills() {
            // Read the resolved range here, where `sub` still has its own type:
            // `sp->sub` is untyped by design. Guarded, because a failed arm
            // leaves it NULL and the bail below has not run yet.
            let _ = writeln!(o, "         if( retCode == TA_SUCCESS )");
            let _ = writeln!(
                o,
                "            {cp}_OutRange( sub, &sp->outRangeBegIdx, &sp->outRangeCount );"
            );
        }
        let _ = writeln!(o, "      }}");
        let _ = writeln!(o, "      break;");
    }
    // Unsupported arms reject at open — a documented capability limitation
    // (the callee has no stream yet). They regenerate as supported arms the
    // moment the callee's YAML gains the stream flag.
    for arm in dp.arms.iter().filter(|a| !a.supported) {
        let _ = writeln!(
            o,
            "   case {}: /* no {} stream */",
            case_of(&arm.label),
            if arm.callee.is_empty() { "delegation" } else { &arm.callee }
        );
    }
    let _ = writeln!(o, "   default:");
    let _ = writeln!(o, "      retCode = TA_BAD_PARAM;");
    let _ = writeln!(o, "      break;");
    let _ = writeln!(o, "   }}");
    let _ = writeln!(o, "\n   if( retCode != TA_SUCCESS )");
    let _ = writeln!(o, "   {{");
    let _ = writeln!(o, "      TA_Free( sp );");
    let _ = writeln!(o, "      return retCode;");
    let _ = writeln!(o, "   }}");
    if mode.fills() {
        emit_range_head_capture(o, "   ");
        for out in &func.outputs {
            let name = &out.name;
            let _ = writeln!(o, "   sp->cur_{name} = {name}[*outNBElement - 1];");
        }
    } else {
        // The range came back in the arm, where the handle was still typed. The
        // value needs no read-back: the scalar open just wrote it into the
        // caller's out-pointer.
        for out in &func.outputs {
            let name = &out.name;
            let _ = writeln!(o, "   sp->cur_{name} = *{name};");
        }
    }
    let _ = writeln!(o, "   *stream = sp;");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

/// State struct for a dispatch tier: the optional params plus one untyped sub
/// handle, whose concrete type the discriminator param names.
fn emit_dispatch_struct(o: &mut String, func: &FuncDef, dp: &DispatchPlan) {
    let mut lines = handle_head_lines(func);
    lines.push(StructLine::Comment(format!(
        "/* Sub-stream handle, tagged by {}; NULL on the identity path. */",
        dp.param
    )));
    lines.push(StructLine::other("void *", "sub"));
    render_state_struct(o, func, lines, &BTreeSet::new());
}

/// Per-arm dispatch bodies for Update/Peek/Close, plus the shared open
/// switch. All labels render through the batch's own switch-label mapping so
/// the arms read exactly like the batch dispatch they mirror.
#[allow(clippy::too_many_lines)]
fn emit_dispatch(
    o: &mut String,
    func: &FuncDef,
    dp: &DispatchPlan,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let inputs = streaming::input_array_names(func);
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let bar_args: String = inputs.join(", ");
    let case_of = |label: &str| render_c_switch_label(label, enums);

    // --- state struct -------------------------------------------------------
    emit_dispatch_struct(o, func, dp);

    // --- Open ----------------------------------------------------------------
    // One body emitter, three modes. `Open` itself is the public one-liner over
    // `OpenInternal` and is emitted next to the body it wraps; the two fill
    // modes are their own public surface.
    for mode in [DispatchOpen::Scalar, DispatchOpen::Fill, DispatchOpen::FillInternal] {
        emit_dispatch_open(o, func, dp, mode, enums, registry, helpers, counter);
        if mode == DispatchOpen::Scalar {
            emit_open_wrapper(o, func);
        }
    }

    // --- Update / Peek ---------------------------------------------------------
    let identity_handle_cond =
        dispatch_identity_cond_on_handle(func, dp, registry, helpers, counter);
    for verb in ["Update", "Peek"] {
        let sig = if verb == "Update" {
            update_signature(func)
        } else {
            peek_signature(func)
        };
        let const_qual = if verb == "Peek" { "const " } else { "" };
        emit_scratch_helpers(o, func, dp, registry, verb);
        let _ = writeln!(o, "{sig}\n{{");
        // Update returns through one exit so the produced-bar count advances
        // once, for the identity path and every arm alike; Peek commits
        // nothing and keeps returning the arm's answer directly.
        if verb == "Update" {
            let _ = writeln!(o, "   TA_RetCode retCode;\n");
        }
        // The bar is checked here rather than left to the sub-stream's own
        // Update/Peek: the identity arm below never reaches a sub-stream at all,
        // it copies the bar straight to the output.
        o.push_str(&step_prologue(func, Frame::Step, verb == "Update"));
        if let (Some(cond), Some(idp)) = (&identity_handle_cond, &dp.identity) {
            let _ = writeln!(o, "   if( {cond} )\n   {{");
            for (out, inp) in &idp.pairs {
                let _ = writeln!(o, "      *{out} = {inp};");
            }
            if verb == "Update" {
                emit_cur_retain(o, "      ", "stream", func);
                emit_range_head_advance(o, "      ", "stream");
            }
            let _ = writeln!(o, "      return TA_SUCCESS;");
            let _ = writeln!(o, "   }}");
        }
        let _ = writeln!(o, "   switch( stream->{} )", dp.param);
        let _ = writeln!(o, "   {{");
        for arm in dp.arms.iter().filter(|a| a.supported) {
            let cp = callee_prefix(&arm.callee);
            let (target, arm_out_args) = scratch_arm_target(func, arm, verb, &outputs, registry);
            let _ = writeln!(o, "   case {}:", case_of(&arm.label));
            let keep = if verb == "Update" { "retCode =" } else { "return" };
            let _ = writeln!(o, "      {keep} {target}( ({const_qual}{cp}_Stream *)stream->sub, {bar_args}, {arm_out_args} );");
            if verb == "Update" {
                let _ = writeln!(o, "      break;");
            }
        }
        let _ = writeln!(o, "   default:");
        let _ = writeln!(o, "      /* Unreachable: Open rejects arms without a sub-stream. */");
        let _ = writeln!(
            o,
            "      return TA_INTERNAL_ERROR({});",
            crate::internal_error_ids::site(&format!("dispatch.{verb}"))
        );
        let _ = writeln!(o, "   }}");
        if verb == "Update" {
            let _ = writeln!(o, "   if( retCode != TA_SUCCESS ) return retCode;");
            emit_cur_retain(o, "   ", "stream", func);
            emit_range_head_advance(o, "   ", "stream");
            let _ = writeln!(o, "   return TA_SUCCESS;");
        }
        let _ = writeln!(o, "}}\n");
    }

    if registry.in_tape_set(&func.name.to_lowercase()) {
        emit_dispatch_tape(o, func, dp, identity_handle_cond.as_deref(), &outputs, enums, registry);
    }

    // --- Close -----------------------------------------------------------------
    let _ = writeln!(o, "{}\n{{", close_signature(func));
    let _ = writeln!(o, "   if( !stream ) return TA_SUCCESS;");
    let _ = writeln!(o, "   switch( stream->{} )", dp.param);
    let _ = writeln!(o, "   {{");
    for arm in dp.arms.iter().filter(|a| a.supported) {
        let cp = callee_prefix(&arm.callee);
        let _ = writeln!(o, "   case {}:", case_of(&arm.label));
        let _ = writeln!(
            o,
            "      {cp}_Close( ({cp}_Stream *)stream->sub );"
        );
        let _ = writeln!(o, "      break;");
    }
    let _ = writeln!(o, "   default:");
    let _ = writeln!(o, "      break; /* identity-only or rejected arm: no sub-stream */");
    let _ = writeln!(o, "   }}");
    let _ = writeln!(o, "   TA_Free( stream );");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

/// Declare an opener arm's scratch; where the arm fills, allocate `historyLen`
/// elements for it, releasing the handle if that fails.
fn emit_open_arm_scratch(o: &mut String, scratch: Option<&(&str, String)>, fills: bool) {
    let Some((ty, name)) = scratch else { return };
    if fills {
        let _ = writeln!(o, "         {ty} *{name};\n");
        let _ = writeln!(o, "         {name} = ({ty} *)TA_Malloc( historyLen * sizeof({ty}) );");
        let _ = writeln!(o, "         if( !{name} )\n         {{");
        let _ = writeln!(o, "            TA_Free( sp );\n            return TA_ALLOC_ERR;\n         }}");
    } else {
        let _ = writeln!(o, "         {ty} {name};\n");
    }
}

/// The callee and output arguments of one scalar-sink dispatch arm: the callee
/// itself, or, where the arm discards an output, its [`emit_scratch_helpers`]
/// frame, which takes the dispatcher's own outputs.
fn scratch_arm_target(
    func: &FuncDef,
    arm: &streaming::DispatchArm,
    verb: &str,
    outputs: &[String],
    registry: &Registry,
) -> (String, String) {
    let cp = callee_prefix(&arm.callee);
    if arm_scratch(arm, registry).is_some() {
        (format!("TA_{}_{verb}_{}", uname(func), arm.callee.to_uppercase()), outputs.join(", "))
    } else {
        (format!("{cp}_{verb}"), dispatch_arm_out_args(arm, outputs, registry, true))
    }
}

/// One frame per arm that discards an output, holding the scratch local the
/// callee writes it to. That local's address escapes, so in the dispatcher's own
/// frame it would put a stack-protector canary on every call, whichever arm runs;
/// keep the helper out of line.
fn emit_scratch_helpers(o: &mut String, func: &FuncDef, dp: &DispatchPlan, registry: &Registry, verb: &str) {
    let outputs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let bars = bar_params_sig(func);
    let outs = out_params_sig(func);
    let bar_args = streaming::input_array_names(func).join(", ");
    let tape = verb.ends_with("Tape");
    let cq = if verb.starts_with("Peek") { "const " } else { "" };
    for arm in dp.arms.iter().filter(|a| a.supported && !a.callee.is_empty()) {
        let Some((ty, name)) = arm_scratch(arm, registry) else { continue };
        let cp = callee_prefix(&arm.callee);
        let (helper, _) = scratch_arm_target(func, arm, verb, &outputs, registry);
        let args = dispatch_arm_out_args(arm, &outputs, registry, true);
        let (ret, handle, tp, ta, kw) = if tape {
            ("void", format!("{cq}struct {cp}_Stream *sub"), format!("{TAPE_PARAMS}, "), "tape, tapeBase, tapeMask, ", "")
        } else {
            ("TA_RetCode", format!("{cq}{cp}_Stream *sub"), String::new(), "", "return ")
        };
        let _ = writeln!(
            o,
            "static TA_NOINLINE {ret} {helper}( {handle}, {tp}{bars}{outs} )\n{{\n   {ty} {name};\n\n   {kw}{cp}_{verb}( sub, {ta}{bar_args}, {args} );\n}}\n"
        );
    }
}

/// A dispatcher's tape entries (#445): route each to the arm's own, and answer
/// the identity path here, which is why the arms' tape frames drop theirs.
fn emit_dispatch_tape(
    o: &mut String,
    func: &FuncDef,
    dp: &DispatchPlan,
    identity_cond: Option<&str>,
    outputs: &[String],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
) {
    let n = uname(func);
    let bars = bar_params_sig(func);
    let outs = out_params_sig(func);
    let bar_args = streaming::input_array_names(func).join(", ");
    let case_of = |label: &str| render_c_switch_label(label, enums);
    let arms: Vec<_> = dp.arms.iter().filter(|a| a.supported && !a.callee.is_empty()).collect();
    let identity = |o: &mut String, tail: &str| {
        if let (Some(cond), Some(idp)) = (identity_cond, &dp.identity) {
            let _ = writeln!(o, "   if( {cond} )\n   {{");
            for (out, inp) in &idp.pairs {
                let _ = writeln!(o, "      *{out} = {inp};");
            }
            if !tail.is_empty() {
                let _ = writeln!(o, "{tail}");
            }
            let _ = writeln!(o, "   }}");
        }
    };

    // --- StepTape -------------------------------------------------------------
    emit_scratch_helpers(o, func, dp, registry, "StepTape");
    let _ = writeln!(
        o,
        "/* Private function, not in public API. */\nvoid TA_{n}_StepTape( struct TA_{n}_Stream *stream, {TAPE_PARAMS}, {bars}{outs} )\n{{"
    );
    let mut retain = String::new();
    emit_cur_retain(&mut retain, "   ", "stream", func);
    emit_range_head_advance(&mut retain, "   ", "stream");
    let mut early = String::new();
    emit_cur_retain(&mut early, "      ", "stream", func);
    emit_range_head_advance(&mut early, "      ", "stream");
    let _ = write!(early, "      return;");
    identity(o, &early);
    let _ = writeln!(o, "   switch( stream->{} )\n   {{", dp.param);
    for arm in &arms {
        let cp = callee_prefix(&arm.callee);
        let _ = writeln!(o, "   case {}:", case_of(&arm.label));
        let (target, arm_out_args) = scratch_arm_target(func, arm, "StepTape", outputs, registry);
        let _ = writeln!(
            o,
            "      {target}( (struct {cp}_Stream *)stream->sub, tape, tapeBase, tapeMask, {bar_args}, {arm_out_args} );"
        );
        let _ = writeln!(o, "      break;");
    }
    let _ = writeln!(o, "   default:\n      /* Unreachable: Open rejects arms without a sub-stream. */\n      break;\n   }}");
    o.push_str(&retain);
    let _ = writeln!(o, "}}\n");

    // --- PeekTape -------------------------------------------------------------
    emit_scratch_helpers(o, func, dp, registry, "PeekTape");
    let _ = writeln!(
        o,
        "/* Private function, not in public API. */\nvoid TA_{n}_PeekTape( const struct TA_{n}_Stream *stream, {TAPE_PARAMS}, {bars}{outs} )\n{{"
    );
    identity(o, "      return;");
    let _ = writeln!(o, "   switch( stream->{} )\n   {{", dp.param);
    for arm in &arms {
        let cp = callee_prefix(&arm.callee);
        let _ = writeln!(o, "   case {}:", case_of(&arm.label));
        let (target, arm_out_args) = scratch_arm_target(func, arm, "PeekTape", outputs, registry);
        let _ = writeln!(
            o,
            "      {target}( (const struct {cp}_Stream *)stream->sub, tape, tapeBase, tapeMask, {bar_args}, {arm_out_args} );"
        );
        let _ = writeln!(o, "      break;");
    }
    let _ = writeln!(o, "   default:\n      break;\n   }}\n}}\n");

    // --- TapeEvent ------------------------------------------------------------
    if registry.tape_event(&func.name.to_lowercase()) {
        let _ = writeln!(
            o,
            "/* Private function, not in public API. */\nTA_COLD int TA_{n}_TapeEvent( struct TA_{n}_Stream *stream, {TAPE_PARAMS} )\n{{"
        );
        if let Some(cond) = identity_cond {
            let _ = writeln!(o, "   if( {cond} ) return INT_MAX;");
        }
        let _ = writeln!(o, "   switch( stream->{} )\n   {{", dp.param);
        for arm in arms.iter().filter(|a| registry.tape_event(&a.callee)) {
            let cp = callee_prefix(&arm.callee);
            let _ = writeln!(o, "   case {}:", case_of(&arm.label));
            let _ = writeln!(o, "      return {cp}_TapeEvent( (struct {cp}_Stream *)stream->sub, tape, tapeBase, tapeMask );");
        }
        let _ = writeln!(o, "   default:\n      return INT_MAX;\n   }}\n}}\n");
    }

    // --- TapeDetach -----------------------------------------------------------
    let _ = writeln!(
        o,
        "/* Private function, not in public API. */\nint TA_{n}_TapeDetach( struct TA_{n}_Stream *stream )\n{{"
    );
    if let Some(cond) = identity_cond {
        let _ = writeln!(o, "   if( {cond} ) return 0;");
    }
    let _ = writeln!(o, "   switch( stream->{} )\n   {{", dp.param);
    for arm in &arms {
        let cp = callee_prefix(&arm.callee);
        let _ = writeln!(o, "   case {}:", case_of(&arm.label));
        let _ = writeln!(o, "      return {cp}_TapeDetach( (struct {cp}_Stream *)stream->sub );");
    }
    let _ = writeln!(o, "   default:\n      return 0;\n   }}\n}}\n");
}

// ---------------------------------------------------------------------------
// Dual-mode emission (DI/DM class): two param-selected inline steady loops
// sharing one handle. See streaming::DualModePlan.
// ---------------------------------------------------------------------------

/// Render the arm predicate (`optInTimePeriod <= 1`) either bare (Open, where
/// the param is a local) or handle-qualified (`sp->optInTimePeriod <= 1`, for
/// the Step which re-selects the mode from the immutable stored param).
fn render_dual_pred(
    pred: &Expr,
    on_handle: bool,
    func: &FuncDef,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) -> String {
    let params: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let e = if on_handle {
        streaming::rewrite_expr(pred, &|x| match x {
            Expr::Var(v) if params.contains(&v) => Expr::Var(format!("sp->{v}")),
            other => other,
        })
    } else {
        pred.clone()
    };
    render_expression(&e, registry, helpers, counter)
}

/// The dual-mode state struct: optional params (incl. the discriminator param),
/// the TYPE-CHECKED UNION of both modes' SCALAR state (a name shared by the two
/// modes — DI/DM's `prevHigh`/`prevLow`, TRIMA's `numerator` — is one field;
/// mode-B-only fields sit zeroed under mode A), then the UNION of both modes'
/// NON-SCALAR state (rings/windows/circs/extrema/feedback/lags): mode-A fields
/// first, then mode-B-only fields (HMA: the general arm's half-period ring and
/// d-CIRCBUF). The mode is fixed at Open and re-derived from the immutable
/// discriminator param each step (the Dispatch precedent — no `mode` tag), so
/// each arm touches only its own fields; Open's memset leaves the inactive
/// mode's buffer pointers NULL (Release/Peek guard on them).
fn emit_dual_state_struct(o: &mut String, func: &FuncDef, dmp: &streaming::DualModePlan) {
    let (ma, mb) = (&dmp.mode_a, &dmp.mode_b);
    let stepped: std::collections::BTreeSet<String> = streaming::assigned_per_bar(ma)
        .into_iter()
        .chain(streaming::assigned_per_bar(mb))
        .collect();
    let mut lines = handle_head_lines(func);
    if periodic::rare_mode(dmp, &CNames).is_some() {
        insert_rare_event(func, &mut lines);
    }
    lines.extend(private_extra_lines(func));
    let union = |a: Vec<(String, VarType)>, b: Vec<(String, VarType)>, what: &str| {
        let mut seen: std::collections::BTreeMap<String, VarType> = std::collections::BTreeMap::new();
        let mut order: Vec<(String, VarType)> = Vec::new();
        for (name, ty) in a.into_iter().chain(b) {
            if let Some(prev) = seen.get(&name) {
                assert!(
                    *prev == ty,
                    "{}: dual-mode {what} `{name}` has conflicting types across modes",
                    func.name
                );
            } else {
                seen.insert(name.clone(), ty.clone());
                order.push((name, ty));
            }
        }
        order
    };
    for (name, ty) in union(ma.state.clone(), mb.state.clone(), "state") {
        let per_bar = stepped.contains(&name);
        lines.push(StructLine::typed(&ty, &name, per_bar));
    }
    let nonscalar = union(
        nonscalar_struct_fields(func, ma),
        nonscalar_struct_fields(func, mb),
        "non-scalar field",
    );
    for (name, ty) in nonscalar {
        lines.push(StructLine::typed(&ty, &name, true));
    }
    render_state_struct(o, func, lines, &handle_layout::lead_fields(func, &[ma, mb]));
}

/// Union of both modes' circs (mode-A order first, dedup by id). A shared id
/// must expose identical storages — they name struct fields, hoisted Open
/// locals, release frees and Peek mirrors that both arms address.
fn dual_union_circs(func: &FuncDef, ma: &StreamModel, mb: &StreamModel) -> Vec<CircState> {
    let mut v: Vec<CircState> = ma.circs().to_vec();
    for c in mb.circs() {
        if let Some(prev) = v.iter().find(|p| p.id == c.id) {
            assert!(
                circ_storages(prev) == circ_storages(c),
                "{}: dual-mode circ `{}` differs across modes",
                func.name,
                c.id
            );
        } else {
            v.push(c.clone());
        }
    }
    v
}

/// Remove top-level `VarDecl`s whose variable is never READ in `body`, together
/// with the top-level assignments that only ever wrote it.
///
/// Used only for the dual-mode Open arms: each arm is `shared prologue ++ its
/// own arm body`, and the prologue both declares and INITIALIZES the union of
/// both modes' function-top scalars. Dropping only the unreferenced decls
/// leaves the ones the shared prologue assigns — HMA's degenerate arm
/// (`optInTimePeriod` 2 or 3) inherits `halfPeriod = optInTimePeriod / 2` from
/// the prologue and then never reads it, because at that period the formula
/// collapses and the half-period WMA disappears. That is a
/// `-Wunused-but-set-variable` in the consumer's build, so a write alone must
/// not count as a use.
///
/// Behavior-preserving because the three conditions are checked together: the
/// variable is never read anywhere in the arm, every assignment to it sits at
/// the top level (nothing conditional or looped is removed), and every such
/// right-hand side is call-free, so evaluating it can be observed only through
/// the variable being dropped.
fn drop_unused_decls(body: Vec<Statement>) -> Vec<Statement> {
    // A plain `x = <expr>` writes x; it does not read it. Every other mention
    // — a compound assign, an index, a deref, any rvalue — is a read.
    let mut read: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    let note_reads = |e: &Expr, out: &mut std::collections::BTreeSet<String>| {
        streaming::walk_expr(e, &mut |x| {
            if let Expr::Var(v) = x {
                out.insert(v.clone());
            }
        });
    };
    for s in &body {
        match s {
            Statement::Assign { target, value, compound } => {
                note_reads(value, &mut read);
                if *compound || !matches!(target, Expr::Var(_)) {
                    note_reads(target, &mut read);
                }
            }
            other => streaming::walk_stmt_exprs(other, &mut |e| note_reads(e, &mut read)),
        }
        // `walk_stmt_exprs` does not descend into CircBuf, but CIRCBUF_INIT's
        // size IS an expression and reading it is a real use — HMA's general
        // arm sizes its de-lag ring with `ringSize`, which is otherwise only
        // ever assigned. Missing this drops a live declaration.
        collect_circbuf_size_reads(s, &mut |e| note_reads(e, &mut read));
    }

    // Only names the arm writes exclusively from the top level, with a
    // call-free RHS, are eligible; anything assigned deeper stays untouched.
    let mut nested_assigned: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    for s in &body {
        if matches!(s, Statement::Assign { .. }) {
            continue;
        }
        collect_assigned_targets(s, &mut nested_assigned);
    }

    let impure = |e: &Expr| {
        let mut found = false;
        streaming::walk_expr(e, &mut |x| {
            if matches!(x, Expr::FuncCall(..)) {
                found = true;
            }
        });
        found
    };

    let droppable = |name: &String, body: &[Statement]| {
        if read.contains(name) || nested_assigned.contains(name) {
            return false;
        }
        body.iter().all(|s| match s {
            Statement::Assign { target, value, compound } => {
                !matches!(target, Expr::Var(v) if v == name) || (!*compound && !impure(value))
            }
            _ => true,
        })
    };

    let dead: std::collections::BTreeSet<String> = body
        .iter()
        .filter_map(|s| match s {
            Statement::VarDecl { name, .. } if droppable(name, &body) => Some(name.clone()),
            _ => None,
        })
        .collect();

    body.into_iter()
        .filter(|s| match s {
            Statement::VarDecl { name, .. } => !dead.contains(name),
            Statement::Assign { target: Expr::Var(v), .. } => !dead.contains(v),
            _ => true,
        })
        .collect()
}

/// Visit the `size` expression of every `CIRCBUF_INIT` reachable from `s`.
/// [`streaming::walk_stmt_exprs`] treats `Statement::CircBuf` as opaque, so this
/// is the one expression a use-analysis over it would otherwise miss.
fn collect_circbuf_size_reads(s: &Statement, f: &mut dyn FnMut(&Expr)) {
    match s {
        Statement::CircBuf(crate::ir::CircBuf::Init { size, .. }) => f(size),
        Statement::CircBuf(_) | Statement::VarDecl { .. } | Statement::Assign { .. }
        | Statement::Comment(_) | Statement::UnrollHint { .. } | Statement::Break
        | Statement::Continue | Statement::Return { .. } | Statement::Expr(_) => {}
        Statement::While { body, .. } | Statement::DoWhile { body, .. }
        | Statement::For { body, .. } | Statement::Block { body } => {
            for st in body {
                collect_circbuf_size_reads(st, f);
            }
        }
        Statement::If { then_body, else_body, .. } => {
            for st in then_body.iter().chain(else_body) {
                collect_circbuf_size_reads(st, f);
            }
        }
        Statement::Switch { cases, default, .. } => {
            for st in cases.iter().flat_map(|(_, b)| b).chain(default) {
                collect_circbuf_size_reads(st, f);
            }
        }
        Statement::ForC { init, update, body, .. } => {
            collect_circbuf_size_reads(init, f);
            collect_circbuf_size_reads(update, f);
            for st in body {
                collect_circbuf_size_reads(st, f);
            }
        }
    }
}

/// Every variable a statement assigns to, at any depth.
fn collect_assigned_targets(s: &Statement, out: &mut std::collections::BTreeSet<String>) {
    match s {
        Statement::Assign { target: Expr::Var(v), .. } => {
            out.insert(v.clone());
        }
        Statement::Assign { .. } | Statement::VarDecl { .. } | Statement::CircBuf(_)
        | Statement::Comment(_) | Statement::UnrollHint { .. } | Statement::Break
        | Statement::Continue | Statement::Return { .. } | Statement::Expr(_) => {}
        Statement::While { body, .. } | Statement::DoWhile { body, .. }
        | Statement::For { body, .. } | Statement::Block { body } => {
            for st in body {
                collect_assigned_targets(st, out);
            }
        }
        Statement::If { then_body, else_body, .. } => {
            for st in then_body.iter().chain(else_body) {
                collect_assigned_targets(st, out);
            }
        }
        Statement::Switch { cases, default, .. } => {
            for st in cases.iter().flat_map(|(_, b)| b).chain(default) {
                collect_assigned_targets(st, out);
            }
        }
        Statement::ForC { init, update, body, .. } => {
            collect_assigned_targets(init, out);
            collect_assigned_targets(update, out);
            for st in body {
                collect_assigned_targets(st, out);
            }
        }
    }
}

/// Emit the full dual-mode stream section: one union struct, one predicate-
/// branching StepImpl, one predicate-branching OpenInternal (+ public Open
/// wrapper), and Update/Peek/Close reused from the loop tier.
#[allow(clippy::too_many_arguments)]
fn emit_dual_mode(
    o: &mut String,
    func: &FuncDef,
    dmp: &streaming::DualModePlan,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) -> bool {
    let n = uname(func);
    let ma = &dmp.mode_a;
    let mb = &dmp.mode_b;
    let union_circs = dual_union_circs(func, ma, mb);

    // --- state struct -------------------------------------------------------
    let rare = periodic::rare_mode(dmp, &CNames);
    emit_dual_state_struct(o, func, dmp);
    // ReleaseImpl (frees the union of both modes' buffers) for a
    // buffer-carrying dual mode (TRIMA rings, HMA rings + circ); inert for a
    // scalar mode (DI/DM). Emitted before Open, whose malloc-failure paths
    // call it.
    emit_release_dual(o, func, ma, mb);

    // --- Step: one function, mode selected from the stored param ------------
    let bars = bar_params_sig(func);
    let outs = out_params_sig(func);
    let _ = writeln!(
        o,
        "/* Private function, not in public API. */\nstatic void TA_{n}_StepImpl( struct TA_{n}_Stream *sp, {bars}{outs} )\n{{"
    );
    if rare.is_some() {
        let (mut decls, mut body) = (String::new(), String::new());
        emit_step_inner(&mut decls, &mut body, mb, enums, registry, helpers, counter, 3, StepFrame::Commit, None, EventFrame::Whole);
        o.push_str(&decls);
        if !decls.is_empty() {
            let _ = writeln!(o);
        }
        o.push_str(&body);
    } else {
        emit_dual_frame_body(o, func, dmp, enums, registry, helpers, counter, StepFrame::Commit, None);
    }
    let _ = writeln!(o, "}}\n");

    // --- OpenImpl: shared head, then a predicate branch per mode ------------
    // Each mode transcribes the SHARED PROLOGUE, then its own arm body, then the
    // SHARED EPILOGUE (empty for the early-return form; the out-meta + return tail
    // for the if/else form). The prologue computes the mode-appropriate lookback/
    // clamp, so min-history is per-mode correct by construction. The shared
    // prologue declares the UNION of both modes' function-top locals, so a per-arm
    // dead-decl drop is applied: a mode that never touches the other mode's
    // accumulators or warm-up counter would otherwise emit -Wunused-variable.
    let compose = |arm_body: &[Statement]| -> Vec<Statement> {
        let mut v = dmp.prologue.to_vec();
        v.extend_from_slice(arm_body);
        v.extend_from_slice(dmp.epilogue);
        drop_unused_decls(v)
    };
    let pred_bare = render_dual_pred(&dmp.predicate, false, func, registry, helpers, counter);
    let body_a = compose(ma.body);
    let body_b = compose(mb.body);
    let mut arms = String::new();
    let _ = writeln!(arms, "\n   if( {pred_bare} )\n   {{");
    emit_open_arm(&mut arms, func, ma, &body_a, enums, registry, helpers, counter);
    let _ = writeln!(arms, "   }}\n   else\n   {{");
    emit_open_arm(&mut arms, func, mb, &body_b, enums, registry, helpers, counter);
    let _ = writeln!(arms, "   }}");
    // The head takes the UNION circ hoist: a mode-B-only CIRCBUF's locals (HMA's
    // dRing) are declared once at function scope and only the owning arm touches
    // them. Its identity fast path leaves the whole union memset, including the
    // buffers only the general arm dereferences; what keeps that arm from running
    // is the step's guard, hoisted above the mode predicate.
    let open_at = o.len();
    emit_open_head(o, func, ma, &union_circs, registry, helpers, counter, enums, &arms);
    o.push_str(&arms);
    if let Some(rare) = &rare {
        open_next_event(o, open_at, rare, registry, helpers, counter);
    }
    // Both arms return; keep the compiler happy about the fall-through.
    let _ = writeln!(
        o,
        "\n   return TA_INTERNAL_ERROR({});\n}}\n",
        crate::internal_error_ids::site("dualmode")
    );
    emit_open_internal_wrapper(o, func, false);
    emit_open_wrapper(o, func);
    emit_open_and_fill_wrapper(o, func);
    emit_open_and_fill_internal_wrapper(o, func);

    // --- Update / Peek / Close (mode-fixed handle; Close releases the union of
    // both modes' buffers) ---------------------------------------------------
    if let Some(rare) = &rare {
        emit_update_rare(o, func, rare, ma, &ma.temps, enums, registry, helpers, counter);
        emit_update_hot(o, func);
    } else {
        emit_update(o, func, false);
    }
    {
        let mut body = String::new();
        emit_dual_frame_body(&mut body, func, dmp, enums, registry, helpers, counter, StepFrame::Peek, None);
        emit_peek(o, func, "", &body, false);
    }
    emit_close_from(o, func, ma.needs_release() || mb.needs_release());
    rare.is_some()
}

/// A dual-mode frame's statements: the identity short-circuit, then one arm per
/// mode. Every declaration it needs lives inside an arm's own block, so unlike
/// the single-model frame this emits statements only — which is what lets
/// [`emit_peek`] drop it in below the argument guards.
#[allow(clippy::too_many_arguments)]
fn emit_dual_frame_body(
    o: &mut String,
    func: &FuncDef,
    dmp: &streaming::DualModePlan,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    frame: StepFrame,
    tape: Option<&streaming::TapeNames>,
) {
    let (ma, mb) = (&dmp.mode_a, &dmp.mode_b);
    // Identity (HMA period 1) short-circuits ahead of the predicate, as it does
    // in the batch and in Open: it is a property of the function, not of a mode.
    // A tape frame's dispatcher owns it instead.
    if tape.is_none() {
        emit_identity_step_branch(o, ma, enums, registry, helpers, counter, 3, frame);
    }
    let pred_h = render_dual_pred(&dmp.predicate, true, func, registry, helpers, counter);
    let _ = writeln!(o, "   if( {pred_h} )\n   {{");
    for (arm, model) in [(0, ma), (1, mb)] {
        if arm == 1 {
            let _ = writeln!(o, "   }}\n   else\n   {{");
        }
        let (mut decls, mut body) = (String::new(), String::new());
        emit_step_inner(&mut decls, &mut body, model, enums, registry, helpers, counter, 6, frame, tape, EventFrame::Whole);
        o.push_str(&decls);
        if !decls.is_empty() {
            let _ = writeln!(o);
        }
        o.push_str(&body);
    }
    let _ = writeln!(o, "   }}");
}

/// The range of bars the handle has an output for, on every tier's struct
/// (issue #241) — the two members `TA_<N>_OutRange` and `TA_<N>_Advance` read.
///
/// Two ints rather than one: `begIdx` is what the opener resolved
/// (`max(startIdx, lookback)`), and neither `startIdx` nor the lookback is
/// otherwise on the handle, so there is nothing to derive it from at accessor
/// time.
fn range_head_lines(func: &FuncDef) -> Vec<StructLine> {
    let mut lines = vec![StructLine::Comment(format!(
        "/* The bars this handle has an output for (see TA_{}_OutRange). */",
        uname(func)
    ))];
    for name in RANGE_HEAD_FIELDS {
        lines.push(StructLine::typed(&VarType::Integer, name, false));
    }
    lines
}

/// The `cur_<output>` fields: the value(s) at the last bar the stream counted,
/// which `TA_<N>_Value` hands back without recomputing. One per output, on
/// every tier, emitted beside the range head so the two accessors' storage
/// cannot come apart tier by tier.
///
/// Distinct from `lastOut_<output>` even where both exist (DX): `lastOut_` is
/// the PREVIOUS bar's output, read by the body while computing this one, and
/// it is emitted only for the outputs a body actually reads back.
fn cur_lines(func: &FuncDef) -> Vec<StructLine> {
    let mut lines = vec![StructLine::Comment(format!(
        "/* The value(s) at the last bar the stream counted (see TA_{}_Value). */",
        uname(func)
    ))];
    for out in &func.outputs {
        let ty = if out_c_type(func, &out.name) == "int" { VarType::Integer } else { VarType::Real };
        lines.push(StructLine::typed(&ty, &format!("cur_{}", out.name), true));
    }
    lines
}

/// Range head, `cur_` values and optional params: the fields every tier's
/// handle opens with.
fn handle_head_lines(func: &FuncDef) -> Vec<StructLine> {
    let mut lines = range_head_lines(func);
    lines.extend(cur_lines(func));
    for p in &func.optional_inputs {
        let class = if p.param_type == ParamType::Real { FieldClass::Constant } else { FieldClass::Other };
        lines.push(StructLine::Field {
            name: p.name.clone(),
            decl: format!("{} {}", opt_param_c_type(&p.param_type), p.name),
            class,
        });
    }
    lines
}

fn private_extra_lines(func: &FuncDef) -> Vec<StructLine> {
    func.private_extra_params
        .iter()
        .map(|(name, c_type)| {
            let class = if c_type == "double" { FieldClass::Constant } else { FieldClass::Other };
            StructLine::Field { name: name.clone(), decl: format!("{c_type} {name}"), class }
        })
        .collect()
}

/// One line of a C stream handle's declaration, classed for the separation
/// rule in [`render_state_struct`].
enum StructLine {
    Comment(String),
    Field { name: String, decl: String, class: FieldClass },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FieldClass {
    /// An int, an enum or a pointer.
    Other,
    /// A double some per-bar path stores to.
    Stepped,
    /// A double only `Open` writes.
    Constant,
}

impl StructLine {
    /// `per_bar`: a per-bar path stores the field. Only a double's class reads it.
    fn typed(ty: &VarType, name: &str, per_bar: bool) -> Self {
        let class = match ty {
            VarType::Real | VarType::RealArray(_) if per_bar => FieldClass::Stepped,
            VarType::Real | VarType::RealArray(_) => FieldClass::Constant,
            _ => FieldClass::Other,
        };
        Self::Field { name: name.to_string(), decl: c_decl(ty, name), class }
    }

    /// A handle pointer: a field whose type has no [`VarType`].
    fn other(c_type: &str, name: &str) -> Self {
        let sep = if c_type.ends_with('*') { "" } else { " " };
        Self::Field { name: name.to_string(), decl: format!("{c_type}{sep}{name}"), class: FieldClass::Other }
    }
}

/// Name prefix of the separators [`render_state_struct`] inserts.
pub const STATE_PAD_PREFIX: &str = "pad_";

/// Renders `struct TA_<N>_Stream`, with an unused double between a constant
/// double and a stepped one that would otherwise touch. gcc can load a double
/// as 16 bytes together with either neighbour; over a stepped neighbour that
/// load overlaps a separate 8-byte store and cannot be forwarded.
///
/// `lead` ([`handle_layout::lead_fields`]) goes first, so the range head's two
/// ints keep it from every other double.
fn render_state_struct(o: &mut String, func: &FuncDef, lines: Vec<StructLine>, lead: &BTreeSet<String>) {
    let n = uname(func);
    let _ = writeln!(o, "struct TA_{n}_Stream {{");
    let (first, rest): (Vec<StructLine>, Vec<StructLine>) =
        lines.into_iter().partition(|l| matches!(l, StructLine::Field { name, .. } if lead.contains(name)));
    assert_eq!(first.len(), lead.len(), "{}: a lead field the handle does not declare: {lead:?}", func.name);
    let mut prev = FieldClass::Other;
    let mut pads = 0usize;
    for line in first.into_iter().chain(rest) {
        match line {
            StructLine::Comment(c) => {
                let _ = writeln!(o, "   {c}");
            }
            StructLine::Field { name, decl, class } => {
                assert!(
                    !name.starts_with(STATE_PAD_PREFIX),
                    "{}: stream state field `{name}` takes the separator prefix",
                    func.name
                );
                if matches!(
                    (prev, class),
                    (FieldClass::Constant, FieldClass::Stepped) | (FieldClass::Stepped, FieldClass::Constant)
                ) {
                    let _ = writeln!(o, "   {};", c_decl(&VarType::Real, &format!("{STATE_PAD_PREFIX}{pads}")));
                    pads += 1;
                }
                let _ = writeln!(o, "   {decl};");
                prev = class;
            }
        }
    }
    let _ = writeln!(o, "}};\n");
}

/// The range head's members, both `int`.
const RANGE_HEAD_FIELDS: [&str; 2] = ["outRangeBegIdx", "outRangeCount"];

/// Advance the handle's count by one bar it has an output for (issue #241).
/// Emitted for a committing step and for `TA_<N>_Advance`, which counts a bar
/// the caller declined to feed.
///
/// Unconditional: every entry point that reaches it has already answered rule
/// rU4 ([`step_index_guard`]), which is the bound.
fn emit_range_head_advance(o: &mut String, indent: &str, handle: &str) {
    let _ = writeln!(o, "{indent}{handle}->outRangeCount++;");
}

/// Retain the value(s) this committed bar produced, for `TA_<N>_Value`.
///
/// Emitted only where the tier's step has no transition tail to ride on: the
/// composed, dispatch and period-bank steps hand their outputs straight to the
/// caller's pointers. Sits with the range advance because the two describe the
/// same bar — a handle whose count moved but whose value did not is exactly the
/// split `TA_<N>_Value` must never show.
fn emit_cur_retain(o: &mut String, indent: &str, handle: &str, func: &FuncDef) {
    for out in &func.outputs {
        let n = &out.name;
        let _ = writeln!(o, "{indent}{handle}->cur_{n} = *{n};");
    }
}

/// Record on the handle the range this open produced (issue #241): the pair the
/// batch API reports for the same history, which every later `Update` extends.
/// Emitted immediately before the handle is published, where `*outBegIdx` /
/// `*outNBElement` hold their final values on every tier that carries them —
/// the loop tier writes them before the state capture, the composed tier after.
fn emit_range_head_capture(o: &mut String, indent: &str) {
    let _ = writeln!(o, "{indent}sp->outRangeBegIdx = *outBegIdx;");
    let _ = writeln!(o, "{indent}sp->outRangeCount = *outNBElement;");
}

/// Seed the value accessor at the publish point, where every tier's outputs
/// are written and `*outNBElement` is final. Sits with the range capture for
/// the same reason the retain sits with the range advance: the two describe the
/// same bar, and `Open(P)+updates` has to leave the handle where `Open(n)` does.
fn emit_cur_capture(o: &mut String, indent: &str, func: &FuncDef, strided: bool) {
    for out in &func.outputs {
        let name = &out.name;
        // The period-bank opener fills at stride 1 and takes no `outStride`
        // parameter, so its index is the bare count.
        let idx = if strided {
            stride_index("*outNBElement - 1")
        } else {
            "*outNBElement - 1".to_string()
        };
        let _ = writeln!(o, "{indent}sp->cur_{name} = {name}[{idx}];");
    }
}

/// `nextEvent` on a handle whose only event is its [`periodic::RareArm`]: right
/// after the count it is compared with, which one ARM load then brings along.
fn insert_rare_event(func: &FuncDef, lines: &mut Vec<StructLine>) {
    let at = range_head_lines(func).len();
    lines.splice(at..at, [
        StructLine::Comment("/* The first outRangeCount Update cannot take its fast path at: 0 where a\n      period of 1 leaves the step, else the ceiling. */".to_string()),
        StructLine::typed(&VarType::Integer, "nextEvent", false),
    ]);
}

fn emit_state_struct(o: &mut String, func: &FuncDef, model: &StreamModel) {
    let mut extra = Vec::new();
    if event_cut(model).is_some() {
        extra.push(StructLine::Comment(
            "/* The first outRangeCount Update cannot take its fast path at: the step\n      to it lands on a re-sum, or it is the ceiling. */".to_string(),
        ));
        extra.push(StructLine::typed(&VarType::Integer, "nextEvent", false));
    }
    let rare = event_cut(model).is_none() && periodic::rare_exit(model, &CNames).is_some();
    emit_state_struct_ex(o, func, model, extra, rare, &handle_layout::lead_fields(func, &[model]));
}

/// The struct's non-`model.state` fields, in declaration order, with the type
/// each is declared with.
///
/// One list, two readers: the handle struct declares it, and the
/// peek localizer types a local against it. A second hand-written type map
/// would be a silent miscompile the first time the two disagreed about an
/// `int`.
fn nonscalar_struct_fields(func: &FuncDef, model: &StreamModel) -> Vec<(String, VarType)> {
    let mut out: Vec<(String, VarType)> = Vec::new();
    let out_ty = |n: &str| {
        if out_c_type(func, n) == "int" { VarType::Integer } else { VarType::Real }
    };
    for name in &model.out_feedback {
        out.push((format!("lastOut_{name}"), out_ty(name)));
    }
    for lag in &model.lags {
        for k in 1..=lag.depth {
            out.push((StreamModel::lag_field(&lag.array, k), VarType::Real));
        }
    }
    for ring in model.rings() {
        let v = &ring.var;
        out.push((format!("ringPos_{v}"), VarType::Integer));
        out.push((format!("ringCap_{v}"), VarType::Integer));
        if ring.back > 0 {
            out.push((format!("ringLag_{v}"), VarType::Integer));
        }
        for arr in &ring.arrays {
            out.push((format!("ring_{v}_{arr}"), VarType::RealPointer));
        }
    }
    for win in model.windows() {
        let v = &win.var;
        out.push((format!("winPos_{v}"), VarType::Integer));
        out.push((format!("winCap_{v}"), VarType::Integer));
        for arr in &win.arrays {
            out.push((format!("win_{v}_{arr}"), VarType::RealPointer));
        }
    }
    for circ in model.circs() {
        out.push((format!("cbSize_{}", circ.id), VarType::Integer));
        for (storage, ty) in circ_storages(circ) {
            let elem = if matches!(ty, VarType::Integer) {
                VarType::IntPointer
            } else {
                VarType::RealPointer
            };
            out.push((format!("cb_{storage}"), elem));
        }
    }
    if let Some(ex) = model.extrema() {
        out.push(("xCap".to_string(), VarType::Integer));
        out.push(("xPhys".to_string(), VarType::Integer));
        out.push(("xMask".to_string(), VarType::Integer));
        for arr in &ex.arrays {
            out.push((format!("x_{arr}"), VarType::RealPointer));
        }
    }
    out
}

/// State struct with extra trailing fields (composed tier: typed sub handles
/// appended after the producer's own fields).
fn emit_state_struct_ex(o: &mut String, func: &FuncDef, model: &StreamModel, extra: Vec<StructLine>, rare: bool, lead: &BTreeSet<String>) {
    let stepped = streaming::assigned_per_bar(model);
    let mut lines = handle_head_lines(func);
    if rare {
        insert_rare_event(func, &mut lines);
    }
    lines.extend(private_extra_lines(func));
    for (name, ty) in &model.state {
        lines.push(StructLine::typed(ty, name, stepped.contains(name)));
    }
    for (name, ty) in nonscalar_struct_fields(func, model) {
        lines.push(StructLine::typed(&ty, &name, true));
    }
    lines.extend(extra);
    render_state_struct(o, func, lines, lead);
}

/// Free-line list for one model's heap buffers (the `ReleaseImpl` body,
/// minus the trailing handle free). Every line is NULL-guarded, so a line
/// whose buffer the active mode never allocated is a no-op — which is what
/// lets the dual-mode union release line-dedup two models' lists.
fn release_free_lines(model: &StreamModel) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    for ring in model.rings() {
        for arr in &ring.arrays {
            lines.push(format!("   if( sp->ring_{0}_{arr} ) TA_Free( sp->ring_{0}_{arr} );", ring.var));
        }
    }
    for win in model.windows() {
        for arr in &win.arrays {
            lines.push(format!("   if( sp->win_{0}_{arr} ) TA_Free( sp->win_{0}_{arr} );", win.var));
        }
    }
    for circ in model.circs() {
        for (storage, _) in circ_storages(circ) {
            lines.push(format!("   if( sp->cb_{storage} ) TA_Free( sp->cb_{storage} );"));
        }
    }
    if let Some(ex) = model.extrema() {
        for arr in &ex.arrays {
            lines.push(format!("   if( sp->x_{arr} ) TA_Free( sp->x_{arr} );"));
        }
    }
    lines
}

fn emit_release_from(o: &mut String, func: &FuncDef, lines: &[String]) {
    let n = uname(func);
    let _ = writeln!(o, "/* Private function, not in public API. */
static void TA_{n}_ReleaseImpl( struct TA_{n}_Stream *sp )
{{");
    let _ = writeln!(o, "   if( !sp ) return;");
    for line in lines {
        let _ = writeln!(o, "{line}");
    }
    let _ = writeln!(o, "   TA_Free( sp );
}}
");
}

/// `static void TA_<N>_ReleaseImpl(...)`: frees every ring buffer and the
/// handle itself. Emitted only for ring models; safe on partially-allocated
/// handles (open memsets the struct, so unallocated buffers are NULL).
fn emit_release(o: &mut String, func: &FuncDef, model: &StreamModel) {
    if !model.needs_release() {
        return;
    }
    emit_release_from(o, func, &release_free_lines(model));
}

/// Dual-mode: one `ReleaseImpl` freeing the UNION of both modes' buffers
/// (mode-A lines first, dedup by line). Open memsets the handle, so the
/// inactive mode's pointers are NULL and their guarded frees no-op.
fn emit_release_dual(o: &mut String, func: &FuncDef, ma: &StreamModel, mb: &StreamModel) {
    if !ma.needs_release() && !mb.needs_release() {
        return;
    }
    let mut lines = release_free_lines(ma);
    let seen: std::collections::BTreeSet<String> = lines.iter().cloned().collect();
    for line in release_free_lines(mb) {
        if !seen.contains(&line) {
            lines.push(line);
        }
    }
    emit_release_from(o, func, &lines);
}

/// Which of the two transitions a step body renders. `Commit` stores into the
/// handle; `Peek` carries every store in a local — a buffer element in the
/// shadow pair [`streaming::peek_transition`] builds, a state field in a bind of
/// its own name — so that nothing it computes reaches the caller's handle.

#[derive(Clone, Copy, PartialEq)]
enum StepFrame {
    Commit,
    Peek,
}

/// `TA_<N>_StepImpl` — the committing transition, named because it is the
/// transition tier every backend spells (`CLAUDE.md`), not because of how many
/// callers it has. The peek frame is a `static` body with one caller and no
/// tier of its own (a cross-indicator call enters the callee's PUBLIC `Peek`),
/// so it is emitted inline into [`emit_peek`].
fn emit_step(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let n = uname(func);
    let bars = bar_params_sig(func);
    let outs = out_params_sig(func);
    if let Some(ev) = event_cut(model) {
        emit_event_helpers(o, func, model, &ev, registry, helpers, counter);
    }
    let _ = writeln!(
        o,
        "/* Private function, not in public API. */\nstatic void TA_{n}_StepImpl( struct TA_{n}_Stream *sp, {bars}{outs} )\n{{"
    );
    let (mut decls, mut body) = (String::new(), String::new());
    let hot = event_cut(model).is_some() || periodic::rare_exit(model, &CNames).is_some();
    let ev = if hot { EventFrame::Hot } else { EventFrame::Whole };
    emit_step_inner(&mut decls, &mut body, model, enums, registry, helpers, counter, 3, StepFrame::Commit, None, ev);
    o.push_str(&decls);
    if !decls.is_empty() {
        let _ = writeln!(o);
    }
    o.push_str(&body);
    let _ = writeln!(o, "}}\n");
}

/// A loop that only sums reals over a window holding the bar just stored, kept
/// scalar: gcc would load two bars at once, and a load wider than that store
/// waits for it to leave the core. The sums run in order either way. gcc keeps a
/// loop with two bounds scalar by itself.
fn scalar_window_sums(model: &StreamModel, names: &dyn streaming::NameMap, stmts: &[Statement]) -> Vec<Statement> {
    let stored: BTreeSet<String> =
        model.windows().iter().filter(|w| w.twice).flat_map(|w| w.arrays.iter().map(|a| names.win_buf(&w.var, a))).collect();
    let real = |v: &str| model.temps.iter().any(|(n, t)| n == v && matches!(t, VarType::Real));
    let sums = |body: &[Statement]| {
        let mut loads = false;
        for s in body {
            streaming::walk_stmt_exprs(s, &mut |top| {
                streaming::walk_expr(top, &mut |e| loads |= matches!(e, Expr::ArrayAccess(a, _) if stored.contains(a)));
            });
        }
        loads
            && body.iter().all(|s| matches!(s, Statement::Assign { .. } | Statement::VarDecl { .. } | Statement::Expr(_) | Statement::Comment(_)))
            && body.iter().any(|s| matches!(s, Statement::Assign { target: Expr::Var(v), compound: true, .. } if real(v)))
    };
    let kept = |condition: &Expr, body: Vec<Statement>| {
        if matches!(condition, Expr::BinOp(_, crate::ir::BinOp::And, _)) || !sums(&body) {
            return body;
        }
        std::iter::once(Statement::Expr(Expr::FuncCall("SCALAR_LOOP".to_string(), Vec::new()))).chain(body).collect()
    };
    streaming::rewrite_stmts(stmts, &|e| e, &|s| {
        Some(match s {
            Statement::For { var, count, body } => {
                let body = kept(&count, body);
                Statement::For { var, count, body }
            }
            Statement::ForC { init, condition, update, body } => {
                let body = kept(&condition, body);
                Statement::ForC { init, condition, update, body }
            }
            Statement::While { condition, body } => {
                let body = kept(&condition, body);
                Statement::While { condition, body }
            }
            Statement::DoWhile { condition, body } => {
                let body = kept(&condition, body);
                Statement::DoWhile { condition, body }
            }
            other => other,
        })
    })
}

/// The transition's own early exits are valueless — it is a `void` transition —
/// but a peek frame is emitted straight into `Peek`, which answers a `RetCode`.
/// The only one the corpus carries is the param-degenerate identity
/// short-circuit, which has already written the output when it fires.
fn answer_bare_returns(body: &[Statement]) -> Vec<Statement> {
    streaming::rewrite_stmts(
        body,
        &|e| e,
        &|s| {
            Some(match s {
                Statement::Return { value: None } => Statement::Return {
                    value: Some(Expr::Var("TA_SUCCESS".to_string())),
                },
                other => other,
            })
        },
    )
}

/// The locals a peek frame's shadowed stores live in. `pkSlot*` is seeded with
/// an index no load can produce, so a store that did not run never matches one.
fn peek_shadow_decls(
    shadows: &[streaming::PeekShadow],
    slot_temps: &[String],
    indent: usize,
) -> String {
    let pad = " ".repeat(indent);
    let mut s = String::new();
    for (k, sh) in shadows.iter().enumerate() {
        let ty = if sh.int_elem { "int" } else { "double" };
        let zero = if sh.int_elem { "0" } else { "0.0" };
        if streaming::declares_slot(shadows, k) {
            let _ = writeln!(s, "{pad}int {} = -1;", sh.slot_var);
        }
        let _ = writeln!(s, "{pad}{ty} {} = {zero};", sh.val_var);
    }
    for t in slot_temps {
        let _ = writeln!(s, "{pad}int {t} = 0;");
    }
    s
}

/// State scalars the compiler is FORCED to reload, bound to a local for the
/// length of the step body: loaded once at the top, stored back before every
/// exit.
///
/// `sp->cb_<id>[..]` is a `double *` store and `sp->sum` is a `double` —
/// COMPATIBLE types, so C permits them to alias. A store through a ring,
/// CIRCBUF or window buffer (or through a real output pointer) therefore
/// invalidates every `double` field the compiler was holding, and a later read
/// of one it had already written becomes a store-to-load round trip. That is
/// permitted aliasing, not a strict-aliasing violation, so no flag removes it,
/// and GCC does not exploit `restrict` on a pointer loaded out of a struct
/// (tested — member and local form both emit byte-identical code). The
/// generator knows what the compiler cannot derive: those buffers are separate
/// allocations, disjoint from the handle.
///
/// So the election is exactly `write -> clobber -> read`, not "read and
/// written": a field with no clobber between its write and its read already
/// lives in a register (ATR's `prevATR`, the Hilbert family's odd/even `prev_*`
/// shadows), and hoisting it would only add one load and one store per bar.
///
/// C only. Rust's `&mut`, and a Java/C# `double[]` element against a `double`
/// field, already forbid the alias, so those three backends never emit the
/// reload.
///
/// `double` only: an `int` field IS protected from a `double *` store, by the
/// strict-aliasing rule.
fn elect_step_scalars(model: &StreamModel, transition: &[Statement]) -> Vec<String> {
    let held: std::collections::BTreeMap<String, &str> = model
        .state
        .iter()
        .filter(|(_, t)| matches!(t, crate::ir::VarType::Real))
        .map(|(n, _)| (streaming::NameMap::state(&CNames, n), n.as_str()))
        .collect();
    if held.is_empty() {
        return Vec::new();
    }
    // A dual-mode arm renders inside a nested block, where a local sharing a
    // parameter's name would SHADOW it instead of failing to compile. The bar
    // and output names are the only ones that can reach here.
    let params: std::collections::BTreeSet<&str> = model
        .bar_inputs
        .iter()
        .chain(model.outputs.iter())
        .map(String::as_str)
        .collect();
    let int_outs: std::collections::BTreeSet<&str> = model
        .func
        .outputs
        .iter()
        .filter(|o| o.param_type == crate::ir::ParamType::Integer)
        .map(|o| o.name.as_str())
        .collect();

    let mut st = ReloadScan {
        held: &held,
        int_outs: &int_outs,
        written: std::collections::BTreeSet::new(),
        clobbered: std::collections::BTreeSet::new(),
        elected: std::collections::BTreeSet::new(),
    };
    st.stmts(transition);
    let elected = st.elected;
    model
        .state
        .iter()
        .map(|(n, _)| n.as_str())
        .filter(|n| !params.contains(n) && elected.contains(*n))
        .map(ToString::to_string)
        .collect()
}

/// Walks the transition in source order looking for `write -> clobber -> read`
/// on each carried double. Branch arms start from the state above them and
/// their effects are unioned below, so one arm's write never pairs with the
/// other arm's read.
struct ReloadScan<'a> {
    /// `sp->x` -> `x`, for the carried doubles only.
    held: &'a std::collections::BTreeMap<String, &'a str>,
    int_outs: &'a std::collections::BTreeSet<&'a str>,
    written: std::collections::BTreeSet<String>,
    clobbered: std::collections::BTreeSet<String>,
    elected: std::collections::BTreeSet<String>,
}

impl ReloadScan<'_> {
    /// Every store the compiler must assume can reach a `double` field: any
    /// write through a pointer or array whose element type is not integer.
    fn is_clobber(&self, target: &Expr) -> bool {
        match target {
            Expr::ArrayAccess(n, _) | Expr::PointerDeref(n) => !self.int_outs.contains(n.as_str()),
            _ => false,
        }
    }

    /// A read of a carried double that a clobber has invalidated since its
    /// last write is exactly the forced reload this election exists to remove.
    fn read_name(&mut self, n: &str) {
        if let Some(bare) = self.held.get(n) {
            if self.clobbered.contains(n) {
                self.elected.insert((*bare).to_string());
            }
        }
    }

    fn read(&mut self, e: &Expr) {
        let mut names = std::collections::BTreeSet::new();
        streaming::expr_var_names(e, &mut names);
        for n in names {
            self.read_name(&n);
        }
    }

    fn clobber(&mut self) {
        let w = std::mem::take(&mut self.written);
        self.clobbered.extend(w);
    }

    fn stmts(&mut self, list: &[Statement]) {
        for s in list {
            self.stmt(s);
        }
    }

    fn branches(&mut self, arms: &[&[Statement]]) {
        let entry_w = self.written.clone();
        let entry_c = self.clobbered.clone();
        let mut out_w = std::collections::BTreeSet::new();
        let mut out_c = std::collections::BTreeSet::new();
        for arm in arms {
            self.written.clone_from(&entry_w);
            self.clobbered.clone_from(&entry_c);
            self.stmts(arm);
            out_w.append(&mut self.written);
            out_c.append(&mut self.clobbered);
        }
        self.written = out_w;
        self.clobbered = out_c;
    }

    fn stmt(&mut self, s: &Statement) {
        match s {
            Statement::Assign {
                target: Expr::Var(v),
                value,
                compound,
            } => {
                self.read(value);
                if *compound {
                    // A compound assignment reads its target first.
                    self.read_name(v);
                }
                if self.held.contains_key(v) {
                    self.written.insert(v.clone());
                    self.clobbered.remove(v);
                }
            }
            Statement::Assign { target, value, .. } => {
                self.read(target);
                self.read(value);
                if self.is_clobber(target) {
                    self.clobber();
                }
            }
            Statement::VarDecl { init: Some(e), .. } => self.read(e),
            Statement::Return { value } => {
                if let Some(e) = value {
                    self.read(e);
                }
            }
            Statement::If {
                condition,
                then_body,
                else_body,
                ..
            } => {
                self.read(condition);
                self.branches(&[then_body, else_body]);
            }
            Statement::While { condition, body } | Statement::DoWhile { condition, body } => {
                self.read(condition);
                // A loop body can carry its own write into its next iteration's
                // read, so it is walked in place rather than as an arm.
                self.stmts(body);
                self.read(condition);
            }
            Statement::For { count, body, .. } => {
                self.read(count);
                self.stmts(body);
            }
            Statement::ForC {
                init,
                condition,
                update,
                body,
            } => {
                self.stmt(init);
                self.read(condition);
                self.stmts(body);
                self.stmt(update);
            }
            Statement::Block { body } => self.stmts(body),
            // Trivia and a bare declaration emit no code, so they cannot
            // clobber. They reach the catch-all below otherwise, where a
            // source comment would act as a memory barrier and elect every
            // field written above it (DX and ADX, whose bodies are commented
            // step by step, elected five apiece for nothing).
            Statement::Comment(_)
            | Statement::UnrollHint { .. }
            | Statement::VarDecl { init: None, .. } => {}
            Statement::Expr(Expr::FuncCall(name, _)) if name == super::stmt_walk::OPAQUE => {}
            Statement::Switch {
                expr,
                cases,
                default,
            } => {
                self.read(expr);
                let mut arms: Vec<&[Statement]> =
                    cases.iter().map(|(_, b)| b.as_slice()).collect();
                arms.push(default);
                self.branches(&arms);
            }
            // A bare call, or anything else not modelled, may store anywhere.
            other => {
                let mut names = std::collections::BTreeSet::new();
                streaming::stmt_var_names(other, &mut names);
                for n in names {
                    self.read_name(&n);
                }
                self.clobber();
            }
        }
    }
}

/// Rewrite `sp->x` to `x` for the elected scalars, and store each back before
/// every `return` the transition carries -- today only the param-degenerate
/// identity short-circuit, which [`streaming::insert_transition_prologue`]
/// places at index 0, so it can never follow a mutation. The arm is kept for
/// the transition that eventually carries a guarded mid-body return; dropping
/// a write-back is a lost state update, which `stream_verify` compares
/// bit-exactly. A path that did not modify
/// one writes back what it loaded, which is why this needs no per-path
/// analysis.
fn apply_step_scalars(transition: &[Statement], elected: &[String]) -> Vec<Statement> {
    if elected.is_empty() {
        return transition.to_vec();
    }
    let bare: std::collections::BTreeMap<String, String> = elected
        .iter()
        .map(|n| (streaming::NameMap::state(&CNames, n), n.clone()))
        .collect();
    let writeback: Vec<Statement> = elected
        .iter()
        .map(|n| Statement::Assign {
            target: Expr::Var(streaming::NameMap::state(&CNames, n)),
            value: Expr::Var(n.clone()),
            compound: false,
        })
        .collect();
    streaming::rewrite_stmts(
        transition,
        &|e| match e {
            Expr::Var(ref v) => bare.get(v).map_or(e, |b| Expr::Var(b.clone())),
            other => other,
        },
        &|s| match s {
            Statement::Return { .. } => {
                let mut body = writeback.clone();
                body.push(s);
                Some(Statement::Block { body })
            }
            other => Some(other),
        },
    )
}

/// What [`localize_peek_state_writes`] answers: the fields moved to a local, the
/// buffer bases bound beside them, and the rewritten frame.
type PeekLocals = (Vec<String>, Vec<(String, VarType)>, Vec<Statement>);

/// The state fields a peek frame writes, and the frame with every mention of
/// them moved to a bare local.
///
/// This is what lets `sp` point straight at the caller's handle: a frame that
/// stores nothing through it cannot commit, so there is nothing to copy first.
/// The local keeps the field's OWN name, because [`super::fma::stream_base`]
/// strips `sp->` before classifying an operand — any other spelling would
/// silently move an FMA site.
///
/// `None` where a written field's bare name would collide with a bar input or
/// an output: the local would shadow the parameter instead of failing to
/// compile.
fn localize_peek_state_writes(
    func: &FuncDef,
    transition: &[Statement],
    extra: &[String],
    buffers: &[(String, bool)],
) -> Option<PeekLocals> {
    fn note(e: &Expr, out: &mut std::collections::BTreeSet<String>) {
        if let Expr::Var(v) = e {
            if let Some(bare) = v.strip_prefix("sp->") {
                out.insert(bare.to_string());
            }
        }
    }
    fn targets(list: &[Statement], out: &mut std::collections::BTreeSet<String>) {
        for st in list {
            if let Statement::Assign { target, .. } = st {
                note(target, out);
                // A fixed-size array field is named through its subscript,
                // which the `Var` arm never sees. Heap buffers are excluded by
                // the caller — those the peek frame never writes at all.
                if let Expr::ArrayAccess(n, _) = target {
                    note(&Expr::Var(n.clone()), out);
                }
            }
            for b in nested_stmt_bodies(st) {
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
    let mut names_read: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
    for st in transition {
        streaming::walk_stmt_exprs(st, &mut |e| streaming::expr_var_names(e, &mut names_read));
    }
    for (b, _) in buffers {
        if let Some(bare) = b.strip_prefix("sp->") {
            written.remove(bare);
        }
    }

    // The handle's BUFFER BASES, which the frame reads and — by the shadow
    // rewrite's contract — never writes. The copy this replaces put them in
    // front of SRA, so each was a register for the whole frame; read through a
    // pointer instead, they are rematerialized once per unrolled arm of a
    // rescan.
    //
    // Bases only: binding every field the frame reads spills, and lands ABOVE
    // the instruction count the copy itself cost.
    let mut bases: Vec<(String, VarType)> = buffers
        .iter()
        .filter_map(|(b, int_elem)| {
            let bare = b.strip_prefix("sp->")?;
            let ty = if *int_elem { VarType::IntPointer } else { VarType::RealPointer };
            names_read.contains(b).then(|| (bare.to_string(), ty))
        })
        .collect();
    bases.retain(|(n, _)| !written.contains(n));

    let mut taken: std::collections::BTreeSet<String> =
        streaming::input_array_names(func).into_iter().collect();
    taken.extend(func.outputs.iter().map(|o| o.name.clone()));
    if written.iter().any(|w| taken.contains(w)) {
        return None;
    }
    bases.retain(|(n, _)| !taken.contains(n));
    let bare: std::collections::BTreeMap<String, String> = written
        .iter()
        .chain(bases.iter().map(|(n, _)| n))
        .map(|w| (format!("sp->{w}"), w.clone()))
        .collect();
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
    Some((written.into_iter().collect(), bases, out))
}

/// The statement lists nested inside `st`.
fn nested_stmt_bodies(st: &Statement) -> Vec<&[Statement]> {
    match st {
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
    }
}

/// One localized field's bind, at the top of the frame.
///
/// A fixed-size array field takes a `memcpy` because C cannot bind an array by
/// assignment. The copy is bounded — the dimension is the indicator's, never
/// the period's — which is the whole of what a peek frame promises about its
/// cost. A period-sized buffer never reaches here; the shadow rewrite has it.
fn peek_seed(pad: &str, name: &str, ty: &VarType, from: &str) -> String {
    match ty {
        VarType::RealArray(_) | VarType::IntArray(_) => {
            format!("{pad}memcpy( {name}, {from}, sizeof({name}) );\n")
        }
        _ => format!("{pad}{name} = {from};\n"),
    }
}

/// The declared type of one localizable field. The state struct is the only
/// authority: a field it does not declare has no local to move to, and reaching
/// here with one means the transition writes something the handle never held.
fn peek_field_type(model: &StreamModel, name: &str) -> Option<VarType> {
    if let Some((_, ty)) = model.state.iter().find(|(n, _)| n == name) {
        return Some(ty.clone());
    }
    if let Some(base) = name.strip_prefix("cur_") {
        if model.func.outputs.iter().any(|o| o.name == base) {
            return Some(if out_c_type(model.func, base) == "int" {
                VarType::Integer
            } else {
                VarType::Real
            });
        }
    }
    nonscalar_struct_fields(model.func, model).into_iter().find(|(n, _)| n == name).map(|(_, t)| t)
}

/// [`peek_field_type`] for a field the frame WRITES, where not knowing the type
/// is fatal: the write has to move to a local or the `const` binding rejects it,
/// and a name that reaches here is one the struct never declared.
fn peek_local_type(model: &StreamModel, name: &str) -> VarType {
    peek_field_type(model, name).unwrap_or_else(|| {
        panic!("{}: peek would localize {name}, which the stream struct does not declare", model.func.name)
    })
}

/// One peek frame localized: every state field it writes bound to a local, and
/// every store nothing reads dropped along with the declaration it would have
/// needed.
///
/// The purge is not cosmetic here. Localizing turns a store into the handle
/// that nothing read into a store to a local that nothing reads, which is
/// `-Wunused-but-set-variable`; and a shadow whose only store goes with it
/// leaves its `pkSlot`/`pkVal` pair unread in the same way.
fn peek_localized(
    model: &StreamModel,
    names: &dyn streaming::NameMap,
    pt: streaming::PeekTransition,
    body: &[Statement],
) -> (Vec<(String, VarType)>, streaming::PeekTransition) {

    let bufs = streaming::transition_buffers(model, names);
    let (written, bases, body) = localize_peek_state_writes(model.func, body, &[], &bufs)
        .unwrap_or_else(|| {
            panic!("{}: a peek local would shadow a bar input or an output", model.func.name)
        });
    let typed: Vec<(String, VarType)> =
        written.iter().map(|n| (n.clone(), peek_local_type(model, n))).collect();
    // Read-only binds carry no store, so the purge has nothing to say about
    // them; `temps_used` still drops one whose only reader the purge deleted.
    let bound = bases;
    let mut purgeable: Vec<(String, VarType)> = typed.clone();
    for sh in &pt.shadows {
        purgeable.push((sh.slot_var.clone(), VarType::Integer));
        purgeable.push((
            sh.val_var.clone(),
            if sh.int_elem { VarType::Integer } else { VarType::Real },
        ));
    }
    for t in &pt.slot_temps {
        purgeable.push((t.clone(), VarType::Integer));
    }
    let body = streaming::purge_dead_temp_stores(&body, &purgeable);
    let kept: std::collections::BTreeSet<String> =
        streaming::temps_used(&purgeable, &body).into_iter().map(|(n, _)| n).collect();
    let read_kept: std::collections::BTreeSet<String> =
        streaming::temps_used(&bound, &body).into_iter().map(|(n, _)| n).collect();
    let live: Vec<(String, VarType)> = typed
        .into_iter()
        .filter(|(n, _)| kept.contains(n))
        .chain(bound.into_iter().filter(|(n, _)| read_kept.contains(n)))
        .collect();
    let pt = streaming::PeekTransition {
        body,
        shadows: pt
            .shadows
            .into_iter()
            // By the value: a slot local may be shared with a live shadow.
            .filter(|sh| kept.contains(&sh.val_var))
            .collect(),
        slot_temps: pt.slot_temps.into_iter().filter(|t| kept.contains(t)).collect(),
    };
    (live, pt)
}

/// The per-bar step body for ONE model at a given indent, split into the block's
/// DECLARATIONS and its STATEMENTS. The peek frame is emitted straight into
/// `Peek`, whose own `sp` binding and argument guards sit between the two
/// halves, and C89 wants every declaration in a block ahead of every statement
/// in it. Shared by the single-model [`emit_step`] and the dual-mode step
/// (called once per arm inside the `if (sp->param ...)` branch, at a deeper
/// indent).
///
/// A carried scalar's load is a STATEMENT here (`x = sp->x;`) rather than an
/// initializer, because `Peek` has not yet rejected a null handle where the
/// declarations go.
#[allow(clippy::too_many_arguments)]
fn emit_step_inner(
    decls: &mut String,
    body: &mut String,
    model: &StreamModel,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    indent: usize,
    frame: StepFrame,
    tape: Option<&streaming::TapeNames>,
    ev: EventFrame,
) {
    let pad = " ".repeat(indent);
    let tape_names = tape.map(|t| CTapeNames(t.clone()));
    let names: &dyn streaming::NameMap = match &tape_names {
        Some(t) => t,
        None => &CNames,
    };
    let transition = streaming::build_transition(model, names)
        .unwrap_or_else(|e| panic!("streaming transition: {e}"));
    let transition = periodic::frame_transition(model, transition, names, ev);
    // Peek localizes every field it writes instead, which is the stronger
    // property — the reload the election removes cannot survive a store that
    // never reaches the handle. `stream_base` makes `sp->x` and `x` classify
    // alike, so neither rewrite can move an FMA site.
    let elected = match frame {
        StepFrame::Commit => elect_step_scalars(model, &transition),
        StepFrame::Peek => Vec::new(),
    };
    let (transition, shadows, slot_temps, locals) = match frame {
        StepFrame::Commit => (transition, Vec::new(), Vec::new(), Vec::new()),
        StepFrame::Peek => {
            let pt = if tape.is_some() {
                streaming::tape_peek_transition(model, names, &transition, None)
            } else {
                streaming::peek_transition_widest(model, names, &transition, None)
            }
            .unwrap_or_else(|e| panic!("{}: {e}", model.func.name));
            let answered = answer_bare_returns(&pt.body);
            let (locals, pt) = peek_localized(model, names, pt, &answered);
            (pt.body, pt.shadows, pt.slot_temps, locals)
        }
    };
    let transition = match frame {
        StepFrame::Commit => scalar_window_sums(model, names, &transition),
        StepFrame::Peek => transition,
    };
    let transition = counts_as_adds(&apply_step_scalars(&transition, &elected));
    let temps = match frame {
        StepFrame::Commit if ev == EventFrame::Hot => streaming::temps_used(&streaming::step_temps(model, tape), &transition),
        StepFrame::Commit => streaming::step_temps(model, tape),
        StepFrame::Peek => streaming::temps_used(&model.temps, &transition),
    };
    for (name, ty) in &temps {
        let _ = writeln!(decls, "{pad}{};", c_decl(ty, name));
    }
    for name in &elected {
        let _ = writeln!(decls, "{pad}double {name};");
    }
    for (name, ty) in &locals {
        let _ = writeln!(decls, "{pad}{};", c_decl(ty, name));
    }
    decls.push_str(&peek_shadow_decls(&shadows, &slot_temps, indent));
    for name in &elected {
        let _ = writeln!(body, "{pad}{name} = {};", streaming::NameMap::state(&CNames, name));
    }
    for (name, ty) in &locals {
        body.push_str(&peek_seed(&pad, name, ty, &streaming::NameMap::state(&CNames, name)));
    }
    let mut body_c = String::new();
    for s in &transition {
        body_c.push_str(&render_statement_stream(s, indent, enums, registry, helpers, counter));
    }
    for name in &elected {
        let _ = writeln!(body_c, "{pad}{} = {name};", streaming::NameMap::state(&CNames, name));
    }
    // Read off the rendered text, not off the model: a peek frame can localize
    // its last written field and purge its last read, leaving `sp` unused where
    // the structural predicate still says it is needed. Only the commit frame
    // needs the cast — `sp` is its parameter; the peek frame's is a local
    // [`emit_peek`] leaves out instead.
    if frame == StepFrame::Commit && !(body.contains("sp->") || body_c.contains("sp->")) {
        body.insert_str(0, &format!("{pad}(void)sp;\n"));
    }
    // Candle settings are read where batch reads them (per step, from the
    // globals — the settings-stability rule). The TA_STREAM_CANDLE* macros
    // read the globals directly, so hoisted locals are emitted only when
    // the rendered body actually references them (no dead decls/-Wunused).
    let step_settings = crate::candle_settings::detect_candle_settings(&model.steady_stmts);
    if !step_settings.is_empty() {
        decls.push_str(&emit_used_candle_unpacking(&step_settings, &body_c, indent));
    }
    body.push_str(&body_c);
}

/// `if( a < b ) n += 1;` over reals, directly in a loop body, as
/// `n += (a < b) ? 1 : 0;`, in a plan's step, peek and tape-step frames (not a
/// composed producer's): in a loop gcc does not vectorise, the `if` stays a
/// branch, which mispredicts on an unordered series. Keep it out of batch and an
/// Open body, where gcc vectorises the `if` into the shorter loop. An integer
/// counter only: a real one would add +0.0 and turn a -0.0 into +0.0.
fn counts_as_adds(stmts: &[Statement]) -> Vec<Statement> {
    use crate::ir::BinOp;
    super::c::with_stream_fma(|sets| {
        let Some(sets) = sets else { return stmts.to_vec() };
        let fs = sets.view();
        let counted = |s: &Statement| -> Option<Statement> {
            let Statement::If { condition, then_body, else_body, cond_comments } = s else { return None };
            if !else_body.is_empty() || !cond_comments.is_empty() {
                return None;
            }
            let [Statement::Assign { target: target @ Expr::Var(name), value, compound: true }] =
                then_body.as_slice()
            else {
                return None;
            };
            let Expr::BinOp(head, step @ (BinOp::Add | BinOp::Sub), one) = value else { return None };
            if !matches!(head.as_ref(), Expr::Var(h) if h == name) || !matches!(one.as_ref(), Expr::IntLiteral(1)) {
                return None;
            }
            // An equality test counts a rare event, which a branch predicts.
            let Expr::BinOp(l, BinOp::Less | BinOp::Greater | BinOp::LessEq | BinOp::GreaterEq, r) = condition
            else {
                return None;
            };
            let base = fma::stream_base(name);
            if !fs.index_vars.contains(base)
                || fs.real_vars.contains(base)
                || !(fma::expr_is_float_typed(l, Some(&fs)) || fma::expr_is_float_typed(r, Some(&fs)))
                || streaming::expr_effect(condition, &|f| super::builtins::MathFn::from_name(f).is_some())
            {
                return None;
            }
            let pick = Expr::Ternary(
                Box::new(condition.clone()),
                Box::new(Expr::IntLiteral(1)),
                Box::new(Expr::IntLiteral(0)),
            );
            Some(Statement::Assign {
                target: target.clone(),
                value: Expr::BinOp(head.clone(), step.clone(), Box::new(pick)),
                compound: true,
            })
        };
        // A peek hoist groups its index assignment with the statement in a block.
        let in_body = |body: Vec<Statement>| -> Vec<Statement> {
            body.into_iter()
                .map(|s| match s {
                    Statement::Block { body } => {
                        Statement::Block { body: body.into_iter().map(|s| counted(&s).unwrap_or(s)).collect() }
                    }
                    s => counted(&s).unwrap_or(s),
                })
                .collect()
        };
        streaming::rewrite_stmts(stmts, &|e| e, &|s| {
            Some(match s {
                Statement::For { var, count, body } => Statement::For { var, count, body: in_body(body) },
                Statement::ForC { init, condition, update, body } => {
                    Statement::ForC { init, condition, update, body: in_body(body) }
                }
                Statement::While { condition, body } => Statement::While { condition, body: in_body(body) },
                Statement::DoWhile { condition, body } => Statement::DoWhile { condition, body: in_body(body) },
                other => other,
            })
        })
    })
}

/// The identity short-circuit at the top of a dual-mode step, above the mode
/// predicate — the one place it belongs, since it holds for the whole function
/// (the arms are marked `identity_hoisted`, so they no longer carry a copy).
fn emit_identity_step_branch(
    o: &mut String,
    model: &StreamModel,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    indent: usize,
    frame: StepFrame,
) {
    // Peek commits nothing, so its arm carries no value retain.
    let built = match frame {
        StepFrame::Commit => streaming::identity_step_branch(model, &CNames),
        StepFrame::Peek => streaming::identity_peek_branch(model, &CNames),
    };
    if let Some(s) = built {
        // The short-circuit exits the transition, which is `void`; in a peek
        // frame it exits `Peek`, which answers a code.
        let s = match frame {
            StepFrame::Commit => s,
            StepFrame::Peek => answer_bare_returns(std::slice::from_ref(&s))
                .pop()
                .expect("one statement in, one out"),
        };
        o.push_str(&render_statement_stream(
            &s,
            indent,
            enums,
            registry,
            helpers,
            counter,
        ));
    }
}


/// Emit candle-settings unpacking lines only for the `<Set>_<prop>` locals
/// the rendered code actually references.
fn emit_used_candle_unpacking(
    settings: &std::collections::BTreeSet<String>,
    rendered: &str,
    indent: usize,
) -> String {
    let pad = " ".repeat(indent);
    let mut out = String::new();
    for set in settings {
        for (prop, cty) in [("rangeType", "int"), ("avgPeriod", "int"), ("factor", "double")] {
            let local = format!("{set}_{prop}");
            if rendered.contains(&local) {
                let _ = writeln!(
                    out,
                    "{pad}{cty} {local} = TA_Globals->candleSettings[TA_{set}].{prop};"
                );
            }
        }
    }
    out
}

/// The `OpenImpl` head shared by the loop tier and dual-mode:
/// signature, declarations, param validation, initialization, and the identity
/// fast path. `arms` is the caller's already-rendered body, which it appends
/// after this returns.
fn emit_open_head(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    hoist_circs: &[CircState],
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    enums: &HashMap<String, EnumDef>,
    arms: &str,
) {
    let n = uname(func);
    let scaffold = open_scaffold(
        arms,
        &[("int", "dummyBegIdx", "0"), ("int", "dummyNBElement", "0")],
    );
    let _ = writeln!(o, "{}\n{{", open_core_signature(func));

    // --- declarations -------------------------------------------------------
    let _ = writeln!(o, "   struct TA_{n}_Stream *sp;");
    emit_circ_hoist(o, func, hoist_circs);
    let _ = writeln!(o, "   int endIdx;");
    for (ty, name, _) in &scaffold {
        let _ = writeln!(o, "   {ty} {name};");
    }
    for (name, c_type) in &func.private_extra_params {
        let _ = writeln!(o, "   {c_type} {name};");
    }

    emit_open_validation(o, func, enums);

    // --- initialization (after defaults are substituted) ---------------------
    // startIdx arrives as a parameter: 0 for both standalone public entry
    // points, the sub-call's own startIdx when a composed function opens this
    // as a sub-stream.
    let _ = writeln!(o, "\n   endIdx = historyLen - 1;");
    for (_, name, init) in &scaffold {
        let _ = writeln!(o, "   {name} = {init};");
    }
    for (name, _) in &func.private_extra_params {
        let init = func
            .private_param_init
            .iter()
            .find(|(pn, _)| pn == name)
            .map_or_else(
                || panic!("{}: no init for private param {name}", func.name),
                |(_, e)| render_expression(e, registry, helpers, counter),
            );
        let _ = writeln!(o, "   {name} = {init};");
    }
    let _ = writeln!(o, "{}", open_void_line(&scaffold));

    emit_identity_fast_path(o, func, model, registry, helpers, counter);
}

/// The whole Open family for any tier whose core is `emit_open_head` + a single
/// `emit_open_arm`: the merged `<N>_OpenImpl`, then `OpenInternal` (stride 0),
/// the public `Open`, and `OpenAndFill` (stride 1). `body` is the transcribed
/// batch region — loop: `model.body`; dual-mode: `prologue ++ arm body ++
/// epilogue`.
#[allow(clippy::too_many_arguments)]
fn emit_open_core_body(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    body: &[Statement],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let mut arm = String::new();
    emit_open_arm(&mut arm, func, model, body, enums, registry, helpers, counter);
    emit_open_head(o, func, model, model.circs(), registry, helpers, counter, enums, &arm);
    o.push_str(&arm);
    let _ = writeln!(o, "}}\n");
    emit_open_internal_wrapper(o, func, model.open_needs_last_bar_only());
    emit_open_wrapper(o, func);
    emit_open_and_fill_wrapper(o, func);
    emit_open_and_fill_internal_wrapper(o, func);
}

/// The tape frame's parameters, after the handle.
const TAPE_PARAMS: &str = "const double tape[], int tapeBase, int tapeMask";

/// `TA_<N>_StepTape`: the committing step of a period-bank slot (#445). It reads
/// the input's history from the bank's tape and does none of `Update`'s checks,
/// which the bank has already made.
pub fn step_tape_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!(
        "void TA_{n}_StepTape( struct TA_{n}_Stream *sp, {TAPE_PARAMS}, {}{} )",
        bar_params_sig(func),
        out_params_sig(func)
    )
}

/// `TA_<N>_PeekTape`: the non-committing twin of [`step_tape_signature`].
pub fn peek_tape_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!(
        "void TA_{n}_PeekTape( const struct TA_{n}_Stream *sp, {TAPE_PARAMS}, {}{} )",
        bar_params_sig(func),
        out_params_sig(func)
    )
}

/// `TA_<N>_TapeEvent`: the event a bank runs after `TA_<N>_StepTape` when its
/// countdown runs out, with `tapeBase` where the next bar goes; returns how
/// many later steps may skip it.
pub fn tape_event_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!("int TA_{n}_TapeEvent( struct TA_{n}_Stream *sp, {TAPE_PARAMS} )")
}

/// The body of [`tape_event_signature`] for a model whose tape step left its
/// event out.
fn emit_tape_event(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    tape: &streaming::TapeNames,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let names = CTapeNames(tape.clone());
    let transition = streaming::build_transition(model, &names).unwrap_or_else(|e| panic!("streaming transition: {e}"));
    let ev = periodic::cut(model, &transition, &names).expect("a tape event is cut");
    let (ev_body, target, value) = ev.single();
    let p = &model.periodic[0];
    let due = periodic::due(model, &names).expect("a tape event is periodic");
    let mask = streaming::NameMap::state(&names, &p.mask);
    let count = streaming::NameMap::out_count(&names);
    let mut then_body = ev_body.to_vec();
    then_body.push(Statement::Assign { target: target.clone(), value: value.clone(), compound: false });
    let event = Statement::If { condition: due, then_body, else_body: Vec::new(), cond_comments: Vec::new() };
    let _ = writeln!(o, "/* Private function, not in public API. */\nTA_COLD {}\n{{", tape_event_signature(func));
    for (name, ty) in &streaming::temps_used(&model.temps, ev_body) {
        let _ = writeln!(o, "   {};", c_decl(ty, name));
    }
    let _ = writeln!(o, "   int next;\n");
    o.push_str(&render_statement_stream(&event, 3, &HashMap::new(), registry, helpers, counter));
    let advanced = streaming::NameMap::state(&names, periodic::ADVANCED);
    let _ = writeln!(o, "   next = {count} + 1;\n   return {};\n}}\n", periodic::steps_to_due_text("next", &mask, &advanced));
}

/// `TA_<N>_TapeDetach`: free the buffers the tape replaces on a handle opened
/// the ordinary way, and answer the deepest lag its steps will read.
pub fn tape_detach_signature(func: &FuncDef) -> String {
    let n = uname(func);
    format!("int TA_{n}_TapeDetach( struct TA_{n}_Stream *sp )")
}

/// The one input a tape-set function's history is kept for.
fn tape_input(func: &FuncDef) -> String {
    let inputs = streaming::input_array_names(func);
    assert!(
        inputs.len() == 1,
        "{}: a tape frame needs exactly one input, found {}",
        uname(func),
        inputs.len()
    );
    inputs[0].clone()
}

/// The three tape entries of a Loop or DualMode function a period bank steps.
/// A function none of whose models keeps history of the input delegates to its
/// ordinary step and peek.
#[allow(clippy::too_many_arguments)]
fn emit_tape_entries(
    o: &mut String,
    func: &FuncDef,
    models: &[&StreamModel],
    dual: Option<&streaming::DualModePlan>,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let n = uname(func);
    let input = tape_input(func);
    let tape = streaming::TapeNames::new(&input);
    let mut detach: Vec<String> = Vec::new();
    for m in models {
        streaming::check_tape_eligible(m, &input).unwrap_or_else(|e| panic!("{e}"));
        for r in streaming::tape_covered_rings(m, &input) {
            let (buf, cap) = (streaming::NameMap::ring_buf(&CNames, &r.var, &input), streaming::NameMap::ring_cap(&CNames, &r.var));
            detach.push(format!("   if( {buf} ) {{ TA_Free( {buf} ); {buf} = NULL; }}"));
            detach.push(format!("   if( {cap} > reach ) reach = {cap};"));
        }
        for w in streaming::tape_covered_windows(m, &input) {
            let (buf, cap) = (streaming::NameMap::win_buf(&CNames, &w.var, &input), streaming::NameMap::win_cap(&CNames, &w.var));
            detach.push(format!("   if( {buf} ) {{ TA_Free( {buf} ); {buf} = NULL; }}"));
            detach.push(format!("   if( {cap} - 1 > reach ) reach = {cap} - 1;"));
        }
    }
    let mut seen = std::collections::BTreeSet::new();
    detach.retain(|l| seen.insert(l.clone()));
    let bar_args = streaming::input_array_names(func).join(", ");
    let out_args: String = func.outputs.iter().map(|x| x.name.clone()).collect::<Vec<_>>().join(", ");
    let unused_tape = "   (void)tape;\n   (void)tapeBase;\n   (void)tapeMask;\n";
    let event = registry.tape_event(&func.name.to_lowercase());
    let step_ev = if event { EventFrame::Hot } else { EventFrame::Whole };
    if event {
        emit_tape_event(o, func, models[0], &tape, registry, helpers, counter);
    }

    // --- StepTape -----------------------------------------------------------
    let _ = writeln!(o, "/* Private function, not in public API. */\n{}\n{{", step_tape_signature(func));
    if detach.is_empty() {
        o.push_str(unused_tape);
        let _ = writeln!(o, "   TA_{n}_StepImpl( sp, {bar_args}, {out_args} );");
    } else if let Some(dmp) = dual {
        emit_dual_frame_body(o, func, dmp, enums, registry, helpers, counter, StepFrame::Commit, Some(&tape));
    } else {
        let (mut decls, mut body) = (String::new(), String::new());
        emit_step_inner(&mut decls, &mut body, models[0], enums, registry, helpers, counter, 3, StepFrame::Commit, Some(&tape), step_ev);
        o.push_str(&decls);
        if !decls.is_empty() {
            let _ = writeln!(o);
        }
        o.push_str(&body);
    }
    let _ = writeln!(o, "   sp->outRangeCount++;\n}}\n");

    // --- PeekTape -----------------------------------------------------------
    let _ = writeln!(o, "/* Private function, not in public API. */\n{}\n{{", peek_tape_signature(func));
    if detach.is_empty() {
        o.push_str(unused_tape);
        let _ = writeln!(o, "   (void)TA_{n}_Peek( sp, {bar_args}, {out_args} );");
    } else {
        let mut frame = String::new();
        if let Some(dmp) = dual {
            emit_dual_frame_body(&mut frame, func, dmp, enums, registry, helpers, counter, StepFrame::Peek, Some(&tape));
        } else {
            let (mut decls, mut body) = (String::new(), String::new());
            emit_step_inner(&mut decls, &mut body, models[0], enums, registry, helpers, counter, 3, StepFrame::Peek, Some(&tape), step_ev);
            frame.push_str(&decls);
            if !decls.is_empty() {
                frame.push('\n');
            }
            frame.push_str(&body);
        }
        if !frame.contains("sp->") {
            o.push_str("   (void)sp;\n");
        }
        o.push_str(&frame);
    }
    let _ = writeln!(o, "}}\n");

    // --- TapeDetach ---------------------------------------------------------
    let _ = writeln!(o, "/* Private function, not in public API. */\n{}\n{{", tape_detach_signature(func));
    if detach.is_empty() {
        let _ = writeln!(o, "   (void)sp;\n   return 0;\n}}\n");
    } else {
        let _ = writeln!(o, "   int reach = 0;");
        for l in &detach {
            let _ = writeln!(o, "{l}");
        }
        let _ = writeln!(o, "   return reach;\n}}\n");
    }
}

/// State struct for a period bank (MAVP): the optional params, the bank of
/// per-period sub handles, the scratch the bank writes its outputs into, and
/// the tape of recent prices every slot reads its history from.
fn emit_period_bank_struct(o: &mut String, func: &FuncDef, plan: &streaming::PeriodBankPlan, event: bool) {
    let subty = format!("struct {}_Stream", callee_prefix(&plan.callee));
    let mut lines = handle_head_lines(func);
    lines.push(StructLine::typed(&VarType::Integer, "nBank", false));
    lines.push(StructLine::other(&format!("{subty} **"), "bank"));
    lines.push(StructLine::typed(&VarType::RealPointer, "scratch", false));
    lines.push(StructLine::typed(&VarType::Integer, "tapeMask", false));
    lines.push(StructLine::typed(&VarType::Integer, "tapePos", true));
    lines.push(StructLine::typed(&VarType::RealPointer, "tape", false));
    if event {
        lines.push(StructLine::Comment(format!("/* {BANK_COUNTDOWN_DOC} */")));
        lines.push(StructLine::typed(&VarType::Integer, BANK_COUNTDOWN, true));
    }
    render_state_struct(o, func, lines, &BTreeSet::new());
}

/// A period bank's countdown to its next tape event, when its callee has one.
pub const BANK_COUNTDOWN: &str = "bankEventCountdown";
const BANK_COUNTDOWN_DOC: &str = "Bank steps left before one lands on a tape event; 0 is always safe.";

/// Emit the period-bank stream section (MAVP): a moving average whose period
/// varies per bar. Open builds a bank of `maxPeriod - minPeriod + 1` sub-MA
/// streams (one per possible period, each seeded from history via the callee's
/// `OpenInternal`), then detaches each slot's copies of the price history in
/// favour of one shared tape (#445); Update writes the bar into the tape,
/// advances the whole bank in lockstep and outputs the slot the current bar's
/// clamped period selects; Peek previews only the selected slot; Close frees
/// the bank and the tape.
#[allow(clippy::too_many_lines)]
fn emit_period_bank(
    o: &mut String,
    func: &FuncDef,
    plan: &streaming::PeriodBankPlan,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
    enums: &HashMap<String, EnumDef>,
) {
    let n = uname(func);
    let pre = callee_prefix(&plan.callee); // e.g. TA_MA
    let subty = format!("struct {pre}_Stream");
    let min = &plan.min_param;
    let max = &plan.max_param;
    let price = &plan.price_input;
    let period = &plan.period_input;
    let out = &plan.output;
    let inputs = streaming::input_array_names(func);

    // Sub-open opt args in the callee's signature order.
    let open_opts: String = plan
        .callee_opts
        .iter()
        .map(|a| match a {
            streaming::PeriodBankArg::Period => format!("{min} + k"),
            streaming::PeriodBankArg::MAType => plan.matype_param.clone(),
        })
        .collect::<Vec<_>>()
        .join(", ");
    // MATypes whose value is the callee's batch over the tape tail keep no
    // bank: see streaming::window_evaluable.
    let window_labels = registry.window_labels(&func.name.to_lowercase());
    let windowed = !window_labels.is_empty();
    let matype = &plan.matype_param;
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
    // A window-mode Open starts from Lookback(max) like the bank does, so every
    // selected period's window must fit inside it; a band where one does not
    // falls back to the bank.
    let window_gate = |o: &mut String| {
        let _ = writeln!(o, "   window = TA_{n}_WindowMode( {matype} );");
        let _ = writeln!(o, "   if( {max} - {min} + 1 < {} ) window = 0;", crate::streaming::WINDOW_MIN_BAND);
        let _ = writeln!(o, "   if( window )");
        let _ = writeln!(o, "      for( k = 0; k < {max} - {min} + 1; k++ )");
        let _ = writeln!(
            o,
            "         if( {pre}_Lookback( {} ) > lookbackTotal ) {{ window = 0; break; }}",
            callee_args(&format!("{min} + k"), matype)
        );
    };
    let clamp = |o: &mut String, pad: &str, x: &str, h: &str| {
        let _ = writeln!(o, "{pad}cpReal = {x};");
        let _ = writeln!(o, "{pad}if( !(cpReal >= {h}{min}) ) cp = {h}{min};");
        let _ = writeln!(o, "{pad}else if( cpReal > {h}{max} ) cp = {h}{max};");
        let _ = writeln!(o, "{pad}else cp = (int)cpReal;");
    };
    // Every slot opened, then detached from its own history; the tape is sized
    // by the deepest lag any slot reads.
    let open_bank = |o: &mut String, anchor: &str, hist: &str| {
        let _ = writeln!(o, "\n   reach = 0;");
        let _ = writeln!(o, "   for( k = 0; k < sp->nBank; k++ )");
        let _ = writeln!(o, "   {{");
        let _ = writeln!(
            o,
            "      retCode = {pre}_OpenInternal( &sp->bank[k], {price}, {anchor}, {hist}, {open_opts}, &sp->scratch[k] );"
        );
        let _ = writeln!(o, "      if( retCode != TA_SUCCESS ) {{ TA_{n}_Close( sp ); return retCode; }}");
        let _ = writeln!(o, "      slotReach = {pre}_TapeDetach( sp->bank[k] );");
        let _ = writeln!(o, "      if( slotReach > reach ) reach = slotReach;");
        let _ = writeln!(o, "   }}");
        let _ = writeln!(o, "   retCode = TA_{n}_TapeOpen( sp, {price}, {hist}, reach );");
        let _ = writeln!(o, "   if( retCode != TA_SUCCESS ) {{ TA_{n}_Close( sp ); return retCode; }}");
    };
    let alloc_head = |o: &mut String| {
        let _ = writeln!(o, "\n   sp = (struct TA_{n}_Stream *)TA_Malloc( sizeof(*sp) );");
        let _ = writeln!(o, "   if( !sp ) return TA_ALLOC_ERR;");
        let _ = writeln!(o, "   memset( sp, 0, sizeof(*sp) );");
        for p in &func.optional_inputs {
            let _ = writeln!(o, "   sp->{0} = {0};", p.name);
        }
        let _ = writeln!(o, "   sp->nBank = {max} - {min} + 1;");
    };
    let alloc_bank = |o: &mut String| {
        let _ = writeln!(
            o,
            "   sp->bank = ({subty} **)TA_Malloc( sizeof({subty} *) * (size_t)sp->nBank );"
        );
        let _ = writeln!(o, "   if( !sp->bank ) {{ TA_Free( sp ); return TA_ALLOC_ERR; }}");
        let _ = writeln!(
            o,
            "   memset( sp->bank, 0, sizeof({subty} *) * (size_t)sp->nBank );"
        );
        let _ = writeln!(
            o,
            "   sp->scratch = (double *)TA_Malloc( sizeof(double) * (size_t)sp->nBank );"
        );
        let _ = writeln!(o, "   if( !sp->scratch ) {{ TA_{n}_Close( sp ); return TA_ALLOC_ERR; }}");
    };
    // One committed bar: into the tape, then through every slot.
    let event = registry.tape_event(&plan.callee);
    let step_bank = |o: &mut String, pad: &str, h: &str, bar: &str| {
        let _ = writeln!(o, "{pad}{h}tapePos = ({h}tapePos + 1) & {h}tapeMask;");
        let _ = writeln!(o, "{pad}{h}tape[{h}tapePos] = {bar};");
        let _ = writeln!(o, "{pad}tapeBase = {h}tapePos + {h}tapeMask + 1;");
        let _ = writeln!(o, "{pad}for( k = 0; k < {h}nBank; k++ )");
        let _ = writeln!(
            o,
            "{pad}   {pre}_StepTape( {h}bank[k], {h}tape, tapeBase, {h}tapeMask, {bar}, &{h}scratch[k] );"
        );
        if event {
            let c = format!("{h}{BANK_COUNTDOWN}");
            let sp = h.trim_end_matches("->");
            let _ = writeln!(o, "{pad}if( TA_UNLIKELY({c} == 0) )\n{pad}   {c} = TA_{n}_BankEvent( {sp}, tapeBase + 1 );\n{pad}else\n{pad}   {c}--;");
        }
    };

    // --- state struct -------------------------------------------------------
    emit_period_bank_struct(o, func, plan, event);

    // --- BankEvent ----------------------------------------------------------
    if event {
        let _ = writeln!(
            o,
            "/* Private function, not in public API. */\nstatic TA_COLD int TA_{n}_BankEvent( struct TA_{n}_Stream *sp, int tapeBase )\n{{"
        );
        let _ = writeln!(o, "   int k, steps, next = INT_MAX;\n");
        let _ = writeln!(o, "   for( k = 0; k < sp->nBank; k++ )\n   {{");
        let _ = writeln!(o, "      steps = {pre}_TapeEvent( sp->bank[k], sp->tape, tapeBase, sp->tapeMask );");
        let _ = writeln!(o, "      if( steps < next ) next = steps;\n   }}\n   return next;\n}}\n");
    }

    // --- TapeOpen -----------------------------------------------------------
    let _ = writeln!(
        o,
        "/* Private function, not in public API. */\nstatic TA_RetCode TA_{n}_TapeOpen( struct TA_{n}_Stream *sp, const double {price}[], int historyLen, int reach )\n{{"
    );
    let _ = writeln!(o, "   int size, b;\n");
    // Strictly above: at size == reach the deepest read lands on the current
    // bar's slot and returns the wrong bar with no other symptom.
    let _ = writeln!(o, "   size = 1;");
    let _ = writeln!(o, "   while( size <= reach ) size <<= 1;");
    let _ = writeln!(o, "   sp->tape = (double *)TA_Malloc( sizeof(double) * (size_t)size );");
    let _ = writeln!(o, "   if( !sp->tape ) return TA_ALLOC_ERR;");
    let _ = writeln!(o, "   memset( sp->tape, 0, sizeof(double) * (size_t)size );");
    let _ = writeln!(o, "   sp->tapeMask = size - 1;");
    let _ = writeln!(o, "   for( b = historyLen > size ? historyLen - size : 0; b < historyLen; b++ )");
    let _ = writeln!(o, "      sp->tape[b & sp->tapeMask] = {price}[b];");
    let _ = writeln!(o, "   sp->tapePos = (historyLen - 1) & sp->tapeMask;");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");

    if windowed {
        let _ = writeln!(o, "/* Private function, not in public API. */\nstatic int TA_{n}_WindowMode( int maType )\n{{");
        let _ = writeln!(o, "   switch( maType )\n   {{");
        for label in window_labels {
            if label == "*" {
                let _ = writeln!(o, "   default:\n      return 1;");
            } else {
                let _ = writeln!(o, "   case {}:", crate::backends::c::render_c_switch_label(label, enums));
            }
        }
        if !window_labels.iter().any(|l| l == "*") {
            let _ = writeln!(o, "      return 1;\n   default:\n      return 0;");
        }
        let _ = writeln!(o, "   }}\n}}\n");

        // The window is the `lb` committed bars before the incoming one, read
        // from the tape, then that bar: the same values, in the same order, as
        // the batch reads for it.
        let _ = writeln!(
            o,
            "/* Private function, not in public API. */\nstatic TA_RetCode TA_{n}_EvalWindow( const struct TA_{n}_Stream *sp, double {price}, int cp, double *{out} )\n{{"
        );
        let _ = writeln!(o, "   double localWin[32];");
        let _ = writeln!(o, "   double *win = localWin;");
        let _ = writeln!(o, "   int lb, i, wBeg, wNb;");
        let _ = writeln!(o, "   TA_RetCode retCode;\n");
        let _ = writeln!(o, "   lb = {pre}_Lookback( {} );", callee_args("cp", &format!("sp->{matype}")));
        let _ = writeln!(o, "   if( lb + 1 > 32 )\n   {{");
        let _ = writeln!(o, "      win = (double *)TA_Malloc( sizeof(double) * (size_t)(lb + 1) );");
        let _ = writeln!(o, "      if( !win ) return TA_ALLOC_ERR;\n   }}");
        let _ = writeln!(o, "   for( i = 0; i < lb; i++ )");
        let _ = writeln!(o, "      win[i] = sp->tape[(sp->tapePos + sp->tapeMask + 2 - lb + i) & sp->tapeMask];");
        let _ = writeln!(o, "   win[lb] = {price};");
        let _ = writeln!(
            o,
            "   retCode = {pre}( lb, lb, win, {}, &wBeg, &wNb, {out} );",
            callee_args("cp", &format!("sp->{matype}"))
        );
        let _ = writeln!(o, "   if( win != localWin ) TA_Free( win );");
        let _ = writeln!(o, "   return retCode;\n}}\n");

        // Out of Update's body, so the bank path keeps its frame. The tape takes
        // the bar only once the value exists: a failure changes nothing.
        let _ = writeln!(
            o,
            "/* Private function, not in public API. */\nstatic TA_RetCode TA_{n}_UpdateWindow( struct TA_{n}_Stream *stream, double {price}, double {period}, double *{out} )\n{{"
        );
        let _ = writeln!(o, "   int cp;\n   double cpReal, v;\n   TA_RetCode retCode;\n");
        clamp(o, "   ", period, "stream->");
        let _ = writeln!(o, "   retCode = TA_{n}_EvalWindow( stream, {price}, cp, &v );");
        let _ = writeln!(o, "   if( retCode != TA_SUCCESS ) return retCode;");
        let _ = writeln!(o, "   stream->tapePos = (stream->tapePos + 1) & stream->tapeMask;");
        let _ = writeln!(o, "   stream->tape[stream->tapePos] = {price};");
        let _ = writeln!(o, "   *{out} = v;");
        emit_cur_retain(o, "   ", "stream", func);
        emit_range_head_advance(o, "   ", "stream");
        let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
    }

    // --- OpenInternal -------------------------------------------------------
    let _ = writeln!(o, "/* Private function, not in public API. */\n{}\n{{", open_internal_signature(func));
    let _ = writeln!(o, "   struct TA_{n}_Stream *sp;");
    let _ = writeln!(o, "   int k, cp, lookbackTotal, subStart, reach, slotReach;");
    if windowed {
        let _ = writeln!(o, "   int window, wBeg, wNb;");
    }
    let _ = writeln!(o, "   double cpReal;");
    let _ = writeln!(o, "   TA_RetCode retCode;");
    let _ = writeln!(o, "\n   if( !stream ) return TA_BAD_PARAM;");
    let _ = writeln!(o, "   *stream = NULL;");
    o.push_str(index_pair_guards());
    o.push_str(&presence_guard(func, Frame::Open));
    o.push_str(&emit_opt_param_validation(func, "TA_BAD_PARAM", enums));
    // MAVP's own guard: an inverted [min,max] window is invalid (batch rejects).
    let _ = writeln!(o, "   if( {min} > {max} ) return TA_BAD_PARAM;");
    // Seed EVERY sub-MA at the SHARED max-period lookback, exactly as the batch
    // does: it clamps startIdx up to lookback(maxPeriod) and calls the callee
    // with that same start for every period. Seeding each sub at its OWN (smaller)
    // lookback would seed the recurrence from a different bar and diverge for
    // every period < maxPeriod (order-1 for recursive MAs, running-sum residue
    // for stable ones). This is the OpenInternal start-anchor seam (MACDEXT).
    let _ = writeln!(
        o,
        "   lookbackTotal = {pre}_Lookback( {max}, {matype} );",
        matype = plan.matype_param
    );
    let _ = writeln!(
        o,
        "   subStart = startIdx < lookbackTotal ? lookbackTotal : startIdx;"
    );
    // The bank is opened at `subStart`, so the history has to reach it. Without
    // this an anchor past the history publishes a negative count (and, where the
    // count is unsigned, underflows).
    let _ = writeln!(o, "   if( historyLen < subStart + 1 ) return TA_INSUFFICIENT_HISTORY;");
    alloc_head(o);
    if windowed {
        window_gate(o);
        let _ = writeln!(o, "   if( window )\n   {{");
        let _ = writeln!(o, "      retCode = TA_{n}_TapeOpen( sp, {price}, historyLen, lookbackTotal );");
        let _ = writeln!(o, "      if( retCode != TA_SUCCESS ) {{ TA_{n}_Close( sp ); return retCode; }}");
        clamp(o, "      ", &format!("{period}[historyLen - 1]"), "");
        let _ = writeln!(
            o,
            "      retCode = {pre}( historyLen - 1, historyLen - 1, {price}, {}, &wBeg, &wNb, {out} );",
            callee_args("cp", matype)
        );
        let _ = writeln!(o, "      if( retCode != TA_SUCCESS ) {{ TA_{n}_Close( sp ); return retCode; }}");
        let _ = writeln!(o, "   }}\n   else\n   {{");
    }
    alloc_bank(o);
    open_bank(o, "subStart", "historyLen");
    // Current output: the last history bar's clamped period selects the slot.
    let _ = writeln!(o);
    clamp(o, "   ", &format!("{period}[historyLen - 1]"), "");
    let _ = writeln!(o, "   *{out} = sp->scratch[cp - {min}];");
    if windowed {
        let _ = writeln!(o, "   }}");
    }
    // No out-param pair on the scalar open: `subStart` is the resolved
    // `max(startIdx, lookback)` the bank was opened at, which is the range's
    // start by definition.
    let _ = writeln!(o, "\n   sp->outRangeBegIdx = subStart;");
    let _ = writeln!(o, "   sp->outRangeCount = historyLen - subStart;");
    // The scalar open just wrote the clamped slot into the caller's
    // out-pointer; that is the value at the last committed bar.
    for out in &func.outputs {
        let name = &out.name;
        let _ = writeln!(o, "   sp->cur_{name} = *{name};");
    }
    let _ = writeln!(o, "\n   *stream = sp;");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
    let _ = registry;
    let _ = helpers;
    let _ = counter;
    emit_open_wrapper(o, func);

    // --- OpenAndFill --------------------------------------------------------
    // No per-bar output array exists to un-discard (the bank yields one selected
    // scalar per bar), so fill genuinely re-runs history: seed the bank at the
    // FIRST output bar (lookbackTotal), emit that bar, then replay the step over
    // the rest, selecting the clamped-period slot each bar. Each sub-MA's
    // (seed-on-prefix + step) trajectory is bit-exact to its own batch, so the
    // filled array equals batch(0, historyLen-1) by construction.
    let _ = writeln!(o, "{}\n{{", open_and_fill_signature(func));
    let _ = writeln!(o, "   struct TA_{n}_Stream *sp;");
    let _ = writeln!(o, "   int k, cp, lookbackTotal, t, reach, slotReach, tapeBase;");
    if windowed {
        let _ = writeln!(o, "   int window, t1, cp2, wBeg, wNb;");
    }
    let _ = writeln!(o, "   double cpReal;");
    let _ = writeln!(o, "   TA_RetCode retCode;");
    let _ = writeln!(o, "\n   if( !stream ) return TA_BAD_PARAM;");
    let _ = writeln!(o, "   *stream = NULL;");
    o.push_str(index_pair_guards());
    o.push_str(&presence_guard(func, Frame::OpenAndFill));
    let mut alias: Vec<String> = Vec::new();
    for inp in &inputs {
        alias.push(alias_term(out, inp));
    }
    if !alias.is_empty() {
        let _ = writeln!(o, "   if( {} ) return TA_BAD_PARAM;", alias.join(" || "));
    }
    o.push_str(&emit_opt_param_validation(func, "TA_BAD_PARAM", enums));
    let _ = writeln!(o, "   if( {min} > {max} ) return TA_BAD_PARAM;");
    let _ = writeln!(
        o,
        "   lookbackTotal = {pre}_Lookback( {max}, {matype} );",
        matype = plan.matype_param
    );
    let _ = writeln!(o, "   if( historyLen < lookbackTotal + 1 )");
    let _ = writeln!(o, "   {{");
    let _ = writeln!(o, "      *outBegIdx = 0;");
    let _ = writeln!(o, "      *outNBElement = 0;");
    let _ = writeln!(o, "      return TA_INSUFFICIENT_HISTORY;");
    let _ = writeln!(o, "   }}");
    alloc_head(o);
    if windowed {
        // One batch call per run of equal clamped periods.
        window_gate(o);
        let _ = writeln!(o, "   if( window )\n   {{");
        let _ = writeln!(o, "      for( t = lookbackTotal; t < historyLen; t = t1 + 1 )\n      {{");
        clamp(o, "         ", &format!("{period}[t]"), "");
        let _ = writeln!(o, "         for( t1 = t; t1 + 1 < historyLen; t1++ )\n         {{");
        let _ = writeln!(o, "            cp2 = cp;");
        clamp(o, "            ", &format!("{period}[t1 + 1]"), "");
        let _ = writeln!(o, "            if( cp != cp2 ) {{ cp = cp2; break; }}\n         }}");
        let _ = writeln!(
            o,
            "         retCode = {pre}( t, t1, {price}, {}, &wBeg, &wNb, &{out}[t - lookbackTotal] );",
            callee_args("cp", matype)
        );
        let _ = writeln!(o, "         if( retCode != TA_SUCCESS ) {{ TA_{n}_Close( sp ); return retCode; }}\n      }}");
        let _ = writeln!(o, "      retCode = TA_{n}_TapeOpen( sp, {price}, historyLen, lookbackTotal );");
        let _ = writeln!(o, "      if( retCode != TA_SUCCESS ) {{ TA_{n}_Close( sp ); return retCode; }}");
        let _ = writeln!(o, "   }}\n   else\n   {{");
    }
    alloc_bank(o);
    // Seed each sub-MA at the first output bar (lookbackTotal), NOT the last.
    open_bank(o, "lookbackTotal", "lookbackTotal + 1");
    // First output bar (lookbackTotal), then replay the remaining history.
    let _ = writeln!(o);
    clamp(o, "   ", &format!("{period}[lookbackTotal]"), "");
    let _ = writeln!(o, "   {out}[0] = sp->scratch[cp - {min}];");
    let _ = writeln!(o, "\n   for( t = lookbackTotal + 1; t < historyLen; t++ )");
    let _ = writeln!(o, "   {{");
    step_bank(o, "      ", "sp->", &format!("{price}[t]"));
    clamp(o, "      ", &format!("{period}[t]"), "");
    let _ = writeln!(o, "      {out}[t - lookbackTotal] = sp->scratch[cp - {min}];");
    let _ = writeln!(o, "   }}");
    if windowed {
        let _ = writeln!(o, "   }}");
    }
    let _ = writeln!(o, "\n   *outBegIdx = lookbackTotal;");
    let _ = writeln!(o, "   *outNBElement = historyLen - lookbackTotal;");
    emit_range_head_capture(o, "   ");
    emit_cur_capture(o, "   ", func, false);
    let _ = writeln!(o, "   *stream = sp;");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");

    // --- Update -------------------------------------------------------------
    let _ = writeln!(o, "{}\n{{", update_signature(func));
    let _ = writeln!(o, "   int k, cp, tapeBase;");
    let _ = writeln!(o, "   double cpReal;");
    // inPeriods is in the bar check too: a non-finite period would reach `(int)`,
    // and the conversion of NaN or an infinity to int is undefined behaviour.
    o.push_str(&step_prologue(func, Frame::Step, true));
    if windowed {
        let _ = writeln!(o, "   if( !stream->bank ) return TA_{n}_UpdateWindow( stream, {price}, {period}, {out} );");
    }
    step_bank(o, "   ", "stream->", price);
    clamp(o, "   ", period, "stream->");
    let _ = writeln!(o, "   *{out} = stream->scratch[cp - stream->{min}];");
    emit_cur_retain(o, "   ", "stream", func);
    emit_range_head_advance(o, "   ", "stream");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");

    // --- Peek ---------------------------------------------------------------
    // Only the SELECTED slot is peeked: the other slots' next values are not the
    // output for this bar, and peeking is non-committing per sub-handle.
    let _ = writeln!(o, "{}\n{{", peek_signature(func));
    let _ = writeln!(o, "   int cp;");
    let _ = writeln!(o, "   double cpReal;");
    o.push_str(&step_prologue(func, Frame::Step, false));
    clamp(o, "   ", period, "stream->");
    if windowed {
        let _ = writeln!(o, "   if( !stream->bank ) return TA_{n}_EvalWindow( stream, {price}, cp, {out} );");
    }
    let _ = writeln!(
        o,
        "   {pre}_PeekTape( stream->bank[cp - stream->{min}], stream->tape, ((stream->tapePos + 1) & stream->tapeMask) + stream->tapeMask + 1, stream->tapeMask, {price}, {out} );"
    );
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");

    // --- Close --------------------------------------------------------------
    let _ = writeln!(o, "{}\n{{", close_signature(func));
    let _ = writeln!(o, "   int k;");
    let _ = writeln!(o, "   if( stream )");
    let _ = writeln!(o, "   {{");
    let _ = writeln!(o, "      if( stream->bank )");
    let _ = writeln!(o, "      {{");
    let _ = writeln!(o, "         for( k = 0; k < stream->nBank; k++ )");
    let _ = writeln!(o, "            if( stream->bank[k] ) {pre}_Close( stream->bank[k] );");
    let _ = writeln!(o, "         TA_Free( stream->bank );");
    let _ = writeln!(o, "      }}");
    let _ = writeln!(o, "      if( stream->scratch ) TA_Free( stream->scratch );");
    let _ = writeln!(o, "      if( stream->tape ) TA_Free( stream->tape );");
    let _ = writeln!(o, "      TA_Free( stream );");
    let _ = writeln!(o, "   }}");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

/// One Open arm: the transcribed batch body region + live state capture,
/// wrapped in a `{ ... }` block ending in `emit_open_tail` (publish + return).
/// The single-model [`emit_open`] calls it once on `model.body`; the dual-mode
/// Open calls it once per arm on `prologue ++ selected-arm-body`, inside the
/// predicate `if/else`. Does NOT close the enclosing `OpenInternal` (the caller
/// owns that and the public wrapper).
#[allow(clippy::too_many_arguments)]
fn emit_open_arm(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    body: &[Statement],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let n = uname(func);
    // --- transcribed batch body ----------------------------------------------
    let _ = writeln!(o, "\n   {{");
    let selected = super::eager_select::rewrite(body, &super::eager_select::Declared::of(func), &func.outputs, helpers);
    let open_body = build_open_body_from(model, &selected);
    let reload = super::common::reload_coefficient_assigns(&open_body);
    let render = |stmts: &[Statement]| {
        let mut c = String::new();
        for s in stmts {
            c.push_str(&super::c::render_open_statement(s, 6, &reload, enums, registry, helpers, counter));
        }
        c
    };
    let lay_out = |c: &str| super::eager_select::lay_out(c, true);
    let copies = super::c::range_type_copies(&open_body, func);
    let (head_c, arms_c) = match &copies {
        Some(copies) => {
            let head_c = render(&copies.head);
            let count = counter.get();
            let arms_c: Vec<String> = copies
                .arms
                .iter()
                .map(|arm| {
                    counter.set(count);
                    render(&arm.body)
                })
                .collect();
            (head_c, arms_c)
        }
        None => (render(&open_body), Vec::new()),
    };
    let open_settings = crate::candle_settings::detect_candle_settings(body);
    if !open_settings.is_empty() {
        let as_written = lay_out(&format!("{head_c}{}", arms_c.last().map_or("", String::as_str)));
        o.push_str(&emit_used_candle_unpacking(&open_settings, &as_written, 6));
    }
    o.push_str(&lay_out(&head_c));

    // --- state capture --------------------------------------------------------
    let mut capture = String::new();
    let _ = writeln!(capture, "\n      /* Capture the live batch state into the handle. */");
    capture.push_str(&alloc_and_capture(
        func, model, "      ", /*with_state=*/ true, "", registry, helpers, counter,
    ));
    for lag in &model.lags {
        for k in 1..=lag.depth {
            let _ = writeln!(
                capture,
                "      sp->{} = {}[historyLen - {k}];",
                StreamModel::lag_field(&lag.array, k),
                lag.array
            );
        }
    }
    emit_circ_capture(&mut capture, model, &n);
    emit_open_tail(&mut capture, func);
    match &copies {
        Some(copies) => {
            for (k, (arm, arm_c)) in copies.arms.iter().zip(&arms_c).enumerate() {
                o.push_str(&super::c::open_range_type_arm(k, arm, "      "));
                o.push_str(&lay_out(arm_c));
                o.push_str(&capture);
                o.push_str("      }\n");
            }
        }
        None => o.push_str(&capture),
    }
    let _ = writeln!(o, "   }}");
}

/// Circ capture: allocate + copy the live batch buffers (contents AND
/// rotation phase), freeing them on every path. Failure returns must ALSO
/// free the still-live batch buffers (their top-level CIRCBUF_DESTROY was
/// withheld so the capture below can read them).
fn emit_circ_capture(o: &mut String, model: &StreamModel, n: &str) {
    let free_batch = free_batch_storages(model);
    for circ in model.circs() {
        let id = &circ.id;
        let _ = writeln!(o, "      sp->cbSize_{id} = maxIdx_{id} + 1;");
        let _ = writeln!(
            o,
            "      if( sp->cbSize_{id} < 1 || {bars} > historyLen + 1 ) {{ {free_batch}TA_{n}_ReleaseImpl( sp ); return TA_INTERNAL_ERROR({eid}); }}",
            bars = circ.bars(&format!("sp->cbSize_{id}")),
            eid = crate::internal_error_ids::site(&format!("cbsize.{id}"))
        );
        for (storage, ty) in circ_storages(circ) {
            let et = if matches!(ty, crate::ir::VarType::Integer) { "int" } else { "double" };
            let _ = writeln!(
                o,
                "      sp->cb_{storage} = ({et} *)TA_Malloc( sizeof({et}) * (size_t)sp->cbSize_{id} );"
            );
            let _ = writeln!(o, "      if( !sp->cb_{storage} ) {{ {free_batch}TA_{n}_ReleaseImpl( sp ); return TA_ALLOC_ERR; }}");
            // Live copy: contents AND rotation phase, straight from the
            // batch's own buffer (ring-ORDER constraint by construction).
            let _ = writeln!(
                o,
                "      memcpy( sp->cb_{storage}, {storage}, sizeof({et}) * (size_t)sp->cbSize_{id} );"
            );
        }
    }
    if !free_batch.is_empty() {
        let _ = writeln!(o, "      {free_batch}");
    }
}

/// Final lines of Open's success path: out values, handle publish, return.
/// Scalar returns the last history value per output; Fill has already written
/// the whole array plus `*outBegIdx`/`*outNBElement` in the transcribed body,
/// so it only publishes the handle.
fn emit_open_tail(o: &mut String, func: &FuncDef) {
    emit_range_head_capture(o, "      ");
    emit_cur_capture(o, "      ", func, true);
    let _ = writeln!(o, "      *stream = sp;");
    let _ = writeln!(o, "      return TA_SUCCESS;");
}

/// Cleanup prefix for a capture-failure return (composed Open: close subs +
/// free scratch before releasing the half-built handle). Formatted as
/// statements or empty.
fn pre_fail_stmt(pre_fail: &str) -> String {
    if pre_fail.is_empty() {
        String::new()
    } else {
        format!("{pre_fail}; ")
    }
}

/// A derived ring stores one scalar per bar, so `open` cannot memcpy a raw
/// column into it -- it has to evaluate the expression over the history. The
/// expression is rendered with every array read re-indexed to `idx_var`, the
/// fill loop's counter (#229).
fn derived_fill_expr(
    dr: &streaming::DerivedRing,
    idx_var: &str,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) -> String {
    super::c::render_expression_stream_candles(&streaming::derived_fill_value(dr, idx_var), registry, helpers, counter)
}

/// Emit one ring's per-slot allocation and its open-time fill. Split out of
/// `alloc_and_capture` because the derived case (#229) turned the fill from a
/// single `memcpy` into three shapes and pushed that function past the
/// line limit.
fn emit_ring_slots(
    s: &mut String,
    ring: &streaming::RingSpec,
    v: &str,
    pad: &str,
    fail: &str,
    with_state: bool,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    for arr in &ring.arrays {
        let _ = writeln!(
            s,
            "{pad}  sp->ring_{v}_{arr} = (double *)TA_Malloc( sizeof(double) * allocN );"
        );
        let _ = writeln!(s, "{pad}  if( !sp->ring_{v}_{arr} ) {fail}");
        if with_state {
            // A derived ring holds f(bar), not a raw column, so both fill
            // shapes evaluate the expression per bar instead of copying.
            let fill_val = ring
                .derived
                .as_ref()
                .map(|dr| derived_fill_expr(dr, "fillJ", registry, helpers, counter));
            if ring.back > 0 {
                let rhs = fill_val.clone().unwrap_or_else(|| format!("{arr}[fillJ]"));
                let _ = writeln!(s, "{pad}  {{ int fillJ;");
                let _ = writeln!(
                    s,
                    "{pad}    for( fillJ = historyLen - sp->ringCap_{v}; fillJ < historyLen; fillJ++ )"
                );
                let _ = writeln!(
                    s,
                    "{pad}       sp->ring_{v}_{arr}[fillJ % sp->ringCap_{v}] = {rhs};"
                );
                let _ = writeln!(s, "{pad}  }}");
            } else if let Some(rhs) = fill_val {
                let _ = writeln!(s, "{pad}  {{ int fillJ;");
                let _ = writeln!(
                    s,
                    "{pad}    for( fillJ = historyLen - sp->ringCap_{v}; fillJ < historyLen; fillJ++ )"
                );
                let _ = writeln!(
                    s,
                    "{pad}       sp->ring_{v}_{arr}[fillJ - (historyLen - sp->ringCap_{v})] = {rhs};"
                );
                let _ = writeln!(s, "{pad}  }}");
            } else {
                let _ = writeln!(
                    s,
                    "{pad}  memcpy( sp->ring_{v}_{arr}, {arr} + (historyLen - sp->ringCap_{v}), sizeof(double) * (size_t)sp->ringCap_{v} );"
                );
            }
        } else {
            // Identity path never reads the ring, but Peek's mirror
            // memcpy must not copy uninitialized heap (MSan).
            let _ = writeln!(
            s,
                "{pad}  memset( sp->ring_{v}_{arr}, 0, sizeof(double) * allocN );"
            );
        }
    }
}

/// `sp = TA_Malloc(...); memset; param/extra capture[; state capture]` at the
/// given indent. memset keeps unused fields (identity path) deterministic
/// and NULLs the ring pointers so `ReleaseImpl` is safe mid-allocation.
///
/// Rings: `with_state == true` is the normal path — capacity is captured
/// NUMERICALLY from the still-live batch locals (`cursor - var`,
/// loop-invariant), buffers are filled from the history tail (phase-free
/// trailing reads only; CIRCBUF-order functions are a later tranche), and
/// Peek's scratch mirrors are pre-allocated. On the identity path
/// (`with_state == false`) capacities are zero and a 1-slot buffer keeps any
/// read and Peek's mirror copy in bounds.
#[allow(clippy::too_many_lines)]
fn alloc_and_capture(
    func: &FuncDef,
    model: &StreamModel,
    pad: &str,
    with_state: bool,
    pre_fail: &str,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) -> String {
    let n = uname(func);
    let pre = pre_fail_stmt(pre_fail);
    let mut s = String::new();
    let _ = writeln!(
        s,
        "{pad}sp = (struct TA_{n}_Stream *)TA_Malloc( sizeof(*sp) );"
    );
    // Circ models: the batch's own circular buffer is still live here (its
    // top-level destroy was withheld for the capture) — free it on failure.
    let sp_fail: String = if with_state && !model.circs().is_empty() {
        free_batch_storages(model)
    } else {
        String::new()
    };
    let _ = writeln!(s, "{pad}if( !sp ) {{ {pre}{sp_fail}return TA_ALLOC_ERR; }}");
    let _ = writeln!(s, "{pad}memset( sp, 0, sizeof(*sp) );");
    for p in &func.optional_inputs {
        let _ = writeln!(s, "{pad}sp->{0} = {0};", p.name);
    }
    for (name, _) in &func.private_extra_params {
        let _ = writeln!(s, "{pad}sp->{name} = {name};");
    }
    if with_state {
        for name in &model.out_feedback {
            // The previous-output carry reads the last element just written
            // (outNBElement is set to the output count immediately above). At
            // stride 0 that resolves to slot 0 -- the scalar sink -- so this is
            // one expression for both callers.
            let idx = stride_index("*outNBElement - 1");
            let _ = writeln!(s, "{pad}sp->lastOut_{name} = {name}[{idx}];");
        }
        for (name, ty) in &model.state {
            if model.parity.as_ref().is_some_and(|p| &p.field == name) {
                // Synthetic parity field: SEEDED (not captured from a batch
                // local) to the next bar's parity — the batch replay processed
                // bars 0..historyLen-1, so the next update handles bar
                // historyLen. Flipped each update (see build_transition).
                let _ = writeln!(s, "{pad}sp->{name} = historyLen % 2;");
            } else if let Some(seed) = periodic::mask_seed(model, name) {
                let _ = writeln!(s, "{pad}sp->{name} = {seed};");
            } else if matches!(
                ty,
                VarType::RealArray(_) | VarType::IntArray(_)
            ) {
                let _ = writeln!(
                    s,
                    "{pad}memcpy( sp->{name}, {name}, sizeof( sp->{name} ) );"
                );
            } else {
                let _ = writeln!(s, "{pad}sp->{name} = {name};");
            }
        }
    }
    let fail = if model.rings().is_empty() {
        String::new()
    } else {
        format!("{{ {pre}{sp_fail}TA_{n}_ReleaseImpl( sp ); return TA_ALLOC_ERR; }}")
    };
    for ring in model.rings() {
        let v = &ring.var;
        let back = ring.back;
        if with_state {
            if back > 0 {
                let _ = writeln!(s, "{pad}sp->ringLag_{v} = (int)({} - {v});", model.cursor);
                let _ = writeln!(
                    s,
                    "{pad}sp->ringCap_{v} = sp->ringLag_{v} + {};",
                    back + 1
                );
                let _ = writeln!(
                    s,
                    "{pad}if( sp->ringLag_{v} < {fwd} || sp->ringCap_{v} > historyLen ) {{ {pre}{sp_fail}TA_{n}_ReleaseImpl( sp ); return TA_INTERNAL_ERROR({eid}); }}",
                    fwd = ring.fwd,
                    eid = crate::internal_error_ids::site(&format!("ringlag.{v}"))
                );
            } else {
                let _ = writeln!(s, "{pad}sp->ringCap_{v} = (int)({} - {v});", model.cursor);
                let _ = writeln!(
                    s,
                    "{pad}if( sp->ringCap_{v} < {min} || sp->ringCap_{v} > historyLen ) {{ {pre}{sp_fail}TA_{n}_ReleaseImpl( sp ); return TA_INTERNAL_ERROR({eid}); }}",
                    min = i32::from(ring.lag_ge1),
                    eid = crate::internal_error_ids::site(&format!("ringcap.{v}"))
                );
            }
            for win in &ring.served {
                let cap = render_expression(&streaming::served_cap_floor(ring, win), registry, helpers, counter);
                let _ = writeln!(
                    s,
                    "{pad}if( sp->ringCap_{v} < (int)({cap}) ) {{ {pre}{sp_fail}TA_{n}_ReleaseImpl( sp ); return TA_INTERNAL_ERROR({eid}); }}",
                    eid = crate::internal_error_ids::site(&format!("winring.{}", win.var))
                );
            }
        } else if back > 0 {
            let _ = writeln!(s, "{pad}sp->ringLag_{v} = 0;");
            let _ = writeln!(s, "{pad}sp->ringCap_{v} = {};", back + 1);
        } else {
            let _ = writeln!(s, "{pad}sp->ringCap_{v} = 0;");
        }
        let _ = writeln!(
            s,
            "{pad}{{ size_t allocN = (size_t)(sp->ringCap_{v} > 0 ? sp->ringCap_{v} : 1);"
        );
        emit_ring_slots(
            &mut s, ring, v, pad, &fail, with_state, registry, helpers, counter,
        );
        let _ = writeln!(s, "{pad}}}");
        if ring.back > 0 && with_state {
            let _ = writeln!(s, "{pad}sp->ringPos_{v} = historyLen % sp->ringCap_{v};");
        } else {
            let _ = writeln!(s, "{pad}sp->ringPos_{v} = 0;");
        }
    }
    for win in model.windows() {
        let v = &win.var;
        if with_state {
            let cap = render_expression(&win.cap, registry, helpers, counter);
            let _ = writeln!(s, "{pad}sp->winCap_{v} = (int)({cap});");
        } else {
            // Identity path: window untouched by the transition's identity
            // branch; keep a deterministic 1-slot buffer.
            let _ = writeln!(s, "{pad}sp->winCap_{v} = 1;");
        }
        let _ = writeln!(
            s,
            "{pad}if( sp->winCap_{v} < 1 || sp->winCap_{v} > historyLen ) {{ {pre}{sp_fail}TA_{n}_ReleaseImpl( sp ); return TA_INTERNAL_ERROR({eid}); }}",
            eid = crate::internal_error_ids::site(&format!("wincap.{v}"))
        );
        for arr in &win.arrays {
            let _ = writeln!(
                s,
                "{pad}sp->win_{v}_{arr} = (double *)TA_Malloc( sizeof(double) * {} );",
                win.slots(&format!("(size_t)sp->winCap_{v}"))
            );
            let _ = writeln!(s, "{pad}if( !sp->win_{v}_{arr} ) {{ {pre}{sp_fail}TA_{n}_ReleaseImpl( sp ); return TA_ALLOC_ERR; }}");
            // Fill with the history tail: slot cap-1 = last bar, so the next
            // update writes the new bar at pos 0 and (pos+cap-w)%cap walks
            // back w bars. No update reads an upper slot before it is written;
            // the second copy only makes a clone's bytes defined.
            if with_state {
                let _ = writeln!(
                    s,
                    "{pad}memcpy( sp->win_{v}_{arr}, {arr} + (historyLen - sp->winCap_{v}), sizeof(double) * (size_t)sp->winCap_{v} );"
                );
                if win.twice {
                    let _ = writeln!(
                        s,
                        "{pad}memcpy( sp->win_{v}_{arr} + sp->winCap_{v}, sp->win_{v}_{arr}, sizeof(double) * (size_t)sp->winCap_{v} );"
                    );
                }
            } else {
                let upper = if win.twice { format!("sp->win_{v}_{arr}[1] = ") } else { String::new() };
                let _ = writeln!(s, "{pad}sp->win_{v}_{arr}[0] = {upper}0.0;");
            }
        }
        let _ = writeln!(s, "{pad}sp->winPos_{v} = 0;");
    }
    if let Some(ex) = model.extrema() {
        if with_state {
            let _ = writeln!(
                s,
                "{pad}sp->xCap = (int)({} - {}) + 1;",
                model.cursor, ex.trailing
            );
        } else {
            let _ = writeln!(s, "{pad}sp->xCap = 1;");
        }
        let _ = writeln!(
            s,
            "{pad}if( sp->xCap < 1 || sp->xCap > historyLen ) {{ {pre}{sp_fail}TA_{n}_ReleaseImpl( sp ); return TA_INTERNAL_ERROR({eid}); }}",
            eid = crate::internal_error_ids::site("extrema")
        );
        // The slot map is a mask, so the ring is allocated at the next power of
        // two at or above the logical capacity: `idx & xMask` then equals
        // `idx % xPhys`, still injective over any xCap consecutive bars.
        let _ = writeln!(s, "{pad}sp->xPhys = 1;");
        let _ = writeln!(s, "{pad}while( sp->xPhys < sp->xCap ) sp->xPhys <<= 1;");
        let _ = writeln!(s, "{pad}sp->xMask = sp->xPhys - 1;");
        for arr in &ex.arrays {
            let _ = writeln!(
                s,
                "{pad}sp->x_{arr} = (double *)TA_Malloc( sizeof(double) * (size_t)sp->xPhys );"
            );
            let _ = writeln!(s, "{pad}if( !sp->x_{arr} ) {{ {pre}{sp_fail}TA_{n}_ReleaseImpl( sp ); return TA_ALLOC_ERR; }}");
        }
        if with_state {
            // Absolute slots: bar j lives at j % cap (matches the automaton's
            // absolute-index reads; a plain tail memcpy would break phase).
            let _ = writeln!(s, "{pad}{{ int fillJ;");
            let _ = writeln!(
                s,
                "{pad}  for( fillJ = historyLen - sp->xCap; fillJ < historyLen; fillJ++ )"
            );
            let _ = writeln!(s, "{pad}  {{");
            for arr in &ex.arrays {
                let _ = writeln!(s, "{pad}     sp->x_{arr}[fillJ & sp->xMask] = {arr}[fillJ];");
            }
            let _ = writeln!(s, "{pad}  }}");
            let _ = writeln!(s, "{pad}}}");
        }
    }
    s
}

/// CIRCBUF storage is a hoisted declaration in batch (the Prolog renders
/// empty in statement position) — replicate the hoist in Open so the
/// transcribed Init/uses compile.
/// The param==1 identity fast path in Open (mirrors the batch's explicit
/// path; min_history holds here too — lookback folds in the ambient
/// unstable period, so period==1 with K>0 still requires K+1 bars).
fn emit_identity_fast_path(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let n = uname(func);
    if let Some(idp) = &model.identity {
        let cond = render_expression(&idp.condition, registry, helpers, counter);
        let lookback_args: Vec<String> =
            func.optional_inputs.iter().map(|p| p.name.clone()).collect();
        let lb_call = format!("TA_{n}_Lookback( {} )", lookback_args.join(", "));
        let _ = writeln!(o, "\n   if( {cond} )\n   {{");
        // batch( startIdx, .. ) begins at max(startIdx, lookback), and the
        // anchored `_Open*Internal` variants are the batch call over that same
        // range. The public entry points pass 0, so this is a no-op for them —
        // it is the composition seams that were reporting (and filling) from
        // the raw lookback. The dispatch tier already clamped here; the loop
        // tier did not, and the #241 range leg is what first caught it.
        let _ = writeln!(o, "      int fillLb = {lb_call};");
        let _ = writeln!(o, "      if( startIdx > fillLb ) fillLb = startIdx;");
        let _ = writeln!(o, "      if( historyLen < fillLb + 1 )");
        let _ = writeln!(o, "      {{");
        let _ = writeln!(o, "         *outBegIdx = 0;");
        let _ = writeln!(o, "         *outNBElement = 0;");
        let _ = writeln!(o, "         return TA_INSUFFICIENT_HISTORY;");
        let _ = writeln!(o, "      }}");
        o.push_str(&alloc_and_capture(
            func, model, "      ", /*with_state=*/ false, "", registry, helpers, counter,
        ));
        // Fill the whole identity range: output j maps to input bar
        // (lookback + j), 0 <= j < historyLen - lookback — batch(0,len-1) for the
        // identity param (a shifted copy; bit-exact by construction).
        //
        // Stride 0 short-circuits to the last bar instead of running the loop.
        // It would be CORRECT to let it run (every iteration rewrites slot 0 and
        // the last one leaves the right value), but the scalar Open would then
        // be O(history) where it is O(1) — a whole-history loop whose only
        // surviving effect is its final store. `outStride` is a literal at both
        // call sites, so this branch folds away in each.
        let _ = writeln!(o, "      {{");
        let _ = writeln!(o, "         int fillIdx;");
        let _ = writeln!(o, "         *outBegIdx = fillLb;");
        let _ = writeln!(o, "         *outNBElement = historyLen - fillLb;");
        let _ = writeln!(o, "         if( {OUT_STRIDE} )");
        let _ = writeln!(o, "         {{");
        let _ = writeln!(o, "            for( fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++ )");
        let _ = writeln!(o, "            {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "               {out}[fillIdx] = {inp}[fillLb + fillIdx];");
        }
        let _ = writeln!(o, "            }}");
        let _ = writeln!(o, "         }}");
        let _ = writeln!(o, "         else");
        let _ = writeln!(o, "         {{");
        for (out, inp) in &idp.pairs {
            let _ = writeln!(o, "            {out}[0] = {inp}[historyLen - 1];");
        }
        let _ = writeln!(o, "         }}");
        let _ = writeln!(o, "      }}");
        emit_range_head_capture(o, "      ");
    emit_cur_capture(o, "      ", func, true);
        let _ = writeln!(o, "      *stream = sp;");
        let _ = writeln!(o, "      return TA_SUCCESS;");
        let _ = writeln!(o, "   }}");
    }
}

/// Open's argument validation: NULL checks, minimum history, and the same
/// optional-parameter default-substitution/range checks the batch uses.
/// Fill mode additionally requires the batch output triplet non-NULL and forbids
/// any output aliasing an input or another output — not because it would compute
/// the wrong answer (measured: it does not), but because the margin between the
/// fill's writes and the capture's seed reads is unasserted (rule rS6; #108). The
/// scalar path writes only caller scalars and never has the question.
fn emit_open_validation(o: &mut String, func: &FuncDef, enums: &HashMap<String, EnumDef>) {
    let _ = writeln!(o, "\n   if( !stream ) return TA_BAD_PARAM;");
    let _ = writeln!(o, "   *stream = NULL;");
    o.push_str(index_pair_guards());
    o.push_str(&presence_guard(func, Frame::Open));
    // The out-meta NULL checks and the output-aliasing rejections are FILL-only
    // and live in `emit_open_and_fill_wrapper`: only the fill path writes the
    // caller's arrays, and only it can therefore have an output alias an input
    // or another output (#108/#130). `Open`'s sinks are this call's own stack
    // slots.
    o.push_str(&emit_opt_param_validation(func, "TA_BAD_PARAM", enums));
    emit_anchor_guard(o);
}

/// The anchor has to land inside the history.
///
/// This is the batch prologue's `(endIdx < startIdx)` rejection, which the
/// streaming prologue never had. It matters because only 137 of the 174
/// transcribed `_OpenImpl` bodies carry TA-Lib's "make sure there is still
/// something to evaluate" preamble — a function with no lookback has nothing to
/// clamp `startIdx` up to, so the transcription has no such check and the batch
/// tier caught the case in its prologue instead. The remaining 37 compute
/// `nbBar = endIdx - startIdx + 1` and then run `while( nbBar != 0 )`, so a
/// negative count never reaches zero: the loop walks off the end of both the
/// inputs and the output (an ASan stack-buffer-overflow inside
/// `TA_AD_OpenImpl`, and a `usize` underflow panic in Rust).
///
/// Emitting it here rather than per-body is what makes it total, and it cannot
/// change any behaviour that was already defined: the preamble's clamp only
/// ever moves `startIdx` UP, so `startIdx > endIdx` before the clamp implies it
/// after — this fires exactly where that preamble would have, returns the same
/// code, and writes the same out-meta. For the public entry points (`startIdx`
/// 0) it is rule rS7 for an empty history, after the presence and parameter
/// checks. Keep it `>=`: `startIdx > historyLen - 1` overflows at `INT_MIN`.
///
/// A negative `startIdx` is deliberately NOT rejected here: no caller in the
/// tree can produce one (every call site passes a literal `0`, a pass-through
/// of an already-validated anchor, or MAVP's `subStart`), and Rust types the
/// parameter `usize`, so a guard for it would be unreachable in C and
/// inexpressible in the backend it would have to match.
fn emit_anchor_guard(o: &mut String) {
    let _ = writeln!(o, "   if( startIdx >= historyLen )");
    let _ = writeln!(o, "   {{");
    let _ = writeln!(o, "      *outBegIdx = 0;");
    let _ = writeln!(o, "      *outNBElement = 0;");
    let _ = writeln!(o, "      return TA_INSUFFICIENT_HISTORY;");
    let _ = writeln!(o, "   }}");
}

/// `if (buf != &local_buf[0]) TA_Free(buf);` for every batch circ storage that
/// can be on the heap — the frees a failure path owes for the withheld
/// top-level destroys.
fn free_batch_storages(model: &StreamModel) -> String {
    let mut s = String::new();
    for (storage, _) in model.circs().iter().filter(|c| c.runtime_init).flat_map(circ_storages) {
        // Braced: these are emitted several to a line, and an unbraced body
        // makes the next `if` read as guarded (-Wmisleading-indentation).
        let _ = write!(s, "if( {storage} != &local_{storage}[0] ) {{ TA_Free( {storage} ); }} ");
    }
    s
}

fn emit_circ_hoist(o: &mut String, func: &FuncDef, circs: &[CircState]) {
    for circ in circs {
        for (storage, ty) in circ_storages(circ) {
            let et = if matches!(ty, crate::ir::VarType::Integer) { "int" } else { "double" };
            let _ = writeln!(o, "   {et} local_{storage}[{}];", circ_static_size(func, &circ.id));
            let _ = writeln!(o, "   {et} *{storage};");
        }
        let _ = writeln!(o, "   int {}_Idx;", circ.id);
        let _ = writeln!(o, "   int maxIdx_{};", circ.id);
    }
}

/// Static stack capacity of a CIRCBUF, from its Prolog in the batch body.
fn circ_static_size(func: &FuncDef, id: &str) -> i64 {
    fn find(stmts: &[Statement], id: &str) -> Option<i64> {
        for st in stmts {
            match st {
                Statement::CircBuf(crate::ir::CircBuf::Prolog {
                    id: pid,
                    static_size,
                    ..
                }) if pid == id => return Some(*static_size),
                Statement::While { body, .. }
                | Statement::DoWhile { body, .. }
                | Statement::For { body, .. }
                | Statement::Block { body } => {
                    if let Some(v) = find(body, id) {
                        return Some(v);
                    }
                }
                Statement::If {
                    then_body,
                    else_body,
                    ..
                } => {
                    if let Some(v) = find(then_body, id).or_else(|| find(else_body, id)) {
                        return Some(v);
                    }
                }
                _ => {}
            }
        }
        None
    }
    find(func.stream_source(), id).expect("circbuf prolog present for referenced id")
}

/// Transcribe a batch body region for Open: out-param pointers → dummies,
/// output-array writes → `lastValue_*`, early returns mapped (no-data success →
/// TA_BAD_PARAM; error codes verbatim), final return dropped so control falls
/// through to the state capture. The loop tier passes `model.body`; dual-mode
/// passes `prologue ++ selected-arm-body` (not `model.body`), so the region is
/// an explicit parameter. Output redirection / early-return mapping / state
/// zero-init use `model`'s outputs, out-feedback, and state.
fn build_open_body_from(model: &StreamModel, body: &[Statement]) -> Vec<Statement> {
    let outputs = model.outputs.clone();
    // Carried-state locals must never be captured uninitialized: a local
    // assigned only inside a data-dependent branch (ADX's minusDI/plusDI on
    // flat-price history) would otherwise be UB at the capture epilogue.
    // Zero-init is bit-exact-safe: wherever the batch body assigns, the zero
    // is overwritten; wherever it does not, the transition is write-before-
    // read on that field and the zero is dead state.
    let state_names: std::collections::BTreeMap<String, crate::ir::VarType> =
        model.state.iter().cloned().collect();
    let fb_outputs = model.out_feedback.clone();
    let fe = move |e: Expr| -> Expr {
        match e {
            // Previous-output feedback read (`out[outIdx - 1]`). Scaled like the
            // writes: at stride 1 it reads the array element the previous bar
            // wrote; at stride 0 it reads slot 0, which still holds exactly that
            // value. One expression, no mode.
            Expr::ArrayAccess(nm, idx)
                if fb_outputs.contains(&nm) && crate::streaming::is_prev_output_read(&idx) =>
            {
                Expr::ArrayAccess(nm, Box::new(scale_by_stride(*idx)))
            }
            other => other,
        }
    };
    let fs = move |s: Statement| -> Option<Statement> {
        match s {
            Statement::VarDecl {
                var_type,
                name,
                init: None,
            } if state_names.contains_key(&name) => {
                let zero = match var_type {
                    crate::ir::VarType::Real => Expr::Literal(0.0),
                    // Renders as `= {0}` — aggregate zero-init for carried
                    // fixed-size array state.
                    VarType::RealArray(_) | VarType::IntArray(_) => {
                        Expr::Var("{0}".into())
                    }
                    _ => Expr::IntLiteral(0),
                };
                Some(Statement::VarDecl {
                    var_type,
                    name,
                    init: Some(zero),
                })
            }
            // The per-bar output write, scaled by the stride. At stride 1 this is
            // the batch's own write and the array ends up bit-identical to
            // batch(0, len-1); at stride 0 every bar rewrites slot 0, so the
            // caller's one-element sink ends holding the last history value.
            Statement::Assign {
                target: Expr::ArrayAccess(nm, idx),
                value,
                compound,
            } if outputs.contains(&nm) => Some(Statement::Assign {
                target: Expr::ArrayAccess(nm, Box::new(scale_by_stride(*idx))),
                value,
                compound,
            }),
            Statement::Return { value } => {
                let mapped = match value {
                    // Any early success return maps to INSUFFICIENT_HISTORY:
                    // the no-data guard has no last value to report, so the
                    // stream honestly asks for one more bar instead (strict
                    // min-history).
                    Some(Expr::Var(v)) if matches!(v.as_str(), "SUCCESS" | "TA_SUCCESS") => {
                        Some(Expr::Var("INSUFFICIENT_HISTORY".into()))
                    }
                    other => other, // error-code propagation, verbatim
                };
                Some(Statement::Return { value: mapped })
            }
            other => Some(other),
        }
    };

    // Drop the FINAL top-level return: the success path falls through to the
    // capture epilogue (early returns keep their mapped statements). Also
    // drop TOP-LEVEL CIRCBUF_DESTROYs — the capture epilogue must still read
    // those buffers, and it frees them itself afterwards. Destroys NESTED in
    // early-return guards are kept verbatim: they are the batch's own
    // leak-free error paths (dropping them leaked MFI's heap buffers on the
    // insufficient-history return).
    let mut body: Vec<Statement> = body.to_vec();
    if matches!(body.last(), Some(Statement::Return { .. })) {
        body.pop();
    }
    body.retain(|st| !matches!(st, Statement::CircBuf(crate::ir::CircBuf::Destroy { .. })));
    let body = streaming::strip_identity_branch(&body, model.identity.as_ref());
    streaming::rewrite_stmts(&body, &fe, &fs)
}

fn emit_update(o: &mut String, func: &FuncDef, step_ret: bool) {
    emit_update_ex(o, func, step_ret, None);
}

fn emit_update_ex(o: &mut String, func: &FuncDef, step_ret: bool, arm: Option<&streaming::StreamedArm>) {
    let n = uname(func);
    let bars: Vec<String> = streaming::input_array_names(func);
    let outs: Vec<String> = func.outputs.iter().map(|x| x.name.clone()).collect();
    let _ = writeln!(o, "{}\n{{", update_signature(func));
    if step_ret {
        let _ = writeln!(o, "   TA_RetCode retCode;\n");
    }
    o.push_str(&step_prologue(func, Frame::Step, true));
    let args: Vec<String> = bars
        .iter()
        .cloned()
        .chain(outs.iter().cloned())
        .collect();
    // `step_ret` is the composed tier's fallible step (a sub-stream can reject a
    // non-finite intermediate); every other tier's step returns void.
    if step_ret {
        let args = args.join(", ");
        match arm {
            Some(arm) => {
                let _ = writeln!(o, "   retCode = stream->arm ? {}_Update( stream->arm, {args} ) : TA_{n}_StepImpl( stream, {args} );", arm_prefix(arm));
            }
            None => {
                let _ = writeln!(o, "   retCode = TA_{n}_StepImpl( stream, {args} );");
            }
        }
        let _ = writeln!(o, "   if( retCode != TA_SUCCESS ) return retCode;");
        emit_cur_retain(o, "   ", "stream", func);
        emit_range_head_advance(o, "   ", "stream");
        let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
    } else {
        let _ = writeln!(o, "   TA_{n}_StepImpl( stream, {} );", args.join(", "));
        emit_range_head_advance(o, "   ", "stream");
        let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
    }
}

/// [`emit_update`] for a model whose event left the step.
fn emit_update_hot(o: &mut String, func: &FuncDef) {
    let n = uname(func);
    let args = arg_names(&format!("{}{}", bar_params_sig(func), out_params_sig(func)));
    let _ = writeln!(o, "{}\n{{", update_signature(func));
    let _ = writeln!(o, "   if( !stream ) return TA_BAD_PARAM;");
    let _ = writeln!(
        o,
        "   if( TA_UNLIKELY(stream->outRangeCount >= stream->nextEvent) )\n      return TA_{n}_UpdateEvent( stream, {args} );"
    );
    o.push_str(&presence_guard(func, Frame::Step));
    o.push_str(&finite_bar_check(func, "   ", "TA_BAD_PARAM"));
    let _ = writeln!(o, "   TA_{n}_StepImpl( stream, {args} );");
    emit_range_head_advance(o, "   ", "stream");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

/// `Peek` — the transition against the caller's own handle, inline.
///
/// `sp` is `const`, which is the whole contract: every store the frame would
/// make lives in a local (state scalars by [`peek_localized`], buffer elements
/// by the shadow rewrite), so a peek that commits is not a bug to be caught at
/// run time but a body that does not compile.
///
/// The frame is inline rather than a second `_Impl` because it has exactly one
/// caller and always will — a cross-indicator call enters the callee's PUBLIC
/// `Peek`, never its frame.
fn emit_peek(
    o: &mut String,
    func: &FuncDef,
    frame_decls: &str,
    frame_body: &str,
    fallible: bool,
) {
    let n = uname(func);
    let _ = writeln!(o, "{}\n{{", peek_signature(func));
    // Bind what the frame reads: a stateless one reads nothing out of the
    // handle, and an unused local is what binding it anyway would leave.
    let bind_sp = frame_decls.contains("sp->") || frame_body.contains("sp->");
    if bind_sp {
        let _ = writeln!(o, "   const struct TA_{n}_Stream *sp = stream;");
    }
    o.push_str(frame_decls);
    if bind_sp || !frame_decls.is_empty() {
        let _ = writeln!(o);
    }
    o.push_str(&step_prologue(func, Frame::Step, false));
    o.push_str(frame_body);
    if !fallible {
        let _ = writeln!(o, "   return TA_SUCCESS;");
    }
    let _ = writeln!(o, "}}\n");
}

/// [`emit_peek`] for one model: build the peek frame, then wrap it.
#[allow(clippy::too_many_arguments)]
fn emit_peek_loop(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let ev = if event_cut(model).is_some() { EventFrame::Hot } else { EventFrame::Whole };
    let (mut decls, mut body) = (String::new(), String::new());
    emit_step_inner(&mut decls, &mut body, model, enums, registry, helpers, counter, 3, StepFrame::Peek, None, ev);
    emit_peek(o, func, &decls, &body, false);
}

/// The periodic event a plain loop model's step and peek leave out.
fn event_cut(model: &StreamModel) -> Option<periodic::EventCut> {
    if model.periodic.is_empty() {
        return None;
    }
    let transition = streaming::build_transition(model, &CNames).ok()?;
    periodic::cut(model, &transition, &CNames)
}

/// The event's values out of line, and `RunEvents`: it runs every event due
/// at the count the handle stands at, so a peek there reads a total that is
/// already fresh.
fn emit_event_helpers(
    o: &mut String,
    func: &FuncDef,
    model: &StreamModel,
    ev: &periodic::EventCut,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let n = uname(func);
    for (k, event, value) in ev.refreshes() {
        let sfx = periodic::refresh_suffix(k);
        let _ = writeln!(o, "/* Private function, not in public API. */\nstatic TA_COLD double TA_{n}_Refresh{sfx}( const struct TA_{n}_Stream *sp )\n{{");
        let temps = streaming::temps_used(&model.temps, &event.body);
        for (name, ty) in &temps {
            let _ = writeln!(o, "   {};", c_decl(ty, name));
        }
        if !temps.is_empty() {
            let _ = writeln!(o);
        }
        for s in &event.body {
            o.push_str(&render_statement_stream(s, 3, &HashMap::new(), registry, helpers, counter));
        }
        let _ = writeln!(o, "   return {};\n}}\n", render_expression(value, registry, helpers, counter));
    }
    let _ = writeln!(o, "/* Private function, not in public API. */\nstatic TA_COLD void TA_{n}_RunEvents( struct TA_{n}_Stream *sp )\n{{");
    let _ = writeln!(o, "   int nextEvent = TA_INDEX_MAX + 1 - sp->outRangeBegIdx;\n   int next;\n");
    let mut body = String::new();
    for ((due, targets), p) in ev.calls(model, &CNames).into_iter().zip(&model.periodic) {
        let due = crate::backends::builtins::strip_unlikely(&due).0.clone();
        let _ = writeln!(body, "   if( {} )", render_expression(&due, registry, helpers, counter));
        let calls: Vec<String> = targets
            .iter()
            .map(|(t, k)| format!("{} = TA_{n}_Refresh{}( sp );", render_expression(t, registry, helpers, counter), periodic::refresh_suffix(*k)))
            .collect();
        if let [one] = calls.as_slice() {
            let _ = writeln!(body, "      {one}");
        } else {
            let _ = writeln!(body, "   {{");
            for c in &calls {
                let _ = writeln!(body, "      {c}");
            }
            let _ = writeln!(body, "   }}");
        }
        let mask = format!("sp->{}", p.mask);
        let residue = p.residue.as_ref().map(|r| format!("sp->{r}"));
        let at = periodic::due_residue_text(&format!("sp->{}", periodic::ADVANCED), residue.as_deref());
        let next = periodic::next_event_text("sp->outRangeCount", &mask, &at);
        let _ = write!(body, "   next = {next};\n   if( next < nextEvent )\n      nextEvent = next;\n");
    }
    match periodic::live_guard(model, &CNames) {
        Some(g) => {
            let _ = writeln!(o, "   if( {} )\n   {{", render_expression(&g, registry, helpers, counter));
            for l in body.lines() {
                let _ = writeln!(o, "   {l}");
            }
            let _ = writeln!(o, "   }}");
        }
        None => o.push_str(&body),
    }
    let _ = writeln!(o, "   sp->nextEvent = nextEvent;\n}}\n");
}

/// Has the open emitted from `at` set `nextEvent` wherever it sets the count.
fn open_next_event(
    o: &mut String,
    at: usize,
    rare: &periodic::RareArm,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let guard = render_expression(&rare.guard, registry, helpers, counter);
    let opened = periodic::after_lines(&o.split_off(at), "sp->outRangeCount = ", &|pad| {
        format!("{pad}sp->nextEvent = {guard} ? 0 : TA_INDEX_MAX + 1 - sp->outRangeBegIdx;\n")
    });
    o.push_str(&opened);
}

/// [`emit_update_event`] for a handle whose only event is its rare arm: past
/// the ceiling test, no other handle reaches it.
#[allow(clippy::too_many_arguments)]
fn emit_update_rare(
    o: &mut String,
    func: &FuncDef,
    rare: &periodic::RareArm,
    model: &StreamModel,
    temps: &[(String, VarType)],
    enums: &HashMap<String, EnumDef>,
    registry: &Registry,
    helpers: &HelperRegistry,
    counter: &Cell<usize>,
) {
    let n = uname(func);
    let _ = writeln!(
        o,
        "/* Private function, not in public API. */\nstatic TA_COLD TA_RetCode TA_{n}_UpdateEvent( struct TA_{n}_Stream *sp, {}{} )\n{{",
        bar_params_sig(func),
        out_params_sig(func)
    );
    let (mut decls, mut body) = (String::new(), String::new());
    if let Some(arm) = &rare.body {
        for (name, ty) in &streaming::temps_used(temps, arm) {
            let _ = writeln!(decls, "   {};", c_decl(ty, name));
        }
        for s in arm {
            body.push_str(&render_statement_stream(s, 3, enums, registry, helpers, counter));
        }
    } else {
        emit_step_inner(&mut decls, &mut body, model, enums, registry, helpers, counter, 3, StepFrame::Commit, None, EventFrame::Whole);
    }
    o.push_str(&decls);
    if !decls.is_empty() {
        let _ = writeln!(o);
    }
    o.push_str(&step_index_guard().replace("stream->", "sp->"));
    o.push_str(&presence_guard(func, Frame::Step));
    o.push_str(&finite_bar_check(func, "   ", "TA_BAD_PARAM"));
    o.push_str(&body);
    emit_range_head_advance(o, "   ", "sp");
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

/// `Update`'s every check in its order, the step, then the events its count
/// lands on: the hot path tests `nextEvent` in place of the ceiling, which
/// `nextEvent` never passes.
fn emit_update_event(o: &mut String, func: &FuncDef) {
    let n = uname(func);
    let args = arg_names(&format!("{}{}", bar_params_sig(func), out_params_sig(func)));
    let _ = writeln!(
        o,
        "/* Private function, not in public API. */\nstatic TA_COLD TA_RetCode TA_{n}_UpdateEvent( struct TA_{n}_Stream *sp, {}{} )\n{{",
        bar_params_sig(func),
        out_params_sig(func)
    );
    o.push_str(&step_index_guard().replace("stream->", "sp->"));
    o.push_str(&presence_guard(func, Frame::Step));
    o.push_str(&finite_bar_check(func, "   ", "TA_BAD_PARAM"));
    let _ = writeln!(o, "   TA_{n}_StepImpl( sp, {args} );");
    emit_range_head_advance(o, "   ", "sp");
    let _ = writeln!(o, "   TA_{n}_RunEvents( sp );\n   return TA_SUCCESS;\n}}\n");
}

fn emit_close_from(o: &mut String, func: &FuncDef, needs_release: bool) {
    let n = uname(func);
    let _ = writeln!(o, "{}\n{{", close_signature(func));
    if needs_release {
        let _ = writeln!(o, "   TA_{n}_ReleaseImpl( stream );");
    } else {
        let _ = writeln!(o, "   if( stream ) TA_Free( stream );");
    }
    let _ = writeln!(o, "   return TA_SUCCESS;\n}}\n");
}

fn emit_close(o: &mut String, func: &FuncDef, model: &StreamModel) {
    emit_close_from(o, func, model.needs_release());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn var(n: &str) -> Expr {
        Expr::Var(n.into())
    }

    /// The write-back-before-`return` arm. Today's corpus reaches it only
    /// vacuously — the sole return a transition carries is the param-degenerate
    /// identity short-circuit, which sits at index 0 and so never follows a
    /// mutation — so exercise it directly on a transition that DOES mutate
    /// first. Without the arm the returning path would leave `sp->sum` holding
    /// the previous bar's value.
    #[test]
    fn a_return_after_a_mutation_writes_the_local_back() {
        let elected = vec!["sum".to_string()];
        let transition = vec![
            Statement::Assign {
                target: var("sp->sum"),
                value: Expr::Literal(1.0),
                compound: false,
            },
            Statement::If {
                condition: Expr::BinOp(
                    Box::new(var("sp->sum")),
                    crate::ir::BinOp::Greater,
                    Box::new(Expr::Literal(0.0)),
                ),
                then_body: vec![Statement::Return { value: None }],
                else_body: vec![],
                cond_comments: vec![],
            },
        ];
        let out = apply_step_scalars(&transition, &elected);

        // The body now works in the bare local...
        let Statement::Assign { target, .. } = &out[0] else {
            panic!("first statement is the assignment")
        };
        assert_eq!(target, &var("sum"), "sp->sum rewritten to the local");

        // ...and the return is wrapped with the store back to the handle.
        let Statement::If { then_body, .. } = &out[1] else {
            panic!("second statement is the branch")
        };
        let Statement::Block { body } = &then_body[0] else {
            panic!("the return is wrapped in a block carrying the write-back")
        };
        assert_eq!(body.len(), 2, "one write-back, then the return");
        assert!(
            matches!(&body[0], Statement::Assign { target, value, compound: false }
                     if target == &var("sp->sum") && value == &var("sum")),
            "sp->sum = sum before returning, got {:?}", body[0]
        );
        assert!(matches!(body[1], Statement::Return { .. }), "return kept");
    }

    /// Electing nothing must leave the transition byte-identical — the 134
    /// functions that elect no scalar have to keep the emission they had.
    #[test]
    fn an_empty_election_does_not_touch_the_transition() {
        let transition = vec![Statement::Assign {
            target: var("sp->sum"),
            value: var("sp->sum"),
            compound: true,
        }];
        let out = apply_step_scalars(&transition, &[]);
        assert_eq!(format!("{out:?}"), format!("{transition:?}"));
    }

    type Wrap = fn(Vec<Statement>) -> Statement;

    /// `counts_as_adds` over `<loop> if( cond ) counter += 1; [else ..]`, with
    /// `count` and `i` integers, `x`, `y`, `total` reals, and `both` declared
    /// int in one scope and double in another.
    fn counted_in(
        wrap: Wrap,
        counter: &str,
        cond: Expr,
        else_body: Vec<Statement>,
    ) -> (Vec<Statement>, Vec<Statement>) {
        let set = |names: &[&str]| names.iter().map(|n| (*n).to_string()).collect();
        let _fma = super::super::c::StreamFmaGuard::new(fma::FmaVarSets {
            real_vars: set(&["x", "y", "total", "both"]),
            index_vars: set(&["count", "i", "both"]),
            real_array_vars: set(&[]),
            int_output_names: set(&[]),
            real_output_names: set(&[]),
            sentinel_vars: set(&[]),
            recurrent_select_targets: set(&[]),
            running_extreme_targets: set(&[]),
            ordered_step_targets: set(&[]),
        });
        let bump = Statement::Assign {
            target: var(counter),
            value: Expr::BinOp(Box::new(var(counter)), crate::ir::BinOp::Add, Box::new(Expr::IntLiteral(1))),
            compound: true,
        };
        let stmts =
            vec![wrap(vec![Statement::If { condition: cond, then_body: vec![bump], else_body, cond_comments: vec![] }])];
        (counts_as_adds(&stmts), stmts)
    }

    fn for_loop(body: Vec<Statement>) -> Statement {
        Statement::For { var: "i".into(), count: var("n"), body }
    }

    fn counted(counter: &str, cond: Expr, else_body: Vec<Statement>) -> (Vec<Statement>, Vec<Statement>) {
        counted_in(for_loop, counter, cond, else_body)
    }

    fn cmp(l: Expr, op: crate::ir::BinOp, r: Expr) -> Expr {
        Expr::BinOp(Box::new(l), op, Box::new(r))
    }

    #[test]
    fn an_integer_count_under_an_ordered_compare_is_added() {
        let loops: [(&str, Wrap); 4] = [
            ("for", for_loop),
            ("while", |body| Statement::While { condition: var("c"), body }),
            ("do-while", |body| Statement::DoWhile { condition: var("c"), body }),
            ("for-c", |body| Statement::ForC {
                init: Box::new(Statement::Continue),
                condition: var("c"),
                update: Box::new(Statement::Continue),
                body,
            }),
        ];
        for (kind, wrap) in loops {
            let (out, _) = counted_in(wrap, "count", cmp(var("x"), crate::ir::BinOp::Less, var("y")), vec![]);
            let (Statement::For { body, .. }
            | Statement::While { body, .. }
            | Statement::DoWhile { body, .. }
            | Statement::ForC { body, .. }) = &out[0]
            else {
                panic!("{kind}: the loop is kept")
            };
            assert!(
                matches!(&body[0], Statement::Assign { compound: true, value: Expr::BinOp(_, _, pick), .. }
                         if matches!(pick.as_ref(), Expr::Ternary(..))),
                "{kind}: count += (x < y) ? 1 : 0, got {:?}", body[0]
            );
        }
    }

    #[test]
    fn a_count_that_could_change_a_value_or_is_rare_keeps_its_if() {
        use crate::ir::BinOp::{Eq, Less};
        let kept = [
            // A real counter would add +0.0, turning a -0.0 into +0.0.
            ("real counter", counted("total", cmp(var("x"), Less, var("y")), vec![])),
            ("int and real counter", counted("both", cmp(var("x"), Less, var("y")), vec![])),
            // A call in the condition could write the counter.
            ("effect", counted("count", cmp(Expr::FuncCall("f".into(), vec![]), Less, var("y")), vec![])),
            ("equality", counted("count", cmp(var("x"), Eq, var("y")), vec![])),
            ("else", counted("count", cmp(var("x"), Less, var("y")), vec![Statement::Break])),
        ];
        for (case, (out, input)) in kept {
            assert_eq!(format!("{out:?}"), format!("{input:?}"), "{case}: rewritten");
        }
    }

    #[test]
    fn a_step_converts_only_its_int_periods() {
        let text = |step: &str| {
            format!(
                "struct TA_X_Stream {{\n   int optInTimePeriod;\n   double smoothPeriod;\n   double sum;\n}};\n\n\
                 static void TA_X_StepImpl( struct TA_X_Stream *sp, double inReal )\n{{\n   int count;\n   {step}\n}}\n\n\
                 TA_RetCode TA_X_Open( struct TA_X_Stream *sp )\n{{\n   int smoothPeriod;\n   x = inReal / (double)sp->optInTimePeriod;\n}}\n"
            )
        };
        for (step, want) in [
            ("x = (double)count / (double)sp->optInTimePeriod;", "x = (double)count / TA_INT_TO_REAL(sp->optInTimePeriod);"),
            ("x *= (double)(sp->optInTimePeriod - 1);", "x *= TA_INT_TO_REAL(sp->optInTimePeriod - 1);"),
            ("x = (sp->optInTimePeriod * sp->sum - y);", "x = (TA_INT_TO_REAL(sp->optInTimePeriod) * sp->sum - y);"),
        ] {
            assert_eq!(super::convert_periods(&text(step)), text(want));
        }
        for kept in [
            "n = 32 * sp->optInTimePeriod;",
            "x = 100.0 * (count / sp->optInTimePeriod);",
            "n = sp->optInTimePeriod * count;",
            "n = sp->optInTimePeriod * sp->optInTimePeriod;",
            "x = count / sp->optInTimePeriod * inReal;",
            "x = inReal / sp->smoothPeriod;",
            "x = sp->smoothPeriod * inReal;",
            "x = inReal / (double)sp->smoothPeriod;",
        ] {
            assert_eq!(super::convert_periods(&text(kept)), text(kept));
        }
    }
}
