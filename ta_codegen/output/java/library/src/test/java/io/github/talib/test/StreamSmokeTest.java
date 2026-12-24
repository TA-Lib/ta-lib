/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF,CC    Mario Fortier, Claude (Anthropic AI)
 */
package io.github.talib.test;

import io.github.talib.CandleSettingType;
import io.github.talib.Core;
import io.github.talib.InsufficientHistoryException;
import io.github.talib.MAType;
import io.github.talib.OutRange;
import io.github.talib.RangeType;
import io.github.talib.RetCode;
import io.github.talib.TALibFailure;

/**
 * Streaming-API smoke test, deliberately junit-free (runnable as a plain
 * {@code main} — the checked-in junit harness is not runnable as shipped).
 * The exhaustive bit-exactness gate is {@code ta_regtest --codegen} driving
 * the JSON-RPC server's {@code stream_verify}; this test covers the
 * API-surface contract a Java USER sees: lifecycle, exceptions, Value
 * semantics, copy independence, and the reflection-layer non-interference
 * pinned during design review.
 */
public class StreamSmokeTest {

    private static int failures = 0;
    private static int checks = 0;

    private static void check(boolean cond, String what) {
        checks++;
        if (!cond) {
            System.out.println("FAIL: " + what);
            failures++;
        }
    }

    /** The registry's SCREAMING_SNAKE name as the streaming tier's method spells it (#278). */
    private static String camelCase(String screaming) {
        StringBuilder sb = new StringBuilder();
        for (String word : screaming.split("_")) {
            if (word.isEmpty()) {
                continue;
            }
            String w = word.toLowerCase(java.util.Locale.ROOT);
            if (sb.length() == 0) {
                sb.append(w);
            } else {
                sb.append(Character.toUpperCase(w.charAt(0))).append(w.substring(1));
            }
        }
        return sb.toString();
    }

    /** The registry's SCREAMING_SNAKE name as the streaming tier's type spells it (#278). */
    private static String pascalCase(String screaming) {
        String c = camelCase(screaming);
        return c.isEmpty() ? c : Character.toUpperCase(c.charAt(0)) + c.substring(1);
    }

    /**
     * Every stream opener, given one bar of history, must report ITSELF using the
     * spelling the metadata registry publishes — {@code "<name> open: ..."}.
     *
     * <p>Swept over every registered function rather than sampled: the three
     * spellings of a function differ (the Java method {@code htTrendline}, the
     * registry name {@code HT_TRENDLINE}, C's {@code TA_HT_TRENDLINE}), so a
     * hardcoded prefix would pin whichever happened to be current, and two
     * hand-picked functions cannot see a composed opener naming its sub-stage.
     * The expectation is read from the registry so the message and the registry
     * move together.
     *
     * <p>Zero-lookback functions (ACOS, AD, OBV, …) succeed on one bar and are
     * counted, not asserted.
     */
    /** Functions whose metadata carries the STREAMING flag -- the set every
     * streaming sweep here is measured against. A batch-only function (no
     * flag) has no opener or handle to reach, and its ABSENCE is asserted
     * inside each sweep so a flag/surface disagreement still fails. */
    private static int streamingCount() {
        int n = 0;
        for (io.github.talib.metadata.FuncInfo f : io.github.talib.metadata.Functions.all()) {
            if (f.hasFlags(io.github.talib.metadata.FuncFlags.STREAMING)) {
                n++;
            }
        }
        return n;
    }

    private static void openMessagesNameTheirOwnFunction(Core core) {
        int own = 0, noThrow = 0;
        java.util.List<String> substage = new java.util.ArrayList<String>();
        java.util.List<String> unexpected = new java.util.ArrayList<String>();

        for (io.github.talib.metadata.FuncInfo f : io.github.talib.metadata.Functions.all()) {
            java.lang.reflect.Method open = null;
            for (java.lang.reflect.Method m : Core.class.getMethods()) {
                if (m.getName().equals(camelCase(f.name()) + "Open")) {
                    open = m;
                    break;
                }
            }
            if (!f.hasFlags(io.github.talib.metadata.FuncFlags.STREAMING)) {
                if (open != null) {
                    unexpected.add(f.name() + ": batch-only by flags, but "
                                   + camelCase(f.name()) + "Open exists");
                }
                continue;
            }
            if (open == null) {
                unexpected.add(f.name() + ": no " + camelCase(f.name()) + "Open");
                continue;
            }
            Class<?>[] pt = open.getParameterTypes();
            Object[] args = new Object[pt.length];
            for (int i = 0; i < pt.length; i++) {
                if (pt[i] == double[].class) {
                    args[i] = new double[1];           // one bar: shorter than any lookback
                } else if (pt[i] == int.class) {
                    args[i] = Integer.MIN_VALUE;       // documented default
                } else if (pt[i] == double.class) {
                    args[i] = Core.REAL_DEFAULT;
                } else if (pt[i] == MAType.class) {
                    args[i] = MAType.SMA;
                } else {
                    unexpected.add(f.name() + ": unhandled parameter " + pt[i].getName());
                }
            }
            // Which arm this function belongs in is a fact the registry already
            // knows, so assert it per function instead of pinning the two totals.
            int lookback = f.newCall(core).lookback();
            try {
                open.invoke(core, args);
                if (lookback > 0) {
                    unexpected.add(f.name() + ": accepted one bar despite lookback " + lookback);
                }
                noThrow++;                             // zero-lookback function
            } catch (java.lang.reflect.InvocationTargetException e) {
                Throwable t = e.getCause();
                String msg = String.valueOf(t.getMessage());
                if (!(t instanceof InsufficientHistoryException)) {
                    unexpected.add(f.name() + " -> " + t.getClass().getSimpleName() + ": " + msg);
                } else if (lookback == 0) {
                    unexpected.add(f.name() + ": rejected one bar despite lookback 0");
                } else if (msg.startsWith(f.name() + " open:")) {
                    own++;
                } else {
                    substage.add(f.name() + " -> \"" + msg + "\"");
                }
            } catch (IllegalAccessException e) {
                unexpected.add(f.name() + ": " + e);
            }
        }

        for (String u : unexpected) {
            System.out.println("  (unclassified: " + u + ")");
        }
        for (String s : substage) {
            System.out.println("  (reports a sub-stage's name: " + s + ")");
        }
        check(unexpected.isEmpty(), "every opener is reachable and rejects as documented");
        int registered = streamingCount();
        check(own + noThrow + substage.size() == registered,
              "the sweep covered every registered streaming function (saw "
              + (own + noThrow + substage.size()) + "/" + registered + ")");
        /* No allowlist. Until the composed shape got its own-lookback precheck,
         * APO/BBANDS/PPO/PVO reported "MA open:" and STDDEV "VAR open:" — the
         * sub-stream they delegate to. Every opener now names itself. */
        check(substage.isEmpty(), "no opener reports a sub-stage's name (saw " + substage.size() + ")");
        /* Non-vacuity: both arms must actually be reached. Which functions land
         * in which is asserted per function in the loop, against the registry. */
        check(noThrow > 0 && own > 0,
              "both arms exercised (" + noThrow + " zero-lookback, " + own + " throwing)");
    }

    private static boolean bitEq(double a, double b) {
        return Double.doubleToRawLongBits(a) == Double.doubleToRawLongBits(b);
    }

    /** Non-finite counters, incremented AT the assertion rather than derived. */
    private static int nfOpenRejects = 0;
    private static int nfBarRejects = 0;
    private static int nfStateHolds = 0;

    private interface Call { void run(); }

    /**
     * Run {@code r}; true when it threw for the reason under test.
     *
     * <p>The code is checked, not just the type. {@link
     * InsufficientHistoryException} extends {@link IllegalArgumentException}, so
     * catching the base class alone would let "rejected because the history was
     * too short" pass as "rejected the non-finite value" — and every probe here
     * deliberately supplies enough history, so that confusion would go unnoticed
     * the day a lookback grew.
     */
    private static boolean rejects(Call r) {
        try {
            r.run();
            return false;
        } catch (IllegalArgumentException e) {
            return e instanceof TALibFailure f && f.retCode() == RetCode.BAD_PARAM;
        }
    }

    /** The message {@code r} threw as an {@link IllegalArgumentException}, or null. */
    private static String rejection(Call r) {
        try {
            r.run();
            return null;
        } catch (IllegalArgumentException e) {
            return String.valueOf(e.getMessage());
        }
    }

    private static void openMustReject(String what, Call r) {
        check(rejects(r), what + ": open must reject a non-finite parameter");
        nfOpenRejects++;
    }

    /** Rule rU3, and the rejection names the input that was not finite. */
    private static void barMustReject(String what, String arg, Call r) {
        final String m = rejection(r);
        check(m != null && m.endsWith(": " + arg + " is not finite"),
              what + ": update/peek must reject a non-finite bar naming " + arg + " (got " + m + ")");
        nfBarRejects++;
    }

    private static void stateMustHold(String what, double a, double b) {
        check(bitEq(a, b), what + ": a rejected bar must not move the handle");
        nfStateHolds++;
    }

