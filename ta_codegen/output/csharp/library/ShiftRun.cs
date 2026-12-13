/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

using System;

namespace TALib;

public sealed partial class Core
{
    /// <summary><c>while( j &lt; e ) { a[j] = a[j + 1]; j++; }</c> as one copy.</summary>
    internal static void ShiftDown(Span<double> a, int j, int e) => a.Slice(j + 1, e - j).CopyTo(a.Slice(j));

    /// <inheritdoc cref="ShiftDown(Span{double}, int, int)"/>
    internal static void ShiftDown(Span<int> a, int j, int e) => a.Slice(j + 1, e - j).CopyTo(a.Slice(j));

    /// <summary><c>while( j &gt; e ) { a[j] = a[j - 1]; j--; }</c> as one copy.</summary>
    internal static void ShiftUp(Span<double> a, int j, int e) => a.Slice(e, j - e).CopyTo(a.Slice(e + 1));

    /// <inheritdoc cref="ShiftUp(Span{double}, int, int)"/>
    internal static void ShiftUp(Span<int> a, int j, int e) => a.Slice(e, j - e).CopyTo(a.Slice(e + 1));
}
