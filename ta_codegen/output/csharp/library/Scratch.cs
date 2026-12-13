/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* Hand-written library scaffolding; ta_codegen never opens this file. */

using System;
using System.Buffers;

namespace TALib;

public sealed partial class Core
{
    /// <summary>Returns a rented scratch buffer to the shared pool, once.</summary>
    /// <remarks>
    /// The reference is cleared first, so a second return of the same buffer
    /// throws here instead of handing one array to two later renters.
    /// </remarks>
    internal static void ReturnScratch<T>(ref T[]? rented)
    {
        T[]? buffer = rented;
        rented = null;
        ArrayPool<T>.Shared.Return(buffer!);
    }
}
