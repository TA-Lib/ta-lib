---
url: 'https://ta-lib.org/functions/vidya.md'
description: >-
  Variable Index Dynamic Average (Tushar Chande): an EMA whose smoothing factor
  is scaled every bar by the absolute value of the Chande Momentum Oscillator.
---
# Variable Index Dynamic Average (VIDYA)

## Summary

Variable Index Dynamic Average (Tushar Chande): an EMA whose smoothing factor is scaled every bar by the absolute value of the Chande Momentum Oscillator. It follows the price like an EMA in a one-way move and stops moving when up and down moves balance, so it flattens out in consolidations.

## Chart

<ta-chart src="/functions/vidya.svg" ratio="720:274" label="VIDYA over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line, with outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/vidya.csv) · [Chart (SVG)](/functions/vidya.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line`

:::

## Formula

n = optInTimePeriod, m = optInCMOPeriod, alpha = 2 / (n + 1)

CMO\[t] = the unsmoothed Chande Momentum Oscillator over the last m price changes (`CMOU`)

k\[t] = alpha \* |CMO\[t]| / 100

VIDYA\[t] = VIDYA\[t-1] + k\[t] \* (x\[t] - VIDYA\[t-1])

The recursion starts from the first price. Until m price changes are available, the CMO is taken over the changes seen so far. The first output is at bar m.

## Notes

* A period of 1 performs no smoothing: the output is a copy of the input, consistent with `MA(period=1)` for every MAType.
* Chande's 1992 article drives the same step with a ratio of standard deviations; this is his 1995 form, driven by the CMO.
* The CMO is Chande's unsmoothed one. An implementation driven by a Wilder-smoothed CMO (`CMO`) computes a different line that does not converge to this one.
* Being recursive, an output depends on how much history precedes it, and the seed's influence decays more slowly the closer the CMO stays to 0. Implementations that seed differently agree with this one only once that influence has decayed.
* As an `MA` type, the one period is n and the CMO period is (3n + 2) / 4 in integer division, Chande's 12:9 ratio.

## Inputs

* `inReal` — Data on which to compute the average

## Outputs

* `outReal` — Variable Index Dynamic Average line

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 12 | 1–100000 | The EMA length whose alpha the CMO scales |
| `optInCMOPeriod` | integer | 9 | 2–100000 | Number of trailing price changes in the CMO |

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
TA_VIDYA( 0, n - 1, series, 12, 9, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.vidya(0, series.len() - 1, &series, 12, 9, &mut out)?;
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
OutRange r = core.vidya(0, series.length - 1, series, 12, 9, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Vidya(0, series.Length - 1, series, 12, 9, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { vidya } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = vidya(series, { timePeriod: 12, cmoPeriod: 9 });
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
r, err := core.VIDYA(0, len(series)-1, series, 12, 9, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.3.

TA-Lib Definition: [`vidya.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/vidya/vidya.c) · [`vidya.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/vidya/vidya.yaml)

| Native | File |
|--------|------|
| C | [`ta_VIDYA.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_VIDYA.c) |
| Rust | [`vidya.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/vidya.rs) |
| Java | [`Core_VIDYA.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_VIDYA.java) |
| C# | [`Core_VIDYA.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_VIDYA.cs) |
| TypeScript | [`vidya.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/vidya.ts) · [`shared/vidya.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/vidya.ts) · [`batch/vidya.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/vidya.ts) · [`stream/vidya.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/vidya.ts) |
| Go | [`vidya.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/vidya.go) |

Python: `talib.VIDYA`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/overlap_studies.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Variable Index Dynamic Average, VIDyA, Chande's Variable Index Dynamic Average

## See Also

[CMOU](/functions/cmou.md) · [EMA](/functions/ema.md) · [KAMA](/functions/kama.md) · [MA](/functions/ma.md)

## References

* Tushar S. Chande, "Adapting Moving Averages To Market Volatility", *Technical Analysis of Stocks & Commodities* V.10:3 (March 1992). The adaptive EMA and its volatility index.
* Tushar S. Chande, "Identifying Powerful Breakouts Early", *Technical Analysis of Stocks & Commodities* V.13:10 (October 1995). The CMO as the volatility index, with the 12 and 9 periods.
