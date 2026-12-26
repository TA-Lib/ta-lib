---
url: 'https://ta-lib.org/functions/cvi.md'
description: >-
  Chaikin's Volatility: Marc Chaikin's reading of how fast a market's daily
  trading range is widening or narrowing.
---
# Chaikin's Volatility (CVI)

## Summary

Chaikin's Volatility: Marc Chaikin's reading of how fast a market's daily trading range is widening or narrowing. The high-low spread is smoothed by an exponential moving average, and the indicator reports the percent that average has changed over a lookback of its own.

Read it as a rate of expansion. Positive means the smoothed range is wider than it was; negative means it has contracted. Chaikin's own interpretation is contrarian on the fast side: a range that widens sharply over a short span is typical of the panic near a market bottom, while a range that narrows steadily over a long span is typical of a market topping out. It measures range, not direction, so it says nothing about which way price is heading.

## Chart

<ta-chart src="/functions/cvi.svg" ratio="720:416" label="CVI over IBM, daily, 1999" alt="Drawn on the price pane over candles; below it, a separate indicator pane with a zero line showing outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/cvi.csv) · [Chart (SVG)](/functions/cvi.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inHigh`: `positive` · `negative` · `zero`
* `inLow`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line` · `zero` · `positive` · `negative`

:::

## Formula

HL = high - low

E = EMA( HL, optInTimePeriod )

CVI = 100 \* ( E - E\[optInROCPeriod bars ago] ) / E\[optInROCPeriod bars ago]

The inner average is the standard TA-Lib EMA: smoothing factor 2 / (optInTimePeriod + 1), seeded with the simple average of the first optInTimePeriod spreads.

## Notes

* The averaging length and the rate-of-change length are independent, as in Achelis's relay of the author ("an exponential moving average of the difference between the daily high and low prices ... then the percent that this moving average has changed over a specified time period") and in the MathWorks `chaikvolat` signature. Implementations that expose a single length are the special case where both are set to the same value.
* Some vendors default the rate-of-change length to 12 rather than to Achelis's recommendation, which is the same for both lengths.
* When every bar so far is exactly flat, high equal to low, the lagged average is zero and CVI reports 0. After any movement, a flat stretch only makes the average decay, and CVI holds a constant negative value. Tulip Indicators and pandas-ta-classic leave the division unguarded and emit NaN; trading-signals returns 0, as here.
* Implementations disagree on how the inner EMA is seeded. TA-Lib uses its own EMA convention, the simple average of the first `optInTimePeriod` spreads, where Tulip Indicators and trading-signals seed from a single raw spread and converge to these values only after many bars. Under the [EMA variation](/spec/settings-threads/#ema-variation) `FIRST_BAR_SEED`, TA-Lib seeds it with the first spread instead.
* CVI inherits EMA's unstable period rather than owning one: `TA_SetUnstablePeriod(TA_FUNC_UNST_EMA, ...)` moves CVI's first output too.

## Inputs

* `inHigh` — High price
* `inLow` — Low price

## Outputs

* `outReal` — Percent change of the smoothed high-low spread

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 10 | 2–100000 | Number of bars in the exponential average of the high-low spread |
| `optInROCPeriod` | integer | 10 | 1–100000 | How many bars back the percent change reaches |

## Properties

**Numerical Stability:** [Initial Unstable Period](/functions/stability.md#initial-unstable-period) — Inherited from EMA, which CVI computes internally; tunable via EMA's unstable period.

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
double high[252]; /* your data, oldest first */
double low[252]; /* your data, oldest first */
double out[252];
int outBegIdx, outNBElement;

TA_Initialize();
TA_CVI( 0, n - 1, high, low, 10, 10, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let high = vec![0.0; 252]; // your data, oldest first
let low = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.cvi(0, high.len() - 1, &high, &low, 10, 10, &mut out)?;
println!("{} values from bar {}: [{:.4}, ..., {:.4}]", range.count, range.beg_idx, out[0], out[range.count - 1]);
```

@tab Java

```java
import io.github.talib.Core;
import io.github.talib.OutRange;
import java.util.Locale;

double[] high = new double[252]; // your data, oldest first
double[] low = new double[252]; // your data, oldest first
double[] out = new double[252];

Core core = Core.DEFAULT;
OutRange r = core.cvi(0, high.length - 1, high, low, 10, 10, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var high = new double[252]; // your data, oldest first
var low = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Cvi(0, high.Length - 1, high, low, 10, 10, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { cvi } from 'ta-lib';

const high = new Float64Array(252); // your data, oldest first
const low = new Float64Array(252); // your data, oldest first

const { begIdx, values } = cvi({ high, low }, {
  timePeriod: 10,
  rocPeriod: 10,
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

high := make([]float64, 252) // your data, oldest first
low := make([]float64, 252) // your data, oldest first
out := make([]float64, 252)

core := talib.NewCore()
r, err := core.CVI(0, len(high)-1, high, low, 10, 10, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.1.

TA-Lib Definition: [`cvi.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/cvi/cvi.c) · [`cvi.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/cvi/cvi.yaml)

| Native | File |
|--------|------|
| C | [`ta_CVI.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_CVI.c) |
| Rust | [`cvi.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/cvi.rs) |
| Java | [`Core_CVI.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_CVI.java) |
| C# | [`Core_CVI.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_CVI.cs) |
| TypeScript | [`cvi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/cvi.ts) · [`shared/cvi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/cvi.ts) · [`batch/cvi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/cvi.ts) · [`stream/cvi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/cvi.ts) |
| Go | [`cvi.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/cvi.go) |

Python: `talib.CVI`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/volatility_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Chaikin Volatility, Chaikin's Volatility, CHV

## See Also

[ATR](/functions/atr.md) · [NATR](/functions/natr.md) · [TRANGE](/functions/trange.md) · [EMA](/functions/ema.md) · [ROCP](/functions/rocp.md)

## References

* Steven B. Achelis, *Technical Analysis from A to Z*, McGraw-Hill, 2nd ed. (pp. 304-305) — Chaikin's description, relayed verbatim
* [MetaStock TAAZ: Volatility, Chaikin's](https://www.metastock.com/customer/resources/taaz/?p=120)
* [MathWorks Financial Toolbox: chaikvolat](https://www.mathworks.com/help/finance/chaikvolat.html) — independent corroboration of the two-length form
* [Tulip Indicators, cvi](https://tulipindicators.org/cvi) — an independent implementation, differing in its seeding and in collapsing the two lengths into one
