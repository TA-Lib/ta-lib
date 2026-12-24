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
 *  081626 MF,CC  First Version — the streaming API's C# contract.
 */

/* Hand-written test; ta_codegen never opens this file. */

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Reflection.Emit;
using System.Runtime.InteropServices;
using TALib;
using TALib.Metadata;

namespace TALib.Test;

/// <summary>
/// The streaming API's contract: what a C# caller may rely on from a stream
/// handle, and which misuses throw what.
/// </summary>
/// <remarks>
/// <para>Numerical correctness is NOT this file's job. <c>ta_regtest --codegen</c>
/// proves every streamed bar bit-identical to the batch tier for all catalogued
/// streaming functions, in-process, against the same inputs — a far stronger
/// check than anything expressible here. What this file pins is the surface a
/// C# caller touches and the promises the XML docs make, neither of which any
/// cross-language harness ever sees.</para>
/// <para>Framework-free, like the other suites: a plain <c>Run()</c>, no test
/// dependency in the shipped library.</para>
/// <para><b>Every count comes from <see cref="FunctionCatalog.Default"/>, never
/// from a literal.</b> The synthetic-function gate injects extra functions into
/// the generator's input tree and regenerates, so a hardcoded corpus size here
/// would break the build before any gate leg ran — which is exactly how the
/// Java suite's pinned count once behaved.</para>
/// </remarks>
public static class StreamApiTest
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

    /* A gently trending, non-monotonic series: enough shape that a windowed
     * indicator produces distinct values, so the "did anything actually move"
     * assertions below are not satisfied by a constant. */
    private static double[] Closes(int n)
    {
        var v = new double[n];
        for (int i = 0; i < n; i++)
        {
            v[i] = 100.0 + (i * 0.37) + (8.0 * Math.Sin(i * 0.21)) + (2.0 * Math.Sin(i * 1.7));
        }
        return v;
    }

    private static long Bits(double d) => BitConverter.DoubleToInt64Bits(d);

    /* ------------------------------------------------------------------ */

    /* A combination only the lookback refuses outranks a short history, an
       empty one included (docs/spec-conformance.md, footnote [4]). */
    private static void ARefusedCombinationOutranksAShortHistory()
    {
        var core = new Core();
        double[] c = Closes(300);
        double[] periods = new double[c.Length];
        Array.Fill(periods, 10.0);
        double[] none = Array.Empty<double>();
        foreach (var (what, body) in new (string, Action)[]
        {
            ("FRAMA open, odd period", () => core.FramaOpen(c, c, 17)),
            ("FRAMA open, odd period, empty history", () => core.FramaOpen(none, none, 17)),
            ("SQZMOM open, factors out of order", () => core.SqzmomOpen(c, c, c, 20, 2.0, 20, 1.0, 1.5, 1.0)),
            ("SQZMOM open, factors out of order, empty history", () => core.SqzmomOpen(none, none, none, 20, 2.0, 20, 1.0, 1.5, 1.0)),
            ("MAVP open, minimum above maximum", () => core.MavpOpen(c, periods, 30, 2, MAType.SMA)),
            ("MAVP open, minimum above maximum, empty history", () => core.MavpOpen(none, none, 30, 2, MAType.SMA)),
        })
        {
            ThrowsBadParam(what, body);
        }
    }

    /// <summary>A stream tracks the batch call bar for bar.</summary>
    private static void StreamMatchesBatch()
    {
        var core = new Core();
        double[] closes = Closes(300);
        const int period = 14;

        int lookback = core.SmaLookback(period);
        var history = closes[..(lookback + 1)];
        Core.SmaStream s = core.SmaOpen(history, period);

        // Open seeds the value at the last history bar.
        var batch0 = new double[closes.Length];
        OutRange r0 = core.Sma(0, lookback, closes, period, batch0);
        Check(Bits(s.Value) == Bits(batch0[r0.Count - 1]), "open seeds Value from the last history bar");

        int moved = 0;
        for (int t = lookback + 1; t < closes.Length; t++)
        {
            double streamed = s.Update(closes[t]);

            var batch = new double[closes.Length];
            OutRange r = core.Sma(0, t, closes, period, batch);
            double expected = batch[r.Count - 1];

            if (Bits(streamed) != Bits(expected))
            {
                Check(false, $"Update at bar {t} is bit-identical to batch(0,{t})");
                return;
            }
            if (t > lookback + 1 && Bits(streamed) != Bits(s.Value))
            {
                Check(false, $"Value equals the last Update at bar {t}");
                return;
            }
            moved++;
        }
        Check(moved > 0, "the Update sweep ran at least one bar");
        Check(true, $"Update tracks batch bit-for-bit over {moved} bars");
    }

    /// <summary>Peek evaluates without committing.</summary>
    private static void PeekDoesNotCommit()
    {
        var core = new Core();
        double[] closes = Closes(120);
        const int period = 10;
        int lookback = core.SmaLookback(period);

        Core.SmaStream s = core.SmaOpen(closes[..(lookback + 1)], period);
        double before = s.Value;

        double peeked = s.Peek(closes[lookback + 1]);
        Check(Bits(s.Value) == Bits(before), "Peek leaves Value untouched");

        double committed = s.Update(closes[lookback + 1]);
        Check(Bits(peeked) == Bits(committed), "Peek returns exactly what the next Update returns");
        Check(Bits(s.Value) != Bits(before), "Update does move Value (the Peek check above is not vacuous)");

        double p1 = s.Peek(closes[lookback + 2]);
        double p2 = s.Peek(closes[lookback + 2]);
        Check(Bits(p1) == Bits(p2), "Peek is idempotent");
    }

    /// <summary>Clone forks: both halves evolve independently.</summary>
    private static void CloneIsAnIndependentDeepCopy()
    {
        var core = new Core();
        double[] closes = Closes(160);
        const int period = 12;
        int lookback = core.SmaLookback(period);

        Core.SmaStream a = core.SmaOpen(closes[..(lookback + 1)], period);
        for (int t = lookback + 1; t < 60; t++)
        {
            a.Update(closes[t]);
        }

        Core.SmaStream b = a.Clone();
        Check(Bits(a.Value) == Bits(b.Value), "a Clone starts at the same value");

        // Drive them on DIFFERENT bars. A shallow copy of the ring would let
        // one leak into the other.
        int diverged = 0;
        for (int t = 60; t < closes.Length; t++)
        {
            double ua = a.Update(closes[t]);
            double ub = b.Update(closes[t] + 25.0);
            if (Bits(ua) != Bits(ub))
            {
                diverged++;
            }
        }
        Check(diverged > 0, "the two halves genuinely diverged (the fork test is not vacuous)");

        // And the original still matches a stream that never forked.
        Core.SmaStream fresh = core.SmaOpen(closes[..(lookback + 1)], period);
        for (int t = lookback + 1; t < closes.Length; t++)
        {
            fresh.Update(closes[t]);
        }
        Check(Bits(a.Value) == Bits(fresh.Value), "forking did not disturb the original");
    }

    /// <summary>OpenAndFill writes the whole history and reports its range.</summary>
    private static void OpenAndFillMatchesBatch()
    {
        var core = new Core();
        double[] closes = Closes(200);
        const int period = 20;

        var batch = new double[closes.Length];
        OutRange br = core.Sma(0, closes.Length - 1, closes, period, batch);

        var filled = new double[closes.Length];
        Core.SmaStream s = core.SmaOpenAndFill(closes, period, filled);

        Check(s.OutRange.BegIdx == br.BegIdx && s.OutRange.Count == br.Count,
              "OutRange equals the batch OutRange");
        Check(!s.OutRange.IsEmpty, "a filled range is not empty");

        bool same = true;
        for (int i = 0; i < br.Count; i++)
        {
            if (Bits(filled[i]) != Bits(batch[i]))
            {
                same = false;
            }
        }
        Check(same, "the filled array is bit-identical to batch(0, n-1)");

        // A plain open fills nothing, but it warmed over the same bars — so it
        // reports the same range (issue #241). Nothing a stream can produce is
        // empty any more; a successful open writes at least one value.
        Core.SmaStream plain = core.SmaOpen(closes, period);
        Check(plain.OutRange.BegIdx == br.BegIdx && plain.OutRange.Count == br.Count,
              "a plain Open reports the range it warmed over");
        Check(Bits(plain.Value) == Bits(s.Value), "both openers agree on the current value");
    }

    /// <summary>MAVP's bank reads every slot's history from one shared tape: it
    /// stays bit-identical to batch on every MAType, through Peek, OpenAndFill
    /// and a Clone.</summary>
    /// <remarks>The fork runs to the end before its original moves: fed in
    /// lockstep, two handles sharing a tape both write each bar before reading
    /// and never disagree. A band whose deepest lag is a power of two (SMA over
    /// [5, 33], KAMA over [2, 32]) is the one a tape sized AT the lag rather
    /// than above it gets wrong.</remarks>
    private static void MavpBankMatchesBatchOnEveryMaType()
    {
        var core = new Core();
        double[] closes = Closes(1200);
        int n = closes.Length;
        var periods = new double[n];
        foreach (MAType ma in Enum.GetValues<MAType>())
        {
            if (ma == MAType.DEFAULT)
            {
                continue;
            }
            foreach (var (min, max) in new[] { (2, 8), (2, 32), (5, 33) })
            {
                for (int t = 0; t < n; t++)
                {
                    periods[t] = min + (t % (max - min + 3)) - 1;
                }
                var batch = new double[n];
                OutRange r = core.Mavp(0, n - 1, closes, periods, min, max, ma, batch);
                int lb = r.BegIdx;
                string what = $"MAVP {ma} [{min}, {max}]";

                bool Step(Core.MavpStream h, int t)
                {
                    double pk = h.Peek(closes[t], periods[t]);
                    double up = h.Update(closes[t], periods[t]);
                    return Bits(pk) == Bits(up) && Bits(up) == Bits(batch[t - lb]);
                }

                Core.MavpStream s = core.MavpOpen(closes[..(lb + 1)], periods[..(lb + 1)], min, max, ma);
                bool ok = Bits(s.Value) == Bits(batch[0]);
                int mid = (lb + 1 + n) / 2;
                for (int t = lb + 1; ok && t < mid; t++)
                {
                    ok = Step(s, t);
                }
                Check(ok, what + ": Open, then Peek and Update, track batch");
                Core.MavpStream fork = s.Clone();
                for (int t = mid; ok && t < n; t++)
                {
                    ok = Step(fork, t);
                }
                Check(ok, what + ": the fork tracks batch");
                for (int t = mid; ok && t < n; t++)
                {
                    ok = Step(s, t);
                }
                Check(ok, what + ": the original tracks batch after its fork ran ahead");

                var filled = new double[r.Count];
                Core.MavpStream f = core.MavpOpenAndFill(closes, periods, min, max, ma, filled);
                bool same = Bits(f.Value) == Bits(batch[r.Count - 1]);
                for (int i = 0; i < r.Count; i++)
                {
                    same &= Bits(filled[i]) == Bits(batch[i]);
                }
                Check(same, what + ": OpenAndFill is bit-identical to batch");
                _mavpConfigs++;
            }
        }
    }

    private static int _mavpConfigs;

    /// <summary>#241: feed a stream N bars by any mixture of opener and updates
    /// and its <c>OutRange</c> is the batch range over those same N bars.</summary>
    private static void OutRangeTracksTheBatchRange()
    {
        var core = new Core();
        double[] closes = Closes(200);
        const int period = 20;
        int lb = core.SmaLookback(period);

        // Every warm-up length from the shortest legal one up, each brought to
        // the full series by Update: the range must not depend on where the
        // opener stopped and the updates took over.
        foreach (int warm in new[] { lb + 1, lb + 7, closes.Length / 2, closes.Length })
        {
            var batch = new double[closes.Length];
            OutRange br = core.Sma(0, closes.Length - 1, closes, period, batch);
            Core.SmaStream s = core.SmaOpen(closes[..warm], period);
            Check(s.OutRange.BegIdx == lb && s.OutRange.Count == warm - lb,
                  $"Open({warm}) reports (lookback, {warm} - lookback)");
            for (int t = warm; t < closes.Length; t++)
            {
                OutRange before = s.OutRange;
                s.Peek(closes[t]);
                Check(s.OutRange.Count == before.Count, "Peek does not commit a bar");
                s.Update(closes[t]);
                Check(s.OutRange.BegIdx == before.BegIdx && s.OutRange.Count == before.Count + 1,
                      "Update adds exactly one to Count and leaves BegIdx alone");
            }
            Check(s.OutRange.BegIdx == br.BegIdx && s.OutRange.Count == br.Count,
                  $"Open({warm}) + updates == the batch range");
        }

        // A history shorter than the bank's shared anchor is InsufficientHistory,
        // not a handle carrying a nonsense range (#241). Honest about scope:
        // MAVP rejects at its own-lookback precheck, which predates #241, so
        // this passes with or without the post-clamp re-check 96d1052f8 added —
        // measured. Outside Rust that re-check is unreachable from the public
        // API, and the anchored _OpenInternal seam cannot be driven out of its
        // startIdx <= endIdx contract safely. It is gated in the generator, by
        // identity_anchor_clamps_before_it_rechecks_in_every_backend. What this
        // asserts is the public contract around it.
        try
        {
            core.MavpOpen(closes[..10], closes[..10], 1, 30, MAType.SMA);
            Check(false, "MavpOpen on a history shorter than the bank's anchor must throw");
        }
        catch (InsufficientHistoryException)
        {
            Check(true, "MavpOpen rejects an anchor past the history");
        }
        // The positive half, so this is not a rejection sweep.
        {
            int mavpLb = core.MavpLookback(1, 30, MAType.SMA);
            var px = closes[..(mavpLb + 3)];
            Core.MavpStream mv = core.MavpOpen(px, px, 1, 30, MAType.SMA);
            Check(mv.OutRange.BegIdx == mavpLb && mv.OutRange.Count == 3,
                  "MavpOpen just past its anchor reports (lookback, 3)");
        }

        // A clone forks: its own updates extend only itself.
        Core.SmaStream a = core.SmaOpen(closes, period);
        Core.SmaStream b = a.Clone();
        Check(b.OutRange.BegIdx == a.OutRange.BegIdx && b.OutRange.Count == a.OutRange.Count,
              "Clone carries the range verbatim");
        b.Update(closes[^1]);
        Check(b.OutRange.Count == a.OutRange.Count + 1, "the clone's update extends only the clone");
    }

    /// <summary>The documented rejections, with the documented types.</summary>
    private static void MisuseThrowsTheDocumentedException()
    {
        var core = new Core();
        double[] closes = Closes(100);
        const int period = 30;
        int lookback = core.SmaLookback(period);

        // Exactly `lookback` bars is one short: no output is defined.
        CheckThrows<InsufficientHistoryException>(
            () => core.SmaOpen(closes[..lookback], period),
            "history of exactly `lookback` bars throws InsufficientHistoryException");

        // ...and one more bar is enough.
        _checks++;
        try
        {
            core.SmaOpen(closes[..(lookback + 1)], period);
        }
        catch (Exception e)
        {
            _failures++;
            Console.WriteLine("  FAIL: lookback + 1 bars must open (threw " + e.GetType().Name + ")");
        }

        // The typed exception is catchable as ArgumentException too, which is
        // what lets a caller treat every open rejection uniformly if it wants.
        CheckThrows<ArgumentException>(
            () => core.SmaOpen(closes[..lookback], period),
            "InsufficientHistoryException is an ArgumentException");

        // A parameter outside its documented range is a plain ArgumentException.
        CheckThrows<ArgumentException>(
            () => core.SmaOpen(closes, 0),
            "an out-of-range period throws ArgumentException");

        // The message carries the stable "<NAME> open: " prefix, and the counts.
        ShortHistoryMessage(() => core.SmaOpen(closes[..lookback], period),
            "SMA open: history has length " + lookback + ", needs " + (lookback + 1));
        // The dispatch tier converts the code on its own frame.
        int maLb = core.MaLookback(10, MAType.EMA);
        ShortHistoryMessage(() => core.MaOpenAndFill(closes[..maLb], 10, MAType.EMA, new double[closes.Length]),
            "MA openAndFill: history has length " + maLb + ", needs " + (maLb + 1));
    }

    private static void ShortHistoryMessage(Action open, string want)
    {
        _checks++;
        try
        {
            open();
            _failures++;
            Console.WriteLine("  FAIL: expected a short-history rejection: " + want);
        }
        catch (InsufficientHistoryException e)
        {
            if (!e.Message.StartsWith(want + " (Parameter '", StringComparison.Ordinal) || e.ParamName != "inReal")
            {
                _failures++;
                Console.WriteLine("  FAIL: short-history message \"" + e.Message + "\", expected \"" + want
                                  + "\" naming the history");
            }
        }
    }

    /// <summary>OpenAndFill refuses to write through an array it also reads.</summary>
    private static void OpenAndFillRejectsAliasing()
    {
        var core = new Core();
        double[] closes = Closes(120);

        CheckThrows<ArgumentException>(
            () => core.SmaOpenAndFill(closes, 14, closes),
            "output aliasing the input is rejected");

        // A distinct array of the same length is fine — so the rejection above
        // is about identity, not about size.
        _checks++;
        try
        {
            core.SmaOpenAndFill(closes, 14, new double[closes.Length]);
        }
        catch (Exception e)
        {
            _failures++;
            Console.WriteLine("  FAIL: a distinct output array must be accepted (threw " + e.GetType().Name + ")");
        }
    }

    /// <summary>
    /// #386: the streaming aliasing guard had the same cross-typed-pair hole as
    /// the batch one. `MemoryMarshal.Cast` reinterprets one array's bytes as a
    /// different element type without `unsafe`, so the two spans below are the
    /// SAME memory. SUPERTREND is the corpus's only mixed-type output pair.
    /// </summary>
    private static void CrossTypedOpenAndFillOverlapIsRejected()
    {
        var core = new Core();
        double[] hlc = Closes(64);
        double[] shared = new double[64];

        CheckThrows<ArgumentException>(
            () => core.SupertrendOpenAndFill(hlc, hlc, hlc, 10, 3.0,
                shared.AsSpan(),
                MemoryMarshal.Cast<double, int>(shared.AsSpan())),
            "SupertrendOpenAndFill's int direction output sharing memory with its real trend output is rejected");
    }

    /// <summary>
    /// A partial overlap is C#'s own check, so it must not change which code a
    /// call with another fault gets: it runs after the history check, where C
    /// and Java, which cannot see it, answer InsufficientHistory. The same buffer,
    /// one start address as C compares, is every language's rule and stays ahead.
    /// </summary>
    private static void APartialOverlapIsCheckedAfterTheHistory()
    {
        var core = new Core();
        double[] buf = Closes(120);
        int lb = core.SmaLookback(30);

        // Output on input.
        CheckRetCode(() => core.SmaOpenAndFill(buf.AsSpan(0, lb), 30, buf.AsSpan(1, lb)),
            RetCode.InsufficientHistory, "a partial overlap on a history too short to open");
        CheckRetCode(() => core.SmaOpenAndFill(buf.AsSpan(0, lb + 10), 30, buf.AsSpan(1, lb + 10)),
            RetCode.BadParam, "a partial overlap on a history long enough to open");
        CheckRetCode(() => core.SmaOpenAndFill(buf.AsSpan(0, lb), 30, buf.AsSpan(0, 5)),
            RetCode.BadParam, "an output starting on the input, short history");

        // The hand-rolled MA opener carries the same split.
        int maLb = core.MaLookback(30, MAType.EMA);
        CheckRetCode(() => core.MaOpenAndFill(buf.AsSpan(0, maLb), 30, MAType.EMA, buf.AsSpan(1, maLb)),
            RetCode.InsufficientHistory, "MA: a partial overlap on a history too short to open");
        CheckRetCode(() => core.MaOpenAndFill(buf.AsSpan(0, maLb), 30, MAType.EMA, buf.AsSpan(0, 5)),
            RetCode.BadParam, "MA: an output starting on the input, short history");

        // Output on output.
        double[] hlc = Closes(64);
        double[] outs = new double[200];
        int acLb = core.AccbandsLookback(20);
        double[] shortHlc = Closes(acLb);
        CheckRetCode(() => core.AccbandsOpenAndFill(shortHlc, shortHlc, shortHlc, 20,
                outs.AsSpan(0, 50), outs.AsSpan(1, 50), outs.AsSpan(100, 50)),
            RetCode.InsufficientHistory, "two outputs overlapping in part, short history");
        CheckRetCode(() => core.AccbandsOpenAndFill(hlc, hlc, hlc, 20,
                outs.AsSpan(0, 50), outs.AsSpan(1, 50), outs.AsSpan(100, 50)),
            RetCode.BadParam, "two outputs overlapping in part, history long enough");
        CheckRetCode(() => core.AccbandsOpenAndFill(shortHlc, shortHlc, shortHlc, 20,
                outs.AsSpan(0, 50), outs.AsSpan(0, 40), outs.AsSpan(100, 50)),
            RetCode.BadParam, "two outputs starting at one address, short history");

        // Cross-typed: an int output laid over a real input from its second element.
        int dojiLb = core.CdldojiLookback();
        double[] ohlc = Closes(dojiLb + 40);
        CheckRetCode(() => core.CdldojiOpenAndFill(ohlc.AsSpan(0, dojiLb), ohlc.AsSpan(0, dojiLb),
                ohlc.AsSpan(0, dojiLb), ohlc.AsSpan(0, dojiLb),
                MemoryMarshal.Cast<double, int>(ohlc.AsSpan(1, dojiLb))),
            RetCode.InsufficientHistory, "an int output over a real input in part, short history");
    }

    /// <summary>Empty spans — which is what a null array becomes — are named.</summary>
    /// <remarks>The public openers are the only place this is checked — the
    /// composition seam and the internal cores are reached only with arrays the
    /// generator created, so a check there would be dead weight.</remarks>
    private static void NullArgumentsAreNamed()
    {
        var core = new Core();
        double[] closes = Closes(120);
        var outReal = new double[closes.Length];

        // A span cannot be null, so a null array arrives as an empty one and
        // there is one condition here, not two: the history is empty, which is
        // a short history (rule rS7).
        CheckThrows<InsufficientHistoryException>(
            () => core.SmaOpen(null!, 14),
            "SmaOpen(null) throws InsufficientHistoryException");
        CheckThrows<InsufficientHistoryException>(
            () => core.SmaOpen(Array.Empty<double>(), 14),
            "SmaOpen(empty) throws InsufficientHistoryException");
        CheckThrows<InsufficientHistoryException>(
            () => core.SmaOpenAndFill(null!, 14, outReal),
            "SmaOpenAndFill with a null input throws InsufficientHistoryException");

        CheckRetCode(() => core.SmaOpen(Array.Empty<double>(), 14),
                     RetCode.InsufficientHistory,
                     "SmaOpen(empty) carries InsufficientHistory");

        // It names the offending parameter. An empty history is answered after
        // every argument check, so with an absent output too it is the output
        // this call reports.
        _checks++;
        try
        {
            core.SmaOpenAndFill(null!, 14, null!);
            _failures++;
            Console.WriteLine("  FAIL: expected an absent-output rejection");
        }
        catch (ArgumentException e)
        {
            if (e.ParamName != "outReal")
            {
                _failures++;
                Console.WriteLine($"  FAIL: reported \"{e.ParamName}\", expected \"outReal\"");
            }
            if ((e as ITALibFailure)?.RetCode != RetCode.BadParam)
            {
                _failures++;
                Console.WriteLine("  FAIL: the empty history pre-empted an absent output");
            }
        }
    }

    /// <summary>A history one bar longer than the index domain holds.</summary>
    /// <remarks>The span claims that length over a single element, so nothing
    /// is allocated. It is safe only while the opener refuses the length before
    /// it reads a bar, which is the order under test.</remarks>
    private static void AHistoryPastTheIndexDomainIsAnIndexFault()
    {
        var core = new Core();
        double one = 100.0;
        var outReal = new double[8];
        int tooLong = Core.IndexMax + 2;

        for (int leg = 0; leg < 3; leg++)
        {
            string what = leg == 0 ? "SmaOpen" : leg == 1 ? "SmaOpenAndFill" : "MaOpen";
            _checks++;
            try
            {
                ReadOnlySpan<double> history = MemoryMarshal.CreateReadOnlySpan(ref one, tooLong);
                if (leg == 0) core.SmaOpen(history, 14);
                else if (leg == 1) core.SmaOpenAndFill(history, 14, outReal);
                else core.MaOpen(history, 14, MAType.EMA);
                _failures++;
                Console.WriteLine("  FAIL: " + what + " accepted a history past IndexMax + 1");
            }
            catch (Exception e)
            {
                if ((e as ITALibFailure)?.RetCode != RetCode.OutOfRangeEndIndex)
                {
                    _failures++;
                    Console.WriteLine("  FAIL: " + what + " on a history past IndexMax + 1 carried "
                        + (e as ITALibFailure)?.RetCode + " (" + e.GetType().Name + ")");
                }
            }
        }
    }

    /// <summary>The thrown object carries the code; the type alone cannot say
    /// which of two index rules fired.</summary>
    private static void CheckRetCode(Action body, RetCode expected, string what, string? prefix = null)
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
            RetCode? got = (e as ITALibFailure)?.RetCode;
            if (got != expected)
            {
                _failures++;
                Console.WriteLine("  FAIL: " + what + " (carried " + got + ")");
            }
            else if (prefix != null && !e.Message.StartsWith(prefix, StringComparison.Ordinal))
            {
                _failures++;
                Console.WriteLine("  FAIL: " + what + " (message \"" + e.Message + "\", expected \"" + prefix + "...\")");
            }
        }
    }

    /// <summary>Rule rS5, from both sides. The bound is
    /// <c>historyLen - lookback</c> — the count the fill actually writes, not
    /// the width of the history — so an exactly-sized output has to be ACCEPTED
    /// and one element shorter REJECTED. Only the pair pins the arithmetic: a
    /// bound of <c>historyLen</c> would reject the first, and no bound at all
    /// would accept the second.</summary>
    /// <remarks>An undersized output used to fault inside the fill with an
    /// <c>IndexOutOfRangeException</c>, the buffer already partly written.</remarks>
    private static void TheFillOutputBoundFromBothSides()
    {
        var core = new Core();
        double[] closes = Closes(252);
        int lookback = core.SmaLookback(30);
        int produced = closes.Length - lookback;

        Check(lookback == 29, "the probe needs a lookback it can be one short of");
        Check(produced < closes.Length, "the produced count is shorter than the history");

        var exact = new double[produced];
        Core.SmaStream h = core.SmaOpenAndFill(closes, 30, exact);
        Check(h.OutRange.BegIdx == lookback, "the fill starts at the lookback");
        Check(h.OutRange.Count == produced, "the fill wrote exactly the bound");

        CheckThrows<ArgumentException>(
            () => core.SmaOpenAndFill(closes, 30, new double[produced - 1]),
            "one element short of the produced count throws ArgumentException");
        CheckRetCode(() => core.SmaOpenAndFill(closes, 30, new double[produced - 1]),
                     RetCode.BadParam,
                     "an undersized fill output carries BadParam");
        _s5++;

        // A rejected fill writes nothing: the check is ahead of the numerics,
        // not a report from inside them.
        var shortOut = new double[produced - 1];
        Array.Fill(shortOut, -3e37);
        try
        {
            core.SmaOpenAndFill(closes, 30, shortOut);
            Check(false, "expected the undersized fill to be rejected");
        }
        catch (ArgumentException)
        {
            bool untouched = true;
            foreach (double v in shortOut)
            {
                if (v != -3e37) { untouched = false; }
            }
            Check(untouched, "a rejected fill leaves the output as it found it");
        }

        // An oversized output is legal and bit-identical: the bound is a
        // minimum, which is what says the exact case above was not luck.
        var roomy = new double[closes.Length];
        core.SmaOpenAndFill(closes, 30, roomy);
        bool same = true;
        for (int i = 0; i < produced; i++)
        {
            if (BitConverter.DoubleToInt64Bits(exact[i]) != BitConverter.DoubleToInt64Bits(roomy[i]))
            {
                same = false;
            }
        }
        Check(same, "the exactly-sized fill is bit-identical to the roomy one");
    }

    /// <summary>The same bound on the tiers that hand-roll their own fill: the
    /// dispatch tier (including its identity arm, whose lookback is 0), the
    /// period bank, and a composed multi-output whose output spans double as its
    /// sub-calls' scratch — each output bounded separately.</summary>
    private static void TheFillOutputBoundHoldsOnEveryTier()
    {
        var core = new Core();
        double[] closes = Closes(252);
        var periods = new double[252];
        Array.Fill(periods, 5.0);

        foreach (int period in new[] { 30, 1 })
        {
            int lb = core.MaLookback(period, MAType.EMA);
            int produced = closes.Length - lb;
            core.MaOpenAndFill(closes, period, MAType.EMA, new double[produced]);
            CheckThrows<ArgumentException>(
                () => core.MaOpenAndFill(closes, period, MAType.EMA, new double[produced - 1]),
                "MA one short of the bound");
            _s5++;
        }

        int mavpLb = core.MavpLookback(2, 30, MAType.SMA);
        int mavpProduced = closes.Length - mavpLb;
        core.MavpOpenAndFill(closes, periods, 2, 30, MAType.SMA, new double[mavpProduced]);
        CheckThrows<ArgumentException>(
            () => core.MavpOpenAndFill(closes, periods, 2, 30, MAType.SMA,
                new double[mavpProduced - 1]),
            "MAVP one short of the bound");
        _s5++;

        int bbLb = core.BbandsLookback(20, 2.0, 2.0, MAType.SMA);
        int bbProduced = closes.Length - bbLb;
        core.BbandsOpenAndFill(closes, 20, 2.0, 2.0, MAType.SMA,
            new double[bbProduced], new double[bbProduced], new double[bbProduced]);
        CheckThrows<ArgumentException>(
            () => core.BbandsOpenAndFill(closes, 20, 2.0, 2.0, MAType.SMA,
                new double[bbProduced], new double[bbProduced], new double[bbProduced - 1]),
            "each output is bounded separately");
        _s5++;

        // A history too short to produce anything is still rS7 for any output
        // that is there: the bound floors at zero rather than going negative.
        CheckThrows<InsufficientHistoryException>(
            () => core.SmaOpenAndFill(closes.AsSpan(0, 29), 30, new double[1]),
            "a short history reaches the warm-up check, not the capacity one");
        CheckRetCode(() => core.SmaOpenAndFill(closes.AsSpan(0, 29), 30, Span<double>.Empty),
            RetCode.BadParam, "an empty output is absent, short history or not");

        // This method's floor lives in Run(),
        // where a deleted CALL cannot take its own floor with it.
    }

    /// <summary>int.MinValue selects the documented default, as in batch.</summary>
    private static void IntegerSentinelSelectsTheDocumentedDefault()
    {
        var core = new Core();
        double[] closes = Closes(200);

        Core.SmaStream sentinel = core.SmaOpen(closes, int.MinValue);
        Core.SmaStream explicitly = core.SmaOpen(closes, 30);   // SMA's documented default
        Check(Bits(sentinel.Value) == Bits(explicitly.Value),
              "SmaOpen(int.MinValue) equals SmaOpen(30) bitwise");
    }

    /// <summary>A handle answers to the Core it was opened on.</summary>
    /// <remarks>Uses a candlestick threshold rather than an unstable period:
    /// an unstable period only moves where output STARTS (the recursion is
    /// seeded at bar 0 either way), so it would make the divergence assertion
    /// below vacuous.</remarks>
    private static void SettingsAreCapturedFromTheOpeningCore()
    {
        double[] closes = Closes(200);
        var open = new double[closes.Length];
        var high = new double[closes.Length];
        var low = new double[closes.Length];
        for (int i = 0; i < closes.Length; i++)
        {
            open[i] = closes[i] - 0.4;
            high[i] = Math.Max(open[i], closes[i]) + 1.1;
            low[i] = Math.Min(open[i], closes[i]) - 1.1;
        }

        var plain = new Core();
        // A body-doji threshold this wide makes almost every bar a doji; the
        // default makes almost none. The two cores must disagree.
        var tuned = Core.Builder()
            .CandleSetting(CandleSettingType.BodyDoji, RangeType.HighLow, 10, 5.0)
            .Build();

        Core.CdldojiStream a = plain.CdldojiOpen(open, high, low, closes);
        Core.CdldojiStream b = tuned.CdldojiOpen(open, high, low, closes);

        int differing = 0;
        for (int t = 100; t < closes.Length; t++)
        {
            int ua = a.Update(open[t], high[t], low[t], closes[t]);
            int ub = b.Update(open[t], high[t], low[t], closes[t]);
            if (ua != ub)
            {
                differing++;
            }
        }
        Check(differing > 0, "a tuned candle threshold actually changes the streamed value");

        // ...and each still tracks ITS OWN core's batch call.
        var batch = new int[closes.Length];
        OutRange r = tuned.Cdldoji(0, closes.Length - 1, open, high, low, closes, batch);
        Check(b.Value == batch[r.Count - 1],
              "a handle tracks the batch call on the Core it was opened from");

        var batchPlain = new int[closes.Length];
        OutRange rp = plain.Cdldoji(0, closes.Length - 1, open, high, low, closes, batchPlain);
        Check(a.Value == batchPlain[rp.Count - 1],
              "the default-settings handle tracks the default-settings batch call");
    }

    /// <summary>
    /// The bytes <paramref name="sweep"/> allocates on this thread: the least of
    /// five runs, because a background GC can move the counter while nothing
    /// allocates.
    /// </summary>
    private static long AllocatedBytes(Action sweep)
    {
        long least = long.MaxValue;
        for (int attempt = 0; attempt < 5 && least != 0; attempt++)
        {
            long before = GC.GetAllocatedBytesForCurrentThread();
            sweep();
            least = Math.Min(least, GC.GetAllocatedBytesForCurrentThread() - before);
        }
        return least;
    }

    /// <summary>Update allocates nothing.</summary>
    private static void UpdateDoesNotAllocate()
    {
        var core = new Core();
        double[] closes = Closes(4000);
        Core.SmaStream s = core.SmaOpen(closes[..40], 30);

        // Warm up: first-call JIT and any lazy init must not be attributed.
        double sink = 0;
        for (int t = 40; t < 400; t++)
        {
            sink += s.Update(closes[t]);
        }

        long bytes = AllocatedBytes(() =>
        {
            for (int t = 400; t < closes.Length; t++)
            {
                sink += s.Update(closes[t]);
            }
        });

        // Consume the sink so the calls cannot be elided; without this the
        // measurement could read zero for a step that does allocate.
        Check(!double.IsNaN(sink), "the Update sweep produced a value (the sink is consumed)");
        Check(bytes == 0, $"Update allocates nothing ({bytes} bytes over {closes.Length - 400} bars)");
    }

    /// <summary>
    /// Peek allocates nothing on a handle whose accumulator stores the frame
    /// could delete.
    /// </summary>
    /// <remarks>
    /// <para>This is the C# half of a property no value gate can see, and the
    /// only backend where it is worth measuring at runtime: a C# array field is
    /// a reference, so a frame that copied one would allocate. The JIT may
    /// stack-allocate a small copy it proves does not escape, as Java's escape
    /// analysis may, so a zero here can hide a copy but a nonzero is always
    /// real. C and Rust never had it.</para>
    /// <para>HT_DCPERIOD is the sharpest case in the corpus, with eight
    /// <c>double[3]</c> accumulators — 384 B per call when they are copied. SMA
    /// is the control: no accumulator, so it reads zero either way, and a run
    /// that reported zero for both would still fail if the sweep stopped
    /// running.</para>
    /// </remarks>
    private static void PeekDoesNotAllocate()
    {
        var core = new Core();
        double[] closes = Closes(4000);

        Core.HtDcperiodStream ht = core.HtDcperiodOpen(closes[..200]);
        Core.SmaStream sma = core.SmaOpen(closes[..40], 30);

        // Warm up: first-call JIT and any lazy init must not be attributed.
        double sink = 0;
        int calls = 0;
        for (int t = 200; t < 600; t++)
        {
            sink += ht.Peek(closes[t]) + sma.Peek(closes[t]);
        }

        long bytes = AllocatedBytes(() =>
        {
            calls = 0;
            for (int t = 600; t < closes.Length; t++)
            {
                sink += ht.Peek(closes[t]) + sma.Peek(closes[t]);
                calls += 2;
            }
        });

        // A byte count of zero reads the same whether the sweep ran or not, so
        // both are asserted: the call count, and a sink no run of these two
        // functions can leave at its initial value.
        Check(calls >= 6000, $"the Peek sweep ran ({calls} calls)");
        Check(sink != 0 && !double.IsNaN(sink), "the Peek sweep produced values");
        Check(bytes == 0,
              $"Peek allocates nothing ({bytes} bytes over {calls} calls, half "
              + "of them HT_DCPERIOD's eight fixed-size accumulators)");
    }

    /// <summary>
    /// RyuJIT inlines at most 128 bytes of IL into a caller it has not found hot,
    /// which MA's step is; past that, every bar of an MA pays one more call.
    /// </summary>
    private static void MaInlinesEveryUpdateItCanHold()
    {
        const int limit = 128;
        var held = Enum.GetNames<MAType>()
            .Select(n => typeof(Core).GetNestedType(char.ToUpperInvariant(n[0]) + n[1..].ToLowerInvariant() + "Stream"))
            .Select(t => t?.GetMethod("Update", [typeof(double)]))
            .Where(m => m?.ReturnType == typeof(double))
            .ToList();
        Check(held.Count >= 15, $"MA holds more averages than the {held.Count} found");
        foreach (var update in held)
        {
            int size = update!.GetMethodBody()!.GetILAsByteArray()!.Length;
            Check(size <= limit, $"{update.DeclaringType!.Name}.Update is {size} bytes of IL, over {limit}");
        }
    }

    /// <summary>Multi-output handles return a value type, not a fresh object.</summary>
    private static void MultiOutputValueIsAStruct()
    {
        var core = new Core();
        double[] closes = Closes(200);

        Core.BbandsStream s = core.BbandsOpen(closes, 20, 2.0, 2.0, MAType.SMA);
        Core.BbandsValue v = s.Value;

        Check(typeof(Core.BbandsValue).IsValueType, "BbandsValue is a value type");
        Check(v.RealUpperBand >= v.RealMiddleBand && v.RealMiddleBand >= v.RealLowerBand,
              "the bands are ordered upper >= middle >= lower");

        // Deconstruction is part of the surface a record struct promises.
        (double up, double mid, double low) = s.Value;
        Check(Bits(up) == Bits(v.RealUpperBand)
              && Bits(mid) == Bits(v.RealMiddleBand)
              && Bits(low) == Bits(v.RealLowerBand),
              "BbandsValue deconstructs into its components");

        // Value is a read, not a recompute: it must not move without an Update.
        Core.BbandsValue again = s.Value;
        Check(Bits(again.RealUpperBand) == Bits(v.RealUpperBand), "Value is stable between Updates");
    }

    /// <summary>
    /// Every function the catalogue advertises as streaming really has the
    /// surface, and nothing else does.
    /// </summary>
    /// <remarks>The count is derived, never written down — see the class
    /// remarks.</remarks>
    private static void CatalogueAgreesWithTheEmittedSurface()
    {
        var advertised = FunctionCatalog.Default
            .Where(f => (f.Flags & FuncFlags.Stream) != 0)
            .Select(f => f.Name)
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToArray();

        // The catalogue keeps the canonical (batch) name, e.g. "HT_TRENDLINE";
        // the handle type is PascalCase with the acronym single-capitalized and
        // no underscore, e.g. "HtTrendlineStream" (issue #278). Re-derive that
        // spelling from the canonical name rather than hard-coding it, so this
        // stays a real cross-check rather than a second copy of the mapping.
        static string ToPascal(string screaming) =>
            string.Concat(screaming.Split('_')
                .Select(w => char.ToUpperInvariant(w[0]) + w[1..].ToLowerInvariant()));

        var advertisedAsHandleNames = advertised
            .Select(ToPascal)
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToArray();

        var emitted = typeof(Core).GetNestedTypes(BindingFlags.Public)
            .Where(t => t.Name.EndsWith("Stream", StringComparison.Ordinal))
            .Select(t => t.Name[..^"Stream".Length])
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToArray();

        Check(advertised.Length > 0, "the catalogue advertises at least one streaming function");
        Check(advertisedAsHandleNames.SequenceEqual(emitted),
              $"every advertised streaming function has a handle type "
              + $"(advertised {advertised.Length}, emitted {emitted.Length}; "
              + $"only-advertised: [{string.Join(",", advertisedAsHandleNames.Except(emitted))}], "
              + $"only-emitted: [{string.Join(",", emitted.Except(advertisedAsHandleNames))}])");

        // Each handle type must be sealed, expose no public constructor, and
        // carry every member the docs promise.
        foreach (Type t in typeof(Core).GetNestedTypes(BindingFlags.Public)
                     .Where(t => t.Name.EndsWith("Stream", StringComparison.Ordinal)))
        {
            if (!t.IsSealed || t.GetConstructors(BindingFlags.Public | BindingFlags.Instance).Length != 0)
            {
                Check(false, $"{t.Name} is sealed with no public constructor");
                return;
            }
            foreach (string member in new[] { "Update", "Peek", "Clone", "Advance" })
            {
                if (t.GetMethod(member, BindingFlags.Public | BindingFlags.Instance) == null)
                {
                    Check(false, $"{t.Name} has a public {member}");
                    return;
                }
            }
            foreach (string prop in new[] { "Value", "OutRange" })
            {
                if (t.GetProperty(prop, BindingFlags.Public | BindingFlags.Instance) == null)
                {
                    Check(false, $"{t.Name} has a public {prop} property");
                    return;
                }
            }
            if (typeof(IDisposable).IsAssignableFrom(t))
            {
                Check(false, $"{t.Name} does not implement IDisposable (handles own only managed state)");
                return;
            }
        }
        Check(true, $"all {emitted.Length} handle types are sealed, constructor-free and complete");
    }

    /* Non-finite counters, incremented AT the assertion rather than derived
       from the loop, so deleting the assertions inside shows up here. */
    /* Rule rS5's own counter and floor: sharing the non-finite ones would let a
       deleted capacity case hide behind a bar-rejection one. */
    private static int _s5;

    private static int _nfOpen;
    private static int _nfBar;
    private static int _nfState;

    /* The CODE is checked, not just the type. InsufficientHistoryException
       derives from ArgumentException, so asserting the base type alone would let
       "rejected because the history was too short" pass as "rejected the
       non-finite value" -- and every probe here deliberately supplies enough
       history, so the confusion would surface only the day a lookback grew.
       `paramName`, when given, is the argument the rejection must name. */
    private static void ThrowsBadParam(string what, Action body, string? paramName = null)
    {
        _checks++;
        try
        {
            body();
            _failures++;
            Console.WriteLine("  FAIL: " + what + " (no exception thrown)");
        }
        catch (ArgumentException e) when (e is ITALibFailure { RetCode: RetCode.BadParam }
                                          && (paramName is null || e.ParamName == paramName))
        {
            /* expected */
        }
        catch (Exception e)
        {
            _failures++;
            Console.WriteLine("  FAIL: " + what + " (threw " + e.GetType().FullName + ": " + e.Message + ")");
        }
    }

    private static void OpenMustReject(string what, Action body)
    {
        ThrowsBadParam(what + ": open must reject a non-finite parameter", body);
        _nfOpen++;
    }

    private static void BarMustReject(string what, string paramName, Action body)
    {
        ThrowsBadParam(what + ": Update/Peek must reject a non-finite bar naming " + paramName,
                       body, paramName);
        _nfBar++;
    }

    private static void StateMustHold(string what, double a, double b)
    {
        Check(Bits(a) == Bits(b), what + ": a rejected bar must not move the handle");
        _nfState++;
    }

    /// <summary>Non-finite rejection is a property of SINGLE VALUES, never of
    /// arrays.</summary>
    /// <remarks>
    /// <para>A bar handed to <c>Update</c>/<c>Peek</c> is checked, and so is a real
    /// optional parameter: both are one comparison, and a handle RETAINS state, so
    /// a single NaN bar would poison every later value it produces long after the
    /// feed recovers. Rejecting it and leaving the handle untouched is strictly
    /// more useful.</para>
    /// <para>The warm-up history handed to <c>Open</c>/<c>OpenAndFill</c> is
    /// deliberately NOT checked: it is an input array, and the library does not
    /// scan input arrays. Passing a non-finite one is undefined behaviour (see
    /// https://ta-lib.org/spec/inputs-outputs/#finite-inputs).</para>
    /// <para>Coverage is by stream TIER, not by function count. The check is emitted
    /// from one place, but into the entry points of five different tiers: SMA is
    /// the loop tier, MINUS_DI dual-mode, MA the dispatch tier (including its
    /// identity arm, which never reaches a sub-stream at all), MAVP the
    /// period-bank tier, BBANDS and STOCH composed. CDLDOJI adds an integer output
    /// over four price inputs.</para>
    /// <para>The handle-unchanged property is verified against a control stream, not
    /// by inspection: a rejection that half-advanced the state would pass every
    /// "it threw" assertion and fail only here.</para>
    /// </remarks>
    private static void NonFiniteInputsAreRejected()
    {
        var core = new Core();
        const int warm = 60;
        double[] closes = Closes(warm + 2);
        double[] highs = new double[warm + 2];
        double[] lows = new double[warm + 2];
        double[] opens = new double[warm + 2];
        double[] periods = new double[warm + 2];
        for (int i = 0; i < closes.Length; i++)
        {
            highs[i] = closes[i] + 1.5;
            lows[i] = closes[i] - 1.5;
            opens[i] = closes[i] - 0.4;
            periods[i] = 5.0 + (i % 11);
        }

        double[] bad = { double.NaN, double.PositiveInfinity, double.NegativeInfinity };

        foreach (double v in bad)
        {
            /* --- Update / Peek, and the handle-unchanged property. --------- */
            /* Clean warm-up series: nothing here poisons an input ARRAY, which
               the library does not scan. Only the per-bar values
               below carry a non-finite value. */
            var c = closes[..warm].ToArray();
            var h = highs[..warm].ToArray();
            var l = lows[..warm].ToArray();
            var o = opens[..warm].ToArray();
            var p = periods[..warm].ToArray();

            var sa = core.SmaOpen(c, 14);
            var sb = core.SmaOpen(c, 14);
            BarMustReject("SMA.Update", "inReal", () => sa.Update(v));
            BarMustReject("SMA.Peek", "inReal", () => sa.Peek(v));
            StateMustHold("SMA", sa.Update(closes[warm]), sb.Update(closes[warm]));

            var da = core.MinusDiOpen(h, l, c, 14);
            var db = core.MinusDiOpen(h, l, c, 14);
            BarMustReject("MINUS_DI.Update(high)", "inHigh", () => da.Update(v, lows[warm], closes[warm]));
            BarMustReject("MINUS_DI.Update(low)", "inLow", () => da.Update(highs[warm], v, closes[warm]));
            BarMustReject("MINUS_DI.Update(close)", "inClose", () => da.Update(highs[warm], lows[warm], v));
            BarMustReject("MINUS_DI.Peek", "inHigh", () => da.Peek(v, lows[warm], closes[warm]));
            StateMustHold("MINUS_DI",
                da.Update(highs[warm], lows[warm], closes[warm]),
                db.Update(highs[warm], lows[warm], closes[warm]));

            var ma = core.MaOpen(c, 14, MAType.EMA);
            var mb = core.MaOpen(c, 14, MAType.EMA);
            BarMustReject("MA.Update", "inReal", () => ma.Update(v));
            BarMustReject("MA.Peek", "inReal", () => ma.Peek(v));
            StateMustHold("MA", ma.Update(closes[warm]), mb.Update(closes[warm]));

            /* Period 1 is the dispatch identity arm: it copies the bar to the
               output and never reaches a sub-stream, so a check delegated to the
               sub would miss it. */
            var mi = core.MaOpen(c, 1, MAType.SMA);
            BarMustReject("MA(identity).Update", "inReal", () => mi.Update(v));
            BarMustReject("MA(identity).Peek", "inReal", () => mi.Peek(v));

            var va = core.MavpOpen(c, p, 2, 30, MAType.SMA);
            var vb = core.MavpOpen(c, p, 2, 30, MAType.SMA);
            BarMustReject("MAVP.Update(real)", "inReal", () => va.Update(v, p[0]));
            BarMustReject("MAVP.Update(period)", "inPeriods", () => va.Update(closes[warm], v));
            BarMustReject("MAVP.Peek(period)", "inPeriods", () => va.Peek(closes[warm], v));
            StateMustHold("MAVP", va.Update(closes[warm], p[0]), vb.Update(closes[warm], p[0]));

            var ba = core.BbandsOpen(c, 20, 2.0, 2.0, MAType.SMA);
            var bb = core.BbandsOpen(c, 20, 2.0, 2.0, MAType.SMA);
            BarMustReject("BBANDS.Update", "inReal", () => ba.Update(v));
            BarMustReject("BBANDS.Peek", "inReal", () => ba.Peek(v));
            var bav = ba.Update(closes[warm]);
            var bbv = bb.Update(closes[warm]);
            StateMustHold("BBANDS.upper", bav.RealUpperBand, bbv.RealUpperBand);
            StateMustHold("BBANDS.lower", bav.RealLowerBand, bbv.RealLowerBand);

            var ka = core.StochOpen(h, l, c, 5, 3, MAType.SMA, 3, MAType.SMA);
            var kb = core.StochOpen(h, l, c, 5, 3, MAType.SMA, 3, MAType.SMA);
            BarMustReject("STOCH.Update", "inHigh", () => ka.Update(v, lows[warm], closes[warm]));
            BarMustReject("STOCH.Peek", "inLow", () => ka.Peek(highs[warm], v, closes[warm]));
            var kav = ka.Update(highs[warm], lows[warm], closes[warm]);
            var kbv = kb.Update(highs[warm], lows[warm], closes[warm]);
            StateMustHold("STOCH.slowK", kav.SlowK, kbv.SlowK);
            StateMustHold("STOCH.slowD", kav.SlowD, kbv.SlowD);

            var ja = core.CdldojiOpen(o, h, l, c);
            var jb = core.CdldojiOpen(o, h, l, c);
            BarMustReject("CDLDOJI.Update(open)", "inOpen",
                () => ja.Update(v, highs[warm], lows[warm], closes[warm]));
            BarMustReject("CDLDOJI.Peek(close)", "inClose",
                () => ja.Peek(opens[warm], highs[warm], lows[warm], v));
            Check(ja.Update(opens[warm], highs[warm], lows[warm], closes[warm])
                    == jb.Update(opens[warm], highs[warm], lows[warm], closes[warm]),
                  "CDLDOJI: a rejected bar must not move the handle");
            _nfState++;
        }

        /* A NaN real PARAMETER. Not redundant with the range check: `x < min` and
           `x > max` are both false for NaN, so a plain range test admits it —
           which is why the streaming tier spells the same two comparisons
           inverted. An infinity is already outside every declared bound. */
        double[] cp = closes[..warm].ToArray();
        OpenMustReject("BBANDS(nbDevUp=NaN)",
            () => core.BbandsOpen(cp, 20, double.NaN, 2.0, MAType.SMA));
        OpenMustReject("BBANDS(nbDevDn=NaN)",
            () => core.BbandsOpen(cp, 20, 2.0, double.NaN, MAType.SMA));

        /* Non-vacuity. Literal floors: one derived from the loop above moves with
           it and would let the assertions inside be deleted. */
        Check(_nfOpen >= 2 && _nfBar >= 57 && _nfState >= 27,
              $"the non-finite gate ran fewer checks than it was written with "
              + $"({_nfOpen}/{_nfBar}/{_nfState})");
    }

    /* ---- rules rU3, rH5, rH6 and rH4, stated absolutely (https://ta-lib.org/spec/streaming/#ru3, #rh5, #rh6, #rh4) ---- */

    /* Advance counters, one per property, each incremented AT its assertion. */
    private static int _advRejects;
    private static int _advHolds;
    private static int _advResumes;
    private static int _advValues;
    private static int _advPeekStills;
    private static int _advSkips;
    private static int _advSkipHolds;

    private static void AdvReject(string what, Func<OutRange> range, Action bad)
    {
        OutRange before = range();
        ThrowsBadParam(what + ": Update must reject a non-finite bar", bad);
        OutRange after = range();
        Check(after.BegIdx == before.BegIdx && after.Count == before.Count,
              $"{what}: a rejected Update moved ({before.BegIdx},{before.Count}) -> "
              + $"({after.BegIdx},{after.Count})");
        _advRejects++;
    }

    /// <summary><c>Advance()</c> — the one call that moves the range without a bar.</summary>
    private static void AdvSkip(string what, Func<OutRange> range, Action adv)
    {
        OutRange before = range();
        adv();
        OutRange after = range();
        Check(after.BegIdx == before.BegIdx && after.Count == before.Count + 1,
              $"{what}: Advance() left ({after.BegIdx},{after.Count}), "
              + $"expected ({before.BegIdx},{before.Count + 1})");
        _advSkips++;
    }

    private static void AdvSkipHeld(string what, double before, double after)
    {
        Check(Bits(before) == Bits(after),
              $"{what}: Advance() moved Value ({before} -> {after})");
        _advSkipHolds++;
    }

    private static void AdvHeld(string what, double before, double after)
    {
        Check(Bits(before) == Bits(after),
              $"{what}: a rejected call moved Value ({before} -> {after})");
        _advHolds++;
    }

    private static void AdvResume(string what, Func<OutRange> range, Action good)
    {
        OutRange before = range();
        try
        {
            good();
        }
        catch (Exception e)
        {
            Check(false, $"{what}: the good bar after a rejection threw {e.GetType().Name}");
        }
        OutRange after = range();
        Check(after.BegIdx == before.BegIdx && after.Count == before.Count + 1,
              $"{what}: a committed Update left ({after.BegIdx},{after.Count}), "
              + $"expected ({before.BegIdx},{before.Count + 1})");
        _advResumes++;
    }

    /* The resumed bar produced a value AND the handle kept it — so the "Value
       did not move" assertions above cannot be passing because the handle
       stopped producing anything at all. */
    private static void AdvProduced(string what, double returned, double held)
    {
        Check(double.IsFinite(returned) && Bits(returned) == Bits(held),
              $"{what}: after the rejected bar, Update returned {returned} and "
              + $"Value reports {held}");
        _advValues++;
    }

    private static void AdvPeekStill(string what, Func<OutRange> range, Action c, bool mustReject)
    {
        OutRange before = range();
        if (mustReject)
        {
            ThrowsBadParam(what + ": Peek must reject a non-finite bar", c);
        }
        else
        {
            try
            {
                c();
            }
            catch (Exception e)
            {
                Check(false, $"{what}: a Peek of a good bar must not throw {e.GetType().Name}");
            }
        }
        OutRange after = range();
        Check(after.BegIdx == before.BegIdx && after.Count == before.Count,
              $"{what}: Peek moved the range ({before.BegIdx},{before.Count}) -> "
              + $"({after.BegIdx},{after.Count})");
        _advPeekStills++;
    }

    /// <summary>What ONE rejected <c>Update</c> costs, in absolute numbers: nothing (#384).</summary>
    /// <remarks>
    /// <para>The non-finite gate above pins a rejected <c>Update</c> against a
    /// control handle. That is an EQUIVALENCE, and therefore symmetric: it cannot
    /// see a change that moves both sides equally — put the advance back on the
    /// emitted reject arm and both handles move at once, so the whole suite —
    /// here, in C and in Java — stays green, leaving the rule pinned only by the
    /// generator's source-text gate. This method compares against no control at
    /// all: it reads <c>OutRange</c>, offers one bad bar, and demands the exact
    /// numbers.</para>
    /// <para>Both halves are asserted on the SAME call — the count did not move
    /// AND <c>Value</c> did not move — so a change that stepped the state while
    /// leaving the count, or the reverse, fails here rather than half-passing.</para>
    /// <para>Then a good bar, which must produce a value and advance by exactly
    /// one: that is the retry, and it is the case an always-counting rejection
    /// could not express, since it charged one real bar twice. Then
    /// <c>Advance()</c>, the one call that moves the range without a bar: +1, with
    /// <c>Value</c> still answering the bar before it. And the mirror —
    /// <c>Peek</c> moves NOTHING, rejected or not. That half regresses silently,
    /// because a counting Peek breaks no value anywhere.</para>
    /// <para>Coverage is by stream TIER, as everywhere else in this file: the loop
    /// tier, dual-mode, both dispatch arms, the period bank, two composed
    /// multi-output functions, and an integer output over four price inputs.</para>
    /// </remarks>
    private static void ARejectedUpdateCostsNothingAndAdvanceCostsOneBar()
    {
        var core = new Core();
        const int warm = 60;
        double[] closes = Closes(warm + 2);
        double[] highs = new double[closes.Length];
        double[] lows = new double[closes.Length];
        double[] opens = new double[closes.Length];
        double[] periods = new double[closes.Length];
        for (int i = 0; i < closes.Length; i++)
        {
            highs[i] = closes[i] + 1.5;
            lows[i] = closes[i] - 1.5;
            opens[i] = closes[i] - 0.4;
            periods[i] = 5.0 + (i % 11);
        }

        double[] bad = { double.NaN, double.PositiveInfinity, double.NegativeInfinity };

        foreach (double v in bad)
        {
            var c = closes[..warm].ToArray();
            var h = highs[..warm].ToArray();
            var l = lows[..warm].ToArray();
            var o = opens[..warm].ToArray();
            var p = periods[..warm].ToArray();

            /* --- loop tier --------------------------------------------------- */
            var s = core.SmaOpen(c, 14);
            double sPeekHeld = s.Value;
            AdvPeekStill("SMA(bad)", () => s.OutRange, () => s.Peek(v), true);
            AdvHeld("SMA(peek)", sPeekHeld, s.Value);
            AdvPeekStill("SMA(good)", () => s.OutRange, () => s.Peek(closes[warm]), false);
            double sHeld = s.Value;
            AdvReject("SMA", () => s.OutRange, () => s.Update(v));
            AdvHeld("SMA", sHeld, s.Value);
            double sGot = 0.0;
            AdvResume("SMA", () => s.OutRange, () => sGot = s.Update(closes[warm]));
            AdvProduced("SMA", sGot, s.Value);
            AdvSkip("SMA", () => s.OutRange, s.Advance);
            AdvSkipHeld("SMA", sGot, s.Value);

            /* --- dual-mode tier, three price inputs -------------------------- */
            var d = core.MinusDiOpen(h, l, c, 14);
            double dPeekHeld = d.Value;
            AdvPeekStill("MINUS_DI(bad)", () => d.OutRange,
                () => d.Peek(highs[warm], v, closes[warm]), true);
            AdvHeld("MINUS_DI(peek)", dPeekHeld, d.Value);
            AdvPeekStill("MINUS_DI(good)", () => d.OutRange,
                () => d.Peek(highs[warm], lows[warm], closes[warm]), false);
            double dHeld = d.Value;
            AdvReject("MINUS_DI", () => d.OutRange,
                () => d.Update(highs[warm], lows[warm], v));
            AdvHeld("MINUS_DI", dHeld, d.Value);
            double dGot = 0.0;
            AdvResume("MINUS_DI", () => d.OutRange,
                () => dGot = d.Update(highs[warm], lows[warm], closes[warm]));
            AdvProduced("MINUS_DI", dGot, d.Value);
            AdvSkip("MINUS_DI", () => d.OutRange, d.Advance);
            AdvSkipHeld("MINUS_DI", dGot, d.Value);

            /* --- dispatch, both arms; period 1 is the identity loop, which never
               reaches a sub-stream and carries its own advance ---------------- */
            foreach (int period in new[] { 1, 14 })
            {
                var m = core.MaOpen(c, period, MAType.SMA);
                double mPeekHeld = m.Value;
                AdvPeekStill($"MA({period},bad)", () => m.OutRange, () => m.Peek(v), true);
                AdvHeld($"MA({period},peek)", mPeekHeld, m.Value);
                AdvPeekStill($"MA({period},good)", () => m.OutRange,
                    () => m.Peek(closes[warm]), false);
                double mHeld = m.Value;
                AdvReject($"MA({period})", () => m.OutRange, () => m.Update(v));
                AdvHeld($"MA({period})", mHeld, m.Value);
                double mGot = 0.0;
                AdvResume($"MA({period})", () => m.OutRange, () => mGot = m.Update(closes[warm]));
                AdvProduced($"MA({period})", mGot, m.Value);
                AdvSkip($"MA({period})", () => m.OutRange, m.Advance);
                AdvSkipHeld($"MA({period})", mGot, m.Value);
            }

            /* --- period bank; the poisoned slot is the PERIOD, the input that
               reaches an (int) cast -------------------------------------------- */
            var vp = core.MavpOpen(c, p, 2, 30, MAType.SMA);
            double vPeekHeld = vp.Value;
            AdvPeekStill("MAVP(bad)", () => vp.OutRange, () => vp.Peek(closes[warm], v), true);
            AdvHeld("MAVP(peek)", vPeekHeld, vp.Value);
            AdvPeekStill("MAVP(good)", () => vp.OutRange,
                () => vp.Peek(closes[warm], p[0]), false);
            double vHeld = vp.Value;
            AdvReject("MAVP", () => vp.OutRange, () => vp.Update(closes[warm], v));
            AdvHeld("MAVP", vHeld, vp.Value);
            double vGot = 0.0;
            AdvResume("MAVP", () => vp.OutRange, () => vGot = vp.Update(closes[warm], p[0]));
            AdvProduced("MAVP", vGot, vp.Value);
            AdvSkip("MAVP", () => vp.OutRange, vp.Advance);
            AdvSkipHeld("MAVP", vGot, vp.Value);

            /* --- composed, three outputs: all three must be left alone ------- */
            var b = core.BbandsOpen(c, 20, 2.0, 2.0, MAType.SMA);
            var bPeekHeld = b.Value;
            AdvPeekStill("BBANDS(bad)", () => b.OutRange, () => b.Peek(v), true);
            AdvHeld("BBANDS.upper(peek)", bPeekHeld.RealUpperBand, b.Value.RealUpperBand);
            AdvHeld("BBANDS.middle(peek)", bPeekHeld.RealMiddleBand, b.Value.RealMiddleBand);
            AdvHeld("BBANDS.lower(peek)", bPeekHeld.RealLowerBand, b.Value.RealLowerBand);
            AdvPeekStill("BBANDS(good)", () => b.OutRange, () => b.Peek(closes[warm]), false);
            var bHeld = b.Value;
            AdvReject("BBANDS", () => b.OutRange, () => b.Update(v));
            AdvHeld("BBANDS.upper", bHeld.RealUpperBand, b.Value.RealUpperBand);
            AdvHeld("BBANDS.middle", bHeld.RealMiddleBand, b.Value.RealMiddleBand);
            AdvHeld("BBANDS.lower", bHeld.RealLowerBand, b.Value.RealLowerBand);
            Core.BbandsValue bGot = default;
            AdvResume("BBANDS", () => b.OutRange, () => bGot = b.Update(closes[warm]));
            AdvProduced("BBANDS.upper", bGot.RealUpperBand, b.Value.RealUpperBand);
            AdvProduced("BBANDS.middle", bGot.RealMiddleBand, b.Value.RealMiddleBand);
            AdvProduced("BBANDS.lower", bGot.RealLowerBand, b.Value.RealLowerBand);
            AdvSkip("BBANDS", () => b.OutRange, b.Advance);
            AdvSkipHeld("BBANDS.upper", bGot.RealUpperBand, b.Value.RealUpperBand);
            AdvSkipHeld("BBANDS.middle", bGot.RealMiddleBand, b.Value.RealMiddleBand);
            AdvSkipHeld("BBANDS.lower", bGot.RealLowerBand, b.Value.RealLowerBand);

            /* --- composed, one sub feeding the next -------------------------- */
            var k = core.StochOpen(h, l, c, 5, 3, MAType.SMA, 3, MAType.SMA);
            var kPeekHeld = k.Value;
            AdvPeekStill("STOCH(bad)", () => k.OutRange,
                () => k.Peek(highs[warm], v, closes[warm]), true);
            AdvHeld("STOCH.slowK(peek)", kPeekHeld.SlowK, k.Value.SlowK);
            AdvHeld("STOCH.slowD(peek)", kPeekHeld.SlowD, k.Value.SlowD);
            AdvPeekStill("STOCH(good)", () => k.OutRange,
                () => k.Peek(highs[warm], lows[warm], closes[warm]), false);
            var kHeld = k.Value;
            AdvReject("STOCH", () => k.OutRange, () => k.Update(v, lows[warm], closes[warm]));
            AdvHeld("STOCH.slowK", kHeld.SlowK, k.Value.SlowK);
            AdvHeld("STOCH.slowD", kHeld.SlowD, k.Value.SlowD);
            Core.StochValue kGot = default;
            AdvResume("STOCH", () => k.OutRange,
                () => kGot = k.Update(highs[warm], lows[warm], closes[warm]));
            AdvProduced("STOCH.slowK", kGot.SlowK, k.Value.SlowK);
            AdvProduced("STOCH.slowD", kGot.SlowD, k.Value.SlowD);
            AdvSkip("STOCH", () => k.OutRange, k.Advance);
            AdvSkipHeld("STOCH.slowK", kGot.SlowK, k.Value.SlowK);
            AdvSkipHeld("STOCH.slowD", kGot.SlowD, k.Value.SlowD);

            /* --- integer output over four price inputs ----------------------- */
            var j = core.CdldojiOpen(o, h, l, c);
            int jPeekHeld = j.Value;
            AdvPeekStill("CDLDOJI(bad)", () => j.OutRange,
                () => j.Peek(opens[warm], highs[warm], lows[warm], v), true);
            Check(j.Value == jPeekHeld, "CDLDOJI: a rejected Peek moved Value");
            _advHolds++;
            AdvPeekStill("CDLDOJI(good)", () => j.OutRange,
                () => j.Peek(opens[warm], highs[warm], lows[warm], closes[warm]), false);
            int jHeld = j.Value;
            AdvReject("CDLDOJI", () => j.OutRange,
                () => j.Update(opens[warm], highs[warm], v, closes[warm]));
            Check(j.Value == jHeld, "CDLDOJI: a rejected Update moved Value");
            _advHolds++;
            /* A zero-bodied bar, so the resumed value is 100 — distinguishable
               from the 0 an unwritten slot would also read. */
            int jGot = 0;
            AdvResume("CDLDOJI", () => j.OutRange,
                () => jGot = j.Update(closes[warm], highs[warm], lows[warm], closes[warm]));
            Check(jGot == 100 && j.Value == jGot,
                  $"CDLDOJI: the bar after the rejection produced {jGot}");
            _advValues++;
            AdvSkip("CDLDOJI", () => j.OutRange, j.Advance);
            AdvSkipHeld("CDLDOJI", jGot, j.Value);
        }

        Console.WriteLine($"  Rejected-Update advance gate (rU3, absolute): {_advRejects} "
            + $"rejection(s) that cost nothing, {_advHolds} untouched value(s), {_advResumes} "
            + $"resumed bar(s), {_advValues} value(s) produced, {_advPeekStills} "
            + $"Peek(s) that moved nothing, {_advSkips} Advance(s), {_advSkipHolds} "
            + "value(s) held across one");

        /* Non-vacuity. Literal floors, every counter incremented at its own
           assertion. */
        Check(_advRejects >= 24 && _advHolds >= 66 && _advResumes >= 24
              && _advValues >= 33 && _advPeekStills >= 48
              && _advSkips >= 24 && _advSkipHolds >= 33,
              "the rejected-Update advance gate ran fewer checks than it was written "
              + $"with ({_advRejects}/{_advHolds}/{_advResumes}/{_advValues}/{_advPeekStills}"
              + $"/{_advSkips}/{_advSkipHolds})");
    }

    private static int _returned;

    /// <summary>These handles' <c>Update</c> returns the outputs from the step, not
    /// from the handle, so the two can part.</summary>
    private static void WhatUpdateReturnsIsWhatTheHandleHolds()
    {
        var core = new Core();
        double[] c = Closes(400), w = c[..150];
        for (int i = 175; i < c.Length; i += 25)
        {
            c[i] = -0.0;
        }
        foreach (int p in new[] { 1, 2, 5, 14 })
        {
            var alma = core.AlmaOpen(w, p, 6.0, 0.85); Returned("ALMA", p, v => alma.Update(v), () => alma.Value);
            var dema = core.DemaOpen(w, p); Returned("DEMA", p, v => dema.Update(v), () => dema.Value);
            var efi = core.EfiOpen(w, w, p); Returned("EFI", p, v => efi.Update(v, 1000.0 + v), () => efi.Value);
            var ema = core.EmaOpen(w, p); Returned("EMA", p, v => ema.Update(v), () => ema.Value);
            var eri = core.EriOpen(w, w, w, p); Returned("ERI", p, v => eri.Update(v * 1.02, v * 0.99, v), () => eri.Value);
            var kama = core.KamaOpen(w, p); Returned("KAMA", p, v => kama.Update(v), () => kama.Value);
            var macd = core.MacdOpen(w, 3, 9, p); Returned("MACD", p, v => macd.Update(v), () => macd.Value);
            var fix = core.MacdfixOpen(w, p); Returned("MACDFIX", p, v => fix.Update(v), () => fix.Value);
            var ssf = core.SsfOpen(w, p); Returned("SSF", p, v => ssf.Update(v), () => ssf.Value);
            var t3 = core.T3Open(w, p, 0.7); Returned("T3", p, v => t3.Update(v), () => t3.Value);
            var tema = core.TemaOpen(w, p); Returned("TEMA", p, v => tema.Update(v), () => tema.Value);
            var usf = core.UsfOpen(w, p); Returned("USF", p, v => usf.Update(v), () => usf.Value);
            var vidya = core.VidyaOpen(w, p, 9); Returned("VIDYA", p, v => vidya.Update(v), () => vidya.Value);
            var wma = core.WmaOpen(w, p); Returned("WMA", p, v => wma.Update(v), () => wma.Value);
            var zlema = core.ZlemaOpen(w, p); Returned("ZLEMA", p, v => zlema.Update(v), () => zlema.Value);
        }
        Check(_returned == 15 * 4, $"{_returned} handles compared what Update returns with Value");

        void Returned<T>(string name, int period, Func<double, T> update, Func<T> value) where T : unmanaged
        {
            /* By the bits: 0.0 equals -0.0. */
            static bool Same(T a, T b) => MemoryMarshal.AsBytes(new ReadOnlySpan<T>(in a)).SequenceEqual(MemoryMarshal.AsBytes(new ReadOnlySpan<T>(in b)));
            int differ = 0, moved = 0;
            T last = value();
            for (int i = 150; i < c.Length; i++)
            {
                T got = update(c[i]);
                T held = value();
                differ += Same(got, held) ? 0 : 1;
                moved += Same(held, last) ? 0 : 1;
                last = held;
            }
            Check(differ == 0 && moved > 200,
                  $"{name} at {period}: Update returned another value than Value holds at {differ} bar(s), {moved} moved");
            _returned++;
        }
    }

    /* Rule rU4 counters, one per property, each incremented AT its assertion. */
    private static int _u4Ceilings;
    private static int _u4Rejects;
    private static int _u4Holds;

    /// <summary>Rule rU4: the last bar a stream can count is <c>IndexMax</c>.</summary>
    /// <remarks>
    /// <para>No feed reaches it — <c>IndexMax</c> is 100 million bars — and
    /// <c>Advance()</c> is the only call that moves the count without O(period) work
    /// per bar.</para>
    /// <para>What this adds over the generator's source-text gate is the throw itself:
    /// that a refusal carries <c>RetCode.OutOfRangeEndIndex</c> and not rU3's
    /// <c>BadParam</c>, and that a handle that refuses is one that moved nothing.
    /// The ceiling is on the BAR, <c>BegIdx + Count</c>, not on the count, so the
    /// trip count comes from the range the opener reported.</para>
    /// </remarks>
    private static void TheLastBarAStreamCanCountIsIndexMax()
    {
        var core = new Core();
        Core.SmaStream sma = core.SmaOpen(Closes(60), 14);
        CountsToIndexMax(() => sma.OutRange, () => sma.Advance(), () => sma.Clone().Advance(), v => sma.Update(v), v => sma.Peek(v));
        /* Its Update tests one count for the ceiling and a period of 1. */
        Core.EmaStream ema = core.EmaOpen(Closes(60), 14);
        CountsToIndexMax(() => ema.OutRange, () => ema.Advance(), () => ema.Clone().Advance(), v => ema.Update(v), v => ema.Peek(v));
        /* A period of 1 tells the ceiling by the count's low 31 bits. */
        Core.EmaStream copy = core.EmaOpen(Closes(60), 1);
        CountsToIndexMax(() => copy.OutRange, () => copy.Advance(), () => copy.Clone().Advance(), v => copy.Update(v), v => copy.Peek(v));
        Console.WriteLine($"  Index-domain ceiling gate (rU4, absolute): {_u4Ceilings} "
            + $"ceiling(s) reached, {_u4Rejects} refusal set(s), {_u4Holds} unmoved range(s)");
        Check(_u4Ceilings >= 3 && _u4Rejects >= 3 && _u4Holds >= 3,
              "the index-domain ceiling gate ran fewer checks than it was written with");
    }

    private static void CountsToIndexMax(Func<OutRange> range, Action advance, Action advanceClone, Action<double> update, Func<double, double> peek)
    {
        OutRange at = range();
        for (int i = at.BegIdx + at.Count; i < Core.IndexMax; i++)
        {
            advance();
        }
        advanceClone();
        update(1.0);
        OutRange full = range();
        Check(full.BegIdx == at.BegIdx && full.BegIdx + full.Count == Core.IndexMax + 1,
              $"the last bar a stream counts is IndexMax, reached ({full.BegIdx},{full.Count})");
        _u4Ceilings++;

        /* Terminal, unlike a non-finite bar: the repeat is what proves no call
           clears it. */
        Check(RefusesPastTheCeiling(advance)
                  && RefusesPastTheCeiling(() => update(1.0))
                  && RefusesPastTheCeiling(() => update(double.NaN))
                  && RefusesPastTheCeiling(advance),
              "every counting call past IndexMax must throw OutOfRangeEndIndex");
        Check(double.IsFinite(peek(1.0)),
              "Peek counts no bar, so it stays answerable past the ceiling");
        _u4Rejects++;

        OutRange after = range();
        Check(after.BegIdx == full.BegIdx && after.Count == full.Count,
              "a refused call past the ceiling moves nothing");
        _u4Holds++;
    }

    /* The code, not the exception type: rU3 and rU4 are both ArgumentExceptions at
       this tier, so a type test would pass on the wrong rule. */
    private static bool RefusesPastTheCeiling(Action a)
    {
        try
        {
            a();
            return false;
        }
        catch (Exception e) when (e is ITALibFailure f)
        {
            return f.RetCode == RetCode.OutOfRangeEndIndex;
        }
    }

    /* ------------------------------------------------- opener arguments */

    private static void StreamRejects(Action body, string what, string? paramName, params string[] needles)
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
            string msg = e.Message ?? "";
            string? missing = needles.FirstOrDefault(n => !msg.Contains(n, StringComparison.Ordinal));
            if (e is not ArgumentException ae || e is ArgumentOutOfRangeException
                || (e as ITALibFailure)?.RetCode != RetCode.BadParam
                || ae.ParamName != paramName || missing != null)
            {
                _failures++;
                Console.WriteLine("  FAIL: " + what + " (threw " + e.GetType().Name + " \"" + msg + "\" naming "
                                  + ((e as ArgumentException)?.ParamName ?? "nothing") + ")");
            }
        }
    }

    private static void StreamAccepts(Action body, string what)
    {
        _checks++;
        try
        {
            body();
        }
        catch (Exception e)
        {
            _failures++;
            Console.WriteLine("  FAIL: " + what + " must open (threw " + e.GetType().Name + ": " + e.Message + ")");
        }
    }

    /// <summary>Every opener tier names an empty leg or output under its own
    /// <c>"&lt;NAME&gt; &lt;verb&gt;: "</c> prefix.</summary>
    /// <remarks>A span cannot be null, so "absent" is an empty span. The history
    /// leg is the exception: empty there is a short history (rule rS7).</remarks>
    private static void OpenersCheckTheirArguments()
    {
        var core = new Core();
        double[] input = Closes(252);
        var output = new double[252];
        var output2 = new double[252];
        var outI = new int[252];
        var periods = new double[252];
        Array.Fill(periods, 5.0);
        double[] empty = [];

        StreamRejects(() => core.SmaOpenAndFill(input, 30, empty),
            "SmaOpenAndFill(outReal empty)", "outReal", "SMA openAndFill: outReal has length 0");
        StreamRejects(() => core.Cdl3outsideOpen(input, empty, input, input),
            "Cdl3outsideOpen(inHigh empty), a leg the body never reads", "inHigh", "CDL3OUTSIDE open: inHigh is empty");
        StreamRejects(() => core.Cdl3outsideOpenAndFill(input, input, empty, input, outI),
            "Cdl3outsideOpenAndFill(inLow empty)", "inLow", "CDL3OUTSIDE openAndFill: inLow is empty");
        StreamRejects(() => core.CdldojiOpen(input, input, input, empty),
            "CdldojiOpen(inClose empty)", "inClose", "CDLDOJI open: inClose is empty");
        StreamRejects(() => core.CdldojiOpen(input, input, input, input.AsSpan(0, 251)),
            "CdldojiOpen(inClose one short)", "inClose", "CDLDOJI open: inClose has length 251, needs 252");
        StreamRejects(() => core.StochOpen(input, input, empty, 5, 3, MAType.SMA, 3, MAType.SMA),
            "StochOpen(inClose empty)", "inClose", "STOCH open: inClose is empty");
        StreamRejects(() => core.StochOpenAndFill(input, input, input, 5, 3, MAType.SMA, 3, MAType.SMA, output, empty),
            "StochOpenAndFill(outSlowD empty)", "outSlowD", "STOCH openAndFill: outSlowD has length 0");
        StreamRejects(() => core.MavpOpen(input, empty, 2, 30, MAType.SMA),
            "MavpOpen(inPeriods empty)", "inPeriods", "MAVP open: inPeriods is empty");
        StreamRejects(() => core.MavpOpenAndFill(input, periods, 2, 30, MAType.SMA, empty),
            "MavpOpenAndFill(outReal empty)", "outReal", "MAVP openAndFill: outReal has length 0");
        StreamRejects(() => core.MaOpenAndFill(input, 30, MAType.EMA, empty),
            "MaOpenAndFill(outReal empty)", "outReal", "MA openAndFill: outReal has length 0");

        // Rule rS3 ahead of the buffer rules.
        StreamRejects(() => core.SmaOpenAndFill(input, 0, empty),
            "a bad parameter outranks an empty output", null, "SMA openAndFill: bad parameter");
        StreamRejects(() => core.StochOpenAndFill(input, input, input, 0, 3, MAType.SMA, 3, MAType.SMA, output, empty),
            "a bad parameter outranks an empty output on a composed tier", null, "STOCH openAndFill: bad parameter");

        // A C# enum is not a closed domain.
        foreach (int raw in new[] { 999, -1, (int)Enum.GetValues<MAType>()[^1] + 1 })
        {
            var t = (MAType)raw;
            StreamRejects(() => core.MaOpen(input, 30, t), $"MaOpen((MAType){raw})", null, "MA open: bad parameter");
            StreamRejects(() => core.MaOpenAndFill(input, 30, t, output), $"MaOpenAndFill((MAType){raw})", null,
                "MA openAndFill: bad parameter");
            StreamRejects(() => core.BbandsOpen(input, 20, 2.0, 2.0, t), $"BbandsOpen((MAType){raw})", null,
                "BBANDS open: bad parameter");
            StreamRejects(() => core.MavpOpen(input, periods, 2, 30, t), $"MavpOpen((MAType){raw})", null,
                "MAVP open: bad parameter");
        }

        // Controls: the same calls with every argument supplied still open.
        StreamAccepts(() => core.SmaOpenAndFill(input, 30, output), "SmaOpenAndFill");
        StreamAccepts(() => core.Cdl3outsideOpen(input, input, input, input), "Cdl3outsideOpen");
        StreamAccepts(() => core.StochOpenAndFill(input, input, input, 5, 3, MAType.SMA, 3, MAType.SMA, output, output2),
            "StochOpenAndFill");
        StreamAccepts(() => core.MavpOpenAndFill(input, periods, 2, 30, MAType.SMA, output), "MavpOpenAndFill");
        var last = Enum.GetValues<MAType>()[^1];
        StreamAccepts(() => core.MaOpen(input, 30, last), $"MaOpen({last})");
        StreamAccepts(() => core.BbandsOpen(input, 20, 2.0, 2.0, last), $"BbandsOpen({last})");
    }

    /// <summary>An empty history is a short history (rule rS7), answered after
    /// every other opener check.</summary>
    private static void AnEmptyHistoryIsAShortHistory()
    {
        var core = new Core();
        double[] empty = [];
        double[] input = Closes(252);
        double[] outReal = new double[252];

        CheckRetCode(() => core.SmaOpenAndFill(empty, 30, outReal), RetCode.InsufficientHistory,
            "the fill answers it", "SMA openAndFill: ");
        CheckRetCode(() => core.MaOpen(empty, 30, MAType.EMA), RetCode.InsufficientHistory,
            "the dispatch tier answers it too", "MA open: ");
        // Beside an empty history an empty leg has the history's length.
        CheckThrows<InsufficientHistoryException>(
            () => core.CdldojiOpen(empty, empty, empty, empty), "a candlestick on four empty legs");
        CheckRetCode(() => core.CdldojiOpenAndFill(empty, empty, empty, empty, new int[252]), RetCode.InsufficientHistory,
            "a candlestick fill on four empty legs", "CDLDOJI openAndFill: ");
        CheckRetCode(() => core.MavpOpen(empty, empty, 2, 30, MAType.SMA), RetCode.InsufficientHistory,
            "the period bank answers it too", "MAVP open: ");

        // Every argument check outranks it. Beside a non-empty history an empty
        // leg is an absent one.
        CheckRetCode(() => core.CdldojiOpen(input, empty, input, input), RetCode.BadParam,
            "an empty leg beside a full history is absent", "CDLDOJI open: inHigh is empty");
        CheckRetCode(() => core.CdldojiOpen(empty, input, input, input), RetCode.BadParam,
            "the legs' length disagreement outranks the empty history", "CDLDOJI open: ");
        CheckRetCode(() => core.MaOpen(empty, 30, (MAType)999), RetCode.BadParam,
            "an out-of-domain MAType outranks the empty history", "MA open: ");
        CheckRetCode(() => core.SmaOpenAndFill(empty, 0, outReal), RetCode.BadParam,
            "a bad parameter outranks the empty history", "SMA openAndFill: ");
        CheckRetCode(() => core.SmaOpenAndFill(empty, 30, empty), RetCode.BadParam,
            "an empty output outranks the empty history", "SMA openAndFill: outReal is empty");

        // A one-bar history reaches the warm-up check, after the arguments.
        CheckThrows<InsufficientHistoryException>(
            () => core.SmaOpen(new double[1], 30), "a one-bar history reaches the warm-up check");
    }

    /* ------------------------------------------- handle state, field by field */

    private static int _stLeaves;
    private static int _stArrays;
    private static int _stSubs;
    private static int _stRejects;

    /// <summary>Append the path of every field where <paramref name="a"/> and
    /// <paramref name="b"/> differ, walking arrays element by element and
    /// sub-handles recursively.</summary>
    /// <remarks>Reference identity ends the walk, which keeps the shared
    /// <see cref="Core"/> out of it. With <paramref name="clone"/> set, identity
    /// is itself a finding for anything a later <c>Update</c> could write
    /// through: an empty array has no element to write.</remarks>
    private static void StateDiff(object? a, object? b, string path, List<string> diffs, bool clone, int depth = 0)
    {
        if (ReferenceEquals(a, b))
        {
            if (clone && a is not null and not Core and not string && a is not Array { Length: 0 })
            {
                diffs.Add(path + ": the clone shares this " + a.GetType().Name);
            }
            return;
        }
        if (a is null || b is null)
        {
            diffs.Add(path + ": one side is null");
            return;
        }
        Type t = a.GetType();
        if (t != b.GetType())
        {
            diffs.Add(path + ": " + t.Name + " vs " + b.GetType().Name);
            return;
        }
        if (depth > 24)
        {
            diffs.Add(path + ": nested deeper than this walk goes");
            return;
        }
        if (a is Array aa)
        {
            var ba = (Array)b;
            if (aa.Length != ba.Length)
            {
                diffs.Add(path + ": length " + aa.Length + " vs " + ba.Length);
                return;
            }
            for (int i = 0; i < aa.Length; i++)
            {
                StateDiff(aa.GetValue(i), ba.GetValue(i), path + "[" + i + "]", diffs, clone, depth + 1);
            }
            return;
        }
        // Raw bits, not Equals: a slot holding -0.0 where the twin holds 0.0 was written.
        if (a is double da)
        {
            _stLeaves++;
            if (BitConverter.DoubleToInt64Bits(da) != BitConverter.DoubleToInt64Bits((double)b))
            {
                diffs.Add(path + ": " + da + " vs " + b);
            }
            return;
        }
        if (a is float fa)
        {
            _stLeaves++;
            if (BitConverter.SingleToInt32Bits(fa) != BitConverter.SingleToInt32Bits((float)b))
            {
                diffs.Add(path + ": " + fa + " vs " + b);
            }
            return;
        }
        if (t.IsPrimitive || t.IsEnum || a is string)
        {
            _stLeaves++;
            if (!a.Equals(b))
            {
                diffs.Add(path + ": " + a + " vs " + b);
            }
            return;
        }
        foreach (FieldInfo f in t.GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic))
        {
            StateDiff(f.GetValue(a), f.GetValue(b), path + "." + f.Name, diffs, clone, depth + 1);
        }
    }

    private static string Report(List<string> diffs) =>
        diffs.Count > 4 ? string.Join("; ", diffs.Take(4)) + $" (+{diffs.Count - 4} more)" : string.Join("; ", diffs);

    /* An opener takes spans, which reflection cannot box, so each one gets an
       IL thunk that converts its array arguments on the way in. */
    private static Func<Core, object[], object> OpenerThunk(MethodInfo open)
    {
        var dm = new DynamicMethod("open_" + open.Name, typeof(object), [typeof(Core), typeof(object[])],
                                   typeof(StreamApiTest).Module, skipVisibility: true);
        ILGenerator il = dm.GetILGenerator();
        MethodInfo toSpan = typeof(ReadOnlySpan<double>).GetMethod("op_Implicit", [typeof(double[])])!;
        il.Emit(OpCodes.Ldarg_0);
        ParameterInfo[] ps = open.GetParameters();
        for (int i = 0; i < ps.Length; i++)
        {
            il.Emit(OpCodes.Ldarg_1);
            il.Emit(OpCodes.Ldc_I4, i);
            il.Emit(OpCodes.Ldelem_Ref);
            if (ps[i].ParameterType == typeof(ReadOnlySpan<double>))
            {
                il.Emit(OpCodes.Castclass, typeof(double[]));
                il.Emit(OpCodes.Call, toSpan);
            }
            else
            {
                il.Emit(OpCodes.Unbox_Any, ps[i].ParameterType);
            }
        }
        il.Emit(OpCodes.Call, open);
        il.Emit(OpCodes.Ret);
        return dm.CreateDelegate<Func<Core, object[], object>>();
    }

    /* Bar i of the series feeding one input, keeping high above and low below
       the body, volume positive, and the body's size varying bar to bar. */
    private static double SlotBar(string slot, int i, bool unitDomain)
    {
        if (unitDomain)
        {
            return slot == "inReal1" ? 0.5 * Math.Cos(0.07 * i) : 0.6 * Math.Sin(0.1 * i);
        }
        double close = 100.0 + 10.0 * Math.Sin(0.1 * i) + 0.013 * i;
        return slot switch
        {
            "inOpen" => close - 0.4 - 0.3 * Math.Sin(0.23 * i),
            "inHigh" => close + Math.Abs(Math.Sin(1.3 * i)) + 0.9,
            "inLow" => close - Math.Abs(Math.Sin(1.7 * i)) - 0.9,
            "inVolume" => 1000.0 + 10.0 * i,
            "inPeriods" => 5.0 + (i % 20),
            "inReal1" => 95.0 + 8.0 * Math.Cos(0.07 * i) + 0.01 * i,
            _ => close,
        };
    }

    /* A legal bar far off the series. Probed in both directions because a gap up
       never moves a rolling MIN and a gap down never moves a MAX, and the body
       flips so a candlestick sees a different direction, not just a level. */
    private static double OutlierBar(string slot, int i, bool up, bool unitDomain)
    {
        if (unitDomain)
        {
            return up ? 0.98 : -0.98;
        }
        double b = (up ? 1.4 : 0.6) * (100.0 + 10.0 * Math.Sin(0.1 * i) + 0.013 * i);
        return slot switch
        {
            "inOpen" => up ? b - 2.0 : b + 2.0,
            "inHigh" => b + 3.0,
            "inLow" => b - 3.0,
            "inVolume" => up ? 9000.0 : 40.0,
            "inPeriods" => up ? 27.0 : 3.0,
            "inReal1" => 0.9 * b,
            _ => b,
        };
    }

    private static object? Call(MethodInfo m, object target, object?[]? args)
    {
        try
        {
            return m.Invoke(target, args);
        }
        catch (TargetInvocationException e) when (e.InnerException != null)
        {
            System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(e.InnerException).Throw();
            throw;
        }
    }

    /// <summary>Every handle's whole state, not just its value, survives a
    /// <c>Peek</c> and a rejected <c>Update</c>, and a <c>Clone</c> is equal to
    /// its source and shares nothing a later <c>Update</c> writes.</summary>
    /// <remarks>
    /// <para>The value legs elsewhere cannot see a write that leaves the value
    /// alone: a candlestick whose pattern this series never fires reads 0 either
    /// side of it. <c>twin</c> has the same opener and none of the probes, so
    /// every field of the two must agree bit for bit.</para>
    /// <para>The handle count is reflection over the emitted types, not the walk's
    /// own tally, so a handle the sweep skips is a failure.</para>
    /// </remarks>
    private static void HandleStateHoldsOnEveryHandle()
    {
        var core = new Core();
        var unhandled = new List<string>();
        int swept = 0;
        int registered = typeof(Core).GetNestedTypes(BindingFlags.Public)
            .Count(t => t.Name.EndsWith("Stream", StringComparison.Ordinal));

        foreach (FuncInfo f in FunctionCatalog.Default.Where(f => (f.Flags & FuncFlags.Stream) != 0))
        {
            string pascal = string.Concat(f.Name.Split('_')
                .Select(w => char.ToUpperInvariant(w[0]) + w[1..].ToLowerInvariant()));
            Type? handle = typeof(Core).GetNestedType(pascal + "Stream", BindingFlags.Public);
            MethodInfo? open = typeof(Core).GetMethod(pascal + "Open", BindingFlags.Public | BindingFlags.Instance);
            MethodInfo? update = handle?.GetMethod("Update", BindingFlags.Public | BindingFlags.Instance);
            MethodInfo? peek = handle?.GetMethod("Peek", BindingFlags.Public | BindingFlags.Instance);
            MethodInfo? clone = handle?.GetMethod("Clone", BindingFlags.Public | BindingFlags.Instance);
            if (handle == null || open == null || update == null || peek == null || clone == null)
            {
                unhandled.Add(f.Name + ": missing one of the handle, Open, Update, Peek or Clone");
                continue;
            }

            bool unitDomain = f.Group == FunctionGroup.MathTransform;
            int n = f.CreateCall(core).Lookback() + 4;
            ParameterInfo[] ops = open.GetParameters();
            var args = new object[ops.Length];
            bool skip = false;
            for (int i = 0; i < ops.Length && !skip; i++)
            {
                Type pt = ops[i].ParameterType;
                if (pt == typeof(ReadOnlySpan<double>))
                {
                    var series = new double[n];
                    for (int k = 0; k < n; k++)
                    {
                        series[k] = SlotBar(ops[i].Name!, k, unitDomain);
                    }
                    args[i] = series;
                }
                else if (pt == typeof(int))
                {
                    args[i] = int.MinValue;
                }
                else if (pt == typeof(double))
                {
                    args[i] = Core.RealDefault;
                }
                else if (pt == typeof(MAType))
                {
                    args[i] = (MAType)int.MinValue;
                }
                else
                {
                    unhandled.Add(f.Name + ": opener parameter of type " + pt.Name);
                    skip = true;
                }
            }
            if (skip)
            {
                continue;
            }

            string[] slots = update.GetParameters().Select(p => p.Name!).ToArray();
            object[] Bar(Func<string, double> value) => slots.Select(sl => (object)value(sl)).ToArray();
            object[] barA = Bar(sl => SlotBar(sl, n, unitDomain));
            object[] barB = Bar(sl => SlotBar(sl, n + 1, unitDomain));
            object[] barUp = Bar(sl => OutlierBar(sl, n, true, unitDomain));
            object[] barDown = Bar(sl => OutlierBar(sl, n, false, unitDomain));

            try
            {
                Func<Core, object[], object> opener = OpenerThunk(open);
                object h = opener(core, args);
                object twin = opener(core, args);
                var diffs = new List<string>();

                Call(peek, h, barUp);
                Call(peek, h, barDown);
                StateDiff(h, twin, f.Name, diffs, clone: false);
                Check(diffs.Count == 0, f.Name + ": Peek wrote the handle -> " + Report(diffs));

                for (int j = 0; j < slots.Length; j++)
                {
                    foreach (double value in new[] { double.NaN, double.PositiveInfinity, double.NegativeInfinity })
                    {
                        object[] bad = (object[])barA.Clone();
                        bad[j] = value;
                        StreamRejects(() => Call(update, h, bad), $"{f.Name}: Update with {slots[j]} at {value}",
                                      slots[j], f.Name + " update: ");
                        StreamRejects(() => Call(peek, h, bad), $"{f.Name}: Peek with {slots[j]} at {value}",
                                      slots[j], f.Name + " peek: ");
                    }
                    _stRejects++;
                }
                diffs.Clear();
                StateDiff(h, twin, f.Name, diffs, clone: false);
                Check(diffs.Count == 0, f.Name + ": a rejected Update wrote the handle -> " + Report(diffs));

                object c = Call(clone, h, null)!;
                diffs.Clear();
                StateDiff(c, h, f.Name, diffs, clone: true);
                Check(diffs.Count == 0, f.Name + ": Clone is not an equal, unshared copy -> " + Report(diffs));

                Call(update, c, barA);
                diffs.Clear();
                StateDiff(h, twin, f.Name, diffs, clone: false);
                Check(diffs.Count == 0, f.Name + ": the clone's Update reached the original -> " + Report(diffs));
                diffs.Clear();
                StateDiff(c, h, f.Name, diffs, clone: false);
                Check(diffs.Count > 0, f.Name + ": an Update left no trace the walk can see");

                object? onH = Call(update, h, barA);
                object? onTwin = Call(update, twin, barA);
                diffs.Clear();
                StateDiff(onH, onTwin, f.Name + ".Update", diffs, clone: false);
                StateDiff(h, twin, f.Name, diffs, clone: false);
                StateDiff(c, h, f.Name, diffs, clone: false);
                Check(diffs.Count == 0, f.Name + ": the probed handle, its twin and its clone diverge on one bar -> "
                      + Report(diffs));

                Call(update, c, barB);
                Call(update, h, barB);
                diffs.Clear();
                StateDiff(c, h, f.Name, diffs, clone: false);
                Check(diffs.Count == 0, f.Name + ": the clone and the original diverge on a second bar -> "
                      + Report(diffs));

                FieldInfo[] fields = handle.GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                if (fields.Any(fl => fl.FieldType.IsArray))
                {
                    _stArrays++;
                }
                if (fields.Any(fl => fl.GetValue(h)?.GetType().Name.EndsWith("Stream", StringComparison.Ordinal) == true))
                {
                    _stSubs++;
                }
                swept++;
            }
            catch (Exception e)
            {
                unhandled.Add(f.Name + " -> " + e.GetType().Name + ": " + e.Message);
            }
        }

        foreach (string u in unhandled)
        {
            Console.WriteLine("  (not swept: " + u + ")");
        }
        Check(unhandled.Count == 0, "every registered handle is reachable and opens on its own lookback");
        Check(registered > 0 && swept == registered,
            $"the state sweep covered every emitted handle type ({swept}/{registered})");
        Check(_stLeaves > 50000, $"the state walk compared only {_stLeaves} field value(s)");
        Check(_stArrays > 100, $"only {_stArrays} handle(s) carry an array field");
        Check(_stSubs >= 13, $"only {_stSubs} handle(s) hold a sub-stream");
        Console.WriteLine($"  Handle-state sweep: {swept}/{registered} handles, {_stLeaves} leaves, "
                          + $"{_stArrays} with arrays, {_stSubs} with sub-streams, {_stRejects} rejected bars");
    }

    public static int Run()
    {
        StreamMatchesBatch();
        PeekDoesNotCommit();
        CloneIsAnIndependentDeepCopy();
        OpenAndFillMatchesBatch();
        MavpBankMatchesBatchOnEveryMaType();
        OutRangeTracksTheBatchRange();
        MisuseThrowsTheDocumentedException();
        OpenAndFillRejectsAliasing();
        CrossTypedOpenAndFillOverlapIsRejected();
        APartialOverlapIsCheckedAfterTheHistory();
        NullArgumentsAreNamed();
        AHistoryPastTheIndexDomainIsAnIndexFault();
        OpenersCheckTheirArguments();
        AnEmptyHistoryIsAShortHistory();
        ARefusedCombinationOutranksAShortHistory();
        TheFillOutputBoundFromBothSides();
        TheFillOutputBoundHoldsOnEveryTier();
        // Literal floors, HERE and not inside the methods above: a floor that
        // rides its own method is deleted along with the call it guards.
        Check(_s5 >= 5, $"the fill-capacity gate ran fewer checks than it was written with ({_s5})");
        Check(_mavpConfigs >= 39, $"the MAVP bank sweep ran fewer configurations than it was written with ({_mavpConfigs})");
        IntegerSentinelSelectsTheDocumentedDefault();
        SettingsAreCapturedFromTheOpeningCore();
        UpdateDoesNotAllocate();
        PeekDoesNotAllocate();
        MaInlinesEveryUpdateItCanHold();
        MultiOutputValueIsAStruct();
        CatalogueAgreesWithTheEmittedSurface();
        NonFiniteInputsAreRejected();
        ARejectedUpdateCostsNothingAndAdvanceCostsOneBar();
        WhatUpdateReturnsIsWhatTheHandleHolds();
        TheLastBarAStreamCanCountIsIndexMax();
        HandleStateHoldsOnEveryHandle();

        if (_failures == 0)
        {
            Console.WriteLine($"StreamApiTest: ALL PASS ({_checks} checks)");
            return 0;
        }
        Console.WriteLine($"StreamApiTest: {_failures} of {_checks} checks FAILED");
        return 1;
    }
}
