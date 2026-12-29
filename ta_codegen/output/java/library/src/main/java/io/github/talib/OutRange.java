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
 *  072626 MF,CC  First Version — replaces the MInteger out-param pair.
 *  122826 MF,CC  pad: one value per input bar (#649).
 */

package io.github.talib;

import java.util.Arrays;

/**
 * The range of an indicator's output: where the first computed value lands in
 * the caller's input coordinates, and how many values were written.
 *
 * <p>Every batch method returns one of these instead of filling a pair of
 * mutable out-params. The output array holds the values compactly — element
 * {@code i} of the output corresponds to input bar {@code begIdx + i}, for
 * {@code i} in {@code [0, count)}. Nothing outside that range is written, and
 * nothing is padded unless you call {@link #pad(double[], double) pad}.
 *
 * <p><b>{@code count == 0} is a success, not a failure.</b> A valid range
 * that ends before the indicator's lookback simply produces no values — exactly
 * matching the C library's {@code TA_SUCCESS} with {@code outNBElement == 0}.
 * It is never signalled by an exception.
 *
 * <p>The component names are deliberately {@code begIdx}/{@code count} rather
 * than something more Java-ish: they match the C and Rust surfaces and the
 * cross-language verification harness, so the same concept greps the same way
 * in every backend.
 *
 * @param begIdx index, in the input array's coordinates, of the first computed
 *               value; {@code 0} when {@code count} is {@code 0}
 * @param count  number of values written to the output array(s)
 */
public record OutRange(int begIdx, int count) {

    /** An empty result — a successful call that produced no values. */
    public static final OutRange EMPTY = new OutRange(0, 0);

    /** Whether this range holds no values (a successful but empty result). */
    public boolean isEmpty() {
        return count == 0;
    }

    /**
     * Moves the values in {@code out} to the bars they belong to and writes
     * {@code fill} everywhere else, so that {@code out[i]} is the value for input
     * bar {@code i}. The values themselves do not change.
     *
     * <p>Use it to put indicators with different lookbacks side by side:
     *
     * <pre>{@code
     * core.sma(0, last, close, 20, fast).pad(fast, Double.NaN);
     * core.sma(0, last, close, 50, slow).pad(slow, Double.NaN);
     * // fast[i] and slow[i] are now both for bar i.
     * }</pre>
     *
     * <p>Call it once per output: a second call would move the values again. Do
     * not pass an output padded with NaN to another function, whose results are
     * undefined for a NaN input.
     *
     * @param out  the output the call wrote; as long as the input is always enough
     * @param fill usually {@link Double#NaN}
     * @throws TALibArgumentException when {@code out} is null or does not reach
     *         the last bar of the range; it is then left as it was
     */
    public void pad(double[] out, double fill) {
        requireRoom(out == null ? -1 : out.length);
        System.arraycopy(out, 0, out, begIdx, count);
        Arrays.fill(out, 0, begIdx, fill);
        Arrays.fill(out, begIdx + count, out.length, fill);
    }

    /**
     * {@link #pad(double[], double)} for an integer output.
     *
     * @param out  the output the call wrote; as long as the input is always enough
     * @param fill usually 0 for a candlestick pattern, where it means "no pattern"
     * @throws TALibArgumentException when {@code out} is null or does not reach
     *         the last bar of the range; it is then left as it was
     */
    public void pad(int[] out, int fill) {
        requireRoom(out == null ? -1 : out.length);
        System.arraycopy(out, 0, out, begIdx, count);
        Arrays.fill(out, 0, begIdx, fill);
        Arrays.fill(out, begIdx + count, out.length, fill);
    }

    /** {@code length < 0} means the array was null. */
    private void requireRoom(int length) {
        if (length < 0) {
            throw new TALibArgumentException("OutRange.pad: out is null", RetCode.BAD_PARAM);
        }
        if (begIdx < 0 || count < 0 || (long) begIdx + count > length) {
            throw new TALibArgumentException("OutRange.pad: out has length " + length
                    + ", cannot hold " + this, RetCode.BAD_PARAM);
        }
    }
}
