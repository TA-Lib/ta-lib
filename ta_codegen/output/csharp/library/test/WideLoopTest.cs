/* TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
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
 *  120926 MF,CC  First Version (issue #691).
 */

/* Hand-written test; ta_codegen never opens this file. */

using System;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using TALib;

namespace TALib.Test;

/// <summary>
/// Every function whose batch loop runs four bars per <c>Vector256</c> stores the
/// bits of its scalar loop, into a separate buffer and computed in place over each
/// of its inputs, at every start and length around the vector width.
/// </summary>
/// <remarks>
/// The cases are every shipped function in the generator's wide-loop firing
/// set: a function it gains needs a case here. The inputs mix NaN, signed zeros, infinities and subnormals
/// into ordinary prices, so each guard goes both ways and fails on NaN.
/// </remarks>
public static class WideLoopTest
{
    private static int _failures;
    private static int _checks;

    private delegate OutRange Batch(Core core, int startIdx, int endIdx, double[][] ins, Span<double> outReal);

    private delegate double[] Reference(double[][] ins, int startIdx, int endIdx);

    private sealed record Case(string Name, int Inputs, Batch Call, Reference Want);

    private static Reference Map(Func<double[][], int, double> f) => (ins, s, e) =>
    {
        double[] want = new double[e - s + 1];
        for (int i = s; i <= e; i++)
        {
            want[i - s] = f(ins, i);
        }
        return want;
    };

    private static readonly Case[] Cases =
    {
        new("BOP", 4, (c, s, e, x, o) => c.Bop(s, e, x[0], x[1], x[2], x[3], o), Map((x, i) =>
        {
            double range = x[1][i] - x[2][i];
            return range <= 0.0 ? 0.0 : (x[3][i] - x[0][i]) / range;
        })),
        new("AD", 4, (c, s, e, x, o) => c.Ad(s, e, x[0], x[1], x[2], x[3], o), (x, s, e) =>
        {
            double[] want = new double[e - s + 1];
            double ad = 0.0;
            for (int i = s; i <= e; i++)
            {
                double high = x[0][i], low = x[1][i], tmp = high - low, close = x[2][i];
                if (tmp > 0.0)
                {
                    ad += (close - low - (high - close)) / tmp * x[3][i];
                }
                want[i - s] = ad;
            }
            return want;
        }),
        new("DIV", 2, (c, s, e, x, o) => c.Div(s, e, x[0], x[1], o), Map((x, i) => x[0][i] / x[1][i])),
        new("TYPPRICE", 3, (c, s, e, x, o) => c.Typprice(s, e, x[0], x[1], x[2], o),
            Map((x, i) => (x[0][i] + x[1][i] + x[2][i]) / 3.0)),
    };

    private static readonly double[] Specials =
    {
        0.0, -0.0, double.NaN, double.PositiveInfinity, double.NegativeInfinity, double.Epsilon, -1e-310, 3e37,
    };

    private static double[][] Inputs(Random rng, int count, int length)
    {
        double[][] ins = new double[count][];
        for (int k = 0; k < count; k++)
        {
            ins[k] = new double[length];
            for (int i = 0; i < length; i++)
            {
                ins[k][i] = rng.Next(4) == 0 ? Specials[rng.Next(Specials.Length)] : rng.Next(-500, 10_000) / 100.0;
            }
        }
        return ins;
    }

    private static double[][] Copy(double[][] ins) => Array.ConvertAll(ins, a => (double[])a.Clone());

    // Which NaN a two-NaN operation keeps follows the operand order the JIT
    // picked, in the scalar loop as much as here.
    private static bool Same(double got, double want) =>
        double.IsNaN(want) ? double.IsNaN(got) : BitConverter.DoubleToInt64Bits(got) == BitConverter.DoubleToInt64Bits(want);

    private static void Compare(string what, OutRange range, int startIdx, ReadOnlySpan<double> got, double[] want)
    {
        _checks++;
        if (range.BegIdx != startIdx || range.Count != want.Length)
        {
            _failures++;
            Console.WriteLine($"FAIL {what}: range {range}");
            return;
        }
        for (int i = 0; i < want.Length; i++)
        {
            _checks++;
            if (!Same(got[i], want[i]))
            {
                _failures++;
                Console.WriteLine($"FAIL {what}: [{i}] got {got[i]:R}, want {want[i]:R}");
                return;
            }
        }
    }

    /// <summary>Runs every case; returns 0 on success, 1 on any failure.</summary>
    public static int Run()
    {
        // An x64 runner that takes no vector pass would leave this suite
        // comparing the scalar loop with itself.
        if (RuntimeInformation.ProcessArchitecture == Architecture.X64 && !Vector256.IsHardwareAccelerated)
        {
            _failures++;
            Console.WriteLine("FAIL WideLoopTest: Vector256 is not accelerated on this x64 runtime");
        }
        var core = new Core();
        var rng = new Random(691);
        foreach (Case c in Cases)
        {
            for (int n = 1; n <= 24; n++)
            {
                for (int startIdx = 0; startIdx <= 5; startIdx++)
                {
                    for (int draw = 0; draw < 8; draw++)
                    {
                        int endIdx = startIdx + n - 1;
                        double[][] ins = Inputs(rng, c.Inputs, endIdx + 1);
                        double[] want = c.Want(ins, startIdx, endIdx);
                        string what = $"{c.Name} startIdx={startIdx} n={n} draw={draw}";

                        double[] apart = new double[n];
                        Compare(what, c.Call(core, startIdx, endIdx, Copy(ins), apart), startIdx, apart, want);

                        for (int k = 0; k < c.Inputs; k++)
                        {
                            double[][] x = Copy(ins);
                            Compare($"{what} in place over input {k}", c.Call(core, startIdx, endIdx, x, x[k]), startIdx, x[k], want);
                        }
                    }
                }
            }
        }

        if (_failures == 0)
        {
            Console.WriteLine($"WideLoopTest: ALL PASS ({_checks} checks)");
            return 0;
        }
        Console.WriteLine($"WideLoopTest: {_failures} of {_checks} checks FAILED");
        return 1;
    }
}
