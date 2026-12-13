/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

namespace TALib;

/// <summary>How a candlestick setting measures a candle's size.</summary>
/// <remarks>The values match the C library's <c>TA_RangeType</c> and index the
/// generated candle-pattern comparisons.</remarks>
public enum RangeType
{
    /// <summary>The candle body: <c>|close - open|</c>.</summary>
    RealBody = 0,
    /// <summary>The full bar: <c>high - low</c>.</summary>
    HighLow = 1,
    /// <summary>The shadows: <c>(high - low) - |close - open|</c>.</summary>
    Shadows = 2,
}