    /**
     * Non-finite rejection is a property of SINGLE VALUES, never of arrays.
     *
     * <p>What is pinned: {@code update}/{@code peek} reject a non-finite bar in
     * any input slot; a real optional parameter that is NaN is rejected; and —
     * the property that makes the rejection useful rather than merely safe — the
     * handle is UNCHANGED by a rejected call, verified against a control stream
     * rather than by inspection.
     *
     * <p>What is deliberately NOT pinned: the warm-up history handed to
     * {@code Open}/{@code OpenAndFill}. It is an input array, and the library
     * does not scan input arrays. Passing a non-finite one is undefined
     * behaviour (https://ta-lib.org/spec/inputs-outputs/#finite-inputs).
     *
     * <p>Coverage is by stream TIER, not by function count: the check is emitted
     * from one place, but into the entry points of five different tiers. SMA is
     * the loop tier, MINUS_DI dual-mode, MA the dispatch tier (including its
     * identity arm, which never reaches a sub-stream at all), MAVP the
     * period-bank tier, and BBANDS/STOCH composed. CDLDOJI adds an integer
     * output over four price inputs.
     */
    private static void nonFiniteInputsAreRejected(
            Core core, double[] open, double[] high, double[] low, double[] close) {
        final double[] bad = { Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY };
        final int warm = 60;

        for (final double v : bad) {
            /* --- update / peek, and the handle-unchanged property. --------- */
            final double[] cw = java.util.Arrays.copyOf(close, warm);
            final double[] hw = java.util.Arrays.copyOf(high, warm);
            final double[] lw = java.util.Arrays.copyOf(low, warm);
            final double[] ow = java.util.Arrays.copyOf(open, warm);

            final Core.SmaStream sa = core.smaOpen(cw, 14);
            final Core.SmaStream sb = core.smaOpen(cw, 14);
            barMustReject("SMA.update", "inReal", () -> sa.update(v));
            barMustReject("SMA.peek", "inReal", () -> sa.peek(v));
            stateMustHold("SMA", sa.update(close[warm]), sb.update(close[warm]));

            final Core.MinusDiStream da = core.minusDiOpen(hw, lw, cw, 14);
            final Core.MinusDiStream db = core.minusDiOpen(hw, lw, cw, 14);
            barMustReject("MINUS_DI.update(high)", "inHigh", () -> da.update(v, low[warm], close[warm]));
            barMustReject("MINUS_DI.update(low)", "inLow", () -> da.update(high[warm], v, close[warm]));
            barMustReject("MINUS_DI.update(close)", "inClose", () -> da.update(high[warm], low[warm], v));
            barMustReject("MINUS_DI.peek", "inHigh", () -> da.peek(v, low[warm], close[warm]));
            stateMustHold("MINUS_DI",
                da.update(high[warm], low[warm], close[warm]),
                db.update(high[warm], low[warm], close[warm]));

            final Core.MaStream ma = core.maOpen(cw, 14, MAType.EMA);
            final Core.MaStream mb = core.maOpen(cw, 14, MAType.EMA);
            barMustReject("MA.update", "inReal", () -> ma.update(v));
            barMustReject("MA.peek", "inReal", () -> ma.peek(v));
            stateMustHold("MA", ma.update(close[warm]), mb.update(close[warm]));

            /* Period 1 is the dispatch identity arm: it copies the bar to the
             * output and never reaches a sub-stream, so a check delegated to the
             * sub would miss it. */
            final Core.MaStream mi = core.maOpen(cw, 1, MAType.SMA);
            barMustReject("MA(identity).update", "inReal", () -> mi.update(v));
            barMustReject("MA(identity).peek", "inReal", () -> mi.peek(v));

            final double[] pw = new double[warm];
            for (int i = 0; i < warm; i++) {
                pw[i] = 5.0 + (i % 11);
            }
            final Core.MavpStream va = core.mavpOpen(cw, pw, 2, 30, MAType.SMA);
            final Core.MavpStream vb = core.mavpOpen(cw, pw, 2, 30, MAType.SMA);
            barMustReject("MAVP.update(real)", "inReal", () -> va.update(v, pw[0]));
            barMustReject("MAVP.update(period)", "inPeriods", () -> va.update(close[warm], v));
            barMustReject("MAVP.peek(period)", "inPeriods", () -> va.peek(close[warm], v));
            stateMustHold("MAVP",
                va.update(close[warm], pw[0]), vb.update(close[warm], pw[0]));

            final Core.BbandsStream ba = core.bbandsOpen(cw, 20, 2.0, 2.0, MAType.SMA);
            final Core.BbandsStream bb = core.bbandsOpen(cw, 20, 2.0, 2.0, MAType.SMA);
            final Core.BbandsOut bscratch = new Core.BbandsOut();
            barMustReject("BBANDS.update", "inReal", () -> ba.update(v, bscratch));
            barMustReject("BBANDS.peek", "inReal", () -> ba.peek(v, bscratch));
            final Core.BbandsOut bav = new Core.BbandsOut();
            final Core.BbandsOut bbv = new Core.BbandsOut();
            ba.update(close[warm], bav);
            bb.update(close[warm], bbv);
            stateMustHold("BBANDS.upper", bav.realUpperBand, bbv.realUpperBand);
            stateMustHold("BBANDS.lower", bav.realLowerBand, bbv.realLowerBand);

            final Core.StochStream ka = core.stochOpen(hw, lw, cw, 5, 3, MAType.SMA, 3, MAType.SMA);
            final Core.StochStream kb = core.stochOpen(hw, lw, cw, 5, 3, MAType.SMA, 3, MAType.SMA);
            final Core.StochOut kscratch = new Core.StochOut();
            barMustReject("STOCH.update", "inHigh", () -> ka.update(v, low[warm], close[warm], kscratch));
            barMustReject("STOCH.peek", "inLow", () -> ka.peek(high[warm], v, close[warm], kscratch));
            final Core.StochOut kav = new Core.StochOut();
            final Core.StochOut kbv = new Core.StochOut();
            ka.update(high[warm], low[warm], close[warm], kav);
            kb.update(high[warm], low[warm], close[warm], kbv);
            stateMustHold("STOCH.slowK", kav.slowK, kbv.slowK);
            stateMustHold("STOCH.slowD", kav.slowD, kbv.slowD);

            final Core.CdldojiStream ja = core.cdldojiOpen(ow, hw, lw, cw);
            final Core.CdldojiStream jb = core.cdldojiOpen(ow, hw, lw, cw);
            barMustReject("CDLDOJI.update(open)", "inOpen",
                () -> ja.update(v, high[warm], low[warm], close[warm]));
            barMustReject("CDLDOJI.peek(close)", "inClose",
                () -> ja.peek(open[warm], high[warm], low[warm], v));
            check(ja.update(open[warm], high[warm], low[warm], close[warm])
                    == jb.update(open[warm], high[warm], low[warm], close[warm]),
                  "CDLDOJI: a rejected bar must not move the handle");
            nfStateHolds++;
        }

        /* A NaN real PARAMETER. Not redundant with the range check: `x < min`
         * and `x > max` are both false for NaN, so a plain range test admits it —
         * which is why the streaming tier spells the same two comparisons
         * inverted. An infinity is already outside every declared bound. */
        openMustReject("BBANDS(nbDevUp=NaN)",
            () -> core.bbandsOpen(java.util.Arrays.copyOf(close, warm), 20,
                                   Double.NaN, 2.0, MAType.SMA));
        openMustReject("BBANDS(nbDevDn=NaN)",
            () -> core.bbandsOpen(java.util.Arrays.copyOf(close, warm), 20,
                                   2.0, Double.NaN, MAType.SMA));

        /* Non-vacuity. Literal floors: a count derived from the loop above moves
         * with it and would let the assertions inside be deleted. */
        check(nfOpenRejects >= 2 && nfBarRejects >= 57 && nfStateHolds >= 27,
              "the non-finite gate ran fewer checks than it was written with ("
              + nfOpenRejects + "/" + nfBarRejects + "/" + nfStateHolds + ")");
    }

    /* ---- rules rU3, rH5, rH6 and rH4, stated absolutely (https://ta-lib.org/spec/streaming/#ru3, #rh5, #rh6, #rh4) ---- */

    /** Advance counters, one per property, each incremented AT its assertion. */
    private static int advRejects = 0;
    private static int advHolds = 0;
    private static int advResumes = 0;
    private static int advValues = 0;
    private static int advPeekStills = 0;
    private static int advSkips = 0;
    private static int advSkipHolds = 0;

    /** Reads one handle's range. Handles share no supertype, so the caller hands
     *  over the accessor rather than the handle. */
    private interface Range { OutRange get(); }

    private static void advReject(String what, Range range, Call bad) {
        final OutRange before = range.get();
        check(rejects(bad), what + ": update must reject a non-finite bar");
        final OutRange after = range.get();
        check(after.begIdx() == before.begIdx() && after.count() == before.count(),
              what + ": a rejected update moved (" + before.begIdx() + "," + before.count()
              + ") -> (" + after.begIdx() + "," + after.count() + ")");
        advRejects++;
    }

    private static void advHeld(String what, double before, double after) {
        check(bitEq(before, after),
              what + ": a rejected call moved value() (" + before + " -> " + after + ")");
        advHolds++;
    }

    private static void advResume(String what, Range range, Call good) {
        final OutRange before = range.get();
        try {
            good.run();
        } catch (RuntimeException e) {
            check(false, what + ": the good bar after a rejection threw " + e);
        }
        final OutRange after = range.get();
        check(after.begIdx() == before.begIdx() && after.count() == before.count() + 1,
              what + ": a committed update left (" + after.begIdx() + "," + after.count()
              + "), expected (" + before.begIdx() + "," + (before.count() + 1) + ")");
        advResumes++;
    }

    /** The resumed bar produced a value AND the handle kept it — so the
     *  "value() did not move" assertions above cannot be passing because the
     *  handle stopped producing anything at all. */
    private static void advProduced(String what, double returned, double held) {
        check(Double.isFinite(returned) && bitEq(returned, held),
              what + ": after the rejected bar, update returned " + returned
              + " and value() reports " + held);
        advValues++;
    }

    /** {@code advance()} — the one call that moves the range without a bar. */
    private static void advSkip(String what, Range range, Runnable adv) {
        final OutRange before = range.get();
        adv.run();
        final OutRange after = range.get();
        check(after.begIdx() == before.begIdx() && after.count() == before.count() + 1,
              what + ": advance() left (" + after.begIdx() + "," + after.count()
              + "), expected (" + before.begIdx() + "," + (before.count() + 1) + ")");
        advSkips++;
    }

    private static void advSkipHeld(String what, double before, double after) {
        check(bitEq(before, after),
              what + ": advance() moved value() (" + before + " -> " + after + ")");
        advSkipHolds++;
    }

    private static void advPeekStill(String what, Range range, Call c, boolean mustReject) {
        final OutRange before = range.get();
        if (mustReject) {
            check(rejects(c), what + ": peek must reject a non-finite bar");
        } else {
            try {
                c.run();
            } catch (RuntimeException e) {
                check(false, what + ": a peek of a good bar must not throw " + e);
            }
        }
        final OutRange after = range.get();
        check(after.begIdx() == before.begIdx() && after.count() == before.count(),
              what + ": peek moved the range (" + before.begIdx() + "," + before.count()
              + ") -> (" + after.begIdx() + "," + after.count() + ")");
        advPeekStills++;
    }

