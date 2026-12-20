---
url: 'https://ta-lib.org/functions/swma.md'
description: >-
  Symmetrically Weighted Moving Average: a fixed four-bar smoother that weights
  the two middle bars twice as much as the two outer ones. It has no period.
---
# Symmetrically Weighted Moving Average (SWMA)

## Summary

Symmetrically Weighted Moving Average: a fixed four-bar smoother that weights the two middle bars twice as much as the two outer ones. It has no period.

John Ehlers uses it as a pre-smoother inside his oscillators rather than as a trend line of its own: it removes the two-bar and three-bar cycles completely, the fastest noise in a series, for only one and a half bars of lag. Apply it to the series an indicator is built from, or to the indicator's own output to draw a signal line. Smoothing a numerator and a denominator with it delays both equally, so their ratio stays aligned.

His Relative Vigor Index smooths close minus open and high minus low with it before summing each, then smooths the index again for the signal line.

## Chart

<ta-chart src="/functions/swma.svg" ratio="720:274" label="SWMA over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line, with outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/swma.csv) · [Chart (SVG)](/functions/swma.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line`

:::

## Formula

SWMA\[t] = ( x\[t-3] + 2 x\[t-2] + 2 x\[t-1] + x\[t] ) / 6

The first output is at bar 3.

## Notes

* The weights are those of `TRIMA` at a period of 4, so the two agree to rounding.
* This is TradingView's `ta.swma`.

## Inputs

* `inReal` — Data to smooth

## Outputs

* `outReal` — Smoothed series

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
TA_SWMA( 0, n - 1, series, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.swma(0, series.len() - 1, &series, &mut out)?;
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
OutRange r = core.swma(0, series.length - 1, series, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Swma(0, series.Length - 1, series, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { swma } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = swma(series);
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
r, err := core.SWMA(0, len(series)-1, series, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`swma.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/swma/swma.c) · [`swma.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/swma/swma.yaml)

| Native | File |
|--------|------|
| C | [`ta_SWMA.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_SWMA.c) |
| Rust | [`swma.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/swma.rs) |
| Java | [`Core_SWMA.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_SWMA.java) |
| C# | [`Core_SWMA.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_SWMA.cs) |
| TypeScript | [`swma.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/swma.ts) · [`shared/swma.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/swma.ts) · [`batch/swma.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/swma.ts) · [`stream/swma.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/swma.ts) |
| Go | [`swma.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/swma.go) |

Python: `talib.SWMA`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/overlap_studies.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Symmetrically Weighted Moving Average · 4-bar Symmetric FIR Filter

## See Also

[TRIMA](/functions/trima.md) · [WMA](/functions/wma.md) · [SMA](/functions/sma.md)

## References

* John F. Ehlers, "RSI Smoothing", MESA Software, 2001. Gives the weights \[1 2 2 1]/6, their suppression of the two-bar and three-bar cycles, and the 1.5-bar lag.
* John F. Ehlers, "Relative Vigor Index", Technical Analysis of Stocks & Commodities, volume 20 number 1, January 2002.
