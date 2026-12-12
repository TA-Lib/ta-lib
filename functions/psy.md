---
url: 'https://ta-lib.org/functions/psy.md'
description: >-
  Psychological Line (PSY) measures the percentage of bars in a trailing window
  that closed strictly higher than the previous bar.
---
# Psychological Line (PSY)

## Summary

Psychological Line (PSY) measures the percentage of bars in a trailing window that closed strictly higher than the previous bar. Bounded in \[0, 100], it tracks short-term buying sentiment: readings above 75 are commonly treated as overbought and readings below 25 as oversold.

## Chart

<ta-chart src="/functions/psy.svg" ratio="720:416" label="PSY over IBM, daily, 1999" alt="Drawn on the price pane over the close as a line; below it, a separate indicator pane showing outReal as a solid line with dashed rules at 25 and 75."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/psy.csv) · [Chart (SVG)](/functions/psy.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

* `inReal`: `positive` · `negative` · `zero`

**Outputs**

* `outReal`: `line` · `zero` · `positive` · `levels: 25, 75`

:::

## Formula

$$
\mathrm{PSY}_t = \frac{100}{N} \sum_{i=t-N+1}^{t} \mathbf{1}\!\left[x_i > x_{i-1}\right]
$$

with $N$ = `optInTimePeriod`.

## Notes

* A flat bar (`x[i] == x[i-1]`) is not counted as an up bar.
* Because each comparison uses the previous bar, the first output requires `optInTimePeriod + 1` input values.

## Inputs

* `inReal` — Source price series

## Outputs

* `outReal` — Psychological Line value in \[0, 100]

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 12 | 1–100000 | Number of trailing bar-to-bar changes counted |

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
TA_PSY( 0, n - 1, series, 12, &outBegIdx, &outNBElement, out );
printf( "%d values from bar %d: [%.4f, ..., %.4f]\n", outNBElement, outBegIdx, out[0], out[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let series = vec![0.0; 252]; // your data, oldest first
let mut out = vec![0.0; 252];

let core = Core::new();
let range = core.psy(0, series.len() - 1, &series, 12, &mut out)?;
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
OutRange r = core.psy(0, series.length - 1, series, 12, out);
System.out.printf(Locale.ROOT, "%d values from bar %d: [%.4f, ..., %.4f]%n", r.count(), r.begIdx(), out[0], out[r.count() - 1]);
```

@tab C#

```csharp
using System;
using TALib;

var series = new double[252]; // your data, oldest first
var outReal = new double[252];

var core = Core.Default;
OutRange r = core.Psy(0, series.Length - 1, series, 12, outReal);
Console.WriteLine(FormattableString.Invariant($"{r.Count} values from bar {r.BegIdx}: [{outReal[0]:F4}, ..., {outReal[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { psy } from 'ta-lib';

const series = new Float64Array(252); // your data, oldest first

const { begIdx, values } = psy(series, { timePeriod: 12 });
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
r, err := core.PSY(0, len(series)-1, series, 12, out)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d: [%.4f, ..., %.4f]\n", r.NBElement, r.BegIdx, out[0], out[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.4.

TA-Lib Definition: [`psy.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/psy/psy.c) · [`psy.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/psy/psy.yaml)

| Native | File |
|--------|------|
| C | [`ta_PSY.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_PSY.c) |
| Rust | [`psy.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/psy.rs) |
| Java | [`Core_PSY.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_PSY.java) |
| C# | [`Core_PSY.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_PSY.cs) |
| TypeScript | [`psy.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/psy.ts) · [`shared/psy.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/psy.ts) · [`batch/psy.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/psy.ts) · [`stream/psy.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/psy.ts) |
| Go | [`psy.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/psy.go) |

Python: `talib.PSY`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/momentum_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Psychological Line, PSL

## See Also

[CMOU](/functions/cmou.md) · [RSI](/functions/rsi.md) · [MOM](/functions/mom.md)

## References

* [サイコロジカルライン (Japanese Wikipedia)](https://ja.wikipedia.org/wiki/%E3%82%B5%E3%82%A4%E3%82%B3%E3%83%AD%E3%82%B8%E3%82%AB%E3%83%AB%E3%83%A9%E3%82%A4%E3%83%B3)
* [サイコロジカルライン (sevendata.co.jp)](https://www.sevendata.co.jp/shihyou/technical/psycho.html)