    /**
     * What ONE rejected {@code update} costs, in absolute numbers: nothing (#384).
     *
     * <p>The non-finite gate above pins a rejected {@code update} against a
     * control handle. That is an EQUIVALENCE, and therefore symmetric: it cannot
     * see a change that moves both sides equally — put the advance back on the
     * emitted reject arm and both handles move at once, so the whole suite —
     * here, in C and in C# — stays green, leaving the rule pinned only by the
     * generator's source-text gate. This method compares against no control at
     * all: it reads {@code outRange()}, offers one bad bar, and demands the
     * exact numbers.
     *
     * <p>Both halves are asserted on the SAME call — the count did not move AND
     * {@code value()} did not move — so a change that stepped the state while
     * leaving the count, or the reverse, fails here rather than half-passing.
     *
     * <p>Then a good bar, which must produce a value and advance by exactly one:
     * that is the retry, and it is the case an always-counting rejection could
     * not express, since it charged one real bar twice. Then {@code advance()},
     * the one call that moves the range without a bar: +1, with {@code value()}
     * still answering the bar before it. And the mirror — {@code peek} moves
     * NOTHING, rejected or not. That half regresses silently, because a counting
     * peek breaks no value anywhere.
     *
     * <p>Coverage is by stream TIER, as everywhere else in this file: the loop
     * tier, dual-mode, both dispatch arms, the period bank, two composed
     * multi-output functions, and an integer output over four price inputs.
     */
    private static void aRejectedUpdateCostsNothingAndAdvanceCostsOneBar(
            Core core, double[] open, double[] high, double[] low, double[] close) {
        final double[] bad = { Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY };
        final int warm = 60;
        final double[] cw = java.util.Arrays.copyOf(close, warm);
        final double[] hw = java.util.Arrays.copyOf(high, warm);
        final double[] lw = java.util.Arrays.copyOf(low, warm);
        final double[] ow = java.util.Arrays.copyOf(open, warm);
        final double[] pw = new double[warm];
        for (int i = 0; i < warm; i++) {
            pw[i] = 5.0 + (i % 11);
        }
        final double[] got = new double[1];

        for (final double v : bad) {
            /* --- loop tier ------------------------------------------------- */
            final Core.SmaStream s = core.smaOpen(cw, 14);
            final double sPeekHeld = s.value();
            advPeekStill("SMA(bad)", s::outRange, () -> s.peek(v), true);
            advHeld("SMA(peek)", sPeekHeld, s.value());
            advPeekStill("SMA(good)", s::outRange, () -> s.peek(close[warm]), false);
            final double sHeld = s.value();
            advReject("SMA", s::outRange, () -> s.update(v));
            advHeld("SMA", sHeld, s.value());
            advResume("SMA", s::outRange, () -> {
                got[0] = s.update(close[warm]);
            });
            advProduced("SMA", got[0], s.value());
            advSkip("SMA", s::outRange, s::advance);
            advSkipHeld("SMA", got[0], s.value());

            /* --- dual-mode tier, three price inputs ------------------------ */
            final Core.MinusDiStream d = core.minusDiOpen(hw, lw, cw, 14);
            final double dPeekHeld = d.value();
            advPeekStill("MINUS_DI(bad)", d::outRange,
                () -> d.peek(high[warm], v, close[warm]), true);
            advHeld("MINUS_DI(peek)", dPeekHeld, d.value());
            advPeekStill("MINUS_DI(good)", d::outRange,
                () -> d.peek(high[warm], low[warm], close[warm]), false);
            final double dHeld = d.value();
            advReject("MINUS_DI", d::outRange, () -> d.update(high[warm], low[warm], v));
            advHeld("MINUS_DI", dHeld, d.value());
            advResume("MINUS_DI", d::outRange, () -> {
                got[0] = d.update(high[warm], low[warm], close[warm]);
            });
            advProduced("MINUS_DI", got[0], d.value());
            advSkip("MINUS_DI", d::outRange, d::advance);
            advSkipHeld("MINUS_DI", got[0], d.value());

            /* --- dispatch, both arms; period 1 is the identity loop, which
             * never reaches a sub-stream and carries its own advance --------- */
            for (final int period : new int[] { 1, 14 }) {
                final Core.MaStream m = core.maOpen(cw, period, MAType.SMA);
                final double mPeekHeld = m.value();
                advPeekStill("MA(" + period + ",bad)", m::outRange, () -> m.peek(v), true);
                advHeld("MA(" + period + ",peek)", mPeekHeld, m.value());
                advPeekStill("MA(" + period + ",good)", m::outRange,
                    () -> m.peek(close[warm]), false);
                final double mHeld = m.value();
                advReject("MA(" + period + ")", m::outRange, () -> m.update(v));
                advHeld("MA(" + period + ")", mHeld, m.value());
                advResume("MA(" + period + ")", m::outRange, () -> {
                    got[0] = m.update(close[warm]);
                });
                advProduced("MA(" + period + ")", got[0], m.value());
                advSkip("MA(" + period + ")", m::outRange, m::advance);
                advSkipHeld("MA(" + period + ")", got[0], m.value());
            }

            /* Every type answers value() from a sub-stream of its own class. */
            for (final MAType type : MAType.values()) {
                final Core.MaStream m = core.maOpen(cw, 5, type);
                got[0] = m.update(close[warm]);
                advProduced("MA(" + type + ")", got[0], m.value());
                advProduced("MA(" + type + ") clone", got[0], m.clone().value());
            }

            /* --- period bank; the poisoned slot is the PERIOD, the input that
             * reaches an (int) cast ------------------------------------------ */
            final Core.MavpStream p = core.mavpOpen(cw, pw, 2, 30, MAType.SMA);
            final double pPeekHeld = p.value();
            advPeekStill("MAVP(bad)", p::outRange, () -> p.peek(close[warm], v), true);
            advHeld("MAVP(peek)", pPeekHeld, p.value());
            advPeekStill("MAVP(good)", p::outRange, () -> p.peek(close[warm], pw[0]), false);
            final double pHeld = p.value();
            advReject("MAVP", p::outRange, () -> p.update(close[warm], v));
            advHeld("MAVP", pHeld, p.value());
            advResume("MAVP", p::outRange, () -> {
                got[0] = p.update(close[warm], pw[0]);
            });
            advProduced("MAVP", got[0], p.value());
            advSkip("MAVP", p::outRange, p::advance);
            advSkipHeld("MAVP", got[0], p.value());

            /* --- composed, three outputs: all three must be left alone ----- */
            final Core.BbandsStream b = core.bbandsOpen(cw, 20, 2.0, 2.0, MAType.SMA);
            /* `bNow` is the live read and `bPeekHeld`/`bHeld` are snapshots taken
             * before the call under test: three DISTINCT sinks, or every compare
             * below reads one buffer against itself and holds vacuously. */
            final Core.BbandsOut bNow = new Core.BbandsOut();
            final Core.BbandsOut bPeekHeld = new Core.BbandsOut();
            b.value(bPeekHeld);
            advPeekStill("BBANDS(bad)", b::outRange, () -> b.peek(v, bNow), true);
            b.value(bNow);
            advHeld("BBANDS.upper(peek)", bPeekHeld.realUpperBand, bNow.realUpperBand);
            advHeld("BBANDS.middle(peek)", bPeekHeld.realMiddleBand, bNow.realMiddleBand);
            advHeld("BBANDS.lower(peek)", bPeekHeld.realLowerBand, bNow.realLowerBand);
            advPeekStill("BBANDS(good)", b::outRange, () -> b.peek(close[warm], bNow), false);
            final Core.BbandsOut bHeld = new Core.BbandsOut();
            b.value(bHeld);
            advReject("BBANDS", b::outRange, () -> b.update(v, bNow));
            b.value(bNow);
            advHeld("BBANDS.upper", bHeld.realUpperBand, bNow.realUpperBand);
            advHeld("BBANDS.middle", bHeld.realMiddleBand, bNow.realMiddleBand);
            advHeld("BBANDS.lower", bHeld.realLowerBand, bNow.realLowerBand);
            final Core.BbandsOut gotB = new Core.BbandsOut();
            advResume("BBANDS", b::outRange, () -> {
                b.update(close[warm], gotB);
            });
            b.value(bNow);
            advProduced("BBANDS.upper", gotB.realUpperBand, bNow.realUpperBand);
            advProduced("BBANDS.middle", gotB.realMiddleBand, bNow.realMiddleBand);
            advProduced("BBANDS.lower", gotB.realLowerBand, bNow.realLowerBand);
            advSkip("BBANDS", b::outRange, b::advance);
            b.value(bNow);
            advSkipHeld("BBANDS.upper", gotB.realUpperBand, bNow.realUpperBand);
            advSkipHeld("BBANDS.middle", gotB.realMiddleBand, bNow.realMiddleBand);
            advSkipHeld("BBANDS.lower", gotB.realLowerBand, bNow.realLowerBand);

            /* --- composed, one sub feeding the next ------------------------ */
            final Core.StochStream k = core.stochOpen(hw, lw, cw, 5, 3, MAType.SMA, 3, MAType.SMA);
            final Core.StochOut kNow = new Core.StochOut();
            final Core.StochOut kPeekHeld = new Core.StochOut();
            k.value(kPeekHeld);
            advPeekStill("STOCH(bad)", k::outRange,
                () -> k.peek(high[warm], v, close[warm], kNow), true);
            k.value(kNow);
            advHeld("STOCH.slowK(peek)", kPeekHeld.slowK, kNow.slowK);
            advHeld("STOCH.slowD(peek)", kPeekHeld.slowD, kNow.slowD);
            advPeekStill("STOCH(good)", k::outRange,
                () -> k.peek(high[warm], low[warm], close[warm], kNow), false);
            final Core.StochOut kHeld = new Core.StochOut();
            k.value(kHeld);
            advReject("STOCH", k::outRange, () -> k.update(v, low[warm], close[warm], kNow));
            k.value(kNow);
            advHeld("STOCH.slowK", kHeld.slowK, kNow.slowK);
            advHeld("STOCH.slowD", kHeld.slowD, kNow.slowD);
            final Core.StochOut gotK = new Core.StochOut();
            advResume("STOCH", k::outRange, () -> {
                k.update(high[warm], low[warm], close[warm], gotK);
            });
            k.value(kNow);
            advProduced("STOCH.slowK", gotK.slowK, kNow.slowK);
            advProduced("STOCH.slowD", gotK.slowD, kNow.slowD);
            advSkip("STOCH", k::outRange, k::advance);
            k.value(kNow);
            advSkipHeld("STOCH.slowK", gotK.slowK, kNow.slowK);
            advSkipHeld("STOCH.slowD", gotK.slowD, kNow.slowD);

            /* --- integer output over four price inputs --------------------- */
            final Core.CdldojiStream j = core.cdldojiOpen(ow, hw, lw, cw);
            final int jPeekHeld = j.value();
            advPeekStill("CDLDOJI(bad)", j::outRange,
                () -> j.peek(open[warm], high[warm], low[warm], v), true);
            check(j.value() == jPeekHeld, "CDLDOJI: a rejected peek moved value()");
            advHolds++;
            advPeekStill("CDLDOJI(good)", j::outRange,
                () -> j.peek(open[warm], high[warm], low[warm], close[warm]), false);
            final int jHeld = j.value();
            advReject("CDLDOJI", j::outRange,
                () -> j.update(open[warm], high[warm], v, close[warm]));
            check(j.value() == jHeld, "CDLDOJI: a rejected update moved value()");
            advHolds++;
            /* A zero-bodied bar, so the resumed value is 100 — distinguishable
             * from the 0 an unwritten slot would also read. */
            final int[] gotJ = new int[1];
            advResume("CDLDOJI", j::outRange, () -> {
                gotJ[0] = j.update(close[warm], high[warm], low[warm], close[warm]);
            });
            check(gotJ[0] == 100 && j.value() == gotJ[0],
                  "CDLDOJI: the bar after the rejection produced " + gotJ[0]);
            advValues++;
            advSkip("CDLDOJI", j::outRange, j::advance);
            advSkipHeld("CDLDOJI", gotJ[0], j.value());
        }

        System.out.println("  Rejected-update advance gate (rU3, absolute): "
            + advRejects + " rejection(s) that cost nothing, " + advHolds
            + " untouched value(s), " + advResumes + " resumed bar(s), "
            + advValues + " value(s) produced, " + advPeekStills
            + " peek(s) that moved nothing, " + advSkips + " advance(s), "
            + advSkipHolds + " value(s) held across one");

        /* Non-vacuity. Literal floors, every counter incremented at its own
         * assertion. */
        check(advRejects >= 24 && advHolds >= 66 && advResumes >= 24
              && advValues >= 141 && advPeekStills >= 48
              && advSkips >= 24 && advSkipHolds >= 33,
              "the rejected-update advance gate ran fewer checks than it was written with ("
              + advRejects + "/" + advHolds + "/" + advResumes + "/" + advValues
              + "/" + advPeekStills + "/" + advSkips + "/" + advSkipHolds + ")");
    }

