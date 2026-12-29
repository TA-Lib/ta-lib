# ta_codegen — TA-Lib Code Generation Tool

Reads the per-indicator definitions in `ta_codegen/input/` — the source of truth
— and produces the indicator implementations for every language, the
introspection layers, and the JSON-RPC servers the cross-language regression
tests drive.

## Architecture

```
ta_codegen/input/            (per-indicator .c logic + YAML metadata)
       ↓
    parser                   (YAML → raw serde structs → IR;
                              .c source → IR Statement/Expr directly, no raw stage)
       ↓
    ir                       (FuncDef + Statement/Expr)
       ↓
  ┌────┴─────────────┐
backends            server_gen / bench_gen
  ↓                      ↓
src/ta_func/*.c          JSON-RPC servers, bench binaries,
src/ta_abstract/         src/ta_func/ta_func_stream_private.h
include/ta_func.h        (all generated IN PLACE)
ta_codegen/output/       per-language products: library/ (shipped) + tools/ (server, bench)
  c/tools/               (the C library itself ships from src/)
  rust/library/ + tools/           a Cargo workspace
  java/library/ + tools/ + fragments/   fragments are per-function method bodies:
                                   an intermediate that ships nowhere, re-rendered
                                   into Core.java from the IR and inlined into the
                                   server from disk
  csharp/library/ + tools/         shipped TA-Lib package incl. src/metadata/
  ts/library/ + tools/             the npm package; tools/ compiles ../library/src
  go/ + tools/                     the Go module root, batch and streaming tiers, abstract/; tools/ is the
                                   server's own module, nested so the package's zip
                                   leaves it out
  wasm/                            the WASM engine's crate over rust/library, built
                                   by `scripts/build.py wasm` into bin/ta_lib.wasm
```

**Why the C is generated in place and not symlinked** to `ta_codegen/output/c`: a
whole-dir symlink breaks autotools' per-dir libtool recursion (`make` enters the
symlink's *physical* path, so the Makefile's relative `../../libtool` fails with
`Error 127`), and it would force a packaging dereference step. Real files in
`src/` avoid both.

**Hand-written library templates** live under `templates/` — the generator's own
assets, kept out of `input/` (indicator definitions only) and out of `output/`
(100% generated):

- `templates/rust/types.rs` — the `Core` / `RetCode` / `CoreBuilder` /
  `CandleSettings` scaffolding, copied into the crate with only its
  `$EX_CONFIGURATION_ITEM_DOC` builder sample filled in, from the one the crate
  front pages carry.
- Four more, copied verbatim and declared `#[cfg(test)]` in the generated
  `mod.rs`, so none ships in a release build: the scratch-buffer election value
  gate, the streaming tier's non-finite input rejection, a handle's `OutRange`
  against batch, and DIV's zero-divisor result. `cargo test --tests -p ta-lib` is
  the only thing that runs them — `clippy --all-targets` compiles the test target
  without executing it, and `--tests` rather than `--lib` because it must also
  reach `library/tests/`.
- `templates/wasm/runtime.rs` — the WASM crate's state and the checks every
  export shares, copied verbatim into `output/wasm/src/`; the rest of
  `output/wasm/` is generated.
- `templates/c/ta_retcode.c.template` — spliced with `ta_retcode.csv`.
- `templates/c/ta_abstract_serve.c` — abstract-serve handlers `#include`d into
  the C server.
- `templates/go/fuzz.go` — the Go server's port of `fuzz_data.h`.
- `templates/go/bench_stream.go`, `bench_corpus.go` — the Go server's
  `--bench-stream` mode, `ta_bench_stream`'s method, and its port of `bench_corpus.h`.

Every Rust template is listed in `main.rs`'s `RUST_TEMPLATE_MODULES` (test-only
ones also in `RUST_TEST_ONLY_MODULES`) and in `RustBackend::clean_keep`, so
`generate` copies them in and never deletes them. Adding one means touching all
three. A fifth `#[cfg(test)]` module is **generated, not copied**: the phantom-I/O
sweep, `src/ta_func/no_phantom_io.rs`. It lives in `src/` rather than `tests/`
because it probes the crate-private `<N>_Impl`, is listed in
`RUST_GENERATED_TEST_MODULES`, and is the one `clean_keep` entry that is not a
template — the stale-file sweep would otherwise delete a `.rs` in `src/ta_func/`
that names no indicator.

### Key Modules

