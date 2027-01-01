/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

using System;
using System.Numerics;
using System.Runtime.InteropServices;

namespace TALib;

public sealed partial class Core
{
    /// <summary>How many elements of <paramref name="a"/>, whole vectors only, are below <paramref name="x"/>.</summary>
    internal static int CountBelow(ReadOnlySpan<double> a, double x)
    {
        var pivot = new Vector<double>(x);
        // A lane that holds reads -1.
        Vector<long> below = Vector<long>.Zero;
        foreach (Vector<double> lanes in MemoryMarshal.Cast<double, Vector<double>>(a))
            below -= Vector.LessThan(lanes, pivot);
        return (int)Vector.Sum(below);
    }
}
