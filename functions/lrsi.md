---
url: 'https://ta-lib.org/functions/lrsi.md'
description: >-
  John Ehlers' Laguerre RSI: an RSI taken across the four taps of a Laguerre
  filter instead of across a window of closes.
---
# Ehlers Laguerre RSI (LRSI)

## Summary

John Ehlers' Laguerre RSI: an RSI taken across the four taps of a Laguerre filter instead of across a window of closes. It moves quickly between its two extremes.

Read it from 0 to 1. Ehlers' signal lines are 0.2 and 0.8: he buys on a cross back over 0.2 and sells on a cross back under 0.8.

It stays at exactly 1 or 0 while the four taps are in order, which a steady move causes, sooner the smaller the damping factor.

## Chart

<ta-chart src="/functions/lrsi.svg" ratio="720:416" label="LRSI over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line; below it, a separate indicator pane showing outReal as a solid line with dashed rules at 0.2 and 0.8."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/lrsi.csv) · [Chart (SVG)](/functions/lrsi.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line` · `zero` · `positive` · `levels: 0.2, 0.8`

:::

## Formula

```
g  = optInGamma

L0[i] = (1 - g) * x[i] + g * L0[i-1]
L1[i] = -g * L0[i] + L0[i-1] + g * L1[i-1]
L2[i] = -g * L1[i] + L1[i-1] + g * L2[i-1]
L3[i] = -g * L2[i] + L2[i-1] + g * L3[i-1]

CU = sum of (Lk - Lk+1) over k = 0..2 where Lk >= Lk+1
CD = sum of (Lk+1 - Lk) over k = 0..2 where Lk <  Lk+1

LRSI[i] = CU / (CU + CD)
```

The four taps start at the first price of the history, and the first output comes three bars later. When the taps are equal, `CU + CD` is 0 and the output is 0.5. When prices stop moving the output goes to a reading, usually 0 or 1, and keeps it until the taps have met: about 50 bars at a damping factor of 0.5, thousands at 0.99.

## Notes

* Ehlers starts the taps at 0, which makes the first values depend on the price level. Here they start at the first price.
* Ehlers' listing keeps the previous value when `CU + CD` is 0.
* Multiply by 100 to compare with a chart scaled from 0 to 100.
* At a damping factor of 0 there is no smoothing: the output is the sum of the rises over the sum of all moves, across the last three price changes.

## Inputs

* `inReal` — The series to measure; Ehlers uses the close

## Outputs

* `outReal` — The Laguerre RSI, from 0 to 1

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInGamma` | real | 0.5 | 0–0.99 | Damping factor: a larger value is smoother and slower. For a platform that takes `alpha`, pass `1 - alpha` |

## Properties

**Numerical Stability:** [Initial Unstable Period](/functions/stability.md#initial-unstable-period)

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
double series[252]; /* your data, oldest first */
double out[252];
int outBegIdx, outNBElement;

TA_Initialize();
TA_LRSI( 0, n - 1, series, 0.5, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.lrsi(0, series.len() - 1, &series, 0.5, &mut out)?;
println!("{} values from bar {}: [{:.4}, ..., {:.4}]", range.count, range.beg_idx, out[0], out[range.count - 1]);
```

@tab Java

```java
import io.github.talib.Core;
import io.github.talib.OutRange;
import java.util.Locale;

double[] series = new double[252]; // your data, oldest first
double[] out = new double[252];

Core core = Core.DEFAULT;
OutRange r = core.lrsi(0, series.length - 1, series, 0.5, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Lrsi(0, series.Length - 1, series, 0.5, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { lrsi } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = lrsi(series, { gamma: 0.5 });
console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
```

@tab Go

```go
import (
	"fmt"
	"log"

	talib "ta-lib.github.io/go"
)

series := make([]float64, 252) // your data, oldest first
out := make([]float64, 252)

core := talib.NewCore()
r, err := core.LRSI(0, len(series)-1, series, 0.5, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`lrsi.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/lrsi/lrsi.c) · [`lrsi.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/lrsi/lrsi.yaml)

| Native | File |
|--------|------|
| C | [`ta_LRSI.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_LRSI.c) |
| Rust | [`lrsi.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/lrsi.rs) |
| Java | [`Core_LRSI.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_LRSI.java) |
| C# | [`Core_LRSI.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_LRSI.cs) |
| TypeScript | [`lrsi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/lrsi.ts) · [`shared/lrsi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/lrsi.ts) · [`batch/lrsi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/lrsi.ts) · [`stream/lrsi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/lrsi.ts) |
| Go | [`lrsi.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/lrsi.go) |

Python: `talib.LRSI`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/momentum_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Laguerre RSI, Ehlers Laguerre RSI

## See Also

[RSI](/functions/rsi.md) · [STOCHRSI](/functions/stochrsi.md) · [CRSI](/functions/crsi.md) · [FISHER](/functions/fisher.md)

## References

* Ehlers, John F. [Time Warp - Without Space Travel](https://www.mesasoftware.com/papers/TimeWarp.pdf), Figure 9.
* Ehlers, John F. *Cybernetic Analysis for Stocks and Futures*, Wiley (2004), chapter 14.
