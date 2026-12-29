/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

using System;
using System.Globalization;

namespace TALib;

/// <summary>The output range an indicator call wrote: where the values start
/// and how many there are.</summary>
/// <remarks>An indicator consumes a number of leading bars (its lookback)
/// before producing output, so the first value lands at input index
/// <see cref="BegIdx"/> and output index 0. Nothing outside the range is
/// touched, and nothing is padded unless you call <see cref="Pad{T}"/>. <see cref="Count"/> of 0 is a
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

    /// <summary>Moves the values in <paramref name="output"/> to the bars they
    /// belong to and writes <paramref name="fill"/> everywhere else, so that
    /// <c>output[i]</c> is the value for input bar <c>i</c>. The values
    /// themselves do not change.</summary>
    /// <remarks>
    /// <para>Use it to put indicators with different lookbacks side by side:</para>
    /// <code>
    /// var fast = new double[close.Length];
    /// var slow = new double[close.Length];
    /// core.Sma(0, close.Length - 1, close, 20, fast).Pad(fast, double.NaN);
    /// core.Sma(0, close.Length - 1, close, 50, slow).Pad(slow, double.NaN);
    /// // fast[i] and slow[i] are now both for bar i.
    /// </code>
    /// <para>Call it once per output: a second call would move the values
    /// again. Do not pass an output padded with NaN to another function, whose
    /// results are undefined for a NaN input.</para>
    /// </remarks>
    /// <typeparam name="T">The output's element type.</typeparam>
    /// <param name="output">The output the call wrote. As long as the input is
    /// always enough.</param>
    /// <param name="fill">Usually <see cref="double.NaN"/>, or 0 for a
    /// candlestick pattern, where it means "no pattern".</param>
    /// <exception cref="TALibArgumentException"><paramref name="output"/> does
    /// not reach the last bar of the range; it is then left as it was.</exception>
    public void Pad<T>(Span<T> output, T fill)
    {
        long end = (long)BegIdx + Count;
        if (BegIdx < 0 || Count < 0 || end > output.Length)
        {
            throw new TALibArgumentException(
                $"OutRange.Pad: {nameof(output)} has length {output.Length}, cannot hold {this}",
                nameof(output), RetCode.BadParam);
        }
        output[..Count].CopyTo(output[BegIdx..]);
        output[..BegIdx].Fill(fill);
        output[(int)end..].Fill(fill);
    }

    /// <summary>For example <c>OutRange { BegIdx = 3, Count = 7 }</c>, the same
    /// in every culture.</summary>
    /// <returns>The two components.</returns>
    public override string ToString() =>
        string.Create(CultureInfo.InvariantCulture, $"OutRange {{ BegIdx = {BegIdx}, Count = {Count} }}");
}
