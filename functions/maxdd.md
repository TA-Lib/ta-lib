---
url: 'https://ta-lib.org/functions/maxdd.md'
description: >-
  The largest percent decline from a running peak to a later value within each
  N-bar window.
---
# Rolling Maximum Drawdown (MAXDD)

## Summary

The largest percent decline from a running peak to a later value within each N-bar window. It reads the worst loss an investor holding through the window would have sat on: 0 while every bar is a new high, and larger as the deepest fall grows; recoveries after the trough do not reduce it. A standard risk statistic of fund and strategy reporting, and the denominator of the Calmar ratio.

## Chart

<ta-chart src="/functions/maxdd.svg" ratio="720:416" label="MAXDD over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line; below it, a separate indicator pane showing outReal as a solid line."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/maxdd.csv) · [Chart (SVG)](/functions/maxdd.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive`

**Outputs**

* `outReal`: `line` · `zero` · `positive`

:::

## Formula

For the N values in the window ending at t, scanned from oldest to newest:

$$
\mathrm{peak}_k = \max(x_{t-N+1}, \ldots, x_k), \qquad \mathrm{MAXDD}_t = 100\max_{k=t-N+1}^{t}\frac{\mathrm{peak}_k-x_k}{\mathrm{peak}_k}
$$

with $N$ = optInTimePeriod.

## Notes

* **The input is assumed positive.** The highest earlier value in the window is the divisor. Where it is exactly 0 the bar counts as no drawdown. A series that reaches or crosses zero, such as an oscillator or a spread, has no meaningful result here: a peak near zero is a small divisor and the output can be very large; no error is returned.
* The peak starts over at the first bar of each window, so the first value needs N bars and a fall from a high before the window does not count.
* A period equal to the series length gives, at the last bar, the whole-sample maximum drawdown other libraries report.
* The result is a percent, from 0 to 100 on positive input: 25 is a fall of a quarter from the peak.

## Inputs

* `inReal` — Input price or equity series

## Outputs

* `outReal` — Largest percent drawdown from the window's running peak

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 14 | 2–10000 | Bars in each window |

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
TA_MAXDD( 0, n - 1, series, 14, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.maxdd(0, series.len() - 1, &series, 14, &mut out)?;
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
OutRange r = core.maxdd(0, series.length - 1, series, 14, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Maxdd(0, series.Length - 1, series, 14, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { maxdd } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = maxdd(series, { timePeriod: 14 });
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
r, err := core.MAXDD(0, len(series)-1, series, 14, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`maxdd.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/maxdd/maxdd.c) · [`maxdd.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/maxdd/maxdd.yaml)

| Native | File |
|--------|------|
| C | [`ta_MAXDD.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_MAXDD.c) |
| Rust | [`maxdd.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/maxdd.rs) |
| Java | [`Core_MAXDD.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_MAXDD.java) |
| C# | [`Core_MAXDD.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_MAXDD.cs) |
| TypeScript | [`maxdd.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/maxdd.ts) · [`shared/maxdd.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/maxdd.ts) · [`batch/maxdd.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/maxdd.ts) · [`stream/maxdd.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/maxdd.ts) |
| Go | [`maxdd.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/maxdd.go) |

Python: `talib.MAXDD`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/volatility_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Maximum Drawdown, Max Drawdown, MDD, Rolling Maximum Drawdown

## See Also

[ULCER](/functions/ulcer.md) · [MAX](/functions/max.md) · [STDDEV](/functions/stddev.md)

## References

* Malik Magdon-Ismail and Amir F. Atiya, "Maximum drawdown", *Risk* 17(10), October 2004, pp. 99–102.
* Lisa R. Goldberg and Ola Mahmoud, [Drawdown: From Practice to Theory and Back Again](https://arxiv.org/abs/1404.7493), *Mathematics and Financial Economics*, 2016.
