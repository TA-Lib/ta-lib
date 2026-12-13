/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 *
 *
 * List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  100626 MF,CC  First Version (issue #506).
 */

/* Hand-written test; ta_codegen never opens this file. */

using System;
using System.Buffers;
using TALib;

namespace TALib.Test;

/// <summary>
/// <c>ReturnScratch</c> gives a rented buffer back once: it clears the caller's
/// reference, and a second return of it throws instead of reaching the pool.
/// </summary>
public static class ScratchTest
{
    private static int _failures;
    private static int _checks;

    private static void Check(string what, bool ok)
    {
        _checks++;
        if (!ok)
        {
            _failures++;
            Console.WriteLine($"FAIL {what}");
        }
    }

    /// <summary>Runs every case; returns 0 on success, 1 on any failure.</summary>
    public static int Run()
    {
        foreach (int length in new[] { 0, 1, 100, 200_000 })
        {
            double[]? rented = ArrayPool<double>.Shared.Rent(length);
            Check($"rent {length} is long enough", rented.Length >= length);
            Core.ReturnScratch(ref rented);
            Check($"return {length} clears the reference", rented is null);
            bool threw = false;
            try
            {
                Core.ReturnScratch(ref rented);
            }
            catch (ArgumentNullException)
            {
                threw = true;
            }
            Check($"second return {length} throws", threw);
        }

        int[]? ints = ArrayPool<int>.Shared.Rent(64);
        Core.ReturnScratch(ref ints);
        Check("int buffer cleared", ints is null);

        if (_failures == 0)
        {
            Console.WriteLine($"ScratchTest: ALL PASS ({_checks} checks)");
            return 0;
        }
        Console.WriteLine($"ScratchTest: {_failures} of {_checks} checks FAILED");
        return 1;
    }
}