| Module | Purpose |
|--------|---------|
| `parser` | YAML → `FuncDef`; `.c` → IR directly. Also classifies each function in a file as base / `_private` / `_ALT<n>` and reads its `PRAGMA` decorations |
| `ir` | `FuncDef`, `ParamType`, `Statement`, `Expr` |
| `backends/c.rs` | C indicators: guarded `TA_<N>` / `TA_S_<N>`, plus `TA_<N>_Private` where declared |
| `backends/rust_lang.rs` | Rust indicators (concrete `f64`) |
| `backends/rust_prune.rs` | Tidies each emitted Rust file; refuses one indented against its braces, so a multi-line emission must be re-indented to its depth |
| `backends/java.rs`, `csharp.rs`, `ts.rs` | Java `Core` methods; one `Core_<NAME>.cs` per function; per function, ES modules for its shared, batch and stream parts and one re-exporting them |
| `backends/ctype.rs` | The C type pass behind TS integer semantics: every integer `/`, `%` and real-to-int conversion truncates with `\| 0` because this pass typed it, never because of a name |
| `backends/go.rs`, `go_fmt.rs`, `go_prune.rs` | Go: one file per function, lowered at render time (steps, ternaries, `&&` operands needing statements); `go_fmt` prints gofmt's spacing; `go_prune` drops unread locals. Every real product is emitted as `float64(a*b)`, or Go may fuse it; a literal-only real operation takes `float64(lit)` operands, or Go folds it exactly where C rounds each step |
| `backends/{c,rust,java,csharp,ts,go}_stream.rs` | The streaming emitters, each rendering the *same* backend-neutral analysis from `streaming.rs`. A new backend means writing only its emitter |
| `backends/rust_doc.rs`, `csharp_doc.rs`, `ts_doc.rs`, `go_doc.rs` | Per-language rendering of each function's canonical `<name>.md` |
| `backends/countdown.rs` | The stream handles that end early at a period of 1: one field counts down to the end of the index range and carries that flag |
| `backends/ts_peek.rs` | Rewrites a TypeScript stream's `peek` in fewer bytes of bytecode, where V8 would not inline it as rendered. A test of what a stream's frames say reads them through `as_rendered` |
| `backends/ir_cleanup.rs` | Backend-selected, length-preserving IR passes between the streaming decision and rendering |
| `attributes` | The attribute keys (`levels`, ...): one row per key, and the canonical JSON form of a value |
| `backends/abstract_rows.rs` | The backend-neutral `ta_abstract` row model, rendered by Rust, Java, C#, TS and Go, but deliberately not by C (below) |
| `backends/{java,csharp}_metadata.rs`, `{rust,ts,go}_abstract.rs` | The per-language introspection registries; `java_abstract.rs` is the Java server's handlers over the shipped one |
| `backends/ta_abstract_c.rs` | C's `ta_abstract` layer: tables, frames, group index, runtime API |
| `backends/price_bundle.rs` | Folds expanded price components back into the single `TA_Input_Price` descriptor (`inPriceHLC` + flags) — **public ABI**, so derived once from each `Input`'s `PriceRef` and never re-inferred from argument names |
| `backends/func_api_xml.rs` | `ta_func_api.xml` |
| `backends/docs_site.rs` | The ta-lib.org pages, written into `website/`, not `output/` |
| `server_gen`, `bench_gen` | JSON-RPC servers; direct-call benchmark binaries |
| `registry` | Which indicators exist, and each backend's spelling of a name |

**The npm package's WASM engine.** `ts/library/src/runtime/wasm.ts` (loading,
traps, the fall-through counter and its reasons) is hand-written, like the rest
of `runtime/`, and so is the module's count of batch calls in
`templates/wasm/runtime.rs`. Generated: each export's increment of that count
(`backends/wasm.rs`), `src/engine/`, the per-function glue
(`backends/ts_engine.rs`), and the TypeScript server's `--engine=wasm` prelude,
which classes every fall-through (`server_gen.rs`).

**Emission helpers stay per backend.** Factor a repeated prologue or validation
emitter within its own backend file, not into `backends/common.rs`: the backends
differ in tier shape (C returns a code, Java, C# and TS throw, Rust cannot express an
absent argument), so a shared emitter becomes a switch on the language.
`common.rs` holds backend-neutral data and IR queries.

**The stream `NameMap` prefixes are shared on purpose.** `fma::stream_base`
strips exactly `sp->`, `sp.` and `cur_` to decide integer-vs-float typing, so a
backend inventing its own spelling silently changes which sites fuse `a*b+c` —
~1 ULP, with nothing pointing at the cause.

