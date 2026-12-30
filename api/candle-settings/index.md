---
url: 'https://ta-lib.org/api/candle-settings/index.md'
description: >-
  Tune the thresholds the CDL* pattern functions judge candles against: body
  length, shadows, near-equal candles. Defaults, and how to set them in C, Rust,
  Java, C#, TypeScript and Go.
---
# Candlestick Settings

The candlestick pattern functions (the `CDL*` family) judge each candle (is its body "long", its shadow "short", two candles "near") relative to a set of tunable thresholds. These settings control those judgements. Each pattern reads only some of them, listed under Properties on its [function page](/functions/) and by the [Abstract API](/spec/abstract/#flags-candle).

## API

A candle characteristic is measured against an average of a chosen range over the
previous `avgPeriod` bars, scaled by `factor`. For each setting type:

* **range type** (what to measure): the real body (open-to-close), the high-to-low
  range, or the mean of the upper and lower shadows.
* **`avgPeriod`**: how many prior bars to average (`0` means "use only the current
  candle", no averaging).
* **`factor`**: the multiplier applied to that average to form the threshold: finite and not negative.

::: code-tabs#lang

@tab C

```c
TA_RetCode TA_SetCandleSettings( TA_CandleSettingType settingType,
                                 TA_RangeType         rangeType,
                                 int                  avgPeriod,
                                 double               factor );

TA_RetCode TA_RestoreCandleDefaultSettings( TA_CandleSettingType settingType );

/* Treat a "long body" as 1.2x the average real body of the last 10 candles: */
TA_SetCandleSettings( TA_BodyLong, TA_RangeType_RealBody, 10, 1.2 );

/* ...later, restore the default for that one setting: */
TA_RestoreCandleDefaultSettings( TA_BodyLong );
```

@tab Rust

```rust
use ta_lib::{CandleSetting, CandleSettingType, Core, RangeType};

// Treat a "long body" as 1.2x the average real body of the last 10 candles:
let core = Core::builder()
    .candle_setting(
        CandleSettingType::BodyLong,
        CandleSetting { range_type: RangeType::RealBody, avg_period: 10, factor: 1.2 },
    )
    .build()?;
```

@tab Java

```java
import io.github.talib.CandleSettingType;
import io.github.talib.Core;
import io.github.talib.RangeType;

// Treat a "long body" as 1.2x the average real body of the last 10 candles:
Core core = Core.builder()
    .candleSetting(CandleSettingType.BODY_LONG, RangeType.REAL_BODY, 10, 1.2)
    .build();

// ...later, restore the default for that one setting:
Core restored = core.toBuilder()
    .restoreCandleDefault(CandleSettingType.BODY_LONG)
    .build();
```

@tab C#

```csharp
using TALib;

// Treat a "long body" as 1.2x the average real body of the last 10 candles:
Core core = Core.Builder()
    .CandleSetting(CandleSettingType.BodyLong, RangeType.RealBody, 10, 1.2)
    .Build();

// ...restore one setting, or every one with AllCandleSettings:
Core restored = core.ToBuilder()
    .RestoreCandleDefault(CandleSettingType.BodyLong)
    .Build();
```

@tab TypeScript

```ts
import { CandleSettingType, CoreBuilder, RangeType } from 'ta-lib';

// Treat a "long body" as 1.2x the average real body of the last 10 candles:
const core = new CoreBuilder()
  .candleSetting(CandleSettingType.BODY_LONG, RangeType.REAL_BODY, 10, 1.2)
  .build();

// ...restore one setting, or every one with ALL_CANDLE_SETTINGS:
const restored = core.toBuilder()
  .restoreCandleDefault(CandleSettingType.BODY_LONG)
  .build();
```

@tab Go

```go
import talib "ta-lib.github.io/go"

core := talib.NewCore()

// Treat a "long body" as 1.2x the average real body of the last 10 candles:
if err := core.SetCandleSetting(talib.CandleSettingTypeBodyLong, talib.RangeTypeRealBody, 10, 1.2); err != nil {
	log.Fatal(err)
}

// ...restore one setting, or every one with CandleSettingTypeAllCandleSettings:
core.RestoreCandleDefault(talib.CandleSettingTypeBodyLong)
```

:::

In C, the unstable period, the candle settings and the EMA variation are
process-wide. Change them
only while no TA function is running and no stream is open
([specification](/spec/settings-threads/#idle-settings)). In Go, call a `Core`'s
setters only while no other goroutine uses it and no stream opened on it is in use.

## Setting types and defaults

The setting types, with the defaults every binding starts from. C spells them
`TA_BodyLong`; Rust `CandleSettingType::BodyLong`; C# `CandleSettingType.BodyLong`;
Go `talib.CandleSettingTypeBodyLong`; Java and TypeScript take constant case,
`CandleSettingType.BODY_LONG`.

| Setting            | Range type | avgPeriod | factor |
|--------------------|------------|-----------|--------|
| `BodyLong`        | RealBody | 10 | 1.0  |
| `BodyVeryLong`    | RealBody | 10 | 3.0  |
| `BodyShort`       | RealBody | 10 | 1.0  |
| `BodyDoji`        | HighLow  | 10 | 0.1  |
| `ShadowLong`      | RealBody | 0  | 1.0  |
| `ShadowVeryLong`  | RealBody | 0  | 2.0  |
| `ShadowShort`     | Shadows  | 10 | 1.0  |
| `ShadowVeryShort` | HighLow  | 10 | 0.1  |
| `Near`            | HighLow  | 5  | 0.2  |
| `Far`             | HighLow  | 5  | 0.6  |
| `Equal`           | HighLow  | 5  | 0.05 |

`AllCandleSettings` targets every setting at once. It is meaningful only to the
restore call.

## See also

* Core API: [C/C++](/api/), [Rust](/api/rust/), [Java](/api/java/), [C#](/api/csharp/), [TypeScript](/api/typescript/), [Go](/api/go/)
* [Unstable Period](/api/unstable-period/)
* [EMA Variant Settings](/api/ema-variant-settings/)
* The candlestick pattern functions in the [function reference](/functions/) (the `Pattern Recognition` group).
