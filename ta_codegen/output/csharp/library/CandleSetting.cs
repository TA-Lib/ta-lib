/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

using System.Globalization;

namespace TALib;

/// <summary>One candlestick threshold: how a candle dimension is measured
/// (<see cref="RangeType"/>), over how many bars it is averaged, and the
/// factor a comparison is scaled by.</summary>
public sealed class CandleSetting
{
    internal readonly RangeType _rangeType;
    internal readonly int _avgPeriod;
    internal readonly double _factor;

    /* Read accessors, matching Java's. The fields stay internal because the
     * generated indicator bodies read them directly; these are what a caller
     * outside the assembly sees. */

    /// <summary>What the candle dimension is measured against.</summary>
    public RangeType RangeType => _rangeType;

    /// <summary>How many prior bars are averaged (<c>0</c> means no averaging —
    /// the current candle only).</summary>
    public int AvgPeriod => _avgPeriod;

    /// <summary>The multiplier applied to that average to form the
    /// threshold.</summary>
    public double Factor => _factor;

    /// <summary>For example
    /// <c>CandleSetting { RangeType = HighLow, AvgPeriod = 10, Factor = 0.1 }</c>,
    /// the same in every culture.</summary>
    /// <returns>The three components.</returns>
    public override string ToString() =>
        string.Create(CultureInfo.InvariantCulture,
            $"CandleSetting {{ RangeType = {_rangeType}, AvgPeriod = {_avgPeriod}, Factor = {_factor} }}");

    internal CandleSetting(RangeType rangeType, int avgPeriod, double factor)
    {
        _rangeType = rangeType;
        _avgPeriod = avgPeriod;
        _factor = factor;
    }
}
