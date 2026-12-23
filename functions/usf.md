---
url: 'https://ta-lib.org/functions/usf.md'
description: >-
  John Ehlers' Ultimate Smoother: the price minus its fast part, which a
  two-pole high-pass filter extracts.
---
# Ehlers Ultimate Smoother (USF)

## Summary

John Ehlers' Ultimate Smoother: the price minus its fast part, which a two-pole high-pass filter extracts. Read it as a smoothed price line that lags less than `SSF` at the same period and is less smooth.

A flat market returns the price itself. Cycles much longer than the critical period pass with almost no delay, those near it come out up to 27% larger, and a two-bar alternation is removed entirely. The line overshoots: after a jump it passes the new price by about a fifth of the move, so it can leave the range of its input.

## Chart

<ta-chart src="/functions/usf.svg" ratio="720:274" label="USF over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line, with outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/usf.csv) · [Chart (SVG)](/functions/usf.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line`

:::

## Formula

```
P  = optInTimePeriod
a1 = exp(-1.414 * 3.14159 / P)
c2 = 2 * a1 * cos(1.414 * pi / P)
c3 = -a1^2
c1 = (1 + c2 - c3) / 4

hp[i] = c1 * (x[i] - 2 * x[i-1] + x[i-2]) + c2 * hp[i-1] + c3 * hp[i-2]

USF[i] = x[i] - hp[i]
```

The constants are Ehlers' own, and he takes the angle in degrees. Over the first three bars of the history the high-pass is 0; the first output is at bar `max(P - 1, 3)`.

## Notes

* A period of 1 performs no smoothing: the output is a copy of the input, consistent with `MA(period=1)` for every MAType.
* Many ports use a full-precision `pi` throughout, or start one bar later, and differ slightly from this function, the start only on the first bars.

## Inputs

* `inReal` — The series to smooth; Ehlers uses the close

## Outputs

* `outReal` — The smoothed line, on the same scale as the input

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 20 | 1–10000 | Critical period. A larger value smooths more; from 20 up, only cycles shorter than about 0.7 of it are reduced |

## Properties

**Numerical Stability:** [Initial Unstable Period](/functions/stability.md#initial-unstable-period)

<div class="flag-cols">

<div class="flag-table">

|  |
| :-- |
| <span class="flag-box">✅</span> **Overlap Input** <span class="flag-tip" tabindex="0" role="note" aria-label="Output is on the same scale as the input price, so it is drawn over the price chart." data-tip="Output is on the same scale as the input price, so it is drawn over the price chart.">i</span> |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Independent Y-Axis</span> |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Candlestick</span> |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Display Shift</span> |

</div>

<div class="flag-table">

|  |
| :-- |
| <span class="flag-box">☐</span> <span style="opacity:0.5">Can Output NaN or ±Inf</span> |
| <span class="flag-box">✅</span> **Identity at Period 1** <span class="flag-tip" tabindex="0" role="note" aria-label="A period of 1 performs no smoothing: every output value is a bit-exact copy of its input value." data-tip="A period of 1 performs no smoothing: every output value is a bit-exact copy of its input value.">i</span> |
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
TA_USF( 0, n - 1, series, 20, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.usf(0, series.len() - 1, &series, 20, &mut out)?;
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
OutRange r = core.usf(0, series.length - 1, series, 20, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Usf(0, series.Length - 1, series, 20, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { usf } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = usf(series, { timePeriod: 20 });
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
r, err := core.USF(0, len(series)-1, series, 20, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`usf.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/usf/usf.c) · [`usf.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/usf/usf.yaml)

| Native | File |
|--------|------|
| C | [`ta_USF.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_USF.c) |
| Rust | [`usf.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/usf.rs) |
| Java | [`Core_USF.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_USF.java) |
| C# | [`Core_USF.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_USF.cs) |
| TypeScript | [`usf.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/usf.ts) · [`shared/usf.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/usf.ts) · [`batch/usf.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/usf.ts) · [`stream/usf.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/usf.ts) |
| Go | [`usf.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/usf.go) |

Python: `talib.USF`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/overlap_studies.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Ultimate Smoother, UltimateSmoother, Ehlers Ultimate Smoother

## See Also

[SSF](/functions/ssf.md) · [ROOFING](/functions/roofing.md) · [SWAK_2PHP](/functions/swak_2php.md) · [MA](/functions/ma.md)

## References

* Ehlers, John F. [The Ultimate Smoother](https://www.mesasoftware.com/papers/UltimateSmoother.pdf) (2024), Code Listing 5, `$UltimateSmoother`.
* Ehlers, John F. "The Ultimate Smoother." *Technical Analysis of Stocks & Commodities* V.42:4 (April 2024).
