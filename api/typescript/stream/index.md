---
url: 'https://ta-lib.org/api/typescript/stream/index.md'
description: >-
  TypeScript streaming API for live feeds: a stream carries indicator state from
  bar to bar, so an update never recomputes the history; its values are
  bit-identical to the batch calls outside a few stated exceptions.
---
# TypeScript Streaming API

The **streaming API** is built for live feeds: open a stream once, then feed it one bar at a time. The stream carries its state from bar to bar, so a new bar never costs a pass over the history.

Every value is **bit-identical** to what the [batch function](/api/typescript/) would return by recomputing over the whole array (see [detailed specs](/spec/streaming/#rh1) for a few exceptions).

Each streamable function adds two opening functions and a stream class, e.g. `SmaStream`, with a handful of methods:

| Call | When | Does |
|------|------|------|
| `<name>Open(history, options)` | once | validate params, consume warm-up history, return a **stream** |
| `stream.update(bar)` | once per **closed** bar | commit one bar and answer the new value |
| `stream.peek(bar)` | any time on the **forming** bar | evaluate a provisional bar **without** committing |

A single-output function answers with a `number`, a multi-output one with an object holding its outputs: see [Multi-input / multi-output](#multi-input-multi-output).

One more call, `<name>OpenAndFill`, also returns array output: see [Array-Fill Open](#array-fill-open) below.

Additional [utility functions](#utility-calls) are available.

There is no `close`: an unreferenced stream is simply garbage-collected.

## Example (SMA)

```ts
import { smaOpen } from 'ta-lib';

// Seed with warm-up history (>= smaLookback(options) + 1 bars).
const history = new Float64Array([ /* ...your closing prices... */ ]);
const s = smaOpen(history, { timePeriod: 30 });   // value() starts at the last history bar

// Each time a bar closes:
const v = s.update(newClose);             // throws on a non-finite bar, or past INDEX_MAX

// Intra-bar, on the not-yet-closed bar (repeat as the price ticks):
const provisional = s.peek(formingClose); // state left unchanged
```

`open` returns the stream directly; its `value()` starts at the last history bar's value. After a successful `open`, what `update` and `peek` reject is invalid input such as NaN or ±Inf; `update` also rejects a bar past `Core.INDEX_MAX`, the last index the batch API addresses. A rejection changes nothing at all: no state, no value, and no range. To count a rejected bar rather than re-feed it, call `advance()`; `value()` then answers the value(s) at the last bar the stream counted (see [Utility Calls](#utility-calls)).

A feed that starts without history collects it first, then streams:

```ts
import { smaLookback, smaOpen, type SmaStream } from 'ta-lib';

const options = { timePeriod: 30 };
const warmup: number[] = [];
let stream: SmaStream | null = null;

function onClosed(close: number): number | undefined {
  if (stream !== null) return stream.update(close);
  warmup.push(close);
  if (warmup.length <= smaLookback(options)) return undefined;   // not enough history yet
  stream = smaOpen(warmup, options);
  return stream.value();
}
```

Test `stream !== null` there rather than `if (stream)`: it is cheaper, and shows on the shortest updates.

## Rules

* **Warm-up.** `open` succeeds only if `history.length >= <name>Lookback(options) + 1`: with fewer bars there is no defined value yet. Too little history, an empty one included, throws `TALibError` with `code` `'TA_INSUFFICIENT_HISTORY'` (see [Error model](#error-model)). After `open`, the history can be discarded: the stream keeps everything it needs.
* **Closed vs forming bar.** `update` commits state irreversibly, so use it only for **closed** bars. `peek` returns exactly the value the next `update` would, without committing: call it as often as the forming bar ticks. `value()` re-reads the last committed value without recomputing.
* **The unstable period is resolved once, at `open`.** The lookback above is the one of the `Core` the stream is opened on. Under an [Auto level](/api/unstable-period/#auto) it is the Auto lookback, so `open` needs that many bars plus one.
* **Parameters are fixed at `open`.** Changing a parameter means a new stream. The [unstable period](/api/typescript/#numerical_stability) and [candle settings](/api/typescript/#candle_settings) come from the `Core` passed as the opener's `core` option, or `Core.DEFAULT`. Since `Core` is immutable they cannot change underneath a live stream: to stream with different settings, build a new `Core` and open with that.

## Multi-input / multi-output

Inputs mirror the batch function: the same positional arrays and price objects at `open`, then one number per input component at `update` and `peek`, named as the opener's positional inputs are, a price input by its components (`update(high, low, close)`). A multi-output function returns its outputs in a `<Name>Out`, a plain mutable object with one field per output, named as the batch result's. Candlestick patterns return a `number`:

```ts
import { cdldojiOpen, macdOpen, MacdOut } from 'ta-lib';

// MACD: one input, three outputs
const m = macdOpen(history, { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 });
const { outMacd, outMacdSignal, outMacdHist } = m.update(newClose);   // a new MacdOut

const out = new MacdOut();               // allocate once, reuse every bar
m.update(newClose, out);                 // fills and returns out

// A candlestick pattern returns a number
const c = cdldojiOpen({ open, high, low, close });
const pattern = c.update(o, h, l, cl);
```

Without a sink, `update`, `peek` and `value` each return a new object. Passing one sink reuses it: they overwrite its fields and return it, so no result object is created. The price is that **its contents are only valid until the next call that writes it**, so a `peek` into the sink `update` filled overwrites it. Copy the fields out if the reading has to outlive the call, or allocate one sink per slot.

## Array-Fill Open

`open` returns the stream alone. One more call also returns the batch result over the history, the same shape the [batch function](/api/typescript/) would produce, while still opening the stream:

| Call | When | Does |
|------|------|------|
| `<name>OpenAndFill(history, options)` | once, instead of `open` | like `open`, but also returns the output for **every** history bar |

```ts
import { smaOpenAndFill } from 'ta-lib';

const { stream, begIdx, values } = smaOpenAndFill(history, { timePeriod: 30 });

// values[i] is the SMA at history bar begIdx + i; then stream on:
const v = stream.update(newClose);
```

It takes the [batch function](/api/typescript/#input_type)'s options, output buffers included, and ignores `startIdx` and `endIdx`; the result is the batch result plus `stream`. Its range is the stream's `outRange()`: see [Utility Calls](#utility-calls) below. An output buffer must not share memory with the input or with another buffer.

## Utility Calls

| Call | When | Does |
|------|------|------|
| `stream.value()` / `stream.value(out)` | any time | the value(s) at the last bar the stream counted, without recomputing |
| `stream.clone()` | any time | an independent fork of the stream, at the same bar |
| `stream.outRange()` | any time | the bars the stream has an output for, as an `OutRange` (`begIdx`, `count`, `isEmpty()`): the batch range over the same bars |
| `stream.advance()` | after a bar you will not feed | advances the range without affecting any other internal state of the stream |

```ts
const s = smaOpen(history, { timePeriod: 30 });

const v = s.value();                // the value at the last bar s counted
const fork = s.clone();             // independent from here on
const r = s.outRange();             // the bars s has an output for
s.advance();                        // a bar you skipped, counted
```

## Error model

Every rejection is a `TALibError`; branch on its `code`.

| Call | Behaviour |
|------|-----------|
| `<name>Open` / `<name>OpenAndFill` | Too little history, an empty one included, throws `'TA_INSUFFICIENT_HISTORY'`: catch it to accumulate more bars and retry. Out-of-range parameters, and an option key the function does not have, throw `'TA_BAD_PARAM'`. |
| `update` / `peek` | <ul><li>`'TA_BAD_PARAM'` on invalid input such as NaN or ±Inf, or a multi-output sink that is given but is not an object, `null` included</li><li>`'TA_OUT_OF_RANGE_END_INDEX'` from `update` (never `peek`) once the range has reached bar `Core.INDEX_MAX`, the last index the batch API addresses</li></ul>A rejection changes nothing at all: no state, no value, and no range. |
| `advance` | `'TA_OUT_OF_RANGE_END_INDEX'` once the range has reached bar `Core.INDEX_MAX`, the last index the batch API addresses. |
| `value` / `clone` / `outRange` | Never throw, except `value(out)` on a multi-output stream: it rejects the same sink as `update` and `peek` do. |

## Streaming by name {#by-name}

`ta-lib/abstract/stream` opens a stream of a function chosen at run time. It has the function list of the [Abstract API](/api/typescript/#abstract), with `newStream` in place of `newCall`:

```ts
import { Functions } from 'ta-lib/abstract/stream';

const atr = Functions.byName('ATR')!.newStream()
  .setPriceInput(0, { high, low, close })   // the history
  .setOptInput('timePeriod', 14)
  .open();

const [forming] = atr.peek([{ high: 101.2, low: 99.8, close: 100.9 }]);
const [closed] = atr.update([{ high: 101.4, low: 99.8, close: 101.1 }]);
```

* `update` and `peek` take the bar as a list with one entry per input, in the order of `info.inputs`: an object of prices for a price input, which may hold more prices than the function reads, and a number for any other. They return one number per output, in the order of `info.outputs`.
* `openAndFill()` also writes the outputs over the history into the arrays bound with `setOutput`, and returns `{ stream, begIdx, count }`: the stream, and the bars those arrays hold.
* `value`, `clone`, `outRange` and `advance` work as above.
* The values and the errors are those of the function's own stream. A bar of the wrong shape, such as a candle outside a list, throws `'TA_INVALID_PARAM_HOLDER_TYPE'`, so a price that is not finite is the only bar `'TA_BAD_PARAM'` rejects.

One loop serves every function and every candle:

```ts
import { Functions, InputType } from 'ta-lib/abstract/stream';

const streams = ['ATR', 'RSI', 'CDLDOJI'].map((name) => {
  const holder = Functions.byName(name)!.newStream();
  holder.info.inputs.forEach((input, i) => {
    if (input.type === InputType.PRICE) holder.setPriceInput(i, { open, high, low, close, volume });
    else holder.setInput(i, close);
  });
  return holder.open();
});

function onClosed(candle: { open: number; high: number; low: number; close: number; volume: number }) {
  for (const s of streams) {
    s.update(s.info.inputs.map((input) => (input.type === InputType.PRICE ? candle : candle.close)));
  }
}
```

With many streams, share one `[candle]` and one `[candle.close]` per bar between them, and pass an array or a `Float64Array` as the second argument of `update` and `peek` to reuse it for the outputs: a call then creates no list.

`ta-lib/js/abstract/stream` is the same entry: a stream never runs in WebAssembly.
