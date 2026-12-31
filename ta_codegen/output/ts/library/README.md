# TA-Lib for TypeScript and JavaScript

The official TypeScript port of [TA-Lib](https://ta-lib.org): 200+ indicators, from moving
averages, RSI, MACD and Bollinger Bands to ATR, Stochastic, Hilbert Transform cycles and
candlestick patterns.

- **The C library's numbers, to within last-digit rounding.** Every function is generated from TA-Lib's own definitions
  and checked against the C reference.
- **Fast.** A WebAssembly engine runs most batch calls, with an automatic TypeScript fallback,
  or TypeScript only through [`ta-lib/js`](#typescript-only-no-webassembly).
- **Nothing to build.** No native addon, no dependencies, full type definitions.
- **Runs anywhere.** Node.js, browsers, Deno, Bun, Cloudflare Workers and other edge runtimes.
- **Live data.** Every indicator also has a streaming form, one bar at a time.

## Install

```
npm install ta-lib
```

Node 22.12 or later. Works with `import` and with `require`.

## Quick start

```ts
import { sma } from 'ta-lib';

const close = new Float64Array([/* your closing prices, oldest first */]);

const { begIdx, values } = sma(close, { timePeriod: 30 });

// values[0] belongs to bar begIdx; the first 29 bars have no SMA yet.
for (let k = 0; k < values.length; k++) {
  console.log(`bar ${begIdx + k}: ${values[k]}`);
}
```

That is the whole pattern. Every indicator is one function that takes:

1. **the input series**, a `Float64Array` or a plain `number[]`;
2. **an optional options object**; any option you leave out takes its default.

It returns `begIdx`, the index of the first bar that has a value, and the output arrays.
`values` when there is one output, named arrays when there are several.

## Which import to use

Most projects need only `ta-lib`. The other entries load less.

**Calling functions directly**

| You want | Import | Without WebAssembly |
|---|---|---|
| Everything (supports tree shaking) | `ta-lib` | `ta-lib/js` |
| One function, batch | `ta-lib/batch/sma` | `ta-lib/js/batch/sma` |
| One function, streaming | `ta-lib/stream/sma` | `ta-lib/js/stream/sma` |

**Abstract API: metadata and calls by name**

| You want | Import | Without WebAssembly |
|---|---|---|
| Every function, batch | `ta-lib/abstract` | `ta-lib/js/abstract` |
| Every function, streaming | `ta-lib/abstract/stream` | `ta-lib/js/abstract/stream` |

## Common indicators

```ts
import { ema, rsi, macd, bbands, atr, stoch, cdlengulfing, MAType } from 'ta-lib';

// One series in, one series out
const fast = ema(close, { timePeriod: 12 }).values;
const strength = rsi(close, { timePeriod: 14 }).values;

// Several outputs
const { outMacd, outMacdSignal, outMacdHist } = macd(close, {
  fastPeriod: 12,
  slowPeriod: 26,
  signalPeriod: 9,
});

const { outUpperBand, outMiddleBand, outLowerBand } = bbands(close, {
  timePeriod: 20,
  nbDevUp: 2,
  nbDevDn: 2,
  maType: MAType.SMA,
});

// Price inputs: pass the components as one object
const range = atr({ high, low, close }, { timePeriod: 14 }).values;
const { outSlowK, outSlowD } = stoch({ high, low, close });

// Candlestick patterns: non-zero where the pattern appears
// (positive bullish, negative bearish)
const signals = cdlengulfing({ open, high, low, close }).values;
```

All outputs of a result share its `begIdx`, which differs per indicator. Function names are the
TA-Lib names in lower case; your editor lists every option with its default and range. The
[function reference](https://ta-lib.org/functions/) explains what each one computes.

## Errors

A bad argument throws a `TALibError`. Check its `code`:

```ts
import { sma, TALibError } from 'ta-lib';

try {
  sma(close, { timePeriod: 0 });
} catch (e) {
  if (e instanceof TALibError && e.code === 'TA_BAD_PARAM') {
    // handle it
  }
}
```

Input shorter than the indicator needs is not an error: you get no values. Empty input is
`TA_BAD_PARAM`.

## Live data

For a feed that arrives one bar at a time, open a stream on the history you already have, then
feed it each new bar. It gives the same values as the batch call.

```ts
import { smaOpen, atrOpen } from 'ta-lib';

const s = smaOpen(history, { timePeriod: 30 });

const v = s.update(newClose);         // a closed bar: committed
const preview = s.peek(formingClose); // the bar still forming: nothing committed

// Price inputs take one number per component, in the order open, high, low, close, volume
const a = atrOpen({ high, low, close }, { timePeriod: 14 });
a.update(h, l, c);
```

A multi-output stream returns an object: `macdOpen(history).update(x).outMacd`.

## Performance tips

- Pass `Float64Array` inputs. They are read in place; any other array is copied first.
- Reuse output buffers in a hot loop: pass your own (`outReal`, `outMacd`, ...) in the options
  and the call allocates no output.
- In Node.js the WebAssembly engine loads on first use. `await ready()` at startup moves that
  one-time cost out of your first call.

## TypeScript only, no WebAssembly

Import from `ta-lib/js` instead of `ta-lib` to leave WebAssembly out entirely:

```ts
import { sma } from 'ta-lib/js';
```

It is the same API with the same results, minus `ready()`. Nothing loads or compiles
WebAssembly, and the engine is not in your bundle. Use it when a Content-Security-Policy forbids
WebAssembly, when bundle size matters more than speed, or when you want one code path everywhere.
`ta-lib/js/abstract` is the matching form of `ta-lib/abstract`.

## One function per import

Node loads only the functions you import this way, so a program starts faster than with `ta-lib`.

Metro does not tree-shake by default, so an import from `ta-lib` or `ta-lib/js` keeps every
function in a React Native bundle. Import each function's batch or streaming half from its own
entry instead (Metro needs package exports, on by default since React Native 0.79):

```ts
import { sma, MAType } from 'ta-lib/js/batch/sma'; // batch, as from 'ta-lib/js'
import { rsiOpen } from 'ta-lib/js/stream/rsi';     // streaming
import { macd, ready } from 'ta-lib/batch/macd';    // batch, as from 'ta-lib'
```

Each one exports its half of the function (`sma`, or `smaOpen`, `smaOpenAndFill` and
`SmaStream`), what both halves share (`smaLookback`, `smaDisplayShift`, `SmaOptions`,
`SmaResult`), and the package's shared names (`Core`, `MAType`, `TALibError`, ..., and `ready()`
where its package entry has it); a file that needs both halves imports both. The path ends with
the function's name, without the trailing underscore of `var_`: `ta-lib/js/batch/htDcperiod`,
`ta-lib/js/batch/var`.

`ta-lib/js/batch/<function>` and `ta-lib/js/stream/<function>` never include the WebAssembly
engine. `ta-lib/batch/<function>` includes it, bytes and all, wherever `ta-lib` does: in every
build but a `react-native`, `workerd` or `edge-light` one. The engine runs batch calls only, so
`ta-lib/stream/<function>` is `ta-lib/js/stream/<function>`. In a React Native app, and in Jest
under a React Native preset, every entry runs TypeScript only; for a web build, prefer
`ta-lib/js/batch/<function>` unless you want the engine.

## Browsers, bundlers and edge runtimes

In a browser, calls run in TypeScript until you load the engine, once per page or Worker:

```ts
import { ready } from 'ta-lib';

const { engine } = await ready(); // 'wasm', or 'js' with a reason
```

Results are the same either way. Some setups do not load the engine and run TypeScript only:

- **Strict Content-Security-Policy.** WebAssembly needs `'wasm-unsafe-eval'` in `script-src`.
  Without it, use [`ta-lib/js`](#typescript-only-no-webassembly).
- **Cloudflare Workers, edge and React Native builds** (the `workerd`, `edge-light` and
  `react-native` export conditions) get the TypeScript-only entry automatically.
- **Older engines** without WebAssembly SIMD fall back on their own.

## Going further

**Settings.** The unstable period, candlestick thresholds and EMA variant live in an immutable
`Core`, passed as the `core` option:

```ts
import { CoreBuilder, ema, FuncUnstId } from 'ta-lib';

const core = new CoreBuilder().unstablePeriod(FuncUnstId.EMA, 10).build();
const { values } = ema(close, { timePeriod: 30, core });
```

**A sub-range.** `startIdx` and `endIdx` (inclusive) compute part of the input only.

**Calling by name.** `ta-lib/abstract` describes every function and calls it by name, for
tools that build their indicator list at run time. `ta-lib/abstract/stream` opens a stream by name:

```ts
import { Functions } from 'ta-lib/abstract/stream';

const info = Functions.byName('MACD'); // undefined for a name it does not know
if (info) {
  const macd = info.newStream()
    .setInput(0, close) // the history
    .setOptInput('fastPeriod', 12)
    .open();
  const [line, signal, hist] = macd.update([101.5]); // one entry per input, one per output
}
```

Price inputs take objects: `setPriceInput(0, { high, low, close })` for the history, then
`update([{ high: 102, low: 100, close: 101 }])`. The object may be your whole candle.

**Exactness.** Batch calls, streams and the WebAssembly engine agree with each other. Results can
differ from the C library in the last digits: JavaScript has no fused multiply-add, and its
`Math` functions, such as `exp` or `log`, may round differently.

## Compatibility notes

- TypeScript 5.7 or later reads the types. A CommonJS TypeScript project needs 5.8 or later with
  `module: nodenext`, or 5.9 or later with `module: node20`.
- Jest needs Node's `--experimental-vm-modules` flag, for example in `NODE_OPTIONS`. A test that
  loads `ta-lib` with `require` also needs Node 24.9 or later; on Node 22, write it as an ES module.
- A library that depends on `ta-lib` should declare it a peer dependency, so the application holds
  one copy: a call rejects a `Core` built by another copy.
- Versions 0.9.0 to 0.11.0 of this package name were an earlier package by another author, with
  a different API. This is the official TA-Lib library; its versions follow the C library's, which
  is why they are lower.

## Documentation

- [TypeScript guide](https://ta-lib.org/api/typescript/) and
  [streaming](https://ta-lib.org/api/typescript/stream/)
- [Function reference](https://ta-lib.org/functions/): formulas, notes and sources
- [Source on GitHub](https://github.com/TA-Lib/ta-lib)

## License

BSD-3-Clause, see [LICENSE](https://github.com/TA-Lib/ta-lib/blob/main/LICENSE).
