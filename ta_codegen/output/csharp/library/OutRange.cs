/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

using System.Globalization;

namespace TALib;

/// <summary>The output range an indicator call wrote: where the values start
/// and how many there are.</summary>
/// <remarks>An indicator consumes a number of leading bars (its lookback)
/// before producing output, so the first value lands at input index
/// <see cref="BegIdx"/> and output index 0. Nothing outside the range is
/// touched — the library never pads with NaN. <see cref="Count"/> of 0 is a
/// legitimate result (a valid range that ends before the lookback), not an
/// error.</remarks>
/// <param name="BegIdx">Input index of the first output value.</param>
/// <param name="Count">Number of values written, starting at output index
/// 0.</param>
public readonly record struct OutRange(int BegIdx, int Count)
{
    /// <summary>True when no values were written.</summary>
    public bool IsEmpty => Count == 0;

    /// <summary>The range that wrote nothing.</summary>
    /// <remarks>A valid range that ends before the indicator's lookback
    /// produces no values, and that is this. Equal to <c>default(OutRange)</c> — named so
    /// that reads say what they mean. A live stream never reports it: a
    /// successful open has already produced at least one value.</remarks>
    public static OutRange Empty => default;

    /// <summary>For example <c>OutRange { BegIdx = 3, Count = 7 }</c>, the same
    /// in every culture.</summary>
    /// <returns>The two components.</returns>
    public override string ToString() =>
        string.Create(CultureInfo.InvariantCulture, $"OutRange {{ BegIdx = {BegIdx}, Count = {Count} }}");
}
