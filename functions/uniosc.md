---
url: 'https://ta-lib.org/functions/uniosc.md'
description: >-
  John Ehlers' Universal Oscillator: the two-bar price change, smoothed by his
  SuperSmoother and divided by its own recent peak.
---
# Ehlers Universal Oscillator (UNIOSC)

## Summary

John Ehlers' Universal Oscillator: the two-bar price change, smoothed by his SuperSmoother and divided by its own recent peak. One setting works across symbols and price levels.

Read it from -1 to 1, at the zero crossings: a cross up through 0 marks a turn up, a cross down a turn down. The output is exactly 1 or -1 on each bar that sets a new peak.

After a large move the reading stays small until the peak has decayed. The peak halves about every 77 bars.

## Chart

<ta-chart src="/functions/uniosc.svg" ratio="720:416" label="UNIOSC over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line; below it, a separate indicator pane with a zero line showing outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/uniosc.csv) · [Chart (SVG)](/functions/uniosc.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line` · `zero` · `positive` · `negative`

:::

## Formula

```
P  = optInTimePeriod
a1 = exp(-1.414 * 3.14159 / P)
c2 = 2 * a1 * cos(1.414 * pi / P)
c3 = -a1^2
c1 = 1 - c2 - c3

wn[i]   = (x[i] - x[i-2]) / 2
filt[i] = c1 * (wn[i] + wn[i-1]) / 2 + c2 * filt[i-1] + c3 * filt[i-2]
peak[i] = max(0.991 * peak[i-1], |filt[i]|)

UNIOSC[i] = filt[i] / peak[i]
```

The constants are Ehlers' own, and he takes the angle in degrees. The filter and the peak start at 0, and the first output is at bar `max(P - 1, 3) + 2`. While the peak is 0, as on a series flat from its first bar, the output is 0.

## Notes

* Some published ports take the cosine's angle in radians, or a one-bar price change, and give different values.
* Ehlers' listing starts the peak at a small constant, which is a price level. Here it starts at 0, so the output does not depend on the price scale.

## Inputs

* `inReal` — The series to measure; Ehlers uses the close

## Outputs

* `outReal` — The oscillator, from -1 to 1

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 20 | 2–2000 | Band edge: the SuperSmoother's critical period. A larger value follows slower cycles |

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
TA_UNIOSC( 0, n - 1, series, 20, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.uniosc(0, series.len() - 1, &series, 20, &mut out)?;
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
OutRange r = core.uniosc(0, series.length - 1, series, 20, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Uniosc(0, series.Length - 1, series, 20, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { uniosc } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = uniosc(series, { timePeriod: 20 });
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
r, err := core.UNIOSC(0, len(series)-1, series, 20, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`uniosc.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/uniosc/uniosc.c) · [`uniosc.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/uniosc/uniosc.yaml)

| Native | File |
|--------|------|
| C | [`ta_UNIOSC.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_UNIOSC.c) |
| Rust | [`uniosc.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/uniosc.rs) |
| Java | [`Core_UNIOSC.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_UNIOSC.java) |
| C# | [`Core_UNIOSC.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_UNIOSC.cs) |
| TypeScript | [`uniosc.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/uniosc.ts) · [`shared/uniosc.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/uniosc.ts) · [`batch/uniosc.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/uniosc.ts) · [`stream/uniosc.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/uniosc.ts) |
| Go | [`uniosc.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/uniosc.go) |

Python: `talib.UNIOSC`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/momentum_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Universal Oscillator, Ehlers Universal Oscillator

## See Also

[SSF](/functions/ssf.md) · [FISHER](/functions/fisher.md) · [CG](/functions/cg.md) · [LRSI](/functions/lrsi.md)

## References

* Ehlers, John F. "Whiter Is Brighter." *Technical Analysis of Stocks & Commodities* V.33:1 (January 2015).
* [Traders' Tips, January 2015](https://traders.com/Documentation/FEEDbk_docs/2015/01/TradersTips.html), with Ehlers' code.
