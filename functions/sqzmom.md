---
url: 'https://ta-lib.org/functions/sqzmom.md'
description: >-
  John Carter's TTM Squeeze, in the form LazyBear published on TradingView in
  2014.
---
# Squeeze Momentum and Level (SQZMOM)

## Summary

John Carter's TTM Squeeze, in the form LazyBear published on TradingView in 2014. Volatility compression is read by comparing the Bollinger Bands against a Keltner Channel: when the bands sit inside the channel the market is coiled, and when they push outside it the coil has released. LazyBear replaced Carter's simple momentum with a linear regression of the close against a Donchian/SMA anchor, which is the histogram that StockCharts, ta4j and trading-signals compute, and pandas-ta with `lazybear=True`.

"Squeeze Pro" tests the bands against three Keltner widths instead of one, so compression becomes a level rather than a boolean. `outSqueeze` carries that level: 3, 2 and 1 for the narrow, normal and wide channels, -1 once the bands are outside the wide channel, and 0 in between. The classic squeeze-on flag is `outSqueeze >= 2`, and with `wide == normal` the three states are exactly LazyBear's on / off / none.

## Chart

<ta-chart src="/functions/sqzmom.svg" ratio="720:498" label="SQZMOM over IBM, daily, 1999" alt="Drawn on the price pane over candles; below it, a separate indicator pane with a zero line showing outMomentum as a sign-coloured histogram, then a step pane of its own for the integer output outSqueeze."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/sqzmom.csv) · [Chart (SVG)](/functions/sqzmom.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inHigh`: `positive` · `negative` · `zero`
* `inLow`: `positive` · `negative` · `zero`
* `inClose`: `positive` · `negative` · `zero`

**Outputs**

* `outMomentum`: `histogram` · `zero` · `positive` · `negative`
* `outSqueeze`: `line` · `zero` · `positive` · `negative`

:::

## Formula

With `b = optInBBPeriod` and `k = optInKCPeriod`:

```
BBU, BBL = SMA(close, b) +/- optInNbDev * STDDEV(close, b)
KCM      = SMA(close, k)
BAND     = SMA(TRANGE(high, low, close), k)
DMID     = MIDPRICE(high, low, k)
DEV      = close - ( DMID + KCM ) / 2

outMomentum = LINEARREG(DEV, k)

inside(m)  = BBL > KCM - m*BAND  and  BBU < KCM + m*BAND

outSqueeze =  3  if inside(optInFactorNarrow)
              2  if inside(optInFactorNormal)
              1  if inside(optInFactorWide)
             -1  if BBL < KCM - optInFactorWide*BAND and BBU > KCM + optInFactorWide*BAND
              0  otherwise
```

## Notes

* `BAND` is the simple mean of the true range over `k` bars, not an ATR: no Wilder smoothing, and so no unstable period anywhere in this function.
* The anchor is written three ways across the sources — `avg(avg(HH,LL), SMA)`, `((HH+LL)/2 + SMA)/2` and `0.25*(HH+LL) + 0.5*SMA`. All three give the same double, because scaling by a power of two is exact.
* The three channels share a centre and `BAND >= 0`, so they nest: inside the narrow one implies inside the normal one implies inside the wide one. The ordinal is therefore monotone, and the factors are required only to be ordered `wide >= normal >= narrow >= 0`, not strictly. Factors out of that order are rejected with `TA_BAD_PARAM`.
* The momentum window is the Keltner period, as in LazyBear's script, pandas and trading-signals.
* The three chains that feed the outputs do not reach their first value together. The first output bar is the latest of them, so where `b` is much larger than `k` the momentum exists before the state does and is still withheld until both do. pandas emits the earlier momentum; a capture compared against it must start at the later bar.

## Inputs

* `inHigh` — High price of each bar
* `inLow` — Low price of each bar
* `inClose` — Closing price of each bar

## Outputs

* `outMomentum` — Linear regression of the close against the Donchian/SMA anchor
* `outSqueeze` — Compression level: 3 narrow, 2 normal, 1 wide, -1 released, 0 otherwise

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInBBPeriod` | integer | 20 | 2–100000 | Number of bars in the Bollinger Band window |
| `optInNbDev` | real | 2 | ≥ 0 | Number of standard deviations the Bollinger Bands are placed at |
| `optInKCPeriod` | integer | 20 | 2–100000 | Number of bars in the Keltner Channel, the true-range mean and the regression |
| `optInFactorWide` | real | 2 | ≥ 0 | Keltner width, in true-range means, of the widest channel |
| `optInFactorNormal` | real | 1.5 | ≥ 0 | Keltner width of the classic channel |
| `optInFactorNarrow` | real | 1 | ≥ 0 | Keltner width of the tightest channel |

## Properties

**Numerical Stability:** [Start-Independent](/functions/stability.md#start-independent)

<div class="flag-cols">

<div class="flag-table">

|  |
| :-- |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Overlap Input</span> |
| <span class="flag-box">✅</span> **Independent Y-Axis** <span class="flag-tip" tabindex="0" role="note" aria-label="Output is on its own scale, drawn in a separate pane below the price chart." data-tip="Output is on its own scale, drawn in a separate pane below the price chart.">i</span> |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Candlestick</span> |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Display Shift</span> |

</div>

<div class="flag-table">

|  |
| :-- |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Can Output NaN or ±Inf</span> |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Identity at Period 1</span> |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Uses Transcendental</span> |

</div>

</div>

## Example

::: code-tabs#lang

@tab C

```c
#include <stdio.h>
#include <ta_libc.h>

int n = 252;
double high[252]; /* your data, oldest first */
double low[252]; /* your data, oldest first */
double close[252]; /* your data, oldest first */
double momentum[252];
int squeeze[252];
int outBegIdx, outNBElement;

TA_Initialize();
TA_SQZMOM( 0, n - 1, high, low, close, 20, 2.0, 20, 2.0, 1.5, 1.0,
           &outBegIdx, &outNBElement, momentum, squeeze );
printf( "%d values from bar %d:\n", outNBElement, outBegIdx );
printf( "momentum = [%.4f, ..., %.4f]\n", momentum[0], momentum[outNBElement - 1] );
printf( "squeeze = [%d, ..., %d]\n", squeeze[0], squeeze[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let high = vec![0.0; 252]; // your data, oldest first
let low = vec![0.0; 252]; // your data, oldest first
let close = vec![0.0; 252]; // your data, oldest first
let mut momentum = vec![0.0; 252];
let mut squeeze = vec![0i32; 252];

let core = Core::new();
let range = core.sqzmom(0, high.len() - 1, &high, &low, &close, 20, 2.0, 20, 2.0, 1.5, 1.0,
                        &mut momentum, &mut squeeze)?;
println!("{} values from bar {}:", range.count, range.beg_idx);
println!("momentum = [{:.4}, ..., {:.4}]", momentum[0], momentum[range.count - 1]);
println!("squeeze = [{}, ..., {}]", squeeze[0], squeeze[range.count - 1]);
```

@tab Java

```java
import io.github.talib.Core;
import io.github.talib.OutRange;
import java.util.Locale;

double[] high = new double[252]; // your data, oldest first
double[] low = new double[252]; // your data, oldest first
double[] close = new double[252]; // your data, oldest first
double[] momentum = new double[252];
int[] squeeze = new int[252];

Core core = Core.DEFAULT;
OutRange r = core.sqzmom(0, high.length - 1, high, low, close, 20, 2.0, 20, 2.0, 1.5, 1.0,
                         momentum, squeeze);
System.out.printf(Locale.ROOT, "%d values from bar %d:%n", r.count(), r.begIdx());
System.out.printf(Locale.ROOT, "momentum = [%.4f, ..., %.4f]%n", momentum[0], momentum[r.count() - 1]);
System.out.printf(Locale.ROOT, "squeeze = [%d, ..., %d]%n", squeeze[0], squeeze[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var high = new double[252]; // your data, oldest first
var low = new double[252]; // your data, oldest first
var close = new double[252]; // your data, oldest first
var momentum = new double[252];
var squeeze = new int[252];

var core = Core.Default;
OutRange r = core.Sqzmom(0, high.Length - 1, high, low, close, 20, 2.0, 20, 2.0, 1.5, 1.0,
                         momentum, squeeze);
Console.WriteLine($"{r.Count} values from bar {r.BegIdx}:");
Console.WriteLine(FormattableString.Invariant($"momentum = [{momentum[0]:F4}, ..., {momentum[r.Count - 1]:F4}]"));
Console.WriteLine(FormattableString.Invariant($"squeeze = [{squeeze[0]}, ..., {squeeze[r.Count - 1]}]"));
```

@tab TypeScript

```ts
import { sqzmom } from 'ta-lib';

const high = new Float64Array(252); // your data, oldest first
const low = new Float64Array(252); // your data, oldest first
const close = new Float64Array(252); // your data, oldest first

const { begIdx, outMomentum, outSqueeze } = sqzmom({ high, low, close }, {
  bbPeriod: 20,
  nbDev: 2,
  kcPeriod: 20,
  factorWide: 2,
  factorNormal: 1.5,
  factorNarrow: 1,
});
console.log(outMomentum.length + ' values from bar ' + begIdx + ':');
console.log('outMomentum = [' + outMomentum[0]?.toFixed(4) + ', ..., ' + outMomentum[outMomentum.length - 1]?.toFixed(4) + ']');
console.log('outSqueeze = [' + outSqueeze[0] + ', ..., ' + outSqueeze[outSqueeze.length - 1] + ']');
```

@tab Go

```go
import (
	"fmt"
	"log"

	talib "ta-lib.github.io/go"
)

high := make([]float64, 252) // your data, oldest first
low := make([]float64, 252) // your data, oldest first
close := make([]float64, 252) // your data, oldest first
momentum := make([]float64, 252)
squeeze := make([]int32, 252)

core := talib.NewCore()
r, err := core.SQZMOM(0, len(high)-1, high, low, close, 20, 2, 20, 2, 1.5, 1, momentum, squeeze)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d:\n", r.NBElement, r.BegIdx)
fmt.Printf("momentum = [%.4f, ..., %.4f]\n", momentum[0], momentum[r.NBElement-1])
fmt.Printf("squeeze = [%d, ..., %d]\n", squeeze[0], squeeze[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.3.

TA-Lib Definition: [`sqzmom.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/sqzmom/sqzmom.c) · [`sqzmom.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/sqzmom/sqzmom.yaml)

| Native | File |
|--------|------|
| C | [`ta_SQZMOM.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_SQZMOM.c) |
| Rust | [`sqzmom.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/sqzmom.rs) |
| Java | [`Core_SQZMOM.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_SQZMOM.java) |
| C# | [`Core_SQZMOM.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_SQZMOM.cs) |
| TypeScript | [`sqzmom.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/sqzmom.ts) · [`shared/sqzmom.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/sqzmom.ts) · [`batch/sqzmom.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/sqzmom.ts) · [`stream/sqzmom.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/sqzmom.ts) |
| Go | [`sqzmom.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/sqzmom.go) |

Python: `talib.SQZMOM`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/momentum_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Squeeze Momentum, TTM Squeeze, TTM Squeeze Pro, SQZMOM_LB

## See Also

[BBANDS](/functions/bbands.md) · [KC](/functions/kc.md) · [TRANGE](/functions/trange.md) · [MIDPRICE](/functions/midprice.md) · [LINEARREG](/functions/linearreg.md)

## References

* John F. Carter, *Mastering the Trade*, McGraw-Hill, 2005, chapter 11
* LazyBear, "Squeeze Momentum Indicator \[LazyBear]", TradingView, 2014-07-04
* Beardy_Fred, "TTM Squeeze Pro", TradingView, 2021
