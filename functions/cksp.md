---
url: 'https://ta-lib.org/functions/cksp.md'
description: Chande and Kroll's two-line volatility stop.
---
# Chande Kroll Stop (CKSP)

## Summary

Chande and Kroll's two-line volatility stop. The highest high is offset down, and the lowest low up, by a multiple of the Average True Range, and each line then takes the extreme of its own recent values, so it moves only when a new extreme enters the stop window or an old one leaves it. Price above both lines reads as an uptrend and price below both as a downtrend.

## Chart

<ta-chart src="/functions/cksp.svg" ratio="720:274" label="CKSP over IBM, daily, 1999" alt="Drawn on the price pane over candles, with outHighStop as a solid line and outLowStop as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/cksp.csv) · [Chart (SVG)](/functions/cksp.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inHigh`: `positive` · `negative` · `zero`
* `inLow`: `positive` · `negative` · `zero`
* `inClose`: `positive` · `negative` · `zero`

**Outputs**

* `outHighStop`: `line`
* `outLowStop`: `line`

:::

## Formula

FirstHighStop = MAX(High, TimePeriod) - Multiplier \* ATR(TimePeriod)
FirstLowStop = MIN(Low, TimePeriod) + Multiplier \* ATR(TimePeriod)

HighStop = MAX(FirstHighStop, StopPeriod)
LowStop = MIN(FirstLowStop, StopPeriod)

## Notes

* The two lines are named for how they are built, not for the position they protect, because published implementations give "long stop" and "short stop" to opposite lines. `outHighStop` is the line most platforms plot as the short stop, `outLowStop` the one they plot as the long stop.
* Neither line is always above the other: a large multiplier pushes the high line below the low one.
* The Average True Range is this library's, whose first value is the average of the first full period of true ranges that have a previous close. Platforms that start the true range on the very first bar give slightly different values on early bars; the difference decays as the average warms up.
* The book's own settings are reported as a multiplier of 3 and a stop period of 20; the defaults here are the ones charting platforms ship.
* A stop period of 1 leaves the first stops unchanged, which is the Chandelier Exit on both sides.
* Both lines inherit the Average True Range's warm-up, so a caller who wants them converged sets `TA_FUNC_UNST_ATR`, exactly as when calling that function directly.

## Inputs

* `inHigh` — High price of each bar
* `inLow` — Low price of each bar
* `inClose` — Close price of each bar

## Outputs

* `outHighStop` — Highest of the recent first high stops; usually plotted as the short stop
* `outLowStop` — Lowest of the recent first low stops; usually plotted as the long stop

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 10 | 2–100000 | Window of the highest high and lowest low, and smoothing period of the Average True Range |
| `optInMultiplier` | real | 1 | ≥ 0 | Multiplier applied to the Average True Range to offset the first stops |
| `optInStopPeriod` | integer | 9 | 1–100000 | Window over which each first stop takes its extreme |

## Properties

