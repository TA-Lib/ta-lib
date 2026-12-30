---
url: 'https://ta-lib.org/functions/sinwma.md'
description: >-
  Sine Weighted Moving Average gives the middle of the last N bars more weight
  than either end. The weights follow half a sine wave.
---
# Sine Weighted Moving Average (SINWMA)

## Summary

Sine Weighted Moving Average gives the middle of the last N bars more weight than either end. The weights follow half a sine wave. Both endpoints have positive weight, and the centre of the window lags the newest bar by (N-1)/2 bars.

## Chart

<ta-chart src="/functions/sinwma.svg" ratio="720:274" label="SINWMA over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line, with outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/sinwma.csv) · [Chart (SVG)](/functions/sinwma.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line`

:::

## Formula

N = optInTimePeriod

w\[k] = sin(k \* pi / (N+1)), k = 1 .. N, with k = 1 the oldest bar

W = sum of w\[k] over the window

SINWMA\[t] = sum over k = 1 .. N of (w\[k] / W) \* x\[t-N+k]

The first output is at bar N-1.

## Notes

* At period 1 the output copies the input. At period 2 it agrees with the two-bar simple moving average up to rounding.
* When every price in the window is the same, the output is that price exactly.
* Some charting tools call this average SWMA. In TA-Lib, SWMA uses the fixed four-bar weights 1, 2, 2, 1.

## Inputs

* `inReal` — Data on which to compute the average

## Outputs

* `outReal` — Sine Weighted Moving Average line

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 14 | 1–100000 | Number of bars in the window |

## Properties

**Numerical Stability:** [Start-Independent](/functions/stability.md#start-independent)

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
TA_SINWMA( 0, n - 1, series, 14, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.sinwma(0, series.len() - 1, &series, 14, &mut out)?;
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
OutRange r = core.sinwma(0, series.length - 1, series, 14, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Sinwma(0, series.Length - 1, series, 14, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { sinwma } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = sinwma(series, { timePeriod: 14 });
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
r, err := core.SINWMA(0, len(series)-1, series, 14, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`sinwma.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/sinwma/sinwma.c) · [`sinwma.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/sinwma/sinwma.yaml)

| Native | File |
|--------|------|
| C | [`ta_SINWMA.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_SINWMA.c) |
| Rust | [`sinwma.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/sinwma.rs) |
| Java | [`Core_SINWMA.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_SINWMA.java) |
| C# | [`Core_SINWMA.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_SINWMA.cs) |
| TypeScript | [`sinwma.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/sinwma.ts) · [`shared/sinwma.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/sinwma.ts) · [`batch/sinwma.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/sinwma.ts) · [`stream/sinwma.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/sinwma.ts) |
| Go | [`sinwma.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/sinwma.go) |

Python: `talib.SINWMA`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/overlap_studies.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Sine Weighted Moving Average, SineWMA, Sine Wave Weighted Moving Average

## See Also

[SWMA](/functions/swma.md) · [SMA](/functions/sma.md) · [TRIMA](/functions/trima.md) · [ALMA](/functions/alma.md)

## References

* pandas-ta-classic 0.9.0, `pandas_ta_classic/overlap/sinwma.py`, sine weights normalized before the dot product.
