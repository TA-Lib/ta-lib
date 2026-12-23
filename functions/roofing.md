---
url: 'https://ta-lib.org/functions/roofing.md'
description: >-
  John Ehlers' Roofing Filter: a two-pole high-pass followed by a SuperSmoother,
  which keeps the cycles between two periods.
---
# Ehlers Roofing Filter (ROOFING)

## Summary

John Ehlers' Roofing Filter: a two-pole high-pass followed by a SuperSmoother, which keeps the cycles between two periods. The trend and the bar-to-bar noise are both removed.

Read it as an oscillator around zero, not as price. A flat market answers 0 and a steady trend settles at 0, so what is left is the swing. Ehlers uses it as the first stage of his later oscillators.

Keep the high-pass period above the low-pass one: at equal periods at most half of a cycle's amplitude comes through, and less as the high-pass period falls further.

## Chart

<ta-chart src="/functions/roofing.svg" ratio="720:416" label="ROOFING over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line; below it, a separate indicator pane with a zero line showing outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/roofing.csv) · [Chart (SVG)](/functions/roofing.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line` · `zero` · `positive` · `negative`

:::

## Formula

```
HP = optInHPPeriod
LP = optInLPPeriod

t      = 0.707 * 2 * pi / HP
alpha1 = (cos(t) + sin(t) - 1) / cos(t)

hp[i] = (1 - alpha1 / 2)^2 * (x[i] - 2 * x[i-1] + x[i-2])
        + 2 * (1 - alpha1) * hp[i-1] - (1 - alpha1)^2 * hp[i-2]

a1 = exp(-1.414 * 3.14159 / LP)
c2 = 2 * a1 * cos(1.414 * pi / LP)
c3 = -a1^2
c1 = 1 - c2 - c3

y[i] = c1 * (hp[i] + hp[i-1]) / 2 + c2 * y[i-1] + c3 * y[i-2]
```

The constants are Ehlers' own, and he takes the angles in degrees. Both stages start in the steady state of a constant input equal to the first bar. The first output is at bar `max(LP - 1, 3)`.

## Notes

* This is the filter of 2013. Ehlers' later listings replace the high-pass with a two-pole Butterworth one of the same period, a different curve.
* The one-pole roofing filter is `TA_SSF` over `TA_SWAK_HP`, apart from the first bars.
* Implementations with an exact `sqrt(2)` and `pi` in place of Ehlers' constants differ from this function in about the fourth significant digit.

## Inputs

* `inReal` — The series to filter; Ehlers uses the close

## Outputs

* `outReal` — The band between the two periods, centred on zero

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInLPPeriod` | integer | 10 | 2–10000 | SuperSmoother critical period; shorter cycles are removed |
| `optInHPPeriod` | integer | 48 | 3–10000 | High-pass critical period; longer cycles are removed |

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
TA_ROOFING( 0, n - 1, series, 10, 48, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.roofing(0, series.len() - 1, &series, 10, 48, &mut out)?;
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
OutRange r = core.roofing(0, series.length - 1, series, 10, 48, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Roofing(0, series.Length - 1, series, 10, 48, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { roofing } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = roofing(series, { lpPeriod: 10, hpPeriod: 48 });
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
r, err := core.ROOFING(0, len(series)-1, series, 10, 48, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`roofing.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/roofing/roofing.c) · [`roofing.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/roofing/roofing.yaml)

| Native | File |
|--------|------|
| C | [`ta_ROOFING.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_ROOFING.c) |
| Rust | [`roofing.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/roofing.rs) |
| Java | [`Core_ROOFING.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_ROOFING.java) |
| C# | [`Core_ROOFING.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_ROOFING.cs) |
| TypeScript | [`roofing.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/roofing.ts) · [`shared/roofing.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/roofing.ts) · [`batch/roofing.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/roofing.ts) · [`stream/roofing.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/roofing.ts) |
| Go | [`roofing.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/roofing.go) |

Python: `talib.ROOFING`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/cycle_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Roofing Filter, Ehlers Roofing Filter

## See Also

[SSF](/functions/ssf.md) · [SWAK_2PHP](/functions/swak_2php.md) · [SWAK_HP](/functions/swak_hp.md) · [SWAK_BP](/functions/swak_bp.md)

## References

* Ehlers, John F. [Predictive Indicators for Effective Trading Strategies](https://www.mesasoftware.com/papers/PredictiveIndicators.pdf), Code Listing 2.
* Ehlers, John F. *Cycle Analytics for Traders*, Wiley (2013), chapter 7, Code Listing 7-3.
