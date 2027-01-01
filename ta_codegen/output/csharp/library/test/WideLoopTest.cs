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
 *  120926 MF,CC  First Version (issue #691).
 */

/* Hand-written test; ta_codegen never opens this file. */

using System;
using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;
using TALib;

namespace TALib.Test;

/// <summary>
/// Every function with a batch loop that runs several bars per vector stores the
/// bits of its scalar loop, into separate buffers and with each output computed in
/// place over each input, at every start and length around the vector width.
/// </summary>
/// <remarks>
/// The cases are every shipped function in the generator's wide-loop firing
/// set: a function it gains needs a case here. The inputs of <see cref="Cases"/> mix NaN,
/// signed zeros, infinities and subnormals into ordinary prices, so each guard goes both
/// ways and fails on NaN. A <see cref="Windowed"/> case holds the in-place results to the
/// separate ones only: the cross-language gate holds those to C.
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

    // One bar is shorter than any vector, so it takes the scalar loop.
    private static Case OneBar(string name, int inputs, Batch call) => new(name, inputs, call, (ins, s, e) =>
    {
        var core = new Core();
        double[] want = new double[e - s + 1];
        for (int i = s; i <= e; i++)
        {
            call(core, i, i, ins, want.AsSpan(i - s, 1));
        }
        return want;
    });

    private delegate OutRange Fill(Core core, int startIdx, int endIdx, double[][] ins, double[][] outs);

    private sealed record WindowCase(string Name, int Inputs, int Outputs, Fill Call);

    private static readonly WindowCase[] Windowed =
    {
        new("ADR", 2, 1, (c, s, e, x, o) => c.Adr(s, e, x[0], x[1], 1, o[0])),
        new("BBANDS SMA 2.0 2.0", 1, 3, (c, s, e, x, o) => c.Bbands(s, e, x[0], 3, 2.0, 2.0, MAType.SMA, o[0], o[1], o[2])),
        new("BBANDS SMA 2.0 1.5", 1, 3, (c, s, e, x, o) => c.Bbands(s, e, x[0], 3, 2.0, 1.5, MAType.SMA, o[0], o[1], o[2])),
        new("BBANDS EMA 2.0 2.0", 1, 3, (c, s, e, x, o) => c.Bbands(s, e, x[0], 3, 2.0, 2.0, MAType.EMA, o[0], o[1], o[2])),
        new("BBANDS EMA 2.0 1.5", 1, 3, (c, s, e, x, o) => c.Bbands(s, e, x[0], 3, 2.0, 1.5, MAType.EMA, o[0], o[1], o[2])),
        new("BBANDS DISABLED 2.0 2.0", 1, 3, (c, s, e, x, o) => c.Bbands(s, e, x[0], 3, 2.0, 2.0, MAType.DISABLED, o[0], o[1], o[2])),
        new("BBANDS DISABLED 2.0 1.5", 1, 3, (c, s, e, x, o) => c.Bbands(s, e, x[0], 3, 2.0, 1.5, MAType.DISABLED, o[0], o[1], o[2])),
        new("ERI", 3, 2, (c, s, e, x, o) => c.Eri(s, e, x[0], x[1], x[2], 1, o[0], o[1])),
        new("KC", 3, 3, (c, s, e, x, o) => c.Kc(s, e, x[0], x[1], x[2], 3, 2, 1.5, o[0], o[1], o[2])),
        new("KDJ", 3, 3, (c, s, e, x, o) => c.Kdj(s, e, x[0], x[1], x[2], 3, 2, MAType.RMA, 2, MAType.RMA, o[0], o[1], o[2])),
        new("MACDEXT", 1, 3, (c, s, e, x, o) => c.Macdext(s, e, x[0], 2, MAType.SMA, 4, MAType.SMA, 3, MAType.SMA, o[0], o[1], o[2])),
        new("MAENV", 1, 3, (c, s, e, x, o) => c.Maenv(s, e, x[0], 3, 2.5, 1.5, MAType.SMA, o[0], o[1], o[2])),
        new("MOM", 1, 1, (c, s, e, x, o) => c.Mom(s, e, x[0], 3, o[0])),
        new("PERCENTRANK", 1, 1, (c, s, e, x, o) => c.Percentrank(s, e, x[0], 11, o[0])),
        new("ROC", 1, 1, (c, s, e, x, o) => c.Roc(s, e, x[0], 3, o[0])),
        new("ROCP", 1, 1, (c, s, e, x, o) => c.Rocp(s, e, x[0], 3, o[0])),
        new("ROCR", 1, 1, (c, s, e, x, o) => c.Rocr(s, e, x[0], 3, o[0])),
        new("ROCR100", 1, 1, (c, s, e, x, o) => c.Rocr100(s, e, x[0], 3, o[0])),
        new("QSTICK", 2, 1, (c, s, e, x, o) => c.Qstick(s, e, x[0], x[1], 1, o[0])),
        new("RVIR", 2, 1, (c, s, e, x, o) => c.Rvir(s, e, x[0], x[1], 3, 3, o[0])),
        new("STDDEV", 1, 1, (c, s, e, x, o) => c.Stddev(s, e, x[0], 3, 1.0, o[0])),
        new("STDDEV scaled", 1, 1, (c, s, e, x, o) => c.Stddev(s, e, x[0], 3, 2.0, o[0])),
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
        OneBar("ADD", 2, (c, s, e, x, o) => c.Add(s, e, x[0], x[1], o)),
        OneBar("SUB", 2, (c, s, e, x, o) => c.Sub(s, e, x[0], x[1], o)),
        OneBar("MULT", 2, (c, s, e, x, o) => c.Mult(s, e, x[0], x[1], o)),
        OneBar("AVGPRICE", 4, (c, s, e, x, o) => c.Avgprice(s, e, x[0], x[1], x[2], x[3], o)),
        OneBar("MEDPRICE", 2, (c, s, e, x, o) => c.Medprice(s, e, x[0], x[1], o)),
        OneBar("WCLPRICE", 3, (c, s, e, x, o) => c.Wclprice(s, e, x[0], x[1], x[2], o)),
        OneBar("MARKETFI", 3, (c, s, e, x, o) => c.Marketfi(s, e, x[0], x[1], x[2], o)),
        OneBar("CEIL", 1, (c, s, e, x, o) => c.Ceil(s, e, x[0], o)),
        OneBar("FLOOR", 1, (c, s, e, x, o) => c.Floor(s, e, x[0], o)),
        OneBar("SQRT", 1, (c, s, e, x, o) => c.Sqrt(s, e, x[0], o)),
    };

    private static readonly double[] Specials =
    {
        0.0, -0.0, double.NaN, double.PositiveInfinity, double.NegativeInfinity, double.Epsilon, -1e-310, 3e37,
    };

    // Without specials, an even length holds levels for a few bars: BBANDS runs other loops
    // when a window is flat.
    private static double[][] Inputs(Random rng, int count, int length, bool specials = true)
    {
        double[][] ins = new double[count][];
        for (int k = 0; k < count; k++)
        {
            ins[k] = new double[length];
            for (int i = 0; i < length; i++)
            {
                ins[k][i] = specials && rng.Next(4) == 0 ? Specials[rng.Next(Specials.Length)]
                    : !specials && length % 2 == 0 && i > 0 && rng.Next(2) == 0 ? ins[k][i - 1]
                    : rng.Next(-500, 10_000) / 100.0;
            }
        }
        return ins;
    }

    private static double[][] Outs(int count, int length)
    {
        double[][] outs = new double[count][];
        for (int j = 0; j < count; j++)
        {
            outs[j] = new double[length];
        }
        return outs;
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

        foreach (WindowCase c in Windowed)
        {
            for (int length = 4; length <= 40; length++)
            {
                double[][] ins = Inputs(rng, c.Inputs, length, specials: false);
                double[][] want = Outs(c.Outputs, length);
                OutRange range = c.Call(core, 0, length - 1, Copy(ins), want);
                int n = range.Count;
                for (int j = 0; n > 0 && j < c.Outputs; j++)
                {
                    for (int k = 0; k < c.Inputs; k++)
                    {
                        double[][] x = Copy(ins);
                        double[][] outs = Outs(c.Outputs, length);
                        outs[j] = x[k];
                        OutRange got = c.Call(core, 0, length - 1, x, outs);
                        for (int m = 0; m < c.Outputs; m++)
                        {
                            Compare($"{c.Name} length={length} output {j} over input {k}, output {m}", got, range.BegIdx, outs[m], want[m][..n]);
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
