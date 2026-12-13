/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

namespace TALib;

/// <summary>Identifies one configurable candlestick threshold. The values
/// index <c>Core</c>'s candle-settings table, matching the C library's
/// <c>TA_CandleSettingType</c>.</summary>
public enum CandleSettingType
{
    /// <summary>A long candle body.</summary>
    BodyLong = 0,
    /// <summary>A very long candle body.</summary>
    BodyVeryLong = 1,
    /// <summary>A short candle body.</summary>
    BodyShort = 2,
    /// <summary>A doji body (near-zero).</summary>
    BodyDoji = 3,
    /// <summary>A long shadow.</summary>
    ShadowLong = 4,
    /// <summary>A very long shadow.</summary>
    ShadowVeryLong = 5,
    /// <summary>A short shadow.</summary>
    ShadowShort = 6,
    /// <summary>A very short shadow (near-zero).</summary>
    ShadowVeryShort = 7,
    /// <summary>Two prices are "near" each other.</summary>
    Near = 8,
    /// <summary>Two prices are "far" from each other.</summary>
    Far = 9,
    /// <summary>Two prices are "equal" (within tolerance).</summary>
    Equal = 10,
    /// <summary>Selects every setting. Pinned at 11, and not a count: a
    /// setting added later takes 12.</summary>
    AllCandleSettings = 11,
}