    /* ---- rule rU4, the other absolute (https://ta-lib.org/spec/streaming/#ru4) --- */

    private static int u4Ceilings = 0;
    private static int u4Rejects = 0;
    private static int u4Holds = 0;

    /** Streams run out to the ceiling, the one thrown rejection no feed can
     *  reach: {@code INDEX_MAX} is 100 million bars. The last bar is an
     *  {@code update}, and an {@code advance} on a clone.
     *
     *  <p>What it adds over the generator's source-text gate is the throw
     *  itself — that {@code failure(...)} maps the code to an
     *  {@link IndexOutOfBoundsException} and not to the
     *  {@link IllegalArgumentException} every other streaming rejection is, and
     *  that a handle refusing is a handle that moved nothing.
     *
     *  <p>The ceiling is on the BAR, {@code begIdx + count}, not on the count,
     *  so the trip count comes from the range the opener reported.
     *
     *  <p>EMA keeps one count that runs down to the ceiling, its sign bit a
     *  period of 1. MA keeps its own count, over the EMA it holds. */
    private static void theLastBarAStreamCanCountIsIndexMax(Core core, double[] close) {
        final double[] history = java.util.Arrays.copyOf(close, 60);
        final Core.SmaStream sma = core.smaOpen(history, 14);
        countToIndexMax("SMA(14)", sma::outRange, sma::advance, () -> sma.clone().advance(),
                        sma::update, sma::peek, sma::value, close[60]);
        final Core.EmaStream ema = core.emaOpen(history, 14);
        countToIndexMax("EMA(14)", ema::outRange, ema::advance, () -> ema.clone().advance(),
                        ema::update, ema::peek, ema::value, close[60]);
        final Core.EmaStream ema1 = core.emaOpen(history, 1);
        countToIndexMax("EMA(1)", ema1::outRange, ema1::advance, () -> ema1.clone().advance(),
                        ema1::update, ema1::peek, ema1::value, close[60]);
        final Core.MaStream ma = core.maOpen(history, 14, MAType.EMA);
        countToIndexMax("MA(EMA, 14)", ma::outRange, ma::advance, () -> ma.clone().advance(),
                        ma::update, ma::peek, ma::value, close[60]);

        System.out.println("  Index-domain ceiling gate (rU4, absolute): "
            + u4Ceilings + " ceiling(s) reached, " + u4Rejects
            + " refusal set(s), " + u4Holds + " unmoved handle(s)");
        check(u4Ceilings >= 4 && u4Rejects >= 4 && u4Holds >= 4,
              "the index-domain ceiling gate ran fewer checks than it was written with");
    }

    private static void countToIndexMax(String name, java.util.function.Supplier<OutRange> range,
                                        Runnable advance, Runnable advanceClone, java.util.function.DoubleUnaryOperator update,
                                        java.util.function.DoubleUnaryOperator peek,
                                        java.util.function.DoubleSupplier value, double bar) {
        final OutRange at = range.get();
        for (int i = at.begIdx() + at.count(); i < Core.INDEX_MAX; i++) {
            advance.run();
        }
        advanceClone.run();
        final double peeked = peek.applyAsDouble(bar);
        final double last = update.applyAsDouble(bar);
        final OutRange full = range.get();
        check(Double.isFinite(last) && last == peeked && last == value.getAsDouble(),
              name + ": the update that counts bar INDEX_MAX answered " + last + ", its peek " + peeked);
        check(full.begIdx() == at.begIdx() && full.begIdx() + full.count() == Core.INDEX_MAX + 1,
              name + ": the last bar a stream counts is INDEX_MAX, reached " + full);
        u4Ceilings++;

        /* Terminal, unlike a non-finite bar: the repeat is what proves no call
         * clears it. An IllegalArgumentException here would be rU3's code on rU4's
         * condition, so the type is asserted, not just the throwing. */
        check(refusesPastTheCeiling(advance)
                  && refusesPastTheCeiling(() -> update.applyAsDouble(bar + 1.0))
                  && refusesPastTheCeiling(advance),
              name + ": every counting call past INDEX_MAX must throw IndexOutOfBoundsException");
        check(Double.isFinite(peek.applyAsDouble(bar)),
              name + ": peek counts no bar, so it stays answerable past the ceiling");
        u4Rejects++;

        check(range.get().equals(full) && value.getAsDouble() == last,
              name + ": a refused call past the ceiling moves nothing");
        u4Holds++;
    }

    /* The code as well as the type: {@code failure} maps BOTH index codes to
     * {@link io.github.talib.TALibIndexException}, so a type test alone would
     * accept rU4 answering OUT_OF_RANGE_START_INDEX. */
    private static boolean refusesPastTheCeiling(Runnable r) {
        try {
            r.run();
            return false;
        } catch (IndexOutOfBoundsException e) {
            return e instanceof io.github.talib.TALibFailure
                && ((io.github.talib.TALibFailure) e).retCode() == RetCode.OUT_OF_RANGE_END_INDEX;
        }
    }

    /* ---- the registry-wide peek/copy sweep (#172 C4) --------------------- */

    /** The order the emitter expands a PRICE bundle into {@code double[]} params. */
    private static final int[] PRICE_BITS = {
        io.github.talib.metadata.InputFlags.PRICE_OPEN,
        io.github.talib.metadata.InputFlags.PRICE_HIGH,
        io.github.talib.metadata.InputFlags.PRICE_LOW,
        io.github.talib.metadata.InputFlags.PRICE_CLOSE,
        io.github.talib.metadata.InputFlags.PRICE_VOLUME,
        io.github.talib.metadata.InputFlags.PRICE_OPENINTEREST,
    };

    private static final String[] PRICE_SLOTS = {
        "open", "high", "low", "close", "volume", "openinterest",
    };

    /** Counters for the sweep's non-vacuity floors, incremented at the assertion. */
    private static int swNonCommit = 0;
    private static int swCopy = 0;
    private static int swMoved = 0;
    private static int swStateLeaves = 0;
    private static int swStateArrays = 0;
    private static int swStateSubs = 0;

    /**
     * Append the path of every field where {@code a} and {@code b} differ,
     * walking arrays element by element and sub-handles recursively.
     *
     * <p>Reference identity ends the walk; that is what keeps the shared
     * {@link Core} and the enums out of it, so nothing here needs a name list
     * of fields to skip.
     */
    private static void stateDiff(Object a, Object b, String path,
                                  java.util.List<String> out, int depth) {
        if (a == b) {
            return;
        }
        if (a == null || b == null) {
            out.add(path + ": one side is null");
            return;
        }
        if (a.getClass() != b.getClass()) {
            out.add(path + ": " + a.getClass().getName() + " vs " + b.getClass().getName());
            return;
        }
        if (depth > 24) {
            out.add(path + ": nested deeper than this walk goes");
            return;
        }
        if (a.getClass().isArray()) {
            int na = java.lang.reflect.Array.getLength(a);
            int nb = java.lang.reflect.Array.getLength(b);
            if (na != nb) {
                out.add(path + ": length " + na + " vs " + nb);
                return;
            }
            for (int i = 0; i < na; i++) {
                stateDiff(java.lang.reflect.Array.get(a, i), java.lang.reflect.Array.get(b, i),
                          path + "[" + i + "]", out, depth + 1);
            }
            return;
        }
        /* Array.get and Field.get both box, so every primitive slot arrives
         * here. Raw bits, not equals: a ring slot holding -0.0 where the twin
         * holds 0.0 was written, and equals would call it untouched. */
        if (a instanceof Double) {
            swStateLeaves++;
            if (Double.doubleToRawLongBits((Double) a) != Double.doubleToRawLongBits((Double) b)) {
                out.add(path + ": " + a + " vs " + b);
            }
            return;
        }
        if (a instanceof Float) {
            swStateLeaves++;
            if (Float.floatToRawIntBits((Float) a) != Float.floatToRawIntBits((Float) b)) {
                out.add(path + ": " + a + " vs " + b);
            }
            return;
        }
        if (a instanceof Number || a instanceof Boolean || a instanceof Character
                || a instanceof String) {
            swStateLeaves++;
            if (!a.equals(b)) {
                out.add(path + ": " + a + " vs " + b);
            }
            return;
        }
        for (java.lang.reflect.Field f : a.getClass().getDeclaredFields()) {
            if (java.lang.reflect.Modifier.isStatic(f.getModifiers())) {
                continue;
            }
            try {
                f.setAccessible(true);
                stateDiff(f.get(a), f.get(b), path + "." + f.getName(), out, depth + 1);
            } catch (ReflectiveOperationException | RuntimeException e) {
                out.add(path + "." + f.getName() + ": unreadable (" + e + ")");
            }
        }
    }

    /**
     * Bar {@code i} of the series feeding one input slot.
     *
     * <p>Shaped so the OHLC relation holds bar by bar — {@code high} above both
     * ends of the body, {@code low} below both — because a handle fed
     * high &lt; low is not exercising the algorithm, it is exercising whatever
     * the algorithm does with nonsense. Volume is positive for the same reason
     * (MARKETFI, and every other divisor of volume). The two unnamed real
     * series are given different phases so a two-series function (BETA, CORREL)
     * is not silently correlating a series with itself.
     */
    private static double slotBar(String slot, int i, boolean unitDomain) {
        if (unitDomain) {
            /* ACOS/ASIN are defined on [-1, 1] and return NaN outside it, so a
             * price series makes every assertion below compare NaN to NaN —
             * true, and vacuous. Measured: with a price series ACOS, ASIN and
             * TANH are the three handles the peek control below cannot catch. */
            return slot.equals("inReal1") ? 0.5 * Math.cos(0.07 * i)
                                          : 0.6 * Math.sin(0.1 * i);
        }
        double close = 100.0 + 10.0 * Math.sin(0.1 * i) + 0.013 * i;
        if (slot.equals("open")) {
            /* The real body VARIES bar to bar. A fixed offset makes close-open
             * a constant, which leaves QSTICK — an average of exactly that —
             * flat over the whole corpus, and a flat series proves nothing. */
            return close - 0.4 - 0.3 * Math.sin(0.23 * i);
        } else if (slot.equals("high")) {
            return close + Math.abs(Math.sin(1.3 * i)) + 0.9;
        } else if (slot.equals("low")) {
            return close - Math.abs(Math.sin(1.7 * i)) - 0.9;
        } else if (slot.equals("volume")) {
            return 1000.0 + 10.0 * i;
        } else if (slot.equals("openinterest")) {
            return 500.0 + i;
        } else if (slot.equals("inPeriods")) {
            return 5.0 + (i % 20);          // MAVP: a period, not a price
        } else if (slot.equals("inReal1")) {
            return 95.0 + 8.0 * Math.cos(0.07 * i) + 0.01 * i;
        }
        return close;                        // close, inReal, inReal0
    }

