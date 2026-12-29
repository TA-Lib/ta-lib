/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  072626 MF,CC  First Version — the OutRange batch contract. Absorbs the
 *                non-vacuous cases of the retired junit CoreTest.
 *  081826 MF,CC  Array-argument checks (#172 C2).
 *  082526 MF,CC  Declinable outputs and distinct empty ones (#262).
 *  100126 MF,CC  One empty array as two outputs is one buffer (Appendix D item 15).
 */

package io.github.talib.test;

import io.github.talib.Core;
import io.github.talib.InsufficientHistoryException;
import io.github.talib.MAType;
import io.github.talib.OutRange;
import io.github.talib.RetCode;
import io.github.talib.TALibFailure;

import java.util.Arrays;
import java.util.EnumSet;
import java.util.Set;

/**
 * The batch API's contract: what {@link OutRange} means, and which misuses
 * throw what.
 *
 * <p>Junit-free by design (see {@link CoreApiTest}). Numerical correctness is
 * not this file's job — {@code ta_regtest --codegen} and {@code --xlang-hash}
 * prove that against the C reference for every function. What is tested here
 * is the surface a Java caller touches, which no cross-language harness sees.
 *
 * <p>It absorbs the two non-vacuous cases of the retired junit {@code CoreTest}
 * (a MAX call with known outputs, and the CMO {@code FLT_EPSILON} case that
 * pins the untouched tail of the output buffer). {@code CoreTest}'s other
 * methods — {@code testMFI}, {@code testHT}, {@code testMA_MAMA},
 * {@code test_MACD} — asserted nothing whatsoever (the last carried a literal
 * {@code // TODO Add tests of outputs}) and were dropped rather than ported.
 */
public class BatchApiTest {

    private static int failures = 0;
    private static int checks = 0;

    /* The streaming-opener cases below are counted apart from the batch ones:
     * sharing a counter would let a deleted streaming case hide behind a batch
     * one, and the floors in main() are what make a deletion loud. */
    private static int emptyReject = 0;
    private static int s4Reject = 0;
    private static int s4Accept = 0;
    private static int s5Reject = 0;

    private static void check(boolean condition, String what) {
        checks++;
        if (!condition) {
            failures++;
            System.out.println("  FAIL: " + what);
        }
    }

    private static void checkThrows(Class<? extends RuntimeException> expected,
                                    Runnable body, String what) {
        checks++;
        try {
            body.run();
            failures++;
            System.out.println("  FAIL: " + what + " (no exception thrown)");
        } catch (RuntimeException e) {
            if (!expected.isInstance(e)) {
                failures++;
                System.out.println("  FAIL: " + what + " (threw " + e.getClass().getName() + ")");
            }
        }
    }

    /**
     * Same, plus the message has to name the things a caller needs to fix it.
     * A check that throws the right type with a useless message is half a check:
     * the length rejections all share one exception class, so the message is the
     * only thing that says <i>which</i> array and by how much.
     */
    private static void checkThrows(Class<? extends RuntimeException> expected,
                                    Runnable body, String what, String... needles) {
        checks++;
        try {
            body.run();
            failures++;
            System.out.println("  FAIL: " + what + " (no exception thrown)");
            return;
        } catch (RuntimeException e) {
            if (!expected.isInstance(e)) {
                failures++;
                System.out.println("  FAIL: " + what + " (threw " + e.getClass().getName()
                    + ": " + e.getMessage() + ")");
                return;
            }
            String msg = String.valueOf(e.getMessage());
            for (String needle : needles) {
                if (!msg.contains(needle)) {
                    failures++;
                    System.out.println("  FAIL: " + what + " (message \"" + msg
                        + "\" omits \"" + needle + "\")");
                    return;
                }
            }
        }
    }

    private static double[] closes(int n) {
        double[] out = new double[n];
        for (int i = 0; i < n; i++) {
            out[i] = 100.0 + 10.0 * Math.sin(i / 7.0) + 3.0 * Math.cos(i / 3.0);
        }
        return out;
    }

    /* ---------------------------------------------------- ported from CoreTest */

    /** MAX over three bars with a period of 2 — known begIdx, count and values. */
    static void maxWithKnownOutputs() {
        double[] input = { 2.0, 1.2, 1.5 };
        double[] output = new double[3];

        OutRange r = Core.DEFAULT.max(0, 2, input, 2, output);

        check(r.begIdx() == 1, "MAX begIdx == 1 (got " + r.begIdx() + ")");
        check(r.count() == 2, "MAX count == 2 (got " + r.count() + ")");
        check(output[0] == 2.0, "MAX[0] == 2.0");
        check(output[1] == 1.5, "MAX[1] == 1.5");
        check(!r.isEmpty(), "MAX range is not empty");
    }

    /** The first output lands exactly at the lookback. */
    static void begIdxEqualsLookback() {
        double[] in = closes(200);
        double[] out = new double[in.length];

        OutRange r = Core.DEFAULT.ma(0, in.length - 1, in, 10, MAType.SMA, out);
        check(r.begIdx() == Core.DEFAULT.maLookback(10, MAType.SMA),
              "SMA begIdx == lookback");
        check(r.count() == in.length - r.begIdx(), "SMA count fills to the end");
    }

    /**
     * CMO over ±FLT_EPSILON data: the output starts at the lookback and nothing
     * past {@code count} is written. The untouched tail is the real assertion —
     * it catches a writer running past the range it reported.
     */
    static void cmoLeavesTheTailUntouched() {
        final double FLT_EPSILON = 1.192092896e-07;
        final double SENTINEL = -3e37;

        double[] in = new double[100];
        for (int i = 0; i < in.length; i++) {
            in[i] = ((i % 2) == 0 ? 1.0 : -1.0) * FLT_EPSILON;
        }
        double[] out = new double[100];
        java.util.Arrays.fill(out, SENTINEL);

        int lookback = Core.DEFAULT.cmoLookback(Integer.MIN_VALUE);
        OutRange r = Core.DEFAULT.cmo(0, in.length - 1, in, Integer.MIN_VALUE, out);

        check(r.begIdx() == lookback, "CMO begIdx == lookback");
        check(r.count() > 0, "CMO produced values (so the tail check is not vacuous)");
        boolean tailUntouched = true;
        for (int i = r.count(); i < out.length; i++) {
            if (out[i] != SENTINEL) {
                tailUntouched = false;
            }
        }
        check(tailUntouched, "CMO wrote nothing past count");
    }

    /* -------------------------------------------------- the OutRange contract */

    /**
     * The invariant this whole error model hangs on: a valid range shorter than
     * the lookback is a SUCCESS with no values, never an exception. Matches C's
     * {@code TA_SUCCESS} + {@code outNBElement == 0}.
     */
    static void shortRangeIsAnEmptySuccessNotAnException() {
        double[] in = closes(10);
        double[] out = new double[10];

        check(Core.DEFAULT.smaLookback(30) > 9,
              "the 30-period lookback really does exceed this 10-bar range");

        OutRange r = Core.DEFAULT.sma(0, in.length - 1, in, 30, out);
        check(r.count() == 0, "too-short range yields count == 0");
        check(r.isEmpty(), "too-short range is isEmpty()");
        check(r.begIdx() == 0, "empty range reports begIdx 0");
    }

    /** Misuse mapping. Note what is absent: no code path returns a RetCode. */
    static void misuseThrowsTheDocumentedException() {
        final double[] in = closes(100);
        final double[] out = new double[100];

        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(-1, 50, in, 10, out), "negative startIdx -> IndexOutOfBounds");
        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(0, -1, in, 10, out), "negative endIdx -> IndexOutOfBounds");
        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(50, 10, in, 10, out), "endIdx < startIdx -> IndexOutOfBounds");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 50, in, 0, out), "period below range -> IllegalArgument");
        // The cast is required, not incidental: `null` alone is ambiguous between
        // the double[] and float[] overloads. Real callers pass a typed array.
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 50, (double[]) null, 10, out),
            "null input -> IllegalArgument");

        // Two outputs sharing one array has no correct answer (issue #108).
        final double[] shared = new double[100];
        final double[] third = new double[100];
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.bbands(0, 50, in, 20, 2.0, 2.0, MAType.SMA, shared, shared, third),
            "aliased output arrays -> IllegalArgument");
    }

    /* ------------------------------------------- array-argument checks (#172 C2) */

    /*
     * The four misuses in issue #172's C2 table. Each one used to be an
     * ArrayIndexOutOfBoundsException (or a JVM helpful-NPE) raised from deep
     * inside the algorithm, after the output buffer was already partly written
     * and with no OutRange to say how far the call had got. C cannot do better —
     * it is handed bare pointers and has no sizes — but Java arrays carry their
     * length.
     *
     * The bound is the one the Rust backend asserts and the cross-language
     * harness verifies: an input must reach endIdx, and an output must hold the
     * values actually PRODUCED — endIdx - max(startIdx, lookback) + 1, which for
     * a range starting below the lookback is shorter than the range. The exact
     * boundary is pinned in bothSidesOfTheOutputBound() below; without that pair
     * every assertion here would still pass against a bound that was merely
     * "some number", which is the vacuity this file's whole method is against.
     */

    /** Requesting more than the input holds names the input, not a bar index. */
    static void undersizedInputIsRejected() {
        final double[] in = closes(200);
        final double[] out = new double[501];

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 500, in, 10, out),
            "endIdx past the input end -> IllegalArgument",
            "SMA: inReal has length 200, needs 501");
    }

    /** Two input series of different lengths: the short one is named. */
    static void mismatchedInputLengthsAreRejected() {
        final double[] longer = closes(200);
        final double[] shorter = closes(50);
        final double[] out = new double[200];

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.add(0, 199, longer, shorter, out),
            "mismatched input lengths -> IllegalArgument",
            "ADD", "inReal1", "50", "200");
        // Same call with the legs the right way round is the control: nothing
        // about ADD's shape makes it throw.
        check(Core.DEFAULT.add(0, 49, longer, shorter, out).count() == 50,
              "ADD over the range both legs cover succeeds");
    }

    /** An undersized output names the output and both sizes. */
    static void undersizedOutputIsRejected() {
        final double[] in = closes(200);
        final double[] out = new double[3];

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, in, 10, out),
            "undersized output -> IllegalArgument",
            "SMA: outReal has length 3, needs 191");
    }

    /**
     * A null array is named where it was passed, not where it was first read.
     * The casts are required, not incidental: {@code null} alone is ambiguous
     * between the double[] and float[] overloads.
     */
    static void nullArraysAreNamed() {
        final double[] in = closes(200);
        final double[] out = new double[200];

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, (double[]) null, 10, out),
            "null input names it", "SMA", "inReal");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, in, 10, (double[]) null),
            "null output names it", "SMA", "outReal");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, (float[]) null, 10, out),
            "null float input names it", "SMA", "inReal");
        // An argument that does not exist is a bug however little of it would
        // have been read: the null check outlives the lookback short-circuit
        // that switches the LENGTH check off.
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 9, in, 30, (double[]) null),
            "null output on a range that produces nothing is still rejected",
            "SMA", "outReal");
    }

    /**
     * The exact boundary, from both sides. This is what makes every other length
     * assertion in this section mean something: an emitter that required
     * {@code endIdx - startIdx + 1} instead of the produced count would still
     * reject all the calls above, and would fail here.
     */
    static void bothSidesOfTheOutputBound() {
        double[] in = closes(200);
        int lookback = Core.DEFAULT.smaLookback(10);
        int produced = 199 - lookback + 1;

        check(produced == 191, "the produced count really is 191 (got " + produced + ")");
        check(produced < 200, "the produced count is shorter than the requested range");

        OutRange r = Core.DEFAULT.sma(0, 199, in, 10, new double[produced]);
        check(r.count() == produced, "an exactly-sized output is accepted and filled");

        final double[] oneShort = new double[produced - 1];
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, in, 10, oneShort),
            "one element short of the produced count -> IllegalArgument",
            "outReal", String.valueOf(produced - 1), String.valueOf(produced));
    }

    /**
     * The complaint C2 actually makes: not that the call fails, but that it
     * fails halfway through, having already scribbled on the caller's buffer.
     */
    static void aRejectedCallWritesNothing() {
        final double SENTINEL = -3e37;
        double[] in = closes(200);
        double[] out = new double[3];
        Arrays.fill(out, SENTINEL);

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, in, 10, out), "undersized output throws");

        boolean untouched = true;
        for (double v : out) {
            if (v != SENTINEL) {
                untouched = false;
            }
        }
        check(untouched, "a rejected call left the output buffer untouched");
        // Non-vacuity: the same buffer IS writable by a call that is accepted, so
        // the assertion above is about the rejection and not about the sentinel.
        Core.DEFAULT.sma(0, 2, in, 1, out);
        check(out[0] != SENTINEL, "the sentinel is overwritten by a call that runs");
    }

    /**
     * The length check does not pre-empt the index and parameter rules. Every
     * case here is BOTH a bad argument and an undersized buffer, and the buffer
     * is the last thing the specification looks at, so it must not be the
     * diagnosis.
     */
    static void theLengthCheckDoesNotPreEmpt() {
        final double[] in = closes(200);
        final double[] tiny = new double[3];

        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(50, 10, in, 10, tiny),
            "endIdx < startIdx still -> IndexOutOfBounds", "endIdx");
        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(-1, 199, in, 10, tiny),
            "negative startIdx still -> IndexOutOfBounds", "startIdx");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, in, 0, tiny),
            "out-of-range period still -> the parameter message", "bad parameter");
        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(0, Core.INDEX_MAX + 1, in, 10, tiny),
            "endIdx above INDEX_MAX still -> IndexOutOfBounds", "endIdx");
        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(Core.INDEX_MAX + 5, Core.INDEX_MAX + 9, in, 10, tiny),
            "startIdx above INDEX_MAX still -> IndexOutOfBounds", "startIdx");
    }

    /**
     * A valid range shorter than the lookback produces nothing, so the output
     * owes no length beyond not being empty: an empty array is an absent one,
     * whatever the call would have written.
     */
    static void aRangeThatProducesNothingChecksNoLength() {
        double[] in = closes(10);

        check(Core.DEFAULT.smaLookback(30) > 9, "the 30-period lookback exceeds this range");
        OutRange r = Core.DEFAULT.sma(0, 9, in, 30, new double[1]);
        check(r.count() == 0, "a one-element output is fine when nothing is produced");
        // Not checkCode: its seen-code set is a reach floor these probes must not satisfy.
        check(codeOf(() -> Core.DEFAULT.sma(0, 9, in, 30, new double[0])) == RetCode.BAD_PARAM,
            "an empty output is absent, even when nothing is produced");
        check(codeOf(() -> Core.DEFAULT.sma(0, 9, in, 30, null)) == RetCode.BAD_PARAM,
            "and so is a null one");
    }

    /**
     * The INPUT bound survives the short-range escape that switches the output
     * bound off: an {@code endIdx} past the end of the supplied series is a caller
     * bug in every range, including one that produces no values.
     *
     * <p>C answers this call with {@code TA_SUCCESS} and a zero count — but only
     * because it has no array size to check against, and an empty {@link OutRange}
     * reads as "not enough data yet" rather than "your endIdx is past the end of
     * your own array". This is the one bound where Java checks more than C and
     * Rust; it is a diagnostic, not a safety net.
     *
     * <p>These three functions are here for a reason: APO, PPO and PVO used to run
     * their fast MA — whose lookback is smaller than their own — over the whole
     * requested range before discovering the range was too short, reading the
     * caller's input to build a result the empty slow MA then discarded. They now
     * return before touching anything, and {@code NoPhantomIoTest} pins that for
     * every core. This test pins the wrapper's half of it.
     */
    static void anEndIdxPastTheInputIsRejectedEvenProducingNothing() {
        final double[] in = closes(24);
        final double[] wide = closes(25);
        final double[] vol = new double[24];
        java.util.Arrays.fill(vol, 1000.0);
        final double[] volWide = new double[25];
        java.util.Arrays.fill(volWide, 1000.0);

        check(Core.DEFAULT.apoLookback(12, 26, MAType.EMA) > 24,
              "APO's lookback really does exceed this range (so nothing is produced)");

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.apo(0, 24, in, 12, 26, MAType.EMA, new double[0]),
            "APO: endIdx past the input, producing nothing", "APO", "inReal", "24", "25");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.ppo(0, 24, in, 12, 26, MAType.EMA, new double[0]),
            "PPO likewise", "PPO", "inReal", "24", "25");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.pvo(0, 24, vol, 12, 26, MAType.EMA, new double[0]),
            "PVO likewise", "PVO", "inVolume", "24", "25");

        // The controls. An input that DOES reach endIdx is an empty success again,
        // so the input bound is what rejected the calls above.
        check(Core.DEFAULT.apo(0, 24, wide, 12, 26, MAType.EMA, new double[1]).count() == 0,
              "APO with an input reaching endIdx is an empty success");
        check(Core.DEFAULT.pvo(0, 24, volWide, 12, 26, MAType.EMA, new double[1]).count() == 0,
              "PVO likewise");
        check(Core.DEFAULT.sma(0, 24, wide, 26, new double[1]).count() == 0,
              "and a function that reads nothing is unaffected");
    }

    /** Every output is checked on its own, and named on its own. */
    static void eachOutputIsCheckedSeparately() {
        final double[] in = closes(200);
        int produced = 199 - Core.DEFAULT.macdLookback(12, 26, 9) + 1;
        check(produced > 0, "MACD produces values over this range");

        final double[] big1 = new double[200];
        final double[] big2 = new double[200];
        final double[] small = new double[produced - 1];

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.macd(0, 199, in, 12, 26, 9, small, big1, big2),
            "short first output is named", "outMACD", String.valueOf(produced));
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.macd(0, 199, in, 12, 26, 9, big1, small, big2),
            "short second output is named", "outMACDSignal", String.valueOf(produced));
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.macd(0, 199, in, 12, 26, 9, big1, big2, small),
            "short third output is named", "outMACDHist", String.valueOf(produced));
        check(Core.DEFAULT.macd(0, 199, in, 12, 26, 9, big1, big2,
                                new double[produced]).count() == produced,
              "three exactly-sized outputs are accepted");
    }

    /** The {@code int[]} outputs the candlestick patterns write are checked too. */
    static void integerOutputsAreChecked() {
        final double[] o = closes(200);
        final double[] h = closes(200);
        final double[] l = closes(200);
        final double[] c = closes(200);

        // Both sizes, not just the one allocated: the int[] and float[] overloads of
        // requireLength are two-line delegates, and forwarding a WRONG required count
        // is the only mutation of this guard the double[] assertions cannot see.
        int produced = 199 - Core.DEFAULT.cdldojiLookback() + 1;
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.cdldoji(0, 199, o, h, l, c, new int[3]),
            "short int[] output -> IllegalArgument",
            "CDLDOJI", "outInteger", "3", String.valueOf(produced));
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.cdldoji(0, 199, o, h, l, c, (int[]) null),
            "null int[] output -> IllegalArgument", "outInteger");
    }

    /** The float overload carries the identical checks, on its own array type. */
    static void floatOverloadIsCheckedToo() {
        double[] in = closes(200);
        final float[] inF = new float[200];
        for (int i = 0; i < in.length; i++) {
            inF[i] = (float) in[i];
        }
        final double[] tiny = new double[3];

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, inF, 10, tiny),
            "float overload: undersized output", "SMA", "outReal", "191");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 500, inF, 10, new double[501]),
            "float overload: endIdx past the input end", "SMA", "inReal", "200", "501");
        check(Core.DEFAULT.sma(0, 199, inF, 10, new double[191]).count() == 191,
              "float overload accepts an exactly-sized output");
    }

    /**
     * A leg the algorithm never indexes is checked like any other (#260). Four
     * candlestick patterns declare an OHLC input they do not read — CDL3OUTSIDE's
     * high and low among them — and Rust, Java and C# used to exempt exactly
     * those while C's NULL checks covered them, so the identical call was
     * {@code TA_BAD_PARAM} in C and a success here. A declared input must be
     * supplied; that rule now needs no exception list.
     *
     * <p>Both spellings of "not supplied", since the exemption dropped both: an
     * empty array (rB5, naming the two lengths) and a null one (rB4). The control
     * is the leg next to it, which IS read and was never exempt.
     */
    static void anUnreadLegIsCheckedLikeAnyOther() {
        final double[] real = closes(200);
        final double[] empty = new double[0];
        final int[] out = new int[200];

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.cdl3outside(0, 199, real, empty, empty, real, out),
            "an empty high leg the body never reads", "inHigh", "0", "200");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.cdl3outside(0, 199, real, real, (double[]) null, real, out),
            "a null low leg the body never reads", "inLow", "null");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.cdlhikkake(0, 199, empty, real, real, real, out),
            "CDLHIKKAKE's open leg, the other shape of the same exemption",
            "inOpen", "0", "200");

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.cdl3outside(0, 199, empty, real, real, real, out),
            "the open leg, which IS read, is still checked", "inOpen", "0", "200");
        // Non-vacuity: every leg supplied and sized is the success these reject.
        check(Core.DEFAULT.cdl3outside(0, 199, real, real, real, real, out).count() > 0,
              "CDL3OUTSIDE runs when every declared leg is supplied");
    }

    /**
     * The metadata path reaches the same guard: {@link io.github.talib.metadata.Dispatch}
     * calls the public wrappers, so an undersized buffer handed to a ParamHolder
     * fails the same way rather than crashing inside the algorithm.
     */
    static void theMetadataPathIsGuardedToo() {
        double[] in = closes(200);
        io.github.talib.metadata.ParamHolder h =
            io.github.talib.metadata.Functions.byName("SMA").newCall(Core.DEFAULT);
        h.setInput(0, in).setOptInput(0, 10).setOutput(0, new double[3]);

        checkThrows(IllegalArgumentException.class,
            () -> h.call(0, 199), "ParamHolder.call is guarded too", "SMA", "outReal");

        // Control: the same holder with a big enough output runs.
        h.setOutput(0, new double[200]);
        check(h.call(0, 199).count() == 191, "the same call with a sized output succeeds");
    }

    /**
     * The public surface exposes no unguarded tier. Pinned by reflection over the
     * shipped Core rather than by a string assertion on generator output.
     */
    static void noUnguardedTierOnThePublicSurface() {
        int leaked = 0;
        for (java.lang.reflect.Method m : Core.class.getMethods()) {
            if (m.getName().endsWith("Unguarded") || m.getName().endsWith("UnguardedInternal")) {
                leaked++;
            }
        }
        check(leaked == 0, "no Unguarded method survives on the public Core surface");
        // Non-vacuity: the reflection actually sees the surface it is asserting over.
        int sma = 0;
        for (java.lang.reflect.Method m : Core.class.getMethods()) {
            if (m.getName().equals("sma")) {
                sma++;
            }
        }
        check(sma >= 2, "reflection sees the sma overloads it is filtering over");
    }

    /** The float overload adopts the identical shape (C's TA_S_* parity). */
    static void floatOverloadHasTheSameShape() {
        double[] in = closes(100);
        float[] inF = new float[100];
        for (int i = 0; i < in.length; i++) {
            inF[i] = (float) in[i];
        }
        double[] outD = new double[100];
        double[] outF = new double[100];

        OutRange rd = Core.DEFAULT.sma(0, in.length - 1, in, 10, outD);
        OutRange rf = Core.DEFAULT.sma(0, inF.length - 1, inF, 10, outF);

        check(rd.equals(rf), "float overload reports the same OutRange");
        check(rf.count() > 0, "float overload produced values");
    }

    /** OutRange is a value type: equality by components, usable as a key. */
    static void outRangeValueSemantics() {
        check(new OutRange(3, 7).equals(new OutRange(3, 7)), "OutRange equals by value");
        check(!new OutRange(3, 7).equals(new OutRange(3, 8)), "OutRange distinguishes count");
        check(new OutRange(3, 7).hashCode() == new OutRange(3, 7).hashCode(),
              "OutRange hashCode agrees with equals");
        check(OutRange.EMPTY.isEmpty() && OutRange.EMPTY.count() == 0, "OutRange.EMPTY");
        check(new OutRange(3, 7).toString().contains("begIdx"), "OutRange toString names components");
    }

    /**
     * Every failure carries the code C would have returned, and the mapping back
     * is TOTAL and LOSSLESS.
     *
     * <p>Total: every exception the public API raises implements
     * {@link TALibFailure}, including the two conditions C cannot detect (an
     * absent argument, a buffer too short) and the raw JVM types those used to
     * be. Anything not covered leaves a caller with a thrown object it cannot
     * classify, which is the state this replaced.
     *
     * <p>Lossless: no two codes share one thrown representation. That is the
     * half the exception TYPES cannot carry —
     * {@link IndexOutOfBoundsException} serves both out-of-range index codes and
     * {@link IllegalStateException} serves both library-side ones — so a check
     * on the type alone would pass with the two arms of {@code failure()}
     * swapped.
     */
    static void padLinesTheOutputUpWithTheInput() {
        // Every range that fits, and every one that does not, on both overloads.
        final int len = 6;
        for (int beg = -1; beg <= len + 1; beg++) {
            for (int count = -1; count <= len + 1; count++) {
                final OutRange r = new OutRange(beg, count);
                final double[] d = {1, 2, 3, 4, 5, 6};
                final int[] n = {1, 2, 3, 4, 5, 6};
                double[] wantD = d.clone();
                int[] wantN = n.clone();
                if (beg < 0 || count < 0 || beg + count > len) {
                    checkCode(RetCode.BAD_PARAM, () -> r.pad(d, Double.NaN), "pad double[] refuses " + r);
                    checkCode(RetCode.BAD_PARAM, () -> r.pad(n, 0), "pad int[] refuses " + r);
                } else {
                    for (int i = 0; i < len; i++) {
                        boolean inRange = i >= beg && i < beg + count;
                        wantD[i] = inRange ? i - beg + 1 : Double.NaN;
                        wantN[i] = inRange ? i - beg + 1 : 0;
                    }
                    r.pad(d, Double.NaN);
                    r.pad(n, 0);
                }
                check(java.util.Arrays.equals(d, wantD), "pad double[] " + r);
                check(java.util.Arrays.equals(n, wantN), "pad int[] " + r);
            }
        }
        checkCode(RetCode.BAD_PARAM, () -> new OutRange(Integer.MAX_VALUE, 1).pad(new double[1], 0.0),
            "pad: a range whose end overflows an int");
        checkCode(RetCode.BAD_PARAM, () -> OutRange.EMPTY.pad((double[]) null, 0.0), "pad: null double[]");
        checkCode(RetCode.BAD_PARAM, () -> OutRange.EMPTY.pad((int[]) null, 0), "pad: null int[]");

        // On real calls: two lookbacks share one index.
        double[] in = {11, 12, 13, 14, 15, 16};
        double[] fast = new double[len], slow = new double[len];
        Core.DEFAULT.sma(0, len - 1, in, 2, fast).pad(fast, Double.NaN);
        Core.DEFAULT.sma(0, len - 1, in, 4, slow).pad(slow, Double.NaN);
        check(Double.isNaN(fast[0]) && fast[1] == 11.5 && fast[5] == 15.5, "pad: SMA(2)");
        check(Double.isNaN(slow[2]) && slow[3] == 12.5 && slow[5] == 14.5, "pad: SMA(4)");
    }

    /** Each padded bar against a call for that bar alone, which needs no padding. */
    static void padPutsRealOutputsOnTheirBars() {
        final int n = 40;
        double[] open = new double[n], high = new double[n], low = new double[n], close = new double[n];
        for (int i = 0; i < n; i++) {
            close[i] = 100.0 + (i * 37) % 23;
            open[i] = i % 3 == 0 ? close[i] : close[i] - 2.0;
            high[i] = close[i] + 3.0;
            low[i] = close[i] - 3.0;
        }
        // The whole series, a range inside it, and one that ends before the lookback.
        for (int[] range : new int[][] {{0, n - 1}, {25, 33}, {0, 3}}) {
            int start = range[0], end = range[1];
            double[][] out = new double[3][n];
            OutRange r = Core.DEFAULT.bbands(start, end, close, 20, 2.0, 2.0, MAType.SMA, out[0], out[1], out[2]);
            for (double[] band : out) {
                r.pad(band, Double.NaN);
            }
            int[] doji = new int[n];
            Core.DEFAULT.cdldoji(start, end, open, high, low, close, doji).pad(doji, -1);
            boolean hit = false, miss = false, none = false;
            for (int bar = 0; bar < n; bar++) {
                String where = " " + start + ".." + end + ", bar " + bar;
                boolean asked = bar >= start && bar <= end;
                double[][] one = new double[3][1];
                boolean hasValue = asked && !Core.DEFAULT.bbands(bar, bar, close, 20, 2.0, 2.0, MAType.SMA,
                    one[0], one[1], one[2]).isEmpty();
                for (int k = 0; k < 3; k++) {
                    check(hasValue ? Math.abs(out[k][bar] - one[k][0]) < 1e-9 : Double.isNaN(out[k][bar]),
                          "pad: BBANDS output " + k + where);
                }
                int[] single = {-1};
                if (asked) {
                    Core.DEFAULT.cdldoji(bar, bar, open, high, low, close, single);
                }
                check(doji[bar] == single[0], "pad: CDLDOJI" + where);
                hit |= doji[bar] == 100;
                miss |= doji[bar] == 0;
                none |= doji[bar] == -1;
            }
            check(end < n - 1 || (hit && miss && none), "pad: CDLDOJI has a hit, a miss and a padded bar");
        }
        // An output sized to a range that starts late has no room for the bars before it.
        double[] tight = new double[9];
        OutRange late = Core.DEFAULT.sma(25, 33, close, 5, tight);
        checkCode(RetCode.BAD_PARAM, () -> late.pad(tight, Double.NaN), "pad: an output sized to a late range");
    }

    static void everyFailureCarriesItsCode() {
        final double[] in = closes(200);
        final double[] out = new double[200];

        // Lossless, the pair the type cannot separate.
        checkCode(RetCode.OUT_OF_RANGE_START_INDEX,
            () -> Core.DEFAULT.sma(-1, 50, in, 10, out), "negative startIdx carries OutOfRangeStartIndex");
        checkCode(RetCode.OUT_OF_RANGE_END_INDEX,
            () -> Core.DEFAULT.sma(50, 10, in, 10, out), "endIdx < startIdx carries OutOfRangeEndIndex");

        // The rest of the batch tier's vocabulary.
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.sma(0, 50, in, 0, out), "an out-of-range period carries BAD_PARAM");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.macd(0, 199, in, 12, 26, 9, out, out, new double[200]),
            "two outputs sharing one array carries BAD_PARAM");

        // The two conditions C has no code for. They report the code C answers
        // for an absent argument it CAN detect, so the mapping stays total.
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.sma(0, 199, (double[]) null, 10, out), "a null input carries BAD_PARAM");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.sma(0, 199, in, 10, new double[3]), "a short output carries BAD_PARAM");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.ma(0, 199, in, 10, null, out), "a null enum carries BAD_PARAM");

        // Streaming's one recoverable condition, which is why it has a code.
        checkCode(RetCode.INSUFFICIENT_HISTORY,
            () -> Core.DEFAULT.smaOpen(Arrays.copyOf(in, Core.DEFAULT.smaLookback(30)), 30),
            "a short history carries InsufficientHistory");

        // ...and the REST of the streaming tier, which is a separate reject
        // ladder from the batch one. Totality is a property of every failure the
        // library raises, not of the tier someone happened to convert first.
        checkCode(RetCode.INSUFFICIENT_HISTORY,
            () -> Core.DEFAULT.smaOpen(new double[0], 30),
            "an empty history carries InsufficientHistory");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.smaOpen(in, 0),
            "an out-of-range period on a stream open carries BAD_PARAM");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.bbandsOpenAndFill(in, 20, 2.0, 2.0, MAType.SMA, out, out, new double[200]),
            "aliased OpenAndFill outputs carry BadParam");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.smaOpenAndFill(in, 30, in),
            "an OpenAndFill output placed on its input carries BAD_PARAM");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.mamaOpenAndFill(in, 0.5, 0.05, null, new double[in.length]),
            "an OpenAndFill without its first output carries BAD_PARAM");

        // ...and it is still an InsufficientHistoryException, so an existing
        // catch keeps working. Its message carries the counts, like a short array's.
        checkThrows(InsufficientHistoryException.class,
            () -> Core.DEFAULT.smaOpen(Arrays.copyOf(in, Core.DEFAULT.smaLookback(30)), 30),
            "a short history is still typed", "SMA open: history has length 29, needs 30");
        // The dispatch tier converts the code on its own frame.
        final int maLb = Core.DEFAULT.maLookback(10, MAType.EMA);
        checkThrows(InsufficientHistoryException.class,
            () -> Core.DEFAULT.maOpenAndFill(Arrays.copyOf(in, maLb), 10, MAType.EMA, new double[200]),
            "a short MA fill history names its counts",
            "MA openAndFill: history has length " + maLb + ", needs " + (maLb + 1));

        // The numbers the cross-language harness compares. Hardcoded, because
        // asking the enum for its own value would prove nothing.
        check(RetCode.SUCCESS.asCInt() == 0, "Success is 0");
        check(RetCode.BAD_PARAM.asCInt() == 2, "BadParam is 2");
        check(RetCode.ALLOC_ERR.asCInt() == 3, "AllocErr is 3");
        check(RetCode.OUT_OF_RANGE_START_INDEX.asCInt() == 12, "OutOfRangeStartIndex is 12");
        check(RetCode.OUT_OF_RANGE_END_INDEX.asCInt() == 13, "OutOfRangeEndIndex is 13");
        check(RetCode.INSUFFICIENT_HISTORY.asCInt() == 17, "InsufficientHistory is 17");
        check(RetCode.INTERNAL_ERROR.asCInt() == 5000, "InternalError is 5000");

        // Non-vacuity: the cases above have to REACH every code the batch and
        // streaming tiers can produce, or a member could stop being emitted
        // anywhere and nothing here would move. AllocErr and InternalError are
        // the two exceptions -- one is unreachable in Java (#178) and the other
        // needs a corrupted CIRCBUF size -- so they are named rather than
        // silently excluded.
        Set<RetCode> expected = EnumSet.of(
            RetCode.OUT_OF_RANGE_START_INDEX, RetCode.OUT_OF_RANGE_END_INDEX,
            RetCode.BAD_PARAM, RetCode.INSUFFICIENT_HISTORY);
        check(seenCodes.equals(expected),
              "the probes reached exactly " + expected + " (got " + seenCodes + ")");
    }

    private static final Set<RetCode> seenCodes = EnumSet.noneOf(RetCode.class);

    /** The call must throw, the throw must carry a code, and it must be this one. */
    private static void checkCode(RetCode expected, Runnable body, String what) {
        checks++;
        try {
            body.run();
            failures++;
            System.out.println("  FAIL: " + what + " (no exception thrown)");
        } catch (RuntimeException e) {
            if (!(e instanceof TALibFailure)) {
                failures++;
                System.out.println("  FAIL: " + what + " (" + e.getClass().getName()
                    + " carries no RetCode)");
                return;
            }
            RetCode got = ((TALibFailure) e).retCode();
            if (got != expected) {
                failures++;
                System.out.println("  FAIL: " + what + " (carried " + got + ")");
                return;
            }
            seenCodes.add(got);
        }
    }

    /**
     * The index rules are evaluated BEFORE the presence check: the
     * specification lists rB1 and rB2 ahead of rB4. Every case here is BOTH faults
     * at once; only the order decides which is reported.
     */
    static void anIndexFaultOutranksAnAbsentArgument() {
        final double[] in = closes(200);
        final double[] out = new double[200];

        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(-1, 50, (double[]) null, 10, out),
            "a negative startIdx outranks a null input", "startIdx");
        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(50, 10, in, 10, (double[]) null),
            "endIdx < startIdx outranks a null output", "endIdx");
        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.sma(0, Core.INDEX_MAX + 1, (double[]) null, 10, out),
            "an endIdx above INDEX_MAX outranks a null input", "endIdx");

        // The control, and what makes the three above about ORDER rather than
        // about the null check having been deleted: with the indices valid, the
        // null IS the diagnosis.
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, (double[]) null, 10, out),
            "a valid range still reports the null", "SMA", "inReal");
    }

    /**
     * A bad optional parameter outranks an absent or undersized buffer: the
     * specification lists rB3 ahead of rB4 and rB5.
     *
     * <p>The parameter rule is the one every backend can express, so putting it
     * first is what makes a multi-fault call report the same condition in all
     * four. The buffer rules are not: a Rust slice and a C# span cannot be
     * absent, and C has no sizes to check.
     */
    static void aBadParameterOutranksAnAbsentBuffer() {
        final double[] in = closes(200);
        final double[] out = new double[200];

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, (double[]) null, 0, out),
            "a bad period outranks a null input", "bad parameter");
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, in, 0, (double[]) null),
            "a bad period outranks a null output", "bad parameter");

        // The control: with the period valid, the buffer IS the diagnosis. Without
        // it the two above would pass against a wrapper that had simply stopped
        // checking buffers.
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.sma(0, 199, (double[]) null, 10, out),
            "a valid period still reports the null", "SMA", "inReal");
    }

    /**
     * A null enum parameter is rejected as a parameter outside its domain,
     * naming the function and the parameter. Left to itself it reaches the
     * {@code switch} inside the function's own {@code _Lookback} and surfaces as
     * a bare {@link NullPointerException} naming neither. Java is the only
     * backend where this is expressible at all.
     */
    static void aNullEnumIsNamed() {
        final double[] in = closes(200);
        final double[] out = new double[200];

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.ma(0, 199, in, 10, null, out),
            "a null enum names the function and the parameter", "MA", "optInMAType");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.ma(0, 199, in, 10, null, out),
            "a null enum carries BAD_PARAM");
        // ...and neither outranks the index rules.
        checkThrows(IndexOutOfBoundsException.class,
            () -> Core.DEFAULT.ma(-1, 199, in, 10, null, out),
            "a negative startIdx outranks a null enum", "startIdx");
    }

    /**
     * rL2 and rL3 for a null enum: the lookback answers -1, as rB3 rejects the
     * batch call. STOCH adds MA's lookback, so it must check its own enums: a -1
     * from MA alone would come back as a positive sum.
     */
    static void aNullEnumLookbackIsMinusOne() {
        check(Core.DEFAULT.maLookback(2, null) == -1, "maLookback(2, null) == -1");
        check(Core.DEFAULT.maLookback(1, null) == -1, "maLookback(1, null) == -1");
        check(Core.DEFAULT.stochLookback(5, 3, null, 3, MAType.SMA) == -1,
              "stochLookback with a null slow-K MA type == -1");
        check(Core.DEFAULT.maDisplayShift(2, null, 0) == Integer.MIN_VALUE,
              "maDisplayShift(2, null, 0) == Integer.MIN_VALUE");
    }

    /**
     * An output is absent when it is null or empty,
     * and the call is refused before any length is looked at: on a range that
     * produces nothing, and on a history too short to open. One element is
     * enough for both controls, which is what tells this from the length rule.
     */
    static void anEmptyOutputIsAnAbsentOne() {
        final double[] in = closes(252);
        final int period = 253;
        check(Core.DEFAULT.accbandsLookback(period) > 251,
            "the probe needs a lookback past the range, or it proves nothing");

        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.accbands(0, 251, in, in, in, period,
                new double[0], new double[0], new double[0]),
            "empty outputs on a range that produces nothing");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.accbands(0, 251, in, in, in, period,
                new double[1], new double[0], new double[1]),
            "one empty output among three");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.accbands(0, 251, in, in, in, period, new double[1], null, new double[1]),
            "one null output among three");
        OutRange r = Core.DEFAULT.accbands(0, 251, in, in, in, period,
            new double[1], new double[1], new double[1]);
        check(r.count() == 0, "one element each is enough when nothing is produced");

        final int[] noInts = new int[0];
        final int stEnd = Core.DEFAULT.supertrendLookback(10, 3.0) - 1;
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.supertrend(0, stEnd, in, in, in, 10, 3.0, new double[1], noInts),
            "an empty integer output");

        final int mamaEnd = Core.DEFAULT.mamaLookback(0.5, 0.05) - 1;
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.mama(0, mamaEnd, in, 0.5, 0.05, new double[1], new double[0]),
            "an empty outFAMA");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.mama(0, mamaEnd, in, 0.5, 0.05, new double[1], null),
            "a null outFAMA");
        check(Core.DEFAULT.mama(0, mamaEnd, in, 0.5, 0.05, new double[1], new double[1]).count() == 0,
            "one element each is enough for MAMA too");

        final double[] history = Arrays.copyOf(in, Core.DEFAULT.accbandsLookback(20));
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.accbandsOpenAndFill(history, history, history, 20,
                new double[0], new double[0], new double[0]),
            "openAndFill: empty outputs on a history too short to open");
        checkCode(RetCode.INSUFFICIENT_HISTORY,
            () -> Core.DEFAULT.accbandsOpenAndFill(history, history, history, 20,
                new double[1], new double[1], new double[1]),
            "openAndFill: one element each reaches the history check");
        final double[] mamaHistory = Arrays.copyOf(in, mamaEnd + 1);
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.mamaOpenAndFill(mamaHistory, 0.5, 0.05, new double[1], new double[0]),
            "openAndFill: an empty outFAMA");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.mamaOpenAndFill(mamaHistory, 0.5, 0.05, new double[1], null),
            "openAndFill: a null outFAMA");
        checkCode(RetCode.INSUFFICIENT_HISTORY,
            () -> Core.DEFAULT.mamaOpenAndFill(mamaHistory, 0.5, 0.05, new double[1], new double[1]),
            "openAndFill: one element each reaches MAMA's history check");

        // A REAL alias of two outputs is still rejected.
        double[] shared = new double[252];
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.accbands(0, 251, in, in, in, 20,
                shared, shared, new double[252]),
            "two outputs that are one array are still rejected", "ACCBANDS");
    }

    /**
     * Rule rS4 is rB4 plus the handle, over the same argument shapes, so the
     * streaming openers are driven from here rather than from a suite of their
     * own — as C's own rS4 block rides along inside its batch-argument test.
     *
     * <p>Java expresses fewer of the shapes than C does: the handle is the
     * RETURN value and the range out-parameters live on it, so what is left is
     * the declared inputs and, for {@code openAndFill}, the outputs. Until #268
     * none of them was checked — {@code inReal.length} was read straight off a
     * null array and a null output faulted inside the fill loop, both with a raw
     * JVM exception naming neither the function nor the argument.
     */
    static void streamingOpenersCheckTheirArguments() {
        final double[] in = closes(252);
        final double[] out = new double[252];
        final double[] out2 = new double[252];
        final int[] outI = new int[252];
        final double[] periods = new double[252];
        Arrays.fill(periods, 5.0);

        // rB4's shapes, through the openers.
        streamRejects(() -> Core.DEFAULT.smaOpen(null, 30),
            "smaOpen(inReal=null)", "SMA open", "inReal");
        streamRejects(() -> Core.DEFAULT.smaOpenAndFill(null, 30, out),
            "smaOpenAndFill(inReal=null)", "SMA openAndFill", "inReal");
        streamRejects(() -> Core.DEFAULT.smaOpenAndFill(in, 30, null),
            "smaOpenAndFill(outReal=null)", "SMA openAndFill", "outReal");
        // A candlestick leg the body never indexes is still a declared input (#260).
        streamRejects(() -> Core.DEFAULT.cdl3outsideOpen(in, null, in, in),
            "cdl3outsideOpen(inHigh=null)", "CDL3OUTSIDE open", "inHigh");
        streamRejects(() -> Core.DEFAULT.cdl3outsideOpenAndFill(in, in, null, in, outI),
            "cdl3outsideOpenAndFill(inLow=null)", "CDL3OUTSIDE openAndFill", "inLow");
        streamRejects(() -> Core.DEFAULT.cdldojiOpen(in, in, in, null),
            "cdldojiOpen(inClose=null)", "CDLDOJI open", "inClose");
        // Multi-input, multi-output.
        streamRejects(() -> Core.DEFAULT.stochOpen(in, in, null, 5, 3, MAType.SMA, 3, MAType.SMA),
            "stochOpen(inClose=null)", "STOCH open", "inClose");
        streamRejects(() -> Core.DEFAULT.stochOpenAndFill(in, in, in, 5, 3, MAType.SMA, 3,
                MAType.SMA, out, null),
            "stochOpenAndFill(outSlowD=null)", "STOCH openAndFill", "outSlowD");
        // The two hand-rolled tiers: the dispatch and the period bank.
        streamRejects(() -> Core.DEFAULT.maOpen(null, 30, MAType.EMA),
            "maOpen(inReal=null)", "MA open", "inReal");
        streamRejects(() -> Core.DEFAULT.mavpOpen(in, null, 2, 30, MAType.SMA),
            "mavpOpen(inPeriods=null)", "MAVP open", "inPeriods");
        streamRejects(() -> Core.DEFAULT.mavpOpenAndFill(in, periods, 2, 30, MAType.SMA, null),
            "mavpOpenAndFill(outReal=null)", "MAVP openAndFill", "outReal");
        streamRejects(() -> Core.DEFAULT.mamaOpenAndFill(in, 0.5, 0.05, out, null),
            "mamaOpenAndFill(outFAMA=null)", "MAMA openAndFill", "outFAMA");

        // Rule rS3 ahead of the buffer rules, and the one shape that can tell
        // `openFillCount`'s raise from the flooring it replaced: with a rejected
        // parameter AND an absent output, flooring the `-1` lookback to 0 let
        // the output be reported (rS4), where the fault is the parameter.
        streamRejects(() -> Core.DEFAULT.smaOpenAndFill(in, 0, null),
            "a bad parameter outranks an absent output", "SMA openAndFill", "bad parameter");
        s5Reject++;

        // Controls: the same calls with every argument supplied still open.
        streamAccepts(() -> Core.DEFAULT.smaOpen(in, 30), "smaOpen");
        streamAccepts(() -> Core.DEFAULT.smaOpenAndFill(in, 30, out), "smaOpenAndFill");
        streamAccepts(() -> Core.DEFAULT.cdl3outsideOpen(in, in, in, in), "cdl3outsideOpen");
        streamAccepts(() -> Core.DEFAULT.stochOpenAndFill(in, in, in, 5, 3, MAType.SMA, 3,
                MAType.SMA, out, out2), "stochOpenAndFill");
        streamAccepts(() -> Core.DEFAULT.mamaOpenAndFill(in, 0.5, 0.05, out, out2),
            "mamaOpenAndFill");
    }

    /**
     * An empty history is rule rS7, a history too short to open, and is answered
     * where any short history is: after every argument check
     * (https://ta-lib.org/spec/streaming/#rs7). A null HISTORY is the one
     * argument checked ahead of the history's length, since a length is not
     * readable from an array that is not there.
     */
    static void anEmptyHistoryIsAShortHistory() {
        final double[] empty = new double[0];
        final double[] out = new double[252];

        checkThrows(InsufficientHistoryException.class,
            () -> Core.DEFAULT.smaOpen(empty, 30),
            "an empty history is a short history", "SMA open");
        emptyReject++;
        checkThrows(InsufficientHistoryException.class,
            () -> Core.DEFAULT.smaOpenAndFill(empty, 30, out),
            "an empty history is a short history on the fill too", "SMA openAndFill");
        emptyReject++;
        checkThrows(InsufficientHistoryException.class,
            () -> Core.DEFAULT.cdldojiOpen(empty, empty, empty, empty),
            "a candlestick reaches it through four legs", "CDLDOJI open");
        emptyReject++;
        checkThrows(InsufficientHistoryException.class,
            () -> Core.DEFAULT.maOpen(empty, 30, MAType.EMA),
            "the dispatch tier answers it too", "MA open");
        emptyReject++;
        checkThrows(InsufficientHistoryException.class,
            () -> Core.DEFAULT.mavpOpen(empty, empty, 2, 30, MAType.SMA),
            "the period bank answers it too", "MAVP open");
        emptyReject++;
        check(codeOf(() -> Core.DEFAULT.smaOpen(empty, 30)) == RetCode.INSUFFICIENT_HISTORY,
            "an empty history carries InsufficientHistory");
        emptyReject++;

        // Every argument check outranks it, as it outranks any short history.
        check(codeOf(() -> Core.DEFAULT.smaOpenAndFill(empty, 30, null)) == RetCode.BAD_PARAM,
            "a null output outranks an empty history");
        check(codeOf(() -> Core.DEFAULT.smaOpen(empty, 0)) == RetCode.BAD_PARAM,
            "a bad parameter outranks an empty history");
        check(codeOf(() -> Core.DEFAULT.cdldojiOpen(empty, null, empty, empty)) == RetCode.BAD_PARAM,
            "a null leg outranks an empty history");
        check(codeOf(() -> Core.DEFAULT.smaOpenAndFill(new double[1], 30, null)) == RetCode.BAD_PARAM,
            "a null output outranks a one-bar history");

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.smaOpen(null, 30),
            "a null history is an absent argument, not an empty one",
            "SMA open", "inReal");
    }

    /** The code an opener's rejection carries, or null if it did not reject. */
    private static RetCode codeOf(Runnable body) {
        try {
            body.run();
            return null;
        } catch (RuntimeException e) {
            return (e instanceof TALibFailure) ? ((TALibFailure) e).retCode() : null;
        }
    }

    private static void streamRejects(Runnable body, String what, String... needles) {
        s4Reject++;
        checkThrows(IllegalArgumentException.class, body, what, needles);
        check(codeOf(body) == RetCode.BAD_PARAM, what + ": the rejection carries BAD_PARAM");
    }

    private static void streamAccepts(Runnable body, String what) {
        s4Accept++;
        checks++;
        try {
            body.run();
        } catch (RuntimeException e) {
            failures++;
            System.out.println("  FAIL: " + what + " was rejected (" + e + ")");
        }
    }


    /**
     * Rule rS5, from both sides. The bound is {@code historyLen - lookback} — the
     * count the fill actually writes, not the width of the history — so an
     * exactly-sized output has to be ACCEPTED and one element shorter REJECTED.
     * Only the pair pins the arithmetic: a bound of {@code historyLen} would
     * reject the first, and no bound at all would accept the second.
     *
     * <p>Until #268's follow-up an undersized output faulted inside the fill
     * with an {@link ArrayIndexOutOfBoundsException}, the buffer already partly
     * written and no {@link OutRange} to say how far it got.
     */
    static void theFillOutputBoundFromBothSides() {
        final double[] in = closes(252);
        final int lookback = Core.DEFAULT.smaLookback(30);
        final int produced = in.length - lookback;

        check(lookback == 29, "the probe needs a lookback it can be one short of");
        check(produced < in.length, "the produced count is shorter than the history");

        double[] exact = new double[produced];
        Core.SmaStream h = Core.DEFAULT.smaOpenAndFill(in, 30, exact);
        check(h.outRange().begIdx() == lookback, "the fill starts at the lookback");
        check(h.outRange().count() == produced, "the fill wrote exactly the bound");

        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.smaOpenAndFill(in, 30, new double[produced - 1]),
            "one element short of the produced count -> IllegalArgument",
            "SMA openAndFill", "outReal", String.valueOf(produced - 1), String.valueOf(produced));
        s5Reject++;

        // A rejected fill writes nothing — the check is ahead of the numerics,
        // not a report from inside them.
        final double[] shortOut = new double[produced - 1];
        Arrays.fill(shortOut, -3e37);
        try {
            Core.DEFAULT.smaOpenAndFill(in, 30, shortOut);
            check(false, "expected the undersized fill to be rejected");
        } catch (IllegalArgumentException expected) {
            boolean untouched = true;
            for (double v : shortOut) {
                if (v != -3e37) { untouched = false; }
            }
            check(untouched, "a rejected fill leaves the output as it found it");
        }

        // An oversized output is legal and bit-identical: the bound is a
        // minimum, which is what says the exact case above was not luck.
        double[] roomy = new double[in.length];
        Core.DEFAULT.smaOpenAndFill(in, 30, roomy);
        boolean same = true;
        for (int i = 0; i < produced; i++) {
            if (Double.doubleToRawLongBits(exact[i]) != Double.doubleToRawLongBits(roomy[i])) {
                same = false;
            }
        }
        check(same, "the exactly-sized fill is bit-identical to the roomy one");
    }

    /**
     * The same bound on the tiers that hand-roll their own fill — the dispatch
     * tier (including its identity arm, whose lookback is 0), the period bank,
     * and a composed multi-output, whose sub-calls fill scratch of
     * their own rather than the caller's arrays. Each output is bounded separately.
     */
    static void theFillOutputBoundHoldsOnEveryTier() {
        final double[] in = closes(252);
        final double[] periods = new double[252];
        Arrays.fill(periods, 5.0);

        for (int[] arm : new int[][] { {30, 0}, {1, 0} }) {
            final int period = arm[0];
            final int lb = Core.DEFAULT.maLookback(period, MAType.EMA);
            final int produced = in.length - lb;
            Core.DEFAULT.maOpenAndFill(in, period, MAType.EMA, new double[produced]);
            checkThrows(IllegalArgumentException.class,
                () -> Core.DEFAULT.maOpenAndFill(in, period, MAType.EMA, new double[produced - 1]),
                "MA one short of the bound", "MA openAndFill", "outReal");
            s5Reject++;
        }

        final int mavpLb = Core.DEFAULT.mavpLookback(2, 30, MAType.SMA);
        final int mavpProduced = in.length - mavpLb;
        Core.DEFAULT.mavpOpenAndFill(in, periods, 2, 30, MAType.SMA, new double[mavpProduced]);
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.mavpOpenAndFill(in, periods, 2, 30, MAType.SMA,
                new double[mavpProduced - 1]),
            "MAVP one short of the bound", "MAVP openAndFill", "outReal");
        s5Reject++;

        final int bbLb = Core.DEFAULT.bbandsLookback(20, 2.0, 2.0, MAType.SMA);
        final int bbProduced = in.length - bbLb;
        Core.DEFAULT.bbandsOpenAndFill(in, 20, 2.0, 2.0, MAType.SMA,
            new double[bbProduced], new double[bbProduced], new double[bbProduced]);
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.bbandsOpenAndFill(in, 20, 2.0, 2.0, MAType.SMA,
                new double[bbProduced], new double[bbProduced], new double[bbProduced - 1]),
            "each output is bounded separately", "BBANDS openAndFill", "outRealLowerBand");
        s5Reject++;

        // A history too short to produce anything is still rS7 for any output
        // that is there: the bound floors at zero rather than going negative.
        checkThrows(InsufficientHistoryException.class,
            () -> Core.DEFAULT.smaOpenAndFill(Arrays.copyOf(in, 29), 30, new double[1]),
            "a short history reaches the warm-up check, not the capacity one");
        checkCode(RetCode.BAD_PARAM,
            () -> Core.DEFAULT.smaOpenAndFill(Arrays.copyOf(in, 29), 30, new double[0]),
            "an empty output is absent, short history or not");

        // A null enum is a parameter outside its domain, named — it reaches the
        // lookback call the bound is derived from.
        // Rule rS3, not rS5 — a null enum with a full-length output. It belongs
        // here because the enum check has to precede the lookback call the rS5
        // bound is derived from, but it is not one of rS5's cases and is not
        // counted as one.
        checkThrows(IllegalArgumentException.class,
            () -> Core.DEFAULT.maOpenAndFill(in, 30, null, new double[in.length]),
            "a null enum at the opener is named", "MA openAndFill", "optInMAType");
    }

    public static void main(String[] args) {
        maxWithKnownOutputs();
        begIdxEqualsLookback();
        cmoLeavesTheTailUntouched();
        shortRangeIsAnEmptySuccessNotAnException();
        misuseThrowsTheDocumentedException();
        undersizedInputIsRejected();
        mismatchedInputLengthsAreRejected();
        undersizedOutputIsRejected();
        nullArraysAreNamed();
        bothSidesOfTheOutputBound();
        aRejectedCallWritesNothing();
        theLengthCheckDoesNotPreEmpt();
        aRangeThatProducesNothingChecksNoLength();
        anEndIdxPastTheInputIsRejectedEvenProducingNothing();
        eachOutputIsCheckedSeparately();
        integerOutputsAreChecked();
        floatOverloadIsCheckedToo();
        anUnreadLegIsCheckedLikeAnyOther();
        theMetadataPathIsGuardedToo();
        noUnguardedTierOnThePublicSurface();
        floatOverloadHasTheSameShape();
        outRangeValueSemantics();
        padLinesTheOutputUpWithTheInput();
        padPutsRealOutputsOnTheirBars();
        everyFailureCarriesItsCode();
        anIndexFaultOutranksAnAbsentArgument();
        aBadParameterOutranksAnAbsentBuffer();
        aNullEnumIsNamed();
        aNullEnumLookbackIsMinusOne();
        anEmptyOutputIsAnAbsentOne();
        streamingOpenersCheckTheirArguments();
        anEmptyHistoryIsAShortHistory();
        theFillOutputBoundFromBothSides();
        theFillOutputBoundHoldsOnEveryTier();

        // Literal floors, not derived from the calls above: a count computed
        // from the cases would move with a deleted one and still "pass".
        if (s4Reject < 13 || s4Accept < 5 || emptyReject < 6 || s5Reject < 5) {
            failures++;
            System.out.println("  FAIL: the streaming-opener gate ran fewer checks"
                + " than it was written with");
        }

        if (failures == 0) {
            System.out.println("BatchApiTest: ALL PASS (" + checks + " checks)");
        } else {
            System.out.println("BatchApiTest: " + failures + " of " + checks + " checks FAILED");
            System.exit(1);
        }
    }
}
