---
title: "Ulcer Index (ULCER)"
description: "Peter Martin's Ulcer Index: the root mean square of the percent drawdowns from the highest earlier value in each N-bar window."
---

## Summary

Peter Martin's Ulcer Index: the root mean square of the percent drawdowns from the highest earlier value in each N-bar window. It reads downside volatility only: 0 while the series keeps making new highs, rising with the depth and the duration of declines; upside swings do not count. The Ulcer Index is the denominator of the Martin ratio (Ulcer Performance Index).

## Chart

<ta-chart src="/functions/ulcer.svg" ratio="720:416" label="ULCER over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line; below it, a separate indicator pane showing outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/ulcer.csv) · [Chart (SVG)](/functions/ulcer.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Outputs**

- `outReal`: `line`

:::

## Formula

For the N values in the window ending at t, scanned from oldest to newest:

$$
\mathrm{peak}_k = \max(x_{t-N+1}, \ldots, x_k), \qquad R_k = 100\frac{x_k-\mathrm{peak}_k}{\mathrm{peak}_k}, \qquad \mathrm{UI}_t = \sqrt{\frac{1}{N}\sum_{k=t-N+1}^{t}R_k^2}
$$

with $N$ = optInTimePeriod.

## Notes

- **The input is assumed positive.** The highest earlier value in the window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a peak near zero is a small divisor and the output can be very large; no error is returned.
- The peak starts over at the first bar of each window, as in Martin's own computation, so the first value needs N bars. ULCER_ROLL measures each bar from the high of the N bars ending at it instead, the form StockCharts and TradingView publish.
- Every bar of the window counts in the mean, new highs included.
- The result is in percent, between 0 and 100 on positive input: 5 is a root-mean-square drawdown of 5% of the peak.

## Inputs

- `inReal` — Input price series

## Outputs

- `outReal` — Root mean square of the percent drawdowns from the window's running peak

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 14 | 2–10000 | Bars in each window |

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
| <span class="flag-box">✅</span> **Input Must Be Positive** <span class="flag-tip" tabindex="0" role="note" aria-label="Assumes the input is positive, as a price is. A series that reaches or crosses zero, such as an oscillator or a spread, returns success and an output that may have no meaning. See Notes for what a zero or a negative value does." data-tip="Assumes the input is positive, as a price is. A series that reaches or crosses zero, such as an oscillator or a spread, returns success and an output that may have no meaning. See Notes for what a zero or a negative value does.">i</span> |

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
TA_ULCER( 0, n - 1, series, 14, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.ulcer(0, series.len() - 1, &series, 14, &mut out)?;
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
OutRange r = core.ulcer(0, series.length - 1, series, 14, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C\#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Ulcer(0, series.Length - 1, series, 14, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { ulcer } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = ulcer(series, { timePeriod: 14 });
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
r, err := core.ULCER(0, len(series)-1, series, 14, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.4.

TA-Lib Definition: [`ulcer.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/ulcer/ulcer.c) · [`ulcer.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/ulcer/ulcer.yaml)

| Native | File |
|--------|------|
| C | [`ta_ULCER.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_ULCER.c) |
| Rust | [`ulcer.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/ulcer.rs) |
| Java | [`Core_ULCER.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_ULCER.java) |
| C# | [`Core_ULCER.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_ULCER.cs) |
| TypeScript | [`ulcer.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/ulcer.ts) |
| Go | [`ulcer.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/ulcer.go) |

Python: `talib.ULCER`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/volatility_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Ulcer Index, UI

## See Also

[ULCER_ROLL](/functions/ulcer_roll.md) · [STDDEV](/functions/stddev.md) · [SORTINO](/functions/sortino.md)

## References

- Peter G. Martin and Byron B. McCann, *The Investor's Guide to Fidelity Funds*, John Wiley & Sons, 1989, Table 6-2 (worked example: 21 weekly closes, Ulcer Index 6.68).
- Peter G. Martin, [Ulcer Index: An Alternative Approach to the Measurement of Investment Risk & Risk-Adjusted Performance](https://www.tangotools.com/ui/ui.htm), 1987–2011.