    /**
     * A bar far off the series, used only to probe that {@code peek} commits
     * nothing.
     *
     * <p>An in-series bar is a weak probe for that: it leaves a rolling
     * extremum's window where it was, so a {@code peek} that committed would be
     * invisible there. A gap moves it — in ONE direction only, which is why the
     * sweep probes with {@code up} both ways: a gap up never moves MIN, a gap
     * down never moves MAX. Still a legal bar — finite, {@code high} above the
     * body, {@code low} below, volume positive — because the point is to move
     * the state, not to test rejection.
     *
     * <p>The other direction the gap has to flip is the BODY: a fixed
     * {@code close - open} offset leaves a bullish bar bullish however far it
     * gaps, and a candlestick pattern reads the direction, not the level.
     */
    private static double outlierBar(String slot, int i, boolean up, boolean unitDomain) {
        if (unitDomain) {
            return up ? 0.98 : -0.98;
        }
        double base = (up ? 1.4 : 0.6) * (100.0 + 10.0 * Math.sin(0.1 * i) + 0.013 * i);
        if (slot.equals("open")) {
            return up ? base - 2.0 : base + 2.0;   // a body, and it flips direction
        } else if (slot.equals("high")) {
            return base + 3.0;
        } else if (slot.equals("low")) {
            return base - 3.0;
        } else if (slot.equals("volume")) {
            return up ? 9000.0 : 40.0;
        } else if (slot.equals("openinterest")) {
            return up ? 900.0 : 40.0;
        } else if (slot.equals("inPeriods")) {
            return up ? 27.0 : 3.0;
        } else if (slot.equals("inReal1")) {
            return 0.9 * base;
        }
        return base;
    }

    /**
     * One slot label per {@code double[]} parameter the opener takes, derived
     * from the registry rather than from the method signature — so that the
     * count the registry declares and the count the emitter emitted are two
     * independent facts this sweep can compare.
     */
    private static java.util.List<String> declaredSlots(
            io.github.talib.metadata.FuncInfo f, java.util.List<String> unhandled) {
        java.util.List<String> slots = new java.util.ArrayList<String>();
        for (io.github.talib.metadata.InputInfo in : f.inputs()) {
            switch (in.type()) {
                case PRICE:
                    for (int b = 0; b < PRICE_BITS.length; b++) {
                        if ((in.flags() & PRICE_BITS[b]) != 0) {
                            slots.add(PRICE_SLOTS[b]);
                        }
                    }
                    break;
                case REAL:
                    slots.add(in.paramName());
                    break;
                default:
                    unhandled.add(f.name() + ": input type " + in.type() + " not handled here");
                    break;
            }
        }
        return slots;
    }

    /**
     * One handle's outputs, snapshotted through whichever shape its tier answers
     * with: a boxed number for a single-output {@code update}/{@code peek}/
     * {@code value}, and since #310 a caller-owned {@code <N>Out} those three
     * take as a trailing argument and return {@code void} for.
     *
     * <p>The sink is allocated once and reused — the usage its javadoc
     * prescribes — and every read copies out immediately, so nothing here holds
     * a reference past the call that wrote it.
     *
     * <p><b>Every read POISONS the sink first.</b> Without that, a reused sink
     * carries the previous call's values into the next one, and a tier that
     * wrote nothing at all would return them: {@code peek} then {@code update}
     * on the same bar would agree because both read {@code peek}'s leftovers,
     * and the sweep over every handle would hold while the sink was never
     * written. The canaries are the same ones the fill gates use, so a field
     * left unwritten reads as an absurd value rather than as a plausible one.
     */
    private static final class HandleReader {
        private static final double POISON_D = -1.2345678901234e300;
        private static final int POISON_I = -987654321;

        private final Object sink;                      // null when single-output
        private final java.lang.reflect.Field[] fields;

        HandleReader(Class<?> outClass) throws ReflectiveOperationException {
            if (outClass == null) {
                this.sink = null;
                this.fields = null;
            } else {
                this.sink = outClass.getDeclaredConstructor().newInstance();
                this.fields = outClass.getFields();
            }
        }

        int width() {
            return fields == null ? 1 : fields.length;
        }

        /** True when the last read came back holding a canary — an unwritten field.
         *  Matched against the canary for the field's OWN type, so a legitimate
         *  output can only collide with one absurd value, not two. */
        boolean unwritten(double[] got) {
            if (fields == null) {
                return false;
            }
            for (int i = 0; i < got.length; i++) {
                double canary = fields[i].getType() == int.class ? POISON_I : POISON_D;
                if (bitEq(got[i], canary)) {
                    return true;
                }
            }
            return false;
        }

        double[] read(java.lang.reflect.Method m, Object target, Object... bars)
                throws ReflectiveOperationException {
            Object[] args = bars;
            if (sink != null) {
                args = java.util.Arrays.copyOf(bars, bars.length + 1);
                args[bars.length] = sink;
                for (java.lang.reflect.Field fl : fields) {
                    if (fl.getType() == int.class) {
                        fl.setInt(sink, POISON_I);
                    } else {
                        fl.setDouble(sink, POISON_D);
                    }
                }
            }
            Object ret = m.invoke(target, args);
            if (sink == null) {
                return components(ret);
            }
            double[] out = new double[fields.length];
            for (int i = 0; i < fields.length; i++) {
                out[i] = ((Number) fields[i].get(sink)).doubleValue();
            }
            return out;
        }
    }

    /**
     * A single-output handle's current value as a one-element array.
     *
     * <p>Boxing through {@link Number} is lossless for both shapes the
     * generator emits ({@code double} and {@code int}), so the callers can
     * still compare bit for bit.
     */

    private static double[] components(Object v) {
        if (!(v instanceof Number)) {
            throw new AssertionError("not a single-output value: " + v.getClass());
        }
        return new double[] { ((Number) v).doubleValue() };
    }

    /** Component-wise {@link #bitEq(double, double)}; a length mismatch is a
     *  mismatch, never an exception. */
    private static boolean allBitEq(double[] a, double[] b) {
        if (a.length != b.length) {
            return false;
        }
        for (int i = 0; i < a.length; i++) {
            if (!bitEq(a[i], b[i])) {
                return false;
            }
        }
        return true;
    }

    /**
     * The one method {@code c} declares under {@code name}, taking the
     * {@code double} shape.
     *
     * <p>There is exactly one opener per function today (no {@code float[]}
     * overload). The filter is there so that adding one later makes this sweep
     * keep testing the {@code double} API rather than picking whichever
     * overload {@code getMethods()} happened to return first, an order the JLS
     * does not specify, which is the difference between a gate that fails and a
     * gate that flakes.
     */
    private static java.lang.reflect.Method methodNamed(Class<?> c, String name) {
        for (java.lang.reflect.Method m : c.getMethods()) {
            if (!m.getName().equals(name) || m.getDeclaringClass() != c) {
                continue;
            }
            boolean floatShape = false;
            for (Class<?> p : m.getParameterTypes()) {
                floatShape |= p == float[].class || p == float.class;
            }
            if (!floatShape) {
                return m;
            }
        }
        return null;
    }

