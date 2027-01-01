---
title: "Directional Movement System (ADX, +DI, -DI) (DMI)"
description: "Wilder's Directional Movement System in one call: +DI and -DI say which way the market moves, ADX says how strong the trend is. +DI above -DI means…"
---

## Summary

Wilder's Directional Movement System in one call: +DI and -DI say which way the market moves, ADX says how strong the trend is.

+DI above -DI means upward movement dominates, and the reverse for downward movement. A crossing of the two lines is read as a change of direction. ADX rises with the strength of a trend in either direction, and readings above 25 are commonly taken as trending.

## Chart

<ta-chart src="/functions/dmi.svg" ratio="720:416" label="DMI over IBM, daily, 1999" alt="Drawn on the price pane over candles; below it, a separate indicator pane showing outPlusDI as a solid line, outMinusDI as a solid line and outADX as a solid line with a dashed rule at 25."></ta-chart>

<div class="ta-chart-links">

[Reference data (CSV)](/functions/dmi.csv) · [Chart (SVG)](/functions/dmi.svg)

</div>

::: details Chart metadata <span class="flag-tip" tabindex="0" role="note" aria-label="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API." data-tip="The chart is drawn automatically from metadata TA-Lib provides. Your app can get the same through the Abstract API.">i</span>

**Inputs**

- `inHigh`: `positive` · `negative` · `zero`
- `inLow`: `positive` · `negative` · `zero`
- `inClose`: `positive` · `negative` · `zero`

**Outputs**

- `outPlusDI`: `line` · `zero` · `positive`
- `outMinusDI`: `line` · `zero` · `positive`
- `outADX`: `line` · `zero` · `positive` · `levels: 25`

:::

## Formula

+DM1 = H − Hprev when it is positive and larger than Lprev − L, else 0  
−DM1 = Lprev − L when it is positive and larger than H − Hprev, else 0  
TR1 = max( H − L, |H − Cprev|, |L − Cprev| )

Each of the three is summed over the first `period` − 1 bars that have a previous bar, then smoothed: X = X − X/period + X1.

+DI = 100 × +DM / TR  
−DI = 100 × −DM / TR  
DX = 100 × |+DI − −DI| / ( +DI + −DI )

The first ADX is the mean of the first `adxPeriod` DX, then ADX = ( prevADX × ( adxPeriod − 1 ) + DX ) / adxPeriod.

## Notes

- Wilder's original integer rounding is not applied.
- The outputs are in the order +DI, -DI, ADX. Some platforms return ADX first.
- With equal periods, and from the first bar of the series, the three lines are the values of `PLUS_DI`, `MINUS_DI` and `ADX`. They share one start, so the earlier bars `PLUS_DI` and `MINUS_DI` can answer are not returned.
- When `startIdx` is further into the series, +DI and -DI start their sums earlier than `PLUS_DI` and `MINUS_DI` do, because ADX needs those bars. The difference fades as the smoothing advances.
- The unstable periods are those of `PLUS_DI`, `MINUS_DI` and `ADX`, and the output starts where the last of the three would.
- While both smoothed directional movements are 0, DX is undefined and ADX keeps its previous value.

## Inputs

- `inHigh` — High price of each bar
- `inLow` — Low price of each bar
- `inClose` — Close price of each bar

## Outputs

- `outPlusDI` — +DI, the strength of upward movement (0-100)
- `outMinusDI` — -DI, the strength of downward movement (0-100)
- `outADX` — ADX, the strength of the trend in either direction (0-100)

## Parameters

| Parameter | Type | Default | Accepted values | Description |
| --- | --- | --- | --- | --- |
| `optInTimePeriod` | integer | 14 | 2–100000 | Wilder smoothing period of +DI and -DI |
| `optInADXPeriod` | integer | 14 | 2–100000 | Wilder smoothing period of the ADX |

## Properties

