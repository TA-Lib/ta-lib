/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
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
 *  080226 MF,CC  First Version — the OutRange batch contract, ported from the
 *                Java BatchApiTest to the C# surface.
 *  082526 MF,CC  Declinable outputs and distinct empty ones (#262).
 *  100126 MF,CC  One empty array as two outputs is one buffer (Appendix D item 15).
 */

/* Hand-written test; ta_codegen never opens this file. */

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using TALib;
using TALib.Metadata;

namespace TALib.Test;

/// <summary>
/// The batch API's contract: what <see cref="OutRange"/> means, and which
/// misuses throw what.
/// </summary>
/// <remarks>
/// <para>Framework-free by design, matching the Java suites: the shipped
/// library takes no test dependency, and `dotnet build` + a plain `Main` is the
/// whole harness. Numerical correctness is NOT this file's job —
/// <c>ta_regtest --codegen</c> and <c>--xlang-hash</c> prove that bit-for-bit
/// against the C reference for every function. What is tested here is the
/// surface a C# caller touches, which no cross-language harness ever sees:
/// the OutRange value type, the exception mapping, the unguarded tier, and the
/// float overloads.</para>
/// <para>Ported case-for-case from the Java BatchApiTest so the two managed
/// bindings are held to the same contract. Where C# genuinely differs the test
/// says so rather than silently skipping.</para>
/// </remarks>
public static class BatchApiTest
{
    private static int _failures;
    private static int _checks;

    private static void Check(bool condition, string what)
    {
        _checks++;
        if (!condition)
        {
            _failures++;
            Console.WriteLine("  FAIL: " + what);
        }
    }

    private static void CheckThrows<TException>(Action body, string what)
        where TException : Exception
    {
        _checks++;
        try
        {
            body();
            _failures++;
            Console.WriteLine("  FAIL: " + what + " (no exception thrown)");
        }
        catch (Exception e)
        {
            if (e is not TException)
            {
                _failures++;
                Console.WriteLine("  FAIL: " + what + " (threw " + e.GetType().FullName + ")");
            }
        }
    }

    /// <summary>
    /// Same, plus the message has to name what a caller needs to fix it. The
    /// length rejections all share one exception type, so the message is the only
    /// thing that says WHICH span and by how much.
    /// </summary>
    private static void CheckThrows<TException>(Action body, string what, params string[] needles)
        where TException : Exception
    {
        _checks++;
        try
        {
            body();
            _failures++;
            Console.WriteLine("  FAIL: " + what + " (no exception thrown)");
        }
        catch (Exception e)
        {
            if (e is not TException)
            {
                _failures++;
                Console.WriteLine("  FAIL: " + what + " (threw " + e.GetType().FullName + ")");
                return;
            }
            string msg = e.Message ?? "";
            foreach (string needle in needles)
            {
                if (!msg.Contains(needle, StringComparison.Ordinal))
                {
                    _failures++;
                    Console.WriteLine("  FAIL: " + what + " (message \"" + msg
                        + "\" omits \"" + needle + "\")");
                    return;
                }
            }
        }
    }

    private static double[] Closes(int n)
    {
        var outv = new double[n];
        for (int i = 0; i < n; i++)
        {
            outv[i] = 100.0 + 10.0 * Math.Sin(i / 7.0) + 3.0 * Math.Cos(i / 3.0);
        }
        return outv;
    }

    /* ---------------------------------------------------- ported from CoreTest */

    /// <summary>MAX over three bars with a period of 2 — known begIdx, count and values.</summary>
    private static void MaxWithKnownOutputs()
    {
        var core = new Core();
        double[] input = { 2.0, 1.2, 1.5 };
        var output = new double[3];

        OutRange r = core.Max(0, 2, input, 2, output);

        Check(r.BegIdx == 1, $"MAX BegIdx == 1 (got {r.BegIdx})");
        Check(r.Count == 2, $"MAX Count == 2 (got {r.Count})");
        Check(output[0] == 2.0, "MAX[0] == 2.0");
        Check(output[1] == 1.5, "MAX[1] == 1.5");
        Check(!r.IsEmpty, "MAX range is not empty");
    }

    /// <summary>The first output lands exactly at the lookback.</summary>
    private static void BegIdxEqualsLookback()
    {
        var core = new Core();
        double[] input = Closes(200);
        var output = new double[input.Length];

        OutRange r = core.Ma(0, input.Length - 1, input, 10, MAType.SMA, output);
        Check(r.BegIdx == core.MaLookback(10, MAType.SMA), "SMA BegIdx == lookback");
        Check(r.Count == input.Length - r.BegIdx, "SMA Count fills to the end");
    }

    /// <summary>
    /// CMO over ±FLT_EPSILON data: the output starts at the lookback and nothing
    /// past <c>Count</c> is written. The untouched tail is the real assertion —
    /// it catches a writer running past the range it reported.
    /// </summary>
    private static void CmoLeavesTheTailUntouched()
    {
        const double fltEpsilon = 1.192092896e-07;
        const double sentinel = -3e37;

        var core = new Core();
        var input = new double[100];
        for (int i = 0; i < input.Length; i++)
        {
            input[i] = (i % 2 == 0 ? 1.0 : -1.0) * fltEpsilon;
        }
        var output = new double[100];
        Array.Fill(output, sentinel);

        int lookback = core.CmoLookback(int.MinValue);
        OutRange r = core.Cmo(0, input.Length - 1, input, int.MinValue, output);

        Check(r.BegIdx == lookback, "CMO BegIdx == lookback");
        Check(r.Count > 0, "CMO produced values (so the tail check is not vacuous)");
        bool tailUntouched = true;
        for (int i = r.Count; i < output.Length; i++)
        {
            if (output[i] != sentinel)
            {
                tailUntouched = false;
            }
        }
        Check(tailUntouched, "CMO wrote nothing past the range it reported");
    }

    /* -------------------------------------------------- the OutRange contract */

    /// <summary>
    /// The invariant this whole error model hangs on: a valid range shorter than
    /// the lookback is a SUCCESS with no values, never an exception. Matches C's
    /// <c>TA_SUCCESS</c> + <c>outNBElement == 0</c>.
    /// </summary>
    private static void ShortRangeIsAnEmptySuccessNotAnException()
    {
        var core = new Core();
        double[] input = Closes(10);
        var output = new double[10];

        Check(core.SmaLookback(30) > 9,
              "the 30-period lookback really does exceed this 10-bar range");

        OutRange r = core.Sma(0, input.Length - 1, input, 30, output);
        Check(r.Count == 0, "too-short range yields Count == 0");
        Check(r.IsEmpty, "too-short range IsEmpty");
        Check(r.BegIdx == 0, "empty range reports BegIdx 0");
    }

    /// <summary>Misuse mapping. Note what is absent: no public path returns a RetCode.</summary>
    private static void MisuseThrowsTheDocumentedException()
    {
        var core = new Core();
        double[] input = Closes(100);
        var output = new double[100];

        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(-1, 50, input, 10, output), "negative startIdx -> ArgumentOutOfRange");
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(0, -1, input, 10, output), "negative endIdx -> ArgumentOutOfRange");
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(50, 10, input, 10, output), "endIdx < startIdx -> ArgumentOutOfRange");
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 50, input, 0, output), "period below range -> ArgumentException");

        // The cast is required, not incidental: `null` alone is ambiguous between
        // the double[] and float[] overloads. Real callers pass a typed array.
        // A span is never null: a null array converts to a span of length 0, and
        // so does an empty array, so for this library the two ARE the same state.
        // Both are caught by the length bound, not by a separate emptiness check
        // — any valid range needs endIdx >= 0 and therefore at least one element,
        // so an empty input can never satisfy it.
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 50, (double[])null!, 10, output),
            "null input -> ArgumentException");
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 50, Array.Empty<double>(), 10, output),
            "empty input -> ArgumentException");

        // It names the parameter, which is the whole point of checking rather
        // than letting the body fault on its first index.
        _checks++;
        try
        {
            core.Sma(0, 50, (double[])null!, 10, output);
            _failures++;
            Console.WriteLine("  FAIL: expected an empty-input rejection");
        }
        catch (ArgumentException e)
        {
            if (e.ParamName != "inReal")
            {
                _failures++;
                Console.WriteLine($"  FAIL: ParamName was \"{e.ParamName}\", expected \"inReal\"");
            }
        }

        // A range shorter than the lookback writes nothing, so the output owes
        // no length beyond not being empty: an empty span is an absent output.
        _checks++;
        {
            OutRange r = core.Sma(0, 5, input, 30, new double[1]);
            if (!r.IsEmpty)
            {
                _failures++;
                Console.WriteLine("  FAIL: a range shorter than the lookback must write nothing");
            }
        }
        CarriesBadParam(() => core.Sma(0, 5, input, 30, Array.Empty<double>()),
            "an empty output is absent, even when nothing is produced");

        // Two outputs sharing one array has no correct answer (issue #108).
        var shared = new double[100];
        var third = new double[100];
        CheckThrows<ArgumentException>(
            () => core.Bbands(0, 50, input, 20, 2.0, 2.0, MAType.SMA, shared, shared, third),
            "aliased output arrays -> ArgumentException");
    }

    /* ------------------------------------------ span-length checks (#172 C2) */

    /*
     * The same four misuses the Java suite covers, on C#'s span surface. Before
     * these checks each one was "IndexOutOfRangeException: Index was outside the
     * bounds of the array" — raised from inside the algorithm, after the output
     * was partly written, naming neither the buffer nor either size.
     *
     * The bound is the one the Rust backend asserts and Java's wrappers check:
     * an input must reach endIdx, an output must hold the values actually
     * PRODUCED, endIdx - max(startIdx, lookback) + 1. The exact boundary is
     * pinned from both sides below; without that pair every assertion here would
     * pass against a bound that was merely "some number".
     */

    /// <summary>An undersized output names the span and both sizes.</summary>
    private static void UndersizedOutputIsRejected()
    {
        var core = new Core();
        double[] input = Closes(200);

        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, input, 10, new double[3]),
            "undersized output -> ArgumentException",
            "SMA: outReal has length 3, needs 191");
    }

    /// <summary>Requesting more than the input holds names the input.</summary>
    private static void UndersizedInputIsRejected()
    {
        var core = new Core();
        double[] input = Closes(200);

        CheckThrows<ArgumentException>(
            () => core.Sma(0, 500, input, 10, new double[501]),
            "endIdx past the input end -> ArgumentException",
            "SMA: inReal has length 200, needs 501");
    }

    /// <summary>Two inputs of different lengths: the short one is named.</summary>
    private static void MismatchedInputLengthsAreRejected()
    {
        var core = new Core();
        double[] longer = Closes(200);
        double[] shorter = Closes(50);
        var output = new double[200];

        CheckThrows<ArgumentException>(
            () => core.Add(0, 199, longer, shorter, output),
            "mismatched input lengths -> ArgumentException",
            "ADD", "inReal1", "50", "200");
        // Control: over the range both legs cover, the same call succeeds.
        Check(core.Add(0, 49, longer, shorter, output).Count == 50,
              "ADD over the range both legs cover succeeds");
    }

    /// <summary>
    /// The exact boundary, from both sides. This is what makes every other length
    /// assertion here mean something: a bound of endIdx - startIdx + 1 instead of
    /// the produced count would still reject all the calls above, and would fail
    /// on the accepted side of this one.
    /// </summary>
    private static void TheLengthBoundFromBothSides()
    {
        var core = new Core();
        double[] input = Closes(200);
        int produced = 199 - core.SmaLookback(10) + 1;

        Check(produced == 191, "the produced count really is 191 (got " + produced + ")");
        Check(produced < 200, "the produced count is shorter than the requested range");
        Check(core.Sma(0, 199, input, 10, new double[produced]).Count == produced,
              "an exactly-sized output is accepted and filled");
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, input, 10, new double[produced - 1]),
            "one element short of the produced count -> ArgumentException",
            "outReal", (produced - 1).ToString(), produced.ToString());
    }

    /// <summary>
    /// The complaint this fixes: not that the call fails, but that it used to fail
    /// halfway through, having already written to the caller's buffer.
    /// </summary>
    private static void ARejectedCallWritesNothing()
    {
        const double sentinel = -3e37;
        var core = new Core();
        double[] input = Closes(200);
        var output = new double[3];
        Array.Fill(output, sentinel);

        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, input, 10, output), "undersized output throws");

        bool untouched = true;
        foreach (double v in output)
        {
            if (v != sentinel)
            {
                untouched = false;
            }
        }
        Check(untouched, "a rejected call left the output buffer untouched");
        // Non-vacuity: the same buffer IS writable by a call that is accepted.
        core.Sma(0, 2, input, 1, output);
        Check(output[0] != sentinel, "the sentinel is overwritten by a call that runs");
    }

    /// <summary>
    /// The checks do not pre-empt the core's own RetCode mapping. Every case is
    /// BOTH a bad argument and an unusable buffer; the core owns the diagnosis.
    /// </summary>
    private static void TheCoreStillOwnsItsOwnDiagnoses()
    {
        var core = new Core();
        double[] input = Closes(200);
        var tiny = new double[3];

        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(50, 10, input, 10, tiny),
            "endIdx < startIdx still -> ArgumentOutOfRange", "endIdx");
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(-1, 199, input, 10, tiny),
            "negative startIdx still -> ArgumentOutOfRange", "startIdx");
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(0, Core.IndexMax + 1, input, 10, tiny),
            "endIdx above IndexMax still -> ArgumentOutOfRange", "endIdx");
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, input, 0, tiny),
            "out-of-range period still -> the parameter message", "bad parameter");
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(Core.IndexMax + 5, Core.IndexMax + 9, input, 10, tiny),
            "startIdx above IndexMax still -> ArgumentOutOfRange", "startIdx");

        // And an EMPTY input does not change any of those answers. It used to:
        // a separate emptiness check ran first and reported "inReal is empty"
        // when the caller's actual mistake was the index or the parameter.
        //
        // One case per condition under which ClampedStart returns -1, which is
        // the complete set of arguments whose diagnosis belongs to the core.
        // Fewer than all four would leave a branch where the old behaviour could
        // come back unnoticed.
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(-1, 199, ReadOnlySpan<double>.Empty, 10, tiny),
            "empty input does not mask a bad startIdx", "startIdx");
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(50, 10, ReadOnlySpan<double>.Empty, 10, tiny),
            "empty input does not mask endIdx < startIdx", "endIdx");
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(0, Core.IndexMax + 1, ReadOnlySpan<double>.Empty, 10, tiny),
            "empty input does not mask endIdx above IndexMax", "endIdx");
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, ReadOnlySpan<double>.Empty, 0, tiny),
            "empty input does not mask a bad parameter", "bad parameter");
    }

    /// <summary>Each output is checked on its own, and named on its own.</summary>
    private static void EachOutputIsCheckedSeparately()
    {
        var core = new Core();
        double[] input = Closes(200);
        int produced = 199 - core.MacdLookback(12, 26, 9) + 1;
        Check(produced > 0, "MACD produces values over this range");

        var big1 = new double[200];
        var big2 = new double[200];
        var small = new double[produced - 1];

        CheckThrows<ArgumentException>(
            () => core.Macd(0, 199, input, 12, 26, 9, small, big1, big2),
            "short first output is named", "outMACD", produced.ToString());
        CheckThrows<ArgumentException>(
            () => core.Macd(0, 199, input, 12, 26, 9, big1, small, big2),
            "short second output is named", "outMACDSignal", produced.ToString());
        CheckThrows<ArgumentException>(
            () => core.Macd(0, 199, input, 12, 26, 9, big1, big2, small),
            "short third output is named", "outMACDHist", produced.ToString());
    }

    /// <summary>The int outputs the candlestick patterns write are checked too.</summary>
    private static void IntegerOutputsAreChecked()
    {
        var core = new Core();
        double[] o = Closes(200);
        double[] h = Closes(200);
        double[] l = Closes(200);
        double[] c = Closes(200);
        int produced = 199 - core.CdldojiLookback() + 1;

        CheckThrows<ArgumentException>(
            () => core.Cdldoji(0, 199, o, h, l, c, new int[3]),
            "short int output -> ArgumentException",
            "CDLDOJI", "outInteger", "3", produced.ToString());
    }

    /// <summary>The float overload carries the identical checks.</summary>
    private static void FloatOverloadIsCheckedToo()
    {
        var core = new Core();
        double[] input = Closes(200);
        var inF = new float[200];
        for (int i = 0; i < input.Length; i++)
        {
            inF[i] = (float)input[i];
        }

        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, inF, 10, new double[3]),
            "float overload: undersized output", "SMA", "outReal", "3", "191");
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 500, inF, 10, new double[501]),
            "float overload: endIdx past the input end", "SMA", "inReal", "200", "501");
        Check(core.Sma(0, 199, inF, 10, new double[191]).Count == 191,
              "float overload accepts an exactly-sized output");
    }

    /// <summary>
    /// A leg the algorithm never indexes is checked like any other (#260). Four
    /// candlestick patterns declare an OHLC input they never read; Rust, Java and
    /// C# used to exempt exactly those while C's NULL checks covered them, so the
    /// identical call was <c>TA_BAD_PARAM</c> in C and a success here. A declared
    /// input must be supplied; that rule now needs no exception list.
    ///
    /// <para>A span is never null, so both spellings of "not supplied" — an empty
    /// span and <c>(double[])null</c>, which converts to one — arrive at the same
    /// length rejection. The control is the leg beside it, which IS read and was
    /// never exempt.</para>
    /// </summary>
    private static void AnUnreadLegIsCheckedLikeAnyOther()
    {
        var core = new Core();
        double[] real = Closes(200);
        var outv = new int[200];

        CheckThrows<ArgumentException>(
            () => core.Cdl3outside(0, 199, real, ReadOnlySpan<double>.Empty,
                                   ReadOnlySpan<double>.Empty, real, outv),
            "an empty high leg the body never reads", "inHigh", "0", "200");
        double[] nullLeg = null!;
        CheckThrows<ArgumentException>(
            () => core.Cdl3outside(0, 199, real, real, nullLeg, real, outv),
            "a null low leg the body never reads", "inLow", "0", "200");
        CheckThrows<ArgumentException>(
            () => core.Cdlhikkake(0, 199, ReadOnlySpan<double>.Empty, real, real, real, outv),
            "CDLHIKKAKE's open leg, the other shape of the same exemption",
            "inOpen", "0", "200");

        CheckThrows<ArgumentException>(
            () => core.Cdl3outside(0, 199, ReadOnlySpan<double>.Empty, real, real, real, outv),
            "the open leg, which IS read, is still checked", "inOpen", "0", "200");
        // Non-vacuity: every leg supplied and sized is the success these reject.
        Check(core.Cdl3outside(0, 199, real, real, real, real, outv).Count > 0,
              "CDL3OUTSIDE runs when every declared leg is supplied");
    }

    /// <summary>
    /// The input bound survives the short-range escape that switches the output
    /// bound off: an endIdx past the end of the supplied series is a caller bug in
    /// any range, including one that produces no values.
    /// </summary>
    private static void AnEndIdxPastTheInputIsRejectedEvenProducingNothing()
    {
        var core = new Core();
        double[] input = Closes(24);
        double[] wide = Closes(25);

        Check(core.ApoLookback(12, 26, MAType.EMA) > 24,
              "APO's lookback exceeds this range, so nothing is produced");
        CheckThrows<ArgumentException>(
            () => core.Apo(0, 24, input, 12, 26, MAType.EMA, Array.Empty<double>()),
            "endIdx past the input, producing nothing", "APO", "inReal", "24", "25");
        Check(core.Apo(0, 24, wide, 12, 26, MAType.EMA, new double[1]).Count == 0,
              "an input reaching endIdx is an empty success");
    }

    /// <summary>
    /// The public surface exposes no unguarded tier. Pinned by reflection over the
    /// shipped Core rather than by a string assertion on generator output.
    /// </summary>
    private static void NoUnguardedTierOnThePublicSurface()
    {
        int leaked = 0;
        int sma = 0;
        foreach (var m in typeof(Core).GetMethods())
        {
            if (m.Name.EndsWith("Unguarded", System.StringComparison.Ordinal))
            {
                leaked++;
            }
            if (m.Name == "Sma")
            {
                sma++;
            }
        }
        Check(leaked == 0, "no Unguarded method survives on the public Core surface");
        // Non-vacuity: the reflection actually sees the surface it is asserting over.
        Check(sma >= 2, "reflection sees the Sma overloads it is filtering over");
    }

    /// <summary>The float overload adopts the identical shape (C's TA_S_* parity).</summary>
    private static void FloatOverloadHasTheSameShape()
    {
        var core = new Core();
        double[] input = Closes(100);
        var inputF = new float[100];
        for (int i = 0; i < input.Length; i++)
        {
            inputF[i] = (float)input[i];
        }
        var outputD = new double[100];
        var outputF = new double[100];

        OutRange rd = core.Sma(0, input.Length - 1, input, 10, outputD);
        OutRange rf = core.Sma(0, inputF.Length - 1, inputF, 10, outputF);

        Check(rd.BegIdx == rf.BegIdx && rd.Count == rf.Count,
              "float overload reports the same OutRange");
        Check(rf.Count > 0, "float overload produced values");
    }

    /// <summary>
    /// OutRange is a value type: equality by components. C# gives a readonly
    /// struct value equality for free, so unlike Java's record there is no
    /// hand-written equals to get wrong — but the semantics still have to hold,
    /// because callers do compare ranges.
    /// </summary>
    private static void OutRangeValueSemantics()
    {
        Check(new OutRange(3, 7).Equals(new OutRange(3, 7)), "OutRange equals by value");
        Check(!new OutRange(3, 7).Equals(new OutRange(3, 8)), "OutRange distinguishes Count");
        Check(!new OutRange(3, 7).Equals(new OutRange(4, 7)), "OutRange distinguishes BegIdx");
        Check(new OutRange(3, 7).GetHashCode() == new OutRange(3, 7).GetHashCode(),
              "OutRange GetHashCode agrees with Equals");
        Check(new OutRange(0, 0).IsEmpty && new OutRange(0, 0).Count == 0, "default OutRange is empty");
        Check(default(OutRange).IsEmpty, "default(OutRange) is empty");
        Check(new OutRange(3, 7) == new OutRange(3, 7) && new OutRange(3, 7) != new OutRange(3, 8),
              "OutRange has value == and !=");
        Check(new OutRange(3, 7).ToString() == "OutRange { BegIdx = 3, Count = 7 }",
              "OutRange.ToString names both components");
    }

    /// <summary>
    /// <c>int.MinValue</c> selects the documented default for an integer
    /// parameter — the sentinel contract Core's class doc promises. Pinned
    /// against the explicit period so a change to either side shows up.
    /// </summary>
    private static void PadLinesTheOutputUpWithTheInput()
    {
        // Every range that fits, and every one that does not, for both output types.
        const int len = 6;
        for (int beg = -1; beg <= len + 1; beg++)
        {
            for (int count = -1; count <= len + 1; count++)
            {
                var r = new OutRange(beg, count);
                double[] d = [1, 2, 3, 4, 5, 6];
                int[] n = [1, 2, 3, 4, 5, 6];
                var wantD = (double[])d.Clone();
                var wantN = (int[])n.Clone();
                if (beg < 0 || count < 0 || beg + count > len)
                {
                    CheckCode(RetCode.BadParam, () => r.Pad(d, double.NaN), $"Pad double refuses {r}");
                    CheckCode(RetCode.BadParam, () => r.Pad(n, 0), $"Pad int refuses {r}");
                }
                else
                {
                    for (int i = 0; i < len; i++)
                    {
                        bool inRange = i >= beg && i < beg + count;
                        wantD[i] = inRange ? i - beg + 1 : double.NaN;
                        wantN[i] = inRange ? i - beg + 1 : 0;
                    }
                    r.Pad(d, double.NaN);
                    r.Pad(n, 0);
                }
                Check(d.AsSpan().SequenceEqual(wantD), $"Pad double {r}");
                Check(n.AsSpan().SequenceEqual(wantN), $"Pad int {r}");
            }
        }
        CheckCode(RetCode.BadParam, () => new OutRange(int.MaxValue, 1).Pad(new double[1], 0.0),
            "Pad: a range whose end overflows an int");

        // On real calls: two lookbacks share one index.
        double[] input = [11, 12, 13, 14, 15, 16];
        var fast = new double[len];
        var slow = new double[len];
        Core.Default.Sma(0, len - 1, input, 2, fast).Pad(fast, double.NaN);
        Core.Default.Sma(0, len - 1, input, 4, slow).Pad(slow, double.NaN);
        Check(double.IsNaN(fast[0]) && fast[1] == 11.5 && fast[5] == 15.5, "Pad: SMA(2)");
        Check(double.IsNaN(slow[2]) && slow[3] == 12.5 && slow[5] == 14.5, "Pad: SMA(4)");
    }

    /// <summary>Each padded bar against a call for that bar alone, which needs no padding.</summary>
    private static void PadPutsRealOutputsOnTheirBars()
    {
        const int n = 40;
        double[] open = new double[n], high = new double[n], low = new double[n], close = new double[n];
        for (int i = 0; i < n; i++)
        {
            close[i] = 100.0 + (i * 37) % 23;
            open[i] = i % 3 == 0 ? close[i] : close[i] - 2.0;
            high[i] = close[i] + 3.0;
            low[i] = close[i] - 3.0;
        }
        // The whole series, a range inside it, and one that ends before the lookback.
        foreach ((int start, int end) in new[] { (0, n - 1), (25, 33), (0, 3) })
        {
            double[][] bands = [new double[n], new double[n], new double[n]];
            OutRange r = Core.Default.Bbands(start, end, close, 20, 2.0, 2.0, MAType.SMA, bands[0], bands[1], bands[2]);
            foreach (double[] band in bands)
            {
                r.Pad(band, double.NaN);
            }
            var doji = new int[n];
            Core.Default.Cdldoji(start, end, open, high, low, close, doji).Pad(doji, -1);
            for (int bar = 0; bar < n; bar++)
            {
                string where = $" {start}..{end}, bar {bar}";
                bool asked = bar >= start && bar <= end;
                double[][] one = [new double[1], new double[1], new double[1]];
                bool hasValue = asked && !Core.Default.Bbands(bar, bar, close, 20, 2.0, 2.0, MAType.SMA,
                    one[0], one[1], one[2]).IsEmpty;
                for (int k = 0; k < 3; k++)
                {
                    Check(hasValue ? Math.Abs(bands[k][bar] - one[k][0]) < 1e-9 : double.IsNaN(bands[k][bar]),
                        $"Pad: BBANDS output {k}{where}");
                }
                int[] single = [-1];
                if (asked)
                {
                    Core.Default.Cdldoji(bar, bar, open, high, low, close, single);
                }
                Check(doji[bar] == single[0], "Pad: CDLDOJI" + where);
            }
            Check(end < n - 1 || (doji.AsSpan().Contains(100) && doji.AsSpan().Contains(0) && doji.AsSpan().Contains(-1)),
                "Pad: CDLDOJI has a hit, a miss and a padded bar");
        }
        // An output sized to a range that starts late has no room for the bars before it.
        var tight = new double[9];
        OutRange late = Core.Default.Sma(25, 33, close, 5, tight);
        CheckCode(RetCode.BadParam, () => late.Pad(tight, double.NaN), "Pad: an output sized to a late range");
    }

    private static void IntegerSentinelSelectsTheDocumentedDefault()
    {
        var core = new Core();
        double[] input = Closes(200);
        var outputDefault = new double[200];
        var outputExplicit = new double[200];

        Check(core.SmaLookback(int.MinValue) == core.SmaLookback(30),
              "SMA lookback: int.MinValue == the documented default of 30");

        OutRange rDefault = core.Sma(0, input.Length - 1, input, int.MinValue, outputDefault);
        OutRange rExplicit = core.Sma(0, input.Length - 1, input, 30, outputExplicit);

        Check(rDefault.BegIdx == rExplicit.BegIdx && rDefault.Count == rExplicit.Count,
              "SMA: int.MinValue reports the same range as period 30");
        bool same = rDefault.Count > 0;
        for (int i = 0; i < rDefault.Count; i++)
        {
            if (BitConverter.DoubleToInt64Bits(outputDefault[i])
                != BitConverter.DoubleToInt64Bits(outputExplicit[i]))
            {
                same = false;
            }
        }
        Check(same, "SMA: int.MinValue is bit-identical to period 30");
    }

    /// <summary>Runs every case; returns 0 on success, 1 on any failure.</summary>
    /// <summary>Overlapping buffers are rejected; whole-buffer in-place is not.</summary>
    /// <remarks>
    /// <para>Spans made partial overlap expressible — <c>double[]</c> could not, because two
    /// arrays are identical or disjoint with nothing in between. Equality is therefore no
    /// longer a complete distinctness test, and several transcribed bodies branch on series
    /// identity as ALGORITHM (BBANDS elects its scratch that way), so a partial overlap makes
    /// them write through their own input and return Success with wrong values.</para>
    /// <para>No cross-language gate can see this: every aliasing probe in the tree passes
    /// whole, identical buffers, where equality and overlap behave alike. This suite is the
    /// only place it is checked.</para>
    /// </remarks>
    private static void OverlappingBuffersAreRejected()
    {
        var core = new Core();
        const int n = 64;
        double[] src = Closes(n);
        var big = new double[n + 40];

        // Two outputs offset within one buffer.
        CheckThrows<ArgumentException>(
            () => core.Bbands(0, n - 1, src, 5, 2.0, 2.0, MAType.SMA,
                              big.AsSpan(0, n), big.AsSpan(10, n), new double[n]),
            "outputs overlapping at an offset are rejected");

        // Same start, DIFFERENT length: the same memory, which an equality test
        // reads as not-equal. This is the case that motivated the fix.
        CheckThrows<ArgumentException>(
            () => core.Bbands(0, n - 1, src, 5, 2.0, 2.0, MAType.SMA,
                              big.AsSpan(0, n), big.AsSpan(0, n + 1), new double[n]),
            "outputs sharing a start but differing in length are rejected");

        // An output partially overlapping an INPUT.
        var buf = new double[n + 40];
        Array.Copy(src, buf, n);
        CheckThrows<ArgumentException>(
            () => core.Bbands(0, n - 1, buf.AsSpan(0, n), 5, 2.0, 2.0, MAType.SMA,
                              buf.AsSpan(20, n), new double[n], new double[n]),
            "an output partially overlapping an input is rejected");

        // ...and the same for a single-output function, through MAVP's in-place defence.
        var per = new double[n];
        for (int i = 0; i < n; i++)
        {
            per[i] = 5 + (i % 10);
        }
        var mbuf = new double[n + 40];
        Array.Copy(src, mbuf, n);
        CheckThrows<ArgumentException>(
            () => core.Mavp(0, n - 1, mbuf.AsSpan(0, n), per, 2, 20, MAType.SMA, mbuf.AsSpan(15, n)),
            "MAVP rejects a partially overlapping output");

        // THE OTHER HALF: whole-buffer in-place must still work, and still be
        // correct. Rejecting it would break callers the bodies were written for.
        var inplace = (double[])src.Clone();
        var reference = new double[n];
        core.Sma(0, n - 1, src, 5, reference);
        OutRange r = core.Sma(0, n - 1, inplace, 5, inplace);
        Check(r.Count > 0, "whole-buffer in-place is still accepted");

        bool same = true;
        for (int i = 0; i < r.Count; i++)
        {
            if (BitConverter.DoubleToInt64Bits(inplace[i]) != BitConverter.DoubleToInt64Bits(reference[i]))
            {
                same = false;
            }
        }
        Check(same, "in-place SMA is bit-identical to the disjoint call");

        // And a disjoint multi-output call is untouched by the guard.
        var o1 = new double[n];
        var o2 = new double[n];
        var o3 = new double[n];
        OutRange rb = core.Bbands(0, n - 1, src, 5, 2.0, 2.0, MAType.SMA, o1, o2, o3);
        Check(rb.Count > 0, "disjoint outputs still produce values");
    }

    /// <summary>
    /// #386: the aliasing guard skipped every cross-typed output pair
    /// (`Span&lt;double&gt;` against `Span&lt;int&gt;`) on the premise that the
    /// two element types could never share memory. `MemoryMarshal.Cast`
    /// disproves that without `unsafe`: it reinterprets one array's bytes as a
    /// different element type, so the two spans below ARE the same memory.
    /// SUPERTREND is the corpus's only mixed-type output pair.
    /// </summary>
    private static void CrossTypedOutputOverlapIsRejected()
    {
        var core = new Core();
        const int n = 64;
        double[] hlc = Closes(n);
        double[] shared = new double[n];

        CheckThrows<ArgumentException>(
            () => core.Supertrend(0, n - 1, hlc, hlc, hlc, 10, 3.0,
                shared.AsSpan(),
                MemoryMarshal.Cast<double, int>(shared.AsSpan())),
            "SUPERTREND's int direction output sharing memory with its real trend output is rejected");

        // Disjoint mixed-type outputs are untouched by the guard.
        OutRange r = core.Supertrend(0, n - 1, hlc, hlc, hlc, 10, 3.0, new double[n], new int[n]);
        Check(r.Count > 0, "disjoint mixed-type outputs still produce values");
    }

    /// <summary>
    /// #386 follow-up: the FLOAT overload's own aliasing check unconditionally
    /// skipped every pair once `single_precision` was set, on top of the
    /// int-vs-real skip above -- so an `int` output aliasing a `float` input
    /// (also 4 bytes, so `MemoryMarshal.Cast&lt;int,float&gt;` genuinely aliases
    /// them) went unchecked even after the double-overload fix.
    /// </summary>
    private static void FloatOverloadCrossTypedInputOutputOverlapIsRejected()
    {
        const int n = 64;
        var core = new Core();
        int[] shared = new int[n];

        CheckThrows<ArgumentException>(
            () => core.Supertrend(0, n - 1,
                MemoryMarshal.Cast<int, float>(shared),
                MemoryMarshal.Cast<int, float>(shared),
                MemoryMarshal.Cast<int, float>(shared),
                10, 3.0, new double[n], shared),
            "the float overload's int output sharing memory with its float input is rejected");

        // Disjoint float-overload mixed-type operands are untouched by the guard.
        float[] disjointF = new float[n];
        for (int i = 0; i < n; i++)
        {
            disjointF[i] = 100.0f + 10.0f * MathF.Sin(i / 7.0f);
        }
        OutRange r = core.Supertrend(0, n - 1, disjointF, disjointF, disjointF, 10, 3.0, new double[n], new int[n]);
        Check(r.Count > 0, "disjoint float-overload mixed-type operands still produce values");
    }

    /// <summary>
    /// #386: the float overload skipped the output-input guard for every REAL
    /// output, on the premise that a <c>float</c> input "cannot share memory
    /// with" a <c>double</c> output because the element widths differ. Width is
    /// no barrier -- <c>MemoryMarshal.Cast</c> lays both over one buffer in safe
    /// code -- so the body read its own half-written output and returned
    /// <c>Success</c> with wrong values, where the double overload answers
    /// <c>BadParam</c>.
    /// </summary>
    private static void FloatOverloadRealInputAliasingARealOutputIsRejected()
    {
        const int n = 64;
        var core = new Core();
        double[] shared = new double[2 * n];
        for (int i = 0; i < shared.Length; i++)
        {
            shared[i] = 100.0 + i;
        }

        // The float view spans the same bytes as the double view of the first
        // half, so input and output genuinely overlap.
        CheckThrows<ArgumentException>(
            () => core.Sma(0, n - 1,
                MemoryMarshal.Cast<double, float>(shared.AsSpan()).Slice(0, n),
                5,
                shared.AsSpan(0, n)),
            "the float overload's real input sharing memory with its real output is rejected");

        // Same shapes, disjoint buffers: the guard must not fire.
        float[] disjoint = new float[n];
        for (int i = 0; i < n; i++)
        {
            disjoint[i] = 100.0f + i;
        }
        OutRange r = core.Sma(0, n - 1, disjoint, 5, new double[n]);
        Check(r.Count > 0, "a disjoint float input and double output still produce values");
    }

    /// <summary>Every failure carries the code C would have returned, and the
    /// mapping back is TOTAL and LOSSLESS.</summary>
    /// <remarks>
    /// <para>Total: every exception the public API raises implements
    /// <see cref="ITALibFailure"/>, including the condition C cannot detect (a
    /// span too short). Anything not covered leaves a caller with a thrown
    /// object it cannot classify, which is the state this replaced.</para>
    /// <para>Lossless: no two codes share one thrown representation. That is the
    /// half the exception TYPES cannot carry — one
    /// <see cref="InvalidOperationException"/> serves both library-side codes,
    /// and the two index codes are told apart only by a ParamName string — so a
    /// check on the type alone would pass with the arms of <c>Failure()</c>
    /// swapped.</para>
    /// </remarks>
    private static void EveryFailureCarriesItsCode()
    {
        var core = new Core();
        double[] input = Closes(200);
        double[] output = new double[200];

        // Lossless, the pair the type cannot separate.
        CheckCode(RetCode.OutOfRangeStartIndex,
            () => core.Sma(-1, 50, input, 10, output), "negative startIdx carries OutOfRangeStartIndex");
        CheckCode(RetCode.OutOfRangeEndIndex,
            () => core.Sma(50, 10, input, 10, output), "endIdx < startIdx carries OutOfRangeEndIndex");

        // The rest of the batch tier's vocabulary.
        CheckCode(RetCode.BadParam,
            () => core.Sma(0, 50, input, 0, output), "an out-of-range period carries BadParam");
        CheckCode(RetCode.BadParam,
            () => core.Macd(0, 199, input, 12, 26, 9, output, output, new double[200]),
            "two outputs sharing one buffer carries BadParam");

        // The condition C has no code for. It reports the code C answers for an
        // absent argument it CAN detect, so the mapping stays total.
        CheckCode(RetCode.BadParam,
            () => core.Sma(0, 199, input, 10, new double[3]), "a short output carries BadParam");

        // Streaming's one recoverable condition, which is why it has a code.
        int lookback = core.SmaLookback(30);
        CheckCode(RetCode.InsufficientHistory,
            () => core.SmaOpen(new double[lookback], 30), "a short history carries InsufficientHistory");
        CheckThrows<InsufficientHistoryException>(
            () => core.SmaOpen(new double[lookback], 30), "a short history is still typed");

        // ...and the REST of the streaming tier, which is a separate reject
        // ladder from the batch one. Totality is a property of every failure the
        // library raises, not of the tier someone happened to convert first.
        CheckCode(RetCode.InsufficientHistory,
            () => core.SmaOpen(ReadOnlySpan<double>.Empty, 30),
            "an empty history carries InsufficientHistory");
        CheckCode(RetCode.BadParam,
            () => core.SmaOpen(input, 0),
            "an out-of-range period on a stream open carries BadParam");

        // The numbers the cross-language harness compares. Hardcoded, because
        // asking the enum for its own value would prove nothing.
        Check((int)RetCode.Success == 0, "Success is 0");
        Check((int)RetCode.BadParam == 2, "BadParam is 2");
        Check((int)RetCode.AllocErr == 3, "AllocErr is 3");
        Check((int)RetCode.OutOfRangeStartIndex == 12, "OutOfRangeStartIndex is 12");
        Check((int)RetCode.OutOfRangeEndIndex == 13, "OutOfRangeEndIndex is 13");
        Check((int)RetCode.InsufficientHistory == 17, "InsufficientHistory is 17");
        Check((int)RetCode.InternalError == 5000, "InternalError is 5000");

        // rB8 past the guard: no shipped guard is reachable, so the mappers both
        // tiers throw through.
        foreach (var e in new[] { Core.Failure("SMA", RetCode.InternalError),
                                  Core.StreamFailure("SMA", "Update", RetCode.InternalError) })
            Check(e is TALibInvalidOperationException f && f.RetCode == RetCode.InternalError,
                "an internal error is a TALibInvalidOperationException carrying InternalError, not "
                    + e.GetType().Name);

        // Non-vacuity: the cases above have to REACH every code the batch and
        // streaming tiers can produce, or a member could stop being emitted
        // anywhere and nothing here would move. AllocErr and InternalError are
        // the two exceptions — one is unreachable here (#178) and the other
        // needs a corrupted CIRCBUF size — so they are named rather than
        // silently excluded.
        var expected = new HashSet<RetCode>
        {
            RetCode.OutOfRangeStartIndex, RetCode.OutOfRangeEndIndex,
            RetCode.BadParam, RetCode.InsufficientHistory,
        };
        Check(_seenCodes.SetEquals(expected),
            "the probes reached exactly " + string.Join(",", expected)
                + " (got " + string.Join(",", _seenCodes) + ")");
    }

    private static readonly HashSet<RetCode> _seenCodes = new();

    /// <summary>The call must throw, the throw must carry a code, and it must be
    /// this one.</summary>
    private static void CheckCode(RetCode expected, Action body, string what)
    {
        _checks++;
        try
        {
            body();
            _failures++;
            Console.WriteLine("  FAIL: " + what + " (no exception thrown)");
        }
        catch (Exception e)
        {
            if (e is not ITALibFailure f)
            {
                _failures++;
                Console.WriteLine("  FAIL: " + what + " (" + e.GetType().FullName
                    + " carries no RetCode)");
                return;
            }
            if (f.RetCode != expected)
            {
                _failures++;
                Console.WriteLine("  FAIL: " + what + " (carried " + f.RetCode + ")");
                return;
            }
            _seenCodes.Add(f.RetCode);
        }
    }

    /// <summary>A partial overlap is C#'s own check and the last one made: an index
    /// fault on the same call answers its own code.</summary>
    private static void APartialOverlapIsCheckedLast()
    {
        var core = new Core();
        double[] buf = Closes(300);
        CheckCode(RetCode.OutOfRangeStartIndex,
            () => core.Sma(-1, 199, buf.AsSpan(0, 200), 10, buf.AsSpan(1, 200)),
            "a partial overlap and a negative startIdx");
        CheckCode(RetCode.OutOfRangeEndIndex,
            () => core.Sma(50, 10, buf.AsSpan(0, 200), 10, buf.AsSpan(1, 200)),
            "a partial overlap and endIdx below startIdx");
        CheckCode(RetCode.BadParam,
            () => core.Sma(0, 199, buf.AsSpan(0, 200), 10, buf.AsSpan(1, 200)),
            "a partial overlap alone");
    }

    /// <summary>
    /// An output is absent when its span is empty, a null array included, and
    /// the call is refused before any length is looked at: on a range that
    /// produces nothing, and on a history too short to open. One element is
    /// enough for both controls, which is what tells this from the length rule.
    /// </summary>
    private static void AnEmptyOutputIsAnAbsentOne()
    {
        var core = new Core();
        double[] input = Closes(252);
        const int period = 253;
        Check(core.AccbandsLookback(period) > 251,
            "the probe needs a lookback past the range, or it proves nothing");

        CheckCode(RetCode.BadParam,
            () => core.Accbands(0, 251, input, input, input, period,
                      new double[0], new double[0], new double[0]),
            "empty outputs on a range that produces nothing");
        CheckCode(RetCode.BadParam,
            () => core.Accbands(0, 251, input, input, input, period, default, default, default),
            "null outputs on a range that produces nothing");
        CheckCode(RetCode.BadParam,
            () => core.Accbands(0, 251, input, input, input, period,
                      new double[1], new double[0], new double[1]),
            "one empty output among three");
        Check(core.Accbands(0, 251, input, input, input, period,
                  new double[1], new double[1], new double[1]).Count == 0,
            "one element each is enough when nothing is produced");

        int stEnd = core.SupertrendLookback(10, 3.0) - 1;
        CheckCode(RetCode.BadParam,
            () => core.Supertrend(0, stEnd, input, input, input, 10, 3.0, new double[1], new int[0]),
            "an empty integer output");

        int mamaEnd = core.MamaLookback(0.5, 0.05) - 1;
        CheckCode(RetCode.BadParam,
            () => core.Mama(0, mamaEnd, input, 0.5, 0.05, new double[1], default),
            "an empty outFAMA");
        Check(core.Mama(0, mamaEnd, input, 0.5, 0.05, new double[1], new double[1]).Count == 0,
            "one element each is enough for MAMA too");

        double[] history = Closes(core.AccbandsLookback(20));
        CheckCode(RetCode.BadParam,
            () => core.AccbandsOpenAndFill(history, history, history, 20,
                      new double[0], new double[0], new double[0]),
            "OpenAndFill: empty outputs on a history too short to open");
        CheckCode(RetCode.BadParam,
            () => core.AccbandsOpenAndFill(history, history, history, 20, default, default, default),
            "OpenAndFill: null outputs on a history too short to open");
        CheckCode(RetCode.InsufficientHistory,
            () => core.AccbandsOpenAndFill(history, history, history, 20,
                      new double[1], new double[1], new double[1]),
            "OpenAndFill: one element each reaches the history check");

        // One array as two outputs is still one buffer.
        var both = new double[252];
        CheckCode(RetCode.BadParam,
            () => core.Mama(0, 251, input, 0.5, 0.05, both, both),
            "one array as outMAMA and outFAMA is rejected");
        CheckCode(RetCode.BadParam,
            () => core.AccbandsOpenAndFill(input, input, input, 20, both, both, new double[252]),
            "OpenAndFill: one array as two outputs is rejected");
    }

    /// <summary>The index rules outrank the buffer rules on the output side too.
    /// An empty span is C#'s only spelling of an absent buffer: a null array
    /// converts to one.</summary>
    private static void AnIndexFaultOutranksAnEmptyOutput()
    {
        var core = new Core();
        double[] input = Closes(200);

        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(50, 10, input, 10, Span<double>.Empty),
            "endIdx < startIdx outranks an empty output", "endIdx");
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(-1, 199, input, 10, Span<double>.Empty),
            "a negative startIdx outranks an empty output", "startIdx");
        CheckThrows<ArgumentOutOfRangeException>(
            () => core.Sma(0, Core.IndexMax + 1, input, 10, Span<double>.Empty),
            "an endIdx above IndexMax outranks an empty output", "endIdx");
        // Control: with the indices valid, the empty output IS the diagnosis.
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, input, 10, Span<double>.Empty),
            "a valid range still reports the empty output", "SMA", "outReal");
    }

    /// <summary>A bad optional parameter outranks an empty or undersized buffer,
    /// on either side of the call.</summary>
    private static void ABadParameterOutranksAnEmptyBuffer()
    {
        var core = new Core();
        double[] input = Closes(200);
        var output = new double[200];

        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, input, 0, Span<double>.Empty),
            "a bad period outranks an empty output", "SMA", "bad parameter");
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, input.AsSpan(0, 50), 0, output),
            "a bad period outranks an undersized input", "SMA", "bad parameter");
        // Control: with the period valid, the buffer IS the diagnosis.
        CheckThrows<ArgumentException>(
            () => core.Sma(0, 199, input.AsSpan(0, 50), 10, output),
            "a valid period still reports the short input", "SMA", "inReal");
    }

    /// <summary>
    /// A C# enum is not a closed domain: <c>(MAType)999</c> is a value a caller can
    /// pass, and it must be a parameter rejection, not a fall-through in the
    /// function's dispatch.
    /// </summary>
    private static void AnOutOfDomainMATypeIsABadParameter()
    {
        var core = new Core();
        double[] input = Closes(200);
        var o1 = new double[200];
        var o2 = new double[200];
        var o3 = new double[200];
        var inputF = new float[200];
        for (int i = 0; i < inputF.Length; i++)
        {
            inputF[i] = (float)input[i];
        }

        foreach (int raw in new[] { 999, -1, (int)Enum.GetValues<MAType>()[^1] + 1 })
        {
            var t = (MAType)raw;
            Check(core.MaLookback(10, t) == -1 && core.BbandsLookback(20, 2.0, 2.0, t) == -1,
                $"(MAType){raw}: the lookback answers -1");
            CarriesBadParam(() => core.Ma(0, 199, input, 10, t, o1), $"Ma((MAType){raw})");
            CheckThrows<ArgumentException>(
                () => core.Ma(0, 199, input, 10, t, o1), $"Ma((MAType){raw}) names the parameter fault",
                "MA", "bad parameter");
            CarriesBadParam(() => core.Ma(0, 199, inputF, 10, t, o1), $"Ma(float, (MAType){raw})");
            CarriesBadParam(
                () => core.Bbands(0, 199, input, 20, 2.0, 2.0, t, o1, o2, o3), $"Bbands((MAType){raw})");
            CheckThrows<ArgumentException>(
                () => core.Bbands(0, 199, input, 20, 2.0, 2.0, t, o1, o2, o3),
                $"Bbands((MAType){raw}) names the parameter fault", "BBANDS", "bad parameter");
        }
        // Control: the last member of the domain is accepted by both.
        var last = Enum.GetValues<MAType>()[^1];
        Check(core.Ma(0, 199, input, 10, last, o1).Count > 0
              && core.Bbands(0, 199, input, 20, 2.0, 2.0, last, o1, o2, o3).Count > 0,
            "the highest defined MAType is accepted");
    }

    /* Not CheckCode: its seen-code set is a reach floor these probes must not satisfy. */
    private static void CarriesBadParam(Action body, string what)
    {
        _checks++;
        try
        {
            body();
            _failures++;
            Console.WriteLine("  FAIL: " + what + " (no exception thrown)");
        }
        catch (Exception e)
        {
            if ((e as ITALibFailure)?.RetCode != RetCode.BadParam)
            {
                _failures++;
                Console.WriteLine("  FAIL: " + what + " (threw " + e.GetType().FullName + ": " + e.Message + ")");
            }
        }
    }

    /// <summary>The metadata path reaches the same guard: <c>Call</c> goes
    /// through the public overload, so an undersized buffer bound to a
    /// <see cref="ParamHolder"/> is named the same way.</summary>
    private static void TheMetadataPathIsGuardedToo()
    {
        double[] input = Closes(200);
        ParamHolder h = FunctionCatalog.Default["SMA"].CreateCall(Core.Default)
            .SetInput(0, input).SetOptInput(0, 10).SetOutput(0, new double[3]);

        CheckThrows<ArgumentException>(
            () => h.Call(0, 199), "ParamHolder.Call is guarded too", "SMA", "outReal", "3", "191");
        h.SetOutput(0, new double[200]);
        Check(h.Call(0, 199).Count == 191, "the same call with a sized output succeeds");
    }

    public static int Run()
    {
        MaxWithKnownOutputs();
        BegIdxEqualsLookback();
        CmoLeavesTheTailUntouched();
        ShortRangeIsAnEmptySuccessNotAnException();
        MisuseThrowsTheDocumentedException();
        UndersizedOutputIsRejected();
        UndersizedInputIsRejected();
        MismatchedInputLengthsAreRejected();
        TheLengthBoundFromBothSides();
        ARejectedCallWritesNothing();
        TheCoreStillOwnsItsOwnDiagnoses();
        AnIndexFaultOutranksAnEmptyOutput();
        ABadParameterOutranksAnEmptyBuffer();
        AnOutOfDomainMATypeIsABadParameter();
        TheMetadataPathIsGuardedToo();
        EachOutputIsCheckedSeparately();
        IntegerOutputsAreChecked();
        FloatOverloadIsCheckedToo();
        AnUnreadLegIsCheckedLikeAnyOther();
        AnEndIdxPastTheInputIsRejectedEvenProducingNothing();
        OverlappingBuffersAreRejected();
        CrossTypedOutputOverlapIsRejected();
        FloatOverloadCrossTypedInputOutputOverlapIsRejected();
        FloatOverloadRealInputAliasingARealOutputIsRejected();
        NoUnguardedTierOnThePublicSurface();
        FloatOverloadHasTheSameShape();
        OutRangeValueSemantics();
        PadLinesTheOutputUpWithTheInput();
        PadPutsRealOutputsOnTheirBars();
        IntegerSentinelSelectsTheDocumentedDefault();
        EveryFailureCarriesItsCode();
        AnEmptyOutputIsAnAbsentOne();
        APartialOverlapIsCheckedLast();

        if (_failures == 0)
        {
            Console.WriteLine($"BatchApiTest: ALL PASS ({_checks} checks)");
            return 0;
        }
        Console.WriteLine($"BatchApiTest: {_failures} of {_checks} checks FAILED");
        return 1;
    }
}