    /**
     * {@code peek} does not commit and {@code copy} forks — on EVERY handle the
     * registry publishes, not on the handful they were proven on (#172 C4).
     *
     * <p>These two are the Java-specific half of the streaming contract, and
     * what is asserted here is per function, so a tier that forgot to deep-copy
     * one field is a named failure rather than a coverage gap.
     *
     * <p><b>The gap this closes is the RANGE, not the fork.</b> The server's
     * {@code stream_verify} does fork a handle, and drives the fork and the
     * original to the end against batch, so a {@code clone()} that returned
     * {@code this} goes red there too. What that leg compares is values; its
     * range checks sit on the fill, the prefix, the update-fill and the
     * anchored open — none on a copy, none after a peek. So a copy constructor
     * that carries every numeric field and forgets the two range fields is
     * invisible to every other gate in the tree. That is what earns this sweep
     * its place, and why the range assertions must not be traded for the value
     * ones as the cheaper half.
     *
     * <p>Four properties, each one a defect if it fails:
     * <ol>
     *   <li>{@code peek} leaves {@code value()} and {@code outRange()} where
     *       they were, and returns what the {@code update} that follows returns;
     *   <li>{@code update} advances {@code outRange().count()} by exactly one;
     *   <li>a fresh {@code clone()} carries the range and the value; and
     *   <li>updating the copy moves NOTHING on the original, and feeding the
     *       original that same bar afterwards reproduces the copy bit for bit.
     * </ol>
     *
     * <p>Property 4 is what a shared-state {@code clone()} fails: the original's
     * count moves with the copy's update. It is checked on the count as well as
     * on the value because a count always moves, where a value need not — a CDL
     * pattern returning 0 on both bars would hide a shared handle behind a
     * coincidence.
     *
     * <p><b>Sabotage-proved by rewriting the generator's emitter, each result
     * paired with the same sabotage driven through {@code stream_verify}, and
     * the miss recorded rather than rounded off:</b>
     * <ul>
     *   <li>{@code clone()} → {@code return this}: every handle named here,
     *       and the range assertions are what do it; the value assertions alone
     *       miss handles that would then share state silently.
     *       {@code stream_verify} also goes red.
     *   <li>the copy constructor drops the two range fields: every handle
     *       named here, {@code stream_verify} fully green. The one defect class
     *       with no other cover.
     *   <li>{@code peek} moves the range: named here, {@code stream_verify}
     *       also goes red.
     * </ul>
     * With every {@code peek} rewritten to step the handle instead of a scratch
     * copy, it names every handle emitted in that shape except candlestick
     * patterns whose output is 0 on both sides of the corruption; making them
     * observable needs bars that trigger the pattern, which is what the MC/DC
     * suites (#219) are for, not a corpus this sweep can carry.
     */
    private static void peekAndCopyHoldOnEveryHandle(Core core) {
        java.util.List<String> unhandled = new java.util.ArrayList<String>();
        int swept = 0;

        for (io.github.talib.metadata.FuncInfo f : io.github.talib.metadata.Functions.all()) {
            String name = f.name();
            /* The registry name and the Java spelling are two different strings
             * since #278 (HT_TRENDLINE -> HtTrendlineStream, htTrendlineOpen), so
             * both are derived from the registry rather than hardcoded: a rename
             * that misses a function shows up here as a named miss. */
            String handleName = pascalCase(name) + "Stream";
            Class<?> handle = null;
            for (Class<?> nested : Core.class.getDeclaredClasses()) {
                if (nested.getSimpleName().equals(handleName)) {
                    handle = nested;
                    break;
                }
            }
            if (!f.hasFlags(io.github.talib.metadata.FuncFlags.STREAMING)) {
                if (handle != null) {
                    unhandled.add(name + ": batch-only by flags, but " + handleName + " exists");
                }
                continue;
            }
            if (handle == null) {
                unhandled.add(name + ": no " + handleName);
                continue;
            }
            java.lang.reflect.Method open = methodNamed(Core.class, camelCase(name) + "Open");
            java.lang.reflect.Method update = methodNamed(handle, "update");
            java.lang.reflect.Method peek = methodNamed(handle, "peek");
            java.lang.reflect.Method copy = methodNamed(handle, "clone");
            java.lang.reflect.Method value = methodNamed(handle, "value");
            java.lang.reflect.Method range = methodNamed(handle, "outRange");
            java.lang.reflect.Method advance = methodNamed(handle, "advance");
            if (open == null || update == null || peek == null || copy == null
                    || value == null || range == null || advance == null) {
                unhandled.add(name
                    + ": handle is missing one of open/update/peek/clone/value/outRange/advance");
                continue;
            }

            java.util.List<String> slots = declaredSlots(f, unhandled);
            boolean unitDomain = f.group().equals("Math Transform");
            int lookback = f.newCall(core).lookback();
            int n = lookback + 4;            // enough produced values for a count to be wrong in
            Class<?>[] pt = open.getParameterTypes();
            Object[] args = new Object[pt.length];
            int slot = 0;
            boolean skip = false;
            for (int i = 0; i < pt.length; i++) {
                if (pt[i] == double[].class) {
                    if (slot >= slots.size()) {
                        unhandled.add(name + ": the opener takes more series than the registry declares ("
                                      + slots.size() + ")");
                        skip = true;
                        break;
                    }
                    double[] a = new double[n];
                    for (int k = 0; k < n; k++) {
                        a[k] = slotBar(slots.get(slot), k, unitDomain);
                    }
                    args[i] = a;
                    slot++;
                } else if (pt[i] == int.class) {
                    args[i] = Integer.MIN_VALUE;       // documented default
                } else if (pt[i] == double.class) {
                    args[i] = Core.REAL_DEFAULT;
                } else if (pt[i] == MAType.class) {
                    args[i] = MAType.SMA;
                } else {
                    unhandled.add(name + ": unhandled opener parameter " + pt[i].getName());
                    skip = true;
                    break;
                }
            }
            if (skip) {
                continue;
            }
            if (slot != slots.size()) {
                unhandled.add(name + ": the registry declares " + slots.size()
                              + " series, the opener takes " + slot);
                continue;
            }
            /* Since #310 a multi-output tier writes a caller-owned `<N>Out`
             * passed as a trailing argument, so `value` takes one parameter
             * where a single-output tier takes none — which is how the shape is
             * discovered rather than assumed. All three verbs must agree on it,
             * and it must be the sink named after THIS function: a handle
             * writing another function's sink type type-checks and would be
             * caught nowhere else. */
            Class<?> outClass = value.getParameterCount() == 1 ? value.getParameterTypes()[0] : null;
            boolean multi = f.outputs().size() > 1;
            if ((outClass != null) != multi) {
                unhandled.add(name + ": registry declares " + f.outputs().size()
                              + " outputs but value() takes " + value.getParameterCount() + " sink(s)");
                continue;
            }
            if (outClass != null
                    && !outClass.getSimpleName().equals(pascalCase(name) + "Out")) {
                unhandled.add(name + ": value() writes a " + outClass.getSimpleName()
                              + ", expected " + pascalCase(name) + "Out");
                continue;
            }
            int sinkArgs = outClass == null ? 0 : 1;
            if (update.getParameterCount() != slots.size() + sinkArgs
                    || peek.getParameterCount() != slots.size() + sinkArgs) {
                unhandled.add(name + ": update/peek take " + update.getParameterCount() + "/"
                              + peek.getParameterCount() + " args, the opener " + slots.size()
                              + " series plus " + sinkArgs + " sink");
                continue;
            }
            if (outClass != null
                    && (update.getParameterTypes()[slots.size()] != outClass
                        || peek.getParameterTypes()[slots.size()] != outClass)) {
                unhandled.add(name + ": update/peek/value disagree on the sink type");
                continue;
            }

            Object[] barA = new Object[slots.size()];
            Object[] barB = new Object[slots.size()];
            Object[] barUp = new Object[slots.size()];
            Object[] barDown = new Object[slots.size()];
            for (int j = 0; j < slots.size(); j++) {
                barA[j] = Double.valueOf(slotBar(slots.get(j), n, unitDomain));
                barB[j] = Double.valueOf(slotBar(slots.get(j), n + 1, unitDomain));
                barUp[j] = Double.valueOf(outlierBar(slots.get(j), n, true, unitDomain));
                barDown[j] = Double.valueOf(outlierBar(slots.get(j), n, false, unitDomain));
            }

            try {
                HandleReader rd = new HandleReader(outClass);
                if (rd.width() != f.outputs().size()) {
                    unhandled.add(name + ": the sink carries " + rd.width()
                                  + " public fields, the registry declares " + f.outputs().size());
                    continue;
                }
                Object h = open.invoke(core, args);
                Object ref = open.invoke(core, args);   // the same handle, never peeked
                double[] v0 = rd.read(value, h);
                check(!rd.unwritten(v0), name + ": value() left a sink field unwritten");
                OutRange r0 = (OutRange) range.invoke(h);

                /* 1 — peek commits nothing, probed with a bar far enough off
                 * the series to move a window or reclassify a candle. */
                rd.read(peek, h, barUp);
                rd.read(peek, h, barDown);
                check(allBitEq(v0, rd.read(value, h)),
                      name + ": peek must not commit value()");
                check(r0.equals(range.invoke(h)),
                      name + ": peek must not move outRange()");
                swNonCommit++;

                /* 1a. The whole handle, not just what it reports: `ref` had
                 * the same opener and no peek, so every field of the two must
                 * still agree bit for bit. This is the only arm that does not
                 * depend on what the output is worth. On a candlestick whose
                 * pattern this series never fires, every check either side of
                 * it reads 0 == 0 whatever a peek wrote; a peek that drives a
                 * sub-stream's `update` is invisible to them and to the
                 * emitter sweeps too, which read write targets and see a
                 * local. */
                java.util.List<String> drift = new java.util.ArrayList<String>();
                stateDiff(h, ref, name, drift, 0);
                check(drift.isEmpty(), name + ": peek wrote the handle -> "
                      + (drift.size() > 4 ? drift.subList(0, 4) + " (+" + (drift.size() - 4) + " more)"
                                          : drift.toString()));
                boolean anyArray = false;
                boolean anySub = false;
                for (java.lang.reflect.Field fld : h.getClass().getDeclaredFields()) {
                    anyArray |= fld.getType().isArray();
                    /* The runtime class, not the declared one: the dispatch
                     * handle holds its sub-stream in an `Object` field, and the
                     * walk reaches it either way. A field this cannot read is
                     * one stateDiff has already failed on. */
                    fld.setAccessible(true);
                    Object fv = fld.get(h);
                    anySub |= fv != null && fv.getClass().getSimpleName().endsWith("Stream");
                }
                if (anyArray) {
                    swStateArrays++;
                }
                if (anySub) {
                    swStateSubs++;
                }

                /* 1b/2 — and it predicts the update that follows. */
                double[] peeked = rd.read(peek, h, barA);
                double[] updated = rd.read(update, h, barA);
                check(!rd.unwritten(peeked), name + ": peek left a sink field unwritten");
                check(!rd.unwritten(updated), name + ": update left a sink field unwritten");
                check(allBitEq(peeked, updated), name + ": peek == the update that follows");
                /* ...having left nothing of the two peeks behind. value() alone
                 * cannot see that: a handle whose ring was corrupted by a
                 * committed peek still reports whatever its output is for the
                 * bar just fed, and for a candlestick pattern that is 0 either
                 * way. The reference handle is what makes the corruption
                 * visible — same opener, same bar, never peeked. */
                check(allBitEq(updated, rd.read(update, ref, barA)),
                      name + ": peek left state behind (the next update differs from a handle that never peeked)");
                check(allBitEq(updated, rd.read(value, h)),
                      name + ": value() == the last update");
                OutRange r1 = (OutRange) range.invoke(h);
                check(r1.equals(new OutRange(r0.begIdx(), r0.count() + 1)),
                      name + ": update adds one to outRange.count (" + r0 + " -> " + r1 + ")");
                if (!allBitEq(v0, updated)) {
                    swMoved++;
                }

                /* 3 — a fresh copy carries the range and the value. */
                Object c = copy.invoke(h);
                check(r1.equals(range.invoke(c)), name + ": copy carries the range");
                check(allBitEq(updated, rd.read(value, c)),
                      name + ": copy carries the value");

                /* 4 — and forks: the copy's update moves only the copy. */
                double[] onCopy = rd.read(update, c, barB);
                check(r1.equals(range.invoke(h)),
                      name + ": the copy's update moved the original's outRange");
                check(allBitEq(updated, rd.read(value, h)),
                      name + ": the copy's update moved the original's value()");
                /* ...nor anything it does not report. `ref` took the same bars
                 * and was never copied. A buffer the copy shares with the
                 * original differs from it here, in the one slot the copy
                 * wrote, and in no value: fed the same bar next, each handle
                 * stores it before reading it. */
                java.util.List<String> shared = new java.util.ArrayList<String>();
                stateDiff(h, ref, name, shared, 0);
                check(shared.isEmpty(), name + ": the copy's update wrote the original -> "
                      + (shared.size() > 4 ? shared.subList(0, 4) + " (+" + (shared.size() - 4) + " more)"
                                           : shared.toString()));
                double[] onOriginal = rd.read(update, h, barB);
                check(allBitEq(onCopy, onOriginal),
                      name + ": copy is equivalent (same bar, same bits)");
                check(range.invoke(h).equals(range.invoke(c)),
                      name + ": copy and original agree on the range after the same bar");
                swCopy++;
                swept++;
            } catch (java.lang.reflect.InvocationTargetException e) {
                unhandled.add(name + " -> " + e.getCause().getClass().getSimpleName()
                              + ": " + e.getCause().getMessage());
            } catch (ReflectiveOperationException e) {
                unhandled.add(name + ": " + e);
            }
        }

        for (String u : unhandled) {
            System.out.println("  (not swept: " + u + ")");
        }
        check(unhandled.isEmpty(), "every registered handle is reachable and opens on its own lookback");
        int registered = streamingCount();
        check(swept == registered,
              "the peek/copy sweep covered every registered streaming handle (" + swept + "/" + registered + ")");
        /* Non-vacuity. The counters are incremented at their assertions, and
         * swMoved is the one that says the corpus discriminates at all: a series
         * that left every handle's value where the open put it would satisfy
         * every property above without exercising one of them. */
        check(swNonCommit == registered && swCopy == registered,
              "both halves ran on every handle (" + swNonCommit + " peek, " + swCopy + " copy of "
              + registered + ")");
        check(swMoved > registered / 2,
              "the sweep's bars move most handles off their open value (" + swMoved + "/"
              + registered + ")");
        /* The state arm needs floors of its own, being the arm that reads
         * green on a handle it cannot see into: a walk that stopped at the
         * first field, or one that never reached an array or a sub-handle,
         * agrees with a correct tree on every assertion above. */
        check(swStateLeaves > 5000,
              "the state walk compared only " + swStateLeaves + " field value(s), too few to "
              + "have entered the handles");
        check(swStateArrays > 100,
              "only " + swStateArrays + " handle(s) carry an array field, so the walk's "
              + "element-by-element arm is sweeping air");
        check(swStateSubs >= 13,
              "only " + swStateSubs + " handle(s) hold a sub-stream, so a peek that commits one "
              + "has nothing to be caught by");
    }

