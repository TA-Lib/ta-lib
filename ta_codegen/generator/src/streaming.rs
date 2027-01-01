//! Streaming (incremental) API analysis — docs/streaming-api-design.md.
//!
//! This module derives, from a [`FuncDef`]'s batch IR, everything the stream
//! emitters need: the steady-state loop (the per-bar transition), the state
//! carried between bars, bounded look-back lags, and the streamability tier.
//! The batch IR is never modified — analysis only reads it, and the emitters
//! render *rewritten copies* through the existing per-language renderers so
//! the operation order (and therefore bit-exactness versus the batch API) is
//! preserved by construction.
//!
//! Stage 1 scope: tiers T1 (pure per-bar map) and T2 (O(1) scalar state,
//! including bounded `in[cursor-K]` lag reads). Trailing-window rings (T3),
//! window extrema (T4), and composed functions are rejected with a
//! tier-specific error so the census stays honest.

use std::collections::{BTreeMap, BTreeSet};

use crate::ir::{BinOp, CircBuf, CircBufLayout, Expr, FuncDef, ParamType, Statement, StreamTier, VarType};

pub mod composed_lag;
mod extrema_reads;
pub mod periodic;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/// Why a function cannot (yet) be streamed. Tier-specific so the census and
/// the YAML validation produce actionable messages.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamError {
    /// No recognizable steady-state loop (composed functions, delegations).
    NoSteadyLoop,
    /// Reads a trailing window (`in[trailingIdx]`) — needs a T3 ring.
    NeedsRing(String),
    /// Unsupported array-access shape (window rescans, back-patched outputs).
    UnsupportedAccess(String),
    /// Loop state is not scalar (arrays, CIRCBUF) — beyond stage 1.
    NonScalarState(String),
    /// Loop references a symbol that is neither local, param, nor input.
    UnknownSymbol(String),
    /// Loop body calls something stateful (globals, other indicators).
    UnsupportedCall(String),
    /// Structural rule violated (see message).
    Unsupported(String),
}

impl std::fmt::Display for StreamError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoSteadyLoop => write!(f, "no steady-state loop (composed or delegating body)"),
            Self::NeedsRing(v) => write!(f, "trailing-window read via `{v}` needs a T3 ring"),
            Self::UnsupportedAccess(m) => write!(f, "unsupported array access: {m}"),
            Self::NonScalarState(v) => write!(f, "non-scalar loop state `{v}`"),
            Self::UnknownSymbol(v) => write!(f, "loop references unknown symbol `{v}`"),
            Self::UnsupportedCall(c) => write!(f, "unsupported call in steady loop: {c}"),
            Self::Unsupported(m) => write!(f, "{m}"),
        }
    }
}

/// One bounded look-back: the transition reads `array[cursor - k]` for
/// `1 <= k <= depth`. Served by `depth` lag scalars shifted once per update.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LagSlot {
    pub array: String,
    pub depth: i64,
}

/// Where one whole-series write of a composed body happens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DefSite {
    Input,
    Producer,
    Sub { sub_idx: usize, out: usize },
    Align { step: usize },
    Map { step: usize },
}

/// One write of a whole series, keyed `(buffer, ordinal)`: `ordinal` counts the
/// writes to `buffer` in body order from 1.
#[derive(Debug, Clone)]
pub struct SeriesDef {
    /// The must-alias class key.
    pub buffer: String,
    /// The name the write goes through.
    pub name: String,
    pub ordinal: u32,
    pub site: DefSite,
    /// The element count in Open's batch scope; `None` refuses any check that reads it.
    pub count_open: Option<Expr>,
}

/// A read of one definition, at one element on its newest step.
#[derive(Debug, Clone, PartialEq)]
pub enum Consumer {
    SubSrc { sub_idx: usize, input: usize },
    Align { step: usize },
    /// `arm`: the variant-If branch (`true` = then) and the map's position in it.
    MapRead { step: usize, arm: Option<(bool, usize)>, buffer: String, index: Expr },
    MapPrior { step: usize, arm: Option<(bool, usize)>, buffer: String },
    TailScalar { tail_idx: usize },
    Return { output: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EdgeClass {
    Zero,
    /// Lowered as `Zero`; Open fails with `key`'s internal error unless the exact delay is 0.
    ZeroPresumed { key: String },
    Tap { line: usize, tap: usize },
}

#[derive(Debug, Clone)]
pub struct Edge {
    pub def: usize,
    pub consumer: Consumer,
    pub class: EdgeClass,
}

/// How a tap finds its slot from the line's write position.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TapBack {
    /// The only tap of its line: `buf[pos]`.
    Oldest,
    /// `cap - depth`, the same constant for every handle.
    Literal(i64),
    /// `cap - depth` captured per handle in `lagBack<k>_<j>`.
    Field,
}

#[derive(Debug, Clone)]
pub struct LineTap {
    pub edge: usize,
    /// Depth proved >= 1 for every parameter set: no select on the snapshot.
    pub ge1: bool,
    pub back: TapBack,
    /// Internal-error key of the depth check, without the function prefix.
    pub key: String,
}

impl LineTap {
    /// The least depth Open's Capture accepts: a `ge1` tap has no depth-0 select.
    #[must_use]
    pub fn capture_floor(&self) -> i32 {
        i32::from(self.ge1)
    }
}

/// The recent values of one definition, read at fixed per-handle depths.
#[derive(Debug, Clone)]
pub struct DelayLine {
    pub def: usize,
    pub taps: Vec<LineTap>,
}

/// Where Open runs an action, by tail statement index.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenAt {
    BeforeStmt(usize),
    AfterStmt(usize),
    AfterSubOpen(usize),
    Epilogue,
}

#[derive(Debug, Clone)]
pub enum OpenAction {
    Snapshot { def: usize },
    /// Fails when `count < floor`.
    EmptyGuard { count: Expr, floor: i64 },
    Presume { edge: usize },
    Capture { line: usize, tap: usize },
    Seed { line: usize },
    Mirror { cond: Expr, then_: Vec<OpenAction>, else_: Vec<OpenAction> },
}

/// One trailing-window ring: a batch index variable that walks the inputs a
/// fixed distance behind the cursor (`in[trailingIdx]`, SMA-style). The
/// stream keeps one position/capacity per index variable and one buffer per
/// input array it reads (CDL-style windows read several arrays through the
/// same trailing index). The capacity (`cursor - var`, loop-invariant) is
/// captured numerically at the end of open; [`RingSpec::lag_ge1`] is the only
/// symbolic fact about it.
///
/// Phase-free only: the transition reads exactly `ring[pos]` (the oldest
/// slot). Batch code that iterates a buffer in storage order (CCI-class
/// CIRCBUF sums) has a rotation-phase-dependent FP order and is handled by
/// the CIRCBUF tranche, not this model.
// No `Eq`: `derived` carries an `Expr`, which holds an f64 literal.
#[derive(Debug, Clone, PartialEq)]
pub struct RingSpec {
    /// The batch trailing index variable (dropped from the transition).
    pub var: String,
    /// Input arrays read through it, in signature order.
    pub arrays: Vec<String>,
    /// Max constant back-offset read through the var (`in[var - K]`,
    /// shifted-candle averages). 0 means a plain oldest-slot ring (legacy
    /// layout); positive values switch to the absolute-mod layout (slot =
    /// bar index % cap with cap = runtime lag + back + 1).
    pub back: i64,
    /// Max forward offset (`in[var + K]`). Legal only when the runtime lag
    /// is >= fwd (batch legality guarantees it; Open re-checks and fails
    /// TA_INTERNAL_ERROR otherwise).
    pub fwd: i64,
    /// Set when every read through this index is one derived scalar (#229).
    /// `arrays` then holds the single synthetic slot name and this carries the
    /// expression to evaluate per bar; `raw_arrays` keeps the columns it reads
    /// so `open` can still backfill from history.
    pub derived: Option<DerivedRing>,
    /// A `back == 0` ring whose lag is proved >= 1 on every path reaching its
    /// transition ([`crate::ring_lag`]): it never holds the current bar, so it
    /// takes no zero-capacity guard, and Open rejects a capacity below 1.
    pub lag_ge1: bool,
    /// Rescan windows whose raw reads this ring serves instead of a buffer of
    /// their own ([`serve_windows_from_rings`]).
    pub served: Vec<WindowSpec>,
}

/// One trailing index collapsed to a single derived scalar per bar.
#[derive(Debug, Clone, PartialEq)]
pub struct DerivedRing {
    /// Synthetic slot name; the ring buffer is `ring_<var>_<slot>`.
    pub slot: String,
    /// The expression, written against the batch index variable. Its array
    /// reads are all at that index; everything else in it is loop-invariant.
    pub expr: Expr,
    /// Columns `expr` reads, in signature order -- needed by the open-time
    /// backfill, which evaluates `expr` per historical bar instead of copying.
    pub raw_arrays: Vec<String>,
}

/// One rescan-window read routed into a trailing ring that already holds it
/// (#229, the last tranche). The window then carries no buffer of its own: a
/// read `<shape>(in*[cursor - w])` becomes a cursor-relative read of the
/// derived ring whose per-bar push value is that same shape, on the same bars.
///
/// For a `back > 0` ring the containment is analytic: `ringCap = ringLag +
/// back + 1`, [`eligible_window_folds`] refuses unless `back + 1 >= winCap`,
/// and `ringLag >= 0` is checked at open -- so the ring always spans at least
/// the window's `[cursor - winCap + 1 .. cursor]`. A `back == 0` ring serves
/// only a window that never reads the cursor; the window goes into its
/// [`RingSpec::served`], so the reach is proved like a raw ring's and Open
/// checks the capacity.
#[derive(Debug, Clone, PartialEq)]
pub struct WindowFold {
    /// The rescan-window counter the read is offset by (`totIdx`).
    pub win_var: String,
    /// The trailing ring holding the value.
    pub ring_var: String,
    /// The derived shape as written at `in*[cursor - w]`, matched by
    /// [`shape_key`] against the ring's own shape.
    pub expr: Expr,
}

/// One bounded rescan window: an inner loop reads `in[cursor - w]` where `w`
/// is that loop's counter, bounded by a parameter expression (LINEARREG's
/// `for(i=P; i--!=0;)`, AVGDEV's `for(i=0; i<P; i++)`). The stream keeps the
/// last `cap` bars (current bar included) in a ring written BEFORE the
/// transition body; reads become `win[(pos + cap - w) % cap]`, or
/// `win[pos + cap - w]` where each bar is stored [`twice`](WindowSpec::twice), so the loaded
/// value sequence — and therefore the FP summation order — is exactly the
/// batch's. O(cap) work per update, same as the batch's own per-bar rescan.
///
/// A window only reaches this point when it needs a buffer of its own. When
/// every read through the counter is a derived shape a trailing ring already
/// stores, [`eligible_window_folds`] routes the reads into that ring and no
/// `WindowSpec` is built — which is why the 14 candlesticks that carried
/// `win_totIdx_in{Open,High,Low,Close}` carry nothing now, and AVGDEV / IMI /
/// HT_TRENDLINE / HT_TRENDMODE, whose reads are raw columns, still do.
#[derive(Debug, Clone, PartialEq)]
pub struct WindowSpec {
    /// The inner-loop counter variable (stays a live local in the transition).
    pub var: String,
    /// Window capacity: the loop bound (a parameter expression; max offset
    /// is `cap - 1`, offset 0 is the current bar).
    pub cap: Expr,
    /// The lowest offset any loop reads through the counter. At 1 or more a
    /// `back == 0` ring, which never holds the current bar, can serve it.
    pub min_off: i64,
    /// Input arrays read through it, in signature order.
    pub arrays: Vec<String>,
    /// Whether each bar is stored twice, `cap` slots apart, so that a rescan
    /// runs straight: only where a bar rescans, not where a rare rebuild does,
    /// which would pay the second store on every bar.
    pub twice: bool,
}

impl WindowSpec {
    /// `cap`, a capacity in the target language, as the number of slots.
    #[must_use]
    pub fn slots(&self, cap: &str) -> String {
        if self.twice { format!("2 * {cap}") } else { cap.to_string() }
    }
}

/// One CIRCBUF-backed batch buffer carried as stream state. The batch loop
/// already maintains the circular buffer across iterations (CCI/MFI class),
/// so the stream captures the LIVE buffer — contents AND rotation phase —
/// at the end of open. Storage-order sums (`for j: sum += buf[j]`) therefore
/// see the exact byte sequence batch would, which is the ring-ORDER
/// constraint from the proposal satisfied by construction.
#[derive(Debug, Clone)]
pub struct CircState {
    /// CIRCBUF id (`circBuffer` in CCI).
    pub id: String,
    /// Storage layout: one buffer (Plain) or one per field (Class).
    pub layout: CircBufLayout,
    /// Some `CIRCBUF_INIT` sizes it at run time, so the storage can be on the heap.
    pub runtime_init: bool,
    /// Every runtime size is `2*E`: each bar is stored twice, so the storage
    /// holds half as many bars as it has slots.
    pub doubled: bool,
}

impl CircState {
    /// `slots`, a slot count, as the number of bars it holds: what Open's
    /// check compares with the history.
    #[must_use]
    pub fn bars(&self, slots: &str) -> String {
        if self.doubled { format!("{slots} / 2") } else { slots.to_string() }
    }
}

/// A cursor-parity branch carried as stream state — the general handle for a
/// steady loop that selects an arm on the ABSOLUTE bar index (`cursor % 2`).
/// A stream cannot reconstruct the absolute index, so [`carry_cursor_parity`]
/// rewrites the `cursor % 2` sub-expression to read a carried `int` field
/// (registered as ordinary [`StreamModel::state`]); the emitter SEEDS it in
/// open (`historyLen % 2` — the parity of the next bar, established by open's
/// real-batch replay) and FLIPS it each update (`1 - parity`). The branch arms
/// are transcribed verbatim, so a correct seed reproduces the batch's
/// interleaving bit-for-bit; a 1-bar seed offset would swap the arms.
///
/// First consumer: the Hilbert-transform family (HT_DCPERIOD + riders), whose
/// odd/even quadrature arms carry an even-only `hilbertIdx` advance — exactly
/// the interleaving a wrong seed would invert.
#[derive(Debug, Clone)]
pub struct ParitySpec {
    /// State field name carrying `cursor % 2` (an `int` appended to `state`).
    pub field: String,
}

/// Absolute-index automaton (T4 extrema class: MIN/MAX/WILLR/MININDEX/
/// AROON...). The batch keeps a cached extremum INDEX and rescans the
/// window when it expires — tie-breaking differs between the rescan and
/// incoming paths, so no deque can reproduce it; instead the stream
/// transcribes the automaton verbatim: the cursor and every index local
/// become absolute-position state ints, and every input read `in[X]` maps
/// to `ring[X % cap]` over a ring of the last `cap` bars. Indices stay
/// batch-absolute (index outputs match batch bit-for-bit); the absolute
/// counters share batch's own int range (the contract is vacuous past
/// INT_MAX bars for batch too).
#[derive(Debug, Clone)]
pub struct ExtremaState {
    /// The paced window-start variable (advances once per bar with the
    /// cursor; `cursor - trailing + 1` = ring capacity, captured
    /// numerically at open).
    pub trailing: String,
    /// All other absolute-index locals of the automaton (cached extremum
    /// index, rescan cursor, ...). Kept as state ints.
    pub index_vars: Vec<String>,
    /// Input arrays read through absolute indices, in signature order.
    pub arrays: Vec<String>,
}

/// A recognized param-degenerate identity path: `if (<param> == 1) { copy
/// loop out[..] = in[..]; return SUCCESS; }` (T3/TEMA period==1 — explicit in
/// batch because the recurrence coefficients would leave FP drift).
/// The stream mirrors it: `update`/`peek` short-circuit to `out = bar`, and
/// `open` returns the last history bar directly (min history 1 on this path).
#[derive(Debug, Clone)]
pub struct IdentityPath {
    /// The guard condition, verbatim from the batch body (params only).
    pub condition: Expr,
    /// `(output array, input array)` copy pairs, one per output.
    pub pairs: Vec<(String, String)>,
}

/// Signature facts about a potential sub-stream callee, provided by a
/// [`CalleeLookup`]. Derived from YAML metadata only (no `.c` parsing), so
/// any layer that can read the input tree can supply it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalleeSig {
    /// The callee is YAML `stream`-flagged (its public stream API exists).
    pub streaming: bool,
    /// The callee is YAML `nan_inf_output`-flagged: a *successful* call of it can
    /// return NaN or ±Inf (#191). Such a function may not be composed into another
    /// function's stream; see [`reject_nonfinite_callees`].
    pub nan_inf_output: bool,
    /// Number of input ARRAYS (price components expanded).
    pub n_inputs: usize,
    /// Number of optional parameters.
    pub n_opts: usize,
    /// Number of outputs.
    pub n_outputs: usize,
}

/// Cross-function lookup for composed/dispatch analysis: maps an input-level
/// indicator name (`sma`, `ma`, ...) to its [`CalleeSig`]. Implemented by
/// [`crate::registry::Registry`] (emitters) and [`FuncsLookup`] (census,
/// server generation, tests).
pub trait CalleeLookup {
    fn callee(&self, name: &str) -> Option<CalleeSig>;
    /// `name`'s lookback, for the ring-lag proof. `None` leaves every call to
    /// it opaque, which can only leave a ring unproven.
    fn lookback(&self, _name: &str) -> Option<CalleeLookback> {
        None
    }
}

/// A lookback as the generated `TA_<N>_Lookback` evaluates it: the YAML
/// parameters, whose order is the order a call binds, and the body.
#[derive(Debug, Clone)]
pub struct CalleeLookback {
    pub params: Vec<crate::ir::OptInput>,
    pub body: Vec<Statement>,
}

/// The lookback of a fully loaded [`FuncDef`].
#[must_use]
pub fn lookback_of(f: &FuncDef) -> Option<CalleeLookback> {
    match &f.lookback {
        Some(crate::ir::LookbackExpr::Code(body)) => Some(CalleeLookback {
            params: f.optional_inputs.clone(),
            body: body.clone(),
        }),
        _ => None,
    }
}

/// A lookup that knows no other function.
struct NoCallees;

impl CalleeLookup for NoCallees {
    fn callee(&self, _name: &str) -> Option<CalleeSig> {
        None
    }
}

/// Signature facts derived from one [`FuncDef`] (shared by every
/// [`CalleeLookup`] implementation).
#[must_use]
pub fn callee_sig_of(f: &FuncDef) -> CalleeSig {
    CalleeSig {
        streaming: f.streaming,
        nan_inf_output: f.flags.iter().any(|fl| fl == "nan_inf_output"),
        n_inputs: input_array_names(f).len(),
        n_opts: f.optional_inputs.len(),
        n_outputs: f.outputs.len(),
    }
}

/// [`CalleeLookup`] over a loaded [`FuncDef`] slice.
pub struct FuncsLookup<'a>(pub &'a [FuncDef]);

impl CalleeLookup for FuncsLookup<'_> {
    fn callee(&self, name: &str) -> Option<CalleeSig> {
        self.0
            .iter()
            .find(|f| f.name.eq_ignore_ascii_case(name))
            .map(callee_sig_of)
    }
    fn lookback(&self, name: &str) -> Option<CalleeLookback> {
        self.0
            .iter()
            .find(|f| f.name.eq_ignore_ascii_case(name))
            .and_then(lookback_of)
    }
}

/// How one callee output slot maps onto the dispatch func's outputs.
/// `Forward(k)` routes the callee output into the dispatch func's output `k`;
/// `Discard` is a callee output written to scratch the dispatch does not keep.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutSlot {
    Forward(usize),
    Discard,
}

/// One arm of a recognized dispatch body.
#[derive(Debug, Clone)]
pub struct DispatchArm {
    /// Case label verbatim from the IR switch (e.g. `TA_MAType_SMA`).
    pub label: String,
    /// Callee indicator (input-level lowercase name, e.g. `sma`). Empty for
    /// arms containing no indicator call (pure reject arms).
    pub callee: String,
    /// The callee's optional-input argument expressions, positionally
    /// mapped from the batch call. Meaningful only when `supported`.
    pub opt_args: Vec<Expr>,
    /// Per callee-output-slot mapping, length == callee's output count. The
    /// emitter forwards each `Forward(k)` slot to the dispatch output `k` and
    /// hands each `Discard` a scratch sink. Empty for reject arms. Meaningful
    /// only when `supported`.
    pub out_map: Vec<OutSlot>,
    /// The arm delegates whole-range to a stream-flagged callee: the stream
    /// opens the callee's public stream. Unsupported arms reject at Open
    /// with BAD_PARAM (documented capability limitation).
    pub supported: bool,
}

/// A recognized dispatch body (MA): optional identity path + a switch over
/// an enum optional param whose arms delegate the WHOLE range (`startIdx`,
/// `endIdx`, all inputs, all outputs forwarded) to other indicator
/// functions. The stream is a tagged handle over the callees' PUBLIC
/// streams; the supported-arm set is derived from the callees' YAML stream
/// flags at generation time, so a callee gaining the flag extends the
/// dispatch on the next generate.
#[derive(Debug)]
pub struct DispatchPlan<'a> {
    pub func: &'a FuncDef,
    /// The switch subject: an enum optional param, fixed at open.
    pub param: String,
    pub arms: Vec<DispatchArm>,
    /// Recognized param==1 identity path (checked BEFORE the dispatch,
    /// mirroring the batch body order — it applies to every arm).
    pub identity: Option<IdentityPath>,
}

impl DispatchPlan<'_> {
    /// Labels of the arms Open rejects (unsupported callees).
    #[must_use]
    pub fn unsupported_labels(&self) -> Vec<&str> {
        self.arms
            .iter()
            .filter(|a| !a.supported)
            .map(|a| a.label.as_str())
            .collect()
    }
}

/// One whole-range sub-call in a composed tail: `retCode = callee(sArg,
/// eArg, <srcs>, <opt args>, <begIdx recv>, <nb recv>, <dsts>)`. Open opens
/// the callee's public stream on the materialized sources at this exact
/// point (anchor `max(0, sArg - callee_lookback)`); Update pipes the
/// sources' current scalars through the sub handle into the destinations'.
#[derive(Debug, Clone)]
pub struct SubCallStep {
    /// Index of the call statement within the composed tail.
    pub tail_idx: usize,
    /// Callee indicator (input-level lowercase name, e.g. `ma`).
    pub callee: String,
    /// Callee optional-input argument expressions, positional and pure.
    pub opt_args: Vec<Expr>,
    /// The call's startIdx / endIdx argument expressions (evaluated in the
    /// transcribed Open scope for the sub-open anchor).
    pub s_arg: Expr,
    pub e_arg: Expr,
    /// Source series per callee input, in callee signature order: an
    /// already-materialized series, or the caller's own single real bar
    /// input (STOCHRSI feeds `rsi(inReal)`; STOCHF's three price inputs
    /// all receive the same RSI series).
    pub srcs: Vec<String>,
    /// Destination series per callee output, in callee signature order: an
    /// in-place source, a caller output, or a FRESH intermediate series.
    pub dsts: Vec<String>,
}

impl SubCallStep {
    /// Whether the sub-open and the batch sub-call that follows it can be
    /// emitted as ONE `OpenAndFillInternal` pass instead of two (issue #192).
    ///
    /// They compute the same numbers over the same range by construction — the
    /// open is anchored to this very call's `s_arg`/`e_arg` — so the only thing
    /// that can make the fusion unsound is ALIASING. The fused call writes the
    /// destination DURING the warm-up pass, and a stream's capture epilogue
    /// reads its input tail AFTER the outputs are written (the same hazard the
    /// public `OpenAndFill` rejects, #108/#130): if a destination is also a
    /// source, the handle would capture from a buffer the pass has already
    /// overwritten. Today the two passes are what keeps that safe — the open
    /// runs on the pristine buffer at stride 0, writing only its own scalar
    /// sink, and the in-place overwrite happens afterwards in the batch call.
    ///
    /// One shipped sub-call is in place and so stays unfused: STOCH's slow-K
    /// `TA_MA( 0, outIdx-1, tempBuffer, ..., tempBuffer )`. Two destinations
    /// aliasing each other is rejected for the same reason.
    ///
    /// NOT checked here: whether the callee's tier actually emits the fused
    /// entry point. Every tier does except PeriodBank
    /// ([`emits_open_and_fill_internal`]), and the emission site has only a
    /// [`CalleeLookup`] — signature facts from the YAML — which cannot decide a
    /// tier. Composing over MAVP is the one thing that would emit a call to an
    /// undefined symbol, no shipped function does it, and the failure would be
    /// a link error naming the exact symbol: loud, immediate, and impossible to
    /// mistake for a numerical difference. The private header is filtered by
    /// that same predicate, so it never declares what it does not define.
    pub fn is_fusable(&self) -> bool {
        let distinct_dsts = self
            .dsts
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            == self.dsts.len();
        distinct_dsts && !self.dsts.iter().any(|d| self.srcs.contains(d))
    }
}

/// The out-meta and destination argument expressions of a composed tail's batch
/// sub-call, taken from the END of its argument list — `[startIdx, endIdx,
/// inputs.., opts.., outBegIdx, outNBElement, outputs..]`. Counting backwards
/// from `sub.dsts.len()` is what makes this independent of how many inputs and
/// optional params the callee has.
///
/// Every backend fusing a sub-call needs exactly these expressions, and they are
/// NOT uniformly the dummies — MACDEXT reads `outNbElement1`, APO/PPO/PVO read
/// `fastNb`, STOCHRSI mixes `outBegIdx2` with `dummyNBElement` — so re-deriving
/// them per backend would be three chances to feed the wrong lengths downstream.
///
/// `None` when the statement is not the expected `<var> = <callee>( .. )` shape
/// or the argument count cannot account for the outputs; the caller then falls
/// back to the unfused two-pass emission rather than guessing.
pub fn batch_call_out_args<'a>(
    stmt: &'a Statement,
    sub: &SubCallStep,
) -> Option<(Vec<&'a Expr>, Vec<&'a Expr>)> {
    let Statement::Assign { value: Expr::FuncCall(_, args), .. } = stmt else {
        return None;
    };
    let n_dst = sub.dsts.len();
    // startIdx + endIdx + at least one input, then the out triplet.
    if n_dst == 0 || args.len() < n_dst + 2 + 2 {
        return None;
    }
    let split = args.len() - n_dst;
    Some((args[split - 2..split].iter().collect(), args[split..].iter().collect()))
}

/// One per-bar step of a composed Update pipeline, in tail order.
#[derive(Debug, Clone)]
pub enum UpdateStep {
    /// Feed the sources' current scalars through sub handle `sub_idx`.
    Sub { sub_idx: usize },
    /// Tail-aligning copy (`memmove(dst, &src[k], nb)`). Unless `copy`, `dst`'s
    /// current scalar is `src`'s storage.
    Align { dst: String, src: String, copy: bool },
    /// A per-bar combine map (a series-map loop, possibly under a
    /// param-selected variant If): the emitter transforms series reads and
    /// writes into current scalars, drops the loop shells and cursors, and
    /// reads params through the handle. `tail_idx` names the statement.
    Map { tail_idx: usize },
}

/// One scalar of [`ComposedPlan::map_state`].
#[derive(Debug, Clone)]
pub struct MapState {
    pub name: String,
    pub ty: VarType,
    /// A map assigns it, so the value moves bar to bar.
    pub carried: bool,
}

/// A non-returning free of an intermediate series in the tail: the
/// series' liveness boundary AND the statement inserted failure returns
/// replay (frees inside returning guards never affect fall-through
/// liveness and are transcribed verbatim anyway).
#[derive(Debug, Clone)]
pub struct SeriesFree {
    pub tail_idx: usize,
    pub stmt: Statement,
}

/// A recognized composed body (STOCH/STOCHF class): a steady producer loop
/// materializing an intermediate series, then a tail of whole-range
/// sub-calls over materialized series + tail-aligning copies + guards/frees.
/// Composition goes through the callees' PUBLIC stream handles. A peek frame
/// calls sub-`Peek` where the update frame calls sub-`Update`: a sub-handle is a
/// heap pointer the frame reads, so routing is the only thing that keeps a peek
/// off it.
#[derive(Debug)]
pub struct ComposedPlan<'a> {
    pub func: &'a FuncDef,
    /// Loop model of the producer region (`body[..=loop]`), with the
    /// intermediate series as its output. None for loopless pipelines
    /// (STDDEV, STOCHRSI): the body is prologue + sub-call tail only.
    pub producer: Option<StreamModel<'a>>,
    /// The intermediate series the producer loop writes (when present).
    pub series: Option<String>,
    /// Every non-output series the body defines, in creation order: the
    /// producer's, then each fresh sub-call destination or map-written buffer.
    pub intermediates: Vec<String>,
    /// Sub-calls in tail order.
    pub subs: Vec<SubCallStep>,
    /// The per-bar pipeline in tail order (subs/aligns/maps interleaved).
    pub steps: Vec<UpdateStep>,
    /// The tail statements (everything after the producer loop, or after
    /// the prologue for loopless pipelines), for the Open transcription.
    pub tail: &'a [Statement],
    /// The region BEFORE the tail (`body[..tail_start]`): the producer loop
    /// and its setup for the producer case, or the pure-scalar prologue for
    /// loopless pipelines. Open transcribes this verbatim, then the tail.
    /// (For the producer case this equals `producer.body`.) Owned because any
    /// leading parameter-guarded fast-path block ([`is_fastpath_block`]) is
    /// filtered out here — the stream composes the general path; a
    /// specialization `PRAGMA TA_STREAM_ARM` names has its own stream.
    pub region: Vec<Statement>,
    /// Non-returning frees of intermediate series (`if (bufferIsAllocated)
    /// free(tempBuffer)` or a bare `free(buf)`), replayed on the emitter's
    /// inserted sub-open failure returns for every series still live there
    /// — the batch's own early returns free the buffers themselves, but an
    /// inserted return must do it explicitly or every honest Open rejection
    /// leaks the series (LeakSanitizer found exactly this class).
    pub series_frees: Vec<SeriesFree>,
    /// Function-local temps referenced by Map steps (step-local decls).
    pub map_temps: Vec<(String, VarType)>,
    /// Scalars a map reads that the tail sets outside the maps. The handle
    /// holds each one, Open captures it after the batch tail, and a step loads
    /// it into a local; only a commit stores a `carried` one back.
    pub map_state: Vec<MapState>,
    /// A must-alias name to its class key; a name absent is its own key.
    pub alias_keys: BTreeMap<String, String>,
    pub defs: Vec<SeriesDef>,
    pub edges: Vec<Edge>,
    pub lines: Vec<DelayLine>,
    /// Snapshotted definitions in body order; position `s` is Open's `lagNb<s>`.
    pub snapshots: Vec<usize>,
    /// In emission order.
    pub open_actions: Vec<(OpenAt, OpenAction)>,
    /// The fast path the stream takes instead of the composition.
    pub arm: Option<StreamedArm>,
}

/// A fast path whose values the composition does not reproduce: where `guard`
/// holds, the handle carries this stream alone and no sub-stream.
#[derive(Debug, Clone)]
pub struct StreamedArm {
    /// Over the optional parameters, as the caller passed them.
    pub guard: Expr,
    pub body: ArmBody,
}

#[derive(Debug, Clone)]
pub enum ArmBody {
    /// `return callee( ... )`: the callee's own stream, opened with `opt_args`.
    Callee { callee: String, opt_args: Vec<Expr> },
    /// The block's own loop, as a function with this one's signature.
    Own(Box<FuncDef>),
}

/// The function a streamed arm with its own loop is emitted as.
pub fn own_arm(func: &FuncDef, lookup: &dyn CalleeLookup) -> Option<FuncDef> {
    func.stream_arm.as_ref()?;
    match validate_streamable(func, lookup) {
        Ok(StreamPlan::Composed(cp)) => match cp.arm?.body {
            ArmBody::Own(own) => Some(*own),
            ArmBody::Callee { .. } => None,
        },
        _ => None,
    }
}

fn streamed_arm(
    func: &FuncDef,
    region: &[Statement],
    is_fast: &dyn Fn(&Statement) -> bool,
    lookup: &dyn CalleeLookup,
) -> Result<Option<StreamedArm>, StreamError> {
    let Some(value) = &func.stream_arm else { return Ok(None) };
    let refuse = |why: &str| Err(StreamError::Unsupported(format!("`PRAGMA TA_STREAM_ARM={value}`: {why}")));
    let mut arms = region.iter().enumerate().filter_map(|(at, s)| match s {
        Statement::If { condition, then_body, .. } if is_fast(s) => {
            let mut names = BTreeSet::new();
            expr_var_names(condition, &mut names);
            names.contains(value).then_some((at, condition, then_body))
        }
        _ => None,
    });
    let (Some((at, condition, then_body)), None) = (arms.next(), arms.next()) else {
        return refuse("exactly one fast path must be guarded on that value");
    };
    let code: Vec<&Statement> = then_body.iter().filter(|s| !matches!(s, Statement::Comment(_))).collect();
    if let [Statement::Return { value: Some(Expr::FuncCall(callee, args)) }] = code.as_slice() {
        let Some(sig) = lookup.callee(callee).filter(|c| c.streaming) else {
            return refuse("the block returns a call to a function with no stream");
        };
        // The handle carries the callee's outputs as its own, slot for slot.
        let series: Vec<&String> = func.inputs.iter().map(|i| &i.name).collect();
        let outs: Vec<&String> = func.outputs.iter().map(|o| &o.name).collect();
        let first_out = args.len().checked_sub(sig.n_outputs);
        let same = |a: &[Expr], names: &[&String]| a.len() == names.len() && a.iter().zip(names).all(|(a, n)| matches!(a, Expr::Var(v) if v == *n));
        let whole = args.len() == 2 + sig.n_inputs + sig.n_opts + 2 + sig.n_outputs
            && same(&args[..2], &[&"startIdx".to_string(), &"endIdx".to_string()])
            && same(&args[2..2 + sig.n_inputs], &series)
            && first_out.is_some_and(|k| same(&args[k..], &outs));
        if !whole {
            return refuse("the block does not hand its callee the whole range");
        }
        let opt_args = args[2 + sig.n_inputs..2 + sig.n_inputs + sig.n_opts].to_vec();
        return Ok(Some(StreamedArm { guard: condition.clone(), body: ArmBody::Callee { callee: callee.clone(), opt_args } }));
    }
    let mut body: Vec<Statement> = region[..at].iter().filter(|s| !is_fast(s)).cloned().collect();
    body.extend(then_body.iter().cloned());
    let mut used = BTreeSet::new();
    for s in body.iter().filter(|s| !matches!(s, Statement::VarDecl { .. })) {
        stmt_var_names_deep(s, &mut used);
    }
    body.retain(|s| !matches!(s, Statement::VarDecl { name, init: None, .. } if !used.contains(name)));
    let mut own = func.clone();
    own.name = format!("{}_ARM", func.name);
    own.private_body.clone_from(&body);
    own.body = body;
    own.has_explicit_private = false;
    own.resolved_stream_body = None;
    own.alternates.clear();
    own.stream_arm = None;
    analyze_with(&own, lookup)?;
    Ok(Some(StreamedArm { guard: condition.clone(), body: ArmBody::Own(Box::new(own)) }))
}

impl ComposedPlan<'_> {
    /// Whether the fill-mode `sc_<out>` scratch may alias the caller's own
    /// output array instead of owning a `historyLen` buffer (issue #205).
    ///
    /// **The condition is a bound on WRITES.** The scratch is `historyLen` wide;
    /// the caller's array is exactly `historyLen - lookback`, which for an
    /// OpenAndFill anchored at bar 0 is exactly `outNBElement` — zero slack, by
    /// definition rather than by luck. Aliasing is sound while every write into
    /// `sc_<out>` lands below that final count. Note *final*: `*outNBElement` is
    /// reassigned mid-body by sub-calls, so "bounded by outNBElement" does not
    /// name one quantity, and the intermediate a sub-call leaves behind is not
    /// the bound that matters.
    ///
    /// Two shapes could break it, and only the first is screened here:
    ///
    /// 1. A sub-call that **reads** one of our outputs as a source. The callee
    ///    is handed the series up to its own `endIdx` — full history, not the
    ///    produced range. Screened by this method; no shipped function does it.
    /// 2. A sub-call whose **destination** is one of our outputs, which writes
    ///    the *callee's* count into our shorter array. Eight of the ten shipped
    ///    composed functions do exactly this (STDDEV, APO, PPO, PVO, STOCH,
    ///    STOCHF, STOCHRSI, MACDEXT — see `composed_sub_call_destination_funcs`
    ///    in the backend suite, which pins the set). It is **not** screened,
    ///    because for each of them the callee's count *is* our final count: the
    ///    sub-call that writes our output is what defines it. That is a
    ///    per-function argument, not a structural guarantee, so the set is
    ///    pinned by test rather than left to drift.
    ///
    /// Failure is loud in Rust (slice bound panic) and Java (AIOOBE) but
    /// **silent in C**, which is why the set is pinned rather than trusted.
    /// Declining here keeps a future function correct-by-default: it keeps the
    /// owned scratch and loses only the optimization.
    ///
    /// Credit: kevinlincg identified that the source check alone states the
    /// wrong reason for safety (issue #205).
    pub fn fill_scratch_may_alias_output(&self, outputs: &[String]) -> bool {
        !self
            .subs
            .iter()
            .any(|sub| sub.srcs.iter().any(|src| outputs.contains(src)))
    }
}

/// The derived stream implementation plan for one function: a steady-loop
/// transition model, a dispatch over other functions' public streams, or a
/// composed producer-plus-pipeline over public sub-streams.
// One short-lived plan exists per generated function; the size skew between
// the variants is irrelevant, and boxing would only add deref noise at
// every emitter call site.
#[allow(clippy::large_enum_variant)]
#[derive(Debug)]
pub enum StreamPlan<'a> {
    Loop(StreamModel<'a>),
    Dispatch(DispatchPlan<'a>),
    Composed(ComposedPlan<'a>),
    DualMode(DualModePlan<'a>),
    PeriodBank(PeriodBankPlan<'a>),
}

/// One optional argument of a period-bank sub-open, in the callee's signature
/// order: either the per-bar variable period (fixed to a distinct value in each
/// bank slot) or the caller's forwarded MAType.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeriodBankArg {
    /// The variable period — bank slot `k` opens the callee at `minPeriod + k`.
    Period,
    /// The caller's MAType param, forwarded to every slot.
    MAType,
}

/// A recognized variable-period moving average (MAVP): a moving average whose
/// period varies PER BAR, read from a second input and clamped to
/// `[minPeriod, maxPeriod]`. The batch computes each distinct period's full MA
/// once and scatters; a stream cannot know future periods, so it maintains a
/// BANK of `maxPeriod - minPeriod + 1` streaming sub-MAs (one per possible
/// period), advances them all in lockstep every bar, and outputs the one the
/// current bar's clamped period selects. Reuses the callee's (`ma`) stream, so
/// it streams exactly the MATypes the callee streams. The slots read their
/// price history from one tape the bank keeps (#445); every other state a slot
/// carries, a derived series included, is its own.
#[derive(Debug)]
pub struct PeriodBankPlan<'a> {
    pub func: &'a FuncDef,
    /// The per-period moving-average callee (input-level name, e.g. `ma`).
    pub callee: String,
    /// The callee's optional arguments, in signature order (period slot + the
    /// forwarded MAType).
    pub callee_opts: Vec<PeriodBankArg>,
    /// Input fed to every sub-MA (the price series).
    pub price_input: String,
    /// Input read per bar as the (clamped) period selector.
    pub period_input: String,
    /// Optional-param names: the inclusive period-bank bounds.
    pub min_param: String,
    pub max_param: String,
    /// The MAType optional-param name forwarded to every slot.
    pub matype_param: String,
    /// The single real output.
    pub output: String,
}

/// A recognized param-selected dual-mode body: a shared prologue, then a
/// leading `if (<param predicate>) { <mode-A steady loop>; return SUCCESS; }`
/// arm followed by a fall-through `<mode-B steady loop>` general path
/// (DI/DM: `optInTimePeriod <= 1` selects the raw single-period arm, which
/// deliberately ignores the unstable period, over the Wilder-smoothed general
/// path). Each mode is an independent [`StreamModel`]; the predicate is
/// evaluated once at Open (params only, so fixed for a stream's lifetime) and
/// the step re-selects the mode from the handle's stored param. The two arms'
/// state sets are unioned into one handle; the input `.c` is UNTOUCHED (both
/// arms are transcribed verbatim, so the mode-A quirks — DI's raw ratio, the
/// unstable-period-independent lookback of 1 — are preserved by construction).
#[derive(Debug)]
pub struct DualModePlan<'a> {
    pub func: &'a FuncDef,
    /// The arm predicate, params only (e.g. `optInTimePeriod <= 1`). True
    /// selects mode A; false falls through to mode B.
    pub predicate: Expr,
    /// The shared prologue (`body[..arm_idx]`): lookback computation, the
    /// `startIdx` clamp, the no-data guard, output-index reset. Transcribed
    /// ahead of the selected mode's body in Open (both arms need it).
    pub prologue: &'a [Statement],
    /// Mode A: the `if`-then arm (its `body` is the arm's then-body slice).
    pub mode_a: StreamModel<'a>,
    /// Mode B: the fall-through general path (early-return form) or the `else`
    /// arm (if/else form). Its `body` is the corresponding slice.
    pub mode_b: StreamModel<'a>,
    /// Shared epilogue transcribed after the selected arm. Empty for the
    /// early-return form (DI/DM — mode A returns, mode B is the general tail).
    /// For the if/else form (TRIMA `period % 2`) both arms fall through to this
    /// out-meta + return tail (`body[arm_idx+1..]`).
    pub epilogue: &'a [Statement],
}

/// Syntactic form of the steady-state loop (informational; open() transcribes
/// the whole body verbatim, only update-body extraction depends on it).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoopForm {
    While,
    DoWhile,
    ForC,
    /// `while (counter != 0)`-style loop whose iteration count derives from
    /// `endIdx`; the input cursor is a separate variable.
    Countdown,
}

/// The steady-state kind — the ONE exclusivity the analyzer proves
/// fundamental. `analyze_region` clears any trailing rings when an extrema
/// automaton is present (the `rings_effective` fold) and `build_extrema`
/// refuses to run when windows/circs/counter exist, so a model is never both
/// an ordinary batch-walker and an absolute-index automaton. Encoding that as
/// an enum makes the illegal combination unrepresentable (it deletes only
/// states the analyzer never constructs — no reachable flexibility is lost).
#[derive(Debug)]
pub enum Steady {
    /// Ordinary batch-walking steady state (T1/T2/T3): the cursor is a plain
    /// array walker, dropped from the transition. All-empty/None == a pure
    /// scalar T1/T2 recurrence.
    ///
    /// INVARIANT — do NOT split into finer variants. `rings`, `windows`, and
    /// `circs` are only *incidentally* exclusive: they come from independent
    /// analyzer passes (`assemble_rings` / `assemble_windows` / `discover_circs`)
    /// and can legally co-occur (a trailing ring alongside a rescan window is
    /// representable). Separate arms would silently drop those reachable states.
    Batch {
        /// Trailing-window rings (T3), one per trailing index variable.
        rings: Vec<RingSpec>,
        /// Bounded rescan windows (T3), one per inner-loop counter variable.
        windows: Vec<WindowSpec>,
        /// CIRCBUF-backed buffers referenced by the steady loop.
        circs: Vec<CircState>,
        /// Countdown loops only: the iteration-count variable (dropped).
        counter: Option<String>,
    },
    /// Absolute-index automaton (T4): the cursor is carried state (not dropped)
    /// and inputs are read through the automaton ring. By construction excludes
    /// every ring/window/circ/counter.
    Extrema(ExtremaState),
}

/// Everything the stream emitters need, derived from one [`FuncDef`].
#[derive(Debug)]
pub struct StreamModel<'a> {
    pub func: &'a FuncDef,
    /// The body `open()` transcribes: guarded body, or the private body when
    /// the function has an explicit `_private` variant.
    pub body: &'a [Statement],
    /// Derived tier (must match the YAML declaration). Kept cached (read by the
    /// census + declared-tier gate); the constructor debug-asserts it against
    /// [`derive_tier`] so it can never drift from the data.
    pub tier: StreamTier,
    pub loop_form: LoopForm,
    /// Statements of the per-bar transition, in batch order (loop body plus,
    /// for `for` loops, the increment clause).
    pub steady_stmts: Vec<Statement>,
    /// Variable indexing the inputs at the current bar.
    pub cursor: String,
    /// Output-index variables (dropped in the transition).
    pub out_index_vars: BTreeSet<String>,
    /// Outputs whose PREVIOUS value the steady loop reads (`out[idx-1]`,
    /// DX's zero-denominator repeat) — carried as `lastOut_<name>` state.
    pub out_feedback: Vec<String>,
    /// Scalar input parameters of `update`, one per input component, in batch
    /// signature order (e.g. `[inHigh, inLow, inClose]` for TRANGE).
    pub bar_inputs: Vec<String>,
    /// Output array names in batch signature order.
    pub outputs: Vec<String>,
    /// Loop-carried scalars: state-struct fields, in declaration order.
    pub state: Vec<(String, VarType)>,
    /// Written-before-read scalars: plain locals of the transition function.
    pub temps: Vec<(String, VarType)>,
    /// Bounded look-back lags, in input signature order. Flat, NOT part of
    /// [`Steady`]: lags co-occur with every steady kind (`lag_slots` is built
    /// unconditionally and never zeroed under extrema), so folding them into a
    /// variant would lose the `extrema + lags` state.
    pub lags: Vec<LagSlot>,
    /// The fundamentally-exclusive steady-state kind (batch-walker vs automaton).
    pub steady: Steady,
    /// Recognized param==1 identity path, if the batch body has one.
    pub identity: Option<IdentityPath>,
    /// Set when the surface enclosing this model already emits the identity
    /// short-circuit, so the transition must NOT repeat it. Only the dual-mode
    /// step sets it: the identity is a property of the whole function, not of a
    /// mode, so the step tests it once above the mode predicate (mirroring the
    /// batch and Open). Repeated per arm it would sit inside a param-pure
    /// predicate that can exclude the identity value — HMA's `period == 1`
    /// inside its `period == 2 || period == 3` arm, unreachable by
    /// construction.
    pub identity_hoisted: bool,
    /// Cursor-parity carry (`cursor % 2` odd/even branch), if the batch body
    /// has one. Seeded in open, flipped each update; see [`ParitySpec`].
    pub parity: Option<ParitySpec>,
    /// The countdown events carried on the output count; see [`periodic`].
    pub periodic: Vec<periodic::PeriodicSpec>,
    /// The output whose retained `cur_<name>` is also a carried local, which
    /// then has no field of its own and no entry in [`Self::state`]; see
    /// [`merge_output_state`].
    pub merged: Option<MergedState>,
}

/// One carried local that every step ends by writing to an output.
#[derive(Debug, Clone)]
pub struct MergedState {
    pub local: String,
    pub output: String,
}

impl MergedState {
    /// The field, by the name [`NameMap::state`] takes.
    #[must_use]
    pub fn field(&self) -> String {
        format!("cur_{}", self.output)
    }
}

impl StreamModel<'_> {
    /// Trailing rings (empty for the extrema automaton — it reads through its
    /// own ring). Byte-identical to the old `rings` field, which
    /// `analyze_region` force-emptied under extrema.
    #[must_use]
    pub fn rings(&self) -> &[RingSpec] {
        match &self.steady {
            Steady::Batch { rings, .. } => rings,
            Steady::Extrema(_) => &[],
        }
    }

    /// Rescan windows (empty under extrema by construction).
    #[must_use]
    pub fn windows(&self) -> &[WindowSpec] {
        match &self.steady {
            Steady::Batch { windows, .. } => windows,
            Steady::Extrema(_) => &[],
        }
    }

    /// CIRCBUF-backed buffers (empty under extrema by construction).
    #[must_use]
    pub fn circs(&self) -> &[CircState] {
        match &self.steady {
            Steady::Batch { circs, .. } => circs,
            Steady::Extrema(_) => &[],
        }
    }

    /// The countdown iteration-count variable (None under extrema).
    #[must_use]
    pub fn counter(&self) -> Option<&str> {
        match &self.steady {
            Steady::Batch { counter, .. } => counter.as_deref(),
            Steady::Extrema(_) => None,
        }
    }

    /// The absolute-index automaton, if this is the extrema kind.
    #[must_use]
    pub fn extrema(&self) -> Option<&ExtremaState> {
        match &self.steady {
            Steady::Extrema(e) => Some(e),
            Steady::Batch { .. } => None,
        }
    }

    /// True when the handle an open leaves is a function of the last history
    /// bar and the input tail alone: no carried scalar, lag, counter or
    /// window, only trailing rings, which open backfills from the inputs. The
    /// scalar open of such a model may then replay the last bar only, and
    /// publish the range batch reports, max(startIdx, lookback).
    #[must_use]
    pub fn open_needs_last_bar_only(&self) -> bool {
        let Steady::Batch { windows, circs, counter, .. } = &self.steady else {
            return false;
        };
        self.state.is_empty()
            && self.lags.is_empty()
            && self.out_feedback.is_empty()
            && self.parity.is_none()
            && windows.is_empty()
            && circs.is_empty()
            && counter.is_none()
    }

    /// True iff the model owns any heap buffer and therefore needs a
    /// `TA_<N>_ReleaseImpl` (per-buffer `TA_Free`) instead of a plain free.
    /// Replaces the OR-chains previously duplicated across the emitter.
    #[must_use]
    pub fn needs_release(&self) -> bool {
        match &self.steady {
            Steady::Extrema(_) => true,
            Steady::Batch {
                rings,
                windows,
                circs,
                ..
            } => !(rings.is_empty() && windows.is_empty() && circs.is_empty()),
        }
    }

    /// Variables that exist only to walk the batch arrays and are dropped
    /// from the transition (their bookkeeping statements are deleted).
    #[must_use]
    pub fn dropped_vars(&self) -> BTreeSet<String> {
        let mut d: BTreeSet<String> = self.out_index_vars.clone();
        match &self.steady {
            Steady::Batch {
                rings, counter, ..
            } => {
                // Ordinary walkers drop the cursor; extrema carries it.
                d.insert(self.cursor.clone());
                if let Some(c) = counter {
                    d.insert(c.clone());
                }
                for r in rings {
                    d.insert(r.var.clone());
                }
            }
            Steady::Extrema(_) => {}
        }
        d
    }

    /// Name of the lag field holding `array`'s value from `k` bars ago.
    #[must_use]
    pub fn lag_field(array: &str, k: i64) -> String {
        format!("lag{k}_{array}")
    }
}

// ---------------------------------------------------------------------------
// IR walking helpers
// ---------------------------------------------------------------------------

/// Whether the peek transition never reads `var` at all — a wholly dead local
/// (issue #353), where the declaration and every store to it go together.
/// A compound store's self-read does not rescue it:
/// [`names_read`] counts only the RHS of the canonical `v op= e` shape, and a
/// self-feeding chain nothing else reads is dead with the rest. Any mention
/// shape the walker cannot model lands in the read set and keeps the local.
/// Callers strip the stores with [`purge_dead_temp_stores`].
#[must_use]
pub fn peek_local_is_never_read(body: &[Statement], var: &str) -> bool {
    let mut read = BTreeSet::new();
    names_read(body, &mut read);
    !read.contains(var)
}

/// Visit every expression held by a statement tree (conditions, initializers,
/// targets, values), recursing into nested statements.
pub fn walk_stmt_exprs(s: &Statement, f: &mut dyn FnMut(&Expr)) {
    match s {
        Statement::VarDecl { init, .. } => {
            if let Some(e) = init {
                f(e);
            }
        }
        Statement::Assign { target, value, .. } => {
            f(target);
            f(value);
        }
        Statement::While { condition, body } | Statement::DoWhile { condition, body } => {
            f(condition);
            for st in body {
                walk_stmt_exprs(st, f);
            }
        }
        Statement::For { count, body, .. } => {
            f(count);
            for st in body {
                walk_stmt_exprs(st, f);
            }
        }
        Statement::If {
            condition,
            then_body,
            else_body,
            ..
        } => {
            f(condition);
            for st in then_body.iter().chain(else_body) {
                walk_stmt_exprs(st, f);
            }
        }
        Statement::Return { value } => {
            if let Some(e) = value {
                f(e);
            }
        }
        Statement::Switch {
            expr,
            cases,
            default,
        } => {
            f(expr);
            for (_, sts) in cases {
                for st in sts {
                    walk_stmt_exprs(st, f);
                }
            }
            for st in default {
                walk_stmt_exprs(st, f);
            }
        }
        Statement::ForC {
            init,
            condition,
            update,
            body,
        } => {
            walk_stmt_exprs(init, f);
            f(condition);
            walk_stmt_exprs(update, f);
            for st in body {
                walk_stmt_exprs(st, f);
            }
        }
        Statement::Block { body } => {
            for st in body {
                walk_stmt_exprs(st, f);
            }
        }
        Statement::Expr(e) => f(e),
        Statement::CircBuf(_)
        | Statement::Comment(_)
        | Statement::UnrollHint { .. }
        | Statement::Break
        | Statement::Continue => {}
    }
}

/// Visit every sub-expression of `e`, including `e` itself.
pub fn walk_expr(e: &Expr, f: &mut dyn FnMut(&Expr)) {
    f(e);
    match e {
        Expr::ArrayAccess(_, i)
        | Expr::Cast(_, i)
        | Expr::Not(i)
        | Expr::Neg(i)
        | Expr::BitwiseNot(i)
        | Expr::AddressOf(i)
        | Expr::PostIncrement(i)
        | Expr::PostDecrement(i)
        | Expr::PreIncrement(i)
        | Expr::PreDecrement(i) => walk_expr(i, f),
        Expr::BinOp(l, _, r) => {
            walk_expr(l, f);
            walk_expr(r, f);
        }
        Expr::FuncCall(_, args) => {
            for a in args {
                walk_expr(a, f);
            }
        }
        Expr::Ternary(c, t, e2) => {
            walk_expr(c, f);
            walk_expr(t, f);
            walk_expr(e2, f);
        }
        Expr::Literal(_)
        | Expr::IntLiteral(_)
        | Expr::Var(_)
        | Expr::PointerDeref(_) => {}
    }
}

pub fn expr_var_names(e: &Expr, out: &mut BTreeSet<String>) {
    walk_expr(e, &mut |x| match x {
        Expr::Var(n) | Expr::PointerDeref(n) | Expr::ArrayAccess(n, _) => {
            out.insert(n.clone());
        }
        _ => {}
    });
}

pub fn stmt_var_names(s: &Statement, out: &mut BTreeSet<String>) {
    walk_stmt_exprs(s, &mut |e| expr_var_names(e, out));
}

fn expr_mentions(e: &Expr, name: &str) -> bool {
    let mut found = false;
    walk_expr(e, &mut |x| {
        if let Expr::Var(n) = x {
            if n == name {
                found = true;
            }
        }
    });
    found
}

/// Collect `VarDecl`s (name -> type) from a statement tree.
fn collect_var_decls(stmts: &[Statement], out: &mut BTreeMap<String, VarType>) {
    for s in stmts {
        match s {
            Statement::VarDecl { var_type, name, .. } => {
                out.insert(name.clone(), var_type.clone());
            }
            Statement::While { body, .. }
            | Statement::DoWhile { body, .. }
            | Statement::For { body, .. }
            | Statement::Block { body } => collect_var_decls(body, out),
            Statement::If {
                then_body,
                else_body,
                ..
            } => {
                collect_var_decls(then_body, out);
                collect_var_decls(else_body, out);
            }
            Statement::Switch { cases, default, .. } => {
                for (_, sts) in cases {
                    collect_var_decls(sts, out);
                }
                collect_var_decls(default, out);
            }
            Statement::ForC { init, body, .. } => {
                collect_var_decls(std::slice::from_ref(init), out);
                collect_var_decls(body, out);
            }
            _ => {}
        }
    }
}

/// Input array names of a FuncDef in signature order. Price bundles expand to
/// their per-component arrays (`inOpen`, `inHigh`, ...).
#[must_use]
pub fn input_array_names(func: &FuncDef) -> Vec<String> {
    let mut out = Vec::new();
    for i in &func.inputs {
        match &i.param_type {
            ParamType::Price(comps) => {
                for c in comps {
                    let mut n = c.clone();
                    if let Some(first) = n.get_mut(0..1) {
                        first.make_ascii_uppercase();
                    }
                    out.push(format!("in{n}"));
                }
            }
            _ => out.push(i.name.clone()),
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Steady-loop identification
// ---------------------------------------------------------------------------

/// `open()` transcribes the whole batch body, so every return path must be
/// one it can map faithfully:
/// - the FINAL top-level return (success; falls through to state capture);
/// - the no-data guard `if (startIdx > endIdx) ... return TA_SUCCESS`
///   (mapped to TA_BAD_PARAM: not enough history for a value);
/// - `return <retCodeVar>` error propagation (mapped verbatim).
///
/// Anything else — an early success path that produces outputs (T3's
/// period==1 identity loop) or a delegating `return other_func(...)` —
/// computes values the transition function
/// cannot reproduce, so the function is rejected until it gets explicit
/// stream support (the "open-time delegation" class in the proposal).
/// `<param> == 1` / `<param> <= 1` — the classic period-1 no-smoothing guard.
fn is_period_one_guard(e: &Expr, params: &[String]) -> bool {
    matches!(
        e,
        Expr::BinOp(l, BinOp::Eq | BinOp::LessEq, r)
            if matches!(l.as_ref(), Expr::Var(v) if params.contains(v))
                && matches!(r.as_ref(), Expr::IntLiteral(1))
    )
}

/// `<param> == <NAMED_CONST>` — a parameter compared for equality against a
/// named constant (a `Var` that is not itself a parameter, e.g. the enum
/// value `TA_MAType_DISABLED`). Lets a period-independent identity sentinel
/// join the period-1 guard as an OR disjunct (issue #93).
fn is_type_sentinel_guard(e: &Expr, params: &[String]) -> bool {
    matches!(
        e,
        Expr::BinOp(l, BinOp::Eq, r)
            if matches!(l.as_ref(), Expr::Var(v) if params.contains(v))
                && matches!(r.as_ref(), Expr::Var(c) if !params.contains(c))
    )
}

/// Recognize a top-level no-smoothing identity path (see [`IdentityPath`]):
/// either `<param> == 1` / `<param> <= 1`, or that OR'd with a type-sentinel
/// equality `<param> == <ENUM_CONST>` (TA_MAType_DISABLED). The whole guard
/// condition is captured verbatim and reproduced at every stream surface.
/// Returns the path and the index of its top-level `If` statement.
fn detect_identity_path(
    body: &[Statement],
    inputs: &[String],
    outputs: &[String],
    params: &[String],
) -> (Option<IdentityPath>, Option<usize>) {
    for (i, s) in body.iter().enumerate() {
        let Statement::If {
            condition,
            then_body,
            else_body,
            ..
        } = s
        else {
            continue;
        };
        if !else_body.is_empty() {
            continue;
        }
        // Guard: `<param> == 1` / `<param> <= 1`, optionally OR'd with a
        // type-sentinel equality (`... || optInMAType == TA_MAType_DISABLED`).
        let is_identity_guard = is_period_one_guard(condition, params)
            || match condition {
                Expr::BinOp(a, BinOp::Or, b) => {
                    (is_period_one_guard(a, params) && is_type_sentinel_guard(b, params))
                        || (is_type_sentinel_guard(a, params) && is_period_one_guard(b, params))
                }
                _ => false,
            };
        if !is_identity_guard {
            continue;
        }
        // Body must end with `return SUCCESS` and contain exactly one loop
        // whose output writes are pure `out[..] = in[..]` copies.
        let ends_in_success = matches!(
            then_body.last(),
            Some(Statement::Return { value: Some(Expr::Var(v)) })
                if matches!(v.as_str(), "SUCCESS" | "TA_SUCCESS")
        );
        if !ends_in_success {
            continue;
        }
        let mut pairs: Vec<(String, String)> = Vec::new();
        let mut clean = true;
        for st in then_body {
            walk_stmt_exprs(st, &mut |_| {});
            // Whole-range block copy: memmove(&out[0], &in[startIdx], n) is
            // the same identity as the element loop (RSI/CMO/WMA period 1).
            if let Statement::Expr(Expr::FuncCall(fname, args)) = st {
                if fname == "memmove" && args.len() == 3 {
                    match identity_memmove_pair(args, inputs, outputs) {
                        Some(pair) => pairs.push(pair),
                        None => clean = false,
                    }
                }
            }
            if let Statement::While { body: lb, .. }
            | Statement::DoWhile { body: lb, .. }
            | Statement::ForC { body: lb, .. } = st
            {
                for ls in lb {
                    if let Statement::Assign {
                        target: Expr::ArrayAccess(out_name, out_idx),
                        value,
                        ..
                    } = ls
                    {
                        if !outputs.contains(out_name) {
                            continue;
                        }
                        // Copy source: in[..], possibly under a cast.
                        let src = match value {
                            Expr::Cast(_, inner) => inner.as_ref(),
                            other => other,
                        };
                        // Both indices must be plain cursors (var or var++):
                        // an arithmetic index (in[i-1]) is a SHIFTED copy,
                        // not an identity, and must not match.
                        let plain = |e: &Expr| {
                            matches!(e, Expr::Var(_))
                                || matches!(e, Expr::PostIncrement(b)
                                    if matches!(b.as_ref(), Expr::Var(_)))
                        };
                        match src {
                            Expr::ArrayAccess(in_name, in_idx)
                                if inputs.contains(in_name)
                                    && plain(in_idx)
                                    && plain(out_idx) =>
                            {
                                pairs.push((out_name.clone(), in_name.clone()));
                            }
                            _ => clean = false,
                        }
                    }
                }
            }
        }
        // One copy per output, no stray shapes.
        if clean
            && pairs.len() == outputs.len()
            && outputs.iter().all(|o| pairs.iter().any(|(po, _)| po == o))
        {
            return (
                Some(IdentityPath {
                    condition: condition.clone(),
                    pairs,
                }),
                Some(i),
            );
        }
    }
    (None, None)
}

/// Match `memmove(&out[0] | out, &in[startIdx], n)` as an identity copy.
fn identity_memmove_pair(
    args: &[Expr],
    inputs: &[String],
    outputs: &[String],
) -> Option<(String, String)> {
    let dst_out = match &args[0] {
        Expr::AddressOf(d) => match d.as_ref() {
            Expr::ArrayAccess(out_name, out_idx)
                if matches!(out_idx.as_ref(), Expr::IntLiteral(0)) =>
            {
                Some(out_name.clone())
            }
            _ => None,
        },
        Expr::Var(out_name) => Some(out_name.clone()),
        _ => None,
    };
    let src_in = match &args[1] {
        Expr::AddressOf(sr) => match sr.as_ref() {
            Expr::ArrayAccess(in_name, in_idx)
                if matches!(in_idx.as_ref(), Expr::Var(v) if v == "startIdx") =>
            {
                Some(in_name.clone())
            }
            _ => None,
        },
        _ => None,
    };
    match (dst_out, src_in) {
        (Some(o), Some(i2)) if outputs.contains(&o) && inputs.contains(&i2) => Some((o, i2)),
        _ => None,
    }
}

/// Recognize a top-level "nothing to produce" guard: `<f>_lookback(<f's own
/// params>) > endIdx` whose whole body is `*outBegIdx = 0; *outNBElement = 0;
/// return SUCCESS;`. Returns the index of that `If` in `body`.
///
/// A dispatch body may carry one ahead of its switch (#267) — `ma` does, so that
/// a range shorter than its lookback is answered in its own frame rather than
/// forwarded to a callee's public entry point, which owns the argument contract
/// and answers on the input bound before the clamp that would have declined.
///
/// It is admitted, not carried: [`DispatchPlan`] holds no prologue, and the four
/// streaming emitters synthesize Open from the plan rather than transcribing the
/// batch body. On a stream the condition this states is exactly the
/// `InsufficientHistory` rejection Open already makes — the identity path tests
/// `historyLen < lookback + 1` itself, and every other arm inherits the same test
/// from its sub-open. So the guard is skipped here exactly as the identity path
/// is, and the stream tier is byte-identical across this change.
///
/// **That equivalence is the reason the shape is checked this narrowly.** It
/// holds because the guard states the function's OWN lookback — a foreign one
/// (`t3_lookback(..)` in `ma`) would be transcribed into every batch tier while
/// the four Open tiers, built from the plan, never saw it, and no gate compares
/// the two. So the callee must be `<name>_lookback` and its arguments must be
/// this function's optional inputs, in signature order; anything else is left for
/// the structural scan to reject as an unrecognized top-level statement.
///
/// Deliberately NOT `check_return_paths`'s `is_no_data_guard`, which requires an
/// `Expr::Var` left operand (`startIdx > endIdx`): widening that to a `FuncCall`
/// would change the loop tier's Open mapping for the six shipped functions that
/// carry exactly this shape (`apo`, `bbands`, `ma`, `ppo`, `pvo`, `stddev` — all
/// of which reach `check_return_paths`, since `derive_stream_plan` tries the loop
/// tier first for everything), and nothing would catch it.
fn detect_empty_range_guard(func: &FuncDef, body: &[Statement]) -> Option<usize> {
    fn is_zero(e: &Expr) -> bool {
        matches!(e, Expr::IntLiteral(0)) || matches!(e, Expr::Literal(v) if *v == 0.0)
    }
    fn writes_zero(s: &Statement, name: &str) -> bool {
        matches!(
            s,
            Statement::Assign { target: Expr::PointerDeref(p), value, compound: false }
                if p == name && is_zero(value)
        )
    }
    // Two authored spellings name the same lookback — the prefix-free
    // `ma_lookback`, and the legacy `TA_MA_Lookback` whose `TA_` the parser
    // strips. `FuncDef::name` is the declared name (`MA`), so build both:
    // matching only one would reject the other with the scan's generic
    // "unrecognized top-level statement", which names the wrong cause.
    let own = [
        format!("{}_lookback", func.name.to_lowercase()),
        format!("{}_Lookback", func.name),
    ];
    let params: Vec<&str> = func.optional_inputs.iter().map(|p| p.name.as_str()).collect();
    let is_own_lookback = |cond: &Expr| -> bool {
        let (call, end) = match cond {
            Expr::BinOp(l, BinOp::Greater, r) => (l.as_ref(), r.as_ref()),
            Expr::BinOp(l, BinOp::Less, r) => (r.as_ref(), l.as_ref()),
            _ => return false,
        };
        if !matches!(end, Expr::Var(v) if v == "endIdx") {
            return false;
        }
        matches!(call, Expr::FuncCall(n, a)
            if own.contains(n)
                && a.len() == params.len()
                && a.iter().zip(&params).all(|(x, p)| matches!(x, Expr::Var(v) if v == p)))
    };
    body.iter().position(|s| {
        let Statement::If { condition, then_body, else_body, .. } = s else {
            return false;
        };
        if !else_body.is_empty() || !is_own_lookback(condition) {
            return false;
        }
        let code: Vec<&Statement> = then_body
            .iter()
            .filter(|x| !matches!(x, Statement::Comment(_)))
            .collect();
        code.len() == 3
            && writes_zero(code[0], "outBegIdx")
            && writes_zero(code[1], "outNBElement")
            && matches!(
                code[2],
                Statement::Return { value: Some(Expr::Var(v)) }
                    if matches!(v.as_str(), "SUCCESS" | "TA_SUCCESS")
            )
    })
}

fn check_return_paths(body: &[Statement], skip_idx: Option<usize>) -> Result<(), StreamError> {
    fn is_no_data_guard(cond: &Expr) -> bool {
        // `startIdx > endIdx`, or the post-clamp cursor form `<var> > endIdx`
        // (AVGDEV clamps startIdx into a local first). Either way a taken
        // guard means the batch emits zero outputs for the full range, so
        // Open maps its success return to BAD_PARAM (no last value exists).
        // A fast path's block sits behind the lookback form, still unclamped.
        match cond {
            Expr::BinOp(l, BinOp::Greater, r) => {
                (matches!(l.as_ref(), Expr::Var(_))
                    || matches!(l.as_ref(), Expr::FuncCall(f, _) if f.ends_with("_lookback")))
                    && matches!(r.as_ref(), Expr::Var(v) if v == "endIdx")
            }
            Expr::BinOp(l, BinOp::Less, r) => {
                matches!(l.as_ref(), Expr::Var(v) if v == "endIdx")
                    && matches!(r.as_ref(), Expr::Var(_))
            }
            _ => false,
        }
    }
    fn ret_ok(value: Option<&Expr>, in_no_data_guard: bool) -> bool {
        match value {
            // Error propagation via a ret-code variable is always mappable;
            // a bare success return only inside the no-data guard. (The
            // parser stores ret codes unprefixed: `SUCCESS`, not TA_SUCCESS.)
            Some(Expr::Var(v)) => !matches!(v.as_str(), "SUCCESS" | "TA_SUCCESS") || in_no_data_guard,
            _ => false,
        }
    }
    fn walk(
        stmts: &[Statement],
        in_guard: bool,
        is_top: bool,
        skip_idx: Option<usize>,
    ) -> Result<(), StreamError> {
        for (i, s) in stmts.iter().enumerate() {
            if is_top && Some(i) == skip_idx {
                continue; // recognized identity path, handled separately
            }
            let last_top = is_top && i == stmts.len() - 1;
            match s {
                Statement::Return { value } => {
                    if !last_top && !ret_ok(value.as_ref(), in_guard) {
                        return Err(StreamError::Unsupported(
                            "early success/delegating return path (param-degenerate); \
                             needs explicit stream support"
                                .into(),
                        ));
                    }
                }
                Statement::If {
                    condition,
                    then_body,
                    else_body,
                    ..
                } => {
                    let guard = in_guard || is_no_data_guard(condition);
                    walk(then_body, guard, false, None)?;
                    walk(else_body, in_guard, false, None)?;
                }
                Statement::While { body, .. }
                | Statement::DoWhile { body, .. }
                | Statement::For { body, .. }
                | Statement::Block { body } => walk(body, in_guard, false, None)?,
                Statement::Switch { cases, default, .. } => {
                    for (_, sts) in cases {
                        walk(sts, in_guard, false, None)?;
                    }
                    walk(default, in_guard, false, None)?;
                }
                Statement::ForC { init, update, body, .. } => {
                    walk(std::slice::from_ref(init), in_guard, false, None)?;
                    walk(std::slice::from_ref(update), in_guard, false, None)?;
                    walk(body, in_guard, false, None)?;
                }
                _ => {}
            }
        }
        Ok(())
    }
    walk(body, false, true, skip_idx)
}

struct SteadyLoop<'a> {
    form: LoopForm,
    condition: &'a Expr,
    body: &'a [Statement],
    /// `for` loops: the increment clause, appended to the transition.
    for_update: Option<&'a Statement>,
}

/// `cond` is `var <= endIdx` / `var < endIdx` (endIdx on the right).
fn endidx_cursor(cond: &Expr) -> Option<String> {
    if let Expr::BinOp(l, BinOp::LessEq | BinOp::Less, r) = cond {
        if expr_mentions(r, "endIdx") {
            if let Expr::Var(v) = l.as_ref() {
                return Some(v.clone());
            }
        }
    }
    None
}

/// `cond` is a countdown: `var != 0` or `var > 0` (with optional pre/post
/// decrement on the var).
fn countdown_counter(cond: &Expr) -> Option<String> {
    if let Expr::BinOp(l, BinOp::NotEq | BinOp::Greater, r) = cond {
        if !matches!(r.as_ref(), Expr::IntLiteral(0)) {
            return None;
        }
        return match l.as_ref() {
            Expr::Var(v) => Some(v.clone()),
            Expr::PostDecrement(b) | Expr::PreDecrement(b) => match b.as_ref() {
                Expr::Var(v) => Some(v.clone()),
                _ => None,
            },
            _ => None,
        };
    }
    None
}

fn find_steady_loop(body: &[Statement]) -> Result<SteadyLoop<'_>, StreamError> {
    let idx = steady_loop_index(body).ok_or(StreamError::NoSteadyLoop)?;

    Ok(match &body[idx] {
        Statement::While { condition, body } => SteadyLoop {
            form: if endidx_cursor(condition).is_some() {
                LoopForm::While
            } else {
                LoopForm::Countdown
            },
            condition,
            body,
            for_update: None,
        },
        Statement::DoWhile { condition, body } => SteadyLoop {
            form: if endidx_cursor(condition).is_some() {
                LoopForm::DoWhile
            } else {
                LoopForm::Countdown
            },
            condition,
            body,
            for_update: None,
        },
        Statement::ForC {
            condition,
            update,
            body,
            ..
        } => SteadyLoop {
            form: LoopForm::ForC,
            condition,
            body,
            for_update: Some(update),
        },
        _ => unreachable!(),
    })
}

/// Index of the steady loop in `body`'s top level.
pub(crate) fn steady_loop_index(body: &[Statement]) -> Option<usize> {
    // Prefer the LAST top-level loop over endIdx; fall back to the last
    // countdown loop (AD-style `while (nbBar != 0)`).
    let is_endidx = |s: &Statement| match s {
        Statement::While { condition, .. }
        | Statement::DoWhile { condition, .. }
        | Statement::ForC { condition, .. } => endidx_cursor(condition).is_some(),
        _ => false,
    };
    let is_countdown = |s: &Statement| match s {
        Statement::While { condition, .. } | Statement::DoWhile { condition, .. } => {
            countdown_counter(condition).is_some()
        }
        _ => false,
    };
    body.iter()
        .rposition(is_endidx)
        .or_else(|| body.iter().rposition(is_countdown))
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

/// Calls that read process/library state or delegate to other indicators —
/// never legal inside a transition body.
fn is_stateful_call(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    // NOTE: the candle helpers (ta_candleaverage, ta_candlecolor, ...) are
    // deliberately NOT here — they are pure scalar functions whose candle
    // settings arrive as hoisted-local arguments (the settings-stability
    // rule: streams read settings exactly where batch reads them).
    lower.contains("lookback")
        || lower.contains("unstable")
        || name == crate::backends::builtins::EMA_VARIATION
        || lower.starts_with("array_")
        || lower.starts_with("circbuf")
        || name == "TA_Malloc"
        || name == "TA_Free"
}

/// The whole-function period-1 identity arm, if the batch body carries one.
///
/// [`detect_identity_path`]'s three internal callers each ask this about the body
/// slice they are building a stream surface out of; this asks it about the
/// function, which is the question the `period1_identity` YAML flag answers. It
/// is the same detector rather than a second one on purpose: the flag gate
/// (`tests/all/period1_suite.rs`) and the stream surfaces must not be able to
/// disagree about what an identity arm is.
///
/// A `None` here is not a claim that the function fails the identity — `SMA` and
/// `TRIMA` honour it with no arm at all, their window math being exact at a
/// period of 1. It means only that no arm was *found*, which is why the gate
/// reads it in one direction: an arm obliges the flag, the flag does not oblige
/// an arm.
#[must_use]
pub fn identity_path(func: &FuncDef) -> Option<IdentityPath> {
    let params: Vec<String> = func
        .optional_inputs
        .iter()
        .map(|p| p.name.clone())
        .collect();
    let outputs: Vec<String> = func.outputs.iter().map(|o| o.name.clone()).collect();
    detect_identity_path(&func.body, &input_array_names(func), &outputs, &params).0
}

/// Analyze one function's batch IR into a [`StreamModel`].
///
/// Errors classify *why* the function is outside stage 1 (ring needed,
/// composed body, non-scalar state, ...), which drives both the YAML
/// validation and the census.
pub fn analyze(func: &FuncDef) -> Result<StreamModel<'_>, StreamError> {
    analyze_with(func, &NoCallees)
}

/// [`analyze`], resolving other functions' lookbacks through `lookup`.
pub fn analyze_with<'a>(
    func: &'a FuncDef,
    lookup: &dyn CalleeLookup,
) -> Result<StreamModel<'a>, StreamError> {
    let body: &[Statement] = func.stream_source();
    let outputs: Vec<String> = func.outputs.iter().map(|o| o.name.clone()).collect();
    for o in &func.outputs {
        if !matches!(o.param_type, ParamType::Real | ParamType::Integer) {
            return Err(StreamError::Unsupported(format!(
                "unsupported output type for `{}`",
                o.name
            )));
        }
    }
    let mut model = analyze_region(func, body, outputs)?;
    prove_buffers(&mut model, &[], &[], vec![], lookup)?;
    Ok(model)
}

/// The step local a proven ring's capacity is read into.
#[must_use]
pub fn ring_cap_local(var: &str) -> String {
    format!("ringCapL_{var}")
}

/// The step local a ring's position advances in.
#[must_use]
pub fn ring_pos_local(var: &str) -> String {
    format!("ringPosL_{var}")
}

/// `model.temps` for a commit frame, `tape` its tape if it has one. A taped
/// ring never advances, so its position and capacity locals would be declared
/// and never used.
#[must_use]
pub fn step_temps(model: &StreamModel, tape: Option<&TapeNames>) -> Vec<(String, VarType)> {
    let unused: BTreeSet<String> = model
        .rings()
        .iter()
        .filter(|r| tape.is_some_and(|t| r.arrays.contains(&t.input)))
        .flat_map(|r| [ring_cap_local(&r.var), ring_pos_local(&r.var)])
        .collect();
    model
        .temps
        .iter()
        .filter(|(n, _)| !unused.contains(n))
        .cloned()
        .collect()
}

/// [`prove_ring_lags`], then [`check_extrema_reach`], over the same body.
fn prove_buffers(
    model: &mut StreamModel,
    prologue: &[Statement],
    epilogue: &[Statement],
    facts: Vec<Expr>,
    lookup: &dyn CalleeLookup,
) -> Result<(), StreamError> {
    prove_ring_lags(model, prologue, epilogue, facts.clone(), lookup);
    serve_windows_from_rings(model, prologue, epilogue, facts.clone(), lookup);
    prove_folded_window_reach(model, prologue, epilogue, facts.clone(), lookup)?;
    check_extrema_reach(model, prologue, epilogue, facts, lookup)
}

/// Prove each window folded into a `back == 0` derived ring reaches no deeper
/// than the ring, `cursor - cap + 1`. Several rings can store one shape (one
/// per moving-average leg), and the election cannot tell which is deep enough:
/// an unproved fold moves to another ring of the shape that is proved, and a
/// window no ring is proved to hold refuses the stream.
fn prove_folded_window_reach(
    model: &mut StreamModel,
    prologue: &[Statement],
    epilogue: &[Statement],
    mut facts: Vec<Expr>,
    lookup: &dyn CalleeLookup,
) -> Result<(), StreamError> {
    let oldest_slot = |r: &RingSpec| r.derived.is_some() && r.back == 0;
    let served: Vec<(String, WindowSpec)> = model
        .rings()
        .iter()
        .filter(|r| oldest_slot(r))
        .flat_map(|r| r.served.iter().map(|w| (r.var.clone(), w.clone())))
        .collect();
    if served.is_empty() {
        return Ok(());
    }
    if let Some(id) = &model.identity {
        facts.push(Expr::Not(Box::new(id.condition.clone())));
    }
    let mut moves: Vec<(String, String, WindowSpec)> = Vec::new();
    {
        let input = crate::ring_lag::LagProofInput {
            prologue,
            region: model.body,
            epilogue,
            cursor: &model.cursor,
            facts,
            lookup,
        };
        let reaches = |ring: &str, win: &WindowSpec| {
            let at = Expr::BinOp(
                Box::new(Expr::BinOp(
                    Box::new(Expr::Var(model.cursor.clone())),
                    BinOp::Sub,
                    Box::new(win.cap.clone()),
                )),
                BinOp::Add,
                Box::new(Expr::IntLiteral(1)),
            );
            crate::ring_lag::reach_lower_bounds(model.func, &input, &[(ring, &at)])[0]
                .is_some_and(|lb| lb >= 0)
        };
        for (ring, win) in served {
            if reaches(&ring, &win) {
                continue;
            }
            let key = model
                .rings()
                .iter()
                .find(|r| r.var == ring)
                .and_then(|r| r.derived.as_ref())
                .map(|d| shape_key(&d.expr));
            let other = model
                .rings()
                .iter()
                .filter(|r| oldest_slot(r) && r.var != ring)
                .filter(|r| r.derived.as_ref().map(|d| shape_key(&d.expr)) == key)
                .find(|r| reaches(&r.var, &win));
            match other {
                Some(r) => moves.push((ring, r.var.clone(), win)),
                None => {
                    return Err(StreamError::Unsupported(format!(
                        "no ring is proved to hold window `{}`",
                        win.var
                    )))
                }
            }
        }
    }
    for (from, to, win) in moves {
        let (old, new) = (window_slot_name(&from), window_slot_name(&to));
        let (cursor, w) = (model.cursor.clone(), win.var.clone());
        model.steady_stmts = rewrite_stmts(
            &model.steady_stmts,
            &move |e: Expr| match e {
                Expr::ArrayAccess(n, idx)
                    if n == old
                        && matches!(classify_input_index(&idx, &cursor), InputIndex::WindowVar(ref v) if *v == w) =>
                {
                    Expr::ArrayAccess(new.clone(), idx)
                }
                other => other,
            },
            &Some,
        );
        if let Steady::Batch { rings, .. } = &mut model.steady {
            for r in rings.iter_mut() {
                if r.var == from {
                    r.served.retain(|s| s.var != win.var);
                } else if r.var == to && !r.served.iter().any(|s| s.var == win.var) {
                    r.served.push(win.clone());
                }
            }
        }
    }
    Ok(())
}

/// Moves each rescan window whose raw columns a raw ring already stores into
/// that ring's [`RingSpec::served`], so the stream keeps one buffer, not two.
/// A `back > 0` ring holds bars `[cursor - lag - back, cursor]`; a `back == 0`
/// ring holds `[cursor - lag, cursor - 1]`, so it serves only a window that
/// never reads offset 0. Either covers the window's deepest bar
/// `cursor - cap + 1` exactly when `cursor - cap + back + 1 - var` is proved
/// non-negative; Open re-checks the capacity. Unproved, the window keeps its
/// buffer.
fn serve_windows_from_rings(
    model: &mut StreamModel,
    prologue: &[Statement],
    epilogue: &[Statement],
    mut facts: Vec<Expr>,
    lookup: &dyn CalleeLookup,
) {
    if model.windows().is_empty() {
        return;
    }
    if let Some(id) = &model.identity {
        facts.push(Expr::Not(Box::new(id.condition.clone())));
    }
    let input = crate::ring_lag::LagProofInput {
        prologue,
        region: model.body,
        epilogue,
        cursor: &model.cursor,
        facts,
        lookup,
    };
    let mut picks: Vec<(usize, usize)> = Vec::new();
    for (wi, win) in model.windows().iter().enumerate() {
        let pick = model.rings().iter().position(|r| {
            if r.derived.is_some()
                || (r.back == 0 && (win.min_off < 1 || r.fwd != 0))
                || !win.arrays.iter().all(|a| r.arrays.contains(a))
            {
                return false;
            }
            let at = Expr::BinOp(
                Box::new(Expr::BinOp(
                    Box::new(Expr::Var(model.cursor.clone())),
                    BinOp::Sub,
                    Box::new(win.cap.clone()),
                )),
                BinOp::Add,
                Box::new(Expr::IntLiteral(r.back + 1)),
            );
            crate::ring_lag::reach_lower_bounds(model.func, &input, &[(r.var.as_str(), &at)])[0]
                .is_some_and(|lb| lb >= 0)
        });
        if let Some(ri) = pick {
            picks.push((wi, ri));
        }
    }
    if let Steady::Batch { rings, windows, .. } = &mut model.steady {
        for &(wi, ri) in picks.iter().rev() {
            let win = windows.remove(wi);
            rings[ri].served.push(win);
        }
    }
}

/// The least capacity ring `ring` needs to serve window `win`, which Open checks.
/// A `back == 0` ring's capacity is its lag, so it needs the deepest offset only.
#[must_use]
pub fn served_cap_floor(ring: &RingSpec, win: &WindowSpec) -> Expr {
    if ring.back > 0 {
        return win.cap.clone();
    }
    match &win.cap {
        Expr::IntLiteral(k) => Expr::IntLiteral(k - 1),
        Expr::BinOp(e, BinOp::Add, one) if matches!(one.as_ref(), Expr::IntLiteral(1)) => (**e).clone(),
        other => Expr::BinOp(Box::new(other.clone()), BinOp::Sub, Box::new(Expr::IntLiteral(1))),
    }
}

/// Sets [`RingSpec::lag_ge1`] on each `back == 0` ring the body Open
/// transcribes (`prologue ++ model.body ++ epilogue`) proves. `facts` hold on
/// every path into the model's transition; the identity branch, which every
/// step tests above the ring code, adds its negation.
fn prove_ring_lags(
    model: &mut StreamModel,
    prologue: &[Statement],
    epilogue: &[Statement],
    mut facts: Vec<Expr>,
    lookup: &dyn CalleeLookup,
) {
    let vars: Vec<String> = model
        .rings()
        .iter()
        .filter(|r| r.back == 0)
        .map(|r| r.var.clone())
        .collect();
    if vars.is_empty() {
        return;
    }
    if let Some(id) = &model.identity {
        facts.push(Expr::Not(Box::new(id.condition.clone())));
    }
    let input = crate::ring_lag::LagProofInput {
        prologue,
        region: model.body,
        epilogue,
        cursor: &model.cursor,
        facts,
        lookup,
    };
    let refs: Vec<&str> = vars.iter().map(String::as_str).collect();
    let bounds = crate::ring_lag::ring_lag_lower_bounds(model.func, &input, &refs);
    let mut locals = Vec::new();
    if let Steady::Batch { rings, .. } = &mut model.steady {
        for r in rings.iter_mut() {
            if let Some(i) = vars.iter().position(|v| *v == r.var) {
                r.lag_ge1 = bounds[i].is_some_and(|lb| lb >= 1);
                if r.lag_ge1 {
                    locals.push((ring_cap_local(&r.var), VarType::Integer));
                }
            }
        }
    }
    model.temps.extend(locals);
}

/// Refuse an extrema body that can read before its window start. Open sizes
/// the automaton's ring from `cursor - trailing`, so an older read lands on a
/// slot the ring has reused; rounding the ring up to a power of two hides that
/// for every window length but the exact powers.
fn check_extrema_reach(
    model: &StreamModel,
    prologue: &[Statement],
    epilogue: &[Statement],
    mut facts: Vec<Expr>,
    lookup: &dyn CalleeLookup,
) -> Result<(), StreamError> {
    let Some(ex) = model.extrema() else { return Ok(()) };
    let (cursor, trailing) = (model.cursor.as_str(), ex.trailing.as_str());
    if let Some(id) = &model.identity {
        facts.push(Expr::Not(Box::new(id.condition.clone())));
    }
    let input = crate::ring_lag::LagProofInput {
        prologue,
        region: model.body,
        epilogue,
        cursor,
        facts,
        lookup,
    };
    let walked = extrema_reads::extrema_reads(&model.steady_stmts, cursor, trailing, &model.bar_inputs);
    // Report the root cause: a jump also fails the window-start proof, and a
    // window start out of step can leave a read unbounded.
    let start = Expr::Var(trailing.to_string());
    if !matches!(walked, Err(StreamError::Unsupported(_)))
        && crate::ring_lag::reach_lower_bounds(model.func, &input, &[(trailing, &start)])[0].is_none()
    {
        return Err(StreamError::Unsupported(format!(
            "extrema automaton: cannot prove `{cursor} - {trailing}` stays what Open captured: \
             both must advance by the same step on every pass, with no parameter reassigned and \
             neither written after the loop"
        )));
    }
    let reads = walked?;
    let queries: Vec<(&str, &Expr)> = reads.iter().map(|(_, e)| (trailing, e)).collect();
    let bounds = crate::ring_lag::reach_lower_bounds(model.func, &input, &queries);
    match reads.iter().zip(bounds).find(|(_, lb)| !lb.is_some_and(|lb| lb >= 0)) {
        None => Ok(()),
        Some(((shown, _), _)) => Err(StreamError::UnsupportedAccess(format!(
            "extrema automaton: `{shown}` is not proved to stay at or after `{trailing}`, \
             the oldest bar the ring holds"
        ))),
    }
}

/// [`analyze`] over an explicit body region with an outputs override. The
/// composed tier analyzes its PRODUCER region this way: the statements up to
/// and including the steady loop, with the intermediate series local
/// (STOCH's `tempBuffer`) standing in as the output the loop writes.
pub fn analyze_region<'a>(
    func: &'a FuncDef,
    body: &'a [Statement],
    outputs: Vec<String>,
) -> Result<StreamModel<'a>, StreamError> {
    analyze_region_scoped(func, body, body, outputs)
}

/// [`analyze_region`] with the declaration scope decoupled from the scanned
/// region. `body` is the region scanned for the steady loop, identity path,
/// and return paths; `decl_scope` is where local declarations and CIRCBUF
/// prologs are resolved (`classify_locals` / `discover_circs`). The dual-mode
/// analyzer scans one arm at a time over a NESTED slice of the function body
/// (the `if` then-body, or the general path after it) whose scalars are
/// declared at the FUNCTION top, so it passes the full body as `decl_scope`.
/// Every other caller passes `decl_scope == body` (a `body[..]` prefix already
/// carries every decl), preserving byte-identical output.
#[allow(clippy::too_many_lines)]
pub fn analyze_region_scoped<'a>(
    func: &'a FuncDef,
    body: &'a [Statement],
    decl_scope: &'a [Statement],
    outputs: Vec<String>,
) -> Result<StreamModel<'a>, StreamError> {
    if body.is_empty() {
        return Err(StreamError::Unsupported("empty body".into()));
    }

    let bar_inputs = input_array_names(func);
    let param_name_list: Vec<String> =
        func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let (identity, identity_idx) =
        detect_identity_path(body, &bar_inputs, &outputs, &param_name_list);
    check_return_paths(body, identity_idx)?;

    let (loop_form, steady_stmts, cursor, counter) = extract_steady(body, &bar_inputs)?;
    // Normalize `in[cond ? a : b]` into `cond ? in[a] : in[b]` so index
    // classification sees plain index forms (CDLKICKINGBYLENGTH). Pure
    // expressions only; semantics and FP behavior are identical.
    let steady_stmts = hoist_ternary_indices(&steady_stmts);
    // Normalize cursor-anchored ascending windows
    // `for (i = cursor - E; i <= cursor; i++)` into the descending counter
    // form `for (w = E; w >= 0; w--)` with `i` := `cursor - w` (IMI) — the
    // reads become in[cursor - w], the standard rescan-window shape.
    let steady_stmts = reindex_cursor_windows(&steady_stmts, &cursor);
    // Two more general steady-loop normalizations that decouple the transition
    // from the absolute cursor index (bit-preserving; each a no-op unless its
    // shape is present). First drop a warm-up output gate, then carry any
    // `cursor % 2` branch as state. (HT_DCPERIOD is the first consumer of both.)
    let steady_stmts = strip_cursor_output_gate(steady_stmts, &cursor);
    let (steady_stmts, parity) = carry_cursor_parity(steady_stmts, &cursor);

    // --- array accesses ----------------------------------------------------

    let scanned = scan_accesses(&steady_stmts, &bar_inputs, &outputs, &cursor)?;
    let ScannedAccesses {
        lags,
        trailing,
        ring_back,
        ring_fwd,
        windows: scanned_windows,
        window_floors,
        out_index_vars,
    } = scanned;
    let (steady_stmts, periodic) = match steady_loop_index(body) {
        Some(at) => periodic::carry_periodic_countdown(steady_stmts, &body[..at], &out_index_vars),
        None => (steady_stmts, Vec::new()),
    };
    // #229: a trailing index whose arrays are read ONLY through one derived
    // scalar keeps a single ring of that scalar instead of one ring per array.
    // This runs BEFORE the fold below, so it sees raw `in<Array>[v]` reads; a
    // later pass reading these statements sees `derived[v]` instead, which is a
    // different shape key -- which is why the window election below sits HERE,
    // beside this one, and not downstream of either fold.
    let derived_slots: BTreeMap<String, DerivedRing> =
        eligible_derived(&steady_stmts, &trailing, &bar_inputs);

    let ring_vars: BTreeSet<String> = trailing.keys().cloned().collect();
    check_window_disjoint(&scanned_windows, &ring_vars, &cursor)?;
    let mut rings = assemble_rings(trailing.clone(), &ring_back, &ring_fwd, &bar_inputs);
    for ring in &mut rings {
        if let Some(dr) = derived_slots.get(&ring.var) {
            ring.arrays = vec![dr.slot.clone()];
            ring.derived = Some(dr.clone());
        }
    }
    // #229 last tranche: a rescan window read only through shapes those rings
    // already store keeps NO buffer -- the read is routed into the ring. Both
    // elections read the raw statements; both folds then run, in either order,
    // because each matches on its own index form.
    let window_folds =
        eligible_window_folds(&steady_stmts, &scanned_windows, &window_floors, &rings, &cursor);
    let steady_stmts = fold_derived_reads(&steady_stmts, &derived_slots);
    let (steady_stmts, folded_windows) =
        apply_window_folds(steady_stmts, &window_folds, &cursor, &bar_inputs);
    let all_windows = assemble_windows(scanned_windows, &window_floors, &bar_inputs, &steady_stmts);
    let window_count = all_windows.len();
    let mut windows: Vec<WindowSpec> = Vec::new();
    for w in all_windows {
        if !folded_windows.contains(&w.var) {
            windows.push(w);
            continue;
        }
        for f in window_folds.iter().filter(|f| f.win_var == w.var) {
            if let Some(r) = rings.iter_mut().find(|r| r.var == f.ring_var && r.back == 0) {
                if !r.served.iter().any(|s| s.var == w.var) {
                    r.served.push(w.clone());
                }
            }
        }
    }
    // The synthetic names both folds introduce: real references in the loop,
    // never declared symbols.
    let synthetic_slots: BTreeSet<String> = derived_slots
        .values()
        .map(|d| d.slot.clone())
        .chain(
            window_folds
                .iter()
                .filter(|f| folded_windows.contains(&f.win_var))
                .map(|f| window_slot_name(&f.ring_var)),
        )
        .chain(periodic::state_fields(&periodic))
        .chain((!periodic.is_empty()).then(|| periodic::OUT_COUNT.to_string()))
        .collect();

    let out_feedback = collect_out_feedback(&steady_stmts, &outputs);
    check_no_output_read_back(&steady_stmts, &outputs)?;

    // --- locals ------------------------------------------------------------
    // Local decls / CIRCBUF prologs resolve in `decl_scope` (the full function
    // body for a dual-mode arm; identical to `body` for every other caller).
    let (circs, circ_extra) = discover_circs(decl_scope, &steady_stmts);

    let ctx = ClassifyCtx {
        body: decl_scope,
        steady_stmts: &steady_stmts,
        func,
        cursor: &cursor,
        counter: counter.as_deref(),
        out_index_vars: &out_index_vars,
        bar_inputs: &bar_inputs,
        outputs: &outputs,
        circ_extra: &circ_extra,
        parity_field: parity.as_ref().map(|p| p.field.as_str()),
    };
    let (extrema, mut classified) = classify_or_extrema(
        &ctx,
        &synthetic_slots,
        &ring_vars,
        &trailing,
        // The PRE-fold count: the refusal below asks whether the batch body has
        // a rescan window at all, not whether one kept a buffer. An extrema
        // automaton reads through its own ring and `model.rings()` is empty
        // under it, so a folded read would have no ring to resolve against.
        window_count,
        &circs,
    )?;
    force_circ_index_state(&mut classified, &circs);
    let (mut state, temps) = classified;
    // The carried parity field is synthetic (no VarDecl): classify_locals skips
    // it, so append it as an ordinary int state field here (emitter seeds/flips
    // it — see ParitySpec). Appended last: deterministic, after real locals.
    if let Some(ps) = &parity {
        state.push((ps.field.clone(), VarType::Integer));
    }
    for f in periodic::state_fields(&periodic) {
        state.push((f, VarType::Integer));
    }

    // Lags in input signature order. The automaton's ring answers for its arrays.
    let lag_slots: Vec<LagSlot> = bar_inputs
        .iter()
        .filter(|a| !extrema.as_ref().is_some_and(|e| e.arrays.contains(a)))
        .filter_map(|a| {
            lags.get(a).map(|d| LagSlot {
                array: a.clone(),
                depth: *d,
            })
        })
        .collect();

    // The fundamentally-exclusive steady kind. `classify_or_extrema` /
    // `build_extrema` guarantee rings/windows/circs/counter are empty when an
    // extrema automaton is present, so the `Extrema` arm carries none of them
    // and the `Batch` arm takes the trailing rings directly — the enum IS the
    // "effective rings" fold (no separate temporary that could go stale).
    let steady = match extrema {
        Some(e) => Steady::Extrema(e),
        None => Steady::Batch {
            rings,
            windows,
            circs,
            counter,
        },
    };

    // Tier is derived from the steady kind's effective view: an extrema
    // automaton reads through its own ring, so it presents no trailing
    // rings/windows/circs (byte-identical to the old `rings_effective` inputs,
    // since those fields are provably empty on that arm).
    let tier = match &steady {
        Steady::Extrema(e) => derive_tier(&state, &lag_slots, &[], &[], &[], None, Some(e)),
        Steady::Batch {
            rings,
            windows,
            circs,
            counter,
        } => derive_tier(
            &state,
            &lag_slots,
            rings,
            windows,
            circs,
            counter.as_deref(),
            None,
        ),
    };

    let mut model = StreamModel {
        func,
        out_feedback,
        body,
        tier,
        loop_form,
        steady_stmts,
        cursor,
        out_index_vars,
        bar_inputs,
        outputs,
        state,
        temps,
        lags: lag_slots,
        steady,
        identity,
        identity_hoisted: false,
        parity,
        periodic,
        merged: None,
    };
    // Drift-proof the cached tier: re-derive it from the FINAL model (through
    // the accessors) and confirm it matches. Catches any construction bug that
    // drops tier-relevant data into the wrong steady arm.
    debug_assert_eq!(
        model.tier,
        derive_tier(
            &model.state,
            &model.lags,
            model.rings(),
            model.windows(),
            model.circs(),
            model.counter(),
            model.extrema(),
        )
    );
    let ring_pos: Vec<(String, VarType)> = model
        .rings()
        .iter()
        .map(|r| (ring_pos_local(&r.var), VarType::Integer))
        .collect();
    model.temps.extend(ring_pos);
    Ok(model)
}

/// Recognize a param-selected dual-mode body (DI/DM): a shared prologue, a
/// leading `if (<param predicate>) { <steady loop>; return SUCCESS; }` arm, and
/// a fall-through general path with its own steady loop. Each arm is analyzed
/// as an independent [`StreamModel`] over its own body slice, with the FULL
/// body as the declaration scope (both arms' scalars are declared at the
/// function top). Returns [`StreamError::NoSteadyLoop`] when the body is not
/// dual-mode-shaped (the gate then falls through to dispatch/composed); a shape
/// match whose arm is genuinely unstreamable propagates that arm's error.
///
/// Tried only AFTER the single-loop [`analyze`] fails, so an ordinary function
/// with a leading `period == 1` identity path (T3) — which analyzes cleanly as
/// a Loop carrying an [`IdentityPath`] — is never misclassified here. A
/// dual-mode body may carry one too (HMA): it is recognized, excluded from the
/// arm scan, and attached to BOTH modes.
pub fn analyze_dual_mode(func: &FuncDef) -> Result<DualModePlan<'_>, StreamError> {
    analyze_dual_mode_with(func, &NoCallees)
}

/// [`analyze_dual_mode`], resolving other functions' lookbacks through `lookup`.
pub fn analyze_dual_mode_with<'a>(
    func: &'a FuncDef,
    lookup: &dyn CalleeLookup,
) -> Result<DualModePlan<'a>, StreamError> {
    let body: &[Statement] = func.stream_source();
    let params: BTreeSet<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let outputs: Vec<String> = func.outputs.iter().map(|o| o.name.clone()).collect();

    // A leading `param == 1` identity path (HMA) is recognized here rather than
    // mistaken for mode A: it has the early-return arm's shape (param-pure
    // guard, a copy loop, `return SUCCESS`). Both arms carry it, so each mode's
    // transition short-circuits on it and each Open emits the same fast path.
    let param_list: Vec<String> = params.iter().cloned().collect();
    let (identity, identity_idx) =
        detect_identity_path(body, &input_array_names(func), &outputs, &param_list);

    let ends_in_success = |b: &[Statement]| {
        matches!(
            b.last(),
            Some(Statement::Return { value: Some(Expr::Var(v)) })
                if matches!(v.as_str(), "SUCCESS" | "TA_SUCCESS")
        )
    };
    // A dual-mode arm is a steady loop (over the output range) — not a trivial
    // scalar branch. This excludes the prologue's `if (period > 1) lookbackTotal
    // = ... else lookbackTotal = 1` (both arms plain assignments) from the
    // if/else form.
    let has_loop = |b: &[Statement]| {
        b.iter().any(|s| {
            matches!(
                s,
                Statement::While { .. }
                    | Statement::DoWhile { .. }
                    | Statement::For { .. }
                    | Statement::ForC { .. }
            )
        })
    };
    // Find the FIRST top-level param-guarded branch of either form. The no-data
    // guard `if (startIdx > endIdx) return SUCCESS` is excluded by the params-only
    // condition (it references startIdx/endIdx).
    let mut found: Option<(usize, bool)> = None; // (index, is_if_else)
    for (i, s) in body.iter().enumerate() {
        if Some(i) == identity_idx {
            continue;
        }
        let Statement::If {
            condition,
            then_body,
            else_body,
            ..
        } = s
        else {
            continue;
        };
        if !expr_is_param_pure(condition, &params) {
            continue;
        }
        // Early-return form (DI/DM): empty else, the then-arm is a steady loop
        // ending in SUCCESS, and a general path follows.
        if else_body.is_empty()
            && ends_in_success(then_body)
            && has_loop(then_body)
            && i + 1 < body.len()
        {
            found = Some((i, false));
            break;
        }
        // If/else form (TRIMA): a real else, each arm is a steady loop, and
        // NEITHER returns (both fall through to a shared epilogue).
        //
        // A `<param> <= <literal>` threshold is nothing special here. Two
        // interchangeable bodies — one a perf specialization of the other — are
        // declared as `<name>` plus a `PRAGMA TA_ALT` alternate, never as two
        // arms of a branch, so a threshold if/else in a body means what any
        // other predicate means: two genuinely different arms, both of which
        // stream.
        if !else_body.is_empty()
            && has_loop(then_body)
            && has_loop(else_body)
            && !ends_in_success(then_body)
            && !ends_in_success(else_body)
        {
            found = Some((i, true));
            break;
        }
    }
    let Some((arm_idx, is_if_else)) = found else {
        return Err(StreamError::NoSteadyLoop);
    };

    // Real borrows of `body` (lifetime tied to `func`) — no synthetic Vecs, so
    // each mode's StreamModel can borrow its region. The full body is the
    // declaration scope for both arms.
    let Statement::If {
        condition,
        then_body,
        else_body,
        ..
    } = &body[arm_idx]
    else {
        unreachable!("arm_idx indexes the recognized If")
    };
    let prologue = &body[..arm_idx];
    // Mode A is always the `then` arm. Mode B is the `else` arm (if/else form) or
    // the fall-through tail after the returning arm (early-return form).
    let (then_region, alt_region, epilogue): (&[Statement], &[Statement], &[Statement]) =
        if is_if_else {
            (then_body, else_body, &body[arm_idx + 1..])
        } else {
            (then_body, &body[arm_idx + 1..], &[])
        };
    let mut mode_a = analyze_region_scoped(func, then_region, body, outputs.clone())?;
    let mut mode_b = analyze_region_scoped(func, alt_region, body, outputs)?;
    // The identity lives in the shared prologue, so neither region-scoped
    // analysis can see it; hand it to both so every mode-selected surface
    // (step, Open, OpenAndFill) short-circuits exactly as the batch does.
    // Every one of those surfaces tests it ONCE, above the mode predicate, so
    // the arms themselves must not re-test it: an arm's predicate is param-pure
    // and can exclude the identity value outright (HMA's `period == 2 ||
    // period == 3`), which would leave a `period == 1` branch that no input can
    // reach.
    mode_a.identity.clone_from(&identity);
    mode_b.identity = identity;
    mode_a.identity_hoisted = true;
    mode_b.identity_hoisted = true;
    prove_buffers(&mut mode_a, prologue, epilogue, vec![condition.clone()], lookup)?;
    prove_buffers(
        &mut mode_b,
        prologue,
        epilogue,
        vec![Expr::Not(Box::new(condition.clone()))],
        lookup,
    )?;

    Ok(DualModePlan {
        func,
        predicate: condition.clone(),
        prologue,
        mode_a,
        mode_b,
        epilogue,
    })
}

/// Recognize a dispatch body: an optional leading "nothing to produce" guard,
/// an optional identity path, then a single switch over an enum optional param
/// whose arms delegate the whole range to other indicator functions, then
/// `return <retcode-var>`.
///
/// Strictness contract: an arm whose callee is stream-flagged MUST match the
/// strict whole-range delegation shape — a mismatch is a hard error, never a
/// silent downgrade to a reject arm (that would turn a generator regression
/// into a vacuous verification pass). Arms with unflagged callees (MAMA,
/// TRIMA until its stream lands) become reject arms regardless of shape.
pub fn analyze_dispatch<'a>(
    func: &'a FuncDef,
    lookup: &dyn CalleeLookup,
) -> Result<DispatchPlan<'a>, StreamError> {
    let body: &[Statement] = func.stream_source();
    let bar_inputs = input_array_names(func);
    let outputs: Vec<String> = func.outputs.iter().map(|o| o.name.clone()).collect();
    let params: Vec<String> = func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let (identity, identity_idx) = detect_identity_path(body, &bar_inputs, &outputs, &params);
    let guard_idx = detect_empty_range_guard(func, body);

    // A body without a top-level switch is not dispatch-shaped AT ALL:
    // report NoSteadyLoop so validate_streamable surfaces the loop-tier
    // error (the actionable one for the 131 loop functions) instead of a
    // dispatch-shape complaint about their first non-decl statement.
    if !body
        .iter()
        .any(|s| matches!(s, Statement::Switch { .. }))
    {
        return Err(StreamError::NoSteadyLoop);
    }

    // Structural scan of the top level: decls/comments, the empty-range guard,
    // the identity path, exactly one switch, and a final `return <var>`.
    let mut switch_idx: Option<usize> = None;
    let mut ret_var: Option<&str> = None;
    for (i, s) in body.iter().enumerate() {
        if Some(i) == identity_idx || Some(i) == guard_idx {
            continue;
        }
        let is_last = i == body.len() - 1;
        match s {
            Statement::VarDecl { .. } | Statement::Comment(_) => {}
            Statement::Switch { .. } => {
                if switch_idx.is_some() {
                    return Err(StreamError::Unsupported(
                        "dispatch body has more than one switch".into(),
                    ));
                }
                switch_idx = Some(i);
            }
            Statement::Return {
                value: Some(Expr::Var(v)),
            } if is_last => ret_var = Some(v),
            other => {
                return Err(StreamError::Unsupported(format!(
                    "dispatch body has an unrecognized top-level statement ({})",
                    stmt_kind(other)
                )));
            }
        }
    }
    let Some(Statement::Switch {
        expr: subject,
        cases,
        default,
    }) = switch_idx.map(|i| &body[i])
    else {
        return Err(StreamError::NoSteadyLoop);
    };
    // LEADING, not merely present: the whole point of the guard is that the
    // switch never forwards on a range shorter than the lookback. Behind the
    // switch it would answer 0,0 with the same values and only the nightly
    // phantom-I/O sweep could tell, so it is rejected here instead.
    if let (Some(g), Some(sw)) = (guard_idx, switch_idx) {
        if g > sw {
            return Err(StreamError::Unsupported(
                "dispatch body's \"nothing to produce\" guard sits after the switch; \
                 it must lead, or the switch forwards on a range that produces nothing"
                    .into(),
            ));
        }
    }
    let ret_var = ret_var.ok_or_else(|| {
        StreamError::Unsupported("dispatch body does not end in `return <retcode>`".into())
    })?;

    // Subject must be an enum optional param.
    let param = match subject {
        Expr::Var(v)
            if func
                .optional_inputs
                .iter()
                .any(|p| p.name == *v && matches!(p.param_type, ParamType::Enum(_))) =>
        {
            v.clone()
        }
        _ => {
            return Err(StreamError::Unsupported(
                "dispatch switch subject is not an enum optional param".into(),
            ));
        }
    };

    // The default arm must not delegate to an indicator (MA's is a plain
    // `retCode = TA_BAD_PARAM`, which Open mirrors by construction).
    if !find_indicator_calls(default.as_slice(), lookup).is_empty() {
        return Err(StreamError::Unsupported(
            "dispatch default arm calls an indicator".into(),
        ));
    }

    let mut arms = Vec::new();
    for (label, stmts) in cases {
        arms.push(parse_dispatch_arm(
            label, stmts, func, lookup, ret_var, &bar_inputs, &outputs,
        )?);
    }
    if !arms.iter().any(|a| a.supported) {
        return Err(StreamError::Unsupported(
            "dispatch body has no stream-flagged callee arm".into(),
        ));
    }
    Ok(DispatchPlan {
        func,
        param,
        arms,
        identity,
    })
}

/// Recognize a composed body: an optional steady producer loop
/// materializing one intermediate series, then a tail pipeline of
/// whole-range sub-calls to stream-flagged callees over materialized
/// series (or the caller's single real bar input), tail-aligning memmoves
/// into outputs, per-bar combine maps, and guard/free/bookkeeping
/// statements. Strict: any unrecognized tail statement is an error, and a
/// sub-call to an unflagged callee is an error (a composed function only
/// streams when every piece does — there is no per-arm reject here).
#[allow(clippy::too_many_lines, clippy::cognitive_complexity)]
pub fn analyze_composed<'a>(
    func: &'a FuncDef,
    lookup: &dyn CalleeLookup,
) -> Result<ComposedPlan<'a>, StreamError> {
    let body: &[Statement] = func.stream_source();
    let bar_inputs = input_array_names(func);
    let outputs: Vec<String> = func.outputs.iter().map(|o| o.name.clone()).collect();

    // Producer loop = the LAST top-level loop over endIdx, if any.
    let is_endidx_loop = |s: &Statement| match s {
        Statement::While { condition, .. }
        | Statement::DoWhile { condition, .. }
        | Statement::ForC { condition, .. } => endidx_cursor(condition).is_some(),
        _ => false,
    };
    let loop_pos = body.iter().rposition(is_endidx_loop);

    // The tail starts after the producer loop, or (loopless pipelines) at
    // the first sub-call statement; everything before is the prologue.
    let is_subcall = |s: &Statement| {
        matches!(s,
            Statement::Assign { value: Expr::FuncCall(name, _), .. }
                if lookup.callee(name).is_some())
    };
    let tail_start = match loop_pos {
        Some(lp) => lp + 1,
        None => body
            .iter()
            .position(is_subcall)
            .ok_or(StreamError::NoSteadyLoop)?,
    };
    let region = &body[..tail_start];
    let tail = &body[tail_start..];
    // A leading parameter-guarded fast-path block (BBANDS's SMA path) is a
    // specialization: exclude it from the region Open transcribes, so the
    // composition covers the general path alone. The
    // sub-calls that make it non-streamable in place are nested inside the block,
    // so the top-level `is_subcall` scan above never selected it as the tail
    // start (`tail` therefore has no fast-path block to filter).
    let params_pre: BTreeSet<String> =
        func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    // Enum (MA-type) optional params: an enum-guarded fast-path block is a
    // batch-only specialization even without a sub-call. See `is_fastpath_block`.
    let enum_params: BTreeSet<String> = func
        .optional_inputs
        .iter()
        .filter(|p| matches!(p.param_type, ParamType::Enum(_)))
        .map(|p| p.name.clone())
        .collect();
    let is_fast = |st: &Statement| is_fastpath_block(st, &params_pre, &enum_params, lookup);
    let arm = streamed_arm(func, region, &is_fast, lookup)?;
    let region_open: Vec<Statement> = region
        .iter()
        .filter(|st| !is_fast(st))
        .cloned()
        .collect();
    // Composed-shaped = the tail delegates to another indicator. A tail of
    // plain bookkeeping (outBegIdx writes, the final return) is an ordinary
    // loop function: report NoSteadyLoop so the loop-tier error surfaces.
    if !tail.iter().any(is_subcall) {
        return Err(StreamError::NoSteadyLoop);
    }

    // Producer analysis (when a loop exists): the ONE non-output local
    // array the loop writes is the intermediate series.
    let mut intermediates: Vec<String> = Vec::new();
    let (producer, series) = if let Some(lp) = loop_pos {
        let loop_body: &[Statement] = match &body[lp] {
            Statement::While { body, .. }
            | Statement::DoWhile { body, .. }
            | Statement::ForC { body, .. } => body,
            _ => unreachable!("matched as loop above"),
        };
        let mut written: BTreeSet<String> = BTreeSet::new();
        for st in loop_body {
            walk_assign_targets(st, &mut |t| {
                if let Expr::ArrayAccess(name, _) = t {
                    written.insert(name.clone());
                }
            });
        }
        written.retain(|n| !outputs.contains(n) && !bar_inputs.contains(n));
        if written.len() != 1 {
            return Err(StreamError::Unsupported(format!(
                "composed producer loop must write exactly one intermediate series, found {}",
                written.len()
            )));
        }
        let series = written.into_iter().next().expect("len checked");
        intermediates.push(series.clone());
        let producer = analyze_region(func, region, vec![series.clone()])?;
        check_extrema_reach(&producer, &[], tail, vec![], lookup)?;
        (Some(producer), Some(series))
    } else {
        // Loopless: the prologue must be pure scalar setup (no array
        // writes at all — guards/decls/lookback computations only). The
        // excluded fast-path block is not part of it.
        let mut bad = false;
        for st in &region_open {
            walk_assign_targets(st, &mut |t| {
                if matches!(t, Expr::ArrayAccess(..)) {
                    bad = true;
                }
            });
        }
        if bad {
            return Err(StreamError::Unsupported(
                "loopless composed prologue writes an array".into(),
            ));
        }
        (None, None)
    };

    // The caller's own bar inputs may feed a sub-call directly — a single real
    // input (STOCHRSI's rsi(inReal); STDDEV's var(inReal)) or several price
    // inputs (ADXR's adx(inHigh, inLow, inClose)). In the stream these arrive
    // as the update scalars, so the sub handle is fed them per bar.
    let direct_inputs: BTreeSet<String> = bar_inputs.iter().cloned().collect();

    // --- tail pipeline -------------------------------------------------------
    let params: BTreeSet<String> = func
        .optional_inputs
        .iter()
        .map(|p| p.name.clone())
        .collect();
    let mut subs: Vec<SubCallStep> = Vec::new();
    let mut steps: Vec<UpdateStep> = Vec::new();
    let mut series_frees: Vec<SeriesFree> = Vec::new();
    let mut freed: BTreeSet<String> = BTreeSet::new();
    let mut map_temp_names: BTreeSet<String> = BTreeSet::new();
    // Scalars the tail sets outside any map: a map reading one reads the value
    // the batch left there, so the stream carries it in the handle.
    let mut tail_scalars: BTreeSet<String> = BTreeSet::new();
    // Set after a map has run: Open would see the write and a step never would.
    let mut late_scalars: BTreeSet<String> = BTreeSet::new();
    let mut defined: BTreeSet<String> = intermediates.iter().cloned().collect();
    let mut decls: BTreeMap<String, VarType> = BTreeMap::new();
    collect_var_decls(body, &mut decls);
    // Tail scalars a variant selector reads: map state no map may move.
    let mut selector_state: BTreeSet<String> = BTreeSet::new();
    // A failure return inserted before the tail allocates a series would free
    // it unallocated.
    let replayable = |ser: &str| !region_mallocs_series(tail, ser);
    for (i, st) in tail.iter().enumerate() {
        match st {
            Statement::Comment(_) => {}
            // Whole-range sub-call over materialized series / the bar input.
            Statement::Assign {
                target: Expr::Var(_),
                value: Expr::FuncCall(callee, args),
                compound: false,
            } if lookup.callee(callee).is_some() => {
                let sig = lookup.callee(callee).expect("checked");
                if !sig.streaming {
                    return Err(StreamError::UnsupportedCall(format!(
                        "composed sub-call `{callee}` has no stream"
                    )));
                }
                if args.len() != 2 + sig.n_inputs + sig.n_opts + 2 + sig.n_outputs {
                    return Err(StreamError::Unsupported(format!(
                        "composed sub-call `{callee}` has an unexpected argument count"
                    )));
                }
                let as_series = |e: &Expr| -> Result<String, StreamError> {
                    match e {
                        Expr::Var(v) => Ok(v.clone()),
                        _ => Err(StreamError::Unsupported(format!(
                            "composed sub-call `{callee}` uses a non-plain series argument"
                        ))),
                    }
                };
                let mut srcs = Vec::new();
                for k in 0..sig.n_inputs {
                    let src = as_series(&args[2 + k])?;
                    if !defined.contains(&src) && !direct_inputs.contains(&src) {
                        return Err(StreamError::Unsupported(format!(
                            "composed sub-call `{callee}` reads `{src}` before it is materialized"
                        )));
                    }
                    srcs.push(src);
                }
                let dst_arg_base = 2 + sig.n_inputs + sig.n_opts + 2;
                let mut dsts = Vec::new();
                for k in 0..sig.n_outputs {
                    let dst = as_series(&args[dst_arg_base + k])?;
                    if !srcs.contains(&dst)
                        && !outputs.contains(&dst)
                        && !defined.contains(&dst)
                        && !intermediates.contains(&dst)
                    {
                        // A fresh intermediate series (STOCHRSI's RSI buffer).
                        intermediates.push(dst.clone());
                    }
                    defined.insert(dst.clone());
                    dsts.push(dst);
                }
                let first_opt_arg = 2 + sig.n_inputs;
                let opt_args: Vec<Expr> =
                    args[first_opt_arg..first_opt_arg + sig.n_opts].to_vec();
                for a in &opt_args {
                    let mut names = BTreeSet::new();
                    expr_var_names(a, &mut names);
                    if !names.iter().all(|nm| params.contains(nm)) {
                        return Err(StreamError::Unsupported(format!(
                            "composed sub-call `{callee}` has an impure optional argument"
                        )));
                    }
                }
                steps.push(UpdateStep::Sub {
                    sub_idx: subs.len(),
                });
                subs.push(SubCallStep {
                    tail_idx: i,
                    callee: callee.clone(),
                    opt_args,
                    s_arg: args[0].clone(),
                    e_arg: args[1].clone(),
                    srcs,
                    dsts,
                });
            }
            // Tail-aligning copy into an output.
            Statement::Expr(Expr::FuncCall(name, args))
                if name == "memmove" && args.len() == 3 =>
            {
                let dst = match &args[0] {
                    Expr::Var(v) => v.clone(),
                    _ => {
                        return Err(StreamError::Unsupported(
                            "composed memmove destination is not a plain series".into(),
                        ));
                    }
                };
                let src = match &args[1] {
                    Expr::AddressOf(inner) => match inner.as_ref() {
                        Expr::ArrayAccess(sname, _) => sname.clone(),
                        _ => {
                            return Err(StreamError::Unsupported(
                                "composed memmove source is not a series tail".into(),
                            ));
                        }
                    },
                    _ => {
                        return Err(StreamError::Unsupported(
                            "composed memmove source is not a series tail".into(),
                        ));
                    }
                };
                if !defined.contains(&src) || !outputs.contains(&dst) {
                    return Err(StreamError::Unsupported(
                        "composed memmove does not align a series into an output".into(),
                    ));
                }
                defined.insert(dst.clone());
                steps.push(UpdateStep::Align { dst, src, copy: false });
            }
            // Per-bar combine map over materialized series (STDDEV's sqrt
            // variants), possibly wrapped in a param-selected If.
            Statement::ForC { .. } if is_map_prelude_loop(st, lookup) => {
                collect_scalar_writes(st, &mut tail_scalars);
                if steps.iter().any(|s| matches!(s, UpdateStep::Map { .. })) {
                    collect_scalar_writes(st, &mut late_scalars);
                }
            }
            Statement::ForC { .. } => {
                check_map_step(st, &defined, &params, lookup, &mut map_temp_names)?;
                for o in map_output_writes(st, &outputs) {
                    defined.insert(o);
                }
                push_map_series(st, &outputs, &mut intermediates);
                steps.push(UpdateStep::Map { tail_idx: i });
            }
            Statement::If {
                condition,
                then_body,
                else_body,
                ..
            } if is_map_variant_if(then_body, else_body) => {
                let Some(state) =
                    variant_condition_state(condition, func, &params, &decls, &tail_scalars)
                else {
                    return Err(StreamError::Unsupported(
                        "composed map variant condition is not param-pure".into(),
                    ));
                };
                map_temp_names.extend(state.iter().cloned());
                selector_state.extend(state);
                for branch in [then_body, else_body] {
                    for bst in branch.iter().filter(|x| !matches!(x, Statement::Comment(_))) {
                        check_map_step(bst, &defined, &params, lookup, &mut map_temp_names)?;
                    }
                }
                for o in map_output_writes(st, &outputs) {
                    defined.insert(o);
                }
                push_map_series(st, &outputs, &mut intermediates);
                steps.push(UpdateStep::Map { tail_idx: i });
            }
            // Guards (retCode / nbElement checks with early returns) and the
            // bufferIsAllocated free: transcribed verbatim in Open, absent
            // from the per-bar pipeline. Strictly bounded shape.
            Statement::If { .. } => {
                check_composed_guard(st, &defined, lookup)?;
                for ser in intermediates.clone() {
                    if !freed.contains(&ser) && guard_frees_series(st, &ser) && replayable(&ser) {
                        freed.insert(ser);
                        series_frees.push(SeriesFree {
                            tail_idx: i,
                            stmt: st.clone(),
                        });
                    }
                }
            }
            // Out-meta bookkeeping (Open maps them to dummies).
            Statement::Assign {
                target: Expr::PointerDeref(p),
                ..
            } if p == "outBegIdx" || p == "outNBElement" => {}
            // Scalar tail locals (APO/PPO's alignment offset): Open-only.
            Statement::Assign {
                target: Expr::Var(v),
                ..
            } if !defined.contains(v) && !outputs.contains(v) => {
                tail_scalars.insert(v.clone());
                if steps.iter().any(|s| matches!(s, UpdateStep::Map { .. })) {
                    late_scalars.insert(v.clone());
                }
            }
            Statement::Expr(Expr::FuncCall(name, args)) if name == "free" => {
                // A bare unconditional free of an intermediate series is
                // just as replayable on inserted failure returns as the
                // guarded form (a sub-call can never legally read a series
                // after batch freed it, so the replay is always pre-free).
                if let Some(Expr::Var(v)) = args.first() {
                    if intermediates.contains(v) && !freed.contains(v) && replayable(v) {
                        freed.insert(v.clone());
                        series_frees.push(SeriesFree {
                            tail_idx: i,
                            stmt: st.clone(),
                        });
                    }
                }
            }
            Statement::Return { .. } if i == tail.len() - 1 => {}
            other => {
                return Err(StreamError::Unsupported(format!(
                    "composed tail has an unrecognized statement ({})",
                    stmt_kind(other)
                )));
            }
        }
    }
    if subs.is_empty() {
        return Err(StreamError::NoSteadyLoop);
    }
    // A heap-allocated series with no replayable free would make every
    // inserted failure return (honest Open rejections included) leak it —
    // the exact class LeakSanitizer caught during this tranche. Refuse to
    // build such a plan.
    for ser in &intermediates {
        if !freed.contains(ser) && region_mallocs_series(body, ser) {
            return Err(StreamError::Unsupported(format!(
                "composed series `{ser}` is heap-allocated but the tail has no \
                 replayable free for the inserted failure returns"
            )));
        }
    }
    for out in &outputs {
        if !defined.contains(out) {
            return Err(StreamError::Unsupported(format!(
                "composed pipeline never defines output `{out}`"
            )));
        }
    }
    // Map temps: function-local scalars the maps reference; resolve types
    // from the body's declarations. One the tail also sets outside the maps is
    // map state instead.
    let mut map_temps: Vec<(String, VarType)> = Vec::new();
    let mut map_state: Vec<MapState> = Vec::new();
    let mut map_writes: BTreeSet<String> = BTreeSet::new();
    let mut map_uses: BTreeMap<String, usize> = BTreeMap::new();
    for step in &steps {
        if let UpdateStep::Map { tail_idx } = step {
            collect_scalar_writes(&tail[*tail_idx], &mut map_writes);
            let mut names = BTreeSet::new();
            stmt_var_names_deep(&tail[*tail_idx], &mut names);
            for n in names {
                *map_uses.entry(n).or_default() += 1;
            }
        }
    }
    for name in &map_temp_names {
        let Some(ty) = decls.get(name) else {
            return Err(StreamError::Unsupported(format!(
                "composed map references `{name}` with no visible declaration"
            )));
        };
        if tail_scalars.contains(name) {
            if late_scalars.contains(name) {
                return Err(StreamError::Unsupported(format!(
                    "composed tail sets map state `{name}` after a map has run: Open would \
                     see the write and a step never would"
                )));
            }
            if selector_state.contains(name) && map_writes.contains(name) {
                return Err(StreamError::Unsupported(format!(
                    "composed map variant condition reads `{name}`, which a map moves: batch \
                     selects the variant once, a step on every bar"
                )));
            }
            // Batch runs each map over every bar before the next; a step runs
            // them all on one bar. Only one map may move a value between bars.
            if map_writes.contains(name) && map_uses.get(name).copied().unwrap_or(0) > 1 {
                return Err(StreamError::Unsupported(format!(
                    "composed map state `{name}` moves bar to bar in more than one map"
                )));
            }
            map_state.push(MapState {
                name: name.clone(),
                ty: ty.clone(),
                carried: map_writes.contains(name),
            });
        } else {
            map_temps.push((name.clone(), ty.clone()));
        }
    }
    reject_lag_namespace(body)?;
    let mut cp = ComposedPlan {
        func,
        producer,
        series,
        intermediates,
        subs,
        steps,
        tail,
        region: region_open,
        series_frees,
        map_temps,
        map_state,
        alias_keys: BTreeMap::new(),
        defs: Vec::new(),
        edges: Vec::new(),
        lines: Vec::new(),
        snapshots: Vec::new(),
        open_actions: Vec::new(),
        arm,
    };
    let cl = composed_lag::classify_plan(&cp, lookup)?;
    cp.alias_keys = cl.alias_keys;
    cp.defs = cl.defs;
    cp.edges = cl.edges;
    cp.lines = cl.lines;
    cp.snapshots = cl.snapshots;
    cp.open_actions = cl.open_actions;
    reject_integer_series(&cp, &decls)?;
    // The copy decision tracks storage by name, so an Align that reads its
    // definition through another name of the same series copies.
    let forced: BTreeSet<usize> = cp
        .edges
        .iter()
        .filter_map(|e| match (&e.consumer, &e.class) {
            (Consumer::Align { step }, EdgeClass::Tap { .. }) => Some(*step),
            (Consumer::Align { step }, _)
                if matches!(&cp.steps[*step], UpdateStep::Align { src, .. } if *src != cp.defs[e.def].name) =>
            {
                Some(*step)
            }
            _ => None,
        })
        .collect();
    decide_align_copies(&mut cp.steps, &cp.subs, tail, &bar_inputs, cp.series.as_deref(), &forced);
    reject_reassigned_open_params(&cp)?;
    Ok(cp)
}

/// Refuses an integer series a step would hold in a double: every definition
/// that is neither an input nor an output, and every delay line. The step would
/// then compute in double where batch computes in int (`n / 2`), and C builds it.
fn reject_integer_series(cp: &ComposedPlan, decls: &BTreeMap<String, VarType>) -> Result<(), StreamError> {
    let func = cp.func;
    let is_output = |n: &str| func.outputs.iter().any(|o| o.name == n);
    let is_int = |n: &str| {
        func.outputs.iter().any(|o| o.name == n && o.param_type == ParamType::Integer)
            || func.inputs.iter().any(|i| i.name == n && i.param_type == ParamType::Integer)
            || matches!(decls.get(n), Some(VarType::IntPointer | VarType::IntArray(_)))
    };
    for d in &cp.defs {
        if !matches!(d.site, DefSite::Input) && !is_output(&d.name) && is_int(&d.name) {
            return Err(StreamError::Unsupported(format!(
                "composed intermediate `{}` is an integer series: a step holds an intermediate in a \
                 double, so it would compute in double where batch computes in int",
                d.name
            )));
        }
    }
    for line in &cp.lines {
        let name = &cp.defs[line.def].name;
        if is_int(name) {
            return Err(StreamError::Unsupported(format!(
                "composed stream delays integer series `{name}`: a delay line holds doubles, so a \
                 lagged read would compute in double where batch computes in int"
            )));
        }
    }
    Ok(())
}

/// Refuses an Open check that reads a parameter the body has reassigned by the
/// point the check runs.
fn reject_reassigned_open_params(cp: &ComposedPlan) -> Result<(), StreamError> {
    let params: BTreeSet<&str> = cp.func.optional_inputs.iter().map(|p| p.name.as_str()).collect();
    let writes = |stmts: &[Statement], out: &mut BTreeSet<String>| {
        for_each_stmt(stmts, &mut |s| {
            own_writes(s, &mut |t| {
                if let Expr::Var(v) = t {
                    out.insert(v.clone());
                }
            });
        });
    };
    let mut region_written = BTreeSet::new();
    writes(&cp.region, &mut region_written);
    for (at, action) in &cp.open_actions {
        let end = match at {
            OpenAt::BeforeStmt(i) | OpenAt::AfterSubOpen(i) => *i,
            OpenAt::AfterStmt(i) => i + 1,
            OpenAt::Epilogue => cp.tail.len(),
        };
        let mut written = region_written.clone();
        writes(&cp.tail[..end], &mut written);
        let mut read = BTreeSet::new();
        open_action_exprs(cp, action, &mut |e| expr_var_names(e, &mut read));
        if let Some(p) = read.iter().find(|n| params.contains(n.as_str()) && written.contains(*n)) {
            return Err(StreamError::Unsupported(format!(
                "composed Open check reads parameter `{p}` after the body reassigns it; reassign a \
                 local copy instead"
            )));
        }
    }
    Ok(())
}

/// Every batch-scope expression Open renders for `action`.
fn open_action_exprs(cp: &ComposedPlan, action: &OpenAction, f: &mut dyn FnMut(&Expr)) {
    let formula = |edge: usize, f: &mut dyn FnMut(&Expr)| {
        for (_, t) in cp.edge_delay_formula(edge).terms {
            if let LagTerm::Batch(e) = t {
                f(&e);
            }
        }
    };
    match action {
        OpenAction::Snapshot { def } => {
            if let Some(e) = &cp.defs[*def].count_open {
                f(e);
            }
        }
        OpenAction::EmptyGuard { count, .. } => f(count),
        OpenAction::Presume { edge } => formula(*edge, f),
        OpenAction::Capture { line, tap } => formula(cp.lines[*line].taps[*tap].edge, f),
        OpenAction::Seed { .. } => {}
        OpenAction::Mirror { cond, then_, else_ } => {
            f(cond);
            for a in then_.iter().chain(else_) {
                open_action_exprs(cp, a, f);
            }
        }
    }
}

/// The `lag(Buf|PosL|Pos|Cap|Back|Tap|In|CapL|Nb|D|I|P|C)<digit>` names the delay
/// lines render; a body identifier spelled that way would collide with one.
fn is_lag_name(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("lag") else { return false };
    ["Buf", "PosL", "Pos", "CapL", "Cap", "Back", "Tap", "In", "Nb", "D", "I", "P", "C"].iter().any(|w| {
        rest.strip_prefix(w)
            .is_some_and(|r| r.chars().next().is_some_and(|c| c.is_ascii_digit()))
    })
}

fn reject_lag_namespace(body: &[Statement]) -> Result<(), StreamError> {
    let mut names = BTreeSet::new();
    let mut decls = BTreeMap::new();
    collect_var_decls(body, &mut decls);
    names.extend(decls.into_keys());
    for st in body {
        stmt_var_names_deep(st, &mut names);
        walk_stmt_exprs_deep(st, &mut |e| {
            if let Expr::ArrayAccess(n, _) = e {
                names.insert(n.clone());
            }
        });
    }
    match names.into_iter().find(|n| is_lag_name(n)) {
        Some(n) => Err(StreamError::Unsupported(format!(
            "composed body identifier `{n}` takes the delay-line namespace; rename it"
        ))),
        None => Ok(()),
    }
}

/// Every series a statement writes at an element.
fn array_write_targets(st: &Statement) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    walk_assign_targets(st, &mut |t| {
        if let Expr::ArrayAccess(n, _) = t {
            out.insert(n.clone());
        }
    });
    out
}

/// An Align copies unless neither its source's storage nor its destination is
/// written by a later step: an alias would otherwise carry the later write back.
/// A `forced` Align always copies, which later decisions must see.
fn decide_align_copies(
    steps: &mut [UpdateStep],
    subs: &[SubCallStep],
    tail: &[Statement],
    bar_inputs: &[String],
    series: Option<&str>,
    forced: &BTreeSet<usize>,
) {
    for &si in forced {
        if let UpdateStep::Align { copy, .. } = &mut steps[si] {
            *copy = true;
        }
    }
    let mut storage: BTreeMap<String, String> =
        bar_inputs.iter().map(|b| (b.clone(), b.clone())).collect();
    if let Some(s) = series {
        storage.insert(s.to_string(), format!("cur_{s}"));
    }
    let advance = |step: &UpdateStep, storage: &mut BTreeMap<String, String>| match step {
        UpdateStep::Sub { sub_idx } => {
            for d in &subs[*sub_idx].dsts {
                storage.insert(d.clone(), format!("cur_{d}"));
            }
        }
        UpdateStep::Align { dst, src, copy } => {
            let v = if *copy {
                format!("cur_{dst}")
            } else {
                storage.get(src).cloned().unwrap_or_else(|| format!("cur_{src}"))
            };
            storage.insert(dst.clone(), v);
        }
        UpdateStep::Map { tail_idx } => {
            for s in array_write_targets(&tail[*tail_idx]) {
                storage.entry(s.clone()).or_insert_with(|| format!("cur_{s}"));
            }
        }
    };
    for si in 0..steps.len() {
        if let UpdateStep::Align { dst, src, .. } = &steps[si] {
            let (dst, src) = (dst.clone(), src.clone());
            let src_var = storage.get(&src).cloned().unwrap_or_else(|| format!("cur_{src}"));
            let mut later = storage.clone();
            advance(&steps[si], &mut later);
            let (mut vars, mut bufs) = (BTreeSet::new(), BTreeSet::new());
            for step in &steps[si + 1..] {
                match step {
                    UpdateStep::Sub { sub_idx } => {
                        for d in &subs[*sub_idx].dsts {
                            bufs.insert(d.clone());
                            vars.insert(format!("cur_{d}"));
                        }
                    }
                    UpdateStep::Align { dst: d2, .. } => {
                        bufs.insert(d2.clone());
                        vars.insert(format!("cur_{d2}"));
                    }
                    UpdateStep::Map { tail_idx } => {
                        for s in array_write_targets(&tail[*tail_idx]) {
                            vars.insert(later.get(&s).cloned().unwrap_or_else(|| format!("cur_{s}")));
                            bufs.insert(s);
                        }
                    }
                }
                advance(step, &mut later);
            }
            let copy = forced.contains(&si) || vars.contains(&src_var) || bufs.contains(&dst);
            if let UpdateStep::Align { copy: c, .. } = &mut steps[si] {
                *c = copy;
            }
        }
        let step = steps[si].clone();
        advance(&step, &mut storage);
    }
}

/// A map loop's single cursor, its `for` init variable.
#[must_use]
pub fn map_loop_cursor(st: &Statement) -> Option<String> {
    let Statement::ForC { init, .. } = st else {
        return None;
    };
    let find = |s: &Statement| match s {
        Statement::Assign {
            target: Expr::Var(v),
            ..
        } => Some(v.clone()),
        _ => None,
    };
    match init.as_ref() {
        Statement::Block { body } => body.iter().find_map(find),
        one => find(one),
    }
}

/// `T` of a map loop `for( c = 0; c < T; ... )`.
fn map_loop_bound(st: &Statement) -> Option<Expr> {
    let Statement::ForC { condition, .. } = st else {
        return None;
    };
    let cursor = map_loop_cursor(st)?;
    match condition {
        Expr::BinOp(l, BinOp::Less, r) if matches!(l.as_ref(), Expr::Var(v) if *v == cursor) => {
            Some(r.as_ref().clone())
        }
        _ => None,
    }
}

/// `off` of a read `name[cursor + off]` as the signed operands of the index's
/// `+`/`-` chain, the cursor dropped; `None` unless the cursor is one `+`
/// operand of that chain. The classifier refuses an index this cannot split,
/// which keeps every map-read delay renderable at Open.
fn cursor_index_offset(idx: &Expr, cursor: &str) -> Option<Vec<(i64, Expr)>> {
    fn split(e: &Expr, cursor: &str, sign: i64, out: &mut Vec<(i64, Expr)>) -> bool {
        match e {
            Expr::Var(v) if v == cursor => sign == 1,
            Expr::BinOp(l, op @ (BinOp::Add | BinOp::Sub), r) => {
                let r_sign = if *op == BinOp::Add { sign } else { -sign };
                match (expr_mentions(l, cursor), expr_mentions(r, cursor)) {
                    (true, false) => {
                        let ok = split(l, cursor, sign, out);
                        out.push((r_sign, r.as_ref().clone()));
                        ok
                    }
                    (false, true) => {
                        out.push((sign, l.as_ref().clone()));
                        split(r, cursor, r_sign, out)
                    }
                    _ => false,
                }
            }
            _ => false,
        }
    }
    let mut out = Vec::new();
    split(idx, cursor, 1, &mut out).then_some(out)
}

/// The returning guard right after tail statement `i`, if one follows it
/// (comments skipped); else `i`.
fn after_call_guard(tail: &[Statement], i: usize) -> usize {
    let next = tail
        .iter()
        .enumerate()
        .skip(i + 1)
        .find(|(_, s)| !matches!(s, Statement::Comment(_)));
    match next {
        Some((j, Statement::If { then_body, .. })) if then_body.iter().any(has_return_stmt) => j,
        _ => i,
    }
}

fn has_return_stmt(s: &Statement) -> bool {
    match s {
        Statement::Return { .. } => true,
        Statement::Block { body } => body.iter().any(has_return_stmt),
        _ => false,
    }
}

// ---------------------------------------------------------------------------
// Composed delay lines: names and language-neutral builders
// ---------------------------------------------------------------------------

/// A delay line's handle fields.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineField {
    Buf,
    Pos,
    Cap,
    Back(usize),
}

#[must_use]
pub fn lag_line_field(k: usize, f: LineField) -> String {
    match f {
        LineField::Buf => format!("lagBuf{k}"),
        LineField::Pos => format!("lagPos{k}"),
        LineField::Cap => format!("lagCap{k}"),
        LineField::Back(j) => format!("lagBack{k}_{j}"),
    }
}

/// Step local holding tap `j` of line `k`.
#[must_use]
pub fn lag_tap_local(k: usize, j: usize) -> String {
    format!("lagTap{k}_{j}")
}

/// Step local holding line `k`'s newest value until the push.
#[must_use]
pub fn lag_in_local(k: usize) -> String {
    format!("lagIn{k}")
}

/// Step locals a step reads line `k`'s position and capacity into once when
/// it loads two or more of its taps.
#[must_use]
pub fn lag_hoist_locals(k: usize) -> (String, String) {
    (format!("lagP{k}"), format!("lagC{k}"))
}

/// Step local the push reads line `k`'s capacity into.
#[must_use]
pub fn lag_cap_local(k: usize) -> String {
    format!("lagCapL{k}")
}

/// Step local the push advances line `k`'s position in.
#[must_use]
pub fn lag_pos_local(k: usize) -> String {
    format!("lagPosL{k}")
}

/// Open local holding the count of `snapshots[s]`.
#[must_use]
pub fn lag_nb_local(s: usize) -> String {
    format!("lagNb{s}")
}

/// Open local holding tap `j`'s depth of line `k`.
#[must_use]
pub fn lag_depth_local(k: usize, j: usize) -> String {
    format!("lagD{k}_{j}")
}

/// Open's seed-copy index for line `k`.
#[must_use]
pub fn lag_seed_index(k: usize) -> String {
    format!("lagI{k}")
}

/// One operand of an Open-time delay formula.
#[derive(Debug, Clone)]
pub enum LagTerm {
    /// `lagNb<s>`.
    Nb(usize),
    Const(i64),
    /// An integer expression in Open's batch scope.
    Batch(Expr),
}

/// `sum(sign * term)`, each sign +1 or -1; the first term is positive.
#[derive(Debug, Clone)]
pub struct LagFormula {
    pub terms: Vec<(i64, LagTerm)>,
}

/// Renders a formula over the leaves a backend renders, parenthesizing a
/// compound leaf.
#[must_use]
pub fn render_lag_formula(f: &LagFormula, leaf: &dyn Fn(&LagTerm) -> String) -> String {
    let mut out = String::new();
    for (i, (sign, t)) in f.terms.iter().enumerate() {
        let text = leaf(t);
        let text = if lag_text_is_atomic(&text) { text } else { format!("({text})") };
        match (i, *sign < 0) {
            (0, false) => out.push_str(&text),
            (0, true) => {
                out.push('-');
                out.push_str(&text);
            }
            (_, false) => {
                out.push_str(" + ");
                out.push_str(&text);
            }
            (_, true) => {
                out.push_str(" - ");
                out.push_str(&text);
            }
        }
    }
    out
}

fn lag_text_is_atomic(s: &str) -> bool {
    if s.starts_with('(') && s.ends_with(')') {
        let mut depth = 0i32;
        for (i, c) in s.char_indices() {
            match c {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 && i + 1 < s.len() {
                        return false;
                    }
                }
                _ => {}
            }
        }
        return true;
    }
    !s.chars().any(|c| " +-*/%?:<>=&|!".contains(c))
}

impl ComposedPlan<'_> {
    /// The must-alias class key of `name`, the `buffer` of what a write through it defines.
    #[must_use]
    pub fn alias_key<'n>(&'n self, name: &'n str) -> &'n str {
        self.alias_keys.get(name).map_or(name, String::as_str)
    }

    /// The edge `pick` selects; the classifier gave every consumer one.
    fn edge_of(&self, pick: &dyn Fn(&Consumer) -> bool) -> &Edge {
        self.edges
            .iter()
            .find(|e| pick(&e.consumer))
            .unwrap_or_else(|| panic!("{}: a consumer has no edge", self.func.name))
    }

    /// The step variable holding the newest element of definition `def`.
    #[must_use]
    pub fn def_storage(&self, def: usize) -> String {
        let d = &self.defs[def];
        match &d.site {
            DefSite::Input => d.name.clone(),
            DefSite::Align { step } if matches!(self.steps[*step], UpdateStep::Align { copy: false, .. }) => {
                self.def_storage(self.edge_of(&|c| matches!(c, Consumer::Align { step: s } if s == step)).def)
            }
            _ => format!("cur_{}", d.name),
        }
    }

    /// The names of the `cur_<name>` locals a step declares: one per definition
    /// stored in one, the producer series first, then sub-call and copied-Align
    /// destinations, then map writes, each group in body order.
    #[must_use]
    pub fn cur_scalars(&self) -> Vec<String> {
        let mut ranked: Vec<(u8, usize, &str)> = Vec::new();
        for (i, d) in self.defs.iter().enumerate() {
            let rank = match d.site {
                DefSite::Input => continue,
                DefSite::Producer => 0,
                DefSite::Sub { .. } | DefSite::Align { .. } => 1,
                DefSite::Map { .. } => 2,
            };
            if self.def_storage(i) == format!("cur_{}", d.name) {
                ranked.push((rank, i, &d.name));
            }
        }
        ranked.sort_unstable();
        let mut seen = BTreeSet::new();
        ranked.into_iter().filter(|(_, _, n)| seen.insert(*n)).map(|(_, _, n)| n.to_string()).collect()
    }

    /// The storage of what `output` holds when the body returns.
    #[must_use]
    pub fn output_storage(&self, output: &str) -> String {
        self.def_storage(self.edge_of(&|c| matches!(c, Consumer::Return { output: o } if o == output)).def)
    }

    /// The snapshot position of definition `def`.
    #[must_use]
    pub fn snapshot_of(&self, def: usize) -> Option<usize> {
        self.snapshots.iter().position(|d| *d == def)
    }

    /// Whether a peek frame needs line `k`'s snapshot: some tap may be at depth 0.
    #[must_use]
    pub fn line_needs_peek_snapshot(&self, k: usize) -> bool {
        self.lines[k].taps.iter().any(|t| !t.ge1)
    }

    /// Whether tap `j` of line `k` is read only under one arm of a variant If.
    #[must_use]
    pub fn tap_under_arm(&self, k: usize, j: usize) -> bool {
        matches!(
            self.edges[self.lines[k].taps[j].edge].consumer,
            Consumer::MapRead { arm: Some(_), .. } | Consumer::MapPrior { arm: Some(_), .. }
        )
    }

    /// The seed of line `k`'s capacity: the deepest captured tap, floored at 0
    /// when a tap under an unselected arm keeps depth -1. One depth local per
    /// tap, in no depth order: the capacity is their max.
    #[must_use]
    pub fn lag_cap_terms(&self, k: usize) -> (bool, Vec<String>) {
        let line = &self.lines[k];
        let floor = (0..line.taps.len()).any(|j| self.tap_under_arm(k, j));
        (floor, (0..line.taps.len()).map(|j| lag_depth_local(k, j)).collect())
    }

    /// Lines whose definition step `si` writes.
    #[must_use]
    pub fn lines_defined_by_step(&self, si: usize) -> Vec<usize> {
        let step = &self.steps[si];
        (0..self.lines.len())
            .filter(|k| match (&self.defs[self.lines[*k].def].site, step) {
                (DefSite::Sub { sub_idx, .. }, UpdateStep::Sub { sub_idx: s }) => sub_idx == s,
                (DefSite::Align { step } | DefSite::Map { step }, _) => *step == si,
                _ => false,
            })
            .collect()
    }

    /// Lines on a bar input or the producer series: snapshotted at the top of the pipeline.
    #[must_use]
    pub fn lines_defined_before_pipeline(&self) -> Vec<usize> {
        (0..self.lines.len())
            .filter(|k| {
                matches!(self.defs[self.lines[*k].def].site, DefSite::Input | DefSite::Producer)
            })
            .collect()
    }

    /// `(line, tap)` of every Tap edge whose consumer `pick` selects.
    fn taps_where(&self, pick: &dyn Fn(&Consumer) -> bool) -> Vec<(usize, usize)> {
        self.edges
            .iter()
            .filter(|e| pick(&e.consumer))
            .filter_map(|e| match e.class {
                EdgeClass::Tap { line, tap } => Some((line, tap)),
                _ => None,
            })
            .collect()
    }

    /// `(input, line, tap)` for each tapped source of sub-call `sub_idx`.
    #[must_use]
    pub fn sub_src_taps(&self, sub_idx: usize) -> Vec<(usize, usize, usize)> {
        self.edges
            .iter()
            .filter_map(|e| match (&e.consumer, &e.class) {
                (Consumer::SubSrc { sub_idx: s, input }, EdgeClass::Tap { line, tap })
                    if *s == sub_idx =>
                {
                    Some((*input, *line, *tap))
                }
                _ => None,
            })
            .collect()
    }

    /// Whether a sub-stream of one output steps on the caller's own bar alone, no
    /// value computed from it: what the caller checked of the bar holds for it.
    #[must_use]
    pub fn sub_takes_bars(&self, sub_idx: usize) -> bool {
        let own = input_array_names(self.func);
        let sub = &self.subs[sub_idx];
        sub.dsts.len() == 1
            && self.sub_src_taps(sub_idx).is_empty()
            && (0..sub.srcs.len()).all(|i| {
                let edge = self.edge_of(&|c| matches!(c, Consumer::SubSrc { sub_idx: s, input } if *s == sub_idx && *input == i));
                own.contains(&self.def_storage(edge.def))
            })
    }

    /// The tap an Align step reads, when its edge is a Tap.
    #[must_use]
    pub fn align_tap(&self, si: usize) -> Option<(usize, usize)> {
        self.taps_where(&|c| matches!(c, Consumer::Align { step } if *step == si)).first().copied()
    }

    /// The batch-scope expression an Open snapshot of `def` reads.
    #[must_use]
    pub fn snapshot_count(&self, def: usize) -> Expr {
        self.defs[def]
            .count_open
            .clone()
            .unwrap_or_else(|| panic!("{}: snapshot of a definition with no count", self.func.name))
    }

    /// The exact delay of `edge`, over Open-scope operands.
    #[must_use]
    pub fn edge_delay_formula(&self, edge: usize) -> LagFormula {
        let e = &self.edges[edge];
        let nb = LagTerm::Nb(
            self.snapshot_of(e.def)
                .unwrap_or_else(|| panic!("{}: delay of an unsnapshotted definition", self.func.name)),
        );
        let mut terms = vec![(1, nb)];
        let push_batch = |terms: &mut Vec<(i64, LagTerm)>, sign: i64, x: Expr| match x {
            Expr::IntLiteral(0) => {}
            Expr::IntLiteral(k) => terms.push((sign, LagTerm::Const(k))),
            other => terms.push((sign, LagTerm::Batch(other))),
        };
        match &e.consumer {
            Consumer::SubSrc { sub_idx, .. } => {
                terms.push((-1, LagTerm::Const(1)));
                push_batch(&mut terms, -1, self.subs[*sub_idx].e_arg.clone());
            }
            Consumer::Align { step } => {
                let (k, n) = self.align_operands(*step);
                push_batch(&mut terms, -1, k);
                push_batch(&mut terms, -1, n);
            }
            Consumer::MapRead { step, arm, index, .. } => {
                let st = self.map_loop(*step, *arm);
                let cursor = map_loop_cursor(st).expect("map cursor");
                let bound = map_loop_bound(st).expect("map bound");
                push_batch(&mut terms, -1, bound);
                let off = cursor_index_offset(index, &cursor).unwrap_or_else(|| {
                    panic!("{}: map read index {index:?} is not cursor-affine", self.func.name)
                });
                for (sign, x) in off {
                    push_batch(&mut terms, -sign, x);
                }
            }
            Consumer::MapPrior { step, arm, .. } => {
                let bound = map_loop_bound(self.map_loop(*step, *arm)).expect("map bound");
                push_batch(&mut terms, -1, bound);
            }
            Consumer::Return { .. } => {
                push_batch(&mut terms, -1, Expr::PointerDeref("outNBElement".into()));
            }
            Consumer::TailScalar { .. } => {
                panic!("{}: a tail scalar read has no delay formula", self.func.name)
            }
        }
        LagFormula { terms }
    }

    /// The map loop of step `si`, or of the variant-If arm `arm` holds.
    fn map_loop(&self, si: usize, arm: Option<(bool, usize)>) -> &Statement {
        let UpdateStep::Map { tail_idx } = &self.steps[si] else {
            panic!("{}: step {si} is not a map", self.func.name);
        };
        let st = &self.tail[*tail_idx];
        match (arm, st) {
            (None, _) => st,
            (Some((then, pos)), Statement::If { then_body, else_body, .. }) => {
                &(if then { then_body } else { else_body })[pos]
            }
            (Some(_), _) => panic!("{}: an arm of a map that is not a variant If", self.func.name),
        }
    }

    /// `(k, n)` of the memmove at Align step `si`.
    fn align_operands(&self, si: usize) -> (Expr, Expr) {
        let mut k_seen = 0;
        let mut found = None;
        for (i, s) in self.steps.iter().enumerate() {
            if !matches!(s, UpdateStep::Align { .. }) {
                continue;
            }
            if i == si {
                found = Some(k_seen);
                break;
            }
            k_seen += 1;
        }
        let nth = found.unwrap_or_else(|| panic!("{}: step {si} is not an align", self.func.name));
        let st = self
            .tail
            .iter()
            .filter(|s| matches!(s, Statement::Expr(Expr::FuncCall(n, a)) if n == "memmove" && a.len() == 3))
            .nth(nth)
            .expect("memmove of an align step");
        let Statement::Expr(Expr::FuncCall(_, args)) = st else { unreachable!("filtered") };
        let Expr::AddressOf(inner) = &args[1] else { panic!("memmove source shape") };
        let Expr::ArrayAccess(_, k) = inner.as_ref() else { panic!("memmove source shape") };
        let is_sizeof = |e: &Expr| matches!(e, Expr::FuncCall(f, _) if f == "sizeof");
        let n = match &args[2] {
            Expr::BinOp(l, BinOp::Mul, r) if is_sizeof(r) => l.as_ref().clone(),
            Expr::BinOp(l, BinOp::Mul, r) if is_sizeof(l) => r.as_ref().clone(),
            other => panic!("{}: memmove byte count {other:?}", self.func.name),
        };
        (k.as_ref().clone(), n)
    }
}

/// The delay-line handle fields in declaration order; Open holds each in a
/// same-named local until it moves it into the handle. The capacity precedes the
/// buffer: the C state comparator reads a slot count only after comparing it.
#[must_use]
pub fn lag_handle_fields(cp: &ComposedPlan) -> Vec<String> {
    let mut out = Vec::new();
    for (k, line) in cp.lines.iter().enumerate() {
        out.push(lag_line_field(k, LineField::Pos));
        out.push(lag_line_field(k, LineField::Cap));
        out.push(lag_line_field(k, LineField::Buf));
        for (j, tap) in line.taps.iter().enumerate() {
            if tap.back == TapBack::Field {
                out.push(lag_line_field(k, LineField::Back(j)));
            }
        }
    }
    out
}

/// Every tail-placed Open action rendered by `emit`, as `(combined index, phase,
/// text)`: the text runs before the statement at that index. Phases order the
/// texts sharing an index: after the previous statement, before this one, its
/// sub-open (phase 2, the caller's), after the sub-open.
#[must_use]
pub fn lag_inserts(
    cp: &ComposedPlan,
    region_len: usize,
    emit: &dyn Fn(&mut String, &OpenAction),
) -> Vec<(usize, u8, String)> {
    let mut out = Vec::new();
    for (at, action) in &cp.open_actions {
        let (idx, phase) = match at {
            OpenAt::AfterStmt(i) => (i + 1, 0),
            OpenAt::BeforeStmt(i) => (*i, 1),
            OpenAt::AfterSubOpen(i) => (*i, 3),
            OpenAt::Epilogue => continue,
        };
        let mut t = String::new();
        emit(&mut t, action);
        out.push((region_len + idx, phase, t));
    }
    out
}

/// [`lag_inserts`] plus the sub-opens, in emission order.
#[must_use]
pub fn order_lag_inserts(mut v: Vec<(usize, u8, String)>) -> Vec<(usize, String)> {
    v.sort_by_key(|(at, phase, _)| (*at, *phase));
    v.into_iter().map(|(at, _, t)| (at, t)).collect()
}

/// `pos + add`, wrapped once into `[0, cap)`.
#[must_use]
pub fn wrap_index(pos: Expr, add: Expr, cap: Expr) -> Expr {
    wrap_sum(Expr::BinOp(Box::new(pos), BinOp::Add, Box::new(add)), cap)
}

/// `x >= cap ? x - cap : x`, the exact modulo for `x` in `[0, 2*cap)`.
fn wrap_sum(x: Expr, cap: Expr) -> Expr {
    Expr::Ternary(
        Box::new(Expr::BinOp(Box::new(x.clone()), BinOp::GreaterEq, Box::new(cap.clone()))),
        Box::new(Expr::BinOp(Box::new(x.clone()), BinOp::Sub, Box::new(cap))),
        Box::new(x),
    )
}

/// `pos = pos + 1;`, then `pos` wrapped at `cap` in the form `wrap` names.
fn push_wrap_tail(out: &mut Vec<Statement>, pos: &str, cap: &str, wrap: RingWrap) {
    let var = || Box::new(Expr::Var(pos.to_string()));
    out.push(Statement::Assign {
        target: Expr::Var(pos.to_string()),
        value: Expr::BinOp(var(), BinOp::Add, Box::new(Expr::IntLiteral(1))),
        compound: false,
    });
    match wrap {
        RingWrap::CompareReset => out.push(Statement::If {
            condition: Expr::BinOp(var(), BinOp::GreaterEq, Box::new(Expr::Var(cap.to_string()))),
            then_body: vec![Statement::Assign {
                target: Expr::Var(pos.to_string()),
                value: Expr::IntLiteral(0),
                compound: false,
            }],
            else_body: vec![],
            cond_comments: vec![],
        }),
        RingWrap::SignMask => {
            let below = Expr::BinOp(
                Box::new(Expr::BinOp(var(), BinOp::Sub, Box::new(Expr::Var(cap.to_string())))),
                BinOp::Shr,
                Box::new(Expr::IntLiteral(31)),
            );
            out.push(Statement::Assign {
                target: Expr::Var(pos.to_string()),
                value: Expr::BinOp(var(), BinOp::BitwiseAnd, Box::new(below)),
                compound: false,
            });
        }
    }
}

/// Loads tap `j` of line `k` into its local, then selects the snapshot when the
/// tap may be at depth 0.
#[must_use]
pub fn lag_tap_load(cp: &ComposedPlan, k: usize, j: usize, names: &dyn NameMap) -> Vec<Statement> {
    tap_load(cp, k, j, names, false)
}

type TapGroupKey = (u8, usize, Option<(bool, usize)>);

/// The tap groups a frame loads together: one per sub-call, Align step, and
/// map arm, each the distinct `(line, tap)` pairs in edge order.
fn tap_groups(cp: &ComposedPlan) -> Vec<Vec<(usize, usize)>> {
    let mut groups: BTreeMap<TapGroupKey, Vec<(usize, usize)>> = BTreeMap::new();
    for e in &cp.edges {
        let EdgeClass::Tap { line, tap } = e.class else { continue };
        let key = match &e.consumer {
            Consumer::SubSrc { sub_idx, .. } => (0, *sub_idx, None),
            Consumer::Align { step } => (1, *step, None),
            Consumer::MapRead { step, arm, .. } | Consumer::MapPrior { step, arm, .. } => {
                (2, *step, *arm)
            }
            _ => continue,
        };
        let g = groups.entry(key).or_default();
        if !g.contains(&(line, tap)) {
            g.push((line, tap));
        }
    }
    groups.into_values().collect()
}

/// Lines some group loads two or more taps of.
#[must_use]
pub fn hoisted_lines(cp: &ComposedPlan) -> BTreeSet<usize> {
    let mut out = BTreeSet::new();
    for g in tap_groups(cp) {
        for (k, _) in &g {
            if g.iter().filter(|(l, _)| l == k).count() >= 2 {
                out.insert(*k);
            }
        }
    }
    out
}

/// Loads `taps` as one group: a line with two or more distinct taps in the
/// group has its position and capacity read once, ahead of its first load.
#[must_use]
pub fn lag_tap_loads(cp: &ComposedPlan, taps: &[(usize, usize)], names: &dyn NameMap) -> Vec<Statement> {
    let mut distinct: Vec<(usize, usize)> = Vec::new();
    for t in taps {
        if !distinct.contains(t) {
            distinct.push(*t);
        }
    }
    let mut hoisted = BTreeSet::new();
    let mut out = Vec::new();
    for (k, j) in taps {
        let multi = distinct.iter().filter(|(l, _)| l == k).count() >= 2;
        if multi && hoisted.insert(*k) {
            let (p, c) = lag_hoist_locals(*k);
            for (local, field) in [(p, LineField::Pos), (c, LineField::Cap)] {
                out.push(Statement::Assign {
                    target: Expr::Var(local),
                    value: Expr::Var(names.state(&lag_line_field(*k, field))),
                    compound: false,
                });
            }
        }
        out.extend(tap_load(cp, *k, *j, names, multi));
    }
    out
}

fn tap_load(cp: &ComposedPlan, k: usize, j: usize, names: &dyn NameMap, hoist: bool) -> Vec<Statement> {
    let tap = &cp.lines[k].taps[j];
    let buf = names.state(&lag_line_field(k, LineField::Buf));
    let (pos, cap) = if hoist {
        let (p, c) = lag_hoist_locals(k);
        (Expr::Var(p), Expr::Var(c))
    } else {
        (
            Expr::Var(names.state(&lag_line_field(k, LineField::Pos))),
            Expr::Var(names.state(&lag_line_field(k, LineField::Cap))),
        )
    };
    let back = match tap.back {
        TapBack::Oldest => None,
        TapBack::Literal(b) => Some(Expr::IntLiteral(b)),
        TapBack::Field => Some(Expr::Var(names.state(&lag_line_field(k, LineField::Back(j))))),
    };
    let idx = match &back {
        None => pos,
        Some(b) => wrap_index(pos, b.clone(), cap.clone()),
    };
    let local = lag_tap_local(k, j);
    let mut out = vec![Statement::Assign {
        target: Expr::Var(local.clone()),
        value: Expr::ArrayAccess(buf, Box::new(idx)),
        compound: false,
    }];
    if !tap.ge1 {
        let at_zero = match back {
            None => Expr::BinOp(Box::new(cap), BinOp::Eq, Box::new(Expr::IntLiteral(0))),
            Some(b) => Expr::BinOp(Box::new(b), BinOp::Eq, Box::new(cap)),
        };
        out.push(Statement::Assign {
            target: Expr::Var(local.clone()),
            value: Expr::Ternary(
                Box::new(at_zero),
                Box::new(Expr::Var(lag_in_local(k))),
                Box::new(Expr::Var(local)),
            ),
            compound: false,
        });
    }
    out
}

/// The snapshots a frame takes right after step `si` (`None`: at the top of the
/// pipeline). A peek frame takes only those a select reads.
#[must_use]
pub fn lag_snapshots(cp: &ComposedPlan, si: Option<usize>, commit: bool) -> Vec<Statement> {
    let lines = match si {
        Some(si) => cp.lines_defined_by_step(si),
        None => cp.lines_defined_before_pipeline(),
    };
    lines
        .into_iter()
        .filter(|k| commit || cp.line_needs_peek_snapshot(*k))
        .map(|k| lag_snapshot(k, &cp.def_storage(cp.lines[k].def)))
        .collect()
}

/// Sub-call `sub_idx`'s tap loads and its per-source arguments: a tapped
/// source passes its tap local, any other its definition's storage.
#[must_use]
pub fn lower_sub_sources(cp: &ComposedPlan, sub_idx: usize, names: &dyn NameMap) -> (Vec<Statement>, Vec<String>) {
    let taps = cp.sub_src_taps(sub_idx);
    let group: Vec<(usize, usize)> = taps.iter().map(|(_, k, j)| (*k, *j)).collect();
    let loads = lag_tap_loads(cp, &group, names);
    let args = (0..cp.subs[sub_idx].srcs.len())
        .map(|i| match taps.iter().find(|t| t.0 == i) {
            Some((_, k, j)) => lag_tap_local(*k, *j),
            None => cp.def_storage(
                cp.edge_of(&|c| matches!(c, Consumer::SubSrc { sub_idx: s, input } if *s == sub_idx && *input == i))
                    .def,
            ),
        })
        .collect();
    (loads, args)
}

/// An Align step in a frame: a Tap loads and copies its tap, a copying Align
/// copies its source's storage into `cur_<dst>`, and an aliasing one emits
/// nothing.
#[must_use]
pub fn lower_align_step(cp: &ComposedPlan, si: usize, names: &dyn NameMap) -> Vec<Statement> {
    let UpdateStep::Align { dst, copy, .. } = &cp.steps[si] else {
        panic!("{}: step {si} is not an align", cp.func.name);
    };
    let tap = cp.align_tap(si);
    debug_assert!(*copy || tap.is_none(), "{}: a tapped align must copy", cp.func.name);
    if !*copy {
        return Vec::new();
    }
    let mut out: Vec<Statement> = tap.map(|(k, j)| lag_tap_load(cp, k, j, names)).unwrap_or_default();
    let value = match tap {
        Some((k, j)) => lag_tap_local(k, j),
        None => cp.def_storage(cp.edge_of(&|c| matches!(c, Consumer::Align { step } if *step == si)).def),
    };
    out.push(Statement::Assign {
        target: Expr::Var(format!("cur_{dst}")),
        value: Expr::Var(value),
        compound: false,
    });
    out
}

/// `lagIn<k> = <storage>;`
#[must_use]
pub fn lag_snapshot(k: usize, storage: &str) -> Statement {
    Statement::Assign {
        target: Expr::Var(lag_in_local(k)),
        value: Expr::Var(storage.to_string()),
        compound: false,
    }
}

/// How a ring or delay-line position wraps at its capacity: each backend takes
/// the form its compiler makes branch-free.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RingWrap {
    /// `p = p + 1; if( p >= cap ) p = 0;`, which gcc, LLVM and RyuJIT turn
    /// into a conditional move once `p` is a local.
    CompareReset,
    /// `p = p + 1; p = p & ((p - cap) >> 31);`, for a JIT that keeps the
    /// compare a branch. Exact for any capacity from 0 to 2^31 - 1, and needs a
    /// signed 32-bit `p` and an arithmetic `>>`.
    SignMask,
}

/// The commit frame's write of line `k`'s snapshot and its position advance.
/// The position wraps in a local and is stored once: a JIT keeps a compare
/// that steers two stores to one field a branch.
#[must_use]
pub fn lag_push(k: usize, names: &dyn NameMap) -> Vec<Statement> {
    let pos = names.state(&lag_line_field(k, LineField::Pos));
    let local_cap = lag_cap_local(k);
    let local_pos = lag_pos_local(k);
    let mut out = vec![
        Statement::Assign {
            target: Expr::Var(local_cap.clone()),
            value: Expr::Var(names.state(&lag_line_field(k, LineField::Cap))),
            compound: false,
        },
        Statement::Assign {
            target: Expr::Var(local_pos.clone()),
            value: Expr::Var(pos.clone()),
            compound: false,
        },
        Statement::Assign {
            target: Expr::ArrayAccess(
                names.state(&lag_line_field(k, LineField::Buf)),
                Box::new(Expr::Var(local_pos.clone())),
            ),
            value: Expr::Var(lag_in_local(k)),
            compound: false,
        },
    ];
    push_wrap_tail(&mut out, &local_pos, &local_cap, names.ring_wrap());
    out.push(Statement::Assign {
        target: Expr::Var(pos),
        value: Expr::Var(local_pos),
        compound: false,
    });
    out
}

/// The step locals of one frame: `(reals, ints)`.
#[must_use]
pub fn lag_step_locals(cp: &ComposedPlan, commit: bool) -> (Vec<String>, Vec<String>) {
    let (mut reals, mut ints) = (Vec::new(), Vec::new());
    let hoisted = hoisted_lines(cp);
    for (k, line) in cp.lines.iter().enumerate() {
        if hoisted.contains(&k) {
            let (p, c) = lag_hoist_locals(k);
            ints.extend([p, c]);
        }
        if commit || cp.line_needs_peek_snapshot(k) {
            reals.push(lag_in_local(k));
        }
        for j in 0..line.taps.len() {
            reals.push(lag_tap_local(k, j));
        }
        if commit {
            ints.push(lag_cap_local(k));
            ints.push(lag_pos_local(k));
        }
    }
    (reals, ints)
}

/// Every real step local a delay line adds: a stream FMA detector must class
/// them as reals, or `a*tap + c` fuses in batch and not in the step.
#[must_use]
pub fn lag_fma_reals(cp: &ComposedPlan) -> Vec<String> {
    let (reals, _) = lag_step_locals(cp, true);
    reals
}

/// One combine map in its per-bar form: every series element read resolves
/// through its edge (a Tap to its local, anything else to its definition's
/// storage), every access through a name of a class the map writes to that
/// write's storage, every parameter to its handle field; taps load at the top
/// of the arm that reads them and the `for` shells drop.
#[must_use]
pub fn lower_map_step(cp: &ComposedPlan, si: usize, names: &dyn NameMap) -> Vec<Statement> {
    let UpdateStep::Map { tail_idx } = &cp.steps[si] else {
        panic!("{}: step {si} is not a map", cp.func.name);
    };
    let st = &cp.tail[*tail_idx];
    let params: BTreeSet<String> = cp.func.optional_inputs.iter().map(|p| p.name.clone()).collect();
    let own = |name: &str| -> Option<String> {
        let key = cp.alias_key(name);
        (0..cp.defs.len())
            .find(|&d| cp.defs[d].site == DefSite::Map { step: si } && cp.defs[d].buffer == key)
            .map(|d| cp.def_storage(d))
    };
    let lower_loop = |lp: &Statement, arm: Option<(bool, usize)>| -> Vec<Statement> {
        let reads: Vec<&Edge> = cp
            .edges
            .iter()
            .filter(|e| matches!(&e.consumer, Consumer::MapRead { step, arm: a, .. } if *step == si && *a == arm))
            .collect();
        let resolve = |e: Expr| -> Expr {
            let Expr::ArrayAccess(name, idx) = e else { return e };
            let edge = reads.iter().find(|e| {
                matches!(&e.consumer, Consumer::MapRead { buffer, index, .. }
                    if *buffer == name && exprs_equal(index, &idx))
            });
            match edge {
                Some(e) => match e.class {
                    EdgeClass::Tap { line, tap } => Expr::Var(lag_tap_local(line, tap)),
                    _ => Expr::Var(cp.def_storage(e.def)),
                },
                None => Expr::Var(own(&name).unwrap_or_else(|| {
                    panic!("{}: map access `{name}[{idx:?}]` has no edge", cp.func.name)
                })),
            }
        };
        let resolved = rewrite_stmts(std::slice::from_ref(lp), &resolve, &|s| Some(s));
        let param = |e: Expr| -> Expr {
            match e {
                Expr::Var(v) if params.contains(&v) => Expr::Var(names.state(&v)),
                other => other,
            }
        };
        let body = rewrite_stmts(&resolved, &param, &|s| Some(s));
        let mut out: Vec<Statement> = Vec::new();
        let arm_taps = cp.taps_where(&|c| {
            matches!(
                c,
                Consumer::MapRead { step, arm: a, .. } | Consumer::MapPrior { step, arm: a, .. }
                    if *step == si && *a == arm
            )
        });
        out.extend(lag_tap_loads(cp, &arm_taps, names));
        for e in cp.edges.iter().filter(|e| {
            matches!(&e.consumer, Consumer::MapPrior { step, arm: a, .. } if *step == si && *a == arm)
        }) {
            let Consumer::MapPrior { buffer, .. } = &e.consumer else { unreachable!("filtered") };
            let storage = own(buffer)
                .unwrap_or_else(|| panic!("{}: map prior `{buffer}` names nothing the map writes", cp.func.name));
            let prior = match e.class {
                EdgeClass::Tap { line, tap } => lag_tap_local(line, tap),
                _ => cp.def_storage(e.def),
            };
            if prior != storage {
                out.push(Statement::Assign {
                    target: Expr::Var(storage),
                    value: Expr::Var(prior),
                    compound: false,
                });
            }
        }
        out.extend(body.iter().flat_map(drop_map_shells));
        out
    };
    match st {
        Statement::If { condition, then_body, else_body, cond_comments } => {
            let arm_body = |branch: &[Statement], then: bool| -> Vec<Statement> {
                branch
                    .iter()
                    .enumerate()
                    .flat_map(|(p, s)| match s {
                        Statement::ForC { .. } => lower_loop(s, Some((then, p))),
                        other => vec![other.clone()],
                    })
                    .collect()
            };
            let cond = rewrite_expr(condition, &|e| match e {
                Expr::Var(v) if params.contains(&v) => Expr::Var(names.state(&v)),
                other => other,
            });
            vec![Statement::If {
                condition: cond,
                then_body: arm_body(then_body, true),
                else_body: arm_body(else_body, false),
                cond_comments: cond_comments.clone(),
            }]
        }
        _ => lower_loop(st, None),
    }
}

/// The body of a map loop without its `for` shells.
fn drop_map_shells(st: &Statement) -> Vec<Statement> {
    match st {
        Statement::ForC { body, .. } => body.iter().flat_map(drop_map_shells).collect(),
        Statement::If { condition, then_body, else_body, cond_comments } => vec![Statement::If {
            condition: condition.clone(),
            then_body: then_body.iter().flat_map(drop_map_shells).collect(),
            else_body: else_body.iter().flat_map(drop_map_shells).collect(),
            cond_comments: cond_comments.clone(),
        }],
        other => vec![other.clone()],
    }
}

/// Every sub source and align source must already be materialized when
/// consumed, and every output must end up produced.
fn check_composed_emittable(plan: &ComposedPlan) -> Result<(), StreamError> {
    let bar_inputs = input_array_names(plan.func);
    let outputs: Vec<String> = plan.func.outputs.iter().map(|o| o.name.clone()).collect();
    let mut cur: BTreeSet<String> = bar_inputs.into_iter().collect();
    if let Some(series) = &plan.series {
        cur.insert(series.clone());
    }
    for step in &plan.steps {
        match step {
            UpdateStep::Sub { sub_idx } => {
                let sub = &plan.subs[*sub_idx];
                for s in &sub.srcs {
                    if !cur.contains(s) {
                        return Err(StreamError::Unsupported(format!(
                            "composed sub `{}` reads `{s}` before it is materialized",
                            sub.callee
                        )));
                    }
                }
                for d in &sub.dsts {
                    cur.insert(d.clone());
                }
            }
            UpdateStep::Align { dst, src, .. } => {
                if !cur.contains(src) {
                    return Err(StreamError::Unsupported(format!(
                        "composed align reads `{src}` before it is materialized"
                    )));
                }
                cur.insert(dst.clone());
            }
            UpdateStep::Map { tail_idx } => {
                for o in map_output_writes(&plan.tail[*tail_idx], &outputs) {
                    cur.insert(o);
                }
            }
        }
    }
    for out in &outputs {
        if !cur.contains(out) {
            return Err(StreamError::Unsupported(format!(
                "composed pipeline never produces output `{out}`"
            )));
        }
    }
    Ok(())
}

/// True when an If's branches consist solely of map loops (and comments):
/// STDDEV's `if (optInNbDev != 1.0) { for... } else { for... }` variant
/// selector, as opposed to a retCode guard.
fn is_map_variant_if(then_body: &[Statement], else_body: &[Statement]) -> bool {
    let only_maps = |stmts: &[Statement]| {
        let meaningful: Vec<&Statement> = stmts
            .iter()
            .filter(|s| !matches!(s, Statement::Comment(_)))
            .collect();
        !meaningful.is_empty() && meaningful.iter().all(|s| matches!(s, Statement::ForC { .. }))
    };
    only_maps(then_body) && (else_body.is_empty() || only_maps(else_body))
}

/// A tail loop that writes no array and calls no indicator (PVO's zero-run
/// warm-up over the bars before the first output): it only sets scalars, so
/// Open runs it and the step never does. A map reading what it set reads map
/// state.
fn is_map_prelude_loop(st: &Statement, lookup: &dyn CalleeLookup) -> bool {
    if !matches!(st, Statement::ForC { .. }) {
        return false;
    }
    let mut writes_array = false;
    walk_assign_targets(st, &mut |t| {
        if matches!(t, Expr::ArrayAccess(..) | Expr::PointerDeref(_)) {
            writes_array = true;
        }
    });
    !writes_array && find_indicator_calls(std::slice::from_ref(st), lookup).is_empty()
}

fn stmt_var_names_deep(st: &Statement, out: &mut BTreeSet<String>) {
    walk_stmt_exprs_deep(st, &mut |e| {
        if let Expr::Var(v) = e {
            out.insert(v.clone());
        }
    });
}

/// The tail scalars a map variant selector reads, or None when the selector
/// is not fixed for the life of a handle. It may read parameters, named
/// constants (`TA_MAType_SMA`), and scalars the tail set before the maps,
/// which the handle then carries as map state (a decision Open takes once).
/// Never a signature name, a series or a call.
fn variant_condition_state(
    cond: &Expr,
    func: &FuncDef,
    params: &BTreeSet<String>,
    decls: &BTreeMap<String, VarType>,
    tail_scalars: &BTreeSet<String>,
) -> Option<BTreeSet<String>> {
    let signature: BTreeSet<String> = input_array_names(func)
        .into_iter()
        .chain(func.outputs.iter().map(|o| o.name.clone()))
        .chain(func.private_extra_params.iter().map(|(n, _)| n.clone()))
        .chain(
            ["startIdx", "endIdx", "outBegIdx", "outNBElement"]
                .into_iter()
                .map(String::from),
        )
        .collect();
    let mut ok = true;
    let mut state = BTreeSet::new();
    walk_expr(cond, &mut |x| match x {
        Expr::Var(v) if params.contains(v) => {}
        Expr::Var(v) if tail_scalars.contains(v) => {
            state.insert(v.clone());
        }
        Expr::Var(v) if decls.contains_key(v) || signature.contains(v) => ok = false,
        Expr::ArrayAccess(..) | Expr::PointerDeref(_) | Expr::FuncCall(..) => ok = false,
        _ => {}
    });
    ok.then_some(state)
}

fn collect_scalar_writes(st: &Statement, out: &mut BTreeSet<String>) {
    walk_assign_targets(st, &mut |t| {
        if let Expr::Var(v) = t {
            out.insert(v.clone());
        }
    });
}

/// An out-meta receiver — where a sub-call writes its `outBegIdx` or
/// `outNBElement`. Two spellings occur and the read form is part of the
/// identity: `&fastNb` (an int local, read back as `fastNb`) versus the
/// function's own out-pointer `outNBElement` (read back as `*outNBElement`).
#[derive(Clone, PartialEq, Eq, Debug)]
enum RecvVar {
    /// Passed as `&local`; read as `Var(local)`.
    Local(String),
    /// Passed as the out-pointer `p`; read as `PointerDeref(p)`.
    Pointer(String),
}

/// The out-meta receiver a sub-call argument names, or None for shapes we do
/// not track (`&x` → `Local(x)`; a plain pointer `p` → `Pointer(p)`; anything
/// else → None).
fn recv_var(arg: &Expr) -> Option<RecvVar> {
    match arg {
        Expr::AddressOf(inner) => match inner.as_ref() {
            Expr::Var(v) => Some(RecvVar::Local(v.clone())),
            _ => None,
        },
        Expr::Var(v) => Some(RecvVar::Pointer(v.clone())),
        _ => None,
    }
}

/// The expression that reads receiver `r` back: `x` for `&x`, `*p` for `p`.
fn recv_read_expr(r: &RecvVar) -> Expr {
    match r {
        RecvVar::Local(v) => Expr::Var(v.clone()),
        RecvVar::Pointer(p) => Expr::PointerDeref(p.clone()),
    }
}

/// The lvalues statement `s` itself writes, nested bodies excluded: its
/// assignment target or initialized declaration, every `++`/`--` operand, and
/// every `&x` a call may write through.
fn own_writes(s: &Statement, f: &mut dyn FnMut(&Expr)) {
    match s {
        Statement::Assign { target, .. } => f(target),
        Statement::VarDecl {
            name, init: Some(_), ..
        } => f(&Expr::Var(name.clone())),
        _ => {}
    }
    walk_stmt_own_exprs(s, &mut |e| {
        walk_expr(e, &mut |x| match x {
            Expr::PostIncrement(t)
            | Expr::PostDecrement(t)
            | Expr::PreIncrement(t)
            | Expr::PreDecrement(t) => f(t),
            Expr::AddressOf(t) if matches!(t.as_ref(), Expr::Var(_)) => f(t),
            _ => {}
        });
    });
}

pub(crate) fn for_each_stmt(stmts: &[Statement], f: &mut dyn FnMut(&Statement)) {
    for s in stmts {
        f(s);
        for body in nested_bodies(s).0 {
            for_each_stmt(body, f);
        }
    }
}

pub(crate) fn count_writes(stmts: &[Statement], pred: &dyn Fn(&Expr) -> bool) -> usize {
    let mut n = 0;
    for_each_stmt(stmts, &mut |s| {
        own_writes(s, &mut |t| {
            if pred(t) {
                n += 1;
            }
        });
    });
    n
}

/// The cursor and bound of the producer loop ending `region` when each pass
/// writes `series[paced++]` exactly once and advances the cursor by one up to
/// `cursor <= bound`. Says nothing about what the bound is.
fn producer_shape<'r>(region: &'r [Statement], series: &str, paced: &str) -> Option<(&'r str, &'r Expr)> {
    let (lp, before) = region.split_last()?;
    let mut prologue = before.to_vec();
    let (condition, iter) = match lp {
        Statement::While { condition, body } => (condition, body.clone()),
        Statement::ForC {
            init,
            condition,
            update,
            body,
        } => {
            match init.as_ref() {
                Statement::Block { body } => prologue.extend(body.iter().cloned()),
                one => prologue.push(one.clone()),
            }
            let mut iter = body.clone();
            iter.push(update.as_ref().clone());
            (condition, iter)
        }
        _ => return None,
    };
    let Expr::BinOp(l, BinOp::LessEq, end) = condition else {
        return None;
    };
    let Expr::Var(cursor) = l.as_ref() else {
        return None;
    };
    let names = |n: &str| {
        let n = n.to_string();
        move |t: &Expr| matches!(t, Expr::Var(v) if *v == n)
    };
    let advances = iter
        .iter()
        .filter(|s| {
            matches!(s, Statement::Assign { target: Expr::Var(c), value: Expr::BinOp(a, BinOp::Add, one), .. }
                if c == cursor
                    && matches!(a.as_ref(), Expr::Var(x) if x == cursor)
                    && matches!(one.as_ref(), Expr::IntLiteral(1)))
        })
        .count();
    let mut jumps = false;
    for_each_stmt(&iter, &mut |s| {
        jumps |= matches!(s, Statement::Break | Statement::Continue | Statement::Return { .. });
    });
    let mut escapes = false;
    for s in &iter {
        walk_stmt_exprs(s, &mut |e| {
            walk_expr(e, &mut |x| {
                escapes |= matches!(x, Expr::Var(n) if n == series)
                    || matches!(x, Expr::AddressOf(t)
                        if matches!(t.as_ref(), Expr::ArrayAccess(n, _) if n == series));
            });
        });
    }
    let series_writes = count_writes(&iter, &|t| matches!(t, Expr::ArrayAccess(n, _) if n == series));
    let zeroed = prologue.iter().any(|s| {
        matches!(s, Statement::Assign { target: Expr::Var(v), value: Expr::IntLiteral(0), compound: false }
            if v == paced)
            || matches!(s, Statement::VarDecl { name, init: Some(Expr::IntLiteral(0)), .. }
                if name == paced)
    });
    let ok = cursor != paced
        && advances == 1
        && count_writes(&iter, &names(cursor)) == 1
        && !jumps
        && !escapes
        && writes_per_path(&iter, series, paced) == Some(1)
        && count_writes(&iter, &names(paced)) == series_writes
        && zeroed
        && count_writes(&prologue, &names(paced)) == 1;
    ok.then_some((cursor.as_str(), end.as_ref()))
}

/// How many times every path through `stmts` writes `series`, each write being
/// `series[paced++]`. `None` when paths disagree, a write sits in a nested loop
/// or switch, or a write uses any other index.
fn writes_per_path(stmts: &[Statement], series: &str, paced: &str) -> Option<usize> {
    let is_series = |t: &Expr| matches!(t, Expr::ArrayAccess(n, _) if n == series);
    let mut n = 0;
    for s in stmts {
        let mut bad = false;
        own_writes(s, &mut |t| {
            if let Expr::ArrayAccess(name, idx) = t {
                if name == series {
                    n += 1;
                    bad |= !matches!(idx.as_ref(), Expr::PostIncrement(p)
                        if matches!(p.as_ref(), Expr::Var(v) if v == paced));
                }
            }
        });
        if bad {
            return None;
        }
        n += match s {
            Statement::If {
                then_body,
                else_body,
                ..
            } => {
                let t = writes_per_path(then_body, series, paced)?;
                (t == writes_per_path(else_body, series, paced)?).then_some(t)?
            }
            Statement::Block { body } => writes_per_path(body, series, paced)?,
            _ if nested_bodies(s).0.iter().any(|b| count_writes(b, &is_series) > 0) => {
                return None;
            }
            _ => 0,
        };
    }
    Some(n)
}

/// Structural equality, float literals by bits; a variant not listed below
/// compares unequal.
pub(crate) fn exprs_equal(a: &Expr, b: &Expr) -> bool {
    match (a, b) {
        (Expr::Var(x), Expr::Var(y))
        | (Expr::PointerDeref(x), Expr::PointerDeref(y)) => x == y,
        (Expr::IntLiteral(x), Expr::IntLiteral(y)) => x == y,
        // Structural (bit-exact) equality, not numeric — and float_cmp-clean.
        (Expr::Literal(x), Expr::Literal(y)) => x.to_bits() == y.to_bits(),
        (Expr::ArrayAccess(n1, i1), Expr::ArrayAccess(n2, i2)) => {
            n1 == n2 && exprs_equal(i1, i2)
        }
        (Expr::BinOp(l1, o1, r1), Expr::BinOp(l2, o2, r2)) => {
            std::mem::discriminant(o1) == std::mem::discriminant(o2)
                && exprs_equal(l1, l2)
                && exprs_equal(r1, r2)
        }
        (Expr::Cast(t1, e1), Expr::Cast(t2, e2)) => t1 == t2 && exprs_equal(e1, e2),
        (Expr::Not(e1), Expr::Not(e2))
        | (Expr::BitwiseNot(e1), Expr::BitwiseNot(e2))
        | (Expr::Neg(e1), Expr::Neg(e2))
        | (Expr::AddressOf(e1), Expr::AddressOf(e2)) => {
            exprs_equal(e1, e2)
        }
        (Expr::FuncCall(n1, a1), Expr::FuncCall(n2, a2)) => {
            n1 == n2 && a1.len() == a2.len() && a1.iter().zip(a2).all(|(x, y)| exprs_equal(x, y))
        }
        _ => false,
    }
}

/// The output series a combine map writes (at any index): a map may DEFINE an
/// output from sub-outputs (ADXR writes `outReal` from adx), so
/// those outputs become materialized once the map runs.
pub fn map_output_writes(stmt: &Statement, outputs: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    walk_assign_targets(stmt, &mut |t| {
        if let Expr::ArrayAccess(name, _) = t {
            if outputs.contains(name) && !out.contains(name) {
                out.push(name.clone());
            }
        }
    });
    out
}

/// Appends each non-output series a map writes that `intermediates` lacks.
fn push_map_series(stmt: &Statement, outputs: &[String], intermediates: &mut Vec<String>) {
    walk_assign_targets(stmt, &mut |t| {
        if let Expr::ArrayAccess(name, _) = t {
            if !outputs.contains(name) && !intermediates.contains(name) {
                intermediates.push(name.clone());
            }
        }
    });
}

/// True when `e` reads only parameters, literals and arithmetic of them — no
/// series, pointers, cursors or calls.
fn expr_is_param_pure(e: &Expr, params: &BTreeSet<String>) -> bool {
    let mut ok = true;
    walk_expr(e, &mut |x| match x {
        Expr::Var(v) if !params.contains(v) => ok = false,
        Expr::ArrayAccess(..) | Expr::PointerDeref(_) | Expr::FuncCall(..) => ok = false,
        _ => {}
    });
    ok
}

/// [`walk_expr`] that does not descend into an array index.
fn walk_expr_outside_indices(e: &Expr, f: &mut dyn FnMut(&Expr)) {
    f(e);
    match e {
        Expr::ArrayAccess(..) | Expr::Literal(_) | Expr::IntLiteral(_) | Expr::Var(_) | Expr::PointerDeref(_) => {}
        Expr::Cast(_, i)
        | Expr::Not(i)
        | Expr::Neg(i)
        | Expr::BitwiseNot(i)
        | Expr::AddressOf(i)
        | Expr::PostIncrement(i)
        | Expr::PostDecrement(i)
        | Expr::PreIncrement(i)
        | Expr::PreDecrement(i) => walk_expr_outside_indices(i, f),
        Expr::BinOp(l, _, r) => {
            walk_expr_outside_indices(l, f);
            walk_expr_outside_indices(r, f);
        }
        Expr::FuncCall(_, args) => {
            for a in args {
                walk_expr_outside_indices(a, f);
            }
        }
        Expr::Ternary(c, t, e2) => {
            walk_expr_outside_indices(c, f);
            walk_expr_outside_indices(t, f);
            walk_expr_outside_indices(e2, f);
        }
    }
}

/// Deep variant of [`walk_stmt_exprs`]: `f` sees every sub-expression of every
/// statement expression, not only the top-level target/value/condition nodes.
fn walk_stmt_exprs_deep(s: &Statement, f: &mut dyn FnMut(&Expr)) {
    walk_stmt_exprs(s, &mut |top| walk_expr(top, f));
}

/// Validate one map loop's shape and collect the scalars it uses: a single
/// cursor starting at 0, no indicator or stateful call. What each series read
/// pairs is the delay classifier's to judge.
fn check_map_step(
    st: &Statement,
    defined: &BTreeSet<String>,
    params: &BTreeSet<String>,
    lookup: &dyn CalleeLookup,
    temps: &mut BTreeSet<String>,
) -> Result<(), StreamError> {
    let Statement::ForC {
        init,
        condition: _,
        update: _,
        body,
    } = st
    else {
        return Err(StreamError::Unsupported(
            "composed map variant contains a non-loop statement".into(),
        ));
    };
    // One cursor only. A multi-cursor init (the pre-Flat-B APO/PPO `i=0,j=off`
    // form) is the streamable-source-form violation G1 names: guide the author
    // to fold the second cursor into a begIdx-offset index.
    let inits: Vec<&Statement> = match init.as_ref() {
        Statement::Block { body } => body
            .iter()
            .filter(|s| !matches!(s, Statement::Comment(_)))
            .collect(),
        one => vec![one],
    };
    if inits.len() > 1 {
        return Err(StreamError::Unsupported(
            "multi-cursor combine loop; rewrite as a single cursor with a \
             begIdx-offset index (see APO)"
                .into(),
        ));
    }
    let mut cursors: BTreeSet<String> = BTreeSet::new();
    for ist in inits {
        match ist {
            Statement::Assign {
                target: Expr::Var(v),
                value: Expr::IntLiteral(0),
                ..
            } => {
                cursors.insert(v.clone());
            }
            _ => {
                return Err(StreamError::Unsupported(
                    "composed map cursor does not start at 0 (lagged reads are a later shape)"
                        .into(),
                ));
            }
        }
    }
    if !find_indicator_calls(std::slice::from_ref(st), lookup).is_empty() {
        return Err(StreamError::Unsupported(
            "composed map calls an indicator".into(),
        ));
    }
    // A scalar read only inside an index is no step temp: lowering replaces
    // the whole read.
    let mut stateful = None;
    for bst in body {
        walk_stmt_exprs_deep(bst, &mut |e| {
            if let Expr::FuncCall(name, _) = e {
                if is_stateful_call(name) {
                    stateful.get_or_insert_with(|| name.clone());
                }
            }
        });
        walk_stmt_exprs(bst, &mut |top| {
            walk_expr_outside_indices(top, &mut |e| {
                if let Expr::Var(v) = e {
                    if !cursors.contains(v) && !params.contains(v) && !defined.contains(v) {
                        temps.insert(v.clone());
                    }
                }
            });
        });
    }
    stateful.map_or(Ok(()), |name| Err(StreamError::UnsupportedCall(name)))
}

/// True when an expression heap-allocates: a `malloc`/`TA_Malloc` call
/// anywhere inside it, so cast-wrapped forms (`(double *)malloc(...)`) and the
/// library allocator are recognized, not just a bare top-level `malloc`.
pub fn expr_allocates(e: &Expr) -> bool {
    let mut found = false;
    walk_expr(e, &mut |x| {
        if let Expr::FuncCall(name, _) = x {
            if name == "malloc" || name == "TA_Malloc" {
                found = true;
            }
        }
    });
    found
}

/// True when the producer region heap-allocates the series
/// (`series = malloc(...)` anywhere in the region, including branches). Both
/// the assignment and declaration-with-initializer forms count, and the
/// allocation may be cast-wrapped or a `TA_Malloc` — the leak-refusal gate
/// must fire on ANY heap intermediate without a replayable free.
fn region_mallocs_series(region: &[Statement], series: &str) -> bool {
    fn walk(stmts: &[Statement], series: &str, found: &mut bool) {
        for st in stmts {
            match st {
                Statement::Assign {
                    target: Expr::Var(v),
                    value,
                    ..
                } if v == series && expr_allocates(value) => *found = true,
                // Declaration-with-initializer form (STOCHRSI's
                // `double *tempRSIBuffer = malloc(...)`): the same heap
                // allocation the Assign form catches, spelled as a VarDecl.
                Statement::VarDecl {
                    name,
                    init: Some(init),
                    ..
                } if name == series && expr_allocates(init) => *found = true,
                Statement::If {
                    then_body,
                    else_body,
                    ..
                } => {
                    walk(then_body, series, found);
                    walk(else_body, series, found);
                }
                Statement::While { body, .. }
                | Statement::DoWhile { body, .. }
                | Statement::ForC { body, .. }
                | Statement::For { body, .. }
                | Statement::Block { body } => walk(body, series, found),
                _ => {}
            }
        }
    }
    let mut found = false;
    walk(region, series, &mut found);
    found
}

/// True for the MINIMAL guarded free of the series — an If whose then-body
/// is exactly `free(<series>)` (comments aside) with no else branch. The
/// larger retCode guards also free the series on their way out, but they
/// return as well; only the standalone form is replayable on an inserted
/// failure path.
fn guard_frees_series(st: &Statement, series: &str) -> bool {
    let Statement::If {
        then_body,
        else_body,
        ..
    } = st
    else {
        return false;
    };
    if !else_body.is_empty() {
        return false;
    }
    let meaningful: Vec<&Statement> = then_body
        .iter()
        .filter(|s| !matches!(s, Statement::Comment(_)))
        .collect();
    matches!(meaningful.as_slice(),
        [Statement::Expr(Expr::FuncCall(name, args))]
            if name == "free"
                && matches!(args.first(), Some(Expr::Var(v)) if v == series))
}

/// A parameter-guarded fast-path block `if( <param test> ) { ...; return; }`
/// (empty else): a specialization EXCLUDED from the composed pipeline. The stream
/// composes the GENERAL path below, for every parameter value `PRAGMA
/// TA_STREAM_ARM` does not give the block's own stream.
///
/// Qualifies when it ends in `return` and EITHER its body calls a sub-indicator
/// (MACDEXT's all-EMA shortcut delegates to TA_MACD) OR its guard tests an
/// MA-type (enum) optional parameter AND it returns success (BBANDS's fused SMA
/// path, which inlines its work with no sub-call). The success-return requirement
/// keeps an enum-guarded ERROR guard (`return TA_BAD_PARAM`) in the stream; that
/// the inlined body reproduces the general path, where no pragma names it, is
/// proven by `stream_verify`. The
/// enum rule never matches an `optInTimePeriod == 1` identity (integer guard), so
/// those still stream in place.
///
/// The condition must be a compile-time parameter test: it names at least one
/// optional parameter and reads no series, pointers or calls other than a
/// lookback (enum constants such as `TA_MAType_SMA` are plain `Var`s and are
/// allowed).
fn is_fastpath_block(
    st: &Statement,
    params: &BTreeSet<String>,
    enum_params: &BTreeSet<String>,
    lookup: &dyn CalleeLookup,
) -> bool {
    let Statement::If {
        condition,
        then_body,
        else_body,
        ..
    } = st
    else {
        return false;
    };
    if !else_body.is_empty() {
        return false;
    }
    let mut refs_param = false;
    let mut refs_enum_param = false;
    let mut data_dependent = false;
    let mut calls_lookback = false;
    walk_expr(condition, &mut |e| match e {
        Expr::Var(v) if params.contains(v) => {
            refs_param = true;
            if enum_params.contains(v) {
                refs_enum_param = true;
            }
        }
        // A lookback is a function of the parameters alone; its arguments are
        // still walked, so one that reads a series stays data-dependent.
        Expr::FuncCall(name, _) if name.ends_with("_lookback") || name.ends_with("_Lookback") => {
            calls_lookback = true;
        }
        Expr::ArrayAccess(..) | Expr::PointerDeref(_) | Expr::FuncCall(..) => {
            data_dependent = true;
        }
        _ => {}
    });
    if !refs_param || data_dependent {
        return false;
    }
    let last_return = then_body
        .iter()
        .rev()
        .find(|s| !matches!(s, Statement::Comment(_)));
    if !matches!(last_return, Some(Statement::Return { .. })) {
        return false;
    }
    // Delegates to a sub-indicator (MACDEXT's all-EMA shortcut -> TA_MACD): a
    // proven batch-only specialization, regardless of the value it returns.
    if !find_indicator_calls(then_body, lookup).is_empty() {
        return true;
    }
    // A lookback guard that delegates nothing is the "nothing to produce" guard,
    // which the stream keeps.
    if calls_lookback {
        return false;
    }
    // Otherwise an MA-type (enum) guard whose body inlines a full computation with
    // no sub-call (BBANDS's fused SMA path). Require a SUCCESS return: an
    // enum-guarded ERROR guard (`return TA_BAD_PARAM`) must NOT be stripped, so the
    // streamed call still rejects the MA types the batch call rejects. That the
    // inlined body actually reproduces the general path, where no pragma names it,
    // is proven bit-exact by stream_verify. An `optInTimePeriod == 1` identity has an integer guard, so
    // the enum rule never touches it.
    refs_enum_param
        && matches!(
            last_return,
            Some(Statement::Return { value: Some(Expr::Var(v)) })
                if matches!(v.as_str(), "SUCCESS" | "TA_SUCCESS")
        )
}

/// A composed-tail guard must be pure control flow over scalars: no
/// indicator calls, no writes to any materialized series or output array,
/// only frees / out-meta writes / returns / nested guards inside.
fn check_composed_guard(
    st: &Statement,
    defined: &BTreeSet<String>,
    lookup: &dyn CalleeLookup,
) -> Result<(), StreamError> {
    if !find_indicator_calls(std::slice::from_ref(st), lookup).is_empty() {
        return Err(StreamError::Unsupported(
            "sub-call nested inside an `if (rc == TA_SUCCESS) { ... }` success-guard; \
             flatten to a top-level `if (rc != TA_SUCCESS) return rc;` error-guard (see STDDEV)"
                .into(),
        ));
    }
    let mut bad = false;
    walk_assign_targets(st, &mut |t| {
        if let Expr::ArrayAccess(name, _) = t {
            if defined.contains(name) {
                bad = true;
            }
        }
    });
    if bad {
        return Err(StreamError::Unsupported(
            "composed tail guard writes a materialized series".into(),
        ));
    }
    Ok(())
}

/// Compact statement-kind label for diagnostics (a full IR Debug dump is
/// unreadable in a gate error).
fn stmt_kind(s: &Statement) -> &'static str {
    match s {
        Statement::VarDecl { .. } => "declaration",
        Statement::Assign { .. } => "assignment",
        Statement::If { .. } => "if",
        Statement::While { .. } => "while loop",
        Statement::DoWhile { .. } => "do-while loop",
        Statement::For { .. } | Statement::ForC { .. } => "for loop",
        Statement::Switch { .. } => "switch",
        Statement::Return { .. } => "return",
        Statement::UnrollHint { .. } => "unroll hint",
        Statement::Break => "break",
        Statement::Continue => "continue",
        Statement::Block { .. } => "block",
        Statement::Expr(_) => "expression statement",
        Statement::CircBuf(_) => "circbuf op",
        Statement::Comment(_) => "comment",
    }
}

/// Every distinct `Expr::FuncCall` that is an actual cross-indicator
/// INVOCATION in `stmts`, in first-seen order. A call counts only when the
/// lookup knows the name AND the argument count matches the callee's full TA
/// signature shape (`startIdx, endIdx, <inputs>, <opts>, outBegIdx,
/// outNBElement, <outputs>`). This is what separates a scalar math builtin
/// from a same-named indicator: `sqrt(tempReal)` (one scalar arg) is libm's
/// sqrt, not the `TA_SQRT` vector indicator (whose input-level name is also
/// `sqrt` but takes six args). Nested calls count too (walk_stmt_exprs
/// recurses into every expression).
pub(crate) fn find_indicator_calls(stmts: &[Statement], lookup: &dyn CalleeLookup) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for s in stmts {
        walk_stmt_exprs(s, &mut |e| {
            if let Expr::FuncCall(name, args) = e {
                if let Some(sig) = lookup.callee(name) {
                    let ta_arity = 2 + sig.n_inputs + sig.n_opts + 2 + sig.n_outputs;
                    if args.len() == ta_arity && !found.contains(name) {
                        found.push(name.clone());
                    }
                }
            }
        });
    }
    found
}

/// Classify one case arm. See `analyze_dispatch` for the strictness rules.
fn parse_dispatch_arm(
    label: &str,
    stmts: &[Statement],
    func: &FuncDef,
    lookup: &dyn CalleeLookup,
    ret_var: &str,
    bar_inputs: &[String],
    outputs: &[String],
) -> Result<DispatchArm, StreamError> {
    let reject = |callee: &str| DispatchArm {
        label: label.to_string(),
        callee: callee.to_string(),
        opt_args: Vec::new(),
        out_map: Vec::new(),
        supported: false,
    };
    let callees = find_indicator_calls(stmts, lookup);
    let Some(callee) = callees.first().cloned() else {
        return Ok(reject("")); // no indicator call: pure reject arm
    };
    let sig = lookup.callee(&callee).expect("looked up above");

    // Strict whole-range delegation shape:
    // `<retvar> = callee(startIdx, endIdx, <own inputs>, <pure opt args>,
    //                    outBegIdx, outNBElement, <outputs / scratch>)`,
    // alone or between `s = malloc(..); if( !s ) {..return..}` and `free(s)`.
    // The callee may have MORE outputs than the dispatch func when the extras
    // go to that scratch.
    let meaningful: Vec<&Statement> = stmts
        .iter()
        .filter(|s| !matches!(s, Statement::Comment(_)))
        .collect();
    let delegation = |st: &Statement, scratch: Option<&str>| match st {
        Statement::Assign {
            target: Expr::Var(t),
            value: Expr::FuncCall(name, args),
            compound: false,
        } if t == ret_var && *name == callee => {
            delegation_opt_args(args, func, &sig, bar_inputs, outputs, scratch)
        }
        _ => None,
    };
    let strict: Option<(Vec<Expr>, Vec<OutSlot>)> = match meaningful.as_slice() {
        [call] => delegation(call, None),
        [alloc, guard, call, release] => {
            scratch_local(alloc, guard, release).and_then(|s| delegation(call, Some(s)))
        }
        _ => None,
    };
    if let (Some((opt_args, out_map)), true) = (strict, sig.streaming) {
        return Ok(DispatchArm {
            label: label.to_string(),
            callee,
            opt_args,
            out_map,
            supported: true,
        });
    }
    // Not a supported delegation.
    let flagged: Vec<&str> = callees
        .iter()
        .filter(|c| lookup.callee(c).is_some_and(|s| s.streaming))
        .map(String::as_str)
        .collect();
    // If ANY indicator called in the arm is stream-flagged — not just the first
    // one seen — a shape the match above rejected is a hard gate error: an arm
    // like `trima(...); dema(...)`, or one handing a callee output NULL, must
    // never silently become a reject arm the verify precheck then blesses (the
    // strictness contract above).
    if let Some(f) = flagged.first() {
        return Err(StreamError::Unsupported(format!(
            "dispatch arm `{label}` calls stream-flagged `{f}` but is not a \
             whole-range delegation"
        )));
    }
    // Only unflagged callees: honest reject arm (TRIMA until it streamed).
    Ok(reject(&callee))
}

/// The scratch local of an arm's `s = malloc(..); if( !s ) {..return..}; ..;
/// free(s)` bracket. The guard may only write the out-meta and return.
fn scratch_local<'s>(alloc: &'s Statement, guard: &Statement, release: &Statement) -> Option<&'s str> {
    let Statement::Assign {
        target: Expr::Var(s),
        value,
        compound: false,
    } = alloc
    else {
        return None;
    };
    if !expr_allocates(value) {
        return None;
    }
    let Statement::If {
        condition: Expr::Not(tested),
        then_body,
        else_body,
        ..
    } = guard
    else {
        return None;
    };
    let guard_ok = matches!(tested.as_ref(), Expr::Var(v) if v == s)
        && else_body.is_empty()
        && matches!(then_body.last(), Some(Statement::Return { .. }))
        && then_body.iter().all(|st| match st {
            Statement::Assign {
                target: Expr::PointerDeref(v),
                compound: false,
                ..
            } => v == "outBegIdx" || v == "outNBElement",
            Statement::Return { .. } | Statement::Comment(_) => true,
            _ => false,
        });
    let freed = matches!(release,
        Statement::Expr(Expr::FuncCall(name, a))
            if (name == "free" || name == "TA_Free") && matches!(a.as_slice(), [Expr::Var(v)] if v == s));
    (guard_ok && freed).then_some(s.as_str())
}

/// Validate a whole-range delegation call's argument list and return the
/// callee's optional-input argument expressions (positional).
fn delegation_opt_args(
    args: &[Expr],
    func: &FuncDef,
    sig: &CalleeSig,
    bar_inputs: &[String],
    outputs: &[String],
    scratch: Option<&str>,
) -> Option<(Vec<Expr>, Vec<OutSlot>)> {
    let n = args.len();
    // The callee must have AT LEAST as many outputs as the dispatch func; the
    // surplus go to the arm's scratch. Arity is the callee's full TA signature.
    if sig.n_inputs != bar_inputs.len()
        || sig.n_outputs < outputs.len()
        || n != 2 + sig.n_inputs + sig.n_opts + 2 + sig.n_outputs
    {
        return None;
    }
    let is_var = |e: &Expr, want: &str| matches!(e, Expr::Var(v) if v == want);
    if !is_var(&args[0], "startIdx") || !is_var(&args[1], "endIdx") {
        return None;
    }
    for (k, arr) in bar_inputs.iter().enumerate() {
        if !is_var(&args[2 + k], arr) {
            return None;
        }
    }
    let opt_base = 2 + sig.n_inputs;
    let out_meta = opt_base + sig.n_opts;
    if !is_var(&args[out_meta], "outBegIdx") || !is_var(&args[out_meta + 1], "outNBElement") {
        return None;
    }
    // Map each callee output slot: a dispatch output var forwards to that
    // output; the arm's scratch discards.
    let mut out_map: Vec<OutSlot> = Vec::with_capacity(sig.n_outputs);
    let mut written = vec![false; outputs.len()];
    let mut scratch_used = false;
    for k in 0..sig.n_outputs {
        match &args[out_meta + 2 + k] {
            Expr::Var(v) if Some(v.as_str()) == scratch => {
                if scratch_used {
                    return None; // two callee slots into one scratch
                }
                scratch_used = true;
                out_map.push(OutSlot::Discard);
            }
            Expr::Var(v) => {
                let idx = outputs.iter().position(|o| o == v)?;
                if written[idx] {
                    return None; // two callee slots into one dispatch output
                }
                written[idx] = true;
                out_map.push(OutSlot::Forward(idx));
            }
            _ => return None,
        }
    }
    // Every dispatch output must be produced by exactly one forwarded slot,
    // and an allocated scratch must be the one discarded slot.
    if written.iter().any(|w| !w) || scratch.is_some() != scratch_used {
        return None;
    }
    // Opt args must be pure over the caller's own params (or literals): they
    // are re-evaluated at Open time to open the sub-stream.
    let params: BTreeSet<String> = func
        .optional_inputs
        .iter()
        .map(|p| p.name.clone())
        .collect();
    let opt_args: Vec<Expr> = args[opt_base..out_meta].to_vec();
    for a in &opt_args {
        let mut names = BTreeSet::new();
        expr_var_names(a, &mut names);
        if !names.iter().all(|nm| params.contains(nm)) {
            return None;
        }
    }
    Some((opt_args, out_map))
}

/// The full argument list of the first `callee` invocation in `stmts` matching
/// its TA signature arity, or `None` if absent.
fn find_call_args(stmts: &[Statement], callee: &str, sig: &CalleeSig) -> Option<Vec<Expr>> {
    let arity = 2 + sig.n_inputs + sig.n_opts + 2 + sig.n_outputs;
    let mut result: Option<Vec<Expr>> = None;
    for s in stmts {
        walk_stmt_exprs(s, &mut |e| {
            walk_expr(e, &mut |x| {
                if result.is_none() {
                    if let Expr::FuncCall(name, args) = x {
                        if name == callee && args.len() == arity {
                            result = Some(args.clone());
                        }
                    }
                }
            });
        });
    }
    result
}

/// Recognize a variable-period moving average (MAVP): two real inputs (a price
/// series and a per-bar period selector), a `MAType` enum param, exactly two
/// integer bound params (min/max period), one real output, and a whole-range
/// delegation to a single streaming 1-input/1-output MAType-dispatch callee
/// (`ma`) whose period argument varies per bar. Returns [`StreamError::NoSteadyLoop`]
/// when the body is not this shape (the gate then falls through to composed).
/// See [`PeriodBankPlan`] for the streaming model.
pub fn analyze_period_bank<'a>(
    func: &'a FuncDef,
    lookup: &dyn CalleeLookup,
) -> Result<PeriodBankPlan<'a>, StreamError> {
    let inputs = input_array_names(func);
    if inputs.len() != 2 || func.outputs.len() != 1 {
        return Err(StreamError::NoSteadyLoop);
    }
    // Exactly one MAType enum param + exactly two integer (period bound) params.
    let Some(matype) = func
        .optional_inputs
        .iter()
        .find(|p| matches!(&p.param_type, ParamType::Enum(e) if e == "MAType"))
    else {
        return Err(StreamError::NoSteadyLoop);
    };
    let ints: Vec<&str> = func
        .optional_inputs
        .iter()
        .filter(|p| matches!(p.param_type, ParamType::Integer))
        .map(|p| p.name.as_str())
        .collect();
    if ints.len() != 2 {
        return Err(StreamError::NoSteadyLoop);
    }
    // A single streaming callee, itself a 1-input / 1-output / 2-opt MAType
    // dispatch (so a per-period sub-MA can be opened from its public stream).
    let streaming_names: Vec<String> = find_indicator_calls(func.stream_source(), lookup)
        .into_iter()
        .filter(|c| lookup.callee(c).is_some_and(|s| s.streaming))
        .collect();
    let [callee] = streaming_names.as_slice() else {
        return Err(StreamError::NoSteadyLoop);
    };
    let sig = lookup.callee(callee).expect("streaming callee resolves");
    if sig.n_inputs != 1 || sig.n_outputs != 1 || sig.n_opts != 2 {
        return Err(StreamError::NoSteadyLoop);
    }
    // Extract the callee's actual args to learn its price input and opt roles.
    let args = find_call_args(func.stream_source(), callee, &sig).ok_or(StreamError::NoSteadyLoop)?;
    let Expr::Var(price_input) = &args[2] else {
        return Err(StreamError::NoSteadyLoop);
    };
    if !inputs.iter().any(|i| i == price_input) {
        return Err(StreamError::NoSteadyLoop);
    }
    let Some(period_input) = inputs.iter().find(|i| *i != price_input) else {
        return Err(StreamError::NoSteadyLoop);
    };
    let opt_base = 2 + sig.n_inputs;
    let callee_opts: Vec<PeriodBankArg> = args[opt_base..opt_base + sig.n_opts]
        .iter()
        .map(|e| {
            if matches!(e, Expr::Var(v) if *v == matype.name) {
                PeriodBankArg::MAType
            } else {
                PeriodBankArg::Period
            }
        })
        .collect();
    // Exactly one period slot and one MAType slot.
    if callee_opts.iter().filter(|a| **a == PeriodBankArg::MAType).count() != 1
        || callee_opts.iter().filter(|a| **a == PeriodBankArg::Period).count() != 1
    {
        return Err(StreamError::NoSteadyLoop);
    }
    Ok(PeriodBankPlan {
        func,
        callee: callee.clone(),
        callee_opts,
        price_input: price_input.clone(),
        period_input: period_input.clone(),
        min_param: ints[0].to_string(),
        max_param: ints[1].to_string(),
        matype_param: matype.name.clone(),
        output: func.outputs[0].name.clone(),
    })
}

/// Every function a period bank steps through a tape frame (#445), by dir-name:
/// each bank's callee and, when that callee dispatches, its streaming arms.
///
/// Derived from the corpus rather than declared, because the answer lives in two
/// other functions' bodies (the bank's call and the dispatcher's switch), and
/// the callee's definitions have to agree with what the caller emits.
///
/// # Panics
/// When a member is a tier the tape frame does not render, reads more than one
/// input, or keeps history of it that is not a set of pure lags.
#[must_use]
pub fn tape_set(
    base_dir: &std::path::Path,
    dirs: &[String],
    lookup: &dyn CalleeLookup,
) -> TapeSet {
    // Every Registry built in a process asks, and the input tree does not change
    // under a running generator.
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<std::path::PathBuf, TapeSet>>,
    > = std::sync::OnceLock::new();
    let key = base_dir.canonicalize().unwrap_or_else(|_| base_dir.to_path_buf());
    let cache = CACHE.get_or_init(Default::default);
    if let Some(set) = cache.lock().expect("tape set cache").get(&key) {
        return set.clone();
    }
    let set = tape_set_with(dirs, lookup, &|dir: &str| {
        let yaml = base_dir.join(dir).join(format!("{dir}.yaml"));
        let src = base_dir.join(dir).join(format!("{dir}.c"));
        if !yaml.exists() || !src.exists() {
            return None;
        }
        let mut func = crate::parser::yaml::parse_yaml(&yaml);
        let parsed = crate::parser::c_source::parse_c_source(&src);
        crate::parser::c_source::wire_parsed_source(&mut func, &parsed);
        Some(func)
    });
    cache.lock().expect("tape set cache").insert(key, set.clone());
    set
}

/// [`tape_set`] over already-loaded definitions.
#[must_use]
pub fn tape_set_of(funcs: &[FuncDef]) -> TapeSet {
    let dirs: Vec<String> = funcs.iter().map(|f| f.name.to_lowercase()).collect();
    tape_set_with(&dirs, &FuncsLookup(funcs), &|dir: &str| {
        funcs.iter().find(|f| f.name.eq_ignore_ascii_case(dir)).cloned()
    })
}

/// Every function, by dir-name, with two or more outputs that a composed stream
/// (or, with `dispatched`, a dispatcher too) holds as a sub-stream, each holder
/// resolved for `lang`.
#[must_use]
pub fn tuple_subs(
    base_dir: &std::path::Path,
    dirs: &[String],
    lookup: &dyn CalleeLookup,
    lang: crate::ir::Lang,
    dispatched: bool,
) -> BTreeSet<String> {
    let tuple = |c: &String| lookup.callee(c).is_some_and(|s| s.streaming && s.n_outputs >= 2);
    let mut set = BTreeSet::new();
    for dir in dirs {
        if !lookup.callee(dir).is_some_and(|s| s.streaming) {
            continue;
        }
        let Some(func) = load_resolved(base_dir, dir, lang) else { continue };
        // Only a caller of a tuple callee pays for the stream analysis.
        if !find_indicator_calls(func.stream_source(), lookup).iter().any(tuple) {
            continue;
        }
        match validate_streamable(&func, lookup) {
            Ok(StreamPlan::Composed(cp)) => {
                set.extend(cp.subs.iter().filter(|s| s.dsts.len() >= 2).map(|s| s.callee.clone()));
            }
            Ok(StreamPlan::Dispatch(dp)) if dispatched => {
                set.extend(dp.arms.iter().filter(|a| a.supported && a.out_map.len() >= 2).map(|a| a.callee.to_lowercase()));
            }
            _ => {}
        }
    }
    set
}

pub(crate) fn load_resolved(base_dir: &std::path::Path, dir: &str, lang: crate::ir::Lang) -> Option<FuncDef> {
    let yaml = base_dir.join(dir).join(format!("{dir}.yaml"));
    let src = base_dir.join(dir).join(format!("{dir}.c"));
    if !yaml.exists() || !src.exists() {
        return None;
    }
    let mut func = crate::parser::yaml::parse_yaml(&yaml);
    let parsed = crate::parser::c_source::parse_c_source(&src);
    crate::parser::c_source::wire_parsed_source(&mut func, &parsed);
    Some(func.resolved_for(lang).into_owned())
}

/// Every function, by dir-name, whose stream another feeds its own bar and reads one
/// output of: as a dispatcher's arm, or where [`ComposedPlan::sub_takes_bars`]. Each
/// holder is resolved for `lang`.
#[must_use]
pub fn bar_fed_subs(
    base_dir: &std::path::Path,
    dirs: &[String],
    lookup: &dyn CalleeLookup,
    lang: crate::ir::Lang,
) -> BTreeSet<String> {
    let mut set = BTreeSet::new();
    for dir in dirs.iter().filter(|d| lookup.callee(d).is_some_and(|s| s.streaming)) {
        let Some(func) = load_resolved(base_dir, dir, lang) else { continue };
        if find_indicator_calls(func.stream_source(), lookup).is_empty() {
            continue;
        }
        match validate_streamable(&func, lookup) {
            Ok(StreamPlan::Composed(cp)) => {
                set.extend((0..cp.subs.len()).filter(|&i| cp.sub_takes_bars(i)).map(|i| cp.subs[i].callee.to_lowercase()));
            }
            Ok(StreamPlan::Dispatch(dp)) => {
                set.extend(dp.arms.iter().filter(|a| a.supported && a.out_map.len() == 1).map(|a| a.callee.to_lowercase()));
            }
            _ => {}
        }
    }
    set
}

/// Every composed stream, by dir-name, that steps a function with a
/// [`periodic::RareArm`] of its own, and every function it steps.
#[must_use]
pub fn rare_arm_composers(
    base_dir: &std::path::Path,
    dirs: &[String],
    lookup: &dyn CalleeLookup,
    lang: crate::ir::Lang,
    names: &dyn NameMap,
) -> BTreeSet<String> {
    let leaves = |dir: &str| {
        load_resolved(base_dir, dir, lang).is_some_and(|f| match validate_streamable(&f, lookup) {
            Ok(StreamPlan::Loop(m)) => periodic::rare_exit(&m, names).is_some_and(|r| r.body.is_some()),
            _ => false,
        })
    };
    let mut set = BTreeSet::new();
    for dir in dirs.iter().filter(|d| lookup.callee(d).is_some_and(|s| s.streaming)) {
        let Some(func) = load_resolved(base_dir, dir, lang) else { continue };
        if find_indicator_calls(func.stream_source(), lookup).is_empty() {
            continue;
        }
        if let Ok(StreamPlan::Composed(cp)) = validate_streamable(&func, lookup) {
            if cp.subs.iter().any(|s| leaves(&s.callee)) {
                set.insert(dir.clone());
                set.extend(cp.subs.iter().map(|s| s.callee.clone()));
            }
        }
    }
    set
}

/// The narrowest band a period bank evaluates in window mode. One window
/// evaluation costs about as much as 10 to 13 of the bank's per-period steps at
/// any period level, so a narrower band is cheaper stepping its bank.
pub const WINDOW_MIN_BAND: usize = 12;

/// [`TapeSet::window_labels`] of `bank_dir` over already-loaded definitions.
#[must_use]
pub fn window_labels_of(funcs: &[FuncDef], bank_dir: &str) -> Vec<String> {
    tape_set_over(funcs).window_labels.remove(bank_dir).unwrap_or_default()
}

/// The window labels of `bank_dir` whose value comes from the callee's batch,
/// i.e. not from its identity path.
#[must_use]
pub fn window_batch_labels_of(funcs: &[FuncDef], bank_dir: &str) -> Vec<String> {
    let mut ts = tape_set_over(funcs);
    let ids = ts.window_identity.remove(bank_dir).unwrap_or_default();
    ts.window_labels
        .remove(bank_dir)
        .unwrap_or_default()
        .into_iter()
        .filter(|l| !ids.contains(l))
        .collect()
}

fn tape_set_over(funcs: &[FuncDef]) -> TapeSet {
    let dirs: Vec<String> = funcs.iter().map(|f| f.name.to_lowercase()).collect();
    tape_set_with(&dirs, &FuncsLookup(funcs), &|dir: &str| {
        funcs.iter().find(|f| f.name.eq_ignore_ascii_case(dir)).cloned()
    })
}

/// The functions a period bank steps through a tape frame, and per period bank
/// the MAType labels it evaluates in window mode.
#[derive(Debug, Clone, Default)]
pub struct TapeSet {
    pub members: BTreeSet<String>,
    /// By period-bank dir-name: the case labels whose value at a bar is the
    /// callee's batch over that bar's window alone, so the bank keeps no
    /// sub-streams for them. See [`window_evaluable`].
    pub window_labels: std::collections::BTreeMap<String, Vec<String>>,
    /// The subset of [`Self::window_labels`] that come from the callee's
    /// identity path: those copy the input and call no batch.
    pub window_identity: std::collections::BTreeMap<String, Vec<String>>,
    /// The members whose tape step leaves a periodic event to the bank (see
    /// [`periodic::leaves_tape_event`]), and each dispatcher with such an arm.
    pub events: BTreeSet<String>,
}

fn tape_set_with(
    dirs: &[String],
    lookup: &dyn CalleeLookup,
    load: &dyn Fn(&str) -> Option<FuncDef>,
) -> TapeSet {
    let mut set = BTreeSet::new();
    let mut window_labels = std::collections::BTreeMap::new();
    let mut window_identity = std::collections::BTreeMap::new();
    let mut events = BTreeSet::new();
    for dir in dirs {
        // The bank's shape starts with its YAML; only candidates pay for a parse.
        if !lookup
            .callee(dir)
            .is_some_and(|s| s.streaming && s.n_inputs == 2 && s.n_outputs == 1)
        {
            continue;
        }
        let Some(func) = load(dir) else { continue };
        let Ok(plan) = analyze_period_bank(&func, lookup) else {
            continue;
        };
        let callee = load(&plan.callee)
            .unwrap_or_else(|| panic!("{}: bank callee `{}` has no definition", func.name, plan.callee));
        set.insert(plan.callee.clone());
        let mut labels = Vec::new();
        let members = if let Ok(StreamPlan::Dispatch(dp)) = validate_streamable(&callee, lookup) {
            for a in dp.arms.iter().filter(|a| a.supported && !a.callee.is_empty()) {
                let def = load(&a.callee).unwrap_or_else(|| {
                    panic!("{}: tape member `{}` has no definition", func.name, a.callee)
                });
                if window_evaluable(&def, lookup).is_ok() {
                    labels.push(a.label.clone());
                }
            }
            if let Some(idp) = &dp.identity {
                let ids = identity_type_sentinels(&idp.condition, &dp.param);
                labels.extend(ids.iter().cloned());
                if !ids.is_empty() {
                    window_identity.insert(dir.clone(), ids);
                }
            }
            dp.arms
                .iter()
                .filter(|a| a.supported && !a.callee.is_empty())
                .map(|a| a.callee.clone())
                .collect()
        } else {
            if window_evaluable(&callee, lookup).is_ok() {
                labels.push("*".to_string());
            }
            vec![plan.callee.clone()]
        };
        if !labels.is_empty() {
            window_labels.insert(dir.clone(), labels);
        }
        for member in members {
            let def = load(&member)
                .unwrap_or_else(|| panic!("{}: tape member `{member}` has no definition", func.name));
            if check_tape_member(&def, lookup) {
                events.insert(member.clone());
                events.insert(plan.callee.clone());
            }
            set.insert(member);
        }
    }
    TapeSet { members: set, window_labels, window_identity, events }
}

/// The constants a dispatch identity guard compares its type parameter to
/// (`TA_MAType_DISABLED`): those types copy the input at every period.
fn identity_type_sentinels(cond: &Expr, param: &str) -> Vec<String> {
    let mut out = Vec::new();
    match cond {
        Expr::BinOp(l, BinOp::Or, r) => {
            out.extend(identity_type_sentinels(l, param));
            out.extend(identity_type_sentinels(r, param));
        }
        Expr::BinOp(l, BinOp::Eq, r) => {
            if let (Expr::Var(v), Expr::Var(c)) = (l.as_ref(), r.as_ref()) {
                if v == param {
                    // The arm labels' spelling, which every backend resolves.
                    out.push(c.strip_prefix("TA_").unwrap_or(c).to_string());
                }
            }
        }
        _ => {}
    }
    out
}

/// Whether `func`'s batch value at a bar is a bitwise function of that bar's
/// window of its one input and its parameters alone, so a period bank can take
/// it from the batch over the window instead of stepping a sub-stream.
///
/// A false positive gives wrong values; each clause errs toward refusing.
///
/// # Errors
/// Names the clause that fails.
pub fn window_evaluable(func: &FuncDef, lookup: &dyn CalleeLookup) -> Result<(), String> {
    let resolved = func.resolved_for(crate::ir::Lang::C);
    let func: &FuncDef = &resolved;
    let name = &func.name;
    let inputs = input_array_names(func);
    let [input] = inputs.as_slice() else {
        return Err(format!("{name}: not one input"));
    };
    let Ok(StreamPlan::Loop(m)) = validate_streamable(func, lookup) else {
        return Err(format!("{name}: not a single-loop stream"));
    };
    check_tape_eligible(&m, input)?;
    if m.extrema().is_some()
        || m.counter().is_some()
        || m.parity.is_some()
        || !m.out_feedback.is_empty()
        || !m.lags.is_empty()
        || tape_covered_rings(&m, input).len() != m.rings().len()
        || tape_covered_windows(&m, input).len() != m.windows().len()
    {
        return Err(format!("{name}: carries history other than lags of its input"));
    }
    let mut persisted: BTreeSet<String> =
        m.state.iter().map(|(n, _)| n.clone()).chain(m.merged.iter().map(MergedState::field)).collect();
    for c in m.circs() {
        persisted.extend(circ_storages(c).into_iter().map(|(n, _)| n));
    }
    if let Some(n) = assigned_per_bar(&m).intersection(&persisted).next() {
        return Err(format!("{name}: the step writes `{n}`, which persists across bars"));
    }
    // Only math builtins: any other call may read library state (unstable
    // periods, candle settings) or another indicator's.
    let body = m.body;
    let mut bad_call = None;
    for st in body {
        walk_stmt_exprs_deep(st, &mut |e| {
            if let Expr::FuncCall(f, _) = e {
                if crate::backends::builtins::MathFn::from_name(f).is_none() {
                    bad_call.get_or_insert_with(|| f.clone());
                }
            }
        });
    }
    if let Some(f) = bad_call {
        return Err(format!("{name}: calls `{f}`"));
    }
    if !crate::candle_settings::detect_candle_settings(body).is_empty() {
        return Err(format!("{name}: reads candle settings"));
    }
    // What persists must come from the parameters alone, never from the input
    // or the range: statement-granular taint over the part before the loop.
    let cut = steady_loop_index(body).unwrap_or(body.len());
    let mut tainted: BTreeSet<String> =
        inputs.iter().cloned().chain(["startIdx".to_string(), "endIdx".to_string()]).collect();
    loop {
        let before = tainted.len();
        for st in &body[..cut] {
            let mut reads = BTreeSet::new();
            walk_stmt_exprs_deep(st, &mut |e| match e {
                Expr::Var(v) | Expr::ArrayAccess(v, _) => {
                    reads.insert(v.clone());
                }
                _ => {}
            });
            if reads.iter().any(|r| tainted.contains(r)) {
                let mut targets = BTreeSet::new();
                walk_stmt_targets(st, &mut targets);
                tainted.extend(targets);
            }
        }
        if tainted.len() == before {
            break;
        }
    }
    if let Some(n) = tainted.intersection(&persisted).next() {
        return Err(format!("{name}: `{n}` depends on the input or the range"));
    }
    Ok(())
}

/// A function stepped through a tape frame must be one the frame renders: a
/// loop or dual-mode stream over one input whose history is pure lags of it.
/// Panics unless `func` can render a tape frame; true when that frame leaves
/// its periodic event to the bank.
fn check_tape_member(func: &FuncDef, lookup: &dyn CalleeLookup) -> bool {
    let resolved = func.resolved_for(crate::ir::Lang::C);
    let func: &FuncDef = &resolved;
    let inputs = input_array_names(func);
    let [input] = inputs.as_slice() else {
        panic!("{}: a tape frame needs exactly one input, found {}", func.name, inputs.len());
    };
    let refused = |e: String| panic!("{}: a tape frame cannot render it: {e}", func.name);
    match validate_streamable(func, lookup) {
        Ok(StreamPlan::Loop(m)) => {
            check_tape_eligible(&m, input).unwrap_or_else(refused);
            periodic::leaves_tape_event(&m, input)
        }
        Ok(StreamPlan::DualMode(dm)) => {
            check_tape_eligible(&dm.mode_a, input).unwrap_or_else(refused);
            check_tape_eligible(&dm.mode_b, input).unwrap_or_else(refused);
            false
        }
        other => {
            refused(format!("{:?} tier", other.map(|p| plan_tier_name(&p))));
            false
        }
    }
}

fn plan_tier_name(plan: &StreamPlan) -> &'static str {
    match plan {
        StreamPlan::Loop(_) => "loop",
        StreamPlan::Dispatch(_) => "dispatch",
        StreamPlan::Composed(_) => "composed",
        StreamPlan::DualMode(_) => "dual-mode",
        StreamPlan::PeriodBank(_) => "period-bank",
    }
}

/// Whether this function's tier emits an `OpenAndFillInternal` — the
/// startIdx-anchored one-pass open+fill a composed caller fuses its sub-call
/// into (issue #192).
///
/// True for every tier that owns an `<N>_OpenImpl` (Loop, Composed, DualMode) and
/// for Dispatch, which hand-rolls one over its arms'. False for PeriodBank
/// (MAVP alone): its fill is a genuinely different warm-up — seed the bank at
/// `lookbackTotal`, then replay `Update` over the rest — with no `startIdx` to
/// anchor and, today, no composed caller that would pass one.
///
/// The private header is filtered by this, so it never declares a prototype
/// the library does not define. [`SubCallStep::is_fusable`] does NOT read it —
/// see the note there for why, and for what happens if a future function
/// composes over MAVP. Deriving the answer from the tier rather than from a
/// name list is what keeps a new dispatch- or bank-tier indicator from being
/// mis-declared silently.
pub fn emits_open_and_fill_internal(func: &FuncDef, lookup: &dyn CalleeLookup) -> bool {
    func.streaming
        && !matches!(
            validate_streamable(func, lookup),
            Ok(StreamPlan::PeriodBank(_))
        )
}

/// Every function this plan drives a sub-stream of, in plan order. Empty for the
/// self-contained tiers (loop, dual-mode), which call nothing.
fn plan_callees<'p>(plan: &'p StreamPlan) -> Vec<&'p str> {
    match plan {
        StreamPlan::Loop(_) | StreamPlan::DualMode(_) => Vec::new(),
        StreamPlan::Dispatch(dp) => dp
            .arms
            .iter()
            .filter(|a| a.supported && !a.callee.is_empty())
            .map(|a| a.callee.as_str())
            .collect(),
        StreamPlan::Composed(cp) => {
            let arm = cp.arm.as_ref().and_then(|a| match &a.body {
                ArmBody::Callee { callee, .. } => Some(callee.as_str()),
                ArmBody::Own(_) => None,
            });
            cp.subs.iter().map(|s| s.callee.as_str()).chain(arm).collect()
        }
        StreamPlan::PeriodBank(pb) => vec![pb.callee.as_str()],
    }
}

/// Refuse to compose a stream out of a function that can *return* a non-finite
/// value (`nan_inf_output`, #191).
///
/// The streaming tier verifies finiteness at the boundary between the caller and
/// the API, and assumes it everywhere inside — a sub-stream is handed values the
/// library itself computed, so it is not re-checked. A `nan_inf_output` callee
/// breaks that assumption from the inside: its NaN would reach the next
/// sub-stream's `Update`, which rejects it, and the composed step discards
/// sub-call return codes (it has nowhere to put them). The bar would be silently
/// dropped for that sub-stream alone, leaving it permanently out of step with
/// batch — a divergence no value gate can see, because the inputs are finite and
/// the failure is in the state.
///
/// So the condition is refused at generation time instead. Clearing it means
/// either a `PRAGMA TA_ALT` stream body for the callee that closes its domain
/// hole, or teaching the composed emitter to carry a rejection out of the step —
/// both real work, and both better than shipping the silent version.
///
/// Today no composition names any of the seven, so this gate is dormant by
/// construction; `nan_inf_callee_is_refused` in `tests/all/streaming_suite.rs` is what
/// keeps it from being dormant *and* broken.
fn reject_nonfinite_callees(
    func: &FuncDef,
    plan: &StreamPlan,
    lookup: &dyn CalleeLookup,
) -> Result<(), String> {
    for callee in plan_callees(plan) {
        if lookup.callee(callee).is_some_and(|c| c.nan_inf_output) {
            return Err(format!(
                "{}: streams by composing {}, which is `nan_inf_output` — a function \
                 that can return NaN or +/-Inf may not drive a sub-stream. The streaming \
                 tier checks finiteness only at the caller boundary, so a non-finite \
                 value produced INSIDE it would be rejected by the next sub-stream's \
                 Update and silently drop that bar's state advance. Give {} a \
                 `PRAGMA TA_ALT={{STREAM,ALL_LANGUAGES}}` body without the domain hole, \
                 or drop `streaming` from {}.",
                func.name, callee, callee, func.name
            ));
        }
    }
    Ok(())
}

/// Validate that a `streaming: true` function is still analyzable. Any
/// failure is a generation-time error (the maintenance-coupling gate from
/// the proposal): a batch rewrite that breaks stream analyzability fails
/// HERE, not at release. The tier is derived, never declared.
pub fn validate_streamable<'a>(
    func: &'a FuncDef,
    lookup: &dyn CalleeLookup,
) -> Result<StreamPlan<'a>, String> {
    let plan = derive_stream_plan(func, lookup)?;
    let armed = matches!(&plan, StreamPlan::Composed(cp) if cp.arm.is_some());
    if let (Some(value), false) = (&func.stream_arm, armed) {
        return Err(format!("{}: `PRAGMA TA_STREAM_ARM={value}` on a stream that composes nothing", func.name));
    }
    reject_nonfinite_callees(func, &plan, lookup)?;
    Ok(plan)
}

/// [`validate_streamable`] without the composition gate: the tier derivation
/// proper. Split out only so the gate has one place to sit — the derivation has
/// five `return Ok(...)` points and wrapping them individually would be five
/// chances to miss one.
#[allow(clippy::too_many_lines)]
fn derive_stream_plan<'a>(
    func: &'a FuncDef,
    lookup: &dyn CalleeLookup,
) -> Result<StreamPlan<'a>, String> {
    struct GateNames;
    impl NameMap for GateNames {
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
    // Loop tier first (the established 131), dispatch second: a body with a
    // steady loop is never a dispatch, so the order only decides which error
    // is reported when both fail.
    let loop_err = match analyze_with(func, lookup) {
        Ok(mut model) => {
            merge_output_state(&mut model);
            // The transition must BUILD, too — analysis success alone would
            // let a seeded function pass the gate and then panic in the
            // emitter.
            build_transition(&model, &GateNames).map_err(|e| {
                format!(
                    "{}: streamable by analysis but the transition cannot be built: {e}",
                    func.name
                )
            })?;
            return Ok(StreamPlan::Loop(model));
        }
        Err(e) => e,
    };
    // Dual-mode (DI/DM): a param-selected pair of inline steady loops. Tried
    // after the single-loop analysis fails (so a T3-style identity path stays a
    // Loop), before dispatch/composed (DI/DM are neither). NoSteadyLoop = "not
    // dual-mode-shaped": fall through. Any other error means the shape matched
    // but an arm is unstreamable — surface it loudly (dispatch-strictness parity).
    match analyze_dual_mode_with(func, lookup) {
        Ok(mut plan) => {
            merge_output_state(&mut plan.mode_a);
            merge_output_state(&mut plan.mode_b);
            build_transition(&plan.mode_a, &GateNames).map_err(|e| {
                format!(
                    "{}: dual-mode mode-A streamable by analysis but the transition cannot be built: {e}",
                    func.name
                )
            })?;
            build_transition(&plan.mode_b, &GateNames).map_err(|e| {
                format!(
                    "{}: dual-mode mode-B streamable by analysis but the transition cannot be built: {e}",
                    func.name
                )
            })?;
            return Ok(StreamPlan::DualMode(plan));
        }
        Err(StreamError::NoSteadyLoop) => {}
        Err(dual_err) => {
            return Err(format!(
                "{}: YAML declares `streaming: true` but the dual-mode body is not streamable: {dual_err}",
                func.name
            ));
        }
    }
    match analyze_dispatch(func, lookup) {
        Ok(plan) => return Ok(StreamPlan::Dispatch(plan)),
        // NoSteadyLoop = "no switch found": the body is not a dispatch;
        // fall through to the composed analysis. Any other dispatch error
        // means the body IS switch-shaped and that error is the actionable
        // one (e.g. a stream-flagged callee arm losing its delegation shape
        // must fail loudly, never fall back to the generic loop error).
        Err(StreamError::NoSteadyLoop) => {}
        Err(dispatch_err) => {
            return Err(format!(
                "{}: YAML declares `streaming: true` but the dispatch body is not streamable: {dispatch_err}",
                func.name
            ));
        }
    }
    // Period-bank (MAVP): a variable-per-bar-period moving average, streamed as a
    // bank of the callee's per-period sub-streams. Tried after dispatch (it has no
    // switch) and before composed (its `ma` call inside a loop is not the composed
    // producer-plus-tail shape). NoSteadyLoop = "not period-bank-shaped".
    match analyze_period_bank(func, lookup) {
        Ok(plan) => return Ok(StreamPlan::PeriodBank(plan)),
        Err(StreamError::NoSteadyLoop) => {}
        Err(bank_err) => {
            return Err(format!(
                "{}: YAML declares `streaming: true` but the period-bank body is not streamable: {bank_err}",
                func.name
            ));
        }
    }
    match analyze_composed(func, lookup) {
        Ok(plan) => {
            // The producer transition must BUILD, too (same chicken-egg gate
            // as the loop tier); loopless pipelines have no producer.
            if let Some(producer) = &plan.producer {
                build_transition(producer, &GateNames).map_err(|e| {
                    format!(
                        "{}: composed by analysis but the producer transition cannot be built: {e}",
                        func.name
                    )
                })?;
            }
            // The per-bar pipeline must resolve every sub source, align source,
            // and output to a materialized series (the loopless tier has no
            // producer transition to lean on, so this is its build gate).
            check_composed_emittable(&plan).map_err(|e| {
                format!(
                    "{}: composed by analysis but the per-bar pipeline cannot be emitted: {e}",
                    func.name
                )
            })?;
            Ok(StreamPlan::Composed(plan))
        }
        // Not composed-shaped either: the loop error names the blocker.
        Err(StreamError::NoSteadyLoop) => Err(format!(
            "{}: YAML declares `streaming: true` but the function is not streamable at stage 1: {loop_err}",
            func.name
        )),
        Err(composed_err) => Err(format!(
            "{}: YAML declares `streaming: true` but the composed body is not streamable: {composed_err}",
            func.name
        )),
    }
}

/// Scan the transition statements for array accesses and stateful calls.
/// Returns (per-array max lag depth, output-index variables).
fn scan_accesses(
    steady_stmts: &[Statement],
    bar_inputs: &[String],
    outputs: &[String],
    cursor: &str,
) -> Result<ScannedAccesses, StreamError> {
    let mut acc = AccessAcc::default();
    let mut out_index_vars: BTreeSet<String> = BTreeSet::new();
    let mut access_err: Option<StreamError> = None;

    // Inner-loop counters usable as rescan-window offsets (var -> bound).
    let (window_bounds, window_floors) = merge_window_bounds(steady_stmts)?;
    for s in steady_stmts {
        walk_stmt_exprs(s, &mut |e| {
            walk_expr(e, &mut |x| {
                if access_err.is_some() {
                    return;
                }
                if let Expr::ArrayAccess(name, idx) = x {
                    if bar_inputs.iter().any(|i| i == name) {
                        access_err =
                            record_input_access(name, idx, cursor, &window_bounds, &mut acc);
                    } else if outputs.iter().any(|o| o == name) {
                        if is_prev_output_read(idx) {
                            // Previous-output feedback read (lastOut state).
                            return;
                        }
                        let idx_var = match idx.as_ref() {
                            Expr::Var(v) => Some(v.clone()),
                            Expr::PostIncrement(b) => match b.as_ref() {
                                Expr::Var(v) => Some(v.clone()),
                                _ => None,
                            },
                            _ => None,
                        };
                        match idx_var {
                            Some(v) => {
                                out_index_vars.insert(v);
                            }
                            None => {
                                access_err = Some(StreamError::UnsupportedAccess(format!(
                                    "{name}[non-var index]"
                                )));
                            }
                        }
                    }
                } else if let Expr::FuncCall(fname, _) = x {
                    if is_stateful_call(fname) {
                        access_err = Some(StreamError::UnsupportedCall(fname.clone()));
                    }
                }
            });
        });
        if let Some(e) = access_err {
            return Err(e);
        }
    }
    let window_specs: Vec<(String, Expr, BTreeSet<String>)> = acc
        .windows
        .into_iter()
        .map(|(v, arrs)| {
            let cap = window_bounds[&v].clone();
            (v, cap, arrs)
        })
        .collect();
    let window_floors = window_specs.iter().map(|(v, _, _)| (v.clone(), window_floors[v])).collect();
    Ok(ScannedAccesses {
        lags: acc.lags,
        trailing: acc.trailing,
        ring_back: acc.ring_back,
        ring_fwd: acc.ring_fwd,
        windows: window_specs,
        window_floors,
        out_index_vars,
    })
}

/// Accumulators for the input-array access scan.
#[derive(Default)]
struct AccessAcc {
    lags: BTreeMap<String, i64>,
    trailing: BTreeMap<String, BTreeSet<String>>,
    ring_back: BTreeMap<String, i64>,
    ring_fwd: BTreeMap<String, i64>,
    windows: BTreeMap<String, BTreeSet<String>>,
}

/// Record one bar-input array access into the scan accumulators; returns an
/// error to raise when the index form is unsupported.
fn record_input_access(
    name: &str,
    idx: &Expr,
    cursor: &str,
    window_bounds: &BTreeMap<String, Expr>,
    acc: &mut AccessAcc,
) -> Option<StreamError> {
    match classify_input_index(idx, cursor) {
        InputIndex::Current => None,
        InputIndex::Lag(k) => {
            let d = acc.lags.entry(name.to_string()).or_insert(0);
            *d = (*d).max(k);
            None
        }
        InputIndex::OtherVar(v) => {
            acc.trailing.entry(v).or_default().insert(name.to_string());
            None
        }
        InputIndex::OtherVarLag(v, k) => {
            acc.trailing
                .entry(v.clone())
                .or_default()
                .insert(name.to_string());
            if k >= 0 {
                let b = acc.ring_back.entry(v).or_insert(0);
                *b = (*b).max(k);
            } else {
                // Forward read: capacity is unchanged but the layout must be
                // absolute-mod.
                acc.ring_back.entry(v.clone()).or_insert(0);
                let f = acc.ring_fwd.entry(v).or_insert(0);
                *f = (*f).max(-k);
            }
            None
        }
        InputIndex::OtherVarWinLag(v, w) => match window_bounds.get(&w) {
            Some(Expr::IntLiteral(bound)) => {
                acc.trailing
                    .entry(v.clone())
                    .or_default()
                    .insert(name.to_string());
                let b = acc.ring_back.entry(v).or_insert(0);
                // Counter values span [0, bound-1].
                *b = (*b).max(bound - 1).max(1);
                None
            }
            _ => Some(StreamError::UnsupportedAccess(format!(
                "{name}[{v} - {w}] without a literal loop bound"
            ))),
        },
        InputIndex::WindowVar(w) => {
            if window_bounds.contains_key(&w) {
                acc.windows.entry(w).or_default().insert(name.to_string());
                None
            } else {
                Some(StreamError::UnsupportedAccess(format!(
                    "{name}[cursor - {w}] with unbounded offset var"
                )))
            }
        }
        InputIndex::Unsupported => Some(StreamError::UnsupportedAccess(format!("{name}[{idx:?}]"))),
    }
}

type WindowBounds = (BTreeMap<String, Expr>, BTreeMap<String, i64>);

/// Collect and merge inner-loop counter bounds: a counter bound by several
/// loops keeps the widest literal bound; mixed literal/expression bounds are
/// unsupported. Also returns each counter's lowest offset over every loop
/// binding it.
fn merge_window_bounds(steady_stmts: &[Statement]) -> Result<WindowBounds, StreamError> {
    let mut bound_list: Vec<(String, Expr, i64)> = Vec::new();
    collect_window_bounds(steady_stmts, &mut bound_list);
    let mut window_bounds: BTreeMap<String, Expr> = BTreeMap::new();
    let mut floors: BTreeMap<String, i64> = BTreeMap::new();
    for (v, e, floor) in bound_list {
        let f = floors.entry(v.clone()).or_insert(floor);
        *f = (*f).min(floor);
        match window_bounds.get(&v) {
            None => {
                window_bounds.insert(v, e);
            }
            Some(prev) if format!("{prev:?}") == format!("{e:?}") => {}
            Some(Expr::IntLiteral(p)) => {
                if let Expr::IntLiteral(nn) = e {
                    let widest = (*p).max(nn);
                    window_bounds.insert(v, Expr::IntLiteral(widest));
                } else {
                    return Err(StreamError::Unsupported(format!(
                        "window counter `{v}` has inconsistent loop bounds"
                    )));
                }
            }
            Some(_) => {
                return Err(StreamError::Unsupported(format!(
                    "window counter `{v}` has inconsistent loop bounds"
                )));
            }
        }
    }
    Ok((window_bounds, floors))
}

/// Collect inner-loop counter bounds usable as rescan windows: For-countdown
/// (`for(i=E; i--!=0;)` — body sees i in [0, E-1]) and ForC ascending from 0
/// (`for(i=0; i<E; i++)`, or `i<E && ..`). Returns var -> bound expr; a var bound twice with
/// a different expr is rejected by the caller via the Debug-format compare.
fn collect_window_bounds(stmts: &[Statement], out: &mut Vec<(String, Expr, i64)>) {
    for st in stmts {
        match st {
            // NOTE: Statement::For (the countdown-only IR node) is never
            // produced by the C parser (all for-loops parse as ForC); its
            // body range is [1, count], NOT [0, count-1], so registering it
            // here would be an off-by-one. Recurse only.
            Statement::For { body, .. } => {
                collect_window_bounds(body, out);
            }
            Statement::ForC {
                init,
                condition,
                body,
                ..
            } => {
                // Ascending: for (v = 0; v < E; v++) — offsets 0..E-1. A
                // further conjunct only ends the loop sooner.
                let first = match condition {
                    Expr::BinOp(first, BinOp::And, _) => first.as_ref(),
                    whole => whole,
                };
                if let (
                    Statement::Assign {
                        target: Expr::Var(v),
                        value: Expr::IntLiteral(0),
                        ..
                    },
                    Expr::BinOp(l, BinOp::Less, r),
                ) = (init.as_ref(), first)
                {
                    if matches!(l.as_ref(), Expr::Var(lv) if lv == v) {
                        out.push((v.clone(), (**r).clone(), 0));
                    }
                }
                // Descending inclusive: for (v = E; v >= B; v--) with a
                // literal floor B >= 0 — offsets stay within B..E, so the
                // window bound (exclusive) is E + 1.
                if let (
                    Statement::Assign {
                        target: Expr::Var(v),
                        value: bound,
                        ..
                    },
                    Expr::BinOp(l, BinOp::GreaterEq, r),
                ) = (init.as_ref(), condition)
                {
                    let floor = match (r.as_ref(), l.as_ref()) {
                        (Expr::IntLiteral(b @ 0..), Expr::Var(lv)) if lv == v => Some(*b),
                        _ => None,
                    };
                    if let Some(floor) = floor {
                        let excl = match bound {
                            Expr::IntLiteral(k) => Expr::IntLiteral(k + 1),
                            other => Expr::BinOp(
                                Box::new(other.clone()),
                                BinOp::Add,
                                Box::new(Expr::IntLiteral(1)),
                            ),
                        };
                        out.push((v.clone(), excl, floor));
                    }
                }
                // Countdown: for (v = E; v-- != 0;) — body sees v in 0..E-1.
                if let (
                    Statement::Assign {
                        target: Expr::Var(v),
                        value: bound,
                        ..
                    },
                    Expr::BinOp(l, BinOp::NotEq | BinOp::Greater, r),
                ) = (init.as_ref(), condition)
                {
                    if matches!(r.as_ref(), Expr::IntLiteral(0))
                        && matches!(
                            l.as_ref(),
                            Expr::PostDecrement(b) if matches!(b.as_ref(), Expr::Var(lv) if lv == v)
                        )
                        && !matches!(bound, Expr::IntLiteral(0))
                    {
                        out.push((v.clone(), bound.clone(), 0));
                    }
                }
                collect_window_bounds(body, out);
            }
            Statement::While { body, .. }
            | Statement::DoWhile { body, .. }
            | Statement::Block { body } => collect_window_bounds(body, out),
            Statement::If {
                then_body,
                else_body,
                ..
            } => {
                collect_window_bounds(then_body, out);
                collect_window_bounds(else_body, out);
            }
            Statement::Switch { cases, default, .. } => {
                for (_, sts) in cases {
                    collect_window_bounds(sts, out);
                }
                collect_window_bounds(default, out);
            }
            _ => {}
        }
    }
}

/// Locate the steady loop and derive (form, transition statements, cursor,
/// countdown counter).
fn extract_steady(
    body: &[Statement],
    bar_inputs: &[String],
) -> Result<(LoopForm, Vec<Statement>, String, Option<String>), StreamError> {
    let steady = find_steady_loop(body)?;

    // Transition source: loop body (+ `for` increment clause).
    let mut steady_stmts: Vec<Statement> = steady.body.to_vec();
    if let Some(u) = steady.for_update {
        steady_stmts.push(u.clone());
    }

    let (cursor, counter) = if steady.form == LoopForm::Countdown {
        let counter = countdown_counter(steady.condition).ok_or(StreamError::NoSteadyLoop)?;
        let c = countdown_cursor(&steady_stmts, bar_inputs, &counter)?;
        (c, Some(counter))
    } else {
        let c = endidx_cursor(steady.condition).ok_or(StreamError::NoSteadyLoop)?;
        (c, None)
    };
    Ok((steady.form, steady_stmts, cursor, counter))
}

/// Bundled inputs for local classification (analyze() internals).
struct ClassifyCtx<'a> {
    body: &'a [Statement],
    steady_stmts: &'a [Statement],
    func: &'a FuncDef,
    cursor: &'a str,
    counter: Option<&'a str>,
    out_index_vars: &'a BTreeSet<String>,
    bar_inputs: &'a [String],
    outputs: &'a [String],
    circ_extra: &'a [(String, VarType)],
    /// Synthetic carried parity field, if any: skipped by the candidate scan
    /// (it has no VarDecl; `analyze_region_scoped` injects it into state).
    parity_field: Option<&'a str>,
}

type Classified = (Vec<ScalarField>, Vec<ScalarField>);

/// Move `names` from the temp list back into carried state, preserving each
/// list's order. Used where an emitter addresses a local through the handle
/// regardless of what liveness says.
fn force_state<'n>(st: &mut Classified, names: impl IntoIterator<Item = &'n str>) {
    let forced: BTreeSet<&str> = names.into_iter().collect();
    let (state, temps) = st;
    let mut moved: Vec<ScalarField> = Vec::new();
    temps.retain(|(n, t)| {
        if forced.contains(n.as_str()) {
            moved.push((n.clone(), t.clone()));
            false
        } else {
            true
        }
    });
    state.extend(moved);
}

/// Classify locals; when the bookkeeping-purity gate trips on a cached-index
/// automaton, retry in absolute-index (extrema) mode: the cursor and every
/// index local become carried state and inputs read through the automaton
/// ring.
fn classify_or_extrema(
    ctx: &ClassifyCtx,
    derived_slots: &BTreeSet<String>,
    ring_vars: &BTreeSet<String>,
    trailing: &BTreeMap<String, BTreeSet<String>>,
    // How many rescan windows the body has BEFORE the #229 fold drops any: the
    // refusal below is about the shape of the batch body.
    window_count: usize,
    circs: &[CircState],
) -> Result<(Option<ExtremaState>, Classified), StreamError> {
    let run = |rings: &BTreeSet<String>| {
        classify_locals(
            ctx.body,
            ctx.steady_stmts,
            ctx.func,
            ctx.cursor,
            ctx.counter,
            ctx.out_index_vars,
            rings,
            ctx.bar_inputs,
            ctx.outputs,
            ctx.circ_extra,
            ctx.parity_field,
            derived_slots,
        )
    };
    match run(ring_vars) {
        Ok(st) => Ok((None, st)),
        Err(StreamError::Unsupported(ref msg)) if msg.contains("index bookkeeping") => {
            if window_count > 0 || !circs.is_empty() || ctx.counter.is_some() {
                // Name what actually forced the retry, which of the three
                // conditions blocks it, and the one authoring mistake that
                // produces this without being visible in the message.
                //
                // "mixed with other buffer forms" alone points at the ring,
                // and the cause is usually elsewhere: a rescan loop whose
                // start is read from a NAMED LOCAL rather than written inline.
                // `match_cursor_anchored_loop` matches `for( j = cursor - E;
                // j <= cursor; j++ )` (or `j < cursor`) and nothing else, so
                //     windowStart = today - lookbackTotal;
                //     for( j = windowStart; j <= today; j++ )
                // is not recognised as a window at all. It still streams for a
                // body with no CIRCBUF and no counter -- it falls to the
                // extrema automaton -- so the two spellings are
                // indistinguishable until a body owning a CIRCBUF (HMA) is
                // refused here, pointing at the ring it did not cause.
                return Err(StreamError::Unsupported(format!(
                    "extrema automaton mixed with other buffer forms \
                     (windows={window_count}, circbufs={}, counter={}); \
                     the cached-index pass first failed with: {msg}. \
                     If this body has a rescan loop, write its start INLINE \
                     (`for( j = {cursor} - <lookback>; j <= {cursor}; j++ )`) \
                     rather than through a named local -- only the inline form \
                     is recognised as a window.",
                    circs.len(),
                    ctx.counter.is_some(),
                    cursor = ctx.cursor,
                )));
            }
            let ex = build_extrema(
                ctx.steady_stmts,
                ctx.cursor,
                ctx.out_index_vars,
                trailing,
                ctx.bar_inputs,
            )?;
            let mut st = run(&BTreeSet::new())?; // index locals = plain int state
            // The automaton's absolute indices stay handle fields whatever
            // liveness says (#252): open sizes the ring from the window start,
            // and Rust's `for( j = a; j <= b; j++ )` fast path binds an
            // UNDOTTED counter as `usize` — which is the wrong index space for
            // a ring read (`j & xMask`). The exemption is the index space
            // itself, not a list of functions.
            force_state(
                &mut st,
                std::iter::once(ex.trailing.as_str())
                    .chain(ex.index_vars.iter().map(String::as_str)),
            );
            if !st.0.iter().any(|(n2, _)| n2 == ctx.cursor) {
                st.0.push((ctx.cursor.to_string(), VarType::Integer));
            }
            Ok((Some(ex), st))
        }
        Err(e) => Err(e),
    }
}

/// Build the absolute-index automaton description. The paced variable is
/// the one advanced exactly once per bar at the loop's top level (the
/// window start); everything else that indexes the inputs is a free
/// automaton index. Reads through those indices must stay inside
/// `[trailing, cursor]`; [`check_extrema_reach`] refuses a body that computes
/// one before `trailing`.
fn build_extrema(
    steady_stmts: &[Statement],
    cursor: &str,
    out_index_vars: &BTreeSet<String>,
    trailing: &BTreeMap<String, BTreeSet<String>>,
    bar_inputs: &[String],
) -> Result<ExtremaState, StreamError> {
    // Paced vars: top-level `v = v + 1` or `v++` (excluding cursor/outIdx).
    let mut paced: Vec<String> = Vec::new();
    for st in steady_stmts {
        let v = match st {
            Statement::Assign {
                target: Expr::Var(v),
                value:
                    Expr::BinOp(l, BinOp::Add, r),
                ..
            } if matches!(l.as_ref(), Expr::Var(lv) if lv == v)
                && matches!(r.as_ref(), Expr::IntLiteral(1)) =>
            {
                Some(v.clone())
            }
            Statement::Expr(Expr::PostIncrement(b) | Expr::PreIncrement(b)) => match b.as_ref() {
                Expr::Var(v) => Some(v.clone()),
                _ => None,
            },
            _ => None,
        };
        if let Some(v) = v {
            if v != cursor && !out_index_vars.contains(&v) && !paced.contains(&v) {
                paced.push(v);
            }
        }
    }
    // The window start is the paced var that is NOT itself an input reader
    // (cached indices read inputs; the trailing bound usually does not) —
    // when ambiguous, a single paced var wins.
    // Strict: exactly one paced variable. A heuristic pick among several
    // could silently choose a wrong window start (wrong ring capacity);
    // nothing in the corpus needs more than one.
    if paced.len() != 1 {
        return Err(StreamError::Unsupported(format!(
            "extrema automaton: expected exactly one window-start variable, found {paced:?}"
        )));
    }
    let trailing_var = paced.remove(0);
    let _ = &trailing; // arrays derived below; map retained for callers
    let index_vars: Vec<String> = trailing
        .keys()
        .filter(|v| **v != trailing_var)
        .cloned()
        .collect();
    // The ring covers every input array the loop reads at another bar than the
    // current one, which the step takes as its argument. Once the body has moved
    // the cursor, a read at it is no longer the current bar's.
    let mut used: BTreeSet<String> = BTreeSet::new();
    let mut moved = false;
    for st in steady_stmts {
        moved = moved || assigned_in(std::slice::from_ref(st)).contains(cursor);
        walk_stmt_exprs(st, &mut |e| {
            walk_expr(e, &mut |x| {
                if let Expr::ArrayAccess(n2, idx) = x {
                    let current = !moved && matches!(idx.as_ref(), Expr::Var(v) if v == cursor);
                    if !current && bar_inputs.iter().any(|a| a == n2) {
                        used.insert(n2.clone());
                    }
                }
            });
        });
    }
    Ok(ExtremaState {
        trailing: trailing_var,
        index_vars,
        arrays: bar_inputs.iter().filter(|a| used.contains(*a)).cloned().collect(),
    })
}

/// The CIRCBUF index scalars are read/written inside the opaque
/// CIRCBUF_NEXT statement (invisible to the expression walkers): force both
/// into carried state so the transition's expansion has its fields.
///
/// Both directions matter. A pair the walkers never saw is APPENDED; one the
/// scratch rule (#252) claimed as step-local is MOVED BACK, because
/// [`drop_bookkeeping`] expands `CIRCBUF_NEXT` onto `names.state(..)`
/// unconditionally and a temp would leave that expansion addressing a field
/// the handle does not have.
fn force_circ_index_state(st: &mut Classified, circs: &[CircState]) {
    let named: Vec<String> = circs
        .iter()
        .flat_map(|c| [format!("{}_Idx", c.id), format!("maxIdx_{}", c.id)])
        .collect();
    force_state(st, named.iter().map(String::as_str));
    for n2 in named {
        if !st.0.iter().any(|(sn, _)| *sn == n2) {
            st.0.push((n2, VarType::Integer));
        }
    }
}

/// CIRCBUF buffers the steady loop touches, plus the synthetic decls for
/// the index scalars / storage pointers the macros introduce.
fn discover_circs(
    body: &[Statement],
    steady_stmts: &[Statement],
) -> (Vec<CircState>, Vec<(String, VarType)>) {
    let mut all_circs: Vec<CircState> = Vec::new();
    collect_circ_prologs(body, &mut all_circs);
    let mut loop_names = BTreeSet::new();
    for st in steady_stmts {
        stmt_var_names(st, &mut loop_names);
    }
    let circs: Vec<CircState> = all_circs
        .into_iter()
        .filter(|c| {
            circ_storages(c).iter().any(|(n, _)| loop_names.contains(n))
                || loop_names.contains(&format!("{}_Idx", c.id))
        })
        .collect();
    let circ_extra: Vec<(String, VarType)> = circs
        .iter()
        .flat_map(|c| {
            let mut v = vec![
                (format!("{}_Idx", c.id), VarType::Integer),
                (format!("maxIdx_{}", c.id), VarType::Integer),
            ];
            for (storage, _) in circ_storages(c) {
                v.push((storage, VarType::RealPointer)); // excluded from scalars
            }
            v
        })
        .collect();
    (circs, circ_extra)
}

/// Storage buffer names of a CIRCBUF (mirrors backends::c::circbuf_fields):
/// Plain -> [`id`]; Class -> [`id_field`, ...].
pub fn circ_storages(c: &CircState) -> Vec<(String, VarType)> {
    match &c.layout {
        CircBufLayout::Plain(t) => vec![(c.id.clone(), t.clone())],
        CircBufLayout::Class(fields) => fields
            .iter()
            .map(|(f, t)| (format!("{}_{f}", c.id), t.clone()))
            .collect(),
    }
}

/// Collect CIRCBUF prologs anywhere in the body (they are hoisted decls).
fn collect_circ_prologs(stmts: &[Statement], out: &mut Vec<CircState>) {
    for st in stmts {
        match st {
            Statement::CircBuf(CircBuf::Prolog { id, layout, .. }) => {
                if !out.iter().any(|c| c.id == *id) {
                    out.push(CircState {
                        id: id.clone(),
                        layout: layout.clone(),
                        runtime_init: false,
                        doubled: false,
                    });
                }
            }
            Statement::CircBuf(CircBuf::Init { id, size, .. }) => {
                if let Some(c) = out.iter_mut().find(|c| c.id == *id) {
                    let twice = matches!(size, Expr::BinOp(l, BinOp::Mul, _) if matches!(l.as_ref(), Expr::IntLiteral(2)));
                    c.doubled = twice && (c.doubled || !c.runtime_init);
                    c.runtime_init = true;
                }
            }
            Statement::While { body, .. }
            | Statement::DoWhile { body, .. }
            | Statement::For { body, .. }
            | Statement::Block { body } => collect_circ_prologs(body, out),
            Statement::If {
                then_body,
                else_body,
                ..
            } => {
                collect_circ_prologs(then_body, out);
                collect_circ_prologs(else_body, out);
            }
            Statement::Switch { cases, default, .. } => {
                for (_, sts) in cases {
                    collect_circ_prologs(sts, out);
                }
                collect_circ_prologs(default, out);
            }
            Statement::ForC { init, body, .. } => {
                collect_circ_prologs(std::slice::from_ref(init), out);
                collect_circ_prologs(body, out);
            }
            _ => {}
        }
    }
}

/// A window counter cannot double as trailing index or cursor.
fn check_window_disjoint(
    scanned_windows: &[(String, Expr, BTreeSet<String>)],
    ring_vars: &BTreeSet<String>,
    cursor: &str,
) -> Result<(), StreamError> {
    for (w, _, _) in scanned_windows {
        if ring_vars.contains(w) || w == cursor {
            return Err(StreamError::Unsupported(format!(
                "`{w}` is both a window counter and another index kind"
            )));
        }
    }
    Ok(())
}

/// Windows in a stable order, arrays in signature order.
fn assemble_windows(
    scanned: Vec<(String, Expr, BTreeSet<String>)>,
    floors: &BTreeMap<String, i64>,
    bar_inputs: &[String],
    steady: &[Statement],
) -> Vec<WindowSpec> {
    // An arm chosen by a value the bars change is not taken on every bar; one
    // chosen by a parameter alone is.
    let moving = assigned_in(steady);
    let every_bar = rewrite_stmts(steady, &|e| e, &|s| match s {
        Statement::If { condition, .. } if moving.iter().any(|v| expr_mentions(&condition, v)) => Some(Statement::Expr(condition)),
        other => Some(other),
    });
    let rescans = |var: &str| {
        let mut found = false;
        for s in &every_bar {
            walk_stmt_exprs_deep(s, &mut |e| {
                found |= matches!(e, Expr::ArrayAccess(a, i) if bar_inputs.contains(a) && expr_mentions(i, var));
            });
        }
        found
    };
    scanned
        .into_iter()
        .map(|(var, cap, arrs)| WindowSpec {
            min_off: floors[&var],
            twice: rescans(&var),
            var,
            cap,
            arrays: bar_inputs
                .iter()
                .filter(|a| arrs.contains(*a))
                .cloned()
                .collect(),
        })
        .collect()
}

/// T3 when any buffer state exists; T1 for stateless maps; T2 otherwise.
#[allow(clippy::too_many_arguments)]
fn derive_tier(
    state: &[ScalarField],
    lags: &[LagSlot],
    rings: &[RingSpec],
    windows: &[WindowSpec],
    circs: &[CircState],
    counter: Option<&str>,
    extrema: Option<&ExtremaState>,
) -> StreamTier {
    if extrema.is_some() {
        StreamTier::T4
    } else if !rings.is_empty() || !windows.is_empty() || !circs.is_empty() {
        StreamTier::T3
    } else if state.is_empty() && lags.is_empty() && counter.is_none() {
        StreamTier::T1
    } else {
        StreamTier::T2
    }
}

/// How a subtree relates to one trailing index.
enum VShape {
    /// Contains no read at this index.
    None,
    /// Contains reads at this index, and the WHOLE subtree is a function of
    /// that bar alone: every array read in it is at this index, and every
    /// other leaf is a literal or a loop-invariant scalar.
    Derived,
    /// Contains reads at this index but is not a function of that bar alone --
    /// it also reads another bar, or a loop-carried scalar.
    Mixed,
}

/// Classify `expr` against ONE bar, selected by `at` -- a predicate on an array
/// read's index expression -- collecting the MAXIMAL `Derived` subtrees. A
/// subtree is maximal when it is Derived and its parent is not.
///
/// The bar is named by the index FORM rather than by a variable, because the
/// two consumers select different forms and one statement can hold both:
/// `ta_CDLADVANCEBLOCK.c:186` subtracts the `Near` range of bar
/// `NearTrailingIdx - totIdx` from the `Near` range of bar `i - totIdx`, and
/// both mention `totIdx`. A trailing ring selects `expr_mentions(idx, var)`;
/// a rescan window selects `classify_input_index(idx, cursor)` == `WindowVar(w)`,
/// which tells the two apart.
fn classify_v(
    expr: &Expr,
    at: &dyn Fn(&Expr) -> bool,
    assigned: &BTreeSet<String>,
    pure_calls: &BTreeSet<String>,
    out: &mut Vec<Expr>,
) -> VShape {
    let kids: Vec<&Expr> = match expr {
        Expr::ArrayAccess(_, idx) => {
            // A read at the selected bar is Derived on its own; a read at any
            // other index is Mixed -- it is another bar, so nothing here is a
            // function of the selected one.
            return if at(idx) {
                VShape::Derived
            } else {
                VShape::Mixed
            };
        }
        Expr::Literal(_) | Expr::IntLiteral(_) => return VShape::None,
        Expr::Var(name) | Expr::PointerDeref(name) => {
            // Written in the loop -> loop-carried, so a subtree naming it is
            // not a function of the trailing bar. Everything else (parameters,
            // settings, lookback constants) is invariant and harmless.
            return if assigned.contains(name) {
                VShape::Mixed
            } else {
                VShape::None
            };
        }
        Expr::FuncCall(name, args) => {
            if !pure_calls.contains(name) {
                // Unknown callee: refuse to reason through it, but the args it
                // was given may still hold maximal derived subtrees.
                for arg in args {
                    if matches!(
                        classify_v(arg, at, assigned, pure_calls, out),
                        VShape::Derived
                    ) {
                        out.push(arg.clone());
                    }
                }
                return VShape::Mixed;
            }
            args.iter().collect()
        }
        Expr::BinOp(lhs, _, rhs) => vec![lhs.as_ref(), rhs.as_ref()],
        Expr::Cast(_, inner)
        | Expr::Not(inner)
        | Expr::Neg(inner)
        | Expr::BitwiseNot(inner)
        | Expr::AddressOf(inner) => vec![inner.as_ref()],
        Expr::PostIncrement(inner)
        | Expr::PostDecrement(inner)
        | Expr::PreIncrement(inner)
        | Expr::PreDecrement(inner) => {
            // Mutating: never fold one into a ring.
            if matches!(
                classify_v(inner, at, assigned, pure_calls, out),
                VShape::Derived
            ) {
                out.push((**inner).clone());
            }
            return VShape::Mixed;
        }
        Expr::Ternary(cond, then_e, else_e) => {
            vec![cond.as_ref(), then_e.as_ref(), else_e.as_ref()]
        }
    };
    let shapes: Vec<VShape> = kids
        .iter()
        .map(|kid| classify_v(kid, at, assigned, pure_calls, out))
        .collect();
    let any_derived = shapes.iter().any(|sh| matches!(sh, VShape::Derived));
    let any_mixed = shapes.iter().any(|sh| matches!(sh, VShape::Mixed));
    if any_derived && !any_mixed {
        VShape::Derived
    } else if any_derived || any_mixed {
        // This node breaks the chain, so every Derived child was maximal.
        for (kid, sh) in kids.iter().zip(shapes.iter()) {
            if matches!(sh, VShape::Derived) {
                out.push((*kid).clone());
            }
        }
        VShape::Mixed
    } else {
        VShape::None
    }
}

/// The names the per-bar transition's statements assign. State the emitter
/// itself updates per bar (the parity flag) is not among them.
pub fn assigned_per_bar(model: &StreamModel) -> BTreeSet<String> {
    assigned_in(&model.steady_stmts)
}

/// Names written anywhere in the steady loop -- everything else a scalar leaf
/// can name is loop-invariant (a parameter, a setting, a lookback constant).
pub(crate) fn assigned_in(stmts: &[Statement]) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for st in stmts {
        walk_stmt_targets(st, &mut out);
    }
    out
}

pub(crate) fn walk_stmt_targets(s: &Statement, out: &mut BTreeSet<String>) {
    if let Statement::Assign { target, .. } = s {
        expr_var_names(target, out);
    }
    if let Statement::VarDecl { name, .. } = s {
        out.insert(name.clone());
    }
    walk_stmt_exprs(s, &mut |e| {
        walk_expr(e, &mut |x| match x {
            Expr::PostIncrement(t)
            | Expr::PostDecrement(t)
            | Expr::PreIncrement(t)
            | Expr::PreDecrement(t) => expr_var_names(t, out),
            _ => {}
        });
    });
    // Every nested body, not just the loops: a scalar assigned inside an `if`
    // arm or an inner `for` is loop-carried, and missing it here would let
    // `classify_v` read it as invariant and fold a subtree naming it into a
    // ring -- storing its push-time value instead of its read-time one. The
    // omission fails OPEN, so the traversal has to be total.
    match s {
        Statement::While { body, .. }
        | Statement::DoWhile { body, .. }
        | Statement::For { body, .. }
        | Statement::Block { body } => {
            for b in body {
                walk_stmt_targets(b, out);
            }
        }
        Statement::If {
            then_body,
            else_body,
            ..
        } => {
            for b in then_body.iter().chain(else_body) {
                walk_stmt_targets(b, out);
            }
        }
        Statement::ForC {
            init, update, body, ..
        } => {
            walk_stmt_targets(init, out);
            walk_stmt_targets(update, out);
            for b in body {
                walk_stmt_targets(b, out);
            }
        }
        Statement::Switch { cases, default, .. } => {
            for b in cases.iter().flat_map(|(_, sts)| sts).chain(default) {
                walk_stmt_targets(b, out);
            }
        }
        _ => {}
    }
}

/// Helpers are pure functions of their arguments -- all fourteen in
/// `input/helpers/` are single-expression or local-only bodies with no state.
///
/// `ta_candleaverage` is deliberately absent and must stay absent: it is the
/// only helper carrying `avgPeriod` and `factor`, and an unlisted callee makes
/// `classify_v` return Mixed for the whole call, so those two can never end up
/// inside a derived shape. A ring freezes its shape's value at push time, and
/// freezing the range type is contract-legal (a mid-stream `TA_SetCandleSettings`
/// is undefined, `docs/streaming-api-design.md`); freezing a divisor that also
/// sizes the ring is a different question that has not been asked.
/// Listed rather than inferred for now; the analysis refuses any callee not
/// named here, so an unlisted helper costs an optimization, never a wrong
/// answer.
fn pure_helper_names() -> BTreeSet<String> {
    [
        "ta_realbody",
        "ta_candlecolor",
        "ta_uppershadow",
        "ta_lowershadow",
        "ta_highlowrange",
        "ta_realbodygapup",
        "ta_realbodygapdown",
        "ta_candlegapup",
        "ta_candlegapdown",
        "ta_candlerange",
        "ta_true_range",
        "ta_round_pos",
        "ta_sar_rounding",
    ]
    .iter()
    .map(|s| (*s).to_string())
    .collect()
}

pub(crate) fn is_pure_helper(n: &str) -> bool {
    pure_helper_names().contains(n)
}

/// Two derived reads through the same trailing index differ only by the offset
/// when they are the same function of a bar read at `v`, `v-4`, `v+1`, ...
/// CDLMORNINGSTAR subtracts `ta_candlerange(..., [T])` and
/// `ta_candlerange(..., [T+1])`; CDLRISEFALL3METHODS spans `[T-4]` to `[T]`.
/// A ring already addresses multiple offsets through `back`/`fwd`, so the
/// shape is compared with the index blanked out and the offsets recorded
/// separately -- otherwise one derived function reads as several and the
/// collapse is refused for the three functions that need it most.
fn shape_key(e: &Expr) -> String {
    fn blank(e: &Expr) -> Expr {
        match e {
            Expr::ArrayAccess(a, _) => Expr::ArrayAccess(a.clone(), Box::new(Expr::IntLiteral(0))),
            Expr::BinOp(l, op, r) => {
                Expr::BinOp(Box::new(blank(l)), op.clone(), Box::new(blank(r)))
            }
            Expr::FuncCall(n, args) => {
                Expr::FuncCall(n.clone(), args.iter().map(blank).collect())
            }
            Expr::Cast(t, x) => Expr::Cast(t.clone(), Box::new(blank(x))),
            Expr::Not(x) => Expr::Not(Box::new(blank(x))),
            Expr::BitwiseNot(x) => Expr::BitwiseNot(Box::new(blank(x))),
            Expr::Neg(x) => Expr::Neg(Box::new(blank(x))),
            Expr::Ternary(c, t, f) => Expr::Ternary(
                Box::new(blank(c)),
                Box::new(blank(t)),
                Box::new(blank(f)),
            ),
            other => other.clone(),
        }
    }
    format!("{:?}", blank(e))
}

/// The single bar a derived shape reads, or `None` when its array reads are not
/// all at ONE index expression.
///
/// A ring stores one scalar per bar, so a shape that reads two bars cannot be
/// reproduced from it. [`classify_v`] does not settle that on its own: a window
/// selects `WindowVar(w)`, which names one bar, but a trailing ring selects
/// `expr_mentions(idx, var)`, and both `in*[T]` and `in*[T-1]` satisfy it. This
/// is also what makes the two rewriters safe -- they match on [`shape_key`],
/// which BLANKS indices, so a same-key occurrence reading mixed bars would
/// otherwise be substituted as if it were the elected one.
///
/// No shipped function writes such a shape: all 129 derived shapes in the
/// corpus read one index, 120 of them because `ta_candlerange`'s call site
/// forces it. So this guard keeps a property rather than fixing a live defect,
/// and it fails CLOSED -- the fold is refused, never mis-applied.
fn single_read_index(e: &Expr) -> Option<Expr> {
    let mut idx: Option<Expr> = None;
    let mut mixed = false;
    walk_expr(e, &mut |x| {
        if let Expr::ArrayAccess(_, i) = x {
            match &idx {
                None => idx = Some((**i).clone()),
                Some(prev) if format!("{prev:?}") == format!("{i:?}") => {}
                Some(_) => mixed = true,
            }
        }
    });
    if mixed {
        None
    } else {
        idx
    }
}

/// The eligible derived rings: one shape covering every read at that index,
/// with more than one array behind it.
///
/// A shape may read candle settings -- `ta_candlerange`'s range type is the
/// only one reachable, because `pure_helper_names` deliberately omits
/// `ta_candleaverage`, so `avgPeriod` and `factor` can never enter a shape.
/// See the note there before adding a helper to that list.
fn eligible_derived(
    stmts: &[Statement],
    trailing: &BTreeMap<String, BTreeSet<String>>,
    bar_inputs: &[String],
) -> BTreeMap<String, DerivedRing> {
    let assigned = assigned_in(stmts);
    let pure = pure_helper_names();
    let mut out = BTreeMap::new();
    for (v, arrs) in trailing {
        if arrs.len() < 2 {
            continue;
        }
        let mut shapes: Vec<Expr> = Vec::new();
        for st in stmts {
            walk_stmt_exprs(st, &mut |e| {
                let mut found = Vec::new();
                let sh = classify_v(e, &|idx| expr_mentions(idx, v), &assigned, &pure, &mut found);
                if matches!(sh, VShape::Derived) {
                    found.push(e.clone());
                }
                shapes.extend(found);
            });
        }
        if shapes.is_empty() || shapes.iter().any(|sh| single_read_index(sh).is_none()) {
            continue;
        }
        let mut keys: Vec<String> = shapes.iter().map(shape_key).collect();
        keys.sort();
        keys.dedup();
        if keys.len() != 1 {
            continue;
        }
        let expr = shapes[0].clone();
        let mut raw: BTreeSet<String> = BTreeSet::new();
        walk_expr(&expr, &mut |x| {
            if let Expr::ArrayAccess(n, _) = x {
                raw.insert(n.clone());
            }
        });
        let raw_arrays: Vec<String> = bar_inputs
            .iter()
            .filter(|a| raw.contains(*a))
            .cloned()
            .collect();
        if raw_arrays.len() < 2 {
            continue;
        }
        out.insert(
            v.clone(),
            DerivedRing {
                slot: "derived".to_string(),
                expr,
                raw_arrays,
            },
        );
    }
    out
}

/// Replace every maximal derived subtree at `var` with a read of the synthetic
/// slot, keeping the original index expression so `classify_input_index` still
/// resolves it to the same ring and `ring_offset_read` needs no change.
///
/// Must run BEFORE `rewrite_bar_reads`: that pass is bottom-up, so by the time
/// it reaches the enclosing `FuncCall` its `ArrayAccess` children are already
/// ring reads and the shape is gone. `rewrite_stmts` is bottom-up too, which is
/// safe here only because the match is on the WHOLE shape -- a child of
/// `ta_candlerange(...)` keys as `ArrayAccess(inOpen, _)` and cannot collide
/// with the call's own key.
fn fold_derived_reads(
    stmts: &[Statement],
    derived: &BTreeMap<String, DerivedRing>,
) -> Vec<Statement> {
    let mut cur = stmts.to_vec();
    for (var, dr) in derived {
        let key = shape_key(&dr.expr);
        let var = var.clone();
        let slot = dr.slot.clone();
        cur = rewrite_stmts(
            &cur,
            &move |e: Expr| {
                if shape_key(&e) != key {
                    return e;
                }
                match single_read_index(&e).filter(|i| expr_mentions(i, &var)) {
                    Some(i) => Expr::ArrayAccess(slot.clone(), Box::new(i)),
                    None => e,
                }
            },
            &Some,
        );
    }
    cur
}

/// Synthetic array name a folded rescan-window read (#229) carries until
/// [`rewrite_expr_for_transition`] resolves it to a ring slot. One name per
/// ring rather than the shared `"derived"` slot, because ONE window can route
/// to SEVERAL rings -- CDLADVANCEBLOCK reads `totIdx` under Far, Near,
/// ShadowLong and ShadowShort -- so the read has to say which. Never emitted:
/// the transition rewrite replaces it, and a name that somehow survived would
/// be an undefined symbol in every backend rather than a silently wrong read.
fn window_slot_name(ring_var: &str) -> String {
    format!("derivedAt_{ring_var}")
}

/// The rescan-window reads that an existing derived ring can serve (#229, the
/// last tranche). Returns one entry per (window counter, derived shape).
///
/// A window read `<shape>(in*[cursor - w])` and the ring's push value are the
/// same expression over the same bar, so the ring's stored double IS the value
/// the window read would recompute -- byte for byte, since the push renders
/// from the same [`DerivedRing::expr`]. Four conditions, all fail-closed:
///
/// 1. the window bound is a literal, so `winCap` can be compared at all;
/// 2. every read through the counter sits inside a derived shape (checked by
///    [`has_window_read`] on the FOLDED statements, not asserted here);
/// 3. the shape matches a ring's shape with the index blanked, which carries
///    the callee AND the candle setting -- `ta_candlerange(Near, ...)` and
///    `ta_candlerange(Far, ...)` key differently;
/// 4. that ring is absolute-mod (`back > 0`) and at least as deep as the
///    window. `back > 0` is what puts the CURRENT bar in the ring before the
///    body reads it: an oldest-slot ring stores after the subtraction, so at
///    read time it holds the trailing bar, not `cursor`.
///
/// Runs on the RAW statements, beside [`eligible_derived`] and before either
/// fold: after the ring fold the two sides of
/// `total += range(S, in*[i - t]) - range(S, in*[trail - t])` no longer key
/// alike, and a window pass reading folded statements would find nothing.
fn eligible_window_folds(
    stmts: &[Statement],
    scanned_windows: &[(String, Expr, BTreeSet<String>)],
    floors: &BTreeMap<String, i64>,
    rings: &[RingSpec],
    cursor: &str,
) -> Vec<WindowFold> {
    let assigned = assigned_in(stmts);
    let pure = pure_helper_names();
    let mut by_shape: BTreeMap<String, Vec<&RingSpec>> = BTreeMap::new();
    for r in rings {
        if let Some(dr) = &r.derived {
            by_shape.entry(shape_key(&dr.expr)).or_default().push(r);
        }
    }
    let mut out: Vec<WindowFold> = Vec::new();
    for (w, cap, _) in scanned_windows {
        let literal = match cap {
            Expr::IntLiteral(c) => Some(*c),
            _ => None,
        };
        let past_cursor = floors.get(w).is_some_and(|f| *f >= 1);
        let holds = |r: &RingSpec| {
            if r.back > 0 {
                literal.is_some_and(|c| r.back + 1 >= c)
            } else {
                past_cursor
            }
        };
        if literal.is_none() && !past_cursor {
            continue;
        }
        // One entry per distinct shape; a shape read at several sites folds
        // once and the rewrite reaches every occurrence.
        let mut picked: BTreeMap<String, WindowFold> = BTreeMap::new();
        let mut refused = false;
        let at = |idx: &Expr| {
            matches!(classify_input_index(idx, cursor), InputIndex::WindowVar(ref x) if x == w)
        };
        for st in stmts {
            walk_stmt_exprs(st, &mut |e| {
                let mut found = Vec::new();
                if matches!(
                    classify_v(e, &at, &assigned, &pure, &mut found),
                    VShape::Derived
                ) {
                    found.push(e.clone());
                }
                for shape in found {
                    if single_read_index(&shape).is_none() {
                        refused = true;
                        continue;
                    }
                    let key = shape_key(&shape);
                    if picked.contains_key(&key) {
                        continue;
                    }
                    match by_shape.get(&key).and_then(|rs| rs.iter().find(|r| holds(r))) {
                        Some(r) => {
                            picked.insert(
                                key,
                                WindowFold {
                                    win_var: w.clone(),
                                    ring_var: r.var.clone(),
                                    expr: shape,
                                },
                            );
                        }
                        // A shape no ring covers -- a raw column read keys as
                        // `ArrayAccess(inClose, 0)`, and no derived ring can
                        // hold one (`eligible_derived` needs two arrays behind
                        // a single key). Not what excludes today's four
                        // non-candle windows, though: AVGDEV and IMI never
                        // reach here (their bound is a parameter expression,
                        // refused above), and HT_TRENDLINE / HT_TRENDMODE
                        // arrive with an empty `by_shape` because their only
                        // ring is raw. This arm is the guard for a window that
                        // has SOME matched shape and one unmatched -- which no
                        // shipped function has, so it is load-bearing only for
                        // what gets added next.
                        None => refused = true,
                    }
                }
            });
        }
        if !refused {
            out.extend(picked.into_values());
        }
    }
    out
}

/// Replace every derived window read with a read of the synthetic slot naming
/// the ring that holds it, keeping the batch's own index expression so the
/// offset resolves exactly as the window buffer's did.
///
/// The index form, not the shape alone, is what discriminates: the ring read in
/// the same statement (`ta_CDLADVANCEBLOCK.c:186`) has the IDENTICAL shape key
/// and must be left to [`fold_derived_reads`], which likewise looks only for an
/// index naming its own trailing var.
fn fold_window_reads(stmts: &[Statement], folds: &[&WindowFold], cursor: &str) -> Vec<Statement> {
    let mut cur = stmts.to_vec();
    for f in folds {
        let key = shape_key(&f.expr);
        let w = f.win_var.clone();
        let slot = window_slot_name(&f.ring_var);
        let cursor = cursor.to_string();
        cur = rewrite_stmts(
            &cur,
            &move |e: Expr| {
                if shape_key(&e) != key {
                    return e;
                }
                let idx = single_read_index(&e).filter(|i| {
                    matches!(
                        classify_input_index(i, &cursor),
                        InputIndex::WindowVar(ref v) if *v == w
                    )
                });
                match idx {
                    Some(i) => Expr::ArrayAccess(slot.clone(), Box::new(i)),
                    None => e,
                }
            },
            &Some,
        );
    }
    cur
}

/// Does any input-array read still go through window counter `w`? The window
/// buffer may be dropped only when none does. Scans the SAME way
/// [`scan_accesses`] does, so a read it would have recorded cannot hide here.
fn has_window_read(
    stmts: &[Statement],
    w: &str,
    cursor: &str,
    bar_inputs: &[String],
) -> bool {
    let mut found = false;
    for st in stmts {
        walk_stmt_exprs(st, &mut |e| {
            walk_expr(e, &mut |x| {
                if let Expr::ArrayAccess(name, idx) = x {
                    if bar_inputs.iter().any(|i| i == name)
                        && matches!(
                            classify_input_index(idx, cursor),
                            InputIndex::WindowVar(ref v) if v == w
                        )
                    {
                        found = true;
                    }
                }
            });
        });
    }
    found
}

/// Apply the window folds one counter at a time, keeping a counter's fold only
/// when nothing reads a raw column through it afterwards. Returns the rewritten
/// statements and the counters whose [`WindowSpec`] may be dropped.
///
/// The residue check is the whole safety argument for dropping a buffer: the
/// election above proves each shape it FOUND has a ring, and this proves it
/// found them all. Fails closed -- a surviving read keeps the window.
fn apply_window_folds(
    stmts: Vec<Statement>,
    folds: &[WindowFold],
    cursor: &str,
    bar_inputs: &[String],
) -> (Vec<Statement>, BTreeSet<String>) {
    let mut by_win: BTreeMap<String, Vec<&WindowFold>> = BTreeMap::new();
    for f in folds {
        by_win.entry(f.win_var.clone()).or_default().push(f);
    }
    let mut cur = stmts;
    let mut dropped: BTreeSet<String> = BTreeSet::new();
    for (w, fs) in by_win {
        let folded = fold_window_reads(&cur, &fs, cursor);
        if has_window_read(&folded, &w, cursor, bar_inputs) {
            continue;
        }
        cur = folded;
        dropped.insert(w);
    }
    (cur, dropped)
}

/// Rings in a stable order: by variable name, arrays in signature order.
fn assemble_rings(
    trailing: BTreeMap<String, BTreeSet<String>>,
    ring_back: &BTreeMap<String, i64>,
    ring_fwd: &BTreeMap<String, i64>,
    bar_inputs: &[String],
) -> Vec<RingSpec> {
    trailing
        .into_iter()
        .map(|(var, arrs)| RingSpec {
            derived: None,
            lag_ge1: false,
            served: Vec::new(),
            back: ring_back
                .get(&var)
                .copied()
                .unwrap_or(0)
                .max(i64::from(ring_fwd.contains_key(&var))),
            fwd: ring_fwd.get(&var).copied().unwrap_or(0),
            var,
            arrays: bar_inputs
                .iter()
                .filter(|a| arrs.contains(*a))
                .cloned()
                .collect(),
        })
        .collect()
}

/// Result of scanning the transition statements for array accesses.
struct ScannedAccesses {
    /// Per-array max bounded look-back depth (`in[cursor - K]`).
    lags: BTreeMap<String, i64>,
    /// Trailing index variables and the input arrays each one reads.
    trailing: BTreeMap<String, BTreeSet<String>>,
    /// Per trailing var: max constant back-offset (`in[var - K]`).
    ring_back: BTreeMap<String, i64>,
    /// Per trailing var: max forward offset (`in[var + K]`).
    ring_fwd: BTreeMap<String, i64>,
    /// Rescan windows: (counter var, bound expr, arrays read).
    windows: Vec<(String, Expr, BTreeSet<String>)>,
    /// Per window counter: the lowest offset it reads.
    window_floors: BTreeMap<String, i64>,
    /// Output-index variables (dropped in the transition).
    out_index_vars: BTreeSet<String>,
}

/// A named scalar with its declared type — one state field or temp local.
type ScalarField = (String, VarType);

/// Classify the loop-referenced locals into carried state and transition
/// temps (both in declaration order).
#[allow(clippy::too_many_arguments)]
fn classify_locals(
    body: &[Statement],
    steady_stmts: &[Statement],
    func: &FuncDef,
    cursor: &str,
    counter: Option<&str>,
    out_index_vars: &BTreeSet<String>,
    ring_vars: &BTreeSet<String>,
    bar_inputs: &[String],
    outputs: &[String],
    circ_extra: &[(String, VarType)],
    parity_field: Option<&str>,
    // #229 synthetic slots: a folded derived ring reads `slot[trailingIdx]`,
    // which is a real reference in the loop but never a declared symbol.
    derived_slots: &BTreeSet<String>,
) -> Result<(Vec<ScalarField>, Vec<ScalarField>), StreamError> {
    let mut decls = BTreeMap::new();
    collect_var_decls(body, &mut decls);
    // CIRCBUF macros introduce names without VarDecl statements: the shared
    // index scalars (state candidates) and the storage pointers (excluded —
    // the buffers themselves are captured separately).
    let mut circ_buffers: BTreeSet<String> = BTreeSet::new();
    for (n2, t) in circ_extra {
        if matches!(t, VarType::RealPointer) {
            circ_buffers.insert(n2.clone());
        } else {
            decls.insert(n2.clone(), t.clone());
        }
    }

    let mut loop_vars = BTreeSet::new();
    for s in steady_stmts {
        stmt_var_names(s, &mut loop_vars);
    }

    let param_names: BTreeSet<String> = func
        .optional_inputs
        .iter()
        .map(|p| p.name.clone())
        .chain(func.private_extra_params.iter().map(|(n, _)| n.clone()))
        .collect();

    // Candle-setting locals (BodyDoji_rangeType, ...) are hoisted per-call
    // constants in batch; the stream emitters unpack them at the top of both
    // Open and StepImpl (settings-stability rule), so they are neither
    // state nor temps here.
    let candle_locals: BTreeSet<String> = {
        let mut set = BTreeSet::new();
        for base in crate::candle_settings::detect_candle_settings(steady_stmts) {
            for prop in ["rangeType", "avgPeriod", "factor"] {
                set.insert(format!("{base}_{prop}"));
            }
        }
        set
    };
    reject_candle_local_writes(steady_stmts, &candle_locals)?;

    // The batch index space must not leak into the transition.
    for n in ["endIdx", "startIdx"] {
        if loop_vars.contains(n) && n != cursor && Some(n) != counter {
            return Err(StreamError::Unsupported(format!(
                "steady loop references `{n}`"
            )));
        }
    }

    let mut candidates: Vec<String> = Vec::new();
    for v in &loop_vars {
        if *v == cursor
            || Some(v.as_str()) == counter
            || out_index_vars.contains(v)
            || ring_vars.contains(v)
            || circ_buffers.contains(v)
            || param_names.contains(v)
            || bar_inputs.contains(v)
            || derived_slots.contains(v)
            || outputs.contains(v)
            || candle_locals.contains(v)
            || Some(v.as_str()) == parity_field
            || v == "endIdx"
            || v == "startIdx"
        {
            continue;
        }
        match decls.get(v) {
            Some(VarType::Real | VarType::Integer | VarType::Index) => candidates.push(v.clone()),
            // Fixed-size local arrays (CDL per-candle period totals) carry
            // whole; the emitter copies them by memcpy / struct assignment.
            Some(VarType::RealArray(sz) | VarType::IntArray(sz))
                if sz.parse::<u32>().is_ok() =>
            {
                candidates.push(v.clone());
            }
            Some(_) => return Err(StreamError::NonScalarState(v.clone())),
            None => return Err(StreamError::UnknownSymbol(v.clone())),
        }
    }

    // Bookkeeping purity: statements the transition deleter will drop
    // must not read or mutate anything but index vars — a side effect
    // hiding in a dropped statement would be lost silently.
    let mut index_vars: BTreeSet<String> = out_index_vars.clone();
    index_vars.extend(ring_vars.iter().cloned());
    check_bookkeeping_purity(steady_stmts, cursor, counter, &index_vars)?;

    // Carried vs temp split (sound): a candidate is a TEMP only if EVERY
    // path through the transition assigns it whole (non-compound) before
    // referencing it; everything else is carried state.
    let mut temps_set = step_local_scratch(steady_stmts, &candidates);
    // Any variable DECLARED inside the steady loop body is per-iteration by
    // C scoping (indeterminate on scope re-entry unless assigned) — always a
    // temp, never carried state (AVGDEV declares its window accumulators
    // in-loop).
    {
        let mut loop_decls: Vec<String> = Vec::new();
        collect_decl_order(steady_stmts, &mut loop_decls);
        for n2 in loop_decls {
            if candidates.contains(&n2) {
                temps_set.insert(n2);
            }
        }
    }

    // Deterministic order: follow first-declaration order in the body;
    // synthetic CIRCBUF index names append after (stable: circ_extra order).
    let mut decl_order: Vec<String> = Vec::new();
    collect_decl_order(body, &mut decl_order);
    for (n2, t) in circ_extra {
        if !matches!(t, VarType::RealPointer) && !decl_order.contains(n2) {
            decl_order.push(n2.clone());
        }
    }
    let ordered = |names: &BTreeSet<String>| -> Vec<(String, VarType)> {
        decl_order
            .iter()
            .filter(|n| names.contains(*n))
            .map(|n| (n.clone(), decls[n].clone()))
            .collect()
    };
    let candidate_set: BTreeSet<String> = candidates.iter().cloned().collect();
    let carried_set: BTreeSet<String> = candidate_set.difference(&temps_set).cloned().collect();

    Ok((ordered(&carried_set), ordered(&temps_set)))
}

/// Every statement the transition deleter drops (assignments to the cursor,
/// counter, or output-index vars) must read only index vars — a side effect
/// hiding in a dropped statement would be lost silently.
fn check_bookkeeping_purity(
    steady_stmts: &[Statement],
    cursor: &str,
    counter: Option<&str>,
    out_index_vars: &BTreeSet<String>,
) -> Result<(), StreamError> {
    fn walk_all(stmts: &[Statement], f: &mut dyn FnMut(&Statement)) {
        for st in stmts {
            f(st);
            match st {
                Statement::While { body, .. }
                | Statement::DoWhile { body, .. }
                | Statement::For { body, .. }
                | Statement::Block { body } => walk_all(body, f),
                Statement::If {
                    then_body,
                    else_body,
                    ..
                } => {
                    walk_all(then_body, f);
                    walk_all(else_body, f);
                }
                Statement::Switch { cases, default, .. } => {
                    for (_, sts) in cases {
                        walk_all(sts, f);
                    }
                    walk_all(default, f);
                }
                Statement::ForC { init, update, body, .. } => {
                    walk_all(std::slice::from_ref(init), f);
                    walk_all(std::slice::from_ref(update), f);
                    walk_all(body, f);
                }
                _ => {}
            }
        }
    }

    let mut dropped: BTreeSet<String> = out_index_vars.clone();
    dropped.insert(cursor.to_string());
    if let Some(c) = counter {
        dropped.insert(c.to_string());
    }
    let mut purity_err: Option<StreamError> = None;
    walk_all(steady_stmts, &mut |st| {
        if let Statement::Assign {
            target: Expr::Var(v),
            value,
            ..
        } = st
        {
            if dropped.contains(v) && purity_err.is_none() {
                let mut reads = BTreeSet::new();
                expr_var_names(value, &mut reads);
                for r in reads {
                    if !dropped.contains(&r) && r != "endIdx" && r != "startIdx" {
                        purity_err = Some(StreamError::Unsupported(format!(
                            "index bookkeeping for `{v}` reads non-index symbol `{r}`"
                        )));
                    }
                }
            }
        }
    });
    match purity_err {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

enum InputIndex {
    Current,
    Lag(i64),
    OtherVar(String),
    /// `in[v - K]` behind a non-cursor index var (ring back-offset;
    /// K < 0 encodes a forward read `in[v + |K|]`).
    OtherVarLag(String, i64),
    /// `in[v - w]` where `w` is a literal-bounded inner-loop counter.
    OtherVarWinLag(String, String),
    /// `in[cursor - w]` with a variable offset (rescan window candidate).
    WindowVar(String),
    Unsupported,
}

fn classify_input_index(idx: &Expr, cursor: &str) -> InputIndex {
    match idx {
        Expr::Var(v) if v == cursor => InputIndex::Current,
        Expr::Var(v) => InputIndex::OtherVar(v.clone()),
        Expr::PostIncrement(b) => match b.as_ref() {
            Expr::Var(v) if v == cursor => InputIndex::Current,
            Expr::Var(v) => InputIndex::OtherVar(v.clone()),
            _ => InputIndex::Unsupported,
        },
        Expr::BinOp(l, BinOp::Sub, r) => match (l.as_ref(), r.as_ref()) {
            (Expr::Var(v), Expr::IntLiteral(k)) if v == cursor && *k >= 1 => InputIndex::Lag(*k),
            (Expr::Var(v), Expr::IntLiteral(k)) if *k >= 1 => {
                InputIndex::OtherVarLag(v.clone(), *k)
            }
            (Expr::Var(v), Expr::Var(w)) if v == cursor => InputIndex::WindowVar(w.clone()),
            (Expr::Var(v), Expr::Var(w)) => InputIndex::OtherVarWinLag(v.clone(), w.clone()),
            _ => InputIndex::Unsupported,
        },
        Expr::BinOp(l, BinOp::Add, r) => match (l.as_ref(), r.as_ref()) {
            (Expr::Var(v), Expr::IntLiteral(k)) if v != cursor && *k >= 1 => {
                InputIndex::OtherVarLag(v.clone(), -k)
            }
            _ => InputIndex::Unsupported,
        },
        _ => InputIndex::Unsupported,
    }
}

/// Countdown loops: the cursor is the single variable that indexes the input
/// arrays at the current bar.
fn countdown_cursor(
    steady: &[Statement],
    inputs: &[String],
    counter: &str,
) -> Result<String, StreamError> {
    let mut idx_vars: BTreeSet<String> = BTreeSet::new();
    for s in steady {
        walk_stmt_exprs(s, &mut |e| {
            walk_expr(e, &mut |x| {
                if let Expr::ArrayAccess(name, idx) = x {
                    if inputs.iter().any(|i| i == name) {
                        match idx.as_ref() {
                            Expr::Var(v) => {
                                idx_vars.insert(v.clone());
                            }
                            Expr::PostIncrement(b) => {
                                if let Expr::Var(v) = b.as_ref() {
                                    idx_vars.insert(v.clone());
                                }
                            }
                            // Lags resolve against the cursor later.
                            Expr::BinOp(l, BinOp::Sub, _) => {
                                if let Expr::Var(v) = l.as_ref() {
                                    idx_vars.insert(v.clone());
                                }
                            }
                            _ => {}
                        }
                    }
                }
            });
        });
    }
    idx_vars.remove(counter);
    match idx_vars.len() {
        1 => Ok(idx_vars.into_iter().next().unwrap()),
        0 => Err(StreamError::Unsupported(
            "countdown loop reads no input at a cursor".into(),
        )),
        _ => Err(StreamError::Unsupported(format!(
            "countdown loop has multiple input cursors: {idx_vars:?}"
        ))),
    }
}

/// Does any statement read an output array (outputs are write-only in a
/// transition)? Returns the offending array name.
/// Outputs may only appear as assignment targets (no read-back).
fn check_no_output_read_back(
    steady_stmts: &[Statement],
    outputs: &[String],
) -> Result<(), StreamError> {
    for s in steady_stmts {
        if let Some(name) = output_read_back(s, outputs) {
            return Err(StreamError::UnsupportedAccess(format!(
                "output `{name}` is read back in the steady loop"
            )));
        }
    }
    Ok(())
}

/// Outputs whose previous value the steady loop reads (`out[idx-1]`).
fn collect_out_feedback(steady_stmts: &[Statement], outputs: &[String]) -> Vec<String> {
    let mut out_feedback: Vec<String> = Vec::new();
    for st in steady_stmts {
        walk_stmt_exprs(st, &mut |e| {
            walk_expr(e, &mut |x| {
                if let Expr::ArrayAccess(n, idx) = x {
                    if outputs.iter().any(|o| o == n)
                        && is_prev_output_read(idx)
                        && !out_feedback.contains(n)
                    {
                        out_feedback.push(n.clone());
                    }
                }
            });
        });
    }
    out_feedback
}

/// `out[idx - 1]`: the previous bar's output (DX repeats it on a zero
/// denominator). Carried as `lastOut_*` state in the transition.
pub fn is_prev_output_read(idx: &Expr) -> bool {
    matches!(
        idx,
        Expr::BinOp(l, BinOp::Sub, r)
            if matches!(l.as_ref(), Expr::Var(_))
                && matches!(r.as_ref(), Expr::IntLiteral(1))
    )
}

fn output_read_back(s: &Statement, outputs: &[String]) -> Option<String> {
    let mut hit: Option<String> = None;
    let mut check_value = |e: &Expr| {
        walk_expr(e, &mut |x| {
            if let Expr::ArrayAccess(n, idx) = x {
                if outputs.iter().any(|o| o == n)
                    && hit.is_none()
                    && !is_prev_output_read(idx)
                {
                    hit = Some(n.clone());
                }
            }
        });
    };
    match s {
        Statement::Assign { target, value, compound } => {
            // The target itself may be `out[i]` (legal write); its INDEX and
            // the value must not read outputs. Compound assigns read the
            // target too.
            if let Expr::ArrayAccess(n, idx) = target {
                if *compound && outputs.iter().any(|o| o == n) {
                    return Some(n.clone());
                }
                check_value(idx);
            } else {
                check_value(target);
            }
            check_value(value);
            hit
        }
        Statement::While { condition, body }
        | Statement::DoWhile { condition, body } => {
            check_value(condition);
            hit.or_else(|| body.iter().find_map(|st| output_read_back(st, outputs)))
        }
        Statement::For { count, body, .. } => {
            check_value(count);
            hit.or_else(|| body.iter().find_map(|st| output_read_back(st, outputs)))
        }
        Statement::If {
            condition,
            then_body,
            else_body,
            ..
        } => {
            check_value(condition);
            hit.or_else(|| {
                then_body
                    .iter()
                    .chain(else_body)
                    .find_map(|st| output_read_back(st, outputs))
            })
        }
        Statement::Switch { expr, cases, default } => {
            check_value(expr);
            hit.or_else(|| {
                cases
                    .iter()
                    .flat_map(|(_, sts)| sts.iter())
                    .chain(default)
                    .find_map(|st| output_read_back(st, outputs))
            })
        }
        Statement::ForC {
            init,
            condition,
            update,
            body,
        } => {
            check_value(condition);
            hit.or_else(|| output_read_back(init, outputs))
                .or_else(|| output_read_back(update, outputs))
                .or_else(|| body.iter().find_map(|st| output_read_back(st, outputs)))
        }
        Statement::Block { body } => body.iter().find_map(|st| output_read_back(st, outputs)),
        Statement::Expr(e)
        | Statement::VarDecl { init: Some(e), .. }
        | Statement::Return { value: Some(e) } => {
            check_value(e);
            hit
        }
        _ => None,
    }
}

/// Where one straight-line path through a statement list ends.
enum PathEnd {
    /// The path falls through, with this set of candidates definitely
    /// assigned whole on it.
    Fall(BTreeSet<String>),
    /// The path cannot fall through (`return` / `break` / `continue`), so it
    /// contributes nothing to the join at the merge point below it.
    Diverged,
}

/// Definite-assignment walker over the transition body (issue #252).
///
/// Records every candidate REFERENCED at a point where it is not yet
/// definitely assigned. "Referenced" is deliberately coarser than "read":
/// [`expr_var_names`] also yields the base name of `arr[i]` and `*p`, so a
/// fixed-size array written element-wise, an address-of escape, or a compound
/// `v += ...` all count — none of them assigns the variable WHOLE, and every
/// one of them makes the previous bar's value observable.
///
/// One reference form is invisible here and handled outside: `CIRCBUF_NEXT`
/// carries its two index locals in the macro's identity, not in an `Expr`, so
/// [`force_circ_index_state`] puts them back afterwards.
struct DefAssign<'a> {
    cand: &'a BTreeSet<String>,
    read_first: BTreeSet<String>,
}

impl DefAssign<'_> {
    /// Note every candidate `e` mentions that `assigned` does not cover.
    fn note_expr(&mut self, e: &Expr, assigned: &BTreeSet<String>) {
        let mut names = BTreeSet::new();
        expr_var_names(e, &mut names);
        self.note_names(names, assigned);
    }

    /// Same, for every expression anywhere in one statement (the catch-all
    /// used for statement forms this analysis does not model precisely).
    fn note_stmt(&mut self, s: &Statement, assigned: &BTreeSet<String>) {
        let mut names = BTreeSet::new();
        stmt_var_names(s, &mut names);
        self.note_names(names, assigned);
    }

    fn note_names(&mut self, names: BTreeSet<String>, assigned: &BTreeSet<String>) {
        for n in names {
            if self.cand.contains(&n) && !assigned.contains(&n) {
                self.read_first.insert(n);
            }
        }
    }

    /// Walk a statement list from `assigned`; returns where the path ends.
    fn stmts(&mut self, list: &[Statement], mut assigned: BTreeSet<String>) -> PathEnd {
        for (i, s) in list.iter().enumerate() {
            match self.stmt(s, assigned.clone()) {
                PathEnd::Fall(next) => assigned = next,
                PathEnd::Diverged => {
                    // Statements below a diverging one never execute. They
                    // are still EMITTED, so keep them conservative: a
                    // candidate mentioned only there stays carried rather
                    // than becoming a local the compiler sees unassigned.
                    for dead in &list[i + 1..] {
                        self.note_stmt(dead, &assigned);
                    }
                    return PathEnd::Diverged;
                }
            }
        }
        PathEnd::Fall(assigned)
    }

    #[allow(clippy::too_many_lines)]
    fn stmt(&mut self, s: &Statement, mut assigned: BTreeSet<String>) -> PathEnd {
        match s {
            // Trivia, and a bare declaration: neither references nor
            // assigns anything.
            Statement::Comment(_)
            | Statement::UnrollHint { .. }
            | Statement::VarDecl { init: None, .. } => PathEnd::Fall(assigned),

            // The only two forms that assign a candidate WHOLE.
            Statement::Assign {
                target: Expr::Var(v),
                value,
                compound: false,
            } => {
                self.note_expr(value, &assigned);
                if self.cand.contains(v) {
                    assigned.insert(v.clone());
                }
                PathEnd::Fall(assigned)
            }
            Statement::VarDecl {
                name,
                init: Some(value),
                ..
            } => {
                self.note_expr(value, &assigned);
                if self.cand.contains(name) {
                    assigned.insert(name.clone());
                }
                PathEnd::Fall(assigned)
            }
            Statement::If {
                condition,
                then_body,
                else_body,
                ..
            } => {
                self.note_expr(condition, &assigned);
                let t = self.stmts(then_body, assigned.clone());
                let e = self.stmts(else_body, assigned);
                join(t, e)
            }

            Statement::Switch {
                expr,
                cases,
                default,
            } => {
                self.note_expr(expr, &assigned);
                let mut acc = if default.is_empty() {
                    // No default arm: an unmatched subject falls straight
                    // through, assigning nothing.
                    PathEnd::Fall(assigned.clone())
                } else {
                    self.stmts(default, assigned.clone())
                };
                for (_, body) in cases {
                    let arm = self.stmts(body, assigned.clone());
                    acc = join(acc, arm);
                }
                acc
            }

            // Loops may run zero times, so nothing they assign is definite
            // below them: the body is walked only to collect its references,
            // and the path leaves the loop with the state it entered on.
            // Sound for `do`/`while` too, which is why they share this arm.
            Statement::While { condition, body } | Statement::DoWhile { condition, body } => {
                self.note_expr(condition, &assigned);
                let _ = self.stmts(body, assigned.clone());
                PathEnd::Fall(assigned)
            }
            Statement::For { var, count, body } => {
                // `for( var = count; var > 0; var-- )` — the init always runs.
                self.note_expr(count, &assigned);
                if self.cand.contains(var) {
                    assigned.insert(var.clone());
                }
                let _ = self.stmts(body, assigned.clone());
                PathEnd::Fall(assigned)
            }
            Statement::ForC {
                init,
                condition,
                update,
                body,
            } => {
                let after_init = match self.stmt(init, assigned) {
                    PathEnd::Fall(a) => a,
                    PathEnd::Diverged => return PathEnd::Diverged,
                };
                self.note_expr(condition, &after_init);
                let _ = self.stmts(body, after_init.clone());
                self.note_stmt(update, &after_init);
                PathEnd::Fall(after_init)
            }

            Statement::Block { body } => self.stmts(body, assigned),

            Statement::Return { value } => {
                if let Some(e) = value {
                    self.note_expr(e, &assigned);
                }
                PathEnd::Diverged
            }
            Statement::Break | Statement::Continue => PathEnd::Diverged,

            // Everything else — compound and indexed assignment, bare
            // expression statements (`x++`, void macro calls), CIRCBUF ops —
            // is treated as referencing every name it mentions.
            other => {
                self.note_stmt(other, &assigned);
                PathEnd::Fall(assigned)
            }
        }
    }
}

/// Merge two paths at the statement below them: definite only where both
/// agree, and a diverging path imposes nothing (it never reaches the merge).
fn join(a: PathEnd, b: PathEnd) -> PathEnd {
    match (a, b) {
        (PathEnd::Diverged, other) | (other, PathEnd::Diverged) => other,
        (PathEnd::Fall(x), PathEnd::Fall(y)) => {
            PathEnd::Fall(x.intersection(&y).cloned().collect())
        }
    }
}

/// Candidates that are pure step-local scratch: on EVERY path through one
/// transition, each is assigned whole (plain `v = expr`) before it is
/// referenced. Such a variable can never observe the previous bar's value,
/// so it is a local of the step function instead of a stream-handle field.
///
/// The predecessor looked only at the transition's straight-line PREFIX and
/// carried everything below the first branching statement — which in MFI is
/// statement one, a running sum's `-=`. Walking every path instead drops 200
/// fields / 1480 bytes across 54 functions (issue #252).
///
/// The complement is carried state, and everything not proved is carried:
/// the analysis is a sound under-approximation at each construct — a loop
/// body never establishes assignment below the loop, a switch without a
/// `default` arm falls through assigning nothing, and any reference form
/// other than a whole assignment counts as a read.
fn step_local_scratch(steady: &[Statement], candidates: &[String]) -> BTreeSet<String> {
    let cand: BTreeSet<String> = candidates.iter().cloned().collect();
    let mut da = DefAssign {
        cand: &cand,
        read_first: BTreeSet::new(),
    };
    let _ = da.stmts(steady, BTreeSet::new());
    cand.difference(&da.read_first).cloned().collect()
}

fn collect_decl_order(stmts: &[Statement], out: &mut Vec<String>) {
    for s in stmts {
        match s {
            Statement::VarDecl { name, .. } => {
                if !out.contains(name) {
                    out.push(name.clone());
                }
            }
            Statement::While { body, .. }
            | Statement::DoWhile { body, .. }
            | Statement::For { body, .. }
            | Statement::Block { body } => collect_decl_order(body, out),
            Statement::If {
                then_body,
                else_body,
                ..
            } => {
                collect_decl_order(then_body, out);
                collect_decl_order(else_body, out);
            }
            Statement::Switch { cases, default, .. } => {
                for (_, sts) in cases {
                    collect_decl_order(sts, out);
                }
                collect_decl_order(default, out);
            }
            Statement::ForC { init, body, .. } => {
                collect_decl_order(std::slice::from_ref(init), out);
                collect_decl_order(body, out);
            }
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Transition-IR construction (language-neutral)
// ---------------------------------------------------------------------------

/// How a rewritten variable is addressed by the target language.
pub trait NameMap {
    /// Whether a peek select holds a wrapped ring index in a temporary rather
    /// than naming it twice: an ahead-of-time compiler merges the two copies
    /// itself, and the hoist only moved its layout; a JIT keeps both.
    fn hoists_wrapped_slot(&self) -> bool {
        false
    }
    /// Whether a peek load `buf[S - i]` asks `i != 0`, not whether its index is
    /// the slot `S`: a compiler can take the first out of a loop over `i`, but
    /// V8 and C2 ran it slower.
    fn tests_slot_offset(&self) -> bool {
        false
    }
    /// A state-struct field (carried scalar, param, or lag slot).
    fn state(&self, name: &str) -> String;
    /// The scalar `update` parameter carrying `array`'s current bar.
    fn bar(&self, array: &str) -> String;
    /// The out-pointer for output array `name`.
    fn output(&self, name: &str) -> Expr;
    /// The ring buffer holding `array`'s window behind trailing var `var`.
    fn ring_buf(&self, var: &str, array: &str) -> String;
    /// The shared ring position for trailing var `var`.
    fn ring_pos(&self, var: &str) -> String;
    /// Runtime trailing lag of a back-offset ring (`back > 0` only).
    fn ring_lag(&self, var: &str) -> String;
    /// The shared ring capacity for trailing var `var`.
    fn ring_cap(&self, var: &str) -> String;
    /// The rescan-window buffer for counter `var` over `array`.
    fn win_buf(&self, var: &str, array: &str) -> String;
    /// The rescan-window write position for counter `var`.
    fn win_pos(&self, var: &str) -> String;
    /// The rescan-window capacity for counter `var`.
    fn win_cap(&self, var: &str) -> String;
    /// The captured CIRCBUF storage buffer named `storage`.
    fn circ_buf(&self, storage: &str) -> String;
    /// The extrema-automaton ring buffer for `array`.
    fn extrema_buf(&self, array: &str) -> String;
    /// The extrema-automaton ring mask: every backend's Open rounds the ring up
    /// to a power of two at or above the logical capacity and stores that size
    /// minus one here.
    fn extrema_mask(&self) -> String;
    /// Map an absolute bar index onto its extrema-ring slot.
    fn extrema_slot(&self, idx: Expr) -> Expr {
        Expr::BinOp(
            Box::new(idx),
            BinOp::BitwiseAnd,
            Box::new(Expr::Var(self.extrema_mask())),
        )
    }
    /// Set only when rendering a tape frame (#445): the history of one input is
    /// read from a tape the caller owns instead of from the handle's buffers.
    fn tape(&self) -> Option<TapeNames> {
        None
    }
    /// The wrap every ring and delay-line push in this backend takes.
    fn ring_wrap(&self) -> RingWrap {
        RingWrap::CompareReset
    }
    /// The handle's output count, which a [`periodic`] event tests.
    fn out_count(&self) -> String {
        self.state(periodic::OUT_COUNT)
    }
}

/// The names of a tape frame's extra parameters. The caller owns one power-of-two
/// tape of an input's recent bars; bar `b` sits at slot `b & mask`, `base` is the
/// current bar's slot plus the tape size (so `base - lag` never goes negative),
/// and a read at lag `L` is `buf[(base - L) & mask]`.
#[derive(Debug, Clone)]
pub struct TapeNames {
    pub input: String,
    pub buf: String,
    pub base: String,
    pub mask: String,
}

impl TapeNames {
    /// The spelling every backend uses; only the input varies.
    #[must_use]
    pub fn new(input: &str) -> Self {
        TapeNames {
            input: input.to_string(),
            buf: "tape".to_string(),
            base: "tapeBase".to_string(),
            mask: "tapeMask".to_string(),
        }
    }

    fn read(&self, lag: Expr) -> Expr {
        Expr::ArrayAccess(
            self.buf.clone(),
            Box::new(Expr::BinOp(
                Box::new(Expr::BinOp(
                    Box::new(Expr::Var(self.base.clone())),
                    BinOp::Sub,
                    Box::new(lag),
                )),
                BinOp::BitwiseAnd,
                Box::new(Expr::Var(self.mask.clone())),
            )),
        )
    }

    fn current_slot(&self) -> Expr {
        Expr::BinOp(
            Box::new(Expr::Var(self.base.clone())),
            BinOp::BitwiseAnd,
            Box::new(Expr::Var(self.mask.clone())),
        )
    }
}

/// The rings a tape replaces: every ring over `input`. [`check_tape_eligible`]
/// has confirmed each is a plain oldest-slot ring over that input alone, so its
/// one read is the bar `ringCap` behind the current one.
#[must_use]
pub fn tape_covered_rings<'m>(model: &'m StreamModel, input: &str) -> Vec<&'m RingSpec> {
    model
        .rings()
        .iter()
        .filter(|r| r.arrays.iter().any(|a| a == input))
        .collect()
}

/// The rescan windows a tape replaces: a read at offset `w` is the bar `w` behind
/// the current one.
#[must_use]
pub fn tape_covered_windows<'m>(model: &'m StreamModel, input: &str) -> Vec<&'m WindowSpec> {
    model
        .windows()
        .iter()
        .filter(|w| w.arrays.iter().any(|a| a == input))
        .collect()
}

/// Refuse a model whose history of `input` is not a set of pure lags of it.
///
/// # Errors
/// Names the construct: an extrema automaton, a ring or window mixing inputs, or
/// a ring with a back or forward offset. The tape frame renders none of them.
pub fn check_tape_eligible(model: &StreamModel, input: &str) -> Result<(), String> {
    let name = &model.func.name;
    if model.extrema().is_some() {
        return Err(format!("{name}: a tape frame cannot render the extrema automaton"));
    }
    for r in tape_covered_rings(model, input) {
        if r.arrays.len() != 1 || r.back != 0 || r.fwd != 0 {
            return Err(format!(
                "{name}: ring `{}` is not a plain oldest-slot ring over `{input}` alone",
                r.var
            ));
        }
    }
    for w in tape_covered_windows(model, input) {
        if w.arrays.len() != 1 {
            return Err(format!("{name}: window `{}` reads more than `{input}`", w.var));
        }
    }
    Ok(())
}

/// Drop the batch body's own identity branch from an Open transcription: the
/// open head short-circuits the very same condition before this region runs, so
/// the copy is unreachable there (and reads as a bug, since the return mapping
/// rewrites its `return SUCCESS` into `return BAD_PARAM`). The comment block
/// introducing the branch goes with it — kept, it would document code that is
/// no longer there. Only the comment IMMEDIATELY above it: that is the whole of
/// the attachment the IR carries, so an input comment that forward-references
/// the branch from further up has to be fixed in the input prose.
///
/// Panics unless exactly one statement matched, so both ways of getting this
/// wrong are loud: matching none silently reinstates the dead branch, matching
/// several silently deletes live code, and dead code is invisible to every value
/// gate. Carrying the index `detect_identity_path` already computes would not
/// help — the region handed here is a DERIVED list (`prologue ++ arm ++
/// epilogue`, and C's dual-mode path runs `drop_unused_decls` over it first), so
/// a position from the original body can address a different statement.
///
/// # Panics
/// If the body does not contain exactly one transcription of `identity`.
#[must_use]
pub fn strip_identity_branch(body: &[Statement], identity: Option<&IdentityPath>) -> Vec<Statement> {
    let Some(idp) = identity else {
        return body.to_vec();
    };
    let mut out: Vec<Statement> = Vec::with_capacity(body.len());
    let mut hits = 0_usize;
    for st in body {
        if matches!(st, Statement::If { condition, .. } if *condition == idp.condition) {
            hits += 1;
            if matches!(out.last(), Some(Statement::Comment(_))) {
                out.pop();
            }
            continue;
        }
        out.push(st.clone());
    }
    assert_eq!(
        hits, 1,
        "identity strip matched {hits} statements, expected exactly 1 (guard: {:?})",
        idp.condition
    );
    out
}

/// Everything the transition reads off the handle instead of as a local: the
/// loop-carried scalars plus every optional/private-extra parameter.
fn transition_state_names(model: &StreamModel) -> BTreeSet<String> {
    model
        .state
        .iter()
        .map(|(n, _)| n.clone())
        .chain(model.merged.iter().map(MergedState::field))
        .chain(model.func.optional_inputs.iter().map(|p| p.name.clone()))
        .chain(
            model
                .func
                .private_extra_params
                .iter()
                .map(|(n, _)| n.clone()),
        )
        .collect()
}

/// The step's identity short-circuit as one statement: `if( <guard, params read
/// off the handle> ) { <out = bar>...; return; }`. `None` when the batch body
/// has no identity path.
///
/// One check per FUNCTION, never per mode. [`analyze_dual_mode`] hands the same
/// path to both arms — a region-scoped model cannot see the shared prologue it
/// lives in — so the dual-mode step emits this ABOVE its mode predicate, the
/// way its Open head already does, and marks both arms
/// [`StreamModel::identity_hoisted`] so [`build_transition`] leaves it out of
/// the arm bodies.
#[must_use]
pub fn identity_step_branch(model: &StreamModel, names: &dyn NameMap) -> Option<Statement> {
    identity_branch(model, names, true)
}

/// The identity short-circuit for a PEEK frame: the same arm without the value
/// retain. Peek commits nothing, so it must not write `cur_` — C would write a
/// discarded scratch and Rust would not compile, and both are the same rule.
pub fn identity_peek_branch(model: &StreamModel, names: &dyn NameMap) -> Option<Statement> {
    identity_branch(model, names, false)
}

fn identity_branch(model: &StreamModel, names: &dyn NameMap, retain: bool) -> Option<Statement> {
    let idp = model.identity.as_ref()?;
    let state_names = transition_state_names(model);
    let condition = rewrite_expr(&idp.condition, &|e| match e {
        Expr::Var(n) if state_names.contains(&n) => Expr::Var(names.state(&n)),
        other => other,
    });
    let mut then_body: Vec<Statement> = idp
        .pairs
        .iter()
        .map(|(out, inp)| Statement::Assign {
            target: names.output(out),
            value: Expr::Var(names.bar(inp)),
            compound: false,
        })
        .collect();
    // Retain here too: this arm returns before the transition's own tail, and a
    // handle that skipped the retain would disagree with one opened directly at
    // the same bar — which is exactly what the state-equivalence gate compares.
    for (out, _) in &idp.pairs {
        let target = Expr::Var(names.state(&format!("cur_{out}")));
        let value = names.output(out);
        if retain && target != value {
            then_body.push(Statement::Assign {
                target,
                value,
                compound: false,
            });
        }
    }
    then_body.push(Statement::Return { value: None });
    Some(Statement::If {
        condition,
        then_body,
        else_body: vec![],
        cond_comments: vec![],
    })
}

/// Gives the newest value of a two-bars-back recurrence, which the step ends by
/// writing to an output, that output's retained field: a second field for it
/// costs every step a store, and on a CPU that pairs the two stores a wait on
/// the next step's load.
///
/// The two hold one value between steps only if nothing moves the local after
/// the last output is written, in Open as in the step. Keep out a local the
/// step computes with: its new name can move a fused multiply-add or lose a
/// select rule, and the stream then leaves its batch by a last digit.
fn merge_output_state(model: &mut StreamModel) {
    if model.extrema().is_some() || !model.out_feedback.is_empty() || !model.periodic.is_empty() {
        return;
    }
    let candidate = model.func.outputs.iter().find_map(|o| {
        let local = output_local(&model.steady_stmts, &o.name)?;
        let real = |v: &str| model.state.iter().any(|(n, t)| n == v && *t == VarType::Real);
        let shifted = only_moved_into(&model.steady_stmts, &local).is_some_and(|to| to.iter().any(|v| real(v)));
        (o.param_type == ParamType::Real && real(&local) && shifted && open_ends_on(model.body, &o.name, &local))
            .then(|| MergedState { local, output: o.name.clone() })
    });
    let Some(m) = candidate else { return };
    let field = m.field();
    model.steady_stmts = rewrite_stmts(
        &model.steady_stmts,
        &|e| match e {
            Expr::Var(n) if n == m.local => Expr::Var(field.clone()),
            other => other,
        },
        &Some,
    );
    model.state.retain(|(n, _)| *n != m.local);
    model.merged = Some(m);
}

/// The local whose value `stmts` leaves in `out`: `out` is written once, at the
/// top level, from a bare local nothing writes afterwards.
fn output_local(stmts: &[Statement], out: &str) -> Option<String> {
    let at = stmts.iter().position(|s| writes_array(std::slice::from_ref(s), out))?;
    let Statement::Assign { value: Expr::Var(local), compound: false, .. } = &stmts[at] else { return None };
    let after = &stmts[at + 1..];
    (!writes_array(after, out) && !assigned_in(after).contains(local)).then(|| local.clone())
}

/// The locals `stmts` copy `local` into, or `None` where they read it any other
/// way than as the whole right-hand side of a store.
fn only_moved_into(stmts: &[Statement], local: &str) -> Option<Vec<String>> {
    let is_local = |e: &Expr| matches!(e, Expr::Var(n) if n == local);
    let (mut to, mut reads, mut moves) = (Vec::new(), 0usize, 0usize);
    for s in stmts {
        walk_stmt_exprs_deep(s, &mut |e| reads += usize::from(is_local(e)));
    }
    for_each_stmt(stmts, &mut |s| {
        if let Statement::Assign { target, value, compound: false } = s {
            // A target is walked as a read above.
            moves += usize::from(is_local(value)) + usize::from(is_local(target));
            if let (Expr::Var(n), true) = (target, is_local(value)) {
                to.push(n.clone());
            }
        }
    });
    (reads == moves).then_some(to)
}

/// Whether Open leaves `local` equal to the last value of `out` when its steady
/// loop runs no bar: what `out` was last given ahead of the loop is `local`,
/// and nothing past that write but the loop itself moves `local`.
fn open_ends_on(body: &[Statement], out: &str, local: &str) -> bool {
    let Some(cut) = steady_loop_index(body) else { return false };
    let from = match body[..cut].iter().rposition(|s| !periodic::is_exit_arm(s) && writes_array(std::slice::from_ref(s), out)) {
        Some(i) => {
            if !matches!(&body[i], Statement::Assign { value: Expr::Var(v), compound: false, .. } if v == local) {
                return false;
            }
            i + 1
        }
        None => cut,
    };
    !assigned_in(&body[from..cut]).contains(local) && !assigned_in(&body[cut + 1..]).contains(local) && !writes_array(&body[cut + 1..], out)
}

fn writes_array(stmts: &[Statement], array: &str) -> bool {
    let mut hit = false;
    for_each_stmt(stmts, &mut |s| {
        own_writes(s, &mut |t| hit |= matches!(t, Expr::ArrayAccess(n, _) if n == array));
    });
    hit
}

/// Under the extrema automaton, a read of the cursor's own slot reads the bar
/// the prologue stored there, until the body moves the cursor: it becomes that
/// bar's scalar. Through the ring it waits on the store, and in C it reloads
/// after any `double` store in between, which may alias the slot.
fn forward_current_bar(stmts: Vec<Statement>, model: &StreamModel, names: &dyn NameMap) -> Vec<Statement> {
    let Some(ex) = model.extrema() else { return stmts };
    let cursor = names.state(&model.cursor);
    let slot = names.extrema_slot(Expr::Var(cursor.clone()));
    let reads: Vec<(Expr, Expr)> = ex
        .arrays
        .iter()
        .map(|a| (Expr::ArrayAccess(names.extrema_buf(a), Box::new(slot.clone())), Expr::Var(names.bar(a))))
        .collect();
    let forward = |e: Expr| reads.iter().find(|(r, _)| exprs_equal(r, &e)).map_or(e, |(_, bar)| bar.clone());
    let mut live = true;
    let mut out = Vec::with_capacity(stmts.len());
    for st in stmts {
        live = live && !assigned_in(std::slice::from_ref(&st)).contains(&cursor);
        if live {
            out.extend(rewrite_stmts(std::slice::from_ref(&st), &forward, &Some));
        } else {
            out.push(st);
        }
    }
    out
}

/// Build the transition statements: the steady-loop body with
/// - `in[cursor]`            -> the bar parameter,
/// - `in[cursor-k]`          -> the lag state field,
/// - carried locals & params -> state fields,
/// - `out[idx] = e`          -> the mapped output target,
/// - cursor/counter/out-index bookkeeping deleted,
/// - lag-shift assignments appended (deepest first).
///
/// Returns an error if a dropped variable survives the rewrite (a bookkeeping
/// statement the deleter did not recognize).
#[allow(clippy::too_many_lines)]
pub fn build_transition(model: &StreamModel, names: &dyn NameMap) -> Result<Vec<Statement>, String> {
    let dropped = model.dropped_vars();
    let state_names = transition_state_names(model);
    let tape = names.tape();
    if let Some(t) = &tape {
        check_tape_eligible(model, &t.input)?;
    }

    let rewritten = rewrite_stmts(
        &model.steady_stmts,
        &|e| rewrite_expr_for_transition(e, model, names, &state_names, tape.as_ref()),
        &|s| {
            // In-loop VarDecls: the flattened step declares all temps at the
            // top, so re-declaring here would shadow (and mid-body decls are
            // not C89). Keep the initializer as an assignment.
            let s = match s {
                Statement::VarDecl {
                    name,
                    init: Some(init),
                    ..
                } => Statement::Assign {
                    target: Expr::Var(name),
                    value: init,
                    compound: false,
                },
                Statement::VarDecl { init: None, .. } => return None,
                other => other,
            };
            drop_bookkeeping(s, &dropped, model, names)
        },
    );

    // param==1 identity short-circuit, mirroring the batch's explicit path
    // (bit-exact: both sides copy the input). Skipped when the enclosing
    // surface emits it above this model — see [`StreamModel::identity_hoisted`].
    // A tape frame's caller is a dispatch that owns the identity path.
    let identity_branch = if model.identity_hoisted || tape.is_some() {
        None
    } else {
        identity_step_branch(model, names)
    };

    // Safety: no dropped variable may survive.
    let mut leaked = BTreeSet::new();
    for s in &rewritten {
        stmt_var_names(s, &mut leaked);
    }
    for v in &dropped {
        if leaked.contains(v) {
            return Err(format!(
                "{}: index variable `{v}` leaks into the transition body",
                model.func.name
            ));
        }
    }

    let mut out = forward_current_bar(rewritten, model, names);
    if let Some(m) = &model.merged {
        // Where the output is the field itself, the step already stored it.
        let (field, sink) = (Expr::Var(names.state(&m.field())), names.output(&m.output));
        out.retain(|s| !matches!(s, Statement::Assign { target, value, .. } if *target == sink && *value == field && field == sink));
    }
    insert_transition_prologue(&mut out, model, names, identity_branch, tape.as_ref());
    // Previous-output feedback: refresh lastOut_* AFTER the body computed
    // this bar's output (reads of out[idx-1] were rewritten to the state
    // field, which still held the prior bar's value during the body).
    for name in &model.out_feedback {
        out.push(Statement::Assign {
            target: Expr::Var(names.state(&format!("lastOut_{name}"))),
            value: names.output(name),
            compound: false,
        });
    }
    // Retain this bar's output(s) for the value accessor. Emitted only where
    // the body did not already write the field: Java and C# map an output
    // straight onto `cur_<name>`, so for them source and target are the same
    // expression and the store would be `x = x`. C and Rust write the output
    // elsewhere, so they pay one store per output per bar — which is what
    // buys a handle that can be asked its current value after a fork.
    for name in &model.outputs {
        // `model.outputs` carries the producer's intermediates too (STOCH's
        // `tempBuffer` feeds a sub-stream and is never handed to a caller).
        // Only a real output of the function has a `cur_` field to retain into.
        if !model.func.outputs.iter().any(|o| &o.name == name) {
            continue;
        }
        let target = Expr::Var(names.state(&format!("cur_{name}")));
        let sink = names.output(name);
        if target == sink || model.merged.as_ref().is_some_and(|m| m.output == *name) {
            continue;
        }
        out.push(Statement::Assign {
            target,
            value: sink,
            compound: false,
        });
    }
    // Lag shifts, deepest slot first, then the new bar into lag1.
    for lag in &model.lags {
        for k in (2..=lag.depth).rev() {
            out.push(Statement::Assign {
                target: Expr::Var(names.state(&StreamModel::lag_field(&lag.array, k))),
                value: Expr::Var(names.state(&StreamModel::lag_field(&lag.array, k - 1))),
                compound: false,
            });
        }
        out.push(Statement::Assign {
            target: Expr::Var(names.state(&StreamModel::lag_field(&lag.array, 1))),
            value: Expr::Var(names.bar(&lag.array)),
            compound: false,
        });
    }
    // Ring pushes: newest bar replaces the oldest slot, then the shared
    // position advances and wraps, never by a modulo. Order preserved vs the
    // batch reads above: reads happened on the OLD slot contents.
    let taped = |arrays: &[String]| tape.as_ref().is_some_and(|t| arrays.contains(&t.input));
    for ring in model.rings() {
        if !taped(&ring.arrays) {
            push_ring_advance(&mut out, ring, names);
        }
    }
    // Rescan windows: the current bar was written at `pos` before the body;
    // advance the position for the next update.
    for win in model.windows() {
        if !taped(&win.arrays) {
            push_window_advance(&mut out, win, names);
        }
    }
    // Cursor-parity flip: this bar's `cursor % 2` was consumed by the branch
    // predicate; advance to the next bar's parity.
    if let Some(ps) = &model.parity {
        push_parity_flip(&mut out, ps, names);
    }
    Ok(out)
}

/// `parity = 1 - parity;` — advance the carried parity to the next bar (toggles
/// {0,1}) after the branch predicate has consumed this bar's value.
fn push_parity_flip(out: &mut Vec<Statement>, parity: &ParitySpec, names: &dyn NameMap) {
    let field = names.state(&parity.field);
    out.push(Statement::Assign {
        target: Expr::Var(field.clone()),
        value: Expr::BinOp(
            Box::new(Expr::IntLiteral(1)),
            BinOp::Sub,
            Box::new(Expr::Var(field)),
        ),
        compound: false,
    });
}

/// `win[pos] = bar;`, or `win[pos + cap]` where each bar is stored twice — the
/// current bar enters the window before the body.
fn window_prewrite(win: &WindowSpec, arr: &str, names: &dyn NameMap) -> Statement {
    Statement::Assign {
        target: Expr::ArrayAccess(names.win_buf(&win.var, arr), Box::new(window_top(win, names))),
        value: Expr::Var(names.bar(arr)),
        compound: false,
    }
}

/// The slot holding the current bar while the body runs.
fn window_top(win: &WindowSpec, names: &dyn NameMap) -> Expr {
    if !win.twice {
        return Expr::Var(names.win_pos(&win.var));
    }
    Expr::BinOp(Box::new(Expr::Var(names.win_pos(&win.var))), BinOp::Add, Box::new(Expr::Var(names.win_cap(&win.var))))
}

/// Advance a window's write position (wrap at capacity). A bar's second store
/// stays after every read, or a peek has to carry it.
fn push_window_advance(out: &mut Vec<Statement>, win: &WindowSpec, names: &dyn NameMap) {
    for arr in win.arrays.iter().filter(|_| win.twice) {
        out.push(Statement::Assign {
            target: Expr::ArrayAccess(names.win_buf(&win.var, arr), Box::new(Expr::Var(names.win_pos(&win.var)))),
            value: Expr::Var(names.bar(arr)),
            compound: false,
        });
    }
    out.push(Statement::Assign {
        target: Expr::Var(names.win_pos(&win.var)),
        value: Expr::BinOp(
            Box::new(Expr::Var(names.win_pos(&win.var))),
            BinOp::Add,
            Box::new(Expr::IntLiteral(1)),
        ),
        compound: false,
    });
    out.push(Statement::If {
        condition: Expr::BinOp(
            Box::new(Expr::Var(names.win_pos(&win.var))),
            BinOp::GreaterEq,
            Box::new(Expr::Var(names.win_cap(&win.var))),
        ),
        then_body: vec![Statement::Assign {
            target: Expr::Var(names.win_pos(&win.var)),
            value: Expr::IntLiteral(0),
            compound: false,
        }],
        else_body: vec![],
        cond_comments: vec![],
    });
}

/// Prepend the transition prologue (in reverse insertion order): identity
/// short-circuit, ring cap-0 guards, window pre-writes, and the extrema
/// automaton's absolute-slot bar store (the body's own tail increments
/// advanced the cursor state after the previous bar, so it already holds
/// this bar's index).
fn insert_transition_prologue(
    out: &mut Vec<Statement>,
    model: &StreamModel,
    names: &dyn NameMap,
    identity_branch: Option<Statement>,
    tape: Option<&TapeNames>,
) {
    let taped = |arrays: &[String]| tape.is_some_and(|t| arrays.contains(&t.input));
    if let Some(ex) = model.extrema() {
        for arr in ex.arrays.iter().rev() {
            out.insert(
                0,
                Statement::Assign {
                    target: Expr::ArrayAccess(
                        names.extrema_buf(arr),
                        Box::new(names.extrema_slot(Expr::Var(names.state(&model.cursor)))),
                    ),
                    value: Expr::Var(names.bar(arr)),
                    compound: false,
                },
            );
        }
    }
    for win in model.windows().iter().rev() {
        if taped(&win.arrays) {
            continue;
        }
        for arr in win.arrays.iter().rev() {
            out.insert(0, window_prewrite(win, arr, names));
        }
    }
    for ring in model.rings().iter().rev() {
        if taped(&ring.arrays) {
            continue;
        }
        if ring.back > 0 {
            // Absolute-mod layout: slot `pos` (== bar index % cap) holds the
            // current bar so the runtime-lag-0 case reads it through the
            // same formula. cap = lag + back + 1, so this slot never
            // collides with any `in[var - K]` read.
            for arr in ring.arrays.iter().rev() {
                out.insert(
                    0,
                    Statement::Assign {
                        target: Expr::ArrayAccess(
                            names.ring_buf(&ring.var, arr),
                            Box::new(Expr::Var(names.ring_pos(&ring.var))),
                        ),
                        value: match &ring.derived {
                            Some(dr) => derived_bar_value(dr, names),
                            None => Expr::Var(names.bar(arr)),
                        },
                        compound: false,
                    },
                );
            }
        } else if !ring.lag_ge1 {
            out.insert(0, ring_cap0_guard(ring, names));
        }
    }
    if let Some(b) = identity_branch {
        out.insert(0, b);
    }
}

/// The state field name synthesized by [`carry_cursor_parity`] to hold
/// `cursor % 2`. Reserved: the parity carry only fires when a steady loop
/// branches on `cursor % 2`, so this name never coexists with a same-named
/// local (no library source declares one).
const PARITY_FIELD: &str = "streamParity";

/// STEADY-LOOP NORMALIZATION (general; sits beside [`hoist_ternary_indices`]
/// and [`reindex_cursor_windows`], applied to every steady body): strip a
/// warm-up OUTPUT GATE `if (cursor >= startIdx) { <output writes> }` by splicing
/// its then-body to the loop top level.
///
/// A batch loop that walks from before `startIdx` guards its output write so
/// warm-up bars emit nothing. A stream never sees warm-up in the transition:
/// open's full-batch replay consumes it (open transcribes the ORIGINAL body
/// over [`StreamModel::body`], gate intact), and every update processes exactly
/// one bar at index `>= startIdx`. So the transition writes UNCONDITIONALLY;
/// promoting the guarded block removes `startIdx` from the steady loop (which
/// `classify_locals` otherwise rejects) and the cursor reference in the gate.
///
/// Keyed purely on the structural shape `cursor >= startIdx` with an empty
/// `else`, so any non-matching steady body passes through byte-identically
/// (regen-safe). RECURSES into nested bodies and fires on every match: the gate
/// can sit at the loop top level (HT_DCPERIOD) or inside another branch — e.g.
/// HT_PHASOR writes its two outputs under a gate INSIDE each odd/even arm.
fn strip_cursor_output_gate(stmts: Vec<Statement>, cursor: &str) -> Vec<Statement> {
    let mut out: Vec<Statement> = Vec::with_capacity(stmts.len());
    for st in stmts {
        // Descend first so a gate nested in this statement's own bodies is
        // stripped before we test the statement itself.
        let st = strip_gate_in_children(st, cursor);
        if let Statement::If {
            condition: Expr::BinOp(ref l, BinOp::GreaterEq, ref r),
            ref then_body,
            ref else_body,
            ..
        } = st
        {
            if else_body.is_empty()
                && matches!(l.as_ref(), Expr::Var(v) if v == cursor)
                && matches!(r.as_ref(), Expr::Var(v) if v == "startIdx")
            {
                out.extend(then_body.iter().cloned());
                continue;
            }
        }
        out.push(st);
    }
    out
}

/// Apply [`strip_cursor_output_gate`] to every nested statement body of `st`
/// (branch arms, loop bodies, switch cases), leaving the statement's own shape
/// intact. Statements without nested bodies pass through unchanged.
fn strip_gate_in_children(st: Statement, cursor: &str) -> Statement {
    let strip = |b: Vec<Statement>| strip_cursor_output_gate(b, cursor);
    match st {
        Statement::If {
            condition,
            then_body,
            else_body,
            cond_comments,
        } => Statement::If {
            condition,
            then_body: strip(then_body),
            else_body: strip(else_body),
            cond_comments,
        },
        Statement::While { condition, body } => Statement::While {
            condition,
            body: strip(body),
        },
        Statement::DoWhile { condition, body } => Statement::DoWhile {
            condition,
            body: strip(body),
        },
        Statement::For { var, count, body } => Statement::For {
            var,
            count,
            body: strip(body),
        },
        Statement::ForC {
            init,
            condition,
            update,
            body,
        } => Statement::ForC {
            init,
            condition,
            update,
            body: strip(body),
        },
        Statement::Block { body } => Statement::Block { body: strip(body) },
        Statement::Switch {
            expr,
            cases,
            default,
        } => Statement::Switch {
            expr,
            cases: cases.into_iter().map(|(l, b)| (l, strip(b))).collect(),
            default: strip(default),
        },
        other => other,
    }
}

/// STEADY-LOOP NORMALIZATION (general; see [`strip_cursor_output_gate`]): carry
/// a `cursor % 2` (odd/even absolute-bar-index) branch as state.
///
/// A stream cannot reconstruct the absolute bar index, so a steady loop that
/// branches on `cursor % 2` cannot be transcribed verbatim. This rewrites the
/// `cursor % 2` sub-expression to read a carried `int` field ([`PARITY_FIELD`])
/// and returns a [`ParitySpec`] telling the emitter to SEED it in open
/// (`historyLen % 2`, the next bar's parity, established by open's real-batch
/// replay) and FLIP it (`1 - parity`) each update. Returns `None` when the body
/// has no `cursor % 2` — a byte-identical no-op for every other function.
///
/// Keyed on shape via [`is_cursor_parity`] (the modulus's LEFT operand must be
/// the cursor), which distinguishes `cursor % 2` from a param modulus like
/// TRIMA's `optInTimePeriod % 2` — the latter is never rewritten.
fn carry_cursor_parity(
    stmts: Vec<Statement>,
    cursor: &str,
) -> (Vec<Statement>, Option<ParitySpec>) {
    let mut found = false;
    for s in &stmts {
        walk_stmt_exprs(s, &mut |e| {
            walk_expr(e, &mut |x| {
                if is_cursor_parity(x, cursor) {
                    found = true;
                }
            });
        });
    }
    if !found {
        return (stmts, None);
    }
    let fe = |e: Expr| -> Expr {
        if is_cursor_parity(&e, cursor) {
            Expr::Var(PARITY_FIELD.to_string())
        } else {
            e
        }
    };
    let rewritten = rewrite_stmts(&stmts, &fe, &Some);
    (
        rewritten,
        Some(ParitySpec {
            field: PARITY_FIELD.to_string(),
        }),
    )
}

/// `cursor % 2` — a steady loop's odd/even absolute-bar-index parity test. The
/// LEFT operand must be the cursor (excludes a param modulus like `period % 2`).
fn is_cursor_parity(e: &Expr, cursor: &str) -> bool {
    matches!(
        e,
        Expr::BinOp(l, BinOp::Mod, r)
            if matches!(l.as_ref(), Expr::Var(v) if v == cursor)
                && matches!(r.as_ref(), Expr::IntLiteral(2))
    )
}

/// Rewrite `arr[cond ? a : b]` to `cond ? arr[a] : arr[b]` bottom-up,
/// wherever all three sub-expressions are side-effect-free.
fn hoist_ternary_indices(stmts: &[Statement]) -> Vec<Statement> {
    let fe = |e: Expr| -> Expr {
        match e {
            Expr::ArrayAccess(n, idx) => match *idx {
                Expr::Ternary(c, a, b)
                    if expr_is_pure(&c) && expr_is_pure(&a) && expr_is_pure(&b) =>
                {
                    Expr::Ternary(
                        c,
                        Box::new(Expr::ArrayAccess(n.clone(), a)),
                        Box::new(Expr::ArrayAccess(n, b)),
                    )
                }
                other => Expr::ArrayAccess(n, Box::new(other)),
            },
            other => other,
        }
    };
    rewrite_stmts(stmts, &fe, &Some)
}

/// Rewrite `for (i = cursor - E; i <= cursor; i++) BODY` into
/// `for (i = E; i >= 0; i--) BODY[i := cursor - i]`. Iteration order over
/// bars is reversed relative to batch, so this applies ONLY when the body
/// is order-independent for FP purposes — conservatively: never. Instead
/// the counter keeps ascending bar order by iterating the OFFSET downward:
/// offset w runs E..0, so `cursor - w` still visits bars oldest-first and
/// the FP accumulation order is untouched. `i < cursor` stops the offset at 1.
fn reindex_cursor_windows(stmts: &[Statement], cursor: &str) -> Vec<Statement> {
    stmts
        .iter()
        .map(|st| reindex_one(st, cursor))
        .collect()
}

/// Match `for (i = cursor - E; i <= cursor; i++)` or `i < cursor`, and return
/// `(i, E, lowest offset)`.
fn match_cursor_anchored_loop(
    init: &Statement,
    condition: &Expr,
    update: &Statement,
    cursor: &str,
) -> Option<(String, Expr, i64)> {
    match (init, condition) {
        (
            Statement::Assign {
                target: Expr::Var(iv),
                value: Expr::BinOp(l, BinOp::Sub, e),
                ..
            },
            Expr::BinOp(cl, op @ (BinOp::LessEq | BinOp::Less), cr),
        ) => {
            let floor = i64::from(*op == BinOp::Less);
            let init_from_cursor = matches!(l.as_ref(), Expr::Var(v) if v == cursor);
            let cond_i_le_cursor = matches!(cl.as_ref(), Expr::Var(v) if v == iv)
                && matches!(cr.as_ref(), Expr::Var(v) if v == cursor);
            let inc = match update {
                Statement::Expr(Expr::PostIncrement(b) | Expr::PreIncrement(b)) => {
                    matches!(b.as_ref(), Expr::Var(v) if v == iv)
                }
                // `i++` also parses as the compound `i = i + 1`.
                Statement::Assign {
                    target: Expr::Var(tv),
                    value: Expr::BinOp(al, BinOp::Add, ar),
                    ..
                } => {
                    tv == iv
                        && matches!(al.as_ref(), Expr::Var(v) if v == iv)
                        && matches!(ar.as_ref(), Expr::IntLiteral(1))
                }
                _ => false,
            };
            if init_from_cursor && cond_i_le_cursor && inc && expr_is_pure(e) {
                Some((iv.clone(), (**e).clone(), floor))
            } else {
                None
            }
        }
        _ => None,
    }
}

fn reindex_one(st: &Statement, cursor: &str) -> Statement {
    if let Statement::ForC {
        init,
        condition,
        update,
        body,
    } = st
    {
        if let Some((iv, bound, floor)) = match_cursor_anchored_loop(init, condition, update, cursor) {
            // Substitute i := cursor - i in the body (bars still visit
            // oldest-first: offset counts E down to the floor).
            let cur = cursor.to_string();
            let iv2 = iv.clone();
            let fe = move |e: Expr| -> Expr {
                match e {
                    Expr::Var(v) if v == iv2 => Expr::BinOp(
                        Box::new(Expr::Var(cur.clone())),
                        BinOp::Sub,
                        Box::new(Expr::Var(iv2.clone())),
                    ),
                    other => other,
                }
            };
            let new_body = rewrite_stmts(body, &fe, &Some);
            return Statement::ForC {
                init: Box::new(Statement::Assign {
                    target: Expr::Var(iv.clone()),
                    value: bound,
                    compound: false,
                }),
                condition: Expr::BinOp(
                    Box::new(Expr::Var(iv.clone())),
                    BinOp::GreaterEq,
                    Box::new(Expr::IntLiteral(floor)),
                ),
                // The canonical IR form for `i--` (the parser's own shape;
                // Statement::Expr(PostDecrement) renders empty in C).
                update: Box::new(Statement::Assign {
                    target: Expr::Var(iv.clone()),
                    value: Expr::BinOp(
                        Box::new(Expr::Var(iv)),
                        BinOp::Sub,
                        Box::new(Expr::IntLiteral(1)),
                    ),
                    compound: true,
                }),
                body: new_body,
            };
        }
    }
    // Recurse into compound statements.
    match st {
        Statement::While { condition, body } => Statement::While {
            condition: condition.clone(),
            body: reindex_cursor_windows(body, cursor),
        },
        Statement::DoWhile { condition, body } => Statement::DoWhile {
            condition: condition.clone(),
            body: reindex_cursor_windows(body, cursor),
        },
        Statement::If {
            condition,
            then_body,
            else_body,
            cond_comments,
        } => Statement::If {
            condition: condition.clone(),
            then_body: reindex_cursor_windows(then_body, cursor),
            else_body: reindex_cursor_windows(else_body, cursor),
            cond_comments: cond_comments.clone(),
        },
        Statement::Block { body } => Statement::Block {
            body: reindex_cursor_windows(body, cursor),
        },
        other => other.clone(),
    }
}

/// True when evaluating the expression has no side effects.
fn expr_is_pure(e: &Expr) -> bool {
    match e {
        Expr::PostIncrement(_)
        | Expr::PostDecrement(_)
        | Expr::PreIncrement(_)
        | Expr::PreDecrement(_) => false,
        Expr::FuncCall(n, args) => !is_stateful_call(n) && args.iter().all(expr_is_pure),
        Expr::ArrayAccess(_, i)
        | Expr::Cast(_, i)
        | Expr::Not(i)
        | Expr::BitwiseNot(i)
        | Expr::Neg(i)
        | Expr::AddressOf(i) => expr_is_pure(i),
        Expr::BinOp(l, _, r) => expr_is_pure(l) && expr_is_pure(r),
        Expr::Ternary(c, a, b) => expr_is_pure(c) && expr_is_pure(a) && expr_is_pure(b),
        Expr::Literal(_) | Expr::IntLiteral(_) | Expr::Var(_) | Expr::PointerDeref(_) => true,
    }
}

/// Read `in[var - k]` from an absolute-mod ring: `ring[(pos + cap - lag - k) % cap]`.
/// `pos` is the current bar's slot (bar index % cap), `lag` the runtime
/// distance cursor-var, and `lag + k < cap` by construction, so the single
/// mod suffices and the slot never collides with the current bar's.
fn ring_offset_read(
    ring: &RingSpec,
    array: &str,
    k: Option<i64>,
    var_off: Option<Expr>,
    names: &dyn NameMap,
) -> Expr {
    let mut idx = Expr::BinOp(
        Box::new(Expr::BinOp(
            Box::new(Expr::Var(names.ring_pos(&ring.var))),
            BinOp::Add,
            Box::new(Expr::Var(names.ring_cap(&ring.var))),
        )),
        BinOp::Sub,
        Box::new(Expr::Var(names.ring_lag(&ring.var))),
    );
    match k {
        Some(k) if k > 0 => {
            idx = Expr::BinOp(Box::new(idx), BinOp::Sub, Box::new(Expr::IntLiteral(k)));
        }
        Some(k) if k < 0 => {
            // Forward read in[var + |k|]; runtime lag >= fwd keeps the slot
            // behind the current bar.
            idx = Expr::BinOp(Box::new(idx), BinOp::Add, Box::new(Expr::IntLiteral(-k)));
        }
        _ => {}
    }
    if let Some(off) = var_off {
        idx = Expr::BinOp(Box::new(idx), BinOp::Sub, Box::new(off));
    }
    Expr::ArrayAccess(
        names.ring_buf(&ring.var, array),
        Box::new(Expr::BinOp(
            Box::new(idx),
            BinOp::Mod,
            Box::new(Expr::Var(names.ring_cap(&ring.var))),
        )),
    )
}

/// Read a ring at `cursor - off`: `ring[(pos + cap - off) % cap]`.
///
/// Unlike [`ring_offset_read`] there is no runtime-lag term, because this
/// resolves a RESCAN-WINDOW offset (#229) rather than a trailing one. In a
/// `back > 0` ring slot `pos` holds the CURRENT bar, stored by the transition
/// prologue, and `off` is in `[0, winCap - 1]` with `winCap <= cap`. In a
/// `back == 0` ring `pos` holds the bar `cap` behind, and `off` is in
/// `[1, cap]`. Either way `pos + cap - off` is in `[0, 2*cap)` and one
/// conditional subtract is the exact modulo.
fn ring_cursor_read(ring: &RingSpec, array: &str, off: Expr, names: &dyn NameMap) -> Expr {
    let cap = Expr::Var(names.ring_cap(&ring.var));
    let x = Expr::BinOp(
        Box::new(Expr::BinOp(
            Box::new(Expr::Var(names.ring_pos(&ring.var))),
            BinOp::Add,
            Box::new(cap.clone()),
        )),
        BinOp::Sub,
        Box::new(off),
    );
    let idx = wrap_sum(x, cap);
    Expr::ArrayAccess(names.ring_buf(&ring.var, array), Box::new(idx))
}

/// Read column `array` of rescan window `w0` at offset `w0` bars back --
/// with the current bar's slot written before the transition body.
///
/// `win[(pos + cap - w0) % cap]`: `w0` is in `[0, cap-1]`, so `pos + cap - w0`
/// is in `[1, 2*cap)` and one conditional subtract is the modulo. A window
/// stored `twice` needs none.
///
/// Bottom-up rewriting may already have state-mapped the offset var, so the
/// window is resolved by either spelling.
fn window_buf_read(
    model: &StreamModel,
    array: &str,
    w0: &str,
    names: &dyn NameMap,
) -> Option<Expr> {
    let win = model
        .windows()
        .iter()
        .find(|win| win.var == w0 || names.state(&win.var) == w0)?;
    let cap = || Expr::Var(names.win_cap(&win.var));
    let x = Expr::BinOp(
        Box::new(Expr::BinOp(Box::new(Expr::Var(names.win_pos(&win.var))), BinOp::Add, Box::new(cap()))),
        BinOp::Sub,
        Box::new(Expr::Var(w0.to_string())),
    );
    let idx = if win.twice { x } else { wrap_sum(x, cap()) };
    Some(Expr::ArrayAccess(
        names.win_buf(&win.var, array),
        Box::new(idx),
    ))
}

/// The ring serving rescan window `w0`'s column `array`, if any. The offset var
/// may already be state-mapped, as in [`window_buf_read`].
fn served_window_ring<'a>(
    model: &'a StreamModel,
    w0: &str,
    array: &str,
    names: &dyn NameMap,
) -> Option<&'a RingSpec> {
    model.rings().iter().find(|r| {
        r.arrays.iter().any(|a| a == array)
            && r.served.iter().any(|w| w.var == w0 || names.state(&w.var) == w0)
    })
}

/// The ring a folded window read (#229) names, if any.
fn window_slot_ring<'a>(model: &'a StreamModel, name: &str) -> Option<&'a RingSpec> {
    model
        .rings()
        .iter()
        .find(|r| r.derived.is_some() && window_slot_name(&r.var) == name)
}

/// Resolve a folded rescan-window read to the ring slot that holds it --
/// cursor-relative, because slot `pos` is the current bar's.
///
/// Returning `None` leaves a synthetic name no backend declares, so a form the
/// election did not anticipate is a build error rather than a wrong read.
fn window_slot_read(
    name: &str,
    idx: &Expr,
    model: &StreamModel,
    names: &dyn NameMap,
) -> Option<Expr> {
    let ring = window_slot_ring(model, name)?;
    let slot = &ring.derived.as_ref()?.slot;
    match classify_input_index(idx, &model.cursor) {
        InputIndex::WindowVar(w) => Some(ring_cursor_read(ring, slot, Expr::Var(w), names)),
        _ => None,
    }
}

/// Is `name` the synthetic slot of some derived ring (#229)?
fn is_derived_slot(model: &StreamModel, name: &str) -> bool {
    model
        .rings()
        .iter()
        .any(|r| r.derived.as_ref().is_some_and(|d| d.slot == name))
}

/// Resolve a read of a derived slot to the ring slot that holds it. The index
/// expression is the batch's own, so this is the same resolution the raw
/// columns get -- only the buffer name differs.
fn derived_slot_read(
    slot: &str,
    idx: &Expr,
    model: &StreamModel,
    names: &dyn NameMap,
) -> Option<Expr> {
    let find = |v: &str| model.rings().iter().find(|r| r.var == v);
    match classify_input_index(idx, &model.cursor) {
        InputIndex::OtherVar(v) => {
            let ring = find(&v)?;
            Some(if ring.back > 0 {
                ring_offset_read(ring, slot, Some(0), None, names)
            } else {
                Expr::ArrayAccess(
                    names.ring_buf(&v, slot),
                    Box::new(Expr::Var(names.ring_pos(&v))),
                )
            })
        }
        InputIndex::OtherVarLag(v, k) => {
            Some(ring_offset_read(find(&v)?, slot, Some(k), None, names))
        }
        InputIndex::OtherVarWinLag(v, w) => Some(ring_offset_read(
            find(&v)?,
            slot,
            None,
            Some(Expr::Var(w)),
            names,
        )),
        _ => None,
    }
}

/// Rewrite every input-array read in a derived-ring expression, leaving the
/// rest of the tree alone. The only thing that varies between the places this
/// is needed is what an `in<Array>[...]` becomes, so it is a parameter:
///
///   - the per-bar store wants the scalar `update` parameter for that array;
///   - the open-time fill wants the same array re-indexed to the fill counter.
///
/// The walk itself is [`rewrite_expr`] -- bottom-up, and total over the Expr
/// variants, which a hand-written copy here was not.
fn map_array_reads(e: &Expr, f: &dyn Fn(&str) -> Expr) -> Expr {
    rewrite_expr(e, &|node| match node {
        Expr::ArrayAccess(ref arr, _) => f(arr),
        other => other,
    })
}

/// The expression a derived ring stores for the CURRENT bar: the same
/// operations on the same doubles the batch performs at subtraction time,
/// which is what keeps the collapse bit-exact.
fn derived_bar_value(dr: &DerivedRing, names: &dyn NameMap) -> Expr {
    map_array_reads(&dr.expr, &|arr| Expr::Var(names.bar(arr)))
}

/// The expression the OPEN-time fill stores for the bar at `idx_var`. Backends
/// render this; none of them walks the tree themselves.
pub fn derived_fill_value(dr: &DerivedRing, idx_var: &str) -> Expr {
    map_array_reads(&dr.expr, &|arr| {
        Expr::ArrayAccess(arr.to_string(), Box::new(Expr::Var(idx_var.to_string())))
    })
}

/// `if (cap == 0) ring[0] = bar;` for every array of a ring whose lag may be
/// 0, so that case reads the current bar through the same slot.
fn ring_cap0_guard(ring: &RingSpec, names: &dyn NameMap) -> Statement {
    let then_body = ring
        .arrays
        .iter()
        .map(|arr| Statement::Assign {
            target: Expr::ArrayAccess(
                names.ring_buf(&ring.var, arr),
                Box::new(Expr::IntLiteral(0)),
            ),
            value: match &ring.derived {
                Some(dr) => derived_bar_value(dr, names),
                None => Expr::Var(names.bar(arr)),
            },
            compound: false,
        })
        .collect();
    Statement::If {
        condition: Expr::BinOp(
            Box::new(Expr::Var(names.ring_cap(&ring.var))),
            BinOp::Eq,
            Box::new(Expr::IntLiteral(0)),
        ),
        then_body,
        else_body: vec![],
        cond_comments: vec![],
    }
}

/// The scalar that still holds `value` at the end of `stmts`: a top-level
/// `x = value;` with neither `x` nor anything `value` reads assigned after it.
/// clang recomputes a candle range it is handed twice; gcc does not.
fn held_in_scalar(stmts: &[Statement], value: &Expr) -> Option<String> {
    let key = format!("{value:?}");
    let mut reads = BTreeSet::new();
    expr_var_names(value, &mut reads);
    stmts.iter().enumerate().rev().find_map(|(at, st)| {
        let Statement::Assign { target: Expr::Var(x), value: v, compound: false } = st else {
            return None;
        };
        if format!("{v:?}") != key {
            return None;
        }
        let later = assigned_in(&stmts[at + 1..]);
        (!later.contains(x) && reads.is_disjoint(&later)).then(|| x.clone())
    })
}

/// Append the end-of-update ring maintenance: store the new bar(s) into the
/// current slot, advance the shared position, wrap at capacity.
///
/// The store is skipped for a `back > 0` ring: [`insert_transition_prologue`]
/// has already written this bar into slot `pos` (the absolute-mod layout needs
/// it there before the body reads, so a runtime lag of 0 resolves through the
/// same formula), and `pos` moves nowhere between that write and this one —
/// only the advance below touches it, and each ring owns its position. Emitting
/// it again would be a byte-identical dead store.
///
/// The position wraps in a local and is stored once, as in [`lag_push`].
fn push_ring_advance(out: &mut Vec<Statement>, ring: &RingSpec, names: &dyn NameMap) {
    // The dead-store elision above is orthogonal to what gets stored: a derived
    // ring holds f(bar) rather than a raw column, so the value still comes from
    // the expression when there is one.
    let proven = ring.lag_ge1 && ring.back == 0;
    if proven {
        // Keep this read ahead of the ring store: read after it, the wrap
        // compiles to a branch instead of a cmov.
        out.push(Statement::Assign {
            target: Expr::Var(ring_cap_local(&ring.var)),
            value: Expr::Var(names.ring_cap(&ring.var)),
            compound: false,
        });
    }
    let pos = names.ring_pos(&ring.var);
    let local_pos = ring_pos_local(&ring.var);
    out.push(Statement::Assign {
        target: Expr::Var(local_pos.clone()),
        value: Expr::Var(pos.clone()),
        compound: false,
    });
    if ring.back == 0 {
        for arr in &ring.arrays {
            let value = match &ring.derived {
                Some(dr) => {
                    let v = derived_bar_value(dr, names);
                    held_in_scalar(out, &v).map_or(v, Expr::Var)
                }
                None => Expr::Var(names.bar(arr)),
            };
            out.push(Statement::Assign {
                target: Expr::ArrayAccess(
                    names.ring_buf(&ring.var, arr),
                    Box::new(Expr::Var(local_pos.clone())),
                ),
                value,
                compound: false,
            });
        }
    }
    let cap = if proven {
        ring_cap_local(&ring.var)
    } else {
        names.ring_cap(&ring.var)
    };
    push_wrap_tail(out, &local_pos, &cap, names.ring_wrap());
    out.push(Statement::Assign {
        target: Expr::Var(pos),
        value: Expr::Var(local_pos),
        compound: false,
    });
}

fn rewrite_expr_for_transition(
    e: Expr,
    model: &StreamModel,
    names: &dyn NameMap,
    state_names: &BTreeSet<String>,
    tape: Option<&TapeNames>,
) -> Expr {
    match e {
        Expr::ArrayAccess(n, idx)
            if model.extrema().is_some() && model.bar_inputs.contains(&n) =>
        {
            if model.extrema().is_some_and(|ex| !ex.arrays.contains(&n)) {
                return Expr::Var(names.bar(&n));
            }
            // Absolute-index automaton: every input read maps to the ring
            // slot of its absolute position (the index expression's vars
            // were already state-mapped bottom-up).
            Expr::ArrayAccess(names.extrema_buf(&n), Box::new(names.extrema_slot(*idx)))
        }
        Expr::ArrayAccess(n, idx)
            if model.out_feedback.contains(&n) && is_prev_output_read(&idx) =>
        {
            Expr::Var(names.state(&format!("lastOut_{n}")))
        }
        Expr::ArrayAccess(n, idx) if state_names.contains(&n) => {
            Expr::ArrayAccess(names.state(&n), idx)
        }
        // #229 derived slot: not a real input column, so it must be matched
        // before the bar-input arm and resolved by the ring it belongs to.
        Expr::ArrayAccess(ref n, ref idx) if is_derived_slot(model, n) => {
            derived_slot_read(n, idx, model, names).unwrap_or(e)
        }
        // #229 folded rescan-window read: the ring already holds this shape on
        // this bar, so the window buffer was dropped.
        Expr::ArrayAccess(ref n, ref idx) if window_slot_ring(model, n).is_some() => {
            window_slot_read(n, idx, model, names).unwrap_or(e)
        }
        Expr::ArrayAccess(n, idx) if model.bar_inputs.contains(&n) => {
            let tape = tape.filter(|t| t.input == n);
            match classify_input_index(&idx, &model.cursor) {
                InputIndex::Current => Expr::Var(names.bar(&n)),
                InputIndex::Lag(k) => Expr::Var(names.state(&StreamModel::lag_field(&n, k))),
                InputIndex::OtherVar(v)
                    if model.rings().iter().any(|r| r.var == v) =>
                {
                    let ring = model.rings().iter().find(|r| r.var == v).unwrap();
                    if let Some(t) = tape {
                        t.read(Expr::Var(names.ring_cap(&v)))
                    } else if ring.back > 0 {
                        ring_offset_read(ring, &n, Some(0), None, names)
                    } else {
                        // Oldest slot of the trailing window: ring[pos].
                        Expr::ArrayAccess(
                            names.ring_buf(&v, &n),
                            Box::new(Expr::Var(names.ring_pos(&v))),
                        )
                    }
                }
                InputIndex::OtherVarLag(v, k)
                    if model.rings().iter().any(|r| r.var == v) =>
                {
                    let ring = model.rings().iter().find(|r| r.var == v).unwrap();
                    ring_offset_read(ring, &n, Some(k), None, names)
                }
                InputIndex::OtherVarWinLag(v, w)
                    if model.rings().iter().any(|r| r.var == v) =>
                {
                    let ring = model.rings().iter().find(|r| r.var == v).unwrap();
                    ring_offset_read(ring, &n, None, Some(Expr::Var(w)), names)
                }
                InputIndex::WindowVar(w0)
                    if tape.is_some()
                        && (model.windows().iter().any(|w| w.var == w0 || names.state(&w.var) == w0)
                            || served_window_ring(model, &w0, &n, names).is_some()) =>
                {
                    tape.unwrap().read(Expr::Var(w0))
                }
                InputIndex::WindowVar(w0) if served_window_ring(model, &w0, &n, names).is_some() => {
                    let ring = served_window_ring(model, &w0, &n, names).unwrap();
                    ring_cursor_read(ring, &n, Expr::Var(w0), names)
                }
                InputIndex::WindowVar(w0) => match window_buf_read(model, &n, &w0, names) {
                    Some(read) => read,
                    None => Expr::ArrayAccess(n, idx),
                },
                _ => Expr::ArrayAccess(n, idx),
            }
        }
        Expr::ArrayAccess(n, idx)
            if model
                .circs()
                .iter()
                .flat_map(circ_storages)
                .any(|(st, _)| st == n) =>
        {
            Expr::ArrayAccess(names.circ_buf(&n), idx)
        }
        Expr::Var(n) if n == periodic::OUT_COUNT && !model.periodic.is_empty() => Expr::Var(names.out_count()),
        Expr::Var(n) if state_names.contains(&n) => Expr::Var(names.state(&n)),
        other => other,
    }
}

/// Delete pure index-bookkeeping statements; rewrite output writes.
fn drop_bookkeeping(
    s: Statement,
    dropped: &BTreeSet<String>,
    model: &StreamModel,
    names: &dyn NameMap,
) -> Option<Statement> {
    match s {
        // CIRCBUF_NEXT: expand to the exact macro semantics on state names
        // (idx++; if (idx > maxIdx) idx = 0 — conditional reset, not modulo).
        Statement::CircBuf(CircBuf::Next { ref id })
            if model.circs().iter().any(|c| c.id == *id) =>
        {
            let idx = names.state(&format!("{id}_Idx"));
            let max = names.state(&format!("maxIdx_{id}"));
            Some(Statement::Block {
                body: vec![
                    Statement::Assign {
                        target: Expr::Var(idx.clone()),
                        value: Expr::BinOp(
                            Box::new(Expr::Var(idx.clone())),
                            BinOp::Add,
                            Box::new(Expr::IntLiteral(1)),
                        ),
                        compound: false,
                    },
                    Statement::If {
                        condition: Expr::BinOp(
                            Box::new(Expr::Var(idx.clone())),
                            BinOp::Greater,
                            Box::new(Expr::Var(max)),
                        ),
                        then_body: vec![Statement::Assign {
                            target: Expr::Var(idx),
                            value: Expr::IntLiteral(0),
                            compound: false,
                        }],
                        else_body: vec![],
                        cond_comments: vec![],
                    },
                ],
            })
        }
        // out[idx] = expr  ->  <output target> = expr
        Statement::Assign {
            target: Expr::ArrayAccess(n, _),
            value,
            compound,
        } if model.outputs.contains(&n) => Some(Statement::Assign {
            target: names.output(&n),
            value,
            compound,
        }),
        // idx = ... / idx += ...  ->  deleted
        Statement::Assign {
            target: Expr::Var(v),
            ..
        } if dropped.contains(&v) => None,
        // standalone idx++ / idx-- / ++idx / --idx  ->  deleted
        Statement::Expr(
            Expr::PostIncrement(ref b)
            | Expr::PreIncrement(ref b)
            | Expr::PostDecrement(ref b)
            | Expr::PreDecrement(ref b),
        ) if matches!(b.as_ref(), Expr::Var(v) if dropped.contains(v)) => None,
        // empty blocks left by deletions
        Statement::Block { ref body } if body.is_empty() => None,
        other => Some(other),
    }
}

/// Rewrite a statement tree: expressions bottom-up via `fe`, statements via
/// `fs` (returning `None` deletes a statement).
pub fn rewrite_stmts(
    stmts: &[Statement],
    fe: &dyn Fn(Expr) -> Expr,
    fs: &dyn Fn(Statement) -> Option<Statement>,
) -> Vec<Statement> {
    let mut out = Vec::new();
    for s in stmts {
        let mapped: Statement = match s {
            Statement::VarDecl {
                var_type,
                name,
                init,
            } => Statement::VarDecl {
                var_type: var_type.clone(),
                name: name.clone(),
                init: init.as_ref().map(|e| rewrite_expr(e, fe)),
            },
            Statement::Assign {
                target,
                value,
                compound,
            } => Statement::Assign {
                target: rewrite_expr(target, fe),
                value: rewrite_expr(value, fe),
                compound: *compound,
            },
            Statement::While { condition, body } => Statement::While {
                condition: rewrite_expr(condition, fe),
                body: rewrite_stmts(body, fe, fs),
            },
            Statement::DoWhile { condition, body } => Statement::DoWhile {
                condition: rewrite_expr(condition, fe),
                body: rewrite_stmts(body, fe, fs),
            },
            Statement::For { var, count, body } => Statement::For {
                var: var.clone(),
                count: rewrite_expr(count, fe),
                body: rewrite_stmts(body, fe, fs),
            },
            Statement::If {
                condition,
                then_body,
                else_body,
                cond_comments,
            } => Statement::If {
                condition: rewrite_expr(condition, fe),
                then_body: rewrite_stmts(then_body, fe, fs),
                else_body: rewrite_stmts(else_body, fe, fs),
                cond_comments: cond_comments.clone(),
            },
            Statement::Return { value } => Statement::Return {
                value: value.as_ref().map(|e| rewrite_expr(e, fe)),
            },
            Statement::Switch {
                expr,
                cases,
                default,
            } => Statement::Switch {
                expr: rewrite_expr(expr, fe),
                cases: cases
                    .iter()
                    .map(|(v, sts)| (v.clone(), rewrite_stmts(sts, fe, fs)))
                    .collect(),
                default: rewrite_stmts(default, fe, fs),
            },
            Statement::ForC {
                init,
                condition,
                update,
                body,
            } => Statement::ForC {
                init: Box::new(
                    rewrite_stmts(std::slice::from_ref(init), fe, fs)
                        .pop()
                        .unwrap_or(Statement::Block { body: vec![] }),
                ),
                condition: rewrite_expr(condition, fe),
                update: Box::new(
                    rewrite_stmts(std::slice::from_ref(update), fe, fs)
                        .pop()
                        .unwrap_or(Statement::Block { body: vec![] }),
                ),
                body: rewrite_stmts(body, fe, fs),
            },
            Statement::Block { body } => Statement::Block {
                body: rewrite_stmts(body, fe, fs),
            },
            Statement::Expr(e) => Statement::Expr(rewrite_expr(e, fe)),
            other => other.clone(),
        };
        if let Some(kept) = fs(mapped) {
            out.push(kept);
        }
    }
    out
}

/// A batch body that ASSIGNS a settings local would carry the mutation
/// across bars, while the step re-unpacks from the globals every bar —
/// silent divergence. No input does this today; reject if one ever does.
fn reject_candle_local_writes(
    steady_stmts: &[Statement],
    candle_locals: &BTreeSet<String>,
) -> Result<(), StreamError> {
    for st in steady_stmts {
        let mut err: Option<String> = None;
        walk_assign_targets(st, &mut |t| {
            if let Expr::Var(v) = t {
                if candle_locals.contains(v) && err.is_none() {
                    err = Some(v.clone());
                }
            }
        });
        if let Some(v) = err {
            return Err(StreamError::Unsupported(format!(
                "steady loop assigns candle-setting local `{v}`"
            )));
        }
    }
    Ok(())
}

/// Walk every `Assign` target in a statement tree.
fn walk_assign_targets(s: &Statement, f: &mut dyn FnMut(&Expr)) {
    match s {
        Statement::Assign { target, .. } => f(target),
        Statement::While { body, .. }
        | Statement::DoWhile { body, .. }
        | Statement::For { body, .. }
        | Statement::Block { body } => {
            for st in body {
                walk_assign_targets(st, f);
            }
        }
        Statement::If {
            then_body,
            else_body,
            ..
        } => {
            for st in then_body.iter().chain(else_body) {
                walk_assign_targets(st, f);
            }
        }
        Statement::Switch { cases, default, .. } => {
            for (_, sts) in cases {
                for st in sts {
                    walk_assign_targets(st, f);
                }
            }
            for st in default {
                walk_assign_targets(st, f);
            }
        }
        Statement::ForC {
            init, update, body, ..
        } => {
            walk_assign_targets(init, f);
            walk_assign_targets(update, f);
            for st in body {
                walk_assign_targets(st, f);
            }
        }
        _ => {}
    }
}

/// Rewrite an expression bottom-up (`f` sees each node after its children).
pub fn rewrite_expr(e: &Expr, f: &dyn Fn(Expr) -> Expr) -> Expr {
    let rebuilt = match e {
        Expr::ArrayAccess(n, idx) => Expr::ArrayAccess(n.clone(), Box::new(rewrite_expr(idx, f))),
        Expr::BinOp(l, op, r) => Expr::BinOp(
            Box::new(rewrite_expr(l, f)),
            op.clone(),
            Box::new(rewrite_expr(r, f)),
        ),
        Expr::Cast(t, i) => Expr::Cast(t.clone(), Box::new(rewrite_expr(i, f))),
        Expr::Not(i) => Expr::Not(Box::new(rewrite_expr(i, f))),
        Expr::BitwiseNot(i) => Expr::BitwiseNot(Box::new(rewrite_expr(i, f))),
        Expr::Neg(i) => Expr::Neg(Box::new(rewrite_expr(i, f))),
        Expr::AddressOf(i) => Expr::AddressOf(Box::new(rewrite_expr(i, f))),
        Expr::PostIncrement(i) => Expr::PostIncrement(Box::new(rewrite_expr(i, f))),
        Expr::PostDecrement(i) => Expr::PostDecrement(Box::new(rewrite_expr(i, f))),
        Expr::PreIncrement(i) => Expr::PreIncrement(Box::new(rewrite_expr(i, f))),
        Expr::PreDecrement(i) => Expr::PreDecrement(Box::new(rewrite_expr(i, f))),
        Expr::FuncCall(n, args) => {
            Expr::FuncCall(n.clone(), args.iter().map(|a| rewrite_expr(a, f)).collect())
        }
        Expr::Ternary(c, t, e2) => Expr::Ternary(
            Box::new(rewrite_expr(c, f)),
            Box::new(rewrite_expr(t, f)),
            Box::new(rewrite_expr(e2, f)),
        ),
        Expr::Literal(_) | Expr::IntLiteral(_) | Expr::Var(_) | Expr::PointerDeref(_) => e.clone(),
    };
    f(rebuilt)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The peek transition: the same transition, committing nothing
// ---------------------------------------------------------------------------

/// One store into a handle buffer that `peek` must not perform, carried in two
/// locals instead: the slot it targeted and the value it would have written.
/// Reads that can land on that slot select the local, so the buffer is only
/// ever read — which is what lets `peek` run the transition against the live
/// handle with no copy of it and no mirror to copy into.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeekShadow {
    /// The buffer, as the backend's [`NameMap`] spells it.
    pub buf: String,
    /// Local holding the targeted slot, empty where no read compares with it. The
    /// backend seeds it with an index no read can produce, so a store that did
    /// not run never matches a read.
    pub slot_var: String,
    /// Local holding the value the store would have written.
    pub val_var: String,
    /// Elements are integers (a CIRCBUF class field), not doubles.
    pub int_elem: bool,
}

/// What the name of a [`PeekShadow::val_var`] starts with.
pub(crate) const PEEK_VALUE: &str = "pkVal";

/// Whether shadow `k` declares its slot local: two shadows may share one, and
/// the first that names it declares it.
#[must_use]
pub fn declares_slot(shadows: &[PeekShadow], k: usize) -> bool {
    let slot = &shadows[k].slot_var;
    !slot.is_empty() && !shadows[..k].iter().any(|sh| sh.slot_var == *slot)
}

/// A transition rewritten to commit nothing, with the locals it needs.
#[derive(Debug, Clone, Default)]
pub struct PeekTransition {
    pub body: Vec<Statement>,
    pub shadows: Vec<PeekShadow>,
    /// Slot temporaries hoisted out of index expressions that cannot be
    /// evaluated twice.
    pub slot_temps: Vec<String>,
}

/// The handle's HEAP buffers a transition can index, with `true` for integer
/// elements. Fixed-size array state fields are not here — see
/// [`transition_buffers_with_state_arrays`].
#[must_use]
pub fn transition_buffers(model: &StreamModel, names: &dyn NameMap) -> Vec<(String, bool)> {
    let mut out: Vec<(String, bool)> = Vec::new();
    for ring in model.rings() {
        for arr in &ring.arrays {
            out.push((names.ring_buf(&ring.var, arr), false));
        }
    }
    for win in model.windows() {
        for arr in &win.arrays {
            out.push((names.win_buf(&win.var, arr), false));
        }
    }
    for circ in model.circs() {
        for (storage, ty) in circ_storages(circ) {
            out.push((names.circ_buf(&storage), matches!(ty, VarType::Integer)));
        }
    }
    if let Some(ex) = model.extrema() {
        for arr in &ex.arrays {
            out.push((names.extrema_buf(arr), false));
        }
    }
    if let Some(t) = names.tape() {
        out.push((t.buf, false));
    }
    out.sort();
    out.dedup();
    out
}

/// [`transition_buffers`] plus the fixed-size REAL array state fields, so a
/// peek frame can drop a dead store into one instead of cloning the field.
///
/// Offer it from every backend or from none: shadowing rewrites a store's
/// target, which `canonicalize_accumulator_add` matches by string equality, so
/// one backend shadowing where another does not can move an FMA site — a ~1 ULP
/// cross-language divergence nothing points at.
///
/// Integer arrays are excluded deliberately: none exist in the corpus, so an
/// integer shadow would be ungated.
#[must_use]
pub fn transition_buffers_with_state_arrays(
    model: &StreamModel,
    names: &dyn NameMap,
) -> Vec<(String, bool)> {
    let mut out = transition_buffers(model, names);
    for (name, ty) in &model.state {
        if matches!(ty, VarType::RealArray(_)) {
            out.push((names.state(name), false));
        }
    }
    out.sort();
    out.dedup();
    out
}

/// [`peek_transition`] against the widest buffer set that accepts it. The retry
/// is all-or-nothing: one refusing accumulator takes the whole function back to
/// [`transition_buffers`].
///
/// # Errors
/// Only when [`transition_buffers`] itself is refused; see [`peek_transition`].
pub fn peek_transition_widest(
    model: &StreamModel,
    names: &dyn NameMap,
    transition: &[Statement],
    slot_cast: Option<VarType>,
) -> Result<PeekTransition, String> {
    widest_peek(model, names, transition, slot_cast, &[])
}

fn widest_peek(
    model: &StreamModel,
    names: &dyn NameMap,
    transition: &[Statement],
    slot_cast: Option<VarType>,
    unshadowed: &[(Expr, Expr)],
) -> Result<PeekTransition, String> {
    // A peek retains nothing. Said here for a merged field, whose reads keep the
    // dead-store purge from seeing it.
    let retained = |s: &Statement| {
        model.merged.as_ref().is_some_and(|m| {
            let (field, sink) = (Expr::Var(names.state(&m.field())), names.output(&m.output));
            field != sink && matches!(s, Statement::Assign { target, value, .. } if *target == field && *value == sink)
        })
    };
    let transition = &strip_stmts(transition, &retained)[..];
    // The buffer set is elected on the UNTRIMMED transition, deliberately. The
    // trim only removes statements, so it can only make `validate_peekable`
    // accept where it used to refuse — and an election that flipped would
    // shadow-rewrite a read in the KEPT prefix, moving arithmetic this pass has
    // no business moving.
    let wide = transition_buffers_with_state_arrays(model, names);
    let hoist = names.hoists_wrapped_slot();
    let offset = names.tests_slot_offset();
    let elected = if peek_with(transition, &wide, &model.temps, slot_cast.clone(), unshadowed, hoist, offset).is_ok() {
        wide
    } else {
        transition_buffers(model, names)
    };
    peek_with(
        &peek_tail_trimmed(model, names, transition),
        &elected,
        &model.temps,
        slot_cast,
        unshadowed,
        hoist,
        offset,
    )
}

/// The peek frame of a tape transition. The committing step reads the bar from
/// the tape, where the caller stored it; a peek must not store, so the bar goes
/// in as a shadowed prewrite and only a lag-0 read resolves to it.
///
/// # Errors
/// As [`peek_transition_widest`].
///
/// # Panics
/// When `names` is not a tape frame's.
pub fn tape_peek_transition(
    model: &StreamModel,
    names: &dyn NameMap,
    transition: &[Statement],
    slot_cast: Option<VarType>,
) -> Result<PeekTransition, String> {
    let t = names.tape().expect("tape_peek_transition needs tape names");
    let mut with_bar = Vec::with_capacity(transition.len() + 1);
    with_bar.push(Statement::Assign {
        target: Expr::ArrayAccess(t.buf.clone(), Box::new(t.current_slot())),
        value: Expr::Var(names.bar(&t.input)),
        compound: false,
    });
    with_bar.extend_from_slice(transition);
    // The shadowed bar sits at lag 0, and a ring read at lag `ringCap` lands on
    // it only when `ringCap` is a multiple of the tape size. A proven ring's
    // Open rejects `ringCap < 1` and the tape is sized above every `ringCap`,
    // so its read never does; nor does a window a plain ring serves, whose
    // offsets run 1..ringCap. Anything else, another window read included, can.
    let covered = tape_covered_rings(model, &t.input);
    let mut unshadowed: Vec<(Expr, Expr)> = covered
        .iter()
        .filter(|r| r.lag_ge1)
        .map(|r| (t.read(Expr::Var(names.ring_cap(&r.var))), t.current_slot()))
        .collect();
    for w in covered.iter().filter(|r| r.back == 0).flat_map(|r| &r.served) {
        for v in [w.var.clone(), names.state(&w.var)] {
            let read = (t.read(Expr::Var(v)), t.current_slot());
            if !unshadowed.contains(&read) {
                unshadowed.push(read);
            }
        }
    }
    widest_peek(model, names, &with_bar, slot_cast, &unshadowed)
}

/// `transition` with every statement below its last store to an output sink
/// dropped.
///
/// A peek keeps nothing but what it answers, and nothing below that store can
/// change it: [`check_no_output_read_back`] refuses a model whose steady loop
/// reads a sink back, and the only sink reads [`build_transition`] then adds are
/// the `lastOut_*` refresh and the `cur_*` retain — which sit in the dropped
/// tail themselves. What that removes is not only bookkeeping: for the functions
/// where it pays it is ARITHMETIC, the recurrence the source runs to set up the
/// NEXT bar, which a peek has none of.
///
/// The cut is over TOP-LEVEL statements only, so it never lands inside a loop
/// body or one arm of a branch; a sink written inside a top-level `if` anchors
/// it at that `if`, that branch's own tail included.
fn peek_tail_trimmed(
    model: &StreamModel,
    names: &dyn NameMap,
    transition: &[Statement],
) -> Vec<Statement> {
    let sinks: Vec<Expr> = model.outputs.iter().map(|o| names.output(o)).collect();
    let Some(last) = transition.iter().rposition(|s| stores_a_sink(s, &sinks)) else {
        return transition.to_vec();
    };
    // Two refusals. A `return` below the cut leaves the frame through a path
    // the truncation would erase. A statement that writes through something
    // other than its own target can store a sink where `stores_a_sink` cannot
    // see it, which would draw the anchor above the real last store. No shipped
    // function has either, so the unit tests are what hold both arms.
    if transition[last + 1..].iter().any(|s| diverts(s) || writes_out_of_band(s)) {
        return transition.to_vec();
    }
    transition[..=last].to_vec()
}

/// Whether `s`, or anything nested in it, assigns to one of `sinks`.
fn stores_a_sink(s: &Statement, sinks: &[Expr]) -> bool {
    if let Statement::Assign { target, .. } = s {
        if sinks.contains(target) {
            return true;
        }
    }
    nested_bodies(s).0.iter().any(|b| b.iter().any(|x| stores_a_sink(x, sinks)))
}

/// Whether `s`, or anything nested in it, leaves its enclosing list early.
fn diverts(s: &Statement) -> bool {
    if matches!(s, Statement::Break | Statement::Continue | Statement::Return { .. }) {
        return true;
    }
    nested_bodies(s).0.iter().any(|b| b.iter().any(diverts))
}

/// Whether `s`, or anything nested in it, writes through something other than
/// its own target.
///
/// Three shapes: a call made for its effect, a buffer op that names its storage
/// rather than assigning to it, and — the one that matters here — an address
/// handed to a call, which is how a cross-indicator call reaches its outputs
/// (`retCode = TA_MA_Peek(.., &cur_outSlowD)` is an `Assign` whose target is
/// the code, not the sink).
fn writes_out_of_band(s: &Statement) -> bool {
    if matches!(s, Statement::Expr(_) | Statement::CircBuf(_)) {
        return true;
    }
    let mut escapes = false;
    walk_stmt_exprs(s, &mut |top| {
        walk_expr(top, &mut |e| {
            if matches!(e, Expr::AddressOf(_)) {
                escapes = true;
            }
        });
    });
    escapes || nested_bodies(s).0.iter().any(|b| b.iter().any(writes_out_of_band))
}

/// The statement lists nested inside `s`, and whether entering them crosses a
/// loop back edge.
pub(crate) fn nested_bodies(s: &Statement) -> (Vec<&[Statement]>, bool) {
    match s {
        Statement::While { body, .. } | Statement::DoWhile { body, .. } | Statement::For { body, .. } => {
            (vec![body.as_slice()], true)
        }
        Statement::ForC { init, update, body, .. } => (
            vec![
                std::slice::from_ref(init.as_ref()),
                std::slice::from_ref(update.as_ref()),
                body.as_slice(),
            ],
            true,
        ),
        Statement::If { then_body, else_body, .. } => {
            (vec![then_body.as_slice(), else_body.as_slice()], false)
        }
        Statement::Block { body } => (vec![body.as_slice()], false),
        Statement::Switch { cases, default, .. } => {
            let mut v: Vec<&[Statement]> = cases.iter().map(|(_, b)| b.as_slice()).collect();
            v.push(default.as_slice());
            (v, false)
        }
        _ => (Vec::new(), false),
    }
}

/// True when evaluating `e` twice would differ from evaluating it once.
fn has_side_effect(e: &Expr) -> bool {
    let mut found = false;
    walk_expr(e, &mut |x| {
        if matches!(
            x,
            Expr::PostIncrement(_) | Expr::PostDecrement(_) | Expr::PreIncrement(_) | Expr::PreDecrement(_)
        ) {
            found = true;
        }
    });
    found
}

/// Number of stores whose target is an element of `buf`.
fn count_buffer_stores(stmts: &[Statement], buf: &str) -> usize {
    let mut n = 0;
    for s in stmts {
        if let Statement::Assign { target: Expr::ArrayAccess(name, _), .. } = s {
            if name == buf {
                n += 1;
            }
        }
        for body in nested_bodies(s).0 {
            n += count_buffer_stores(body, buf);
        }
    }
    n
}

/// Whether any element of `buf` is LOADED (a store's own target is not a load).
fn buffer_is_read(stmts: &[Statement], buf: &str) -> bool {
    let mut total = 0;
    for s in stmts {
        walk_stmt_exprs(s, &mut |top| {
            walk_expr(top, &mut |x| {
                if let Expr::ArrayAccess(name, _) = x {
                    if name == buf {
                        total += 1;
                    }
                }
            });
        });
    }
    total > count_buffer_stores(stmts, buf)
}

/// A `bufs` buffer named by this statement's OWN expressions outside a
/// subscript — handed to a call, dereferenced whole, or written through
/// `&buf[i]` / `buf[i]++`. The rewrite can answer a subscripted load; it can
/// answer none of these.
fn escaping_buffer(s: &Statement, bufs: &BTreeMap<String, bool>) -> Option<String> {
    let mut escaped: Option<String> = None;
    walk_stmt_own_exprs(s, &mut |top| {
        walk_expr(top, &mut |x| {
            let named = match x {
                Expr::Var(v) | Expr::PointerDeref(v) => Some(v),
                Expr::AddressOf(i)
                | Expr::PostIncrement(i)
                | Expr::PostDecrement(i)
                | Expr::PreIncrement(i)
                | Expr::PreDecrement(i) => match i.as_ref() {
                    Expr::ArrayAccess(v, _) => Some(v),
                    _ => None,
                },
                _ => None,
            };
            if let Some(v) = named {
                if bufs.contains_key(v) {
                    escaped = Some(v.clone());
                }
            }
        });
    });
    escaped
}

/// Buffers whose stores `peek` can drop whole: no load of the buffer can
/// execute once one of them has run. A dropped store takes its own operands
/// with it, so a self-reading `X[i] = X[i] + e` is not a load that keeps `X`
/// alive — which is the whole of what a candlestick accumulator needs, read by
/// the pattern condition above it and rewritten below it for a bar `peek` never
/// keeps.
fn stores_no_load_reaches(stmts: &[Statement], buf: &str) -> bool {
    let mut scan = DeadStoreScan { buf, stored: false, live: false };
    scan.list(stmts);
    scan.stored && !scan.live
}

/// The program-order walk behind [`stores_no_load_reaches`], conservative in
/// the direction that keeps a buffer: a loop holding a store reaches its own
/// statements through the back edge, so every load in it counts as after, and a
/// side effect in a dropped store's index or value would be lost with it.
struct DeadStoreScan<'a> {
    buf: &'a str,
    /// Whether a store into `buf` may already have run.
    stored: bool,
    /// Whether a load has been seen while it had.
    live: bool,
}

impl DeadStoreScan<'_> {
    fn list(&mut self, stmts: &[Statement]) {
        for s in stmts {
            self.stmt(s);
        }
    }

    fn loads(&mut self, e: &Expr) {
        if !self.stored || self.live {
            return;
        }
        walk_expr(e, &mut |x| {
            if matches!(x, Expr::ArrayAccess(n, _) if n == self.buf) {
                self.live = true;
            }
        });
    }

    fn stmt(&mut self, s: &Statement) {
        if let Statement::Assign { target: Expr::ArrayAccess(n, idx), value, .. } = s {
            if n == self.buf {
                self.live |= has_side_effect(idx) || has_side_effect(value);
                self.stored = true;
                return;
            }
        }
        let (bodies, crosses_loop) = nested_bodies(s);
        if crosses_loop && count_buffer_stores(std::slice::from_ref(s), self.buf) > 0 {
            self.stored = true;
        }
        walk_stmt_own_exprs(s, &mut |e| self.loads(e));
        for b in bodies {
            self.list(b);
        }
    }
}

/// The counter of a `for` a deletion would leave holding nothing but its
/// header. Dropping such a loop is a no-op for everything except that counter's
/// terminal value, so the caller drops it only where nothing else reads the
/// counter — and where something does, the empty loop it leaves takes the whole
/// rewrite back.
fn spent_loop_counter(
    s: &Statement,
    dead: &BTreeSet<&str>,
    bufs: &BTreeMap<String, bool>,
) -> Option<String> {
    let Statement::ForC { init, condition, update, body } = s else {
        return None;
    };
    if has_side_effect(condition)
        || !body.iter().any(|b| is_dead_store(b, dead, bufs))
        || !body.iter().all(|b| is_dead_store(b, dead, bufs) || matches!(b, Statement::Comment(_)))
    {
        return None;
    }
    match (init.as_ref(), update.as_ref()) {
        (
            Statement::Assign { target: Expr::Var(a), value: from, .. },
            Statement::Assign { target: Expr::Var(b), value: step, .. },
        ) if a == b && !has_side_effect(from) && !has_side_effect(step) => Some(a.clone()),
        _ => None,
    }
}

/// A store the deletion may remove: into a buffer no load reaches, and handing
/// no buffer out — [`escaping_buffer`] is a refusal, and dropping the store
/// would drop the refusal with it.
fn is_dead_store(s: &Statement, dead: &BTreeSet<&str>, bufs: &BTreeMap<String, bool>) -> bool {
    matches!(s, Statement::Assign { target: Expr::ArrayAccess(n, _), .. } if dead.contains(n.as_str()))
        && escaping_buffer(s, bufs).is_none()
}

/// Every name `stmts` mentions, skipping the statements `skip` accepts.
fn names_mentioned(
    stmts: &[Statement],
    skip: &dyn Fn(&Statement) -> bool,
    out: &mut BTreeSet<String>,
) {
    for s in stmts {
        if skip(s) {
            continue;
        }
        match s {
            Statement::VarDecl { name, .. } => out.insert(name.clone()),
            Statement::For { var, .. } => out.insert(var.clone()),
            _ => false,
        };
        walk_stmt_own_exprs(s, &mut |e| expr_var_names(e, out));
        for body in nested_bodies(s).0 {
            names_mentioned(body, skip, out);
        }
    }
}

/// The subset of `temps` a body still names.
///
/// A peek frame deletes whole statements — the accumulator loops
/// [`drop_stores_no_load_reaches`] empties go that way — and the declaration
/// nothing then reads is CS0219 in C#, which the shipped csproj builds with
/// `TreatWarningsAsErrors`. Ask this of a PEEK frame only: the committing frame
/// keeps those statements, so filtering there would only let the two frames'
/// declarations drift.
#[must_use]
pub fn temps_used(temps: &[(String, VarType)], body: &[Statement]) -> Vec<(String, VarType)> {
    let mut named: BTreeSet<String> = BTreeSet::new();
    names_mentioned(body, &|_| false, &mut named);
    temps.iter().filter(|(n, _)| named.contains(n)).cloned().collect()
}

/// The expressions a statement evaluates itself, without the ones its nested
/// bodies do — [`nested_bodies`] reaches those, and a caller that must treat a
/// nested statement differently needs the two apart.
pub(crate) fn walk_stmt_own_exprs(s: &Statement, f: &mut dyn FnMut(&Expr)) {
    match s {
        Statement::VarDecl { init: Some(e), .. }
        | Statement::Return { value: Some(e) }
        | Statement::Expr(e) => f(e),
        Statement::Assign { target, value, .. } => {
            f(target);
            f(value);
        }
        Statement::While { condition, .. }
        | Statement::DoWhile { condition, .. }
        | Statement::If { condition, .. }
        | Statement::ForC { condition, .. } => f(condition),
        Statement::For { count, .. } => f(count),
        Statement::Switch { expr, .. } => f(expr),
        Statement::CircBuf(CircBuf::Init { size, .. }) => f(size),
        _ => {}
    }
}

/// Whether a deletion has left `s` doing nothing, so it should go with it.
///
/// The case that shows up is a guard: `if( cap == 0 ) ring[0] = v;` becomes
/// `if (...) {}` once nothing loads that slot back. Both arms must be empty
/// (dropping a then-empty guard with a live `else` would need the condition
/// negated, and no such shape exists) and re-deciding the condition must be
/// free, which means it may not CALL: this module cannot know whether a call is
/// pure. No compiler warns about the leftover, which is why the corpus gate
/// that does is in `tests/`, not in a build flag.
///
/// An emptied LOOP is deliberately absent: one whose body was what ended it
/// would spin, so [`drop_stores_no_load_reaches`] refuses the whole rewrite
/// instead (`has_empty_loop`).
fn emptied_by_deletion(s: &Statement) -> bool {
    match s {
        Statement::Block { body } => body.is_empty(),
        Statement::If { condition, then_body, else_body, .. } => {
            then_body.is_empty() && else_body.is_empty() && !expr_has_effect(condition)
        }
        _ => false,
    }
}

/// `list` with the statements `drop` accepts removed, and with the comment run
/// or unroll hint that introduced each removed too. A `Comment` is positioned
/// against the ONE statement it preceded, so a run that outlives it describes
/// code that is not there and a hint would land on whatever followed.
fn strip_stmts(list: &[Statement], drop: &dyn Fn(&Statement) -> bool) -> Vec<Statement> {
    let mut out: Vec<Statement> = Vec::new();
    for s in list {
        let kept = if drop(s) {
            None
        } else {
            let inner = strip_inner(s, drop);
            if emptied_by_deletion(&inner) { None } else { Some(inner) }
        };
        match kept {
            Some(k) => out.push(k),
            None => {
                while matches!(
                    out.last(),
                    Some(Statement::Comment(_) | Statement::UnrollHint { .. })
                ) {
                    out.pop();
                }
            }
        }
    }
    out
}

fn strip_inner(s: &Statement, drop: &dyn Fn(&Statement) -> bool) -> Statement {
    match s {
        Statement::While { condition, body } => Statement::While {
            condition: condition.clone(),
            body: strip_stmts(body, drop),
        },
        Statement::DoWhile { condition, body } => Statement::DoWhile {
            condition: condition.clone(),
            body: strip_stmts(body, drop),
        },
        Statement::For { var, count, body } => Statement::For {
            var: var.clone(),
            count: count.clone(),
            body: strip_stmts(body, drop),
        },
        Statement::ForC { init, condition, update, body } => Statement::ForC {
            init: init.clone(),
            condition: condition.clone(),
            update: update.clone(),
            body: strip_stmts(body, drop),
        },
        Statement::If { condition, then_body, else_body, cond_comments } => Statement::If {
            condition: condition.clone(),
            then_body: strip_stmts(then_body, drop),
            else_body: strip_stmts(else_body, drop),
            cond_comments: cond_comments.clone(),
        },
        Statement::Switch { expr, cases, default } => Statement::Switch {
            expr: expr.clone(),
            cases: cases.iter().map(|(l, b)| (l.clone(), strip_stmts(b, drop))).collect(),
            default: strip_stmts(default, drop),
        },
        Statement::Block { body } => Statement::Block { body: strip_stmts(body, drop) },
        other => other.clone(),
    }
}

/// Whether any loop in `stmts` has an empty body.
fn has_empty_loop(stmts: &[Statement]) -> bool {
    stmts.iter().any(|s| {
        matches!(
            s,
            Statement::While { body, .. }
                | Statement::DoWhile { body, .. }
                | Statement::For { body, .. }
                | Statement::ForC { body, .. } if body.is_empty()
        ) || nested_bodies(s).0.iter().any(|b| has_empty_loop(b))
    })
}

/// `transition` with the stores [`stores_no_load_reaches`] proves nothing can
/// read removed, and the `for` loops that leaves holding only their header
/// removed with them.
///
/// Peek-only, and ahead of [`validate_peekable`] on purpose: the refusals there
/// exist so that one shadow per store stays sound, and a store that is not
/// going to be emitted needs no shadow — which is what lets these sit in a loop
/// and be written `+=`.
fn drop_stores_no_load_reaches(
    transition: &[Statement],
    bufs: &BTreeMap<String, bool>,
) -> Vec<Statement> {
    let dead: BTreeSet<&str> =
        bufs.keys().filter(|b| stores_no_load_reaches(transition, b)).map(String::as_str).collect();
    if dead.is_empty() {
        return transition.to_vec();
    }
    let mut kept: BTreeSet<String> = BTreeSet::new();
    names_mentioned(transition, &|s| spent_loop_counter(s, &dead, bufs).is_some(), &mut kept);
    let out = strip_stmts(transition, &|s| {
        is_dead_store(s, &dead, bufs)
            || spent_loop_counter(s, &dead, bufs).is_some_and(|v| !kept.contains(&v))
    });
    // A loop the deletion emptied but could not remove would spin forever where
    // the body was what ended it. Refuse the whole rewrite instead; the caller
    // then falls back to the buffer set it uses today.
    if has_empty_loop(&out) {
        return transition.to_vec();
    }
    out
}

/// Whether removing `e` would remove an effect: an increment, or a call `pure`
/// does not vouch for — this layer cannot tell on its own.
pub(crate) fn expr_effect(e: &Expr, pure: &dyn Fn(&str) -> bool) -> bool {
    let mut found = false;
    walk_expr(e, &mut |x| {
        found |= match x {
            Expr::PostIncrement(_)
            | Expr::PreIncrement(_)
            | Expr::PostDecrement(_)
            | Expr::PreDecrement(_) => true,
            Expr::FuncCall(n, _) => n != crate::backends::builtins::UNLIKELY && !pure(n),
            _ => false,
        };
    });
    found
}

/// [`expr_effect`] vouching for no call at all.
///
/// The fused multiply-add needs no vouching: it is a rendered [`Expr::BinOp`]
/// and never an [`Expr::FuncCall`].
pub(crate) fn expr_has_effect(e: &Expr) -> bool {
    expr_effect(e, &|_| false)
}

/// Every name `stmts` READS, which for a store to a bare variable is neither
/// its target nor the target's own occurrence at the head of a compound value.
///
/// Those two exclusions are the whole difference from [`names_mentioned`], and
/// the second is what makes a `+=` chain retire: `compound` keeps the self-read
/// in the value, so counting it would hold every accumulator alive by its own
/// update. Only the head occurrence goes — `x += x * 2` still reads `x`.
pub(crate) fn names_read(stmts: &[Statement], out: &mut BTreeSet<String>) {
    for s in stmts {
        match s {
            Statement::Assign { target: Expr::Var(v), value: Expr::BinOp(l, _, r), compound: true }
                if matches!(&**l, Expr::Var(n) if n == v) =>
            {
                expr_var_names(r, out);
            }
            Statement::Assign { target: Expr::Var(_), value, .. } => expr_var_names(value, out),
            _ => walk_stmt_own_exprs(s, &mut |e| expr_var_names(e, out)),
        }
        match s {
            Statement::VarDecl { name, .. } | Statement::For { var: name, .. } => {
                out.insert(name.clone());
            }
            _ => {}
        }
        for body in nested_bodies(s).0 {
            names_read(body, out);
        }
    }
}

/// `transition` with every store to a frame temp nothing reads removed, until
/// nothing more goes.
///
/// Whole-variable, so it needs no liveness lattice: a temp read nowhere is one
/// whose every store is dead, wherever the control flow puts them. The fixpoint
/// is what pays — trimming a peek frame at its last output store orphans the
/// temps the tail read, and each store deleted is what exposes the next.
///
/// `temps` is the frame's own scratch list, never a shape test: an output sink
/// is a bare [`Expr::Var`] in two of the four backends, and state is one in all
/// four. A call is refused unless [`pure_helper_names`] vouches for it, so an
/// unlisted callee costs a store that stays, never one that should not have
/// gone.
#[must_use]
pub fn purge_dead_temp_stores(
    transition: &[Statement],
    temps: &[(String, VarType)],
) -> Vec<Statement> {
    let named: BTreeSet<&str> = temps.iter().map(|(n, _)| n.as_str()).collect();
    let pure = pure_helper_names();
    let mut out = transition.to_vec();
    loop {
        let mut read: BTreeSet<String> = BTreeSet::new();
        names_read(&out, &mut read);
        let dead: BTreeSet<&str> =
            named.iter().copied().filter(|n| !read.contains(*n)).collect();
        if dead.is_empty() {
            return out;
        }
        let hit = std::cell::Cell::new(false);
        let next = strip_stmts(&out, &|s| {
            let drop = matches!(s, Statement::Assign { target: Expr::Var(v), value, .. }
                if dead.contains(v.as_str())
                    && !expr_effect(value, &|n| pure.contains(n)));
            hit.set(hit.get() | drop);
            drop
        });
        // A loop the deletion emptied would spin where its body was what ended
        // it, exactly as in [`drop_stores_no_load_reaches`]; give the round back.
        if !hit.get() || has_empty_loop(&next) {
            return out;
        }
        out = next;
    }
}

/// Rewrite `transition` so it computes the same values without storing into
/// any handle buffer — see [`PeekShadow`].
///
/// A store a later load could reach becomes a shadow, and that load a select,
/// or the value itself where it provably reads that slot; a shadow whose store
/// did not run holds a slot no load matches. A missing proof costs speed; a wrong
/// one peeks a stale value silently.
///
/// # Errors
/// A buffer named outside an index expression, a compound store into one, or a
/// store inside a loop — each would make one shadow per store unsound, and each
/// is absent from the corpus, so the point of the check is that a new one fails
/// generation instead of peeking against a buffer it also wrote. Only stores
/// that survive [`drop_stores_no_load_reaches`] are checked: one that is not
/// emitted needs no shadow to be sound.
///
/// `slot_cast` types the slot the select compares: C indexes with plain ints and
/// passes `None`, Rust indexes with `usize` and passes `VarType::Index`, so the
/// comparison and the store agree with the subscript rather than with whatever
/// the raw index expression happens to be.
pub fn peek_transition(
    transition: &[Statement],
    buffers: &[(String, bool)],
    temps: &[(String, VarType)],
    slot_cast: Option<VarType>,
) -> Result<PeekTransition, String> {
    peek_with(transition, buffers, temps, slot_cast, &[], false, false)
}

/// [`peek_transition`] where a load equal to `unshadowed[i].0` skips the
/// select on a shadow stored at `unshadowed[i].1`.
fn peek_with(
    transition: &[Statement],
    buffers: &[(String, bool)],
    temps: &[(String, VarType)],
    slot_cast: Option<VarType>,
    unshadowed: &[(Expr, Expr)],
    hoist_wrapped: bool,
    slot_offset: bool,
) -> Result<PeekTransition, String> {
    // A peek carries nothing to the next bar, which is all `UNLIKELY` is for. Kept,
    // it can cost a call per peek: clang's hot/cold splitting marks the hinted
    // branch's unlikely target cold, and when that target is the join every path
    // reaches, the whole body is outlined.
    let transition = &rewrite_stmts(
        transition,
        &|e| match e {
            Expr::FuncCall(name, mut args) if name == crate::backends::builtins::UNLIKELY && args.len() == 1 => {
                args.remove(0)
            }
            other => other,
        },
        &Some,
    )[..];
    let bufs: BTreeMap<String, bool> = buffers.iter().map(|(n, i)| (n.clone(), *i)).collect();
    let transition = &drop_stores_no_load_reaches(transition, &bufs)[..];
    validate_peekable(transition, &bufs, 0)?;
    // After the refusals and before the shadow rewrite: the purge only removes
    // statements, so running it ahead of `validate_peekable` could turn a
    // refusal into an acceptance and flip the buffer election, and running it
    // after the rewrite would orphan the shadows `prune_dead_shadows` counts.
    let transition = &purge_dead_temp_stores(transition, temps)[..];
    let shadowed: BTreeSet<String> = buffers
        .iter()
        .map(|(n, _)| n.clone())
        .filter(|n| buffer_is_read(transition, n))
        .collect();
    let transition = &peel_last_bar(transition, &shadowed, &|_| false)[..];
    let mut rw = PeekRewrite {
        bufs: &bufs,
        shadowed: &shadowed,
        unshadowed,
        slot_cast,
        hoist_wrapped,
        slot_offset,
        armed: BTreeMap::new(),
        pending: Vec::new(),
        slot_owners: Vec::new(),
        cond_depth: 0,
        slot_exprs: Vec::new(),
        ran: Vec::new(),
        ranges: Vec::new(),
        out: PeekTransition::default(),
    };
    let body = rw.stmts(transition);
    let mut out = rw.out;
    out.body = body;
    prune_dead_shadows(&mut out);
    Ok(out)
}

/// Drop the shadows nothing selects — the tail ring push is one in every
/// function, since it exists for the NEXT bar and peek has none. Left in, each
/// would be a store to a local no one reads, which is both wasted and a
/// `-Wunused-but-set-variable` in C.
fn prune_dead_shadows(out: &mut PeekTransition) {
    let mut uses: BTreeMap<String, usize> = BTreeMap::new();
    for st in &out.body {
        walk_stmt_exprs(st, &mut |top| {
            walk_expr(top, &mut |e| {
                if let Expr::Var(v) = e {
                    *uses.entry(v.clone()).or_default() += 1;
                }
            });
        });
    }
    // One use is the shadow's own store target, so one use is no use. Judged
    // by the value: a slot local may be shared with a live shadow.
    let (live, dead): (Vec<PeekShadow>, Vec<PeekShadow>) = std::mem::take(&mut out.shadows)
        .into_iter()
        .partition(|sh| uses.get(&sh.val_var).copied().unwrap_or(0) > 1);
    out.shadows = live;
    let compared = |slot: &String| {
        let stores = count_stores(&out.body, slot);
        uses.get(slot).copied().unwrap_or(0) > stores
    };
    let unread: BTreeSet<String> = out.shadows.iter().map(|sh| sh.slot_var.clone()).filter(|s| !compared(s)).collect();
    for sh in &mut out.shadows {
        if unread.contains(&sh.slot_var) {
            sh.slot_var.clear();
        }
    }
    let live_slots: BTreeSet<&String> = out.shadows.iter().map(|sh| &sh.slot_var).collect();
    let dead: BTreeSet<String> = dead
        .iter()
        .flat_map(|sh| {
            let slot = (!live_slots.contains(&sh.slot_var)).then(|| sh.slot_var.clone());
            std::iter::once(sh.val_var.clone()).chain(slot)
        })
        .chain(unread)
        .collect();
    if !dead.is_empty() {
        out.body = drop_assignments_to(&out.body, &dead);
    }
    // Renumber so the surviving locals read `pkSlot0`, `pkSlot1`, ... rather
    // than carrying the gaps pruning or a shared slot left.
    let mut rename: BTreeMap<String, String> = BTreeMap::new();
    let mut slots = 0;
    for (k, sh) in out.shadows.iter_mut().enumerate() {
        let slot = if sh.slot_var.is_empty() {
            String::new()
        } else {
            rename
                .entry(sh.slot_var.clone())
                .or_insert_with(|| {
                    slots += 1;
                    format!("pkSlot{}", slots - 1)
                })
                .clone()
        };
        rename.insert(sh.val_var.clone(), format!("{PEEK_VALUE}{k}"));
        sh.slot_var = slot;
        sh.val_var = format!("{PEEK_VALUE}{k}");
    }
    out.body = rewrite_stmts(
        &out.body,
        &|e| match e {
            Expr::Var(ref v) => rename.get(v).map_or(e, |n| Expr::Var(n.clone())),
            other => other,
        },
        &|s| Some(s),
    );
}

fn count_stores(stmts: &[Statement], name: &str) -> usize {
    stmts
        .iter()
        .map(|s| {
            let own = usize::from(matches!(s, Statement::Assign { target: Expr::Var(v), .. } if v == name));
            own + nested_bodies(s).0.iter().map(|b| count_stores(b, name)).sum::<usize>()
        })
        .sum()
}

/// Every statement except an assignment whose target is one of `names`, with
/// the blocks that empties dropped with it.
fn drop_assignments_to(stmts: &[Statement], names: &BTreeSet<String>) -> Vec<Statement> {
    let mut out = Vec::with_capacity(stmts.len());
    for s in stmts {
        if let Statement::Assign { target: Expr::Var(v), .. } = s {
            if names.contains(v) {
                continue;
            }
        }
        let kept = match s {
            Statement::Block { body } => Statement::Block { body: drop_assignments_to(body, names) },
            Statement::If { condition, then_body, else_body, cond_comments } => Statement::If {
                condition: condition.clone(),
                then_body: drop_assignments_to(then_body, names),
                else_body: drop_assignments_to(else_body, names),
                cond_comments: cond_comments.clone(),
            },
            Statement::While { condition, body } => Statement::While {
                condition: condition.clone(),
                body: drop_assignments_to(body, names),
            },
            Statement::DoWhile { condition, body } => Statement::DoWhile {
                condition: condition.clone(),
                body: drop_assignments_to(body, names),
            },
            Statement::For { var, count, body } => Statement::For {
                var: var.clone(),
                count: count.clone(),
                body: drop_assignments_to(body, names),
            },
            Statement::ForC { init, condition, update, body } => Statement::ForC {
                init: init.clone(),
                condition: condition.clone(),
                update: update.clone(),
                body: drop_assignments_to(body, names),
            },
            Statement::Switch { expr, cases, default } => Statement::Switch {
                expr: expr.clone(),
                cases: cases
                    .iter()
                    .map(|(l, b)| (l.clone(), drop_assignments_to(b, names)))
                    .collect(),
                default: drop_assignments_to(default, names),
            },
            other => other.clone(),
        };
        if emptied_by_deletion(&kept) {
            continue;
        }
        out.push(kept);
    }
    out
}

fn validate_peekable(
    stmts: &[Statement],
    bufs: &BTreeMap<String, bool>,
    loop_depth: usize,
) -> Result<(), String> {
    for s in stmts {
        if let Statement::Assign { target: Expr::ArrayAccess(n, idx), value, compound } = s {
            if bufs.contains_key(n) {
                if *compound {
                    return Err(format!("peek: compound store into buffer `{n}`"));
                }
                if loop_depth > 0 {
                    return Err(format!("peek: store into buffer `{n}` inside a loop"));
                }
                // A store is either carried in a shadow or, when nothing loads
                // it back, dropped — and dropping it drops whatever it moved.
                if has_side_effect(idx) || has_side_effect(value) {
                    return Err(format!(
                        "peek: store into buffer `{n}` moves a counter, which a dropped store would lose"
                    ));
                }
            }
        }
        if let Some(n) = escaping_buffer(s, bufs) {
            return Err(format!("peek: buffer `{n}` escapes or is written outside a plain store"));
        }
        let (inner, crosses_loop) = nested_bodies(s);
        let d = if crosses_loop { loop_depth + 1 } else { loop_depth };
        for b in inner {
            validate_peekable(b, bufs, d)?;
        }
    }
    Ok(())
}

/// Scalars and integer arithmetic only: a value that stays the same while none
/// of the names in it is reassigned.
fn is_scalar_arith(e: &Expr) -> bool {
    match e {
        Expr::Var(_) | Expr::IntLiteral(_) => true,
        Expr::BinOp(l, BinOp::Add | BinOp::Sub | BinOp::Mul, r) => is_scalar_arith(l) && is_scalar_arith(r),
        Expr::Cast(_, i) => is_scalar_arith(i),
        _ => false,
    }
}

/// Forget every remembered expression that reads a name in `written`.
fn forget_reading<T>(known: &mut [Option<(Expr, T)>], written: &BTreeSet<String>) {
    for k in known {
        if k.as_ref().is_some_and(|(e, _)| {
            let mut names = BTreeSet::new();
            expr_var_names(e, &mut names);
            !names.is_disjoint(written)
        }) {
            *k = None;
        }
    }
}

/// Every name `stmts` may write, nested bodies and loop headers included.
fn names_written(stmts: &[Statement]) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    for_each_stmt(stmts, &mut |s| {
        own_writes(s, &mut |t| {
            if let Expr::Var(v) = t {
                out.insert(v.clone());
            }
        });
        if let Statement::VarDecl { name, .. } | Statement::For { var: name, .. } = s {
            out.insert(name.clone());
        }
    });
    out
}

/// `list` with each rescan up to the bar just stored split before that bar: only
/// the last pass can load its slot, so the others need no test for it. Not for a
/// counted loop, a rare rebuild whose second body slows the path that skips it.
/// `read_later`: whether what runs after `list` reads a name `list` left there.
fn peel_last_bar(list: &[Statement], shadowed: &BTreeSet<String>, read_later: &dyn Fn(&str) -> bool) -> Vec<Statement> {
    list.iter()
        .enumerate()
        .map(|(k, s)| {
            let rest = &list[k + 1..];
            let after = |v: &str| read_next(rest, v).unwrap_or_else(|| read_later(v));
            let inner = |b: &[Statement]| peel_last_bar(b, shadowed, &after);
            match s {
                Statement::Block { body } => Statement::Block { body: inner(body) },
                Statement::If { condition, then_body, else_body, cond_comments } => Statement::If {
                    condition: condition.clone(),
                    then_body: inner(then_body),
                    else_body: inner(else_body),
                    cond_comments: cond_comments.clone(),
                },
                _ => peeled(s, shadowed, &after).unwrap_or_else(|| s.clone()),
            }
        })
        .collect()
}

/// Whether `list` reads `v` before it writes it, over every path; `None` where
/// some path does neither.
fn read_next(list: &[Statement], v: &str) -> Option<bool> {
    let named = |e: &Expr| {
        let mut names = BTreeSet::new();
        expr_var_names(e, &mut names);
        names.contains(v)
    };
    list.iter().find_map(|s| match s {
        Statement::Assign { target: Expr::Var(t), value, compound: false } => (named(value) || t == v).then(|| named(value)),
        Statement::Block { body } => read_next(body, v),
        Statement::If { condition, .. } if named(condition) => Some(true),
        Statement::If { then_body, else_body, .. } => match (read_next(then_body, v), read_next(else_body, v)) {
            (Some(true), _) | (_, Some(true)) => Some(true),
            (Some(false), Some(false)) => Some(false),
            _ => None,
        },
        _ => {
            let mut mentioned = BTreeSet::new();
            stmt_var_names(s, &mut mentioned);
            mentioned.contains(v).then_some(true)
        }
    })
}

/// `s` with its last pass apart, where `s` is `while (++j <= T)` and loads
/// `shadowed` buffers at `j & M` alone.
fn peeled(s: &Statement, shadowed: &BTreeSet<String>, read_after: &dyn Fn(&str) -> bool) -> Option<Statement> {
    let Statement::While { condition: Expr::BinOp(step, BinOp::LessEq, last), body } = s else { return None };
    let Expr::PreIncrement(j) = step.as_ref() else { return None };
    let short = Statement::While { condition: Expr::BinOp(step.clone(), BinOp::Less, last.clone()), body: body.clone() };
    let Expr::Var(name) = j.as_ref() else { return None };
    let leaves = |s: &Statement| matches!(s, Statement::Break | Statement::Continue | Statement::Return { .. });
    let mut whole = true;
    for_each_stmt(body, &mut |s| whole &= !leaves(s));
    let mut masks = BTreeSet::new();
    let mut fixed = BTreeSet::from([name.clone()]);
    expr_var_names(last, &mut fixed);
    for st in body {
        walk_stmt_exprs(st, &mut |top| {
            walk_expr(top, &mut |e| {
                if let Expr::ArrayAccess(b, idx) = e {
                    if shadowed.contains(b) {
                        match idx.as_ref() {
                            Expr::BinOp(l, BinOp::BitwiseAnd, m) if l == j && is_scalar_arith(m) => {
                                expr_var_names(m, &mut fixed);
                                masks.insert(format!("{m:?}"));
                            }
                            _ => whole = false,
                        }
                    }
                }
            });
        });
    }
    if !whole || masks.is_empty() || !is_scalar_arith(last) || !names_written(body).is_disjoint(&fixed) || read_after(name) {
        return None;
    }
    let at_last = rewrite_stmts(
        body,
        &|e| match e {
            Expr::ArrayAccess(b, idx) if shadowed.contains(&b) => match *idx {
                Expr::BinOp(_, op, m) => Expr::ArrayAccess(b, Box::new(Expr::BinOp(last.clone(), op, m))),
                other => Expr::ArrayAccess(b, Box::new(other)),
            },
            other => other,
        },
        &Some,
    );
    let last_pass = Statement::If {
        condition: Expr::BinOp(j.clone(), BinOp::LessEq, last.clone()),
        then_body: at_last,
        else_body: Vec::new(),
        cond_comments: Vec::new(),
    };
    Some(Statement::Block { body: vec![short, last_pass] })
}

/// `(j, L, U)` for `for (j = L; j < U; j += 1)` whose body never writes `j`.
/// `U` may still move: a slot equal to it is trusted only because entering the
/// loop forgot every slot naming something the loop writes. The IR spells
/// `j += 1` and `j++` alike as `j = j + 1`.
fn counted_range(init: &Statement, condition: &Expr, update: &Statement, body: &[Statement]) -> Option<(String, Expr, Expr)> {
    let Statement::Assign { target: Expr::Var(j), value: from, compound: false } = init else {
        return None;
    };
    let Expr::BinOp(l, BinOp::Less, below) = condition else {
        return None;
    };
    let jv = Expr::Var(j.clone());
    let next = Expr::BinOp(Box::new(jv.clone()), BinOp::Add, Box::new(Expr::IntLiteral(1)));
    let steps = matches!(update, Statement::Assign { target, value, .. } if *target == jv && *value == next);
    if **l != jv || !steps || !is_scalar_arith(from) || !is_scalar_arith(below) {
        return None;
    }
    if names_written(body).contains(j) {
        return None;
    }
    Some((j.clone(), from.clone(), (**below).clone()))
}

struct PeekRewrite<'a> {
    bufs: &'a BTreeMap<String, bool>,
    shadowed: &'a BTreeSet<String>,
    /// `(load, slot)`: that exact load never reads the shadow stored at `slot`.
    unshadowed: &'a [(Expr, Expr)],
    slot_cast: Option<VarType>,
    hoist_wrapped: bool,
    slot_offset: bool,
    /// Buffer -> indices into `out.shadows` whose store may have run.
    armed: BTreeMap<String, Vec<usize>>,
    /// Slot loads hoisted out of the statement being rewritten.
    pending: Vec<Statement>,
    /// Slot expressions stored to by the plain statements of the list being
    /// rewritten since its last control statement, with the shadow whose
    /// `slot_var` holds them. A later store to the same slot there shares that
    /// local. Sound because no load of the later store's ring can run after
    /// the earlier store and before the later one has run too: then the one
    /// seed stands for both. `None` once a name the slot reads may have been
    /// written since. A nested body starts empty: its entry runs after header
    /// writes and its loop runs again, so only siblings may share a local.
    slot_owners: Vec<Option<(Expr, usize)>>,
    /// How many conditional operands deep the expression walk is. A hoist
    /// evaluates its index where the statement begins, so it is sound only at
    /// depth 0 — inside a ternary arm it would run an index the original
    /// skipped, and the one index that needs hoisting moves a counter.
    cond_depth: usize,
    /// Per shadow, the index expression its store used, while it is a pure
    /// function of scalars nothing has reassigned since; `None` once it is not.
    slot_exprs: Vec<Option<Expr>>,
    /// Per shadow, whether its store has run wherever the walk now stands.
    ran: Vec<bool>,
    /// The enclosing [`counted_range`]s, innermost last.
    ranges: Vec<(String, Option<Expr>, Expr)>,
    out: PeekTransition,
}

impl PeekRewrite<'_> {
    fn stmts(&mut self, list: &[Statement]) -> Vec<Statement> {
        let mut out = Vec::with_capacity(list.len());
        let enclosing_slots = std::mem::take(&mut self.slot_owners);
        for s in list {
            let outer = std::mem::take(&mut self.pending);
            let rewritten = self.stmt(s);
            let hoisted = std::mem::replace(&mut self.pending, outer);
            let written = names_written(std::slice::from_ref(s));
            if matches!(s, Statement::Assign { .. } | Statement::VarDecl { .. } | Statement::Expr(_)) {
                forget_reading(&mut self.slot_owners, &written);
            } else {
                self.slot_owners.clear();
            }
            if matches!(&rewritten, Statement::Block { body } if body.is_empty()) {
                debug_assert!(hoisted.is_empty(), "a dropped store hoists nothing");
                continue;
            }
            if hoisted.is_empty() {
                out.push(rewritten);
            } else {
                let mut body = hoisted;
                body.push(rewritten);
                out.push(Statement::Block { body });
            }
        }
        self.slot_owners = enclosing_slots;
        out
    }

    /// Statements that may not run: past them, no store of theirs is sure to have.
    fn maybe(&mut self, list: &[Statement]) -> Vec<Statement> {
        let known = self.ran.len();
        let out = self.stmts(list);
        self.ran[known..].fill(false);
        out
    }

    /// Rewrite arms from the same entry state and union what they arm, so one
    /// arm's store never arms a read on the other.
    fn arms(&mut self, arms: Vec<&[Statement]>) -> Vec<Vec<Statement>> {
        let entry = self.armed.clone();
        let mut merged: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        let mut out = Vec::with_capacity(arms.len());
        for arm in arms {
            self.armed.clone_from(&entry);
            out.push(self.maybe(arm));
            self.end_scope(arm);
            for (k, v) in std::mem::take(&mut self.armed) {
                let e = merged.entry(k).or_default();
                for i in v {
                    if !e.contains(&i) {
                        e.push(i);
                    }
                }
            }
        }
        for v in merged.values_mut() {
            v.sort_unstable();
        }
        self.armed = merged;
        out
    }

    fn stmt(&mut self, s: &Statement) -> Statement {
        match s {
            Statement::Assign { target: Expr::ArrayAccess(buf, idx), value, compound }
                if self.bufs.contains_key(buf) =>
            {
                debug_assert!(!*compound, "validated away");
                self.store(buf, idx, value)
            }
            Statement::Assign { target, value, compound } => {
                if let Expr::Var(v) = target {
                    self.reassigned(v);
                }
                Statement::Assign {
                    target: self.expr(target),
                    value: self.expr(value),
                    compound: *compound,
                }
            }
            Statement::VarDecl { var_type, name, init } => {
                self.reassigned(name);
                Statement::VarDecl {
                    var_type: var_type.clone(),
                    name: name.clone(),
                    init: init.as_ref().map(|e| self.expr(e)),
                }
            }
            Statement::Return { value } => Statement::Return {
                value: value.as_ref().map(|e| self.expr(e)),
            },
            Statement::Expr(e) => Statement::Expr(self.expr(e)),
            Statement::While { condition, body } => {
                self.forget_written(s);
                let range = match condition {
                    Expr::BinOp(l, BinOp::Less, below) if is_scalar_arith(below) => match l.as_ref() {
                        Expr::PreIncrement(j) => match j.as_ref() {
                            Expr::Var(j) if !names_written(body).contains(j) => Some((j.clone(), None, (**below).clone())),
                            _ => None,
                        },
                        _ => None,
                    },
                    _ => None,
                };
                let condition = self.conditional_expr(condition);
                let pushed = range.is_some();
                self.ranges.extend(range);
                let body = self.maybe(body);
                if pushed {
                    self.ranges.pop();
                }
                Statement::While { condition, body }
            }
            Statement::DoWhile { condition, body } => {
                self.forget_written(s);
                Statement::DoWhile { condition: self.conditional_expr(condition), body: self.maybe(body) }
            }
            Statement::For { var, count, body } => {
                self.reassigned(var);
                self.forget_written(s);
                Statement::For { var: var.clone(), count: self.expr(count), body: self.maybe(body) }
            }
            Statement::ForC { init, condition, update, body } => {
                self.forget_written(s);
                self.for_c(init, condition, update, body)
            }
            Statement::If { condition, then_body, else_body, cond_comments } => {
                let condition = self.expr(condition);
                let mut arms = self.arms(vec![then_body, else_body]);
                let else_body = arms.pop().unwrap_or_default();
                let then_body = arms.pop().unwrap_or_default();
                Statement::If { condition, then_body, else_body, cond_comments: cond_comments.clone() }
            }
            Statement::Switch { expr, cases, default } => {
                let expr = self.expr(expr);
                let mut lists: Vec<&[Statement]> = cases.iter().map(|(_, b)| b.as_slice()).collect();
                lists.push(default.as_slice());
                let mut arms = self.arms(lists);
                let default = arms.pop().unwrap_or_default();
                let cases = cases
                    .iter()
                    .map(|(l, _)| l.clone())
                    .zip(arms)
                    .collect();
                Statement::Switch { expr, cases, default }
            }
            Statement::Block { body } => self.block(body),
            other => other.clone(),
        }
    }

    /// A ring store becomes a shadow: the slot it targets and the value it
    /// would write, for the loads after it to select.
    fn store(&mut self, buf: &str, idx: &Expr, value: &Expr) -> Statement {
        let masked = matches!(idx, Expr::BinOp(l, BinOp::BitwiseAnd, r)
            if is_scalar_arith(l) && is_scalar_arith(r));
        let slot_expr = (is_scalar_arith(idx) || masked).then(|| idx.clone());
        let idx = self.expr(idx);
        let value = self.expr(value);
        if !self.shadowed.contains(buf) {
            // Nothing loads this buffer: the store is the whole of what
            // the bar was kept for, and peek keeps nothing.
            return Statement::Block { body: Vec::new() };
        }
        let k = self.out.shadows.len();
        let owner = slot_expr
            .as_ref()
            .and_then(|e| self.slot_owners.iter().flatten().find(|(o, _)| o == e).map(|&(_, j)| j));
        let sh = PeekShadow {
            buf: buf.to_string(),
            slot_var: owner.map_or_else(|| format!("pkSlot{k}"), |j| self.out.shadows[j].slot_var.clone()),
            val_var: format!("{PEEK_VALUE}{k}"),
            int_elem: self.bufs[buf],
        };
        let mut stmts = Vec::with_capacity(2);
        if owner.is_none() {
            stmts.push(Statement::Assign {
                target: Expr::Var(sh.slot_var.clone()),
                value: self.as_slot(idx),
                compound: false,
            });
            if let Some(e) = &slot_expr {
                self.slot_owners.push(Some((e.clone(), k)));
            }
        }
        stmts.push(Statement::Assign { target: Expr::Var(sh.val_var.clone()), value, compound: false });
        self.out.shadows.push(sh);
        self.slot_exprs.push(slot_expr);
        self.ran.push(true);
        self.armed.entry(buf.to_string()).or_default().push(k);
        Statement::Block { body: stmts }
    }

    fn block(&mut self, body: &[Statement]) -> Statement {
        let out = self.stmts(body);
        self.end_scope(body);
        Statement::Block { body: out }
    }

    /// A scope's own declarations end with it: a slot naming one names a
    /// variable the code after the scope cannot see.
    fn end_scope(&mut self, list: &[Statement]) {
        for s in list {
            if let Statement::VarDecl { name, .. } = s {
                self.reassigned(name);
            }
        }
    }

    fn for_c(&mut self, init: &Statement, condition: &Expr, update: &Statement, body: &[Statement]) -> Statement {
        let range = counted_range(init, condition, update, body);
        let init = Box::new(self.stmt(init));
        let condition = self.conditional_expr(condition);
        self.cond_depth += 1;
        let update = Box::new(self.stmt(update));
        self.cond_depth -= 1;
        let pushed = range.is_some();
        self.ranges.extend(range.map(|(j, from, below)| (j, Some(from), below)));
        let body = self.maybe(body);
        if pushed {
            self.ranges.pop();
        }
        Statement::ForC { init, condition, update, body }
    }

    /// Forget every slot expression that reads `v`.
    fn reassigned(&mut self, v: &str) {
        for slot in &mut self.slot_exprs {
            if slot.as_ref().is_some_and(|e| {
                let mut names = BTreeSet::new();
                expr_var_names(e, &mut names);
                names.contains(v)
            }) {
                *slot = None;
            }
        }
    }

    /// A loop's header and body run again after its writes, so no load anywhere
    /// in it may trust a slot that names what the loop writes.
    fn forget_written(&mut self, lp: &Statement) {
        for v in names_written(std::slice::from_ref(lp)) {
            self.reassigned(&v);
        }
    }

    /// A load that cannot land on shadow `k`'s slot, so its select would never
    /// pick the shadow though a compiler keeps it: `buf[j]` inside
    /// `for (j = L; j < U; ...)` with `U` being the slot or `L` one past it, or
    /// `buf[j & M]` in `while (++j < U)` with the slot `U & M`. A bar before `U` masks to that
    /// slot only once the store took its place, and the update, which stores
    /// first too, would then load the wrong bar.
    fn slot_excluded(&self, idx: &Expr, k: usize) -> bool {
        let Some(Some(slot)) = self.slot_exprs.get(k) else {
            return false;
        };
        let range = |j: &str| self.ranges.iter().rev().find(|(v, _, _)| v == j);
        match (idx, slot) {
            (Expr::Var(j), _) => range(j).is_some_and(|(_, from, below)| {
                let after = Expr::BinOp(Box::new(slot.clone()), BinOp::Add, Box::new(Expr::IntLiteral(1)));
                below == slot || *from == Some(after)
            }),
            (Expr::BinOp(j, BinOp::BitwiseAnd, m), Expr::BinOp(at, BinOp::BitwiseAnd, slot_mask)) if m == slot_mask => {
                matches!(j.as_ref(), Expr::Var(j) if range(j).is_some_and(|(_, from, below)| from.is_none() && below == at.as_ref()))
            }
            _ => false,
        }
    }

    fn never_lands(&self, load: &Expr, k: usize) -> bool {
        let Some(Some(slot)) = self.slot_exprs.get(k) else {
            return false;
        };
        self.unshadowed.iter().any(|(l, s)| l == load && s == slot)
    }

    /// The last of `armed` whose store ran at the slot `idx` loads: the load is
    /// that store's value unless a later one hits, so it and those before it go.
    fn take_landed(&self, armed: &mut Vec<usize>, idx: &Expr) -> Option<usize> {
        let at = armed
            .iter()
            .rposition(|&k| self.ran[k] && !self.out.shadows[k].int_elem && self.slot_exprs[k].as_ref() == Some(idx))?;
        armed.drain(..=at).next_back()
    }

    /// An index as the SLOT type — what the subscript would coerce it to.
    fn as_slot(&self, e: Expr) -> Expr {
        match &self.slot_cast {
            Some(t) => Expr::Cast(t.clone(), Box::new(e)),
            None => e,
        }
    }

    /// An expression a loop re-evaluates. A hoist lands where the STATEMENT
    /// begins, so it would run a counter-moving index once for a whole loop
    /// that ran it per iteration — the same unsoundness a ternary arm has.
    fn conditional_expr(&mut self, e: &Expr) -> Expr {
        self.cond_depth += 1;
        let out = self.expr(e);
        self.cond_depth -= 1;
        out
    }

    /// Replace every load a store could reach with that store's shadow. A
    /// select's `then` arm stays the array access, so that an FMA site is decided
    /// as it is on the original expression.
    #[allow(clippy::too_many_lines)]
    fn expr(&mut self, e: &Expr) -> Expr {
        match e {
            Expr::ArrayAccess(name, idx) => {
                let mut armed = self.armed.get(name).cloned().unwrap_or_default();
                armed.retain(|&k| !self.slot_excluded(idx, k) && !self.never_lands(e, k));
                let landed = self.take_landed(&mut armed, idx);
                if let (Some(k), true) = (landed, armed.is_empty()) {
                    return Expr::Var(self.out.shadows[k].val_var.clone());
                }
                let idx = self.expr(idx);
                if armed.is_empty() {
                    return Expr::ArrayAccess(name.clone(), Box::new(idx));
                }
                // The select names the index twice, so a load that moves a
                // counter has to move it once, before the comparison; a wrapped
                // ring index is hoisted too where the hoist runs exactly when
                // the load would.
                let wrapped = self.hoist_wrapped && matches!(idx, Expr::Ternary(..));
                let hoisted = has_side_effect(&idx) || (wrapped && self.cond_depth == 0);
                let idx = if hoisted {
                    assert_eq!(
                        self.cond_depth, 0,
                        "peek: a load of `{name}` moves a counter from inside a \
                         conditional operand, where hoisting it would run an index \
                         the original skipped"
                    );
                    let slot = self.as_slot(idx);
                    let t = format!("pkIdx{}", self.out.slot_temps.len());
                    self.out.slot_temps.push(t.clone());
                    self.pending.push(Statement::Assign {
                        target: Expr::Var(t.clone()),
                        value: slot,
                        compound: false,
                    });
                    Expr::Var(t)
                } else {
                    idx
                };
                let mut out = match landed {
                    Some(k) => Expr::Var(self.out.shadows[k].val_var.clone()),
                    None => Expr::ArrayAccess(name.clone(), Box::new(idx.clone())),
                };
                for k in armed {
                    let sh = &self.out.shadows[k];
                    let (at, slot) = match &idx {
                        Expr::BinOp(l, BinOp::Sub, i) if self.slot_offset && self.ran[k] && self.slot_exprs[k].as_ref() == Some(l.as_ref()) => (i.as_ref().clone(), Expr::IntLiteral(0)),
                        _ if hoisted => (idx.clone(), Expr::Var(sh.slot_var.clone())),
                        _ => (self.as_slot(idx.clone()), Expr::Var(sh.slot_var.clone())),
                    };
                    out = Expr::Ternary(
                        Box::new(Expr::BinOp(Box::new(at), BinOp::NotEq, Box::new(slot))),
                        Box::new(out),
                        Box::new(Expr::Var(sh.val_var.clone())),
                    );
                }
                out
            }
            Expr::BinOp(l, op, r) => {
                let l = self.expr(l);
                let short_circuit = matches!(op, BinOp::And | BinOp::Or);
                if short_circuit {
                    self.cond_depth += 1;
                }
                let r = self.expr(r);
                if short_circuit {
                    self.cond_depth -= 1;
                }
                Expr::BinOp(Box::new(l), op.clone(), Box::new(r))
            }
            Expr::Cast(t, i) => Expr::Cast(t.clone(), Box::new(self.expr(i))),
            Expr::Not(i) => Expr::Not(Box::new(self.expr(i))),
            Expr::BitwiseNot(i) => Expr::BitwiseNot(Box::new(self.expr(i))),
            Expr::Neg(i) => Expr::Neg(Box::new(self.expr(i))),
            Expr::AddressOf(i) => {
                if let Expr::Var(v) = &**i {
                    self.reassigned(v);
                }
                Expr::AddressOf(Box::new(self.expr(i)))
            }
            Expr::PostIncrement(i) | Expr::PostDecrement(i) | Expr::PreIncrement(i) | Expr::PreDecrement(i) => {
                if let Expr::Var(v) = &**i {
                    self.reassigned(v);
                }
                let inner = Box::new(self.expr(i));
                match e {
                    Expr::PostIncrement(_) => Expr::PostIncrement(inner),
                    Expr::PostDecrement(_) => Expr::PostDecrement(inner),
                    Expr::PreIncrement(_) => Expr::PreIncrement(inner),
                    _ => Expr::PreDecrement(inner),
                }
            }
            Expr::FuncCall(n, args) => {
                Expr::FuncCall(n.clone(), args.iter().map(|a| self.expr(a)).collect())
            }
            Expr::Ternary(c, t, f) => {
                let c = self.expr(c);
                self.cond_depth += 1;
                let t = self.expr(t);
                let f = self.expr(f);
                self.cond_depth -= 1;
                Expr::Ternary(Box::new(c), Box::new(t), Box::new(f))
            }
            Expr::Literal(_) | Expr::IntLiteral(_) | Expr::Var(_) | Expr::PointerDeref(_) => e.clone(),
        }
    }
}

#[cfg(test)]
mod tests {


    #[test]
    fn every_name_a_delay_line_renders_is_reserved() {
        let (p, c) = lag_hoist_locals(0);
        let names = [
            lag_line_field(0, LineField::Buf),
            lag_line_field(0, LineField::Pos),
            lag_line_field(0, LineField::Cap),
            lag_line_field(0, LineField::Back(0)),
            lag_tap_local(0, 0),
            lag_in_local(0),
            p,
            c,
            lag_cap_local(0),
            lag_pos_local(0),
            lag_nb_local(0),
            lag_depth_local(0, 0),
            lag_seed_index(0),
        ];
        for n in &names {
            assert!(is_lag_name(n), "{n} is rendered but not reserved");
        }
        assert!(!is_lag_name("lagged"));
    }

    // ---- peek_transition -------------------------------------------------

    fn buf_store(buf: &str, idx: Expr, value: Expr) -> Statement {
        Statement::Assign {
            target: Expr::ArrayAccess(buf.into(), Box::new(idx)),
            value,
            compound: false,
        }
    }

    fn pk(stmts: &[Statement]) -> PeekTransition {
        peek_transition(stmts, &[("buf".to_string(), false)], &[], None).expect("peekable")
    }

    fn pk2(stmts: &[Statement]) -> PeekTransition {
        let bufs = [("hi".to_string(), false), ("lo".to_string(), false)];
        peek_transition(stmts, &bufs, &[], None).expect("peekable")
    }

    fn load(dst: &str, buf: &str) -> Statement {
        Statement::Assign {
            target: Expr::Var(dst.into()),
            value: Expr::ArrayAccess(buf.into(), Box::new(Expr::Var("i".into()))),
            compound: false,
        }
    }

    fn pos() -> Expr {
        Expr::Var("pos".into())
    }

    fn slot_stores(out: &PeekTransition) -> usize {
        let mut n = 0;
        for_each_stmt(&out.body, &mut |s| {
            if matches!(s, Statement::Assign { target: Expr::Var(v), .. } if v.starts_with("pkSlot")) {
                n += 1;
            }
        });
        n
    }

    /// Two rings pushed at one position by neighbouring statements: every path
    /// runs both stores or neither, so one slot local stands for both.
    #[test]
    fn rings_stored_side_by_side_at_one_slot_share_its_local() {
        let out = pk2(&[
            buf_store("hi", pos(), Expr::Var("h".into())),
            buf_store("lo", pos(), Expr::Var("l".into())),
            load("a", "hi"),
            load("b", "lo"),
        ]);
        let slots: Vec<&str> = out.shadows.iter().map(|sh| sh.slot_var.as_str()).collect();
        assert_eq!(slots, ["pkSlot0", "pkSlot0"]);
        assert_eq!(slot_stores(&out), 1, "{:?}", out.body);
        assert!(declares_slot(&out.shadows, 0) && !declares_slot(&out.shadows, 1));
    }

    /// A store only one path runs must keep its own slot: shared, the other
    /// path would match the first ring's slot and read a value never stored.
    #[test]
    fn a_ring_stored_on_some_paths_keeps_its_own_slot() {
        let cond = Statement::If {
            condition: Expr::Var("c".into()),
            then_body: vec![buf_store("lo", pos(), Expr::Var("l".into()))],
            else_body: Vec::new(),
            cond_comments: Vec::new(),
        };
        for between in [Vec::new(), vec![Statement::If {
            condition: Expr::Var("c".into()),
            then_body: vec![Statement::Return { value: None }],
            else_body: Vec::new(),
            cond_comments: Vec::new(),
        }]] {
            let second = if between.is_empty() { cond.clone() } else { buf_store("lo", pos(), Expr::Var("l".into())) };
            let mut body = vec![buf_store("hi", pos(), Expr::Var("h".into()))];
            body.extend(between);
            body.extend([second, load("a", "hi"), load("b", "lo")]);
            let out = pk2(&body);
            let slots: Vec<&str> = out.shadows.iter().map(|sh| sh.slot_var.as_str()).collect();
            assert_eq!(slots, ["pkSlot0", "pkSlot1"], "{:?}", out.body);
        }
    }

    /// The slot expression is only the same slot while nothing it reads moves.
    #[test]
    fn a_ring_stored_after_its_position_moved_keeps_its_own_slot() {
        for moves in [
            Statement::Assign { target: pos(), value: Expr::IntLiteral(0), compound: false },
            Statement::Expr(Expr::PostIncrement(Box::new(pos()))),
        ] {
            let out = pk2(&[
                buf_store("hi", pos(), Expr::Var("h".into())),
                moves,
                buf_store("lo", pos(), Expr::Var("l".into())),
                load("a", "hi"),
                load("b", "lo"),
            ]);
            let slots: Vec<&str> = out.shadows.iter().map(|sh| sh.slot_var.as_str()).collect();
            assert_eq!(slots, ["pkSlot0", "pkSlot1"]);
        }
    }

    /// The first ring's shadow may be dead while the second, sharing its slot
    /// local, is live: the slot store stays and takes the first number.
    #[test]
    fn a_shared_slot_outlives_the_dead_shadow_that_declared_it() {
        let j = || Expr::Var("j".into());
        // Every `hi` load sits below the slot, so none selects its shadow.
        let below_slot = Statement::ForC {
            init: Box::new(Statement::Assign { target: j(), value: Expr::IntLiteral(0), compound: false }),
            condition: Expr::BinOp(Box::new(j()), BinOp::Less, Box::new(pos())),
            update: Box::new(Statement::Assign {
                target: j(),
                value: Expr::BinOp(Box::new(j()), BinOp::Add, Box::new(Expr::IntLiteral(1))),
                compound: false,
            }),
            body: vec![Statement::Assign {
                target: Expr::Var("a".into()),
                value: Expr::ArrayAccess("hi".into(), Box::new(j())),
                compound: true,
            }],
        };
        let out = pk2(&[
            buf_store("hi", pos(), Expr::Var("h".into())),
            buf_store("lo", pos(), Expr::Var("l".into())),
            below_slot,
            load("b", "lo"),
        ]);
        assert_eq!(out.shadows.len(), 1, "{:?}", out.shadows);
        assert_eq!((out.shadows[0].slot_var.as_str(), out.shadows[0].val_var.as_str()), ("pkSlot0", "pkVal0"));
        assert_eq!(slot_stores(&out), 1, "{:?}", out.body);
        assert!(declares_slot(&out.shadows, 0));
    }

    /// The tail ring push: kept for the NEXT bar, and peek has none.
    #[test]
    fn a_store_no_load_can_reach_is_deleted_not_shadowed() {
        let out = pk(&[
            Statement::Assign {
                target: Expr::Var("acc".into()),
                value: Expr::ArrayAccess("buf".into(), Box::new(Expr::Var("pos".into()))),
                compound: true,
            },
            buf_store("buf", Expr::Var("pos".into()), Expr::Var("bar".into())),
        ]);
        assert!(out.shadows.is_empty(), "no shadow: {:?}", out.shadows);
        assert_eq!(out.body.len(), 1, "the store is gone: {:?}", out.body);
        assert!(
            matches!(&out.body[0], Statement::Assign { value: Expr::ArrayAccess(..), .. }),
            "the load ahead of it is untouched: {:?}", out.body[0]
        );
    }

    /// The `cap == 0` guard: its store IS loaded back this bar, so it becomes a
    /// shadow and the load becomes a select — with the array in the THEN arm,
    /// which is what keeps the operand's FMA classification identical.
    #[test]
    fn a_store_a_load_can_reach_becomes_a_shadow_and_a_select() {
        let out = pk(&[
            buf_store("buf", Expr::IntLiteral(0), Expr::Var("bar".into())),
            Statement::Assign {
                target: Expr::Var("acc".into()),
                value: Expr::ArrayAccess("buf".into(), Box::new(Expr::Var("pos".into()))),
                compound: false,
            },
        ]);
        assert_eq!(out.shadows.len(), 1);
        assert_eq!(out.shadows[0].slot_var, "pkSlot0");
        let Statement::Assign { value: Expr::Ternary(cond, then, els), .. } = &out.body[1] else {
            panic!("the load is a select: {:?}", out.body[1])
        };
        assert!(
            matches!(then.as_ref(), Expr::ArrayAccess(n, _) if n == "buf"),
            "the array stays in the THEN arm: {then:?}"
        );
        assert_eq!(els.as_ref(), &Expr::Var("pkVal0".into()));
        assert!(
            matches!(cond.as_ref(), Expr::BinOp(_, BinOp::NotEq, r) if **r == Expr::Var("pkSlot0".into())),
            "compared against the slot the store targeted: {cond:?}"
        );
    }

    fn sum_loop(lo: Expr, hi: Expr) -> Statement {
        let j = || Expr::Var("j".into());
        Statement::ForC {
            init: Box::new(Statement::Assign { target: j(), value: lo, compound: false }),
            condition: Expr::BinOp(Box::new(j()), BinOp::Less, Box::new(hi)),
            update: Box::new(Statement::Assign {
                target: j(),
                value: Expr::BinOp(Box::new(j()), BinOp::Add, Box::new(Expr::IntLiteral(1))),
                compound: true,
            }),
            body: vec![Statement::Assign {
                target: Expr::Var("acc".into()),
                value: Expr::ArrayAccess("buf".into(), Box::new(j())),
                compound: true,
            }],
        }
    }

    fn loads_bare(body: &[Statement]) -> bool {
        body.iter().any(|s| matches!(s, Statement::ForC { .. }))
            && body.iter().all(|s| match s {
            Statement::ForC { body, .. } => {
                matches!(&body[0], Statement::Assign { value: Expr::ArrayAccess(..), .. })
            }
            _ => true,
        })
    }

    /// CCI sums the ring around the slot it just stored: a loop ending at that
    /// slot, or starting one past it, never loads it, so its load needs no select.
    #[test]
    fn a_loop_whose_bounds_exclude_the_slot_loads_bare() {
        let pos = || Expr::Var("pos".into());
        let past = Expr::BinOp(Box::new(pos()), BinOp::Add, Box::new(Expr::IntLiteral(1)));
        let out = pk(&[
            buf_store("buf", pos(), Expr::Var("bar".into())),
            sum_loop(Expr::IntLiteral(0), pos()),
            sum_loop(past, Expr::Var("n".into())),
        ]);
        assert!(loads_bare(&out.body), "no select: {:?}", out.body);
        assert!(out.shadows.is_empty(), "the unselected shadow is pruned: {:?}", out.shadows);

        let whole = pk(&[
            buf_store("buf", pos(), Expr::Var("bar".into())),
            sum_loop(Expr::IntLiteral(0), Expr::Var("n".into())),
        ]);
        assert!(!loads_bare(&whole.body), "a loop over the whole ring keeps the select");

        let moved = pk(&[
            buf_store("buf", pos(), Expr::Var("bar".into())),
            Statement::Assign {
                target: pos(),
                value: Expr::BinOp(Box::new(pos()), BinOp::Add, Box::new(Expr::IntLiteral(1))),
                compound: false,
            },
            sum_loop(Expr::IntLiteral(0), pos()),
        ]);
        assert!(!loads_bare(&moved.body), "a bound read after the slot moved keeps the select");

        let mut counter_moved = sum_loop(Expr::IntLiteral(0), pos());
        if let Statement::ForC { body, .. } = &mut counter_moved {
            body.push(Statement::Assign { target: Expr::Var("j".into()), value: pos(), compound: false });
        }
        let counter = pk(&[buf_store("buf", pos(), Expr::Var("bar".into())), counter_moved]);
        assert!(!loads_bare(&counter.body), "a counter the body writes proves no range");
    }

    /// A slot a loop moves is not the slot its next iteration's loads face:
    /// every name the loop writes, anywhere in it, voids the proof up front.
    #[test]
    fn a_slot_a_loop_or_a_redeclaration_moves_keeps_its_select() {
        let pos = || Expr::Var("pos".into());
        let bump = Statement::Assign {
            target: pos(),
            value: Expr::BinOp(Box::new(pos()), BinOp::Add, Box::new(Expr::IntLiteral(1))),
            compound: false,
        };
        let inner_selects = |out: &PeekTransition| {
            let mut n = 0;
            for st in &out.body {
                walk_stmt_exprs(st, &mut |top| walk_expr(top, &mut |e| n += usize::from(matches!(e, Expr::Ternary(..)))));
            }
            n
        };
        let store = || buf_store("buf", pos(), Expr::Var("bar".into()));
        let in_while = pk(&[
            store(),
            Statement::While {
                condition: Expr::Var("go".into()),
                body: vec![sum_loop(Expr::IntLiteral(0), pos()), bump.clone()],
            },
        ]);
        assert_eq!(inner_selects(&in_while), 1, "the second pass of the while reads the slot: {:?}", in_while.body);
        let redeclared = pk(&[
            store(),
            Statement::Block {
                body: vec![
                    Statement::VarDecl { var_type: VarType::Integer, name: "pos".into(), init: Some(Expr::Var("q".into())) },
                    sum_loop(Expr::IntLiteral(0), pos()),
                ],
            },
        ]);
        assert_eq!(inner_selects(&redeclared), 1, "an inner `pos` is another value: {:?}", redeclared.body);
        let escaped = pk(&[
            store(),
            Statement::Expr(Expr::FuncCall("f".into(), vec![Expr::AddressOf(Box::new(pos()))])),
            sum_loop(Expr::IntLiteral(0), pos()),
        ]);
        assert_eq!(inner_selects(&escaped), 1, "a call handed `&pos` may move it: {:?}", escaped.body);

        let with_body_tail = |tail: Statement| {
            let mut lp = sum_loop(Expr::IntLiteral(0), pos());
            if let Statement::ForC { body, .. } = &mut lp {
                body.push(tail);
            }
            pk(&[store(), lp])
        };
        let call_after = with_body_tail(Statement::Expr(Expr::FuncCall(
            "f".into(),
            vec![Expr::AddressOf(Box::new(pos()))],
        )));
        assert_eq!(inner_selects(&call_after), 1, "`&pos` after the load moves the next pass's bound");
        let counter_reused = with_body_tail(Statement::For {
            var: "j".into(),
            count: Expr::IntLiteral(3),
            body: vec![],
        });
        assert_eq!(inner_selects(&counter_reused), 1, "a nested `for` over `j` rewrites the counter");
        let bumped_after = pk(&[
            store(),
            Statement::DoWhile {
                condition: Expr::Var("go".into()),
                body: vec![
                    sum_loop(Expr::IntLiteral(0), pos()),
                    Statement::Expr(Expr::PostIncrement(Box::new(pos()))),
                ],
            },
        ]);
        assert_eq!(inner_selects(&bumped_after), 1, "the do-while's next pass sees `pos++`");
        let stored_under_inner = pk(&[
            Statement::Block {
                body: vec![
                    Statement::VarDecl { var_type: VarType::Integer, name: "pos".into(), init: Some(Expr::Var("q".into())) },
                    store(),
                ],
            },
            sum_loop(Expr::IntLiteral(0), pos()),
        ]);
        assert_eq!(inner_selects(&stored_under_inner), 1, "the slot named an inner `pos` the loop cannot see");
        let stored_in_arm = pk(&[
            Statement::If {
                condition: Expr::Var("c".into()),
                then_body: vec![
                    Statement::VarDecl { var_type: VarType::Integer, name: "pos".into(), init: Some(Expr::Var("q".into())) },
                    store(),
                ],
                else_body: vec![],
                cond_comments: vec![],
            },
            sum_loop(Expr::IntLiteral(0), pos()),
        ]);
        assert_eq!(inner_selects(&stored_in_arm), 1, "an arm's own `pos` ends with the arm");
    }

    /// TRIMA's two arms share one ring. A store in one arm must not arm a load
    /// in the other, or the load would select a value its own path never wrote.
    #[test]
    fn one_arms_store_does_not_arm_the_other_arms_load() {
        let load = Statement::Assign {
            target: Expr::Var("acc".into()),
            value: Expr::ArrayAccess("buf".into(), Box::new(Expr::Var("pos".into()))),
            compound: false,
        };
        let out = pk(&[Statement::If {
            condition: Expr::Var("odd".into()),
            then_body: vec![buf_store("buf", Expr::Var("pos".into()), Expr::Var("bar".into()))],
            else_body: vec![load],
            cond_comments: vec![],
        }]);
        let Statement::If { else_body, .. } = &out.body[0] else { panic!("kept the branch") };
        assert!(
            matches!(&else_body[0], Statement::Assign { value: Expr::ArrayAccess(..), .. }),
            "the else arm's load is a bare load: {:?}", else_body[0]
        );
    }

    /// The three shapes one shadow per store cannot model. None is in the
    /// corpus; the point is that a new one stops generation instead of peeking
    /// against a buffer it also wrote.
    #[test]
    fn the_shapes_a_single_shadow_cannot_model_are_refused() {
        let store = buf_store("buf", Expr::Var("pos".into()), Expr::Var("bar".into()));
        let in_loop = Statement::While {
            condition: Expr::Var("go".into()),
            body: vec![store.clone()],
        };
        let compound = Statement::Assign {
            target: Expr::ArrayAccess("buf".into(), Box::new(Expr::Var("pos".into()))),
            value: Expr::Var("bar".into()),
            compound: true,
        };
        let bare = Statement::Expr(Expr::FuncCall("memset".into(), vec![Expr::Var("buf".into())]));
        let moving_store = buf_store(
            "buf",
            Expr::PostIncrement(Box::new(Expr::Var("pos".into()))),
            Expr::Var("bar".into()),
        );
        let escaping = Statement::Assign {
            target: Expr::Var("p".into()),
            value: Expr::AddressOf(Box::new(Expr::ArrayAccess(
                "buf".into(),
                Box::new(Expr::IntLiteral(0)),
            ))),
            compound: false,
        };
        // The escape inside the store the deletion would otherwise take, which
        // is the one place dropping first could hide it.
        let handing_out = buf_store(
            "buf",
            Expr::Var("pos".into()),
            Expr::FuncCall("sink".into(), vec![Expr::Var("buf".into())]),
        );
        // A store no load can reach is DROPPED rather than refused, so the
        // two shapes that need one shadow per store are shown a load that only
        // a shadow could answer.
        let read_back = Statement::Assign {
            target: Expr::Var("acc".into()),
            value: Expr::ArrayAccess("buf".into(), Box::new(Expr::Var("pos".into()))),
            compound: false,
        };
        for (stmts, want) in [
            (vec![in_loop, read_back.clone()], "inside a loop"),
            (vec![compound, read_back], "compound store"),
            (vec![bare], "escapes or is written"),
            (vec![moving_store], "moves a counter"),
            (vec![escaping], "escapes or is written"),
            (vec![handing_out], "escapes or is written"),
        ] {
            let err = peek_transition(&stmts, &[("buf".to_string(), false)], &[], None)
                .expect_err("must refuse");
            assert!(err.contains(want), "expected `{want}`, got `{err}`");
        }
    }

    /// The counterpart to the refusals above: they exist so that one shadow per
    /// store stays sound, and a store no load can reach needs no shadow. This
    /// is the candlestick accumulator — read above, rewritten below in a `+=`
    /// inside a `for`, for a bar `peek` never keeps.
    #[test]
    fn a_store_no_load_reaches_is_dropped_whatever_shape_it_is_in() {
        let k = || Expr::Var("k".into());
        let slot = || Expr::ArrayAccess("buf".into(), Box::new(k()));
        let out = pk(&[
            Statement::Comment(vec!["the pattern".into()]),
            Statement::Assign {
                target: Expr::Var("acc".into()),
                value: Expr::ArrayAccess("buf".into(), Box::new(Expr::IntLiteral(2))),
                compound: false,
            },
            Statement::Comment(vec!["the trailing update".into()]),
            Statement::ForC {
                init: Box::new(Statement::Assign {
                    target: k(),
                    value: Expr::IntLiteral(2),
                    compound: false,
                }),
                condition: Expr::BinOp(
                    Box::new(k()),
                    BinOp::GreaterEq,
                    Box::new(Expr::IntLiteral(0)),
                ),
                update: Box::new(Statement::Assign {
                    target: k(),
                    value: Expr::BinOp(Box::new(k()), BinOp::Sub, Box::new(Expr::IntLiteral(1))),
                    compound: false,
                }),
                body: vec![Statement::Assign {
                    target: slot(),
                    value: Expr::BinOp(
                        Box::new(slot()),
                        BinOp::Add,
                        Box::new(Expr::Var("bar".into())),
                    ),
                    compound: true,
                }],
            },
        ]);
        assert!(out.shadows.is_empty(), "no shadow: {:?}", out.shadows);
        // The loop goes, and the comment that introduced it goes with it —
        // left behind it would describe code that is not there.
        assert_eq!(out.body.len(), 2, "kept more than the heading and the load: {:?}", out.body);
        assert!(matches!(out.body[0], Statement::Comment(_)), "{:?}", out.body[0]);
        assert!(
            matches!(&out.body[1], Statement::Assign { target: Expr::Var(v), .. } if v == "acc"),
            "{:?}", out.body[1]
        );
    }

    /// A shadow nothing selects is pruned: the tail push, in a function whose
    /// buffer an earlier store still has to carry.
    #[test]
    fn a_shadow_no_load_selects_is_pruned() {
        let out = pk(&[
            buf_store("buf", Expr::Var("pos".into()), Expr::Var("bar".into())),
            Statement::Assign {
                target: Expr::Var("acc".into()),
                value: Expr::ArrayAccess("buf".into(), Box::new(Expr::Var("pos".into()))),
                compound: true,
            },
            buf_store("buf", Expr::Var("pos2".into()), Expr::Var("bar2".into())),
        ]);
        assert_eq!(out.shadows.len(), 1, "only the carried store keeps a shadow: {:?}", out.shadows);
        assert_eq!(out.shadows[0].slot_var, "", "its one load lands on it: nothing compares a slot");
        assert!(!declares_slot(&out.shadows, 0));
    }

    #[test]
    fn a_load_of_the_slot_just_stored_is_the_value_only_where_the_store_ran_there() {
        let v = |n: &str| Expr::Var(n.into());
        let set = |n: &str, e: Expr| Statement::Assign { target: Expr::Var(n.into()), value: e, compound: false };
        let read = || set("x", Expr::ArrayAccess("buf".into(), Box::new(Expr::Var("pos".into()))));
        let store = |at: &str| buf_store("buf", Expr::Var(at.into()), Expr::Var("bar".into()));
        let iff = |body: Vec<Statement>| Statement::If { condition: Expr::Var("go".into()), then_body: body, else_body: Vec::new(), cond_comments: Vec::new() };
        let selects = |list: &[Statement]| {
            let mut n = 0;
            for st in &pk(list).body {
                walk_stmt_exprs(st, &mut |top| walk_expr(top, &mut |e| n += usize::from(matches!(e, Expr::Ternary(..)))));
            }
            n
        };
        assert_eq!(selects(&[store("pos"), read()]), 0);
        assert_eq!(selects(&[store("pos"), iff(vec![read()])]), 0);
        assert_eq!(selects(&[iff(vec![store("pos"), read()])]), 0);
        assert_eq!(selects(&[iff(vec![store("pos")]), read()]), 1, "the store may not have run");
        assert_eq!(selects(&[store("pos"), set("pos", v("q")), read()]), 1, "the slot moved");
        assert_eq!(selects(&[store("pos"), store("other"), read()]), 1, "the later store may hit it");
        assert_eq!(selects(&[store("other"), store("pos"), read()]), 0, "the later store hits it");
        let ints = peek_transition(&[store("pos"), read()], &[("buf".to_string(), true)], &[], None).expect("peekable");
        assert_eq!(ints.shadows[0].slot_var, "pkSlot0", "an integer value would lose its type");
    }

    /// `pos - i` lands on the stored bar at `i == 0` only once the store ran.
    #[test]
    fn an_offset_tests_for_the_stored_bar_only_after_its_store() {
        let v = |n: &str| Expr::Var(n.into());
        let bin = |a: Expr, op: BinOp, b: Expr| Expr::BinOp(Box::new(a), op, Box::new(b));
        let store = || buf_store("buf", v("pos"), v("bar"));
        let read = || Statement::Assign {
            target: v("x"),
            value: Expr::ArrayAccess("buf".into(), Box::new(bin(v("pos"), BinOp::Sub, v("i")))),
            compound: false,
        };
        let tests = |list: &[Statement]| {
            let out = peek_with(list, &[("buf".to_string(), false)], &[], None, &[], false, true).expect("peekable");
            let mut found = Vec::new();
            for st in &out.body {
                walk_stmt_exprs(st, &mut |top| {
                    walk_expr(top, &mut |e| {
                        if let Expr::Ternary(c, ..) = e {
                            found.push(c.as_ref().clone());
                        }
                    });
                });
            }
            found
        };
        let by_offset = bin(v("i"), BinOp::NotEq, Expr::IntLiteral(0));
        assert_eq!(tests(&[store(), read()]), [by_offset]);
        let maybe = Statement::If { condition: v("go"), then_body: vec![store()], else_body: Vec::new(), cond_comments: Vec::new() };
        assert_eq!(tests(&[maybe, read()]), [bin(bin(v("pos"), BinOp::Sub, v("i")), BinOp::NotEq, v("pkSlot0"))]);
    }

    #[test]
    fn a_loop_up_to_the_stored_bar_tests_for_it_in_no_pass() {
        let v = |n: &str| Expr::Var(n.into());
        let bin = |a: Expr, op: BinOp, b: Expr| Expr::BinOp(Box::new(a), op, Box::new(b));
        let set = |n: &str, e: Expr| Statement::Assign { target: Expr::Var(n.into()), value: e, compound: false };
        let at = |i: Expr| Expr::ArrayAccess("buf".into(), Box::new(bin(i, BinOp::BitwiseAnd, v("mask"))));
        let store = || buf_store("buf", bin(v("today"), BinOp::BitwiseAnd, v("mask")), v("bar"));
        let up_to = |last: &str, body: Vec<Statement>| Statement::While {
            condition: bin(Expr::PreIncrement(Box::new(v("i"))), BinOp::LessEq, v(last)),
            body,
        };
        let counted = |body: Vec<Statement>| Statement::ForC {
            init: Box::new(set("i", v("start"))),
            condition: bin(v("i"), BinOp::LessEq, v("today")),
            update: Box::new(set("i", bin(v("i"), BinOp::Add, Expr::IntLiteral(1)))),
            body,
        };
        // How many loops the peek holds, and how many selects.
        let shape = |list: &[Statement]| {
            let (mut loops, mut selects) = (0, 0);
            for_each_stmt(&pk(list).body, &mut |st| {
                loops += usize::from(matches!(st, Statement::While { condition: Expr::BinOp(_, BinOp::Less, _), .. }));
            });
            for st in &pk(list).body {
                walk_stmt_exprs(st, &mut |top| walk_expr(top, &mut |e| selects += usize::from(matches!(e, Expr::Ternary(..)))));
            }
            (loops, selects)
        };
        let scan = || vec![set("x", bin(v("x"), BinOp::Add, at(v("i"))))];
        let iff = |body: Vec<Statement>| Statement::If { condition: v("go"), then_body: body, else_body: Vec::new(), cond_comments: Vec::new() };
        assert_eq!(shape(&[store(), up_to("today", scan())]), (1, 0));
        assert_eq!(shape(&[store(), counted(scan())]), (0, 1), "a rebuild stays whole");
        assert_eq!(shape(&[store(), iff(vec![up_to("today", scan())]), iff(vec![set("i", v("start")), up_to("today", scan())])]), (2, 0));

        assert_eq!(shape(&[store(), up_to("today", scan()), set("y", v("i"))]), (0, 1), "the counter is read later");
        assert_eq!(shape(&[store(), iff(vec![up_to("today", scan())]), up_to("today", scan())]), (1, 1), "by the next loop");
        assert_eq!(shape(&[store(), up_to("today", vec![scan().remove(0), iff(vec![Statement::Break])])]), (0, 1));
        assert_eq!(shape(&[store(), up_to("today", vec![scan().remove(0), set("i", v("j"))])]), (0, 1));
        assert_eq!(shape(&[store(), up_to("today", vec![set("x", bin(at(v("i")), BinOp::Add, at(v("j"))))])]), (0, 2), "another index");
        assert_eq!(shape(&[store(), up_to("other", scan())]), (1, 2), "not the bar the store wrote");
        let below = |body: Vec<Statement>| Statement::While { condition: bin(Expr::PreIncrement(Box::new(v("i"))), BinOp::Less, v("today")), body };
        assert_eq!(shape(&[store(), below(scan())]), (1, 0));
        assert_eq!(shape(&[store(), below(vec![set("i", v("today")), scan().remove(0)])]), (1, 1), "the body moves the counter");
        let other_mask = Expr::ArrayAccess("buf".into(), Box::new(bin(v("i"), BinOp::BitwiseAnd, v("mask2"))));
        assert_eq!(shape(&[store(), below(vec![set("x", other_mask)])]), (1, 1), "another mask");
    }

    /// A `for` the deletion empties but cannot drop — something else reads the
    /// counter, so its terminal value still matters — takes the whole rewrite
    /// back, and the store renders as it always did.
    #[test]
    fn a_spent_loop_whose_counter_is_read_elsewhere_takes_the_rewrite_back() {
        let k = || Expr::Var("k".into());
        let slot = || Expr::ArrayAccess("buf".into(), Box::new(k()));
        let err = peek_transition(
            &[
                Statement::ForC {
                    init: Box::new(Statement::Assign {
                        target: k(),
                        value: Expr::IntLiteral(2),
                        compound: false,
                    }),
                    condition: Expr::BinOp(
                        Box::new(k()),
                        BinOp::GreaterEq,
                        Box::new(Expr::IntLiteral(0)),
                    ),
                    update: Box::new(Statement::Assign {
                        target: k(),
                        value: Expr::BinOp(Box::new(k()), BinOp::Sub, Box::new(Expr::IntLiteral(1))),
                        compound: false,
                    }),
                    body: vec![Statement::Assign {
                        target: slot(),
                        value: Expr::BinOp(
                            Box::new(slot()),
                            BinOp::Add,
                            Box::new(Expr::Var("bar".into())),
                        ),
                        compound: true,
                    }],
                },
                Statement::Assign { target: Expr::Var("acc".into()), value: k(), compound: false },
            ],
            &[("buf".to_string(), false)],
            &[],
            None,
        )
        .expect_err("must refuse");
        assert!(err.contains("compound store"), "{err}");
    }

    /// A loop reaches its own earlier statements, so a load ABOVE the store in
    /// the same body is still a load after it.
    #[test]
    fn a_load_above_the_store_in_the_same_loop_keeps_the_buffer() {
        let err = peek_transition(
            &[Statement::While {
                condition: Expr::Var("go".into()),
                body: vec![
                    Statement::Assign {
                        target: Expr::Var("acc".into()),
                        value: Expr::ArrayAccess("buf".into(), Box::new(Expr::Var("pos".into()))),
                        compound: false,
                    },
                    buf_store("buf", Expr::Var("pos".into()), Expr::Var("bar".into())),
                ],
            }],
            &[("buf".to_string(), false)],
            &[],
            None,
        )
        .expect_err("must refuse");
        assert!(err.contains("inside a loop"), "{err}");
    }

    /// Emptying a loop whose BODY was what ended it would spin forever, so the
    /// deletion is refused rather than emitted — and the caller falls back to
    /// the buffer set it uses today.
    #[test]
    fn a_loop_the_deletion_would_leave_empty_is_refused() {
        let err = peek_transition(
            &[Statement::While {
                condition: Expr::Var("go".into()),
                body: vec![buf_store("buf", Expr::Var("pos".into()), Expr::Var("bar".into()))],
            }],
            &[("buf".to_string(), false)],
            &[],
            None,
        )
        .expect_err("must refuse");
        assert!(err.contains("inside a loop"), "{err}");
    }
    use super::*;
    use crate::ir::{Input, Output};

    fn var(n: &str) -> Expr {
        Expr::Var(n.into())
    }
    fn acc(a: &str, i: Expr) -> Expr {
        Expr::ArrayAccess(a.into(), Box::new(i))
    }
    fn assign(t: Expr, v: Expr) -> Statement {
        Statement::Assign {
            target: t,
            value: v,
            compound: false,
        }
    }
    fn decl(n: &str, t: VarType) -> Statement {
        Statement::VarDecl {
            var_type: t,
            name: n.into(),
            init: None,
        }
    }
    fn le(l: Expr, r: Expr) -> Expr {
        Expr::BinOp(Box::new(l), BinOp::LessEq, Box::new(r))
    }
    fn add(l: Expr, r: Expr) -> Expr {
        Expr::BinOp(Box::new(l), BinOp::Add, Box::new(r))
    }
    fn sub(l: Expr, r: Expr) -> Expr {
        Expr::BinOp(Box::new(l), BinOp::Sub, Box::new(r))
    }

    /// Minimal single-real-input, single-output FuncDef with the given body.
    fn func_with_body(body: Vec<Statement>) -> FuncDef {
        FuncDef {
            name: "TEST".into(),
            group: "Test".into(),
            description: None,
            hint: None,
            flags: vec![],
            inputs: vec![Input::new("inReal", ParamType::Real)],
            optional_inputs: vec![],
            outputs: vec![Output {
                name: "outReal".into(),
                param_type: ParamType::Real,
                flags: vec![],
                levels: Vec::new(),
            }],
            lookback: None,
            display_shift: None,
            body,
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
        }
    }

    /// `while(i <= endIdx) { out[outIdx] = in[i]*2; outIdx = outIdx+1; i = i+1; }`
    fn t1_body() -> Vec<Statement> {
        vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            assign(var("outIdx"), Expr::IntLiteral(0)),
            assign(var("i"), var("startIdx")),
            Statement::While {
                condition: le(var("i"), var("endIdx")),
                body: vec![
                    assign(
                        acc("outReal", var("outIdx")),
                        Expr::BinOp(
                            Box::new(acc("inReal", var("i"))),
                            BinOp::Mul,
                            Box::new(Expr::Literal(2.0)),
                        ),
                    ),
                    assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))),
                    assign(var("i"), add(var("i"), Expr::IntLiteral(1))),
                ],
            },
            Statement::Return { value: None },
        ]
    }

    #[test]
    fn t1_map_derives_t1() {
        let f = func_with_body(t1_body());
        let m = analyze(&f).expect("analyzes");
        assert_eq!(m.tier, StreamTier::T1);
        assert_eq!(m.cursor, "i");
        assert!(m.state.is_empty() && m.temps.is_empty() && m.lags.is_empty());
        assert_eq!(m.out_index_vars.iter().collect::<Vec<_>>(), ["outIdx"]);
    }

    #[test]
    fn recurrence_derives_t2_with_carried_state() {
        // prev = (in[i] - prev) + prev  (reads prev before writing -> carried)
        let f = func_with_body(vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            decl("prev", VarType::Real),
            Statement::While {
                condition: le(var("i"), var("endIdx")),
                body: vec![
                    assign(
                        var("prev"),
                        add(sub(acc("inReal", var("i")), var("prev")), var("prev")),
                    ),
                    assign(acc("outReal", var("outIdx")), var("prev")),
                    assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))),
                    assign(var("i"), add(var("i"), Expr::IntLiteral(1))),
                ],
            },
        ]);
        let m = analyze(&f).expect("analyzes");
        assert_eq!(m.tier, StreamTier::T2);
        assert_eq!(m.state, vec![("prev".into(), VarType::Real)]);
        assert!(m.temps.is_empty());
    }

    #[test]
    fn straight_line_temp_is_not_state() {
        // tmp = in[i]*2; out = tmp  -> tmp is a temp, tier T1.
        let f = func_with_body(vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            decl("tmp", VarType::Real),
            Statement::While {
                condition: le(var("i"), var("endIdx")),
                body: vec![
                    assign(
                        var("tmp"),
                        Expr::BinOp(
                            Box::new(acc("inReal", var("i"))),
                            BinOp::Mul,
                            Box::new(Expr::Literal(2.0)),
                        ),
                    ),
                    assign(acc("outReal", var("outIdx")), var("tmp")),
                    assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))),
                    assign(var("i"), add(var("i"), Expr::IntLiteral(1))),
                ],
            },
        ]);
        let m = analyze(&f).expect("analyzes");
        assert_eq!(m.tier, StreamTier::T1);
        assert_eq!(m.temps, vec![("tmp".into(), VarType::Real)]);
        assert!(m.state.is_empty());
    }

    #[test]
    fn conditional_write_is_carried_state() {
        // if (in[i] > 0) tmp = in[i];  out = tmp;  -> tmp carried (branchy).
        let f = func_with_body(vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            decl("tmp", VarType::Real),
            Statement::While {
                condition: le(var("i"), var("endIdx")),
                body: vec![
                    Statement::If {
                        condition: Expr::BinOp(
                            Box::new(acc("inReal", var("i"))),
                            BinOp::Greater,
                            Box::new(Expr::Literal(0.0)),
                        ),
                        then_body: vec![assign(var("tmp"), acc("inReal", var("i")))],
                        else_body: vec![],
                        cond_comments: vec![],
                    },
                    assign(acc("outReal", var("outIdx")), var("tmp")),
                    assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))),
                    assign(var("i"), add(var("i"), Expr::IntLiteral(1))),
                ],
            },
        ]);
        let m = analyze(&f).expect("analyzes");
        assert_eq!(m.tier, StreamTier::T2);
        assert_eq!(m.state, vec![("tmp".into(), VarType::Real)]);
    }

    #[test]
    fn lag_read_derives_t2_lag_slot() {
        // out = in[i] - in[i-1]
        let f = func_with_body(vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            Statement::While {
                condition: le(var("i"), var("endIdx")),
                body: vec![
                    assign(
                        acc("outReal", var("outIdx")),
                        sub(
                            acc("inReal", var("i")),
                            acc("inReal", sub(var("i"), Expr::IntLiteral(1))),
                        ),
                    ),
                    assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))),
                    assign(var("i"), add(var("i"), Expr::IntLiteral(1))),
                ],
            },
        ]);
        let m = analyze(&f).expect("analyzes");
        assert_eq!(m.tier, StreamTier::T2);
        assert_eq!(
            m.lags,
            vec![LagSlot {
                array: "inReal".into(),
                depth: 1
            }]
        );
    }

    #[test]
    fn trailing_window_derives_t3_ring() {
        // out = in[i] - in[trailingIdx]; trailingIdx++  -> T3 ring.
        let f = func_with_body(vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            decl("trailingIdx", VarType::Integer),
            Statement::While {
                condition: le(var("i"), var("endIdx")),
                body: vec![
                    assign(
                        acc("outReal", var("outIdx")),
                        sub(acc("inReal", var("i")), acc("inReal", var("trailingIdx"))),
                    ),
                    assign(
                        var("trailingIdx"),
                        add(var("trailingIdx"), Expr::IntLiteral(1)),
                    ),
                    assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))),
                    assign(var("i"), add(var("i"), Expr::IntLiteral(1))),
                ],
            },
        ]);
        let m = analyze(&f).expect("analyzes as T3");
        assert_eq!(m.tier, StreamTier::T3);
        assert_eq!(m.rings().len(), 1);
        assert_eq!(m.rings()[0].var, "trailingIdx");
        assert_eq!(m.rings()[0].arrays, ["inReal"]);
        // Transition: cap-0 guard first, ring read in the body, push+advance
        // at the end, and no trailingIdx leakage.
        let t = build_transition(&m, &TestNames).unwrap();
        let mut names = BTreeSet::new();
        for st in &t {
            stmt_var_names(st, &mut names);
        }
        assert!(!names.contains("trailingIdx"));
        assert!(names.contains("sp->ring_trailingIdx_inReal"));
        assert!(names.contains("sp->ringPos_trailingIdx"));
    }

    #[test]
    fn early_success_path_rejected() {
        // if (p == 1) { out[...] = in[...]; return TA_SUCCESS; }  <steady loop>
        let mut body = vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            Statement::If {
                condition: Expr::BinOp(
                    Box::new(var("optInTimePeriod")),
                    BinOp::Eq,
                    Box::new(Expr::IntLiteral(1)),
                ),
                then_body: vec![
                    assign(acc("outReal", var("outIdx")), acc("inReal", var("i"))),
                    Statement::Return {
                        value: Some(var("TA_SUCCESS")),
                    },
                ],
                else_body: vec![],
                cond_comments: vec![],
            },
        ];
        body.extend(t1_body().into_iter().skip(2)); // reuse the steady loop tail
        let f = func_with_body(body);
        assert!(matches!(analyze(&f), Err(StreamError::Unsupported(_))));
    }

    #[test]
    fn no_data_guard_and_error_propagation_allowed() {
        // if (startIdx > endIdx) return TA_SUCCESS;  +  return retCode error path
        let mut body = vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            decl("retCode", VarType::RetCodeType),
            Statement::If {
                condition: Expr::BinOp(
                    Box::new(var("startIdx")),
                    BinOp::Greater,
                    Box::new(var("endIdx")),
                ),
                then_body: vec![Statement::Return {
                    value: Some(var("TA_SUCCESS")),
                }],
                else_body: vec![],
                cond_comments: vec![],
            },
            Statement::If {
                condition: Expr::BinOp(
                    Box::new(var("retCode")),
                    BinOp::NotEq,
                    Box::new(var("TA_SUCCESS")),
                ),
                then_body: vec![Statement::Return {
                    value: Some(var("retCode")),
                }],
                else_body: vec![],
                cond_comments: vec![],
            },
        ];
        body.extend(t1_body().into_iter().skip(2));
        let f = func_with_body(body);
        assert!(analyze(&f).is_ok());
    }

    #[test]
    fn no_loop_rejected() {
        let f = func_with_body(vec![Statement::Return { value: None }]);
        assert!(matches!(analyze(&f), Err(StreamError::NoSteadyLoop)));
    }

    #[test]
    fn stateful_call_rejected() {
        let f = func_with_body(vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            Statement::While {
                condition: le(var("i"), var("endIdx")),
                body: vec![
                    assign(
                        acc("outReal", var("outIdx")),
                        Expr::FuncCall("TA_GetUnstablePeriod".into(), vec![]),
                    ),
                    assign(var("i"), add(var("i"), Expr::IntLiteral(1))),
                ],
            },
        ]);
        assert!(matches!(analyze(&f), Err(StreamError::UnsupportedCall(_))));
    }

    #[test]
    fn unanalyzable_declared_function_is_an_error() {
        let ok = func_with_body(t1_body());
        assert!(validate_streamable(&ok, &NoCallees).is_ok());
        let bad = func_with_body(vec![Statement::Return { value: None }]);
        let err = validate_streamable(&bad, &NoCallees).unwrap_err();
        assert!(err.contains("not streamable"), "{err}");
    }

    /// A lookup that knows `ma` alone, with MA's arity.
    struct MaCallee;

    impl CalleeLookup for MaCallee {
        fn callee(&self, name: &str) -> Option<CalleeSig> {
            (name == "ma").then_some(CalleeSig {
                streaming: true,
                nan_inf_output: false,
                n_inputs: 1,
                n_opts: 2,
                n_outputs: 1,
            })
        }
    }

    #[test]
    fn fastpath_enum_guard_requires_success_return() {
        // A sub-call-less fast-path block is recognized only when an MA-type (enum)
        // guard returns SUCCESS -- a full batch-only specialization. An enum-guarded
        // ERROR guard must NOT be classified as one (else the stream would silently
        // drop it and accept an MA type the batch API rejects), and an integer
        // `optInTimePeriod == 1` identity is never matched by the enum rule.
        let params: BTreeSet<String> =
            ["optInMAType".to_string(), "optInTimePeriod".to_string()].into_iter().collect();
        let enum_params: BTreeSet<String> = ["optInMAType".to_string()].into_iter().collect();
        let eq = |l: Expr, r: Expr| Expr::BinOp(Box::new(l), BinOp::Eq, Box::new(r));
        let guard = |cond: Expr, ret: &str| Statement::If {
            condition: cond,
            then_body: vec![Statement::Return { value: Some(var(ret)) }],
            else_body: vec![],
            cond_comments: vec![],
        };

        // Enum guard + SUCCESS return -> batch-only fast path (excluded from stream).
        let sma_ok = guard(eq(var("optInMAType"), var("TA_MAType_SMA")), "TA_SUCCESS");
        assert!(is_fastpath_block(&sma_ok, &params, &enum_params, &NoCallees));

        // Enum guard + ERROR return -> NOT a fast path (the guard must stay).
        let sma_err = guard(eq(var("optInMAType"), var("TA_MAType_SMA")), "TA_BAD_PARAM");
        assert!(!is_fastpath_block(&sma_err, &params, &enum_params, &NoCallees));

        // Integer (period == 1) identity guard -> the enum rule never touches it.
        let p1 = guard(eq(var("optInTimePeriod"), Expr::IntLiteral(1)), "TA_SUCCESS");
        assert!(!is_fastpath_block(&p1, &params, &enum_params, &NoCallees));

        let ge = |l: Expr, r: Expr| Expr::BinOp(Box::new(l), BinOp::GreaterEq, Box::new(r));
        let call = |n: &str, a: Vec<Expr>| Expr::FuncCall(n.to_string(), a);
        // A lookback is a parameter test in a block that delegates; any other
        // call, or a lookback whose argument reads a series, is data. A
        // lookback guard that delegates nothing is the zero-length guard.
        let delegating = |cond: Expr| Statement::If {
            condition: cond,
            then_body: vec![
                Statement::Expr(call(
                    "ma",
                    vec![
                        var("startIdx"),
                        var("endIdx"),
                        var("inReal"),
                        var("optInTimePeriod"),
                        var("optInMAType"),
                        var("outBegIdx"),
                        var("outNBElement"),
                        var("outReal"),
                    ],
                )),
                Statement::Return { value: Some(var("TA_SUCCESS")) },
            ],
            else_body: vec![],
            cond_comments: vec![],
        };
        let period_ma = || vec![var("optInTimePeriod"), var("optInMAType")];
        let lb_cond = || ge(call("ma_lookback", period_ma()), var("optInTimePeriod"));
        assert!(is_fastpath_block(&delegating(lb_cond()), &params, &enum_params, &MaCallee));
        let zero_len = guard(lb_cond(), "TA_SUCCESS");
        assert!(!is_fastpath_block(&zero_len, &params, &enum_params, &MaCallee));
        let other = ge(call("ma_other", period_ma()), var("optInTimePeriod"));
        assert!(!is_fastpath_block(&delegating(other), &params, &enum_params, &MaCallee));
        let bar = Expr::ArrayAccess("inReal".to_string(), Box::new(Expr::IntLiteral(0)));
        let series = ge(call("ma_lookback", vec![bar, var("optInMAType")]), var("optInTimePeriod"));
        assert!(!is_fastpath_block(&delegating(series), &params, &enum_params, &MaCallee));
    }

    fn adxr_plan_with_a_second_tap(f: &FuncDef) -> ComposedPlan<'_> {
        let registry = crate::registry::Registry::from_dir(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../input"),
        );
        let StreamPlan::Composed(mut cp) =
            validate_streamable(f, &registry).expect("ADXR derives a plan")
        else {
            panic!("ADXR must derive a composed plan");
        };
        let mut second = cp.edges[cp.lines[0].taps[0].edge].clone();
        second.class = EdgeClass::Tap { line: 0, tap: 1 };
        cp.edges.push(second);
        let mut tap = cp.lines[0].taps[0].clone();
        tap.edge = cp.edges.len() - 1;
        tap.back = TapBack::Field;
        cp.lines[0].taps.push(tap);
        cp
    }

    fn load_adxr() -> FuncDef {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../input/adxr");
        let mut f = crate::parser::yaml::parse_yaml(&dir.join("adxr.yaml"));
        let parsed = crate::parser::c_source::parse_c_source(&dir.join("adxr.c"));
        crate::parser::c_source::wire_parsed_source(&mut f, &parsed);
        f
    }

    #[test]
    fn two_taps_of_one_line_read_pos_and_cap_once() {
        let f = load_adxr();
        let cp = adxr_plan_with_a_second_tap(&f);
        assert_eq!(hoisted_lines(&cp), BTreeSet::from([0]));
        let (_, ints) = lag_step_locals(&cp, false);
        assert!(ints.contains(&"lagP0".to_string()) && ints.contains(&"lagC0".to_string()), "{ints:?}");

        let loads = lag_tap_loads(&cp, &[(0, 0), (0, 1)], &TestNames);
        let text = format!("{loads:?}");
        for local in ["lagP0", "lagC0"] {
            let reads = loads
                .iter()
                .filter(|st| matches!(st, Statement::Assign { target: Expr::Var(t), .. } if t == local))
                .count();
            assert_eq!(reads, 1, "{local} is read once: {text}");
        }
        assert_eq!(text.matches("sp->lagPos0").count(), 1, "{text}");
        assert_eq!(text.matches("sp->lagCap0").count(), 1, "{text}");
        let hoisted_loads = loads
            .iter()
            .filter(|st| matches!(st, Statement::Assign { value: Expr::ArrayAccess(..), .. }))
            .count();
        assert_eq!(hoisted_loads, 2, "{text}");
        let uses = text.matches("lagP0").count();
        assert!(uses >= 3, "the target and both loads use lagP0: {text}");
    }

    #[test]
    fn one_tap_of_a_line_is_not_hoisted() {
        let f = load_adxr();
        let StreamPlan::Composed(cp) = validate_streamable(
            &f,
            &crate::registry::Registry::from_dir(
                &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../input"),
            ),
        )
        .expect("plan") else {
            panic!("composed")
        };
        assert!(hoisted_lines(&cp).is_empty());
        let text = format!("{:?}", lag_tap_loads(&cp, &[(0, 0)], &TestNames));
        assert_eq!(text, format!("{:?}", lag_tap_load(&cp, 0, 0, &TestNames)));
        assert!(!text.contains("lagP0"), "{text}");
    }

    struct TestNames;
    impl NameMap for TestNames {
        fn state(&self, name: &str) -> String {
            format!("sp->{name}")
        }
        fn bar(&self, array: &str) -> String {
            array.to_string()
        }
        fn output(&self, name: &str) -> Expr {
            Expr::PointerDeref(format!("out_{name}"))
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

    /// The wide buffer set is an offer, not a requirement: a state array whose
    /// store still has to be CARRIED takes the whole function back to the heap
    /// buffers, where that store renders as it always did — and the backend
    /// localizes the field for it, which is what a copy per peek buys.
    #[test]
    fn a_state_array_store_that_must_be_carried_falls_back_to_the_narrow_set() {
        let step = |k: Expr| {
            Statement::Assign {
                target: acc("total", k.clone()),
                value: add(acc("total", k), acc("inReal", var("i"))),
                compound: true,
            }
        };
        let f = func_with_body(vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            decl("k", VarType::Integer),
            Statement::VarDecl {
                var_type: VarType::RealArray("2".into()),
                name: "total".into(),
                init: None,
            },
            assign(var("outIdx"), Expr::IntLiteral(0)),
            assign(acc("total", Expr::IntLiteral(0)), Expr::Literal(0.0)),
            assign(acc("total", Expr::IntLiteral(1)), Expr::Literal(0.0)),
            assign(var("i"), var("startIdx")),
            Statement::While {
                condition: le(var("i"), var("endIdx")),
                body: vec![
                    Statement::ForC {
                        init: Box::new(assign(var("k"), Expr::IntLiteral(1))),
                        condition: Expr::BinOp(
                            Box::new(var("k")),
                            BinOp::GreaterEq,
                            Box::new(Expr::IntLiteral(0)),
                        ),
                        update: Box::new(assign(
                            var("k"),
                            Expr::BinOp(
                                Box::new(var("k")),
                                BinOp::Sub,
                                Box::new(Expr::IntLiteral(1)),
                            ),
                        )),
                        body: vec![step(var("k"))],
                    },
                    // The load the store has to answer: after it, so the store
                    // cannot be dropped and one shadow per store cannot carry it.
                    assign(acc("outReal", var("outIdx")), acc("total", Expr::IntLiteral(0))),
                    assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))),
                    assign(var("i"), add(var("i"), Expr::IntLiteral(1))),
                ],
            },
            Statement::Return { value: None },
        ]);
        let m = analyze(&f).expect("analyzes");
        assert!(
            m.state.iter().any(|(n, t)| n == "total" && matches!(t, VarType::RealArray(_))),
            "the fixture must carry a fixed-size array: {:?}", m.state
        );
        let transition = build_transition(&m, &TestNames).expect("transition");
        assert!(
            peek_transition(
                &transition,
                &transition_buffers_with_state_arrays(&m, &TestNames),
                &m.temps,
                None
            )
            .is_err(),
            "the wide set must refuse, or this fixture proves nothing"
        );
        let pt = peek_transition_widest(&m, &TestNames, &transition, None).expect("peekable");
        assert!(
            count_buffer_stores(&pt.body, "sp->total") == 1,
            "the fallback must render the store untouched: {:?}", pt.body
        );
    }

    // ---- peek_tail_trimmed ------------------------------------------------

    /// The `cur_` retain sits below the store wherever it is emitted at all,
    /// which is the C and Rust name maps — Java and C# spell the sink AS
    /// `cur_<name>`, so `build_transition` skips it there.
    #[test]
    fn peek_tail_drops_the_retain_that_rides_every_transition() {
        let f = func_with_body(t1_body());
        let m = analyze(&f).unwrap();
        let t = build_transition(&m, &TestNames).unwrap();
        assert_eq!(t.len(), 2);
        let cut = peek_tail_trimmed(&m, &TestNames, &t);
        assert_eq!(cut.len(), 1, "the retain must go: {cut:?}");
        assert!(matches!(&cut[0], Statement::Assign { target: Expr::PointerDeref(p), .. } if p == "out_outReal"));
    }

    /// Fixtures for the refusals and for the nesting rule. The model only has
    /// to name the sink, which is why one shared `t1` model serves all of them.
    fn sink_store() -> Statement {
        Statement::Assign {
            target: Expr::PointerDeref("out_outReal".into()),
            value: Expr::Literal(1.0),
            compound: false,
        }
    }

    fn tail_store() -> Statement {
        assign(var("sp->ringPos_x"), add(var("sp->ringPos_x"), Expr::IntLiteral(1)))
    }

    fn trim(stmts: &[Statement]) -> Vec<Statement> {
        let f = func_with_body(t1_body());
        let m = analyze(&f).unwrap();
        peek_tail_trimmed(&m, &TestNames, stmts)
    }

    /// The cut is over TOP-LEVEL statements, so a sink written inside a branch
    /// anchors it at the branch — that arm's own tail stays, and only what
    /// follows the whole `if` goes.
    #[test]
    fn peek_tail_anchors_at_the_top_level_statement_holding_the_store() {
        let arm = Statement::If {
            condition: le(var("a"), var("b")),
            then_body: vec![sink_store(), tail_store()],
            else_body: vec![sink_store()],
            cond_comments: Vec::new(),
        };
        let cut = trim(&[arm.clone(), tail_store(), tail_store()]);
        assert_eq!(cut.len(), 1, "everything after the branch goes: {cut:?}");
        assert!(matches!(&cut[0], Statement::If { then_body, .. } if then_body.len() == 2));
    }

    /// Both refusals. Neither is reachable from the shipped corpus — no peek
    /// frame has a `return` or a bare call below its last store — so this is
    /// the only thing holding either arm.
    #[test]
    fn peek_tail_keeps_a_suffix_it_cannot_prove_inert() {
        for suffix in [
            Statement::Return { value: None },
            Statement::Expr(Expr::FuncCall("SAR_ROUNDING".into(), vec![var("x")])),
            // A cross-indicator call: an `Assign` whose target is the code, and
            // whose sink write is the address in the argument list.
            assign(
                var("retCode"),
                Expr::FuncCall(
                    "TA_MA_Peek".into(),
                    vec![var("sub"), Expr::AddressOf(Box::new(var("cur_outReal")))],
                ),
            ),
        ] {
            let stmts = vec![sink_store(), tail_store(), suffix.clone()];
            assert_eq!(
                trim(&stmts).len(),
                3,
                "the whole trim must be refused, not just the suffix: {suffix:?}"
            );
        }
        // Nested one level down, where a top-level scan would miss it.
        let guarded = Statement::If {
            condition: le(var("a"), var("b")),
            then_body: vec![Statement::Return { value: None }],
            else_body: Vec::new(),
            cond_comments: Vec::new(),
        };
        assert_eq!(trim(&[sink_store(), guarded]).len(), 2);
    }

    /// The anchor is the LAST store, not the first. One sink is enough to tell
    /// the two apart: a function that writes its output twice keeps everything
    /// up to the second write.
    #[test]
    fn peek_tail_anchors_at_the_last_store_not_the_first() {
        let cut = trim(&[sink_store(), tail_store(), sink_store(), tail_store()]);
        assert_eq!(cut.len(), 3, "cut at the FIRST store loses the second: {cut:?}");
        assert!(matches!(&cut[2], Statement::Assign { target: Expr::PointerDeref(p), .. } if p == "out_outReal"));
    }

    /// No store, no anchor: `rposition` answers `None` and the list is handed
    /// back whole rather than emptied.
    #[test]
    fn peek_tail_is_unchanged_where_nothing_stores_a_sink() {
        let stmts = vec![tail_store(), tail_store()];
        assert_eq!(trim(&stmts).len(), 2);
    }

    // ---- purge_dead_temp_stores -------------------------------------------

    fn temps(names: &[&str]) -> Vec<(String, VarType)> {
        names.iter().map(|n| ((*n).to_string(), VarType::Real)).collect()
    }

    fn compound(t: &str, op: BinOp, rhs: Expr) -> Statement {
        Statement::Assign {
            target: var(t),
            value: Expr::BinOp(Box::new(var(t)), op, Box::new(rhs)),
            compound: true,
        }
    }

    /// The fixpoint: `q` is the only reader of the `j` chain, so the chain is
    /// reachable only once `q`'s own store has gone.
    #[test]
    fn purge_retires_a_compound_chain_once_its_only_reader_goes() {
        let stmts = vec![
            assign(var("j"), var("sp->seed")),
            compound("j", BinOp::Add, var("live")),
            compound("j", BinOp::Mul, var("live")),
            assign(var("q"), add(var("live"), var("j"))),
            assign(Expr::PointerDeref("out_outReal".into()), var("live")),
        ];
        let out = purge_dead_temp_stores(&stmts, &temps(&["j", "q", "live"]));
        assert_eq!(out.len(), 1, "only the output write answers anything: {out:?}");
    }

    /// One read anywhere holds every store to that temp, wherever the control
    /// flow puts them.
    #[test]
    fn purge_keeps_every_store_to_a_temp_something_reads() {
        let stmts = vec![
            assign(var("j"), var("sp->seed")),
            compound("j", BinOp::Add, var("live")),
            Statement::If {
                condition: le(var("a"), var("b")),
                then_body: vec![assign(Expr::PointerDeref("out_outReal".into()), var("j"))],
                else_body: Vec::new(),
                cond_comments: Vec::new(),
            },
        ];
        assert_eq!(purge_dead_temp_stores(&stmts, &temps(&["j"])).len(), 3);
    }

    /// The head exclusion is the target's OWN occurrence and nothing else —
    /// discounting a compound value's head unconditionally would purge the
    /// store that feeds it.
    #[test]
    fn purge_discounts_only_the_target_at_the_head_of_a_compound_value() {
        let stmts = vec![
            Statement::Assign {
                target: var("acc"),
                value: Expr::BinOp(Box::new(var("feed")), BinOp::Add, Box::new(Expr::Literal(1.0))),
                compound: true,
            },
            assign(var("feed"), var("bar")),
            assign(Expr::PointerDeref("out_outReal".into()), var("acc")),
        ];
        assert_eq!(purge_dead_temp_stores(&stmts, &temps(&["acc", "feed"])).len(), 3);
    }

    /// A vouched helper is a value and nothing else, so a dead store carrying
    /// one goes. SYNTH8 is the fixture that reaches this; no shipped function
    /// does.
    #[test]
    fn purge_drops_a_dead_store_whose_value_calls_a_vouched_helper() {
        let stmts = vec![assign(
            var("dead"),
            Expr::FuncCall("ta_candlerange".into(), vec![var("inHigh"), var("inLow")]),
        )];
        assert!(purge_dead_temp_stores(&stmts, &temps(&["dead"])).is_empty());
    }

    /// Both refusals on the value, neither reachable from the shipped corpus.
    #[test]
    fn purge_keeps_a_dead_store_whose_value_has_an_effect() {
        for value in [
            Expr::FuncCall("TA_MA_Peek".into(), vec![var("sub")]),
            Expr::PostIncrement(Box::new(var("sp->i"))),
        ] {
            let stmts = vec![assign(var("dead"), value.clone())];
            assert_eq!(purge_dead_temp_stores(&stmts, &temps(&["dead"])).len(), 1, "{value:?}");
        }
    }

    /// The temp list is the whitelist, never the target's shape: Java and C#
    /// spell an output sink as a bare `Expr::Var`, and all four spell state
    /// that way.
    #[test]
    fn purge_keeps_a_dead_store_to_a_name_that_is_not_a_temp() {
        let stmts =
            vec![assign(var("sp->cur_outReal"), var("bar")), assign(var("dead"), var("bar"))];
        let out = purge_dead_temp_stores(&stmts, &temps(&["dead"]));
        assert_eq!(out.len(), 1);
        assert!(
            matches!(&out[0], Statement::Assign { target: Expr::Var(v), .. } if v == "sp->cur_outReal")
        );
    }

    /// A loop the deletion emptied would spin where its body was what ended it,
    /// so the round goes back whole rather than leaving the loop standing.
    #[test]
    fn purge_gives_back_a_round_that_would_empty_a_loop() {
        let stmts = vec![Statement::While {
            condition: le(var("i"), var("n")),
            body: vec![compound("dead", BinOp::Add, var("i"))],
        }];
        let out = purge_dead_temp_stores(&stmts, &temps(&["dead"]));
        assert!(matches!(&out[..], [Statement::While { body, .. }] if body.len() == 1), "{out:?}");
    }

    #[test]
    fn transition_drops_bookkeeping_and_rewrites() {
        let f = func_with_body(t1_body());
        let m = analyze(&f).unwrap();
        let t = build_transition(&m, &TestNames).unwrap();
        // The output write, then the value retain that rides every transition.
        assert_eq!(t.len(), 2);
        match &t[1] {
            Statement::Assign { target, value, .. } => {
                assert!(matches!(target, Expr::Var(v) if v == "sp->cur_outReal"));
                assert!(matches!(value, Expr::PointerDeref(p) if p == "out_outReal"));
            }
            other => panic!("unexpected retain stmt: {other:?}"),
        }
        match &t[0] {
            Statement::Assign { target, value, .. } => {
                assert!(matches!(target, Expr::PointerDeref(p) if p == "out_outReal"));
                let mut names = BTreeSet::new();
                expr_var_names(value, &mut names);
                assert!(names.contains("inReal"));
                assert!(!names.contains("i") && !names.contains("outIdx"));
            }
            other => panic!("unexpected stmt: {other:?}"),
        }
    }

    #[test]
    fn transition_appends_lag_shift() {
        let f = func_with_body(vec![
            decl("i", VarType::Integer),
            decl("outIdx", VarType::Integer),
            Statement::While {
                condition: le(var("i"), var("endIdx")),
                body: vec![
                    assign(
                        acc("outReal", var("outIdx")),
                        sub(
                            acc("inReal", var("i")),
                            acc("inReal", sub(var("i"), Expr::IntLiteral(2))),
                        ),
                    ),
                    assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))),
                    assign(var("i"), add(var("i"), Expr::IntLiteral(1))),
                ],
            },
        ]);
        let m = analyze(&f).unwrap();
        let t = build_transition(&m, &TestNames).unwrap();
        // output write + value retain + lag2=lag1 + lag1=bar
        assert_eq!(t.len(), 4);
        match &t[2] {
            Statement::Assign { target, value, .. } => {
                assert!(matches!(target, Expr::Var(v) if v == "sp->lag2_inReal"));
                assert!(matches!(value, Expr::Var(v) if v == "sp->lag1_inReal"));
            }
            other => panic!("unexpected stmt: {other:?}"),
        }
        match &t[3] {
            Statement::Assign { target, value, .. } => {
                assert!(matches!(target, Expr::Var(v) if v == "sp->lag1_inReal"));
                assert!(matches!(value, Expr::Var(v) if v == "inReal"));
            }
            other => panic!("unexpected stmt: {other:?}"),
        }
    }

    #[test]
    fn countdown_loop_finds_input_cursor() {
        // nbBar countdown, today cursor (AD-style).
        let f = func_with_body(vec![
            decl("today", VarType::Integer),
            decl("outIdx", VarType::Integer),
            decl("nbBar", VarType::Integer),
            decl("ad", VarType::Real),
            Statement::While {
                condition: Expr::BinOp(
                    Box::new(var("nbBar")),
                    BinOp::NotEq,
                    Box::new(Expr::IntLiteral(0)),
                ),
                body: vec![
                    assign(var("ad"), add(var("ad"), acc("inReal", var("today")))),
                    assign(acc("outReal", var("outIdx")), var("ad")),
                    assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))),
                    assign(var("today"), add(var("today"), Expr::IntLiteral(1))),
                    assign(var("nbBar"), sub(var("nbBar"), Expr::IntLiteral(1))),
                ],
            },
        ]);
        let m = analyze(&f).expect("analyzes");
        assert_eq!(m.loop_form, LoopForm::Countdown);
        assert_eq!(m.cursor, "today");
        assert_eq!(m.counter(), Some("nbBar"));
        assert_eq!(m.tier, StreamTier::T2);
        assert_eq!(m.state, vec![("ad".into(), VarType::Real)]);
        // Transition must drop today/outIdx/nbBar bookkeeping.
        let t = build_transition(&m, &TestNames).unwrap();
        assert_eq!(t.len(), 3); // ad update + output write + value retain
    }

    // -- #229 rescan-window fold: the fail-closed conditions -----------------
    //
    // The corpus exercises only two of the four refusals: AVGDEV / IMI /
    // HT_TRENDLINE / HT_TRENDMODE have no derived ring at all, and no shipped
    // function has a ring that is present but unusable. These build the
    // statements directly so each condition is pinned on its own, and so the
    // dangerous case -- a matching ring EXISTS and the window is dropped
    // anyway while one read still names a raw column -- is covered.

    /// `ta_highlowrange(inHigh[idx], inLow[idx])` -- a two-array pure-helper
    /// shape, the same form the candlesticks fold.
    fn hlr(idx: Expr) -> Expr {
        Expr::FuncCall(
            "ta_highlowrange".into(),
            vec![acc("inHigh", idx.clone()), acc("inLow", idx)],
        )
    }
    fn cursor_minus(w: &str) -> Expr {
        sub(var("i"), var(w))
    }
    fn trail_minus(w: &str) -> Expr {
        sub(var("trailIdx"), var(w))
    }

    /// The statement every case below shares: one window read and one trailing
    /// read of the SAME shape, in one expression — the entanglement
    /// `ta_CDLADVANCEBLOCK.c:186` has and the reason the two folds must be told
    /// apart by index form rather than by shape.
    fn win_stmts() -> Vec<Statement> {
        vec![assign(
            var("total"),
            add(
                var("total"),
                sub(hlr(cursor_minus("w")), hlr(trail_minus("w"))),
            ),
        )]
    }

    fn derived_ring(back: i64) -> RingSpec {
        RingSpec {
            var: "trailIdx".into(),
            arrays: vec!["derived".into()],
            back,
            fwd: 0,
            lag_ge1: false,
            served: Vec::new(),
            derived: Some(DerivedRing {
                slot: "derived".into(),
                expr: hlr(trail_minus("w")),
                raw_arrays: vec!["inHigh".into(), "inLow".into()],
            }),
        }
    }

    fn scanned_win(cap: i64) -> Vec<(String, Expr, BTreeSet<String>)> {
        vec![(
            "w".into(),
            Expr::IntLiteral(cap),
            ["inHigh".to_string(), "inLow".to_string()]
                .into_iter()
                .collect(),
        )]
    }

    fn floor_at(f: i64) -> BTreeMap<String, i64> {
        [("w".to_string(), f)].into_iter().collect()
    }

    #[test]
    fn window_folds_when_a_deep_enough_derived_ring_holds_the_shape() {
        let folds =
            eligible_window_folds(&win_stmts(), &scanned_win(3), &floor_at(0), &[derived_ring(2)], "i");
        assert_eq!(folds.len(), 1, "one shape, one fold");
        assert_eq!(folds[0].ring_var, "trailIdx");
        let bars = vec!["inHigh".to_string(), "inLow".to_string()];
        let (folded, dropped) = apply_window_folds(win_stmts(), &folds, "i", &bars);
        assert!(dropped.contains("w"), "the window keeps no buffer");
        // The window read became a ring read; the TRAILING read of the same
        // shape did NOT — it is `fold_derived_reads`' business and still names
        // the raw columns here.
        let txt = format!("{folded:?}");
        assert!(txt.contains("derivedAt_trailIdx"), "routed: {txt}");
        assert!(
            txt.contains("Var(\"trailIdx\")"),
            "the trailing read is untouched: {txt}"
        );
        assert!(!has_window_read(&folded, "w", "i", &bars));
    }

    #[test]
    fn window_keeps_its_buffer_when_one_read_is_raw() {
        // Same shape, same ring — plus one bare `inLow[i - w]`. That read keys
        // as `ArrayAccess(inLow, 0)`, which no derived ring can hold, so the
        // whole window is refused. This is the fail-open that would otherwise
        // drop a buffer something still reads.
        let mut stmts = win_stmts();
        stmts.push(assign(
            var("other"),
            add(var("other"), acc("inLow", cursor_minus("w"))),
        ));
        let folds = eligible_window_folds(&stmts, &scanned_win(3), &floor_at(0), &[derived_ring(2)], "i");
        assert!(folds.is_empty(), "one raw read refuses the whole window");
    }

    #[test]
    fn window_refuses_an_oldest_slot_ring_when_it_reads_the_cursor() {
        // `back == 0` is the layout that stores the current bar AFTER the body,
        // so slot `pos` holds the trailing bar at read time: a window reading
        // offset 0 cannot be served from it.
        //
        // cap 1 is the ONLY depth at which a `back == 0` ring clears
        // `back + 1 >= cap`, so it is the only cap at which this test measures
        // the layout rather than the depth.
        let folds =
            eligible_window_folds(&win_stmts(), &scanned_win(1), &floor_at(0), &[derived_ring(0)], "i");
        assert!(folds.is_empty(), "an oldest-slot ring cannot serve the cursor");
        // Control: the same cap with an absolute-mod ring DOES fold, so the
        // emptiness above is the filter and not the parameters.
        let folds =
            eligible_window_folds(&win_stmts(), &scanned_win(1), &floor_at(0), &[derived_ring(1)], "i");
        assert_eq!(folds.len(), 1, "back > 0 at the same cap folds");
    }

    #[test]
    fn window_past_the_cursor_folds_into_an_oldest_slot_ring_at_any_cap() {
        let param_cap = vec![(
            "w".to_string(),
            var("P"),
            ["inHigh".to_string(), "inLow".to_string()].into_iter().collect(),
        )];
        let folds = eligible_window_folds(&win_stmts(), &param_cap, &floor_at(1), &[derived_ring(0)], "i");
        assert_eq!(folds.len(), 1, "offsets from 1 up are all stored");
        let folds = eligible_window_folds(&win_stmts(), &param_cap, &floor_at(0), &[derived_ring(0)], "i");
        assert!(folds.is_empty(), "offset 0 is not stored yet");
        let folds = eligible_window_folds(&win_stmts(), &param_cap, &floor_at(1), &[derived_ring(2)], "i");
        assert!(folds.is_empty(), "a back > 0 ring needs a literal cap to compare");
    }

    #[test]
    fn a_window_stopping_before_the_cursor_reads_offsets_down_to_1() {
        let anchored = |op: BinOp| Statement::ForC {
            init: Box::new(assign(var("j"), sub(var("i"), var("E")))),
            condition: Expr::BinOp(Box::new(var("j")), op, Box::new(var("i"))),
            update: Box::new(Statement::Expr(Expr::PostIncrement(Box::new(var("j"))))),
            body: vec![assign(var("total"), add(var("total"), acc("inReal", var("j"))))],
        };
        for (op, floor) in [(BinOp::Less, 1), (BinOp::LessEq, 0)] {
            let out = reindex_cursor_windows(&[anchored(op.clone())], "i");
            let Statement::ForC { init, condition, body, .. } = &out[0] else {
                panic!("{op:?}: still a loop")
            };
            assert_eq!(format!("{init:?}"), format!("{:?}", assign(var("j"), var("E"))));
            let ge = Expr::BinOp(Box::new(var("j")), BinOp::GreaterEq, Box::new(Expr::IntLiteral(floor)));
            assert_eq!(*condition, ge, "{op:?}: offsets stop at {floor}");
            let read = assign(var("total"), add(var("total"), acc("inReal", sub(var("i"), var("j")))));
            assert_eq!(format!("{:?}", body[0]), format!("{read:?}"), "bars still oldest first");
            let (bounds, floors) = merge_window_bounds(&out).expect("one bound");
            assert_eq!(bounds["j"], add(var("E"), Expr::IntLiteral(1)), "{op:?}: cap stays E + 1");
            assert_eq!(floors["j"], floor);
        }
        // Not anchored at the cursor: left as written.
        let mut off = anchored(BinOp::Less);
        if let Statement::ForC { condition, .. } = &mut off {
            *condition = Expr::BinOp(Box::new(var("j")), BinOp::Less, Box::new(var("k")));
        }
        let out = reindex_cursor_windows(std::slice::from_ref(&off), "i");
        assert_eq!(format!("{:?}", out[0]), format!("{off:?}"));
    }

    #[test]
    fn window_refuses_a_same_key_subtree_reading_two_bars() {
        // [`shape_key`] blanks indices, so an expression reading its columns at
        // DIFFERENT bars keys identically to one reading them all at the window
        // bar. Electing the well-formed one must not license rewriting the
        // mixed one: that would substitute one stored scalar for a two-bar
        // expression and delete the second read outright, with the window
        // buffer gone and no residue for `has_window_read` to catch.
        //
        // Reaching it needs the mixed subtree's own Derived child to be a
        // shape with a ring of its own -- a bare column read keys as
        // `ArrayAccess(inHigh, 0)`, which no ring can hold, so the plain mixed
        // case is refused one step earlier. Hence the nesting. No shipped
        // indicator writes it; the guard is why one could.
        let inner = |idx: Expr| {
            Expr::FuncCall(
                "ta_highlowrange".into(),
                vec![acc("inHigh", idx.clone()), acc("inLow", idx)],
            )
        };
        // `ta_candlecolor` sorts before `ta_highlowrange`, so the OUTER fold is
        // applied first -- the order in which the hazard is live. Applied the
        // other way the inner rewrite changes the outer's key and the outer
        // fold simply stops matching.
        let outer = |o_idx: Expr, i_idx: Expr| {
            Expr::FuncCall(
                "ta_candlecolor".into(),
                vec![inner(i_idx), acc("inOpen", o_idx)],
            )
        };
        let well_formed = outer(cursor_minus("w"), cursor_minus("w"));
        let mixed = outer(sub(var("i"), Expr::IntLiteral(1)), cursor_minus("w"));
        assert_eq!(
            shape_key(&well_formed),
            shape_key(&mixed),
            "the two key alike -- that is the whole hazard"
        );
        let rings = vec![
            derived_ring(2),
            RingSpec {
                var: "trailOuter".into(),
                arrays: vec!["derived".into()],
                back: 2,
                fwd: 0,
                lag_ge1: false,
                served: Vec::new(),
                derived: Some(DerivedRing {
                    slot: "derived".into(),
                    expr: outer(trail_minus("w"), trail_minus("w")),
                    raw_arrays: vec!["inOpen".into(), "inHigh".into(), "inLow".into()],
                }),
            },
        ];
        let stmts = vec![
            assign(var("a"), add(var("a"), well_formed)),
            assign(var("b"), add(var("b"), mixed)),
        ];
        let folds = eligible_window_folds(&stmts, &scanned_win(3), &floor_at(0), &rings, "i");
        assert!(!folds.is_empty(), "the well-formed read is still elected");
        let bars = vec!["inOpen".to_string(), "inHigh".to_string(), "inLow".to_string()];
        let (folded, _) = apply_window_folds(stmts, &folds, "i", &bars);
        let txt = format!("{folded:?}");
        assert!(
            txt.contains("ArrayAccess(\"inOpen\", BinOp(Var(\"i\"), Sub, IntLiteral(1)))"),
            "the second bar's read survives the fold: {txt}"
        );
    }

    #[test]
    fn window_refuses_a_ring_shallower_than_the_window() {
        // cap 4 needs offsets 0..3, so `back + 1 >= 4`. At back == 2 the ring
        // spans three bars and the deepest read would name the wrong one.
        let folds =
            eligible_window_folds(&win_stmts(), &scanned_win(4), &floor_at(0), &[derived_ring(2)], "i");
        assert!(folds.is_empty(), "cap 4 needs back >= 3");
        let folds =
            eligible_window_folds(&win_stmts(), &scanned_win(4), &floor_at(0), &[derived_ring(3)], "i");
        assert_eq!(folds.len(), 1, "back == 3 is exactly deep enough");
    }

    #[test]
    fn window_refuses_a_ring_of_another_shape() {
        // Shape keys carry the callee and its non-index arguments, which is what
        // keeps CDLADVANCEBLOCK's four settings routed to four different rings.
        let mut other = derived_ring(2);
        other.derived.as_mut().unwrap().expr = Expr::FuncCall(
            "ta_realbody".into(),
            vec![acc("inClose", trail_minus("w")), acc("inOpen", trail_minus("w"))],
        );
        let folds = eligible_window_folds(&win_stmts(), &scanned_win(3), &floor_at(0), &[other], "i");
        assert!(folds.is_empty(), "a different shape is not a match");
    }

    #[test]
    fn derived_ring_refuses_a_shape_reading_two_bars() {
        // The ring side of the same hazard, and the older one: `classify_v`
        // selects a trailing bar with `expr_mentions(idx, var)`, which BOTH
        // `in*[T]` and `in*[T-1]` satisfy, so a two-bar shape passes the
        // classifier. A ring stores one scalar per bar and cannot reproduce it.
        let two_bar = Expr::FuncCall(
            "ta_highlowrange".into(),
            vec![
                acc("inHigh", var("T")),
                acc("inLow", sub(var("T"), Expr::IntLiteral(1))),
            ],
        );
        let stmts = vec![assign(var("total"), add(var("total"), two_bar))];
        let mut trailing: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        trailing.insert(
            "T".into(),
            ["inHigh".to_string(), "inLow".to_string()].into_iter().collect(),
        );
        let bars = vec!["inHigh".to_string(), "inLow".to_string()];
        assert!(
            eligible_derived(&stmts, &trailing, &bars).is_empty(),
            "a two-bar shape is not a per-bar scalar"
        );
        // Control: the same shape read at ONE bar is elected, so the emptiness
        // above is the guard and not the fixture.
        let one_bar = Expr::FuncCall(
            "ta_highlowrange".into(),
            vec![acc("inHigh", var("T")), acc("inLow", var("T"))],
        );
        let stmts = vec![assign(var("total"), add(var("total"), one_bar))];
        assert_eq!(eligible_derived(&stmts, &trailing, &bars).len(), 1);
    }

    #[test]
    fn window_refuses_a_non_literal_bound() {
        // A parameter-bounded rescan (AVGDEV's `optInTimePeriod`) gives no
        // number to compare the ring depth against, so it is never folded.
        let scanned = vec![(
            "w".to_string(),
            var("optInTimePeriod"),
            ["inHigh".to_string(), "inLow".to_string()]
                .into_iter()
                .collect(),
        )];
        let folds = eligible_window_folds(&win_stmts(), &scanned, &floor_at(0), &[derived_ring(9)], "i");
        assert!(folds.is_empty(), "an unbounded window cannot be sized");
    }

    #[test]
    fn apply_window_folds_keeps_a_window_with_residue() {
        // The second, independent gate: hand it a fold that covers only part of
        // the reads and it must decline to drop the buffer even though the fold
        // itself is well-formed.
        let mut stmts = win_stmts();
        stmts.push(assign(
            var("other"),
            add(var("other"), acc("inLow", cursor_minus("w"))),
        ));
        let fold = WindowFold {
            win_var: "w".into(),
            ring_var: "trailIdx".into(),
            expr: hlr(cursor_minus("w")),
        };
        let bars = vec!["inHigh".to_string(), "inLow".to_string()];
        let (_, dropped) = apply_window_folds(stmts, &[fold], "i", &bars);
        assert!(dropped.is_empty(), "a surviving raw read keeps the window");
    }

    // -----------------------------------------------------------------
    // Step-local scratch vs carried state (issue #252)
    //
    // The rule is definite assignment over the WHOLE transition, not over
    // its straight-line prefix: a local is a step temp exactly when every
    // path assigns it whole before referencing it.
    // -----------------------------------------------------------------

    /// Wrap per-bar statements in the canonical steady loop, with the
    /// bookkeeping the analyzer expects (`outIdx`, cursor `i`).
    fn steady_loop(decls: Vec<Statement>, per_bar: Vec<Statement>) -> Vec<Statement> {
        let mut body = vec![decl("i", VarType::Integer), decl("outIdx", VarType::Integer)];
        body.extend(decls);
        let mut inner = per_bar;
        inner.push(assign(var("outIdx"), add(var("outIdx"), Expr::IntLiteral(1))));
        inner.push(assign(var("i"), add(var("i"), Expr::IntLiteral(1))));
        body.push(Statement::While {
            condition: le(var("i"), var("endIdx")),
            body: inner,
        });
        body
    }

    fn iff(condition: Expr, then_body: Vec<Statement>, else_body: Vec<Statement>) -> Statement {
        Statement::If {
            condition,
            then_body,
            else_body,
            cond_comments: vec![],
        }
    }

    fn names(fields: &[ScalarField]) -> Vec<&str> {
        fields.iter().map(|(n, _)| n.as_str()).collect()
    }

    /// Both arms assign it, so nothing from the previous bar can be read.
    /// The old prefix rule stopped at the `if` and carried `x` for ever.
    /// The one-armed complement is [`conditional_write_is_carried_state`].
    #[test]
    fn scratch_assigned_on_both_branch_arms_is_a_temp() {
        let f = func_with_body(steady_loop(
            vec![decl("x", VarType::Real)],
            vec![
                iff(
                    le(acc("inReal", var("i")), Expr::Literal(0.0)),
                    vec![assign(var("x"), Expr::Literal(1.0))],
                    vec![assign(var("x"), Expr::Literal(2.0))],
                ),
                assign(acc("outReal", var("outIdx")), var("x")),
            ],
        ));
        let m = analyze(&f).expect("analyzes");
        assert_eq!(names(&m.temps), ["x"]);
        assert!(m.state.is_empty());
    }

    /// MFI's shape: a running sum's compound update comes FIRST, and used to
    /// end the prefix scan — carrying every temp below it. The sum is still
    /// state; the temp below it is not.
    #[test]
    fn temp_below_a_compound_update_is_still_a_temp() {
        let f = func_with_body(steady_loop(
            vec![decl("sum", VarType::Real), decl("t", VarType::Real)],
            vec![
                Statement::Assign {
                    target: var("sum"),
                    value: acc("inReal", var("i")),
                    compound: true,
                },
                assign(
                    var("t"),
                    Expr::BinOp(
                        Box::new(acc("inReal", var("i"))),
                        BinOp::Mul,
                        Box::new(Expr::Literal(2.0)),
                    ),
                ),
                assign(acc("outReal", var("outIdx")), add(var("sum"), var("t"))),
            ],
        ));
        let m = analyze(&f).expect("analyzes");
        assert_eq!(names(&m.state), ["sum"]);
        assert_eq!(names(&m.temps), ["t"]);
    }

    /// A loop body may run zero times, so what it assigns is not definite
    /// below the loop — `acc` stays carried.
    #[test]
    fn assignment_inside_an_inner_loop_does_not_escape_it() {
        let f = func_with_body(steady_loop(
            vec![decl("acc", VarType::Real)],
            vec![
                Statement::For {
                    var: "k".into(),
                    count: Expr::IntLiteral(3),
                    body: vec![assign(var("acc"), acc("inReal", var("i")))],
                },
                assign(acc("outReal", var("outIdx")), var("acc")),
            ],
        ));
        let m = analyze(&f).expect("analyzes");
        assert_eq!(names(&m.state), ["acc"]);
    }

    /// Seeded before the rescan loop, so every read inside it is covered:
    /// the accumulator is a temp even though the loop compounds into it.
    #[test]
    fn accumulator_seeded_before_its_rescan_loop_is_a_temp() {
        let f = func_with_body(steady_loop(
            vec![decl("acc", VarType::Real)],
            vec![
                assign(var("acc"), Expr::Literal(0.0)),
                Statement::For {
                    var: "k".into(),
                    count: Expr::IntLiteral(3),
                    body: vec![Statement::Assign {
                        target: var("acc"),
                        value: acc("inReal", var("i")),
                        compound: true,
                    }],
                },
                assign(acc("outReal", var("outIdx")), var("acc")),
            ],
        ));
        let m = analyze(&f).expect("analyzes");
        assert_eq!(names(&m.temps), ["acc"]);
        assert!(m.state.is_empty());
    }

    /// An arm that cannot fall through imposes nothing at the merge below
    /// it, so the assignment on the surviving path is definite. Exercised
    /// against the classifier directly: [`analyze`] refuses a mid-loop
    /// `return` before this can be reached, and the arm is here so a future
    /// tier that lifts that refusal inherits the right answer.
    #[test]
    fn a_diverging_arm_does_not_block_the_merge() {
        for diverge in [Statement::Return { value: None }, Statement::Break] {
            let stmts = vec![
                iff(
                    le(acc("inReal", var("i")), Expr::Literal(0.0)),
                    vec![diverge],
                    vec![assign(var("x"), Expr::Literal(1.0))],
                ),
                assign(acc("outReal", var("outIdx")), var("x")),
            ];
            let temps = step_local_scratch(&stmts, &["x".to_string()]);
            assert!(temps.contains("x"), "the surviving path assigns x whole");
        }
    }

    /// ...but a statement BELOW the diverging one is still emitted, so a
    /// candidate only that statement mentions stays carried rather than
    /// becoming a local with no reaching assignment.
    #[test]
    fn a_read_below_a_diverging_statement_still_carries() {
        let stmts = vec![
            Statement::Break,
            assign(acc("outReal", var("outIdx")), var("x")),
        ];
        let temps = step_local_scratch(&stmts, &["x".to_string()]);
        assert!(temps.is_empty(), "unreachable reads are still conservative");
    }

    /// A `switch` with no `default` falls straight through on an unmatched
    /// subject, so it establishes nothing.
    #[test]
    fn switch_without_a_default_arm_establishes_nothing() {
        let arm = |v: f64| vec![assign(var("x"), Expr::Literal(v))];
        let mk = |default: Vec<Statement>| {
            func_with_body(steady_loop(
                vec![decl("x", VarType::Real)],
                vec![
                    Statement::Switch {
                        expr: var("i"),
                        cases: vec![("0".into(), arm(1.0)), ("1".into(), arm(2.0))],
                        default,
                    },
                    assign(acc("outReal", var("outIdx")), var("x")),
                ],
            ))
        };
        let no_default = mk(vec![]);
        let open = analyze(&no_default).expect("analyzes");
        assert_eq!(names(&open.state), ["x"]);
        let with_default = mk(arm(3.0));
        let closed = analyze(&with_default).expect("analyzes");
        assert_eq!(names(&closed.temps), ["x"]);
        assert!(closed.state.is_empty());
    }

    /// Element-wise writes never assign a fixed-size array WHOLE, so one
    /// stays carried however early the write sits.
    #[test]
    fn an_element_wise_written_array_stays_carried() {
        let f = func_with_body(steady_loop(
            vec![decl("buf", VarType::RealArray("3".into()))],
            vec![
                assign(acc("buf", Expr::IntLiteral(0)), acc("inReal", var("i"))),
                assign(
                    acc("outReal", var("outIdx")),
                    acc("buf", Expr::IntLiteral(0)),
                ),
            ],
        ));
        let m = analyze(&f).expect("analyzes");
        assert_eq!(names(&m.state), ["buf"]);
    }


    // ---- a peek frame's output seed ----------------------------------------

    fn out_local() -> &'static str {
        "cur_outReal"
    }

    // Owned rather than a slice so the cases below stay `dead(vec![..])`; the
    // lint is right that nothing consumes it, and wrong that it matters here.
    #[allow(clippy::needless_pass_by_value)]
    fn dead(body: Vec<Statement>) -> bool {
        let out = BTreeSet::from([out_local().to_owned()]);
        !crate::backends::local_init::read_unassigned(&body, &out, &out).contains(out_local())
    }

    fn ret_it() -> Statement {
        Statement::Return { value: Some(var(out_local())) }
    }

    fn branch(condition: Expr, then_body: Vec<Statement>, else_body: Vec<Statement>) -> Statement {
        Statement::If { condition, then_body, else_body, cond_comments: vec![] }
    }

    #[test]
    fn an_unconditional_write_ahead_of_every_read_drops_the_seed() {
        assert!(dead(vec![assign(var(out_local()), var("t")), ret_it()]));
    }

    /// The frame's own early exit is rewritten to `return cur_x`, so an exit
    /// that computes nothing reads the seed and must keep it.
    #[test]
    fn an_early_exit_that_writes_nothing_keeps_the_seed() {
        assert!(!dead(vec![
            branch(var("degenerate"), vec![ret_it()], vec![]),
            assign(var(out_local()), var("t")),
        ]));
    }

    /// The period-1 identity arm (EMA, ZLEMA): it writes and leaves, so the
    /// path that skips it still reaches the unconditional write below.
    #[test]
    fn an_arm_that_writes_and_returns_leaves_the_fallthrough_provable() {
        assert!(dead(vec![
            branch(
                var("period1"),
                vec![assign(var(out_local()), var("inReal")), ret_it()],
                vec![],
            ),
            assign(var(out_local()), var("t")),
        ]));
    }

    #[test]
    fn an_else_arm_that_writes_and_returns_counts_the_same_as_a_then_arm() {
        assert!(dead(vec![
            branch(
                var("ok"),
                vec![],
                vec![assign(var(out_local()), var("inReal")), ret_it()],
            ),
            assign(var(out_local()), var("t")),
        ]));
    }

    #[test]
    fn both_arms_writing_drops_the_seed() {
        assert!(dead(vec![branch(
            var("odd"),
            vec![assign(var(out_local()), var("a"))],
            vec![assign(var(out_local()), var("b"))],
        )]));
    }

    /// One arm writes and rejoins, the other never mentions it: the rejoined
    /// path leaves the seed live for whatever reads it below.
    #[test]
    fn an_arm_that_writes_without_leaving_keeps_the_seed() {
        assert!(!dead(vec![
            branch(var("odd"), vec![assign(var(out_local()), var("a"))], vec![]),
            ret_it(),
        ]));
    }

    #[test]
    fn a_compound_assignment_keeps_the_seed() {
        assert!(!dead(vec![Statement::Assign {
            target: var(out_local()),
            value: var("t"),
            compound: true,
        }]));
    }

    #[test]
    fn a_write_whose_value_reads_it_keeps_the_seed() {
        assert!(!dead(vec![assign(
            var(out_local()),
            add(var(out_local()), Expr::IntLiteral(1)),
        )]));
    }

    #[test]
    fn a_condition_that_reads_it_keeps_the_seed() {
        assert!(!dead(vec![
            branch(
                le(var(out_local()), Expr::IntLiteral(0)),
                vec![assign(var(out_local()), var("a"))],
                vec![assign(var(out_local()), var("b"))],
            ),
            ret_it(),
        ]));
    }

    /// The sole store sits in a loop body, which is not provably entered.
    #[test]
    fn a_write_only_a_loop_body_makes_keeps_the_seed() {
        assert!(!dead(vec![
            Statement::ForC {
                init: Box::new(assign(var("i"), Expr::IntLiteral(0))),
                condition: le(var("i"), var("n")),
                update: Box::new(assign(var("i"), add(var("i"), Expr::IntLiteral(1)))),
                body: vec![assign(var(out_local()), var("t"))],
            },
            ret_it(),
        ]));
    }

    /// A composed frame forwards the sub-stream's value from a switch arm,
    /// which is data-picked: no arm is provably taken.
    #[test]
    fn a_write_only_a_switch_arm_makes_keeps_the_seed() {
        assert!(!dead(vec![
            Statement::Switch {
                expr: var("maType"),
                cases: vec![("0".to_string(), vec![assign(var(out_local()), var("sub"))])],
                default: vec![],
            },
            ret_it(),
        ]));
    }

    /// Not mentioning it at all is not the same as writing it: the emitter
    /// keeps the seed rather than reasoning about a local nothing touches.
    #[test]
    fn a_body_that_never_mentions_it_keeps_the_seed() {
        assert!(!dead(vec![assign(var("other"), var("t"))]));
    }

}
