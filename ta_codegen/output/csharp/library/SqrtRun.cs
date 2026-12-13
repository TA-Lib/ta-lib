/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

using System;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;

namespace TALib;

public sealed partial class Core
{
    /// <summary>
    /// <c>for( ; from &lt; end; from++, at++ ) dst[at] = Math.Sqrt(src[from]);</c>
    /// two elements at a time, returning how many it stored.
    /// </summary>
    /// <remarks>
    /// A pair is read whole before it is stored, which only matches the loop
    /// when no store lands on an element still to be read: a destination that
    /// starts inside the source, past its first element, takes the loop.
    /// </remarks>
    [MethodImpl(MethodImplOptions.AggressiveOptimization)]
    internal static int SqrtRun(ReadOnlySpan<double> src, int from, int end, Span<double> dst, int at)
    {
        int n = end - from;
        if( n <= 0 ) return 0;
        ReadOnlySpan<double> s = src.Slice(from, n);
        Span<double> d = dst.Slice(at, n);
        int k = 0;
        if( !StoresAhead(s, d) )
        {
            for( ; k <= n - Vector128<double>.Count; k += Vector128<double>.Count )
                Vector128.Sqrt(Vector128.Create(s.Slice(k))).CopyTo(d.Slice(k));
        }
        for( ; k < n; k++ )
        {
            double x = s[k];
            d[k] = Math.Sqrt(x);
        }
        return n;
    }

    /// <summary>As the unscaled form, storing <c>Math.Sqrt(src[from]) * scale</c>.</summary>
    /// <inheritdoc cref="SqrtRun(ReadOnlySpan{double}, int, int, Span{double}, int)" path="/remarks"/>
    [MethodImpl(MethodImplOptions.AggressiveOptimization)]
    internal static int SqrtRun(ReadOnlySpan<double> src, int from, int end, Span<double> dst, int at, double scale)
    {
        int n = end - from;
        if( n <= 0 ) return 0;
        ReadOnlySpan<double> s = src.Slice(from, n);
        Span<double> d = dst.Slice(at, n);
        int k = 0;
        if( !StoresAhead(s, d) )
        {
            for( ; k <= n - Vector128<double>.Count; k += Vector128<double>.Count )
                (Vector128.Sqrt(Vector128.Create(s.Slice(k))) * scale).CopyTo(d.Slice(k));
        }
        for( ; k < n; k++ )
        {
            double x = s[k];
            d[k] = Math.Sqrt(x) * scale;
        }
        return n;
    }

    private static bool StoresAhead(ReadOnlySpan<double> s, Span<double> d)
    {
        nint lead = Unsafe.ByteOffset(ref MemoryMarshal.GetReference(s), ref MemoryMarshal.GetReference(d));
        return lead > 0 && lead < (nint)s.Length * sizeof(double);
    }
}