## Testing

```bash
cargo test      # tests/all/: one crate, a topic-scoped module per *_suite.rs, shared harness in common/
cargo clippy    # strict pedantic lints
```

Value gates that need the *generated* library live in the crate itself as
`#[cfg(test)]` modules (see the templates above); run them with
`cargo test --tests -p ta-lib` from `ta_codegen/output/rust/`.

A gate that finds its subject by name in emitted text must match at an
identifier boundary, never by substring: a rename can make one name a suffix of
another in the same function (`trend` in `supertrend`), and the wrong site then
answers the needle with the gate still green. The suites' `mentions_word` does this.

Cross-language verification is `ta_regtest`'s job, and
`src/tools/ta_regtest/CLAUDE.md` is its spec — including the wire format and the
traps in driving a server by hand.

## API tiers and entry points

The managed backends have **two** batch tiers: `public OutRange <N>(...)`, which
validates array lengths and throws on a rejection, and `<N>_Impl` — the
transcribed numerics, package-private in Java, `internal` in C#, and in
TypeScript exported from its module, tagged `@internal` and left out of the
package barrel, keeping C's `RetCode` + out-param shape. There is no third,
catch-and-convert tier. TypeScript's public tier has two signatures:
`<n>Positional` (`@internal`) holds the checks in C's argument order and is what
the Abstract API and cross-calls call; the exported batch function resolves its
options object, runs the same checks from the same emitter, and calls `<n>Impl`
itself. In the table below a TypeScript `PUB` row is its `Positional` function,
which the exported opener wraps, so the aliasing guard sits in
`<n>OpenAndFillPositional`. Go has the same two tiers: the
exported `<N>` returns `(OutRange, error)`, and the unexported `<n>Impl` keeps
C's shape.

**Two suffixes, one meaning each:**

| suffix | means |
|---|---|
| `_Impl` | the numerics — a transcribed body, nothing else |
| `_Internal` | a **variant** of an entry point, not a tier: the `startIdx`-anchored seams `_OpenInternal` / `_OpenAndFillInternal` |

