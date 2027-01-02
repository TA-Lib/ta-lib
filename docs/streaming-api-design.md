# Streaming (incremental) API

Every function in the corpus streams, in C, Rust, Java, C#, TypeScript and Go: a handle warmed
on history, then one bar in and that bar's value out, bit-identical to what the
batch tier reports for the same bar. The flag is per function (`stream` in the
YAML `flags:`, surfaced as `TA_FUNC_FLG_STREAM`); everything else — the plan,
the state shape, the tier — is derived from the IR, and
`ta_codegen stream-census` prints what each function derives today.

This file is the contract and the shape. The error model is
https://ta-lib.org/spec/errors/; the gates are `src/tools/ta_regtest/CLAUDE.md`.

## Lifecycle

1. **`open(history[], params) → (handle, value)`** — validates the parameters
   exactly as the batch guarded entry does, consumes the history in one pass,
   and returns a typed handle plus the value at the last history bar. It
   requires `historyLen >= lookback + 1` (the unstable period in effect
   included); with less there is no defined value yet, and the call fails with
   `TA_INSUFFICIENT_HISTORY` — the library's one recoverable condition, which is
   why it carries its own code. The history may be freed afterwards.
2. **`update(handle, bar) → value`** — once per CLOSED bar. Always produces the
   new value; the handle is sized at open.
3. **`peek(handle, bar) → value`** — a provisional bar, evaluated without
   committing. Call it as often as the forming bar is revised.
4. **`close(handle)`** — explicit in C, nothing in the managed backends.

Parameters and history are fixed at open; changing a parameter means a new
stream. The handle is opaque and tied to the library version that created it —
it is not serializable and never crosses a process boundary. The sanctioned
checkpoint story is retaining history and re-opening, which is bit-identical by
contract.

