---
url: 'https://ta-lib.org/functions/zscore.md'
description: >-
  How many standard deviations the value sits above or below the mean of its own
  trailing window: the rolling standard score.
---
# Z-Score (ZSCORE)

## Summary

How many standard deviations the value sits above or below the mean of its own trailing window: the rolling standard score. Above 0 the value is above its mean, below 0 under it. With the population deviation, +2, 0 and -2 fall on the upper 2-deviation Bollinger Band, its middle band and the lower band.

## Chart

<ta-chart src="/functions/zscore.svg" ratio="720:416" label="ZSCORE over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line; below it, a separate indicator pane with a zero line showing outReal as a solid line with dashed rules at -2 and 2."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/zscore.csv) · [Chart (SVG)](/functions/zscore.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line` · `zero` · `positive` · `negative` · `levels: -2, 2`

:::

## Formula

$$
\mathrm{ZSCORE}_t = \frac{x_t - \mu_t}{\sigma_t}, \qquad \mu_t = \frac{1}{n}\sum_{i=t-n+1}^{t} x_i, \qquad \sigma_t = \sqrt{\frac{1}{n}\sum_{i=t-n+1}^{t} (x_i - \mu_t)^2}
$$

with $n$ = optInTimePeriod.

## Notes

* The deviation is the population one (divides by the period). The z-score built on the sample deviation is this value times sqrt((n-1)/n).
* Same z as `(x - SMA) / STDDEV`, computed from each value's deviation from the window mean rather than by subtracting a separately rounded moving average, so it agrees to rounding on ordinary prices and stays accurate when the spread is tiny relative to the price level.
* Applied to volume it is the volume z-score some scanners call relative volume. `RVOL` is a different statistic: a ratio to the trailing mean volume, with no deviation.

## Inputs

* `inReal` — Input data series

## Outputs

* `outReal` — Standard score of the value in its trailing window, or 0 where the window has no spread

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 20 | 2–100000 | Number of trailing values in the window, the current one included |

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
double series[252]; /* your data, oldest first */
double out[252];
int outBegIdx, outNBElement;

TA_Initialize();
TA_ZSCORE( 0, n - 1, series, 20, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.zscore(0, series.len() - 1, &series, 20, &mut out)?;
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
OutRange r = core.zscore(0, series.length - 1, series, 20, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Zscore(0, series.Length - 1, series, 20, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { zscore } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = zscore(series, { timePeriod: 20 });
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
r, err := core.ZSCORE(0, len(series)-1, series, 20, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`zscore.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/zscore/zscore.c) · [`zscore.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/zscore/zscore.yaml)

| Native | File |
|--------|------|
| C | [`ta_ZSCORE.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_ZSCORE.c) |
| Rust | [`zscore.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/zscore.rs) |
| Java | [`Core_ZSCORE.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_ZSCORE.java) |
| C# | [`Core_ZSCORE.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_ZSCORE.cs) |
| TypeScript | [`zscore.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/zscore.ts) · [`shared/zscore.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/zscore.ts) · [`batch/zscore.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/zscore.ts) · [`stream/zscore.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/zscore.ts) |
| Go | [`zscore.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/zscore.go) |

Python: `talib.ZSCORE`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/statistic_functions.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Z-Score, Standard Score

## See Also

[STDDEV](/functions/stddev.md) · [VAR](/functions/var.md) · [PERCENTB](/functions/percentb.md) · [BBANDS](/functions/bbands.md) · [RVOL](/functions/rvol.md)

## References

* Veronique Valcu, "Z-Score Indicator", *Working Money*, Trader's Notebook, 29 October 2002.
* Mark Mills, "TradeStation: Z-Score Indicator", Traders' Tips, *Technical Analysis of Stocks & Commodities* V. 21:2, February 2003.
