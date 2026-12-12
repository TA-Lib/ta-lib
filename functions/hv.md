---
url: 'https://ta-lib.org/functions/hv.md'
description: >-
  Historical Volatility: the annualised sample standard deviation of guarded
  one-bar log returns over a trailing window.
---
# Historical Volatility (HV)

## Summary

Historical Volatility: the annualised sample standard deviation of guarded one-bar log returns over a trailing window.

## Chart

<ta-chart src="/functions/hv.svg" ratio="720:416" label="HV over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line; below it, a separate indicator pane showing outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/hv.csv) · [Chart (SVG)](/functions/hv.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive`

**Outputs**

* `outReal`: `line` · `zero` · `positive`

:::

## Formula

For `x = inReal`, `n = optInTimePeriod`, and `A = optInAnnualization`:

```
r[i]  = ln(x[i] / x[i-1]) when x[i] > 0 and x[i-1] > 0, otherwise 0
m[t]  = (1/n) * sum(r[t-n+1 .. t])
ss[t] = sum((r[j] - m[t])^2, j = t-n+1 .. t)
out[t] = sqrt(A) * sqrt(ss[t] / (n-1)) when ss[t] > 0, otherwise 0
```

## Notes

* The result is a fraction; multiply by 100 for a percentage.
* The divisor is the sample one (`n-1`); the population figure is this value multiplied by `sqrt((n-1)/n)`.
* A return touching a price that is not above 0 counts as 0 and the bar still counts in the window.
* Same value as STDDEV(LN(ROCR(x, 1)), n) scaled by sqrt(A·n/(n-1)) on positive prices, to rounding: the running sums are kept on the returns' own deviations and rebuilt on their own schedule, so the last digits differ.

## Inputs

* `inReal` — Input price series

## Outputs

* `outReal` — Annualised historical volatility as a fraction

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 20 | 2–100000 | Number of returns in the window |
| `optInAnnualization` | real | 252 | ≥ 0 | Periods per year; 1 leaves the per-bar figure |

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
| <span class="flag-box">✅</span> **Uses Transcendental** <span class="flag-tip" tabindex="0" role="note" aria-label="Calls a transcendental math function (exp, log, log10, trigonometric, inverse trigonometric or hyperbolic), so a value may differ slightly between languages, between a stream and a batch call, and between machines. TA-Lib targets a difference below 1e-9." data-tip="Calls a transcendental math function (exp, log, log10, trigonometric, inverse trigonometric or hyperbolic), so a value may differ slightly between languages, between a stream and a batch call, and between machines. TA-Lib targets a difference below 1e-9.">i</span> |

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
TA_HV( 0, n - 1, series, 20, 252.0, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.hv(0, series.len() - 1, &series, 20, 252.0, &mut out)?;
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
OutRange r = core.hv(0, series.length - 1, series, 20, 252.0, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Hv(0, series.Length - 1, series, 20, 252.0, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { hv } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = hv(series, { timePeriod: 20, annualization: 252 });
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
r, err := core.HV(0, len(series)-1, series, 20, 252, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`hv.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/hv/hv.c) · [`hv.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/hv/hv.yaml)

| Native | File |
|--------|------|
| C | [`ta_HV.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_HV.c) |
| Rust | [`hv.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/hv.rs) |
| Java | [`Core_HV.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_HV.java) |
| C# | [`Core_HV.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_HV.cs) |
| TypeScript | [`hv.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/hv.ts) · [`shared/hv.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/hv.ts) · [`batch/hv.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/hv.ts) · [`stream/hv.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/hv.ts) |
| Go | [`hv.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/hv.go) |

Python: `talib.HV`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/volatility_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Historical Volatility, HVOL, Close-to-Close Volatility

## See Also

[ROGERSSATCHELL](/functions/rogerssatchell.md) · [STDDEV](/functions/stddev.md) · [SHARPE](/functions/sharpe.md)

## References

* J. C. Hull, *Options, Futures, and Other Derivatives*, 5th ed., section 12.4, “Estimating Volatility from Historical Data”, pp. 239–240.
* R. L. McDonald, *Derivatives Markets*, [draft chapter “Volatility” (2005)](https://www.kellogg.northwestern.edu/faculty/mcdonald/ftp/d67/vol_chapter.pdf), section “Historical Volatility”, equation (25.63), which takes the mean return as zero.