**The handle reports its own `OutRange`** — `[begIdx, begIdx + count)`, the bars
it has an output for, in the input series' coordinates: `TA_<N>_OutRange`,
`out_range()`, `outRange()` (Java, TypeScript), `OutRange` (C#, Go). It is the batch tier's range and lives
in the batch tier's domain, so the last bar a handle can reach is `INDEX_MAX`:
past it `update` and `advance` refuse, permanently. Which calls move
it is rules rU4, rH5 and rH6 (https://ta-lib.org/spec/streaming/#ru4); how the
refusal is spelled, https://ta-lib.org/spec/#failures.

**`Advance` counts a bar the handle was not fed** — `TA_<N>_Advance`,
`advance()`, `Advance()`, emitted per handle class in every backend as
`OutRange` is. It moves the count by one and nothing else, so
the skipped bar's output is the previous one, held. It exists because a rejected
`update` changes nothing: a caller with a corrected value re-feeds the bar, and
one without says so here rather than letting two handles on one feed drift a bar
apart. The `INDEX_MAX` ceiling is what makes it fallible: C's returns a
`TA_RetCode`, Rust's `Result<(), RetCode>`, Go's an `error`, and Java's, C#'s and
TypeScript's are `void` and throw.

Multi-output functions produce one value per output per update: an out-pointer
each in C, a tuple in Rust, a caller-owned sink in Java, a `<N>Out` in TypeScript
(filled into the caller's sink when one is passed), a `readonly record struct` in C#,
positional results in Go.

## Peek commits nothing, and copies nothing that grows

`peek` returns exactly what `update` would return for that bar, bit-identically,
because it is the same generated transition run as a second frame: a store into
a handle buffer becomes two locals — the slot it targeted and the value it held
— every load that could land on that slot selects them back, and a store no load
can reach this bar is deleted outright. Nothing else about the body changes, so
it is the same numbers in the same order.

What that buys is the cost model. No backend copies a handle's BUFFERS, so the
frame's own overhead is a fixed number of bytes whatever the period. No backend
copies the struct either: a state field the frame writes becomes a local of the
same name, seeded from the handle, and in C the handle is bound `const` so a
frame that stored through it would not compile.
Java, C# and TypeScript additionally offer the accumulators to the shadow
rewrite, because a managed array field is a reference and localizing one means
cloning it; a clone survives only where the rewrite refuses, which no shipped
function makes it do. The offer is made from every backend or from none —
bit-identity has no room for a per-backend difference in what the frame rewrites.

No form writes the handle. That is what keeps Rust's `peek` a `&self` method and
every backend's handles concurrently peekable, including two threads peeking the
same handle.

The property is structural, not observable: a peek that copied and then wrote
the copy would still answer correctly, so no value gate can see the difference.
Each backend therefore carries its own sweep over every streamable function —
`peek_suite` for C, `no_rust_peek_copies_the_handle`,
`no_java_peek_copies_the_handle`, `no_csharp_peek_copies_the_handle` — asserting
that a frame is what runs and that no shipped function has fallen back from the
shadow to copying an accumulator.

Every backend's frame drops the handle qualifier on a localized field, so each
renderer that keys on how a name is spelled has to classify the bare name as it
classified the qualified one — `fma::stream_base` does that for C and Rust
alike, and a spelling that classified differently would move a fused site by
about one ULP with nothing pointing at it. Rust needs one thing more: the
`while i <= n` → `for i in ..` lowering is off inside a frame, since it rebinds
the counter as `usize`.

## `OpenAndFill` — the warm-up output `open` would have thrown away

`open` already computes the whole batch output internally and keeps only the last
value, so a "backfill then go live" bootstrap otherwise pays two passes.
`open_and_fill` keeps the output: everything `open` does, plus the full-history
arrays, bit-identical to `batch(0, historyLen-1)`, in the same single pass.

It is a separate entry point; `open` is byte-for-byte unchanged. The signature is
`open`'s input head followed by `batch`'s output tail — one array per output plus
`outBegIdx`/`outNBElement`. There is no `startIdx`: pinning bar 0 is what makes
the fill bit-exact. Rejection is `open`'s, not `batch`'s, so short history is an
error here rather than a success with empty output.

Outputs may not alias the inputs or each other — not because the fill would
compute the wrong answer, which it does not, but because the margin between its
writes and the ring seeds' reads of the input tail is an accident of each body's
arithmetic that nothing asserts.

The saving is one-time warm-up work, so the case for it is ergonomics, one fewer
full-history allocation, and closing the two-pass footgun — not steady-state
throughput.

## Semantic definition

For every function F, parameters p and series `x[0..t]`: after `open(x[0..k], p)`
for any `k+1 >= lookback + 1`, then `update(x[k+1]) … update(x[t])`, the stream
value at every bar where batch reports an output is **bit-identical** to
`batch_F(0, t, x[0..t])` at that bar, under the same settings. In C no setting
may change while a stream is open (https://ta-lib.org/spec/settings-threads/#idle-settings).

- **The range matches batch too, not just the values.** After a handle has been
  fed `N` bars by an opener and `update`, its `OutRange` is what the batch call
  over those same bars reports.
- **The history given to `open` defines bar 0.** For seedings that depend on the
  whole history, that is the definition, by design.
- **State is carried forward, never re-seeded.** Every update continues the
  computation batch would run from bar 0, which is what makes bit-exactness
  possible at all.
- **Unstable period** is honored as in batch, where with full history it only
  delays the first visible output.
- **Non-finite input: single values are rejected, arrays are not checked.** An
  input array is never scanned in either tier — keeping one free of NaN and ±Inf
  is the caller's responsibility, and passing a non-finite one is undefined
  behaviour. A scan is a whole extra pass over caller memory, and folding it into
  the main loop instead would trade that for a worse contract: a rejection
  partway through a fill, output already half written. A single value is always
  checked, in both tiers, because it is one comparison: every bar in every input
  slot, and every real optional parameter, where the range test would otherwise
  admit NaN (`x < min` and `x > max` are both false for it, so the check is
  spelled inverted, `!(x >= min && x <= max)`).

  The per-bar rejection earns its cost from the retained state. Batch is handed a
  series, computes and forgets, so a NaN reaches only the outputs depending on
  that bar; a handle carries recursive accumulators, so one non-finite bar
  poisons every value it will ever produce afterwards. The finite check runs
  before any STATE is written, so "the handle is unchanged" holds whole — a
  rejected `Update` does not move `OutRange` either.

  Composition is where even the state half fails: a sub-stream re-checks an
  intermediate the library itself computed and rejects it after its siblings have
  advanced. Closing that would mean giving every function an internal, unchecked
  per-bar entry point for composition to call, which buys nothing inside the
  supported input range.
- **A function whose documented output domain includes NaN or ±Inf may not drive
  another function's sub-stream.** Such a callee would make the rejection above
  routine rather than exotic, so `streaming::reject_nonfinite_callees` refuses the
  combination at generation time. Clearing such a failure means either a
  `PRAGMA TA_ALT={STREAM,ALL_LANGUAGES}` body for the callee without the domain
  hole, or teaching the composed emitter to carry a rejection out of the step.
  None of the `nan_inf_output` functions is composed by anything today, so the
  gate is dormant against the shipped corpus; `nan_inf_callee_is_refused` injects
  the flag onto MA so it can be seen firing.

Batch and stream share no emitted code — both come from the same IR through
independent emitters — so a common invisible bug has no shared surface to live
in.

## API shape per language

C: every entry point returns `TA_RetCode`, "Stream" appears only in the handle
type, the handle leads and everything after it is in batch order, every
declaration carries `TA_LIB_API` (the Windows shared build exports nothing
without it), and allocation uses `TA_Malloc`/`TA_Free`.

```c
TA_LIB_API TA_RetCode TA_SMA_Open( TA_SMA_Stream **stream, const double inReal[],
                                   int historyLen, int optInTimePeriod,
                                   double *outReal );
TA_LIB_API TA_RetCode TA_SMA_OpenAndFill( TA_SMA_Stream **stream, const double inReal[],
                                          int historyLen, int optInTimePeriod,
                                          int *outBegIdx, int *outNBElement,
                                          double outReal[] );
TA_LIB_API TA_RetCode TA_SMA_Update( TA_SMA_Stream *stream, double inReal, double *outReal );
TA_LIB_API TA_RetCode TA_SMA_Peek( const TA_SMA_Stream *stream, double inReal, double *outReal );
TA_LIB_API TA_RetCode TA_SMA_Value( const TA_SMA_Stream *stream, double *outReal );
TA_LIB_API TA_RetCode TA_SMA_OutRange( const TA_SMA_Stream *stream, int *outBegIdx,
                                       int *outNBElement );
TA_LIB_API TA_RetCode TA_SMA_Advance( TA_SMA_Stream *stream );
TA_LIB_API TA_RetCode TA_SMA_Clone( const TA_SMA_Stream *stream, TA_SMA_Stream **clone );
TA_LIB_API TA_RetCode TA_SMA_Close( TA_SMA_Stream *stream );
```

Multi-input functions take the price scalars in batch order; multi-output ones
take one out-pointer per output in batch order; `CDL*` outputs are
`int *outInteger`. `*stream` is NULL on every `Open` failure.

```rust
let core = Core::builder().build()?;               // immutable settings
let (mut s, _last) = core.sma_open(&history, 14)?; // &self on Core; the handle
                                                   // borrows nothing from it
let v = s.update(x)?;                              // &mut self
let provisional = s.peek(forming)?;                // &self, commits nothing
let r = s.out_range();
```

```java
Core core = new Core();
Core.SmaStream s = core.smaOpen(history, 14);   // throws on reject
double v = s.update(bar);
double p = s.peek(formingBarClose);
Core.SmaStream t = s.clone();                   // independent fork
Core.MacdOut mv = new Core.MacdOut();           // allocate once, reuse per bar
m.update(bar, mv);                              // mv.macd / .macdSignal / .macdHist
OutRange r = s.outRange();
```

```csharp
Core.SmaStream s = core.SmaOpen(history, 14);
double v = s.Update(bar);
MacdValue m = macd.Update(bar);                 // readonly record struct
```

```ts
const s = smaOpen(history, { timePeriod: 14, core });   // free function; options optional
const v = s.update(bar);
const t = s.clone();
const mv = m.update(bar);                       // a new MacdOut, or fills a passed sink
```

Shape rules that are not visible in those lines:

- Java handles are `public static final` classes nested in `Core`
  (`Core.SmaStream`, PascalCase with a single-capitalized acronym), so they ride
  the existing per-function fragment splice into both the shipped `Core.java` and
  the JSON-RPC server with no new build plumbing.
- Java rejections are unchecked and typed: `InsufficientHistoryException` for
  short history (an `IllegalArgumentException` subclass, so it is catchable
  separately), and the `TALibArgumentException` / `TALibIndexException` /
  `TALibStateException` family — each carrying its `RetCode` — for everything
  else. Messages carry the stable prefix `"<NAME> open:"` / `"<NAME> update:"` /
  `"<NAME> peek:"`. https://ta-lib.org/spec/streaming/ is the rule-by-rule
  source.
- TypeScript handles are classes exported from the function's own module
  (`SmaStream` from `sma.ts`), opened by free functions that take the batch
  call's options object, `core` included. Every rejection throws `TALibError`, whose `code` names it.
  The state fields are public and tagged `@internal`: the module-local step and
  open frames must reach them, which neither `private` nor `#private` allows.
- Go handles are `*<N>Stream`, opened by methods of `Core`. `Open`, `Update`,
  `Peek` and `Advance` return an `error` that is a `RetCode`.
- `value()` re-reads the value(s) at the last bar the stream counted, without
  recomputing.
- A **multi-output Java** handle answers through a caller-owned sink —
  `void update(bars…, <N>Out)` — so a reused sink costs zero bytes per bar
  unconditionally, where a returned object would depend on escape analysis firing
  and measurement shows it does not at the sites that matter. `<N>Out` carries no
  `equals`/`hashCode`: it is a buffer whose contents change under any reference
  kept past the next call, and value equality on that breaks `HashMap`/`HashSet`
  the moment a reused sink becomes a key. **C#** returns a `readonly record
  struct` instead, which is allocation-free by construction — and therefore
  carries .NET's `double` equality, where `NaN` equals `NaN` and `+0.0` equals
  `-0.0`. Compare per component when bit identity is what you mean.
- `clone()` is the universal deep copy — arrays cloned, sub-handles copied
  recursively, the `Core` reference shared — and it is the only path left that
  copies a handle. The backends agree on the word because their languages do
  (`TA_<N>_Clone`, Rust's derived `Clone`, Java and TypeScript `clone()`, C#
  `Clone()`); a
  binding whose language names the concept otherwise uses its own word, the way
  every other verb here recases. In Python that is `copy()` plus `__copy__` —
  `clone` there reads as scikit-learn's, which returns the parameters WITHOUT
  the fitted state, the opposite of what a handle copy owes. Java's spelling
  needs no `Cloneable` and never calls `super.clone()`, which is what the
  standard objection to Java `clone()` actually attaches to. TypeScript's copies
  each typed array with `.slice()`.
- `OpenAndFill` rejects output↔input and output↔output aliasing by reference
  equality in Java (arrays are identical or disjoint, so that is complete) and by
  `Span<T>.Overlaps` in C#, which additionally catches the PARTIAL overlap Java
  cannot express; a cross-typed `double`/`int` pair goes through
  `MemoryMarshal.AsBytes`, which is what makes the two comparable at all.
  TypeScript compares the views' `buffer` and byte ranges, so it catches a partial
  or cross-typed overlap too; `===` would miss two views of one buffer.
  Go catches the same start and a partial overlap, except through a slice whose
  capacity a three-index expression cut, which passes unreported as in C. A
  `float64`/`int32` pair cannot share memory without `unsafe`, so none is compared.
- `Integer.MIN_VALUE` keeps its batch meaning — use the documented default — in a
  streaming open, and the gate asserts `open(MIN_VALUE) == open(default)`
  bitwise.
- Handles are deliberately not serializable, and no managed handle implements
  `AutoCloseable` or `IDisposable`: a handle is ordinary heap state, so GC
  suffices. A P/Invoke wrapper over the C handles would own native memory and
  need `SafeHandle`, which is why .NET has a managed emitter instead.

## Concurrency

One rule holds in every language, each enforcing it its own way:

> **A stream's settings must not change over its lifetime.**

- **Rust** enforces it by construction: `open` copies the settings its own step
  reads out of the `Core` it was called on, so a violation is not expressible —
  the handle owns them, borrows nothing, and carries no lifetime. `Core` is
  `Send + Sync` and `open` is `&self`. A handle is `Send` but single-writer,
  because `update(&mut self)` makes concurrent updates on one handle a compile
  error.
- **C** states it as part of its one settings rule
  (https://ta-lib.org/spec/settings-threads/#idle-settings): change a setting only while no
  TA function is running and no stream is open. Implementation, not a promise:
  warm-up and ring sizes come from the settings in effect at open, the unstable
  period is read only there, and a CDL step reads the candle settings live.
  Where a candle range is BUFFERED (every trailing ring, and the
  rescan-window reads routed into one), its value is the one the range type
  produced when that bar was pushed, up to `back` bars earlier. That sits inside
  the undefined region and is the more self-consistent of the two: a bar now
  enters and leaves a running total as the identical double, so the sum
  telescopes exactly. A single handle is single-writer; concurrent `Peek`s are
  safe, the `const` being load-bearing.
- **Java / C#** keep settings per-`Core`-instance, so there is no process-global
  hazard, and candle settings are additionally snapshotted into CDL handles at
  open, so a mid-stream change cannot produce torn per-bar reads. Single-writer
  per handle; with no concurrent `update`, `peek` / `value()` / `clone()` never
  write the handle and are safe to call concurrently after safe publication. A
  multi-output `<N>Out` is the opposite case: a mutable buffer with no final
  fields, carrying no publication guarantee of its own, so give each thread its
  own sink.
- **TypeScript** keeps settings per `Core` as Java does, and a stream captures
  its `Core` at open. JavaScript shares no object between threads, so a handle
  never meets a concurrent writer.
- **Go** states it as a caller rule, as C does
  (https://ta-lib.org/spec/settings-threads/#go-settings): a `Core`'s setters
  change it in place, and a handle keeps a pointer to the `Core` that opened it.
  A handle belongs to one goroutine.

## How it fits ta_codegen

1. **Metadata, not logic.** A function opts in with `stream` in its YAML
   `flags:`, which maps to `TA_FUNC_FLG_STREAM` in ta_abstract like every other
   entry. No flag, no stream code. Everything else is derived from the IR:
   `stream-census` reports what each function derives, and `generate` FAILS if a
   flagged function stops being analyzable or its transition can no longer be
   built. That gate is the answer to the one real maintenance coupling — a batch
   rewrite can change a loop shape and break stream analyzability while leaving
   batch outputs identical, and this catches it at the PR rather than at release.
2. **Analysis** (`generator/src/streaming.rs`) reads the batch IR and never
   changes it. It finds and classifies the steady loop (the parser does not
   pre-isolate one; it appears as `while`, `do/while`, `for` or countdown forms,
   and is absent entirely in composed functions), then derives loop-carried
   scalars → state fields, current-bar reads → update parameters, trailing-window
   reads and bounded `in[i-K]` look-backs → rings, CIRCBUF statements → state
   rings.
3. **The plan is one of five** `StreamPlan` variants, and the emitters key on it
   rather than on any authored tier: `Loop` (the ordinary steady-state
   transition), `DualMode` (a fixed-parameter choice settled at open),
   `Composed` (a producer region plus a strictly-parsed tail pipeline over other
   functions' PUBLIC sub-streams, plus the stream of a fast path named by
   `PRAGMA TA_STREAM_ARM`), `Dispatch` (an enum parameter selecting a
   callee's stream — the supported-arm set is derived from the callees' own
   stream flags at generation time) and `PeriodBank` (a bank of sub-streams
   advanced in lockstep, for a per-bar variable period).
4. **The emitters** (`backends/{c,rust,java,csharp,ts}_stream.rs`) are IR-to-IR
   transforms feeding the existing statement/expression renderers, which is why
   bit-exactness holds by construction and survives batch-code evolution — the
   stream is re-derived from the same IR on every generate.
   - `open` transcribes the ENTIRE batch body at `startIdx = 0` with output
     writes redirected to last-value scalars, then captures the still-live locals
     and ring fills into the state struct. Batch-equal state by construction;
     seeding and unstable-period skip logic come along verbatim.
   - `update` is the steady-loop body with the variable remapping, emitted once
     as the transition; `peek` is the second frame of that same transition.
   - Generation-time invariant checks: no global writes outside `open`
     (candle-settings reads in CDL update bodies mirror batch's own), no
     index-variable leakage, and the plan must match the analyzed shape.
5. **Composition goes through public stream handles**, never cross-TU internals,
   with one exception: a period bank (MAVP) steps its slots through private,
   unchecked tape entries, so that one tape holds the price history they all
   read. Bit-exactness composes by induction: each sub-stream is bit-exact
   against its own batch over the full intermediate series, which is exactly what
   the composed batch computes on the path the stream composes. `open` opens each sub-stream on its source series
   at the sub-call's own start argument, passed VERBATIM — the callee clamps it
   up to its own lookback, so the composer never computes a callee's lookback —
   immediately before the batch call that consumes it. The analyzer may still
   reason over a callee's lookback to classify a read; every value it relies on
   is captured or checked at `open`.

Source-form constraints the analyzer enforces with guiding errors, because they
are what make a combine map streamable:

- A combine loop walks a single cursor and reads each series at that cursor
  plus a loop-invariant offset, never through a second cursor.
- A leg that must lag starts its sub-call earlier or ends it earlier.
- An offset is a difference of element counts. A difference of begin indexes
  must sit under a test that the first is at least the second: a sub-call that
  outputs nothing resets its begin to 0.
- A sub-call left inside an `if (rc == TA_SUCCESS) { … }` must be flattened
  into a top-level `if (rc != TA_SUCCESS) return rc;`.

## Cost profile

Per update, by shape rather than by function: O(1) for per-bar maps, scalar
recurrences and rolling sums; O(period) for window recomputers (the LINEARREG
family, BETA, CORREL, AVGDEV, IMI, CCI, ULTOSC, CHOP, CHOPTR, VHF, FRACTAL, the
CDL candle averages).

The other window extrema have two shapes:

- A ring of block extremes: amortized O(1), with one O(period) update each
  period. CE, CKSP and FRAMA; and MIN, MAX, MINMAX, MIDPOINT, MIDPRICE, WILLR,
  DONCHIAN and FISHER, except in TypeScript, and for MIN and MAX in Java. They
  output no index, so [rH1](https://ta-lib.org/spec/streaming/#rh1) is all that
  binds them.
- A cached-index automaton over a ring, for the rest (STOCH, STOCHF, PSO, SMI,
  AROON, AROONOSC, MAXINDEX, MININDEX, MINMAXINDEX): O(1) while the cached
  extremum sits away from the trailing edge and O(period) while it sits on it,
  **not** amortized O(1). A replacement has to name the bar the automaton names:
  the most recent of tied bars in the functions that output an index or compute
  from one ([rW4](https://ta-lib.org/spec/inputs-outputs/#rw4)).

One ring-order constraint survives from the same family: some batch code sums its
circular buffer IN BUFFER ORDER, so the FP summation order depends on the ring's
rotation phase. The stream's phase must equal batch's, which `open` gets for free
by capturing the live buffer and its rotation rather than memcpy'ing a trailing
window.

## Verification

Bit-identical comparison cannot ride the ordinary JSON path: inputs cross it at
`%.15g` and the comparator is epsilon-based, so the two sides compute on subtly
different numbers. `stream_verify` therefore runs entirely in-process, in each
language's own server.

- Given `(funcName, params, gen_shape/seed/n, unstablePeriod)` the
  server generates the series from the seed (`fuzz_data.h`) and runs both
  `batch(0, n-1)` and, for each warm-up prefix in
  `{lookback+1, lookback+13, n/2, n-1}`, the stream trajectory — the prefixes are
  the stream's analog of `doRangeTest`, exercising the open/update boundary where
  an open-side seeding bug would hide. Comparison is bitwise per bar, and the
  first divergence comes back inline as `%a` hex with its bar and output index;
  the driver never parses a float.
- The unstable period is a request parameter, pinned for both legs and restored
  afterwards, so neither leg can contaminate the next request.
- `ta_regtest`'s stream pass drives it per function with three parameter vectors
  — defaults, every integer parameter at its true minimum, and min+1 — plus a
  K>0 leg for unstable functions and one leg per fuzz data shape. Enum
  parameters get one vector per non-default value, each with its own K leg,
  since the selected arm may be unstable where the dispatcher is not. An
  unsupported arm is verified LOUDLY through a generated expect-reject
  precheck, which composes recursively with the caller's argument expressions
  substituted, so a callee's stream landing later narrows every dependent
  precheck on regenerate.
- What each leg family can and cannot see — and why the state-equivalence leg is
  the one that survives a candlestick's 3-valued output — is in
  `src/tools/ta_regtest/CLAUDE.md`.
- The grids run under ASan/UBSan/LSan (LSan has caught real sub-open leaks) and,
  for CDL, under candle-setting rounds: defaults, bumped, zeroed, all-Shadows
  and each setting's remaining range type, the last two gating macro arithmetic
  no default exercises.

## Constraints

- **Double only.** There is no `TA_S_*` stream twin.
- **The batch tier is unchanged.** The stream tier is purely additive.
- **A handle is valid only within the exact library version that created it.**
- **Every `MAType` streams, MAMA included.** When a dispatcher selects it only
  the MAMA line is wanted: the dispatcher computes FAMA into scratch it
  discards, verified bit-exact against batch.
