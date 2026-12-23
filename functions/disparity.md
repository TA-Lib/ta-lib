---
url: 'https://ta-lib.org/functions/disparity.md'
description: >-
  Disparity Index: how far the input stands from its moving average, in percent
  of that average. 0 on the average, +12 when the input is 12% above it and…
---
# Disparity Index (DISPARITY)

## Summary

Disparity Index: how far the input stands from its moving average, in percent of that average. 0 on the average, +12 when the input is 12% above it and -25 when it is 25% below. A large reading marks a price stretched from its recent mean; a cross of 0 is a cross of the average.

## Chart

<ta-chart src="/functions/disparity.svg" ratio="720:416" label="DISPARITY over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line; below it, a separate indicator pane with a zero line showing outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/disparity.csv) · [Chart (SVG)](/functions/disparity.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive`

**Outputs**

* `outReal`: `line` · `zero` · `positive` · `negative`

:::

## Formula

$$
\text{DISPARITY}_t = \frac{X_t - \operatorname{MA}(X, n, \text{matype})_t}{\operatorname{MA}(X, n, \text{matype})_t} \times 100
$$

where $X$ is the input series, $n$ the period and $\text{matype}$ the moving-average type; 0 where the moving average is 0.

## Notes

* **The input is assumed positive.** The moving average is the divisor. Near zero the divisor is small and the output very large; no error is returned. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here.
* With SMA, WMA, TRIMA or HMA, 0 once the last lookback + 1 bars are all exactly zero (N bars for all but HMA). Any other type gives 0 only where its average is exactly 0; until then a zero input gives -100.
* An average that overshoots the input (DEMA, TEMA, T3, HMA, ZLEMA) can turn negative after a sharp drop in a positive series, which flips the sign of the output.
* `TA_MAType_MAMA` ignores the period.

## Inputs

* `inReal` — Input data series

## Outputs

* `outReal` — Distance of the input from its moving average, in percent of the average

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 20 | 2–10000 | Period of the moving average |
| `optInMAType` | MAType | SMA (0) | any MAType | Moving-average type |

*`MAType` values: 0 SMA · 1 EMA · 2 WMA · 3 DEMA · 4 TEMA · 5 TRIMA · 6 KAMA · 7 MAMA · 8 T3 · 9 HMA · 10 DISABLED · 11 DEFAULT · 12 ZLEMA · 13 RMA · 14 VIDYA · 15 ALMA · 16 SSF · 17 USF*

## Properties

**Numerical Stability:** [Depends on MA Type](/functions/stability.md#depends-on-ma-type) — This function's default, SMA, is start-independent.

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
TA_DISPARITY( 0, n - 1, series, 20, TA_MAType_SMA, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::{Core, MAType};

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.disparity(0, series.len() - 1, &series, 20, MAType::SMA, &mut out)?;
println!("{} values from bar {}: [{:.4}, ..., {:.4}]", range.count, range.beg_idx, out[0], out[range.count - 1]);
```

@tab Java

```java
import io.github.talib.Core;
import io.github.talib.MAType;
import io.github.talib.OutRange;
import java.util.Locale;

double[] series = new double[252]; // your data, oldest first
double[] out = new double[252];

Core core = Core.DEFAULT;
OutRange r = core.disparity(0, series.length - 1, series, 20, MAType.SMA, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Disparity(0, series.Length - 1, series, 20, MAType.SMA, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { MAType, disparity } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = disparity(series, {
  timePeriod: 20,
  maType: MAType.SMA,
});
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
r, err := core.DISPARITY(0, len(series)-1, series, 20, talib.MATypeSMA, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`disparity.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/disparity/disparity.c) · [`disparity.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/disparity/disparity.yaml)

| Native | File |
|--------|------|
| C | [`ta_DISPARITY.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_DISPARITY.c) |
| Rust | [`disparity.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/disparity.rs) |
| Java | [`Core_DISPARITY.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_DISPARITY.java) |
| C# | [`Core_DISPARITY.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_DISPARITY.cs) |
| TypeScript | [`disparity.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/disparity.ts) · [`shared/disparity.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/disparity.ts) · [`batch/disparity.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/disparity.ts) · [`stream/disparity.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/disparity.ts) |
| Go | [`disparity.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/disparity.go) |

Python: `talib.DISPARITY`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/momentum_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Disparity Ratio, Kairi Relative Index, KRI, Bias, Distance From Moving Average, Moving Average Gap Ratio

## See Also

[PPO](/functions/ppo.md) · [MAENV](/functions/maenv.md) · [ROCP](/functions/rocp.md)

## References

* Steve Nison, *Beyond Candlesticks*, Wiley, 1994, ISBN 0-471-00720-X, ch. 5, pp. 157-166.
* [Distance From Moving Average — StockCharts ChartSchool](https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays/technical-indicators/distance-from-moving-average)