That is the whole vocabulary, deliberately — one word per concept. C spells them
`<N>_OpenImpl` / `<N>_StepImpl` (plus its own `TA_<N>_ReleaseImpl`; Rust has
`Drop`, the managed backends have GC) and stays the reference spelling below.
Rust, Java, C#, TypeScript and Go recase `<N>` and the verb to their own idiom
rather than mirroring C: Rust `<n>_open_impl`, Java, TypeScript and Go
`<n>OpenImpl`, C# `<N>OpenImpl` (`<n>` =
camelCase, `<N>` = PascalCase, the acronym single-capitalized — `Sma`, not
`SMA`). Neither tier is public anywhere, so no runtime gate can see the spelling:
`the_transition_tier_is_step_impl_in_every_backend` pins the *shape* — one word
per concept, in that backend's casing — not one literal string. Go alone runs the
step inside `Update` and keeps `<n>StepImpl` only where another frame calls it
(a tape entry, MAVP's fill).

**The `_Open*` family is five methods, symmetric, two hops deep** (C's spelling;
the other backends carry the same five hops in their own casing):

```
PUB  <N>_Open(in, params)                   -> <N>_OpenInternal(in, 0, params)
PKG  <N>_OpenInternal(in, startIdx, params) -> one sink per output; <N>_OpenImpl(.., 0)
PUB  <N>_OpenAndFill(in, params, outs)      -> aliasing guard; <N>_OpenAndFillInternal(in, 0, ..)
PKG  <N>_OpenAndFillInternal(in, sIdx, ..)  -> <N>_OpenImpl(.., 1)
PRV  <N>_OpenImpl(sp, in, sIdx, params, outBeg, outNb, outs, outStride)
```

A fused `_OpenImpl` (C, Rust) runs in a private frame compiled for hardware
FMA or in a plain one, picked per call on the running CPU. Kept on one path: Rust
stateless maps and `HT_TRENDMODE`. In C the public
`Open` has an FMA frame of its own that declares the sinks: a sink a frame is
handed is stored on every bar, with everything that feeds it, where a local one
is computed once. Both seams still call the shared frame, one per stride; drop
either call and the compiler specialises the fill's loop differently.

The exception to the table: in Java, C#, TypeScript and Go, when the opener's
loop splits, `_OpenInternal` calls a private sink frame (`OpenSinkFrame`) in place of
`_OpenImpl(.., 0)`: `_OpenImpl`'s checks, then a pass over the history that
keeps only the carried state and decides the last bar once. Its `_OpenImpl`
then serves stride 1 alone; leave it byte for byte: in the first three, an exit
to the frame ahead of its body, or a folded stride, makes the JIT compile the
fill loop differently and moves single functions' fill time either way around
an unchanged median. An opener whose decisions assign state, such as
CDLHIKKAKE, keeps the table's form.

Both public entries delegate at anchor 0, so **no seam is emitted unreachable**.
The guard sits on the public frame because that is the only one handed an array
it did not vet: the plain open sinks into fresh arrays, and a composed call's
destination is already proved disjoint by `SubCallStep::is_fusable`. Rust emits
none — two aliasing `&mut` slices are unspellable in safe code. `MA` (Dispatch)
and `MAVP` (PeriodBank) are exempt and hand-roll a body per entry point — theirs
differ by which callee tier they call and by an anchor clamp, not by a stride —
so their `_OpenImpl` takes no `outStride`, which is the discriminator the gates
key on rather than a name list.

A cross-call inside a body calls the callee's *public* tier, in every backend,
and lets its rejection surface: a throw in Java, C# and TypeScript, an
`Err(RetCode)` in Rust, a returned error in Go, a returned code in C. The callers that need a code back
convert it themselves: the JSON-RPC servers, and C#'s `ParamHolder.TryCall`
(whose conversion is the direct path's too — its thunk calls the function's own
public overload, like C's frames and Java's `Dispatch`).

**Every metadata tier calls the public tier.** C (`ta_frame.c`), Java
(`Dispatch`), C# (`FunctionCatalog`'s `invoke` thunk), Rust
(`ParamHolder::call`), TypeScript (`ParamHolder.call`) and Go (the `abstract`
package's thunks) all do, so binding a leg shorter than the requested range is
`TA_BAD_PARAM` in every port and inexpressible in C, whose setters take a bare
pointer and carry no length.

**And a rejected setter leaves the holder as it found it** — the price setter
validates every consumed component before it writes any. The case that makes it
worth a rule is a *re-bind*: on a fresh holder a partial write is masked by the
unbound-component report, but over a bundle that already worked, the rejected
call leaves the components at and after the offending one holding the previous
bundle, and the next call succeeds over a mixture of the two — in C# with no code
and no exception. C is deliberately NOT the ports' whole-struct assignment: its
macro keeps the flag guard so an unconsumed component is skipped rather than
clobbered, which makes the fix a no-op on every call that succeeds.
`metadata_price_setter_validates_before_writing` pins every backend on the PR
gate, because the runtime probes are nightly-only.

Apart from each public tier, only the phantom-I/O sweeps and the
libraries' own unit suites call a body tier (`_Impl`). A test hook may add an entry
point like that, but never changes the path a public function takes; the one
exception is the phantom-I/O sweep's empty-range escape in Rust's bounds asserts.

## Alternate implementations (`PRAGMA TA_ALT`)

Some functions need genuinely different algorithms per API tier: the rolling
extrema run a block-batched Van Herk scan in batch, which cannot be transcribed
into a per-bar automaton. An input `.c` may declare `<name>_ALT<n>` alongside
`<name>`, decorated with `/* PRAGMA TA_ALT={<api>,<lang>} */`; the authoring
contract is in `docs/ta_codegen_input_code.md`.

**There is exactly one resolution point.** `ir::FuncDef::resolved_for(lang)`
returns a view whose `body` is the `(BATCH, lang)` winner and whose
`stream_source()` is the `(STREAM, lang)` winner. It is called at each language
backend's `generate` entry, and again inside each `*_stream::generate`, which is
idempotent and covers the callers that bypass the backend. Everything downstream
keeps reading `body` / `stream_source()` and needs to know nothing. Teaching the
scattered selection sites about the language instead would make *missing one*
silent: it would quietly render the base. `resolved_for` pins **both** tiers even
where the base wins one, because `stream_source()` falls back to `body` and
`body` is about to become the batch winner; SYNTH6, whose alternate claims BATCH
alone, is the shape where a resolver leaking the batch body into the stream
fails.

**Nothing but the emitted code can prove which body won.** An alternate is
generator input, not a symbol, so every value-comparison gate passes whichever
body was selected, and the `/* Using min_ALT1 ... */` marker is rendered *from*
the resolution and would agree with a resolver that chose wrong.
`tests/all/alt_suite.rs` checks the emitted statements against SYNTH5 and SYNTH6 —
the same algorithm with the tiers swapped — so neither an always-base nor an
always-alternate bug satisfies both.

## The abstract layer: one row model, and one independent oracle

Rust's `abstract_api`, Java's shipped registry, C#'s
`TALib.Metadata`, TS's `ta-lib/abstract` and `ta-lib/js/abstract`, and Go's
`abstract` package all render `abstract_rows.rs`. **C's `ta_abstract_c` does not,
and that is the point:** `test_abstract.c` proves each server's metadata against
the C library at run time, and folding C into the shared rows would leave a
generator compared against itself. `func_api_xml` stays out for the same reason
plus a different projection (display labels, legacy ordering).

C's dedup against its hand-written `TA_DEF_UI_*` descriptors is a **total
equality test**, and has to stay one: a slot reuses a constant only when it
already says exactly what the YAML says — name, display name, hint, flags,
default, range, suggested triple, precision — so a fold is pure `.rodata` dedup
with no semantic content. Keying on a subset lets a new function inherit another
function's wording, and the divergence then surfaces only after a cross-language
server build, phrased as though the server were wrong.

The price is worth naming: for a folded slot the gate can no longer fail on
`displayName` / `hint` / `suggested`, since equality is what selected the
descriptor. Editing SMA's `display_name` shows up instead as a diff to
`src/ta_abstract/tables/table_s.c`, which `regen-check` pins. What no gate sees
is a wrong `default:` or a wrong function-level `hint:`, where every derivation
moves together.

The two pieces C *does* share are shared because an independent gate already
covers them: `price_bundle` (its own unit tests) and the flag bit values
(`flag_sync` pins them against `include/ta_abstract.h`).

A row carries no derived *name*. There is one name — the YAML `name` — and every
backend spells it verbatim (C alone prefixes `TA_`), so there is nothing to keep
in sync and no way to name a method that does not exist.

## Rust Backend Details

Indicators are methods on a `Core` struct, one file per indicator. The crate is
`#![forbid(unsafe_code)]`, so a violated bounds precondition panics rather than
being undefined behavior.

Concrete `f64` only: `&[f64]` / `&mut [f64]`, `usize` indices, `i32` optional
params. No generic `<T: TaFloat>`, no `f32` variants.

| Variant | Purpose |
|---------|---------|
| `pub fn <n>_lookback(...) -> Result<usize, RetCode>` | First valid output index |
| `pub fn <n>_display_shift(..., outputIdx) -> Result<i32, RetCode>` | Chart offset of one output. Calls its own lookback first: that is what makes the two reject the same parameters |
| `pub fn <n>(...) -> Result<OutRange, RetCode>` | The batch API, and the tier that **owns the argument contract**: index range, then parameters, then every input and output length, before it calls `<n>_impl`. Its input bound takes no sub-lookback escape, so a `pub fn` call cannot reach a body assert that would reject it, on the direct or the composed path |
| `pub(crate) fn <n>_impl(...) -> RetCode` | The body. Keeps C's shape — a code plus `&mut outBegIdx` / `&mut outNBElement` — because that is what the transcribed bodies are written against, and it is where the FMA dispatch sits. Not a cross-call target |
| `fn <n>_private(...)` | Only where the definition declares one; extra pre-computed params, no validation prologue. No shipped indicator declares one — the construct is carried by the `SYNTH4` gate fixture |

At a cross-indicator call `?` is
unavailable (the caller returns a bare `RetCode`), so
`render_cross_indicator_call` drops the two out-meta arguments, binds the
returned range with a `match`, assigns both out-params from it, and sets
`retCode = Success`. The `if( retCode != SUCCESS )` that followed can no longer
be taken and is folded out by `ir_cleanup::drop_answered_cross_call_guards`; the
assignment stays, because some sites fold "success with zero output" into the
same conditional and that half survives alone.

`<N>_Impl` still carries the bounds-assert preamble with its empty-range escape,
so a call computing nothing cannot panic. Only `pub fn <N>` and the phantom-I/O
sweep meet it, which makes it the LLVM proof and the sweep's target rather than a
guard on the cross-call path.

`rust_doc::guarded_docs` documents the **public** wrapper, so its `# Arguments`
must match that signature, not `_Impl`'s.
`rust_public_entry_documents_exactly_its_parameters` pins the two together;
rustdoc has no lint for documenting a parameter that does not exist.

Every guarded function gets a **generated runnable doctest** (252 bars of
deterministic synthetic data, defaults everywhere, propagating with `?` and
asserting the count its printed line needs). Verify with `cargo doc --no-deps`, which
must be warning-free (prose escaping of `[`/`<` is load-bearing), and `cargo test --doc`.

### Scratch-buffer election

Several C bodies elect one of their own *output* buffers as the scratch the
calculation runs in (`BBANDS` opens with `tempBuffer1 = outRealMiddleBand;`, so
it allocates nothing). In C that is a pointer assignment; Rust has no pointer to
assign, so a naive rendering emits `outRealMiddleBand.to_vec()` — an allocation
plus a copy of bytes overwritten before they are read, sized by the *caller's
slice* rather than by the data range.

`ScratchElection` restores C's shape by renaming the local to the elected output,
leaning on Rust's own aliasing rules (`&[T]` and `&mut [T]` parameters can never
overlap, nor can two `&mut [T]`) — which is also what makes C's aliasing arms,
its input-alias guard and its copy-back statically dead here.

The rule is stated over the IR and names no function, buffer or MA type: match an
`if`/`else if`/…/`else` chain whose *every* condition is an input↔output pointer
equality — false in Rust, so only the terminal `else` runs — and whose terminal
`else` is only `scratch = someOutput;`; take that mapping; delete the chain and
rename through the rest of the enclosing block; drop any guard that became a
self-comparison. That last clause is load-bearing: left in place, `BBANDS`'
copy-back would read and write the same `&mut` slice in one statement, which is
E0502.

The arms before the terminal `else` may hold anything, so `MAVP`'s allocating
in-place arm does not stop its election. `STOCH` and `STOCHF` are declined: their
terminal `else` allocates the buffer Rust really needs (and their condition is an
`||` of equalities, not a bare one). An election stops at the end
of the block holding it, so `BBANDS`' general MA path and both stream paths keep
their real allocations, and the pass backs off entirely if the local is assigned
again while in scope. `rust_scratch_election_takes_only_the_arm_rust_reaches`
sweeps every indicator and asserts the pass fires only for the ones it lists.

The other backends assign the reference directly and must see no change from
this: `generate` then `git diff` over `src/ta_func/`, `output/java/` and
`output/csharp/`.

### Debug-safe decrements

C's `while (i-- > 0)` lets an unsigned counter wrap past zero, so the Rust
backend emits `wrapping_sub(1)` for post/pre-decrement — debug builds and
doctests then behave like the regtest-verified release builds instead of
panicking on `attempt to subtract with overflow`.

## Java Backend Details

**The block scan is rendered twice** (`backends/java_keyscan.rs`, #415): the
transcribed `<n>Impl`, and a `<n>KeyedImpl` twin whose running extremes are raw
`long` bits selected with integer arithmetic, because HotSpot keeps a branch on
a loop-carried `double` min or max. The transcribed body hands the twin a range
only when every scanned input in it is non-negative and NaN-free.

- A twin fed one unkeyable value answers with wrong bits and no error. The
  guard's range must stay the whole range the body reads.
- The recogniser proves what a key may hold, not aliasing: `KeyedScanTest`
  does, and it refuses a twin it has no row for.
- A helper a generated Java body calls must exist twice, token for token: in
  `Core.java` and in the server's inline `Core` (`server_gen.rs`).

## Linting

Strict Clippy pedantic in `src/lib.rs`, with `module_name_repetitions`,
`must_use_candidate`, `format_push_string` and `doc_markdown` allowed.
`rustfmt.toml`: edition 2021, max_width 100, `use_field_init_shorthand`.

Never run `cargo fmt` on this crate. It is not rustfmt-clean, so the run reformats
thousands of lines across `src/` and `tests/` and buries any real change.

## Performance: C server compilation

- The server is single-TU (`#include`s the `.c` files). Do NOT switch to separate
  compilation — it causes CDL binary layout issues.
- Candle settings are hoisted once into local `int`/`double` vars at the top of
  each function by `emit_c_unpacking()` — plain reads, no `volatile` cast.
- Ternary chains, not switch statements, for numeric-case switches.
- CCI uses a conditional reset (`idx++; if(idx>=max) idx=0`), not modulo — modulo
  costs ~10 cycles on ARM.
- Full parameter validation is required even where it looks redundant: removing
  it changes compiler register allocation.
- Full-suite benchmark runs carry 10-20% variance from icache pressure; use
  `ta_bench --function=NAME --iters=500` for ground truth. A thermal canary (SMA)
  runs between indicators to normalize CPU state.
- Every server and bench binary calls `TA_Initialize()` at startup, as the C
  contract requires once per process.
