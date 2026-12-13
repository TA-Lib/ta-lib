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
 */

package io.github.talib;

/**
 * The range of an indicator's output: where the first computed value lands in
 * the caller's input coordinates, and how many values were written.
 *
 * <p>Every batch method returns one of these instead of filling a pair of
 * mutable out-params. The output array holds the values compactly — element
 * {@code i} of the output corresponds to input bar {@code begIdx + i}, for
 * {@code i} in {@code [0, count)}. Nothing outside that range is written, and
 * the library never pads with NaN.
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
}