    /**
     * The MAVP bank (#445) against the batch, bit for bit, for every MAType.
     * Its slots read their price history from one shared tape, so the bands are
     * the ones whose deepest lag is a power of two for some MAType, the only
     * place a tape one slot too short shows. The fork runs to the end before its
     * original moves: in lockstep, a tape the two shared would read right.
     */
    private static void mavpBankMatchesBatchOnEveryMaType(Core core) {
        final int n = 1200;
        double[] closes = new double[n];
        double x = 100.0;
        for (int t = 0; t < n; t++) {
            x += (t % 7 == 3) ? -1.37 : (t % 5 == 1 ? 0.83 : 0.21);
            if (t % 311 == 0) {
                x *= 1.9;
            }
            closes[t] = Math.floor(x * 100.0 + 0.5) / 100.0;
        }
        double[] periods = new double[n];
        int[][] bands = { {2, 2}, {2, 8}, {2, 32}, {5, 33}, {2, 65} };
        int configs = 0;
        for (MAType ma : MAType.values()) {
            if (ma == MAType.DEFAULT) {
                continue;
            }
            for (int[] band : bands) {
                int min = band[0], max = band[1];
                for (int t = 0; t < n; t++) {
                    periods[t] = min + (t % (max - min + 3)) - 1;
                }
                double[] batch = new double[n];
                OutRange r = core.mavp(0, n - 1, closes, periods, min, max, ma, batch);
                int lb = r.begIdx();
                String what = "MAVP " + ma + " [" + min + ", " + max + "]";
                Core.MavpStream s = core.mavpOpen(java.util.Arrays.copyOf(closes, lb + 1),
                    java.util.Arrays.copyOf(periods, lb + 1), min, max, ma);
                Core.MavpStream twin = s.clone();
                boolean ok = bitEq(s.value(), batch[0]);
                int mid = (lb + 1 + n) / 2;
                for (int t = lb + 1; ok && t < mid; t++) {
                    double pk = s.peek(closes[t], periods[t]);
                    double up = s.update(closes[t], periods[t]);
                    double tw = twin.update(closes[t], periods[t]);
                    ok = bitEq(pk, up) && bitEq(up, batch[t - lb]) && bitEq(tw, up);
                }
                check(ok, what + ": Open, then Peek and Update, track batch");
                twin.advance();
                Core.MavpStream fork = s.clone();
                for (int t = mid; ok && t < n; t++) {
                    double pk = fork.peek(closes[t], periods[t]);
                    double up = fork.update(closes[t], periods[t]);
                    ok = bitEq(pk, up) && bitEq(up, batch[t - lb]);
                }
                check(ok, what + ": the fork tracks batch");
                for (int t = mid; ok && t < n; t++) {
                    double up = s.update(closes[t], periods[t]);
                    ok = bitEq(up, batch[t - lb]) && bitEq(twin.update(closes[t], periods[t]), up);
                }
                check(ok, what + ": the original and its advanced twin track batch after the fork ran ahead");
                double[] filled = new double[r.count()];
                Core.MavpStream f = core.mavpOpenAndFill(closes, periods, min, max, ma, filled);
                boolean same = bitEq(f.value(), batch[r.count() - 1]);
                for (int i = 0; i < r.count(); i++) {
                    same &= bitEq(filled[i], batch[i]);
                }
                check(same, what + ": OpenAndFill is bit-identical to batch");
                configs++;
            }
        }
        check(configs >= 5 * 13, "MAVP bank ran " + configs + " configurations");
    }