**Numerical Stability:** [Initial Unstable Period](/functions/stability.md#initial-unstable-period) — Inherited from ATR, which CKSP computes internally; tunable via ATR's unstable period.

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
double high[252]; /* your data, oldest first */
double low[252]; /* your data, oldest first */
double close[252]; /* your data, oldest first */
double highStop[252], lowStop[252];
int outBegIdx, outNBElement;

TA_Initialize();
TA_CKSP( 0, n - 1, high, low, close, 10, 1.0, 9, &outBegIdx, &outNBElement, highStop, lowStop );
printf( "%d values from bar %d:\n", outNBElement, outBegIdx );
printf( "highStop = [%.4f, ..., %.4f]\n", highStop[0], highStop[outNBElement - 1] );
printf( "lowStop = [%.4f, ..., %.4f]\n", lowStop[0], lowStop[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let high = vec![0.0; 252]; // your data, oldest first
let low = vec![0.0; 252]; // your data, oldest first
let close = vec![0.0; 252]; // your data, oldest first
let mut high_stop = vec![0.0; 252];
let mut low_stop = vec![0.0; 252];

let core = Core::new();
let range = core.cksp(0, high.len() - 1, &high, &low, &close, 10, 1.0, 9,
                      &mut high_stop, &mut low_stop)?;
println!("{} values from bar {}:", range.count, range.beg_idx);
println!("high_stop = [{:.4}, ..., {:.4}]", high_stop[0], high_stop[range.count - 1]);
println!("low_stop = [{:.4}, ..., {:.4}]", low_stop[0], low_stop[range.count - 1]);
```

@tab Java

```java
import io.github.talib.Core;
import io.github.talib.OutRange;
import java.util.Locale;

double[] high = new double[252]; // your data, oldest first
double[] low = new double[252]; // your data, oldest first
double[] close = new double[252]; // your data, oldest first
double[] highStop = new double[252];
double[] lowStop = new double[252];

Core core = Core.DEFAULT;
OutRange r = core.cksp(0, high.length - 1, high, low, close, 10, 1.0, 9, highStop, lowStop);
System.out.printf(Locale.ROOT, "%d values from bar %d:%n", r.count(), r.begIdx());
System.out.printf(Locale.ROOT, "highStop = [%.4f, ..., %.4f]%n", highStop[0], highStop[r.count() - 1]);
System.out.printf(Locale.ROOT, "lowStop = [%.4f, ..., %.4f]%n", lowStop[0], lowStop[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var high = new double[252]; // your data, oldest first
var low = new double[252]; // your data, oldest first
var close = new double[252]; // your data, oldest first
var highStop = new double[252];
var lowStop = new double[252];

var core = Core.Default;
OutRange r = core.Cksp(0, high.Length - 1, high, low, close, 10, 1.0, 9, highStop, lowStop);
Console.WriteLine($"{r.Count} values from bar {r.BegIdx}:");
Console.WriteLine(FormattableString.Invariant($"highStop = [{highStop[0]:F4}, ..., {highStop[r.Count - 1]:F4}]"));
Console.WriteLine(FormattableString.Invariant($"lowStop = [{lowStop[0]:F4}, ..., {lowStop[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { cksp } from 'ta-lib';

const high = new Float64Array(252); // your data, oldest first
const low = new Float64Array(252); // your data, oldest first
const close = new Float64Array(252); // your data, oldest first

const { begIdx, outHighStop, outLowStop } = cksp({ high, low, close }, {
  timePeriod: 10,
  multiplier: 1,
  stopPeriod: 9,
});
console.log(outHighStop.length + ' values from bar ' + begIdx + ':');
console.log('outHighStop = [' + outHighStop[0]?.toFixed(4) + ', ..., ' + outHighStop[outHighStop.length - 1]?.toFixed(4) + ']');
console.log('outLowStop = [' + outLowStop[0]?.toFixed(4) + ', ..., ' + outLowStop[outLowStop.length - 1]?.toFixed(4) + ']');
```

@tab Go

```go
import (
	"fmt"
	"log"

	talib "ta-lib.github.io/go"
)

high := make([]float64, 252) // your data, oldest first
low := make([]float64, 252) // your data, oldest first
close := make([]float64, 252) // your data, oldest first
highStop := make([]float64, 252)
lowStop := make([]float64, 252)

core := talib.NewCore()
r, err := core.CKSP(0, len(high)-1, high, low, close, 10, 1, 9, highStop, lowStop)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d:\n", r.NBElement, r.BegIdx)
fmt.Printf("highStop = [%.4f, ..., %.4f]\n", highStop[0], highStop[r.NBElement-1])
fmt.Printf("lowStop = [%.4f, ..., %.4f]\n", lowStop[0], lowStop[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.3.

TA-Lib Definition: [`cksp.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/cksp/cksp.c) · [`cksp.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/cksp/cksp.yaml)

| Native | File |
|--------|------|
| C | [`ta_CKSP.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_CKSP.c) |
| Rust | [`cksp.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/cksp.rs) |
| Java | [`Core_CKSP.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_CKSP.java) |
| C# | [`Core_CKSP.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_CKSP.cs) |
| TypeScript | [`cksp.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/cksp.ts) · [`shared/cksp.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/cksp.ts) · [`batch/cksp.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/cksp.ts) · [`stream/cksp.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/cksp.ts) |
| Go | [`cksp.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/cksp.go) |

Python: `talib.CKSP`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/overlap_studies.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Chande Kroll Stop, CKS, Chande-Kroll Stop

## See Also

[ATR](/functions/atr.md) · [MAX](/functions/max.md) · [MIN](/functions/min.md) · [SUPERTREND](/functions/supertrend.md) · [KC](/functions/kc.md) · [DONCHIAN](/functions/donchian.md)

## References

* Tushar S. Chande and Stanley Kroll, *The New Technical Trader*, John Wiley & Sons, 1994
* [Chande Kroll Stop (TradingView)](https://www.tradingview.com/support/solutions/43000589105-chande-kroll-stop/)