**Numerical Stability:** [Initial Unstable Period](/functions/stability.md#initial-unstable-period) — Inherited from ADX, MINUS_DI and PLUS_DI, which DMI computes internally; tunable via ADX, MINUS_DI and PLUS_DI's unstable period.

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
double close[252]; /* your data, oldest first */
double plusDi[252], minusDi[252], adx[252];
int outBegIdx, outNBElement;

TA_Initialize();
TA_DMI( 0, n - 1, high, low, close, 14, 14, &outBegIdx, &outNBElement, plusDi, minusDi, adx );
printf( "%d values from bar %d:\n", outNBElement, outBegIdx );
printf( "plusDi = [%.4f, ..., %.4f]\n", plusDi[0], plusDi[outNBElement - 1] );
printf( "minusDi = [%.4f, ..., %.4f]\n", minusDi[0], minusDi[outNBElement - 1] );
printf( "adx = [%.4f, ..., %.4f]\n", adx[0], adx[outNBElement - 1] );
```

@tab Rust

```rust
use ta_lib::Core;

let high = vec![0.0; 252]; // your data, oldest first
let low = vec![0.0; 252]; // your data, oldest first
let close = vec![0.0; 252]; // your data, oldest first
let mut plus_di = vec![0.0; 252];
let mut minus_di = vec![0.0; 252];
let mut adx = vec![0.0; 252];

let core = Core::new();
let range = core.dmi(0, high.len() - 1, &high, &low, &close, 14, 14,
                     &mut plus_di, &mut minus_di, &mut adx)?;
println!("{} values from bar {}:", range.count, range.beg_idx);
println!("plus_di = [{:.4}, ..., {:.4}]", plus_di[0], plus_di[range.count - 1]);
println!("minus_di = [{:.4}, ..., {:.4}]", minus_di[0], minus_di[range.count - 1]);
println!("adx = [{:.4}, ..., {:.4}]", adx[0], adx[range.count - 1]);
```

@tab Java

```java
import io.github.talib.Core;
import io.github.talib.OutRange;
import java.util.Locale;

double[] high = new double[252]; // your data, oldest first
double[] low = new double[252]; // your data, oldest first
double[] close = new double[252]; // your data, oldest first
double[] plusDi = new double[252];
double[] minusDi = new double[252];
double[] adx = new double[252];

Core core = Core.DEFAULT;
OutRange r = core.dmi(0, high.length - 1, high, low, close, 14, 14, plusDi, minusDi, adx);
System.out.printf(Locale.ROOT, "%d values from bar %d:%n", r.count(), r.begIdx());
System.out.printf(Locale.ROOT, "plusDi = [%.4f, ..., %.4f]%n", plusDi[0], plusDi[r.count() - 1]);
System.out.printf(Locale.ROOT, "minusDi = [%.4f, ..., %.4f]%n", minusDi[0], minusDi[r.count() - 1]);
System.out.printf(Locale.ROOT, "adx = [%.4f, ..., %.4f]%n", adx[0], adx[r.count() - 1]);
```

@tab C\#

```csharp
using System;
using TALib;

var high = new double[252]; // your data, oldest first
var low = new double[252]; // your data, oldest first
var close = new double[252]; // your data, oldest first
var plusDi = new double[252];
var minusDi = new double[252];
var adx = new double[252];

var core = Core.Default;
OutRange r = core.Dmi(0, high.Length - 1, high, low, close, 14, 14, plusDi, minusDi, adx);
Console.WriteLine($"{r.Count} values from bar {r.BegIdx}:");
Console.WriteLine(FormattableString.Invariant($"plusDi = [{plusDi[0]:F4}, ..., {plusDi[r.Count - 1]:F4}]"));
Console.WriteLine(FormattableString.Invariant($"minusDi = [{minusDi[0]:F4}, ..., {minusDi[r.Count - 1]:F4}]"));
Console.WriteLine(FormattableString.Invariant($"adx = [{adx[0]:F4}, ..., {adx[r.Count - 1]:F4}]"));
```

@tab TypeScript

```ts
import { dmi } from 'ta-lib';

const high = new Float64Array(252); // your data, oldest first
const low = new Float64Array(252); // your data, oldest first
const close = new Float64Array(252); // your data, oldest first

const {
  begIdx,
  outPlusDi,
  outMinusDi,
  outAdx,
} = dmi({ high, low, close }, { timePeriod: 14, adxPeriod: 14 });
console.log(outPlusDi.length + ' values from bar ' + begIdx + ':');
console.log('outPlusDi = [' + outPlusDi[0]?.toFixed(4) + ', ..., ' + outPlusDi[outPlusDi.length - 1]?.toFixed(4) + ']');
console.log('outMinusDi = [' + outMinusDi[0]?.toFixed(4) + ', ..., ' + outMinusDi[outMinusDi.length - 1]?.toFixed(4) + ']');
console.log('outAdx = [' + outAdx[0]?.toFixed(4) + ', ..., ' + outAdx[outAdx.length - 1]?.toFixed(4) + ']');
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
plusDi := make([]float64, 252)
minusDi := make([]float64, 252)
adx := make([]float64, 252)

core := talib.NewCore()
r, err := core.DMI(0, len(high)-1, high, low, close, 14, 14, plusDi, minusDi, adx)
if err != nil {
	log.Fatal(err)
}
fmt.Printf("%d values from bar %d:\n", r.NBElement, r.BegIdx)
fmt.Printf("plusDi = [%.4f, ..., %.4f]\n", plusDi[0], plusDi[r.NBElement-1])
fmt.Printf("minusDi = [%.4f, ..., %.4f]\n", minusDi[0], minusDi[r.NBElement-1])
fmt.Printf("adx = [%.4f, ..., %.4f]\n", adx[0], adx[r.NBElement-1])
```

:::

## Implementation

Added in 0.8.5.

TA-Lib Definition: [`dmi.c`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/dmi/dmi.c) · [`dmi.yaml`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/input/dmi/dmi.yaml)

| Native | File |
|--------|------|
| C | [`ta_DMI.c`](https://github.com/TA-Lib/ta-lib/blob/main/src/ta_func/ta_DMI.c) |
| Rust | [`dmi.rs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/rust/library/src/ta_func/dmi.rs) |
| Java | [`Core_DMI.java`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/java/fragments/Core_DMI.java) |
| C# | [`Core_DMI.cs`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/csharp/library/src/Core_DMI.cs) |
| TypeScript | [`dmi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/dmi.ts) · [`shared/dmi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/shared/dmi.ts) · [`batch/dmi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/batch/dmi.ts) · [`stream/dmi.ts`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/ts/library/src/func/stream/dmi.ts) |
| Go | [`dmi.go`](https://github.com/TA-Lib/ta-lib/blob/main/ta_codegen/output/go/dmi.go) |

Python: `talib.DMI`, see [ta-lib-python](https://ta-lib.github.io/ta-lib-python/func_groups/momentum_indicators.html).

TA-Lib is also available for R and more using a [wrapper](/install/#wrappers).

## Aliases

Directional Movement System, Directional Movement Indicator, Directional Movement, DMS

## See Also

[ADX](/functions/adx.md) · [PLUS_DI](/functions/plus_di.md) · [MINUS_DI](/functions/minus_di.md) · [DX](/functions/dx.md) · [ADXR](/functions/adxr.md) · [PLUS_DM](/functions/plus_dm.md) · [MINUS_DM](/functions/minus_dm.md) · [TRANGE](/functions/trange.md)

## References

- J. Welles Wilder, *New Concepts in Technical Trading Systems*, Trend Research, 1978 (ISBN 0894590278)