    public static void main(String[] args) {
        final int n = 300;
        double[] close = new double[n];
        double[] high = new double[n];
        double[] low = new double[n];
        double[] open = new double[n];
        for (int i = 0; i < n; i++) {
            close[i] = 100.0 + 10.0 * Math.sin(0.1 * i) + 0.013 * i;
            high[i] = close[i] + Math.abs(Math.sin(1.3 * i));
            low[i] = close[i] - Math.abs(Math.sin(1.7 * i));
            open[i] = close[i] - 0.4;   /* a clear (non-doji) real body */
        }
        Core core = new Core();
        OutRange batchRange;

        /* Lifecycle: open == batch at the last bar, update tracks batch. */
        double[] batch = new double[n];
        batchRange = core.sma(0, n - 1, close, 14, batch);
        check(!batchRange.isEmpty(), "batch SMA produced values");
        int lb = core.smaLookback(14);
        Core.SmaStream s = core.smaOpen(java.util.Arrays.copyOf(close, lb + 1), 14);
        check(bitEq(s.value(), batch[0]), "open value == first batch output");
        /* The handle's range is the batch range over the bars it has been fed
         * (issue #241) — checked at every bar, so an increment that fires on the
         * wrong side of a reject or skips a tier shows up at the bar it happens
         * rather than only at the end. */
        check(s.outRange().equals(new OutRange(lb, 1)),
              "a plain open over lookback + 1 bars reports (lookback, 1)");
        for (int t = lb + 1; t < n; t++) {
            double peeked = s.peek(close[t]);
            check(s.outRange().equals(new OutRange(lb, t - lb)), "peek does not move outRange @" + t);
            double updated = s.update(close[t]);
            check(bitEq(peeked, updated), "peek == update @" + t);
            check(bitEq(s.value(), updated), "value() == update @" + t);
            check(bitEq(updated, batch[t - batchRange.begIdx()]), "update == batch @" + t);
            check(s.outRange().equals(new OutRange(lb, t - lb + 1)),
                  "update adds one to outRange.count @" + t);
        }

        /* peek does not commit; clone() forks independently. */
        Core.SmaStream a = core.smaOpen(java.util.Arrays.copyOf(close, 40), 14);
        double before = a.value();
        a.peek(12345.0);
        check(bitEq(a.value(), before), "peek must not commit");
        Core.SmaStream b = a.clone();
        a.update(111.0);
        check(!bitEq(a.value(), b.value()), "copy is independent (diverges)");
        b.update(111.0);
        check(bitEq(a.value(), b.value()), "copy is equivalent (same input, same bits)");

        /* The invariant #241 exists for: feed a stream n bars by ANY mixture of
         * opener and updates and its outRange is the batch range over those same
         * n bars. `s` above was opened over lookback + 1 bars and updated to the
         * end of the series; `f` takes the whole history in one openAndFill.
         * Neither is ever empty — a successful open writes at least one value —
         * so OutRange.EMPTY no longer separates the two openers. */
        check(s.outRange().equals(batchRange),
              "open + updates over n bars == the batch range over n bars");
        double[] warm = new double[batchRange.count()];
        Core.SmaStream f = core.smaOpenAndFill(close, 14, warm);
        check(f.outRange().equals(batchRange), "openAndFill outRange == the batch range");
        check(bitEq(warm[batchRange.count() - 1], f.value()),
              "last filled value == the handle's value");
        check(f.clone().outRange().equals(batchRange), "clone carries the range");
        /* A fork diverges: the copy's count only grows with ITS updates. */
        Core.SmaStream g = f.clone();
        g.update(close[n - 1]);
        check(g.outRange().equals(new OutRange(batchRange.begIdx(), batchRange.count() + 1)),
              "a copy's own update extends only the copy");
        check(f.outRange().equals(batchRange), "the original is untouched by the copy's update");

        /* A history shorter than the bank's shared anchor is InsufficientHistory,
         * not a handle carrying a nonsense range (#241).
         *
         * Honest about what this does and does not gate: MAVP rejects here at
         * its own-lookback precheck, which predates #241, so this would pass
         * with or without the post-clamp history re-check that commit 96d1052f8
         * added — measured, by removing that guard from the emitter. Outside
         * Rust the re-check is not reachable from the public API at all (the
         * public openers pass startIdx = 0, where the clamp is a no-op), and the
         * one caller that anchors is the OpenInternal seam, contracted on
         * startIdx <= endIdx: its transcribed bodies index before they check, so
         * driving it out of contract is undefined rather than a rejection —
         * taAdOpenInternal(45, 40) segfaults under ASan. The re-check is
         * gated in the generator instead, by
         * identity_anchor_clamps_before_it_rechecks_in_every_backend. What this
         * asserts is the public contract around it, which is worth its own line.
         */
        try {
            core.mavpOpen(java.util.Arrays.copyOf(close, 10),
                           java.util.Arrays.copyOf(close, 10), 1, 30, MAType.SMA);
            check(false, "mavpOpen on a history shorter than the bank's anchor must throw");
        } catch (InsufficientHistoryException e) {
            /* expected */
        }
        /* The positive half, so this is not a rejection sweep: one more bar than
         * the anchor needs, and the range is the anchor and the bars after it. */
        {
            int mavpLb = core.mavpLookback(1, 30, MAType.SMA);
            double[] px = java.util.Arrays.copyOf(close, mavpLb + 3);
            Core.MavpStream mv = core.mavpOpen(px, px, 1, 30, MAType.SMA);
            check(mv.outRange().equals(new OutRange(mavpLb, 3)),
                  "mavpOpen just past its anchor reports (lookback, 3), got " + mv.outRange());
        }

        /* Exceptions: typed insufficient history; plain IAE for bad params;
         * aliasing rejection on openAndFill; update/peek never throw. */
        try {
            core.smaOpen(java.util.Arrays.copyOf(close, lb), 14);
            check(false, "short history must throw");
        } catch (InsufficientHistoryException e) {
            check(e instanceof IllegalArgumentException, "IHE extends IAE");
        }
        openMessagesNameTheirOwnFunction(core);
        try {
            core.smaOpen(close, -3);
            check(false, "bad param must throw");
        } catch (InsufficientHistoryException e) {
            check(false, "bad param must NOT be typed as insufficient history");
        } catch (IllegalArgumentException e) {
            /* expected */
        }
        try {
            core.smaOpenAndFill(close, 14, close);
            check(false, "openAndFill output aliasing input must throw");
        } catch (IllegalArgumentException e) {
            /* expected */
        }

        /* Integer.MIN_VALUE keeps its batch meaning (documented default). */
        check(bitEq(core.smaOpen(close, Integer.MIN_VALUE).value(),
                    core.smaOpen(close, 30).value()),
              "MIN_VALUE selects the default");

        /* Multi-output tier: a caller-owned sink, written by all three verbs. */
        Core.MacdStream m = core.macdOpen(close, 12, 26, 9);
        Core.MacdOut v1 = new Core.MacdOut();
        Core.MacdOut vv = new Core.MacdOut();
        m.update(close[n - 1], v1);
        m.value(vv);
        check(bitEq(vv.macd, v1.macd) && bitEq(vv.macdSignal, v1.macdSignal)
                  && bitEq(vv.macdHist, v1.macdHist),
              "value() writes the bits update wrote");
        Core.MacdOut v2 = new Core.MacdOut();
        m.peek(close[n - 1] + 1.0, v2);
        check(!bitEq(v1.macd, v2.macd), "distinct bars produce distinct readings");

        /* A sink is a mutable buffer, so it must NOT carry value equality: a
         * reused instance as a HashMap key would break the map's invariant the
         * moment the next call rewrites it. Two sinks with identical contents
         * are therefore two distinct objects, never equal — asserted on the
         * CONTENTS being equal, or `!equals` would hold for the boring reason. */
        Core.MacdOut same = new Core.MacdOut();
        m.value(same);
        m.value(vv);
        check(bitEq(same.macd, vv.macd) && bitEq(same.macdSignal, vv.macdSignal)
                  && bitEq(same.macdHist, vv.macdHist),
              "two sinks written from the same bar carry the same contents");
        check(!same.equals(vv), "equal contents must not make two sinks equal");
        check(Core.MacdOut.class.getDeclaredMethods().length == 0,
              "the sink declares no methods at all, so equals/hashCode stay Object's");

        /* An absent sink is a typed rejection taken BEFORE the bar is committed:
         * the handle must not have advanced, or a caller who passed null would
         * silently lose a bar behind a NullPointerException. */
        Core.MacdStream mn = core.macdOpen(close, 12, 26, 9);
        OutRange mnBefore = mn.outRange();
        for (String verb : new String[] { "update", "peek", "value" }) {
            try {
                if (verb.equals("update")) {
                    mn.update(close[n - 1], null);
                } else if (verb.equals("peek")) {
                    mn.peek(close[n - 1], null);
                } else {
                    mn.value(null);
                }
                check(false, "a null " + verb + " sink must be rejected");
            } catch (NullPointerException e) {
                check(false, verb + ": a null sink must be a typed rejection, not an NPE");
            } catch (IllegalArgumentException e) {
                check(e.getMessage().contains("MACD " + verb) && e.getMessage().contains("out"),
                      verb + ": the rejection names the function and the argument");
                check(e instanceof TALibFailure failure && failure.retCode() == RetCode.BAD_PARAM,
                      verb + ": the rejection carries BAD_PARAM");
            }
        }
        check(mn.outRange().begIdx() == mnBefore.begIdx()
                  && mn.outRange().count() == mnBefore.count(),
              "a rejected null sink must not advance the handle");

        /* A combination only the lookback refuses outranks a short history,
         * an empty one included, and the rejection names the opener called. */
        double[] none = new double[0];
        double[] periods = new double[close.length];
        java.util.Arrays.fill(periods, 10.0);
        java.util.Map<String, Runnable> refused = new java.util.LinkedHashMap<>();
        refused.put("FRAMA open", () -> core.framaOpen(high, low, 17));
        refused.put("FRAMA open ", () -> core.framaOpen(none, none, 17));
        refused.put("SQZMOM open", () -> core.sqzmomOpen(high, low, close, 20, 2.0, 20, 1.0, 1.5, 1.0));
        refused.put("SQZMOM open ", () -> core.sqzmomOpen(none, none, none, 20, 2.0, 20, 1.0, 1.5, 1.0));
        refused.put("MAVP open", () -> core.mavpOpen(close, periods, 30, 2, MAType.SMA));
        refused.put("MAVP open ", () -> core.mavpOpen(none, none, 30, 2, MAType.SMA));
        for (java.util.Map.Entry<String, Runnable> c : refused.entrySet()) {
            String opener = c.getKey().trim();
            String which = opener + (c.getKey().endsWith(" ") ? " on an empty history" : "");
            try {
                c.getValue().run();
                check(false, which + ": the refused combination must be rejected");
            } catch (IllegalArgumentException e) {
                check(String.valueOf(e.getMessage()).startsWith(opener + ":"),
                      which + ": the rejection names the opener called, got " + e.getMessage());
                check(e instanceof TALibFailure failure && failure.retCode() == RetCode.BAD_PARAM,
                      which + ": the rejection carries BAD_PARAM");
            }
        }

        /* Components are readable by name, in batch output order, and carry the
         * same bits the batch call produces. Nothing else pins the component
         * NAMES from a test: they are otherwise only checked by javac on the
         * generated sub-stream consumers.
         *
         * Compared at the OPEN value, not at v1: opening over the whole series
         * already positions the handle at the last bar, so the update above
         * advances it past the end of what any batch call computes. */
        double[] bM = new double[n], bS = new double[n], bH = new double[n];
        OutRange mr = core.macd(0, n - 1, close, 12, 26, 9, bM, bS, bH);
        Core.MacdOut vOpen = new Core.MacdOut();
        core.macdOpen(close, 12, 26, 9).value(vOpen);
        int lastM = mr.count() - 1;
        check(bitEq(vOpen.macd,       bM[lastM]), "MacdOut.macd == batch outMACD");
        check(bitEq(vOpen.macdSignal, bS[lastM]), "MacdOut.macdSignal == batch outMACDSignal");
        check(bitEq(vOpen.macdHist,   bH[lastM]), "MacdOut.macdHist == batch outMACDHist");

        /* ...and EVERY multi-output handle, not just MACD: one class checked by
         * name would let the others regress. The count is asserted exactly, so a
         * sink that stopped being generated is a failure rather than a smaller
         * sweep.
         *
         * The expectation is DERIVED FROM THE REGISTRY, not a literal. A literal
         * is a corpus count, and this suite also runs against an input/ that the
         * synth gate has injected fixtures into (scripts/synth_gate.py copies
         * every input_synth/synth<n>/ in before regenerating). The first fixture
         * with more than one real output therefore turns a correct tree red here,
         * with a message about MACD that names nothing to do with the change
         * under test. Deriving it also strengthens the check: the field count is
         * pinned per function against the registry's output list. */
        java.util.List<String> wrongOut = new java.util.ArrayList<String>();
        int expectedOutTypes = 0;
        for (io.github.talib.metadata.FuncInfo vf : io.github.talib.metadata.Functions.all()) {
            if (vf.outputs().size() <= 1) {
                continue;
            }
            Class<?> handle = null;
            for (Class<?> nested : Core.class.getDeclaredClasses()) {
                if (nested.getSimpleName().equals(pascalCase(vf.name()) + "Stream")) {
                    handle = nested;
                    break;
                }
            }
            if (handle == null) {
                continue;                       // not stream-capable
            }
            expectedOutTypes++;
            Class<?> sink = null;
            for (Class<?> nested : Core.class.getDeclaredClasses()) {
                if (nested.getSimpleName().equals(pascalCase(vf.name()) + "Out")) {
                    sink = nested;
                    break;
                }
            }
            if (sink == null) {
                wrongOut.add(vf.name() + ": no " + pascalCase(vf.name()) + "Out");
                continue;
            }
            if (sink.isRecord()) {
                wrongOut.add(vf.name() + ": the sink is a record, so it carries value equality");
            }
            if (sink.getFields().length != vf.outputs().size()) {
                wrongOut.add(vf.name() + ": the sink carries " + sink.getFields().length
                    + " public fields, registry declares " + vf.outputs().size());
            }
            for (java.lang.reflect.Field fl : sink.getFields()) {
                if (java.lang.reflect.Modifier.isFinal(fl.getModifiers())) {
                    wrongOut.add(vf.name() + ": sink field " + fl.getName() + " is final");
                }
            }
            /* Declared, not inherited: Object's own equals/hashCode are what a
             * mutable buffer must keep. */
            for (String forbidden : new String[] { "equals", "hashCode" }) {
                for (java.lang.reflect.Method dm : sink.getDeclaredMethods()) {
                    if (dm.getName().equals(forbidden)) {
                        wrongOut.add(vf.name() + ": the sink overrides " + forbidden);
                    }
                }
            }
            try {
                sink.getDeclaredConstructor();   // callers allocate it themselves
            } catch (NoSuchMethodException e) {
                wrongOut.add(vf.name() + ": the sink has no no-arg constructor");
            }
        }
        int outTypes = 0;
        for (Class<?> nested : Core.class.getDeclaredClasses()) {
            if (nested.getSimpleName().endsWith("Out")) {
                outTypes++;
            }
        }
        for (String w : wrongOut) {
            System.out.println("  (wrong sink: " + w + ")");
        }
        check(wrongOut.isEmpty(),
              "every multi-output stream handle carries an <N>Out matching its registry outputs");
        check(expectedOutTypes > 0,
              "the registry named at least one multi-output stream handle (non-vacuity)");
        check(outTypes == expectedOutTypes,
              expectedOutTypes + " multi-output handles carry a sink (found " + outTypes + ")");

        /* Dispatch DX: every MAType opens through the same entry point. */
        for (MAType ty : MAType.values()) {
            Core.MaStream ma =
                core.maOpen(close, 14, ty);
            ma.update(close[n - 1]);
        }

        /* Settings are per-instance and frozen into the stream at open: a core
         * with a huge BodyDoji factor calls every candle a doji, the default
         * core calls none of these one. */
        Core tuned = Core.builder()
            .candleSetting(CandleSettingType.BODY_DOJI, RangeType.HIGH_LOW, 10, 1.0e9)
            .build();
        Core.CdldojiStream d1 = core.cdldojiOpen(
            java.util.Arrays.copyOf(open, 30), java.util.Arrays.copyOf(high, 30),
            java.util.Arrays.copyOf(low, 30), java.util.Arrays.copyOf(close, 30));
        Core.CdldojiStream d2 = tuned.cdldojiOpen(
            java.util.Arrays.copyOf(open, 30), java.util.Arrays.copyOf(high, 30),
            java.util.Arrays.copyOf(low, 30), java.util.Arrays.copyOf(close, 30));
        check(d1.value() == 0 && d2.value() == 100,
              "candle settings captured per Core instance");

        nonFiniteInputsAreRejected(core, open, high, low, close);
        aRejectedUpdateCostsNothingAndAdvanceCostsOneBar(core, open, high, low, close);
        theLastBarAStreamCanCountIsIndexMax(core, close);
        peekAndCopyHoldOnEveryHandle(core);
        mavpBankMatchesBatchOnEveryMaType(core);


        if (failures == 0) {
            System.out.println("StreamSmokeTest: ALL PASS (" + checks + " checks)");
        } else {
            System.out.println("StreamSmokeTest: " + failures + " FAILURES");
            System.exit(1);
        }
    }
}
