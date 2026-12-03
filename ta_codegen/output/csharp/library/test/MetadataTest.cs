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
 *  080326 MF,CC  First Version.
 */

/* Hand-written test; ta_codegen never opens this file. */

using System;
using System.Collections.Frozen;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using TALib;
using TALib.Metadata;

namespace TALib.Test;

/// <summary>
/// The contract of the shipped metadata catalogue, and of calling a function
/// chosen at run time.
/// </summary>
/// <remarks>
/// <para>What this file does NOT do is re-assert what a cross-language gate
/// already proves. <c>ta_regtest --codegen --language=csharp</c> compares every
/// row of this catalogue against the C library's <c>ta_abstract</c>, and drives
/// <see cref="ParamHolder"/> for every function with the output values
/// compared to C. So the numbers and the dispatch are covered from outside;
/// what is covered here is the surface a C# caller touches and no server ever
/// sees, plus the two shapes an external oracle structurally cannot check:
/// an <em>extra</em> flag bit, and the catalogue's own invariants.</para>
/// <para>Deliberately not modelled on the Java <c>MetadataTest</c>'s counting:
/// most of its 896 checks are two loops asserting strings are non-empty, and
/// its flag assertions are presence tests <c>(flags &amp; C) != 0</c> that pass
/// on any overlapping bit. Every flag assertion here is an exact comparison
/// against a generated constant instead.</para>
/// </remarks>
public static class MetadataTest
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

    private static void CheckCode(RetCode expected, Action body, string what)
    {
        _checks++;
        try
        {
            body();
            _failures++;
            Console.WriteLine($"  FAIL: {what} (nothing was thrown)");
        }
        catch (Exception e)
        {
            // Every code but the two index codes is carried by a TALibArgumentException.
            bool argument = expected is not (RetCode.OutOfRangeStartIndex or RetCode.OutOfRangeEndIndex);
            if (e is not ITALibFailure f || f.RetCode != expected
                || (argument && e is not TALibArgumentException))
            {
                _failures++;
                Console.WriteLine($"  FAIL: {what} (threw {e.GetType().Name})");
            }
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
            Console.WriteLine($"  FAIL: {what} (nothing was thrown)");
        }
        catch (Exception e) when (e is TException)
        {
            // expected
        }
        catch (Exception e)
        {
            _failures++;
            Console.WriteLine($"  FAIL: {what} (threw {e.GetType().Name})");
        }
    }

    /* ---------------------------------------------------------------- data */

    private const int N = 160;

    private static double[] Series(double baseline, double amplitude, double phase)
    {
        var o = new double[N];
        for (int i = 0; i < N; i++)
        {
            o[i] = baseline + (amplitude * Math.Sin((i / 9.0) + phase)) + (0.4 * Math.Cos((i / 3.0) + phase));
        }
        return o;
    }

    private static readonly double[] Close = Series(100.0, 8.0, 0.0);
    private static readonly double[] Open = Series(100.0, 8.0, 0.35);
    private static readonly double[] High = MakeHigh();
    private static readonly double[] Low = MakeLow();
    private static readonly double[] Volume = Series(1.0e6, 2.0e5, 1.1);
    private static readonly double[] OpenInterest = Series(5.0e5, 1.0e5, 0.7);

    private static double[] MakeHigh()
    {
        var o = new double[N];
        for (int i = 0; i < N; i++)
        {
            o[i] = Math.Max(Close[i], Open[i]) + 1.0 + Math.Abs(Math.Sin(i * 1.7));
        }
        return o;
    }

    private static double[] MakeLow()
    {
        var o = new double[N];
        for (int i = 0; i < N; i++)
        {
            o[i] = Math.Min(Close[i], Open[i]) - 1.0 - Math.Abs(Math.Cos(i * 1.3));
        }
        return o;
    }

    private static double[] ComponentSeries(PriceComponents c) => c switch
    {
        PriceComponents.Open => Open,
        PriceComponents.High => High,
        PriceComponents.Low => Low,
        PriceComponents.Close => Close,
        PriceComponents.Volume => Volume,
        _ => OpenInterest,
    };

    /* ------------------------------------------------------------ catalogue */

    private static void CatalogueIsComplete()
    {
        FunctionCatalog c = FunctionCatalog.Default;

        // Exact, not a threshold: a threshold would let functions disappear
        // without a word.
        Check(c.Count == CatalogFacts.FunctionCount,
            $"catalogue holds exactly {CatalogFacts.FunctionCount} functions (got {c.Count})");
        Check(ReferenceEquals(c, Core.Functions), "Core.Functions is the same catalogue");

        var names = new HashSet<string>(StringComparer.Ordinal);
        for (int i = 0; i < c.Count; i++)
        {
            FuncInfo f = c[i];
            Check(names.Add(f.Name), $"{f.Name}: appears once");
            Check(ReferenceEquals(c[f.Name], f), $"{f.Name}: name lookup round-trips");
            Check(f.Outputs.Length > 0, $"{f.Name}: has at least one output");
            Check(f.Hint.Length > 0, $"{f.Name}: carries a hint");
        }

        Check(string.CompareOrdinal(c[0].Name, c[c.Count - 1].Name) < 0, "catalogue is name-ordered");
        CheckThrows<KeyNotFoundException>(() => _ = c["NOSUCHFUNCTION"], "unknown name throws");
        Check(!c.TryGet("NOSUCHFUNCTION", out _), "TryGet reports an unknown name");
        Check(c.TryGet("SMA", out FuncInfo? sma) && sma.Name == "SMA", "TryGet finds a known name");

        // Case-insensitivity is a contract, not an accident (issue #278): once
        // each backend spells the streaming API in its own idiom, "SMA" is the
        // only spelling a caller can rely on across all four, so the catalogue
        // folds ASCII case (StringComparer.OrdinalIgnoreCase) the way C's
        // TA_GetFuncHandle now does too.
        Check(c.TryGet("sma", out FuncInfo? smaLower) && smaLower.Name == "SMA",
              "lookup is case-insensitive, matching C, and still reports the canonical name");

        int inGroups = FunctionCatalog.Groups.Sum(g => c.InGroup(g).Count());
        Check(inGroups == c.Count, $"the groups partition the catalogue ({inGroups} vs {c.Count})");
        foreach (FunctionGroup g in FunctionCatalog.Groups)
        {
            Check(c.InGroup(g).Any(), $"group {g} is non-empty");
            Check(g.ToDisplayName().Length > 0, $"group {g} has a display name");
        }
    }

    /* --------------------------------------------------------- the case fold */

    /// <summary>
    /// #278: the by-name fold is swept over the whole catalogue, and it is only
    /// a fold -- it must not start resolving names no function has.
    /// </summary>
    private static void ByNameFoldsAsciiCase()
    {
        FunctionCatalog c = FunctionCatalog.Default;

        // Swept rather than spot-checked on "SMA". The names a partial fold
        // gets wrong are the long ones (CDL3STARSINSOUTH) and the ones carrying
        // a digit or an underscore (CDL2CROWS, HT_DCPERIOD), and no single name
        // stands in for those. Between the all-lower and the alternating
        // spelling every letter position is presented in both cases.
        int canonical = 0;
        foreach (FuncInfo f in c)
        {
            Check(c.TryGet(AsciiLower(f.Name), out FuncInfo? lower) && ReferenceEquals(lower, f),
                  $"{f.Name}: lower-case lookup finds it");
            Check(c.TryGet(Alternating(f.Name), out FuncInfo? mixed) && ReferenceEquals(mixed, f),
                  $"{f.Name}: mixed-case lookup finds it");

            // "Canonical" has to name something for a fold to fold onto it.
            // Both spellings probed above are derived from the stored one, and
            // here the fold is on both sides -- _byName is OrdinalIgnoreCase --
            // so a row stored in lower case is still found by every casing and
            // both lookups above stay green. Nothing in this sweep sees it.
            // Same assertion C (test_abstract.c, nameFoldCb) and Rust
            // (abstract_api.rs, registry_tests) carry.
            //
            // It is not the line that used to stand here. That one asserted
            // lower.Name == f.Name, "the name reported back stays canonical",
            // which cannot fail: ReferenceEquals(lower, f) above pins the two
            // to one object, so it compared a name to itself.
            //
            // The defect does not escape the suite without this line -- the
            // rest of it is keyed on the stored spelling ordinally -- but
            // nothing that fails names it. Measured, by lower-casing the TRIX
            // row: four MetadataTest checks fail (no typed overload matched,
            // compared every function, XML describes trix, XML describes every
            // function), plus NoPhantomIoTest and StreamApiTest. This line
            // fails here instead, saying what is actually wrong.
            Check(IsStoredUpperCase(f.Name), $"{f.Name}: is stored in its canonical upper case");
            canonical++;
        }

        // The sweep's own non-vacuity guard, the counterpart of C's
        // `nbCanonical == 0` check. It is insurance, not a second
        // discriminator: RegistryIsComplete already fails on an empty
        // catalogue, so the only way here is if enumeration stopped agreeing
        // with Count.
        Check(canonical > 0 && canonical == c.Count,
              $"the canonical-spelling check ran on every row ({canonical}/{c.Count})");

        // What actually holds the line, and the reason it is spelled as the
        // comparer rather than as a Unicode probe.
        //
        // The fold must not widen: Java's Locale.ROOT fold maps the dotless 'i'
        // (U+0131) onto 'I' and the long 's' (U+017F) onto 'S', so "sın"
        // reaches SIN and "ſma" reaches SMA there. OrdinalIgnoreCase does not.
        // But this project sets InvariantGlobalization=true, and in that mode
        // ToUpperInvariant leaves U+017F alone -- so a catalogue rebuilt on a
        // ToUpperInvariant comparer passes the three probes below unchanged.
        // Measured, not assumed: with the comparer swapped, the suite is
        // ALL PASS under InvariantGlobalization=true and fails exactly
        // "U+017F does not fold onto SMA" under ICU.
        //
        // So the probes are kept -- they are true, and they bite for anyone who
        // runs the suite under ICU -- but the assertion that discriminates in
        // either mode is that the comparer is the ordinal one. Ordinal
        // comparison is defined without reference to a culture, which is the
        // property being claimed; asking the dictionary which comparer it holds
        // states that directly instead of inferring it from a spelling.
        FieldInfo? byName = typeof(FunctionCatalog)
            .GetField("_byName", BindingFlags.Instance | BindingFlags.NonPublic);
        Check(byName is not null, "the catalogue still keeps its by-name index in _byName");
        var index = byName?.GetValue(c) as FrozenDictionary<string, FuncInfo>;
        Check(index is not null, "the by-name index is a FrozenDictionary");
        Check(ReferenceEquals(index?.Comparer, StringComparer.OrdinalIgnoreCase),
              "the by-name index folds with StringComparer.OrdinalIgnoreCase, not a culture-aware comparer");

        Check(!c.TryGet("SİN", out _), "U+0130 does not fold onto SIN");
        Check(!c.TryGet("sın", out _), "U+0131 does not fold onto SIN");
        Check(!c.TryGet("ſma", out _), "U+017F does not fold onto SMA");

        Check(!c.TryGet("sma ", out _), "a trailing space is still part of the name");
        Check(!c.TryGet(" sma", out _), "a leading space is still part of the name");
        Check(!c.TryGet("ht-dcperiod", out _), "a separator is still part of the name");
        Check(!c.TryGet("", out _), "the empty name resolves to nothing");
        Check(!c.TryGet(new string('s', 512), out _), "a name longer than any real one matches nothing");
    }

    /// <summary>
    /// True if the stored spelling carries no ASCII lower case.
    /// </summary>
    /// <remarks>
    /// Spelled as "no lower-case letter" rather than <c>s == s.ToUpperInvariant()</c>
    /// so it stays an ASCII claim, and so it does not depend on whether the run
    /// is globalization-invariant: a name is upper case here in the same sense
    /// <see cref="AsciiLower"/> is a fold, and neither borrows a culture's opinion.
    /// </remarks>
    private static bool IsStoredUpperCase(string s)
    {
        foreach (char ch in s)
        {
            if (ch >= 'a' && ch <= 'z')
            {
                return false;
            }
        }
        return true;
    }

    /// <summary>ASCII-only lower fold, so the probe cannot inherit the bug it looks for.</summary>
    private static string AsciiLower(string s)
    {
        char[] out_ = s.ToCharArray();
        for (int i = 0; i < out_.Length; i++)
        {
            if (out_[i] >= 'A' && out_[i] <= 'Z')
            {
                out_[i] = (char)(out_[i] + ('a' - 'A'));
            }
        }
        return new string(out_);
    }

    /// <summary>Every letter position lands in both cases across the two probes.</summary>
    private static string Alternating(string s)
    {
        char[] out_ = s.ToCharArray();
        for (int i = 0; i < out_.Length; i++)
        {
            char ch = out_[i];
            bool up = i % 2 != 0;
            if (ch >= 'A' && ch <= 'Z' && !up)
            {
                out_[i] = (char)(ch + ('a' - 'A'));
            }
            else if (ch >= 'a' && ch <= 'z' && up)
            {
                out_[i] = (char)(ch - ('a' - 'A'));
            }
        }
        return new string(out_);
    }

    /* ----------------------------------------------------- domain invariants */

    private static void DomainsAreCoherent()
    {
        int ranges = 0;
        int lists = 0;
        foreach (FuncInfo f in FunctionCatalog.Default)
        {
            foreach (OptInputInfo o in f.OptInputs)
            {
                string where = $"{f.Name}.{o.ParamName}";
                Check(o.ParamName.Length > 0 && o.DisplayName.Length > 0, $"{where}: named");
                switch (o.Domain)
                {
                    case OptInputDomain.IntegerRange r:
                        ranges++;
                        Check(r.Min <= r.Default && r.Default <= r.Max,
                            $"{where}: default {r.Default} is inside [{r.Min}, {r.Max}]");
                        CheckSweep(where, r.Sweep().Select(v => (double)v), r.Min, r.Max, r.Default);
                        CheckSweepReachesTheEnd(where, r.Sweep().Select(v => (double)v),
                            r.SuggestedStart, r.SuggestedEnd, r.SuggestedIncrement);
                        break;
                    case OptInputDomain.RealRange r:
                        ranges++;
                        Check(r.Min <= r.Default && r.Default <= r.Max,
                            $"{where}: default {r.Default} is inside [{r.Min}, {r.Max}]");
                        Check(r.Precision >= 0, $"{where}: precision is not negative");
                        CheckSweep(where, r.Sweep(), r.Min, r.Max, r.Default);
                        CheckSweepReachesTheEnd(where, r.Sweep(),
                            r.SuggestedStart, r.SuggestedEnd, r.SuggestedIncrement);
                        break;
                    case OptInputDomain.IntegerList l:
                        lists++;
                        Check(l.Values.Length > 0, $"{where}: the choice list is populated");
                        Check(l.Values.Any(v => v.Value == l.Default),
                            $"{where}: the default {l.Default} is one of the choices");
                        Check(l.ToValueListString().StartsWith("0=", StringComparison.Ordinal),
                            $"{where}: renders C's value list");
                        break;
                    default:
                        Check(false, $"{where}: unexpected domain {o.Domain.GetType().Name}");
                        break;
                }

                Check(Math.Abs(o.DefaultValue - o.Domain.DefaultValue) < 1e-12,
                    $"{where}: DefaultValue forwards to the domain");
            }
        }

        // Non-vacuity: the loops above must actually have run.
        Check(ranges > 100, $"swept {ranges} range parameters");
        Check(lists > 10, $"checked {lists} choice-list parameters");
    }

    /// <summary>A sweep must terminate, stay inside the domain, and never be empty.</summary>
    private static void CheckSweep(string where, IEnumerable<double> sweep, double min, double max, double def)
    {
        // Take() bounds a non-terminating sweep so a bug here fails the test
        // instead of hanging the suite.
        double[] values = sweep.Take(100_001).ToArray();
        Check(values.Length > 0 && values.Length <= 100_000, $"{where}: sweep is non-empty and terminates");
        Check(values.All(v => v >= min && v <= max), $"{where}: every swept value is inside the domain");
        if (values.Length == 1)
        {
            Check(Math.Abs(values[0] - def) < 1e-12,
                $"{where}: a degenerate sweep yields exactly the default");
        }
    }

    /// <summary>A sweep must actually reach the endpoint it advertises.</summary>
    /// <remarks>Asserting only "non-empty, in range, terminates" let SAREXT's
    /// <c>optInOffsetOnReverse</c> (0.01..0.15 step 0.01) silently stop at 0.14,
    /// because <c>0.01 + 14 * 0.01</c> is one ULP above 0.15.</remarks>
    private static void CheckSweepReachesTheEnd(string where, IEnumerable<double> sweep,
                                                double start, double end, double inc)
    {
        if (inc <= 0)
        {
            return;   // degenerate: yields the default, covered above
        }

        double[] values = sweep.Take(100_001).ToArray();
        double last = values[^1];
        Check(last > end - inc,
            $"{where}: sweep ends at {last}, within one step of the advertised end {end}");
        Check(Math.Abs(values[0] - start) < 1e-12, $"{where}: sweep starts at {start}");
    }

    /* -------------------------------------------------------- the flag census */

    private static void FlagsAreExact()
    {
        uint func = 0, input = 0, opt = 0, output = 0;
        foreach (FuncInfo f in FunctionCatalog.Default)
        {
            func |= (uint)f.Flags;
            foreach (InputInfo i in f.Inputs)
            {
                input |= (uint)i.Flags;
            }
            foreach (OptInputInfo o in f.OptInputs)
            {
                opt |= (uint)o.Flags;
            }
            foreach (OutputInfo o in f.Outputs)
            {
                output |= (uint)o.Flags;
            }
        }

        // EXACT, not a presence test. `(flags & X) != 0` structurally cannot
        // see an EXTRA bit: an emitter that OR'd a stray flag into every output
        // would pass a presence test and fails this one.
        Check(func == CatalogFacts.AllFunctionFlags,
            $"function flags OR to 0x{CatalogFacts.AllFunctionFlags:X8} (got 0x{func:X8})");
        Check(input == CatalogFacts.AllInputFlags,
            $"input flags OR to 0x{CatalogFacts.AllInputFlags:X8} (got 0x{input:X8})");
        Check(opt == CatalogFacts.AllOptInputFlags,
            $"optional-parameter flags OR to 0x{CatalogFacts.AllOptInputFlags:X8} (got 0x{opt:X8})");
        Check(output == CatalogFacts.AllOutputFlags,
            $"output flags OR to 0x{CatalogFacts.AllOutputFlags:X8} (got 0x{output:X8})");

        // The dead set is pinned, so the day a definition starts using one of
        // these the change is announced rather than absorbed.
        Check(CatalogFacts.DeadFlags.Length == CatalogFacts.DeadFlagCount,
            $"{CatalogFacts.DeadFlagCount} flag members are set by no function");
        Check(CatalogFacts.DeadFlags.Contains("FuncFlags.VolumeUsed"),
            "VolumeUsed is still set by no function (AD and OBV consume volume without the bit)");

        // And a spot check that the census is not vacuously zero.
        Check(FunctionCatalog.Default["CDLDOJI"].Flags.HasFlag(FuncFlags.Candlestick), "CDLDOJI is a candlestick");
        Check(!FunctionCatalog.Default["SMA"].Flags.HasFlag(FuncFlags.Candlestick), "SMA is not");
    }

    /* ------------------------------------------- unstable period, structurally */

    private static void UnstableIdAgreesWithTheFlag()
    {
        foreach (FuncInfo f in FunctionCatalog.Default)
        {
            bool flagged = f.Flags.HasFlag(FuncFlags.UnstablePeriod);
            Check(flagged == (f.UnstableId is not null),
                $"{f.Name}: the UnstablePeriod flag and UnstableId agree (flag={flagged}, id={f.UnstableId})");
        }

        // The two sides come from different places — the YAML `flags:` list and
        // an enums.yaml name match — so the assertion above is not a tautology.
        Check(FunctionCatalog.Default["RSI"].UnstableId == FuncUnstId.RSI, "RSI maps to its own id");
    }

    /* ------------------------------------------------- price bundles are ONE input */

    private static void PriceBundlesAreOneInput()
    {
        FuncInfo adx = FunctionCatalog.Default["ADX"];
        Check(adx.Inputs.Length == 1, $"ADX declares one input, not three (got {adx.Inputs.Length})");
        InputInfo price = adx.Inputs[0];
        Check(price.Kind == InputKind.Price, "ADX's input is a price bundle");
        Check(price.ParamName == "inPriceHLC", $"ADX's bundle is named inPriceHLC (got {price.ParamName})");
        Check(price.Requires(PriceComponents.High | PriceComponents.Low | PriceComponents.Close),
            "ADX consumes high, low and close");
        Check(!price.Requires(PriceComponents.Volume), "ADX does not consume volume");
        Check(price.SignatureOrder.Length == 3, "the typed method takes three arrays");

        // SignatureOrder must be the order Core.Adx actually declares them in.
        Check(price.SignatureOrder.SequenceEqual(
                new[] { PriceComponents.High, PriceComponents.Low, PriceComponents.Close }),
            "ADX's signature order is high, low, close");

        FuncInfo sma = FunctionCatalog.Default["SMA"];
        Check(sma.Inputs[0].Kind == InputKind.Real, "SMA takes a plain real series");
        Check((sma.Inputs[0].Flags & ~(InputFlags.Positive | InputFlags.Negative | InputFlags.Zero)) == InputFlags.None,
            "a real input carries no components");
        Check(sma.Inputs[0].SignatureOrder.IsEmpty, "a real input has an empty signature order");
    }

    private static void InputFlagsCarryComponentsAndSigns()
    {
        const InputFlags all = InputFlags.Positive | InputFlags.Negative | InputFlags.Zero;
        const InputFlags prices = InputFlags.PriceOpen | InputFlags.PriceHigh | InputFlags.PriceLow
                                  | InputFlags.PriceClose | InputFlags.PriceVolume | InputFlags.PriceOpenInterest;
        foreach (FuncInfo f in FunctionCatalog.Default)
        {
            foreach (InputInfo i in f.Inputs)
            {
                Check((i.Flags & all) != InputFlags.None && (i.Flags & ~(all | prices)) == 0,
                    $"{f.Name}.{i.ParamName}: flags are price bits and a non-empty set of the three signs ({i.Flags})");
                Check((i.Kind == InputKind.Price) == ((i.Flags & prices) != InputFlags.None)
                        && i.SignatureOrder.All(i.Requires),
                    $"{f.Name}.{i.ParamName}: price bits exactly on a price input, covering its signature order ({i.Flags})");
            }
        }

        FunctionCatalog c = FunctionCatalog.Default;
        Check(c["SMA"].Inputs[0].Flags == all, "SMA admits every sign");
        Check(c["SQRT"].Inputs[0].Flags == (InputFlags.Positive | InputFlags.Zero), "SQRT admits positive and zero");
        Check(c["ROC"].Inputs[0].Flags == InputFlags.Positive, "ROC admits positive only");
        Check(c["NATR"].Inputs[0].Flags
                == (InputFlags.PriceHigh | InputFlags.PriceLow | InputFlags.PriceClose | InputFlags.Positive),
            "NATR's price bundle admits positive only");
        Check(c["BETA"].Inputs.All(i => i.Flags == InputFlags.Positive), "both BETA inputs admit positive only");
    }

    /* ------------------------------------------------------------ binder misuse */

    private static void BinderRejectsMisuse()
    {
        FuncInfo sma = FunctionCatalog.Default["SMA"];
        FuncInfo stoch = FunctionCatalog.Default["STOCH"];
        FuncInfo doji = FunctionCatalog.Default["CDLDOJI"];
        var buf = new double[N];

        CheckThrows<ArgumentException>(() => sma.CreateCall().SetInput(5, Close), "input index out of range");
        CheckThrows<ArgumentException>(() => sma.CreateCall().SetOptInput(9, 30), "parameter index out of range");
        CheckThrows<ArgumentException>(() => sma.CreateCall().SetOutput(9, buf), "output index out of range");
        CheckThrows<ArgumentException>(() => sma.CreateCall().SetOptInput(0, 1.5), "a real value on an integer parameter");
        // The mirror of the line above, and the one that was missing: SMA's
        // optInTimePeriod is an IntegerRange, so a MAType must not bind to it.
        // Delegating this overload to SetOptInput(int, int) accepted it and bound
        // a period of 1.
        CheckThrows<ArgumentException>(
            () => sma.CreateCall().SetOptInput(0, MAType.EMA), "a MAType on a non-choice-list parameter");
        FuncInfo ma = FunctionCatalog.Default["MA"];
        CheckThrows<ArgumentException>(
            () => ma.CreateCall().SetOptInput(1, 1.5), "a real value on a choice-list parameter");
        // ...and the choice-list parameter still accepts what it should.
        Check(ma.CreateCall().SetOptInput(1, MAType.EMA) is not null, "a MAType binds to a choice list");
        CheckThrows<ArgumentException>(() => stoch.CreateCall().SetInput(0, Close), "a real series on a price input");
        CheckThrows<ArgumentException>(
            () => sma.CreateCall().SetPriceInput(0, PriceComponents.High, High), "a price component on a real input");
        /* An unconsumed component is ACCEPTED and ignored, matching C's
           SET_PARAM_INFO and Java's ParamHolder. This asserted the opposite until
           issue #164: no function in the catalogue consumes OpenInterest, so the
           six-argument bundle call -- the natural way to drive the binder
           generically -- threw for every price function here while working
           against C and Java, and the two in-process suites encoded opposite
           contracts. Java's MetadataTest binds all six to every price function;
           this now agrees with it. */
        Check(stoch.CreateCall().SetPriceInput(0, PriceComponents.Volume, Volume) is not null,
            "a component the function does not consume is accepted and ignored");
        Check(stoch.CreateCall().SetPriceInput(0, open: Open, high: High, low: Low,
                  close: Close, volume: Volume, openInterest: OpenInterest) is not null,
            "and a full OHLCV bundle binds against a function that consumes three of it");
        CheckThrows<ArgumentException>(() => doji.CreateCall().SetOutput(0, buf), "a real buffer on an integer output");
        CheckThrows<ArgumentException>(
            () => sma.CreateCall().SetOutput(0, buf).Call(0, N - 1), "an unbound input");
        CheckThrows<ArgumentException>(
            () => sma.CreateCall().SetInput(0, Close).Call(0, N - 1), "an unbound output");

        /* Every refusal of this tier carries a code. */
        CheckCode(RetCode.BadParam, () => sma.CreateCall().SetInput(5, Close), "input index -> BadParam");
        CheckCode(RetCode.BadParam, () => sma.CreateCall().SetOptInput(9, 30), "parameter index -> BadParam");
        CheckCode(RetCode.BadParam, () => sma.CreateCall().SetOutput(9, buf), "output index -> BadParam");
        CheckCode(RetCode.InvalidParamHolderType, () => sma.CreateCall().SetOptInput(0, 1.5), "wrong parameter kind -> InvalidParamHolderType");
        CheckCode(RetCode.BadParam, () => sma.CreateCall().SetInput(0, (double[])null!), "null series -> BadParam");
        CheckCode(RetCode.BadParam, () => sma.CreateCall().SetOutput(0, (double[])null!), "null buffer -> BadParam");
        CheckCode(RetCode.InvalidParamHolderType, () => doji.CreateCall().SetOutput(0, buf), "wrong output kind -> InvalidParamHolderType");
        CheckCode(RetCode.BadParam, () => sma.CreateCall(null!), "a null Core -> BadParam");
        CheckCode(RetCode.InputNotAllInitialize,
            () => sma.CreateCall().SetOutput(0, buf).Call(0, N - 1), "an unbound input -> InputNotAllInitialize");
        CheckCode(RetCode.OutputNotAllInitialize,
            () => sma.CreateCall().SetInput(0, Close).Call(0, N - 1), "an unbound output -> OutputNotAllInitialize");
        CheckCode(RetCode.InputNotAllInitialize,
            () => stoch.CreateCall().SetPriceInput(0, PriceComponents.High, High)
                      .SetOutput(0, new double[N]).SetOutput(1, new double[N]).Call(0, N - 1),
            "a price input bound in part -> InputNotAllInitialize");

        /* The batch call's other conditions reach a fully bound call too. */
        CheckCode(RetCode.OutOfRangeEndIndex,
            () => sma.CreateCall().SetInput(0, Close).SetOutput(0, new double[N]).Call(1, 0),
            "a bound call, endIdx below startIdx -> OutOfRangeEndIndex");
        double[] shared = new double[N];
        CheckCode(RetCode.BadParam,
            () => FunctionCatalog.Default["BBANDS"].CreateCall().SetInput(0, Close)
                      .SetOutput(0, shared).SetOutput(1, shared).SetOutput(2, new double[N])
                      .Call(0, N - 1),
            "one array bound as two outputs -> BadParam");

        /* An empty buffer bound to an output is an absent one, as in the typed
           method. */
        FuncInfo mama = FunctionCatalog.Default["MAMA"];
        CheckCode(RetCode.OutputNotAllInitialize,
            () => mama.CreateCall().SetInput(0, Close).SetOutput(0, new double[N]).Call(0, N - 1),
            "a second output left unbound -> OutputNotAllInitialize");
        CheckCode(RetCode.BadParam,
            () => mama.CreateCall().SetInput(0, Close).SetOutput(0, new double[N])
                      .SetOutput(1, Array.Empty<double>()).Call(0, N - 1),
            "an empty buffer on an output -> BadParam");
        CheckCode(RetCode.OutOfRangeEndIndex,
            () => mama.CreateCall().SetInput(0, Close).SetOutput(0, new double[N])
                      .SetOutput(1, Array.Empty<double>()).Call(1, 0),
            "and a bad range keeps its own code");
        CheckCode(RetCode.BadParam,
            () => mama.CreateCall().SetInput(0, Close).SetOutput(0, new double[N])
                      .SetOutput(1, Array.Empty<double>()).Call(0, 0),
            "a range that produces no values refuses it too");
        string diagnosis = "nothing was thrown";
        try
        {
            mama.CreateCall().SetInput(0, Close).SetOptInput(0, 5.0).SetOutput(0, new double[N])
                .SetOutput(1, Array.Empty<double>()).Call(0, N - 1);
        }
        catch (TALibArgumentException e)
        {
            diagnosis = e.Message;
        }
        Check(diagnosis.Contains("bad parameter", StringComparison.Ordinal),
            $"a bad parameter outranks the empty buffer, as in the typed method ({diagnosis})");
        double[] untouched = new double[N];
        RetCode absent = mama.CreateCall().SetInput(0, Close).SetOutput(0, untouched)
            .SetOutput(1, Array.Empty<double>()).TryCall(0, N - 1, out OutRange rAbsent);
        Check(absent == RetCode.BadParam && rAbsent.Count == 0 && Array.TrueForAll(untouched, v => v == 0.0),
            $"TryCall reports it as a code and writes nothing ({absent})");
        Check(mama.CreateCall().SetInput(0, Close).SetOutput(0, new double[N])
                  .SetOutput(1, new double[N]).TryCall(0, N - 1, out OutRange rBoth) == RetCode.Success
              && rBoth.Count > 0,
            "control: the same call with both outputs sized succeeds");

        /* TryCall advertises "failure as a code rather than an exception" and
           then threw from the binding it performs. It now reports the codes C
           returns for the same condition. This is load-bearing rather than
           cosmetic: the C# JSON-RPC server has no exception handling, so the first
           reject vector driven through the binder would terminate the process. */

        RetCode noInput = sma.CreateCall().SetOutput(0, new double[N]).TryCall(0, N - 1, out OutRange rNoIn);
        Check(noInput == RetCode.InputNotAllInitialize && rNoIn.Count == 0,
            $"TryCall reports an unbound input as a code ({noInput}), and does not throw");
        RetCode noOutput = sma.CreateCall().SetInput(0, Close).TryCall(0, N - 1, out OutRange rNoOut);
        Check(noOutput == RetCode.OutputNotAllInitialize && rNoOut.Count == 0,
            $"TryCall reports an unbound output as a code ({noOutput})");

        /* A leg bound to a buffer SHORTER than the requested range -- absent is
           covered above, too short was covered nowhere until #265. The thunk
           called the body, which checks no length at all, so this reached the
           numerics and came back out as an IndexOutOfRangeException escaping a
           method whose documented contract is a code. The thunk calls the public
           overload now, as C's frames and Java's Dispatch always have, so it is
           BadParam in all three; C cannot express the case, its setters taking a
           bare pointer with no length. */
        RetCode shortIn = sma.CreateCall().SetInput(0, Close[..(N / 2)]).SetOptInput(0, 30)
            .SetOutput(0, new double[N]).TryCall(0, N - 1, out OutRange rShortIn);
        Check(shortIn == RetCode.BadParam && rShortIn.Count == 0,
            $"TryCall reports an input shorter than the range as BadParam ({shortIn})");
        RetCode shortOut = sma.CreateCall().SetInput(0, Close).SetOptInput(0, 30)
            .SetOutput(0, new double[4]).TryCall(0, N - 1, out OutRange rShortOut);
        Check(shortOut == RetCode.BadParam && rShortOut.Count == 0,
            $"TryCall reports an output shorter than the produced count as BadParam ({shortOut})");
        /* Control: an output sized to the count actually produced is enough. The
           bound is rB5's -- endIdx - max(startIdx, lookback) + 1 -- not the width
           of the requested range, so a caller who allocated by the published
           formula must not be rejected. */
        int lookback = sma.CreateCall().SetOptInput(0, 30).Lookback();
        RetCode exact = sma.CreateCall().SetInput(0, Close).SetOptInput(0, 30)
            .SetOutput(0, new double[N - lookback]).TryCall(0, N - 1, out OutRange rExact);
        Check(exact == RetCode.Success && rExact.Count == N - lookback,
            $"an output sized to the produced count is accepted ({exact}, {rExact.Count})");

        /* `(int)value` on an out-of-range double is unspecified in ECMA-334, and
           .NET saturates: a large NEGATIVE value lands on int.MinValue -- which
           is the "use the default" sentinel -- so it silently meant "use the
           default" where the caller meant an error. Both signs are probed: the
           negative one is the case that reaches the sentinel, the positive one
           lands on int.MaxValue and silently meant a period of 2147483647. The
           sentinel itself stays reachable: asking for the default is a legal
           request (issue #162). */
        OptInputInfo smaPeriod = sma.OptInputs[0];
        CheckThrows<ArgumentException>(
            () => sma.CreateCall().SetOptInput(smaPeriod, 1e18),
            "SetOptInput rejects a magnitude no integer parameter can hold");
        CheckThrows<ArgumentException>(
            () => sma.CreateCall().SetOptInput(smaPeriod, -1e18),
            "SetOptInput rejects the negative magnitude that saturates ONTO the sentinel");
        CheckThrows<ArgumentException>(
            () => sma.CreateCall().SetOptInput(smaPeriod, double.NaN), "SetOptInput rejects NaN");
        Check(sma.CreateCall().SetOptInput(smaPeriod, int.MinValue) is not null,
            "but the integer default sentinel is still a legal request");
        CheckThrows<ArgumentException>(
            () => stoch.CreateCall().SetPriceInput(0, high: High, low: Low).Call(0, N - 1),
            "a price bundle missing a required component");

        // A row belonging to another function must not bind here.
        CheckThrows<ArgumentException>(
            () => sma.CreateCall().SetOptInput(stoch.OptInputs[0], 5), "a parameter row from another function");
    }

    /* --------------------------------------- the two call paths must agree, bitwise */

    /// <summary>
    /// Every function driven twice through <see cref="ParamHolder"/>, with the
    /// outputs compared bit for bit.
    /// </summary>
    /// <remarks>This arm binds each optional parameter to its declared default and
    /// alternates the price-binding overload; <see cref="TypedCall"/> binds the
    /// sentinels and one component at a time. Agreement proves the sentinels
    /// resolve to the defaults and the two price-binding overloads agree. Both
    /// arms reach the typed method through the same thunk, so a thunk that
    /// transposes arguments is caught by <c>abstract_call</c> in the JSON-RPC
    /// server, which is compared against C, not here.</remarks>
    private static void BothCallPathsAgree()
    {
        int compared = 0;
        int withValues = 0;
        int named = 0;

        foreach (FuncInfo f in FunctionCatalog.Default)
        {
            int nout = f.Outputs.Length;
            var realA = new double[nout][];
            var intA = new int[nout][];
            var realB = new double[nout][];
            var intB = new int[nout][];

            // Alternate the binding STYLE across the catalogue. The per-component
            // and named-argument SetPriceInput overloads are separate code paths
            // that must agree; driving only one left the other with no
            // success-path coverage at all, so a swapped component inside it
            // produced Success with silently wrong output and every suite stayed
            // green. Parity of the index is deterministic, so a failure names a
            // fixed function.
            bool useNamedArgs = named % 2 == 0;
            ParamHolder call = f.CreateCall();
            for (int i = 0; i < f.Inputs.Length; i++)
            {
                InputInfo info = f.Inputs[i];
                if (info.Kind == InputKind.Price)
                {
                    if (useNamedArgs)
                    {
                        /* All six unconditionally, exactly as Java's sweep does
                           (MetadataTest.java's bind()). That is what makes the
                           bitwise comparison below the proof of the IGNORE half of
                           accept-and-ignore: if an unconsumed component ever
                           reached the computation, these outputs would stop
                           matching the typed call, which is handed only the
                           components the function declares. Filtering through
                           Requires() here — as this did — proves only that the
                           binder does not throw. */
                        call.SetPriceInput(
                            i,
                            open: Open, high: High, low: Low,
                            close: Close, volume: Volume, openInterest: OpenInterest);
                    }
                    else
                    {
                        foreach (PriceComponents comp in info.SignatureOrder)
                        {
                            call.SetPriceInput(i, comp, ComponentSeries(comp));
                        }
                    }

                    named++;
                }
                else if (info.Kind == InputKind.Real)
                {
                    call.SetInput(i, i == 0 ? Close : High);
                }
                else
                {
                    var ints = new int[N];
                    for (int k = 0; k < N; k++)
                    {
                        ints[k] = k;
                    }
                    call.SetInput(i, ints);
                }
            }

            // Every optional parameter bound EXPLICITLY through its typed
            // overload, so those overloads are on this bitwise comparison too
            // rather than only the unbound-default path.
            for (int i = 0; i < f.OptInputs.Length; i++)
            {
                switch (f.OptInputs[i].Domain)
                {
                    case OptInputDomain.IntegerRange r:
                        call.SetOptInput(i, r.Default);
                        break;
                    case OptInputDomain.IntegerList l:
                        call.SetOptInput(i, (MAType)(int)l.Default);
                        break;
                    default:
                        call.SetOptInput(i, f.OptInputs[i].DefaultValue);
                        break;
                }
            }

            for (int k = 0; k < nout; k++)
            {
                if (f.Outputs[k].Kind == OutputKind.Real)
                {
                    realA[k] = new double[N];
                    call.SetOutput(k, realA[k]);
                }
                else
                {
                    intA[k] = new int[N];
                    call.SetOutput(k, intA[k]);
                }
            }

            RetCode rcA = call.TryCall(0, N - 1, out OutRange a);
            OutRange? b = TypedCall(f, realB, intB);
            if (b is null)
            {
                _failures++;
                _checks++;
                Console.WriteLine($"  FAIL: {f.Name}: no typed overload matched the row's shapes");
                continue;
            }

            compared++;
            Check(rcA == RetCode.Success, $"{f.Name}: the bound call succeeded ({rcA})");
            Check(a.Equals(b.Value), $"{f.Name}: both paths report the same range ({a.BegIdx}/{a.Count} vs {b.Value.BegIdx}/{b.Value.Count})");
            if (a.Count > 0)
            {
                withValues++;
            }

            for (int k = 0; k < nout; k++)
            {
                bool same = true;
                for (int i = 0; i < a.Count; i++)
                {
                    same &= f.Outputs[k].Kind == OutputKind.Real
                        ? BitConverter.DoubleToInt64Bits(realA[k][i]) == BitConverter.DoubleToInt64Bits(realB[k][i])
                        : intA[k][i] == intB[k][i];
                }

                Check(same, $"{f.Name} output {k} ({f.Outputs[k].ParamName}): bit-identical on both paths");
            }
        }

        Check(compared == CatalogFacts.FunctionCount, $"compared every function ({compared})");
        Check(named >= 2, $"both price-binding overloads were exercised ({named} price inputs bound)");
        Check(withValues >= compared - 5,
            $"almost every comparison produced values ({withValues}/{compared}) — an all-empty run compares nothing");
    }

    /// <summary>The canonical name as the C# surface spells it: `HT_TRENDLINE` -> `HtTrendline`.</summary>
    private static string Folded(string canonical)
    {
        var sb = new System.Text.StringBuilder();
        foreach (string part in canonical.Split('_'))
        {
            if (part.Length == 0)
            {
                continue;
            }
            sb.Append(char.ToUpperInvariant(part[0])).Append(part.Substring(1).ToLowerInvariant());
        }
        return sb.ToString();
    }

    /// <summary>Checks the typed overload exists with the catalogue's declared shapes, then
    /// calls it with SENTINEL options to compare against the caller's explicit-default call.</summary>
    private static OutRange? TypedCall(FuncInfo f, double[][] realOut, int[][] intOut)
    {
        // The catalogue's declared shapes must name a real typed overload. This
        // is a LOOKUP only: a span is a ref struct, so it cannot be boxed into
        // the object[] that MethodInfo.Invoke takes — reflective invocation of
        // this API is impossible by construction, not merely awkward. The
        // values are compared below through the binder instead, which reaches
        // the same typed overload through its generated thunk.
        var types = new List<Type> { typeof(int), typeof(int) };

        for (int i = 0; i < f.Inputs.Length; i++)
        {
            InputInfo info = f.Inputs[i];
            if (info.Kind == InputKind.Price)
            {
                foreach (PriceComponents comp in info.SignatureOrder)
                {
                    _ = comp;
                    types.Add(typeof(ReadOnlySpan<double>));
                }
            }
            else if (info.Kind == InputKind.Real)
            {
                types.Add(typeof(ReadOnlySpan<double>));
            }
            else
            {
                types.Add(typeof(ReadOnlySpan<int>));
            }
        }

        foreach (OptInputInfo o in f.OptInputs)
        {
            switch (o.Domain)
            {
                case OptInputDomain.RealRange or OptInputDomain.RealList:
                    types.Add(typeof(double));
                    break;
                case OptInputDomain.IntegerRange:
                    types.Add(typeof(int));
                    break;
                default:
                    types.Add(typeof(MAType));
                    break;
            }
        }

        for (int k = 0; k < f.Outputs.Length; k++)
        {
            types.Add(f.Outputs[k].Kind == OutputKind.Real
                          ? typeof(Span<double>)
                          : typeof(Span<int>));
        }

        MethodInfo? m = typeof(Core).GetMethod(Folded(f.Name), BindingFlags.Public | BindingFlags.Instance,
                                               binder: null, types.ToArray(), modifiers: null);
        if (m is null)
        {
            return null;
        }

        // The value path: the SAME typed overload, reached through the binder's
        // thunk, but with every optional parameter set to its SENTINEL rather
        // than its declared default. Path A binds the defaults explicitly, so
        // agreeing here is what proves the sentinel resolves to the documented
        // default through the typed API — the #162/#182 property. SetOptInput
        // checks the domain kind but not the range, so the sentinels pass.
        ParamHolder call = f.CreateCall();
        for (int i = 0; i < f.Inputs.Length; i++)
        {
            InputInfo info = f.Inputs[i];
            if (info.Kind == InputKind.Price)
            {
                foreach (PriceComponents comp in info.SignatureOrder)
                {
                    call.SetPriceInput(i, comp, ComponentSeries(comp));
                }
            }
            else if (info.Kind == InputKind.Real)
            {
                call.SetInput(i, i == 0 ? Close : High);
            }
            else
            {
                var ints = new int[N];
                for (int k = 0; k < N; k++)
                {
                    ints[k] = k;
                }
                call.SetInput(i, ints);
            }
        }

        for (int i = 0; i < f.OptInputs.Length; i++)
        {
            switch (f.OptInputs[i].Domain)
            {
                case OptInputDomain.RealRange or OptInputDomain.RealList:
                    call.SetOptInput(i, -4e37);
                    break;
                case OptInputDomain.IntegerRange:
                    call.SetOptInput(i, int.MinValue);
                    break;
                default:
                    call.SetOptInput(i, (MAType)int.MinValue);
                    break;
            }
        }

        for (int k = 0; k < f.Outputs.Length; k++)
        {
            if (f.Outputs[k].Kind == OutputKind.Real)
            {
                realOut[k] = new double[N];
                call.SetOutput(k, realOut[k]);
            }
            else
            {
                intOut[k] = new int[N];
                call.SetOutput(k, intOut[k]);
            }
        }

        return call.TryCall(0, N - 1, out OutRange r) == RetCode.Success ? r : null;
    }

    /* ------------------------------------ the binder's defaults ARE the sentinels */

    /// <summary>
    /// An optional parameter left unbound must behave exactly as the documented
    /// sentinel does.
    /// </summary>
    /// <remarks>Every domain is covered, choice lists included: since issue #162
    /// the binder fills an unbound one with the integer sentinel like any other
    /// integer domain, and <c>(MAType)int.MinValue</c> is mapped back to the
    /// declared default by the typed API itself. So this asserts the binder's
    /// contract — unbound means the documented default — over the substitution
    /// rather than around it. The sentinel's own cross-language contract stays
    /// with <c>test_codegen.c</c>'s sweep.</remarks>
    private static void UnboundParametersTakeTheDocumentedDefault()
    {
        int covered = 0;
        foreach (FuncInfo f in FunctionCatalog.Default)
        {
            if (f.OptInputs.Length == 0 || f.Inputs.Any(i => i.Kind == InputKind.Integer))
            {
                continue;
            }

            var unbound = new double[f.Outputs.Length][];
            var unboundInt = new int[f.Outputs.Length][];
            var explicitly = new double[f.Outputs.Length][];
            var explicitlyInt = new int[f.Outputs.Length][];

            ParamHolder a = Bind(f, unbound, unboundInt);
            ParamHolder b = Bind(f, explicitly, explicitlyInt);
            for (int i = 0; i < f.OptInputs.Length; i++)
            {
                OptInputInfo o = f.OptInputs[i];
                switch (o.Domain)
                {
                    case OptInputDomain.IntegerRange r:
                        b.SetOptInput(i, r.Default);
                        break;
                    case OptInputDomain.IntegerList l:
                        b.SetOptInput(i, (int)l.Default);
                        break;
                    default:
                        b.SetOptInput(i, o.DefaultValue);
                        break;
                }
            }

            RetCode rcA = a.TryCall(0, N - 1, out OutRange ra);
            RetCode rcB = b.TryCall(0, N - 1, out OutRange rb);
            covered++;

            Check(rcA == rcB && ra.Equals(rb),
                $"{f.Name}: an unbound parameter matches its explicit default ({rcA}/{ra.BegIdx},{ra.Count} vs {rcB}/{rb.BegIdx},{rb.Count})");
            Check(a.Lookback() == b.Lookback(), $"{f.Name}: and the two agree on the lookback");

            for (int k = 0; k < f.Outputs.Length; k++)
            {
                bool same = true;
                for (int i = 0; i < ra.Count; i++)
                {
                    same &= f.Outputs[k].Kind == OutputKind.Real
                        ? BitConverter.DoubleToInt64Bits(unbound[k][i]) == BitConverter.DoubleToInt64Bits(explicitly[k][i])
                        : unboundInt[k][i] == explicitlyInt[k][i];
                }

                Check(same, $"{f.Name} output {k}: unbound and explicit-default values are bit-identical");
            }
        }

        Check(covered > 60, $"covered {covered} functions with optional parameters");
    }

    /// <summary>An output placed on the very array of one of its inputs: the
    /// call must answer as it does on separate arrays, bit for bit, for every
    /// real output over every real input component a function takes.</summary>
    /// <remarks>The second real input is a series that moves across MAVP's
    /// period range: a constant period hides a body that reads its input after
    /// writing.</remarks>
    private static void AnOutputOnItsInputAnswersTheSame()
    {
        var spread = new double[N];
        for (int i = 0; i < N; i++)
        {
            spread[i] = 16.0 + 12.0 * Math.Sin(i / 5.0);
        }
        int pairs = 0;
        int pricePairs = 0;

        foreach (FuncInfo f in FunctionCatalog.Default)
        {
            int nout = f.Outputs.Length;
            var wantReal = new double[nout][];
            var wantInt = new int[nout][];
            OutRange want = InPlaceCall(f, spread, -1, default, null, -1, wantReal, wantInt);

            for (int slot = 0; slot < f.Inputs.Length; slot++)
            {
                InputInfo info = f.Inputs[slot];
                if (info.Kind == InputKind.Integer)
                {
                    continue;
                }
                PriceComponents[] comps = info.Kind == InputKind.Price
                    ? info.SignatureOrder.ToArray()
                    : new[] { default(PriceComponents) };
                foreach (PriceComponents comp in comps)
                {
                    double[] source = info.Kind == InputKind.Price ? ComponentSeries(comp)
                                    : slot == 0 ? Close : spread;
                    for (int o = 0; o < nout; o++)
                    {
                        if (f.Outputs[o].Kind != OutputKind.Real)
                        {
                            continue;
                        }
                        var shared = (double[])source.Clone();
                        var gotReal = new double[nout][];
                        var gotInt = new int[nout][];
                        OutRange got;
                        try
                        {
                            got = InPlaceCall(f, spread, slot, comp, shared, o, gotReal, gotInt);
                        }
                        catch (Exception e)
                        {
                            Check(false, $"{f.Name}: output {o} placed on input {slot} component {comp} threw {e.GetType().Name}: {e.Message}");
                            pairs++;
                            continue;
                        }

                        bool same = got.BegIdx == want.BegIdx && got.Count == want.Count;
                        for (int k = 0; same && k < nout; k++)
                        {
                            for (int i = 0; i < want.Count; i++)
                            {
                                same &= f.Outputs[k].Kind == OutputKind.Real
                                    ? BitConverter.DoubleToInt64Bits(gotReal[k][i])
                                        == BitConverter.DoubleToInt64Bits(wantReal[k][i])
                                    : gotInt[k][i] == wantInt[k][i];
                            }
                        }
                        Check(same, $"{f.Name}: output {o} placed on input {slot} component {comp} answers as on separate arrays");
                        bool tailKept = true;
                        for (int i = N - InPlaceTail; i < N; i++)
                        {
                            tailKept &= BitConverter.DoubleToInt64Bits(shared[i])
                                == BitConverter.DoubleToInt64Bits(source[i]);
                        }
                        Check(tailKept, $"{f.Name}: output {o} placed on input {slot} component {comp} writes nothing past endIdx");
                        pairs++;
                        if (info.Kind == InputKind.Price)
                        {
                            pricePairs++;
                        }
                    }
                }
            }
        }
        Check(pricePairs >= 50 && pairs - pricePairs >= 50,
            $"the in-place sweep ran {pricePairs} pairs on a price component and {pairs - pricePairs} on a real input, at least 50 of each expected");
    }

    /// <summary>One call, ending <c>InPlaceTail</c> bars before the series. <paramref name="shared"/>, when
    /// given, is both component <paramref name="comp"/> of input
    /// <paramref name="slot"/> and output <paramref name="output"/>.</summary>
    private static OutRange InPlaceCall(FuncInfo f, double[] spread, int slot, PriceComponents comp,
                                        double[]? shared, int output,
                                        double[][] realOut, int[][] intOut)
    {
        ParamHolder call = f.CreateCall();
        for (int i = 0; i < f.Inputs.Length; i++)
        {
            InputInfo info = f.Inputs[i];
            if (info.Kind == InputKind.Price)
            {
                foreach (PriceComponents c in info.SignatureOrder)
                {
                    call.SetPriceInput(i, c, i == slot && c == comp ? shared! : ComponentSeries(c));
                }
            }
            else
            {
                call.SetInput(i, i == slot ? shared! : i == 0 ? Close : spread);
            }
        }
        for (int k = 0; k < f.Outputs.Length; k++)
        {
            if (f.Outputs[k].Kind == OutputKind.Real)
            {
                realOut[k] = k == output ? shared! : new double[N];
                call.SetOutput(k, realOut[k]);
            }
            else
            {
                intOut[k] = new int[N];
                call.SetOutput(k, intOut[k]);
            }
        }
        return call.Call(0, N - 1 - InPlaceTail);
    }

    /// <summary>Bars past endIdx in the in-place sweep, which must keep their input.</summary>
    private const int InPlaceTail = 16;

    private static ParamHolder Bind(FuncInfo f, double[][] realOut, int[][] intOut)
    {
        ParamHolder call = f.CreateCall();
        for (int i = 0; i < f.Inputs.Length; i++)
        {
            InputInfo info = f.Inputs[i];
            if (info.Kind == InputKind.Price)
            {
                foreach (PriceComponents comp in info.SignatureOrder)
                {
                    call.SetPriceInput(i, comp, ComponentSeries(comp));
                }
            }
            else
            {
                call.SetInput(i, i == 0 ? Close : High);
            }
        }

        for (int k = 0; k < f.Outputs.Length; k++)
        {
            if (f.Outputs[k].Kind == OutputKind.Real)
            {
                realOut[k] = new double[N];
                call.SetOutput(k, realOut[k]);
            }
            else
            {
                intOut[k] = new int[N];
                call.SetOutput(k, intOut[k]);
            }
        }

        return call;
    }

    /* -------------------------------------------------- the immutability guard */

    /// <summary>
    /// No metadata type may have a public constructor.
    /// </summary>
    /// <remarks>This is the single guard between the design and a latent
    /// <c>NullReferenceException</c>: <c>default(ImmutableArray&lt;T&gt;)</c>
    /// throws on <c>.Length</c> and on <c>foreach</c>, so the day one of these
    /// records gains a public constructor an uninitialised collection field
    /// becomes reachable from an object that looks valid.</remarks>
    private static void MetadataTypesCannotBeConstructedOutside()
    {
        Type[] closed =
        [
            typeof(FuncInfo), typeof(InputInfo), typeof(OptInputInfo), typeof(OutputInfo),
            typeof(NamedValue), typeof(NamedRealValue),
            typeof(OptInputDomain.RealRange), typeof(OptInputDomain.IntegerRange),
            typeof(OptInputDomain.IntegerList), typeof(OptInputDomain.RealList),
        ];

        foreach (Type t in closed)
        {
            ConstructorInfo[] ctors = t.GetConstructors(BindingFlags.Public | BindingFlags.Instance);
            Check(ctors.Length == 0, $"{t.Name} has no public constructor (found {ctors.Length})");
        }

        // And every collection the catalogue hands out is actually initialised.
        foreach (FuncInfo f in FunctionCatalog.Default)
        {
            Check(!f.Inputs.IsDefault && !f.OptInputs.IsDefault && !f.Outputs.IsDefault,
                $"{f.Name}: no default(ImmutableArray) reached a row");
        }
    }

    private static void RuntimeInfoAnswersEveryKeyAndRejectsTheRest()
    {
        foreach (string key in new[] { "vmath.transcendental", "count.initialize", "count.shutdown" })
        {
            Check(RuntimeInfo.Get(key) == 0, $"runtime info {key} is 0");
            Check(RuntimeInfo.TryGet(key, out int value) && value == 0, $"runtime info {key} is known");
        }
        CheckCode(RetCode.BadParam, () => RuntimeInfo.Get("vmath"), "a key prefix is no key");
        CheckCode(RetCode.BadParam, () => RuntimeInfo.Get(null!), "a null key is rejected");
        Check(!RuntimeInfo.TryGet("vmath", out _) && !RuntimeInfo.TryGet(null, out _),
            "TryGet answers false for a key it does not know");
    }

    /// <summary>
    /// The shipped XML describes every catalogued function.
    /// </summary>
    /// <remarks>
    /// test_abstract.c compares its length and byte-sum against C's, which catches
    /// corruption but says nothing about what is inside. This says the document
    /// actually mentions each function, so a well-formed XML missing a whole entry
    /// fails here rather than only when its checksum happens to move. (#164)
    /// </remarks>
    private static void FunctionDescriptionXmlDescribesEveryFunction()
    {
        string xml = FunctionDescription.Xml;
        Check(xml.StartsWith("<?xml", StringComparison.Ordinal), "the XML description is an XML document");
        Check(xml.Contains("</FinancialFunctions>", StringComparison.Ordinal),
            "the XML description is complete");

        FunctionCatalog c = FunctionCatalog.Default;
        int found = 0;
        for (int i = 0; i < c.Count; i++)
        {
            if (xml.Contains($"<Abbreviation>{c[i].Name}</Abbreviation>", StringComparison.Ordinal))
            {
                found++;
            }
            else
            {
                Check(false, $"XML describes {c[i].Name}");
            }
        }
        Check(found == c.Count, $"XML describes every function ({found}/{c.Count})");
    }

    /// <summary>A rejected setter leaves the call as it found it.</summary>
    /// <remarks>The other half of the rule, the call tier's half having landed
    /// with #265. The sharp case is a RE-bind: on a fresh call a partial write is
    /// masked by <c>BoundState</c>, but over a bundle that already works, a setter
    /// that checks and writes one component at a time commits the ones ahead of
    /// the offending one and leaves the rest holding the previous bundle — and
    /// <c>AllPriceComponentsBound</c> only looks at the <i>required</i>
    /// components, so <c>TryCall</c> then returned <c>Success</c> over a
    /// mixture of the two. No code, no exception, wrong numbers (issue #266).</remarks>
    private static void ARejectedSetterLeavesTheCallAsItFoundIt()
    {
        // WILLR consumes High|Low|Close, so Close is the last required component
        // and the natural place to trip the setter.
        FuncInfo willr = FunctionCatalog.Default["WILLR"];
        // A different PHASE, not a shift: WILLR is (hh - c) / (hh - ll), which a
        // uniform offset leaves unchanged -- the control below would then pass on
        // a setter that did nothing at all.
        double[] high2 = Series(100.0, 8.0, 1.3);
        var low2 = new double[N];
        var close2 = new double[N];
        for (int i = 0; i < N; i++)
        {
            low2[i] = high2[i] - 4.0;
            close2[i] = high2[i] - 2.0;
        }

        var reference = new double[N];
        OutRange want = willr.CreateCall()
            .SetPriceInput(0, high: High, low: Low, close: Close)
            .SetOptInput(0, 14).SetOutput(0, reference).Call(0, N - 1);
        Check(want.Count > 0, "the reference call produced values");

        var afterReject = new double[N];
        ParamHolder call = willr.CreateCall()
            .SetPriceInput(0, high: High, low: Low, close: Close)
            .SetOptInput(0, 14).SetOutput(0, afterReject);
        call.Call(0, N - 1);
        CheckThrows<ArgumentException>(
            () => call.SetPriceInput(0, high: high2, low: low2),
            "close is consumed and was not supplied");
        RetCode rc = call.TryCall(0, N - 1, out OutRange got);
        Check(rc == RetCode.Success && got.BegIdx == want.BegIdx && got.Count == want.Count,
            $"the call still reports the same range after a rejected setter ({rc})");
        bool same = true;
        for (int i = 0; i < want.Count; i++)
        {
            same &= BitConverter.DoubleToInt64Bits(afterReject[i])
                 == BitConverter.DoubleToInt64Bits(reference[i]);
        }
        Check(same, "a rejected setter did not change what the call computes");

        // Control: a CORRECT rebind must reach the output, or the check above
        // passes for a setter that stopped working altogether.
        var afterRebind = new double[N];
        ParamHolder again = willr.CreateCall()
            .SetPriceInput(0, high: High, low: Low, close: Close)
            .SetOptInput(0, 14).SetOutput(0, afterRebind);
        again.Call(0, N - 1);
        again.SetPriceInput(0, high: high2, low: low2, close: close2);
        again.Call(0, N - 1);
        bool moved = false;
        for (int i = 0; i < want.Count; i++)
        {
            moved |= BitConverter.DoubleToInt64Bits(afterRebind[i])
                  != BitConverter.DoubleToInt64Bits(reference[i]);
        }
        Check(moved, "a correct rebind reaches the output");
    }

    private static void HolderDisplayShiftMatchesTheTypedApi()
    {
        ParamHolder dpo = FunctionCatalog.Default["DPO"].CreateCall().SetOptInput(0, 20);
        Check(dpo.DisplayShift(0) == Core.Default.DpoDisplayShift(20, 0) && dpo.DisplayShift(0) == -11,
            $"the holder answers DPO's display shift ({dpo.DisplayShift(0)})");
        Check(dpo.DisplayShift(1) == int.MinValue && dpo.DisplayShift(-1) == int.MinValue,
            "an index that names no output is rejected");
        Check(FunctionCatalog.Default["DPO"].CreateCall().SetOptInput(0, 1).DisplayShift(0) == int.MinValue,
            "a period the lookback rejects is rejected");

        ParamHolder bbands = FunctionCatalog.Default["BBANDS"].CreateCall();
        Check(bbands.DisplayShift(0) == 0 && bbands.DisplayShift(2) == 0 && bbands.DisplayShift(3) == int.MinValue,
            "an unflagged function answers 0 for each of its outputs and no further");
    }

    /// <summary><see cref="FuncInfo.CreateCall(Core)"/> routes <c>Lookback</c>,
    /// <c>Call</c> and <c>TryCall</c> through the Core it was handed.</summary>
    /// <remarks>The unstable period is the oracle: it moves the lookback, and it
    /// withholds bars from the range without changing how the rest are
    /// computed, so a call that honours the tuned Core starts 9 bars later with
    /// 9 fewer values.</remarks>
    private static void CreateCallCarriesTheGivenCore()
    {
        Core tuned = Core.Builder().UnstablePeriod(FuncUnstId.RSI, 9).Build();
        FuncInfo rsi = FunctionCatalog.Default["RSI"];

        int viaDefault = rsi.CreateCall().SetOptInput(0, 14).Lookback();
        int viaTuned = rsi.CreateCall(tuned).SetOptInput(0, 14).Lookback();
        Check(viaDefault == Core.Default.RsiLookback(14), $"CreateCall() uses Core.Default ({viaDefault})");
        Check(viaTuned == tuned.RsiLookback(14),
            $"CreateCall(core).Lookback uses the given Core ({viaTuned} vs {tuned.RsiLookback(14)})");
        Check(viaTuned == viaDefault + 9, $"the unstable period reaches the binder: {viaDefault} + 9 == {viaTuned}");

        var outDefault = new double[N];
        OutRange rDefault = rsi.CreateCall()
            .SetInput(0, Close).SetOptInput(0, 14).SetOutput(0, outDefault).Call(0, N - 1);
        var outTuned = new double[N];
        OutRange rTuned = rsi.CreateCall(tuned)
            .SetInput(0, Close).SetOptInput(0, 14).SetOutput(0, outTuned).Call(0, N - 1);
        var outTry = new double[N];
        RetCode rc = rsi.CreateCall(tuned)
            .SetInput(0, Close).SetOptInput(0, 14).SetOutput(0, outTry).TryCall(0, N - 1, out OutRange rTry);

        Check(rTuned.BegIdx == rDefault.BegIdx + 9 && rTuned.Count == rDefault.Count - 9,
            $"Call on the given Core withholds its 9 unstable bars ({rDefault} -> {rTuned})");
        Check(rc == RetCode.Success && rTry == rTuned,
            $"TryCall on the given Core reports the same range as Call ({rc}, {rTry})");

        var direct = new double[N];
        OutRange rDirect = tuned.Rsi(0, N - 1, Close, 14, direct);
        Check(rDirect == rTuned, "the binder and the typed call agree on the range for the tuned Core");
        bool sameBits = true;
        for (int i = 0; i < rTuned.Count; i++)
        {
            sameBits &= BitConverter.DoubleToInt64Bits(direct[i]) == BitConverter.DoubleToInt64Bits(outTuned[i])
                     && BitConverter.DoubleToInt64Bits(direct[i]) == BitConverter.DoubleToInt64Bits(outTry[i]);
        }
        Check(sameBits, "the binder and the typed call agree bit for bit on the tuned Core");
        Check(rTuned.Count > 0 && rDefault.Count > rTuned.Count,
            $"both calls produced values, and the tuned Core produced fewer ({rDefault.Count} vs {rTuned.Count})");
    }

    /// <summary>Every record that carries a collection prints its elements.</summary>
    /// <remarks>Asserted against the array's type name, not an expected string, so a
    /// collection member added later is covered. A hand-written printer lists its
    /// members itself, so each public property is looked for by name: one added
    /// later would otherwise drop out of the print with nothing failing.</remarks>
    private static void RecordPrintersExpandCollections()
    {
        static void PrintsEveryProperty(object record, string printed, string where)
        {
            foreach (PropertyInfo p in record.GetType().GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                Check(printed.Contains(p.Name + " = ", StringComparison.Ordinal),
                    $"{where}: the record prints its {p.Name} ({printed})");
            }
        }

        int domains = 0;
        int inputs = 0;
        int funcs = 0;
        foreach (FuncInfo f in FunctionCatalog.Default)
        {
            // FuncInfo carries three ImmutableArray members and is held to the
            // same rule by an outright ToString override rather than by a
            // PrintMembers. Asserted here because the sweep below would not
            // touch it otherwise: it reads the members, never the record.
            string printedFunc = f.ToString();
            funcs++;
            Check(!printedFunc.Contains("ImmutableArray", StringComparison.Ordinal),
                $"{f.Name}: FuncInfo does not print an array type ({printedFunc})");
            Check(printedFunc == f.Name,
                $"{f.Name}: FuncInfo prints its name, not its members ({printedFunc})");

            foreach (InputInfo i in f.Inputs)
            {
                string printed = i.ToString();
                inputs++;
                Check(!printed.Contains("ImmutableArray", StringComparison.Ordinal),
                    $"{f.Name}.{i.ParamName}: InputInfo prints its SignatureOrder, not the array type ({printed})");
                PrintsEveryProperty(i, printed, $"{f.Name}.{i.ParamName}");
                foreach (PriceComponents c in i.SignatureOrder)
                {
                    Check(printed.Contains(c.ToString(), StringComparison.Ordinal),
                        $"{f.Name}.{i.ParamName}: SignatureOrder lists {c}");
                }
            }

            foreach (OptInputInfo o in f.OptInputs)
            {
                string printed = o.Domain.ToString();
                string where = $"{f.Name}.{o.ParamName}";
                Check(!printed.Contains("ImmutableArray", StringComparison.Ordinal),
                    $"{where}: the domain prints its values, not the array type ({printed})");
                PrintsEveryProperty(o.Domain, printed, where);
                switch (o.Domain)
                {
                    case OptInputDomain.IntegerList l:
                        domains++;
                        foreach (NamedValue v in l.Values)
                        {
                            Check(printed.Contains(v.Name, StringComparison.Ordinal),
                                $"{where}: the printed domain carries the choice {v.Name}");
                        }

                        break;
                    case OptInputDomain.RealList l:
                        domains++;
                        foreach (NamedRealValue v in l.Values)
                        {
                            Check(printed.Contains(v.Name, StringComparison.Ordinal),
                                $"{where}: the printed domain carries the choice {v.Name}");
                        }

                        break;
                }
            }
        }

        // The sweep is only worth what it covers: a catalogue with no list domain
        // would pass every assertion above without testing anything.
        Check(domains > 0, $"the sweep saw at least one list domain ({domains})");
        Check(inputs > 0, $"the sweep saw at least one input ({inputs})");
        Check(funcs > 0, $"the sweep saw at least one function ({funcs})");
    }

    public static int Run()
    {
        CatalogueIsComplete();
        ByNameFoldsAsciiCase();
        DomainsAreCoherent();
        FlagsAreExact();
        UnstableIdAgreesWithTheFlag();
        PriceBundlesAreOneInput();
        InputFlagsCarryComponentsAndSigns();
        BinderRejectsMisuse();
        ARejectedSetterLeavesTheCallAsItFoundIt();
        CreateCallCarriesTheGivenCore();
        HolderDisplayShiftMatchesTheTypedApi();
        BothCallPathsAgree();
        AnOutputOnItsInputAnswersTheSame();
        UnboundParametersTakeTheDocumentedDefault();
        MetadataTypesCannotBeConstructedOutside();
        FunctionDescriptionXmlDescribesEveryFunction();
        RuntimeInfoAnswersEveryKeyAndRejectsTheRest();
        RecordPrintersExpandCollections();

        if (_failures == 0)
        {
            Console.WriteLine($"MetadataTest: ALL PASS ({_checks} checks)");
            return 0;
        }

        Console.WriteLine($"MetadataTest: {_failures} of {_checks} checks FAILED");
        return 1;
    }
}
