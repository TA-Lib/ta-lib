/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF,CC    Mario Fortier, Claude (Anthropic AI)
 */
package io.github.talib;

/**
 * Implemented by every exception this library raises, so the condition that was
 * reported can be recovered as the {@link RetCode} C would have returned for
 * the same call.
 *
 * <p>The exception <i>types</i> are the ones the API documents — a rejected
 * index is still an {@link IndexOutOfBoundsException}, a bad parameter still an
 * {@link IllegalArgumentException} — because that is what a caller catches.
 * What the types cannot carry is <i>which</i> condition: one
 * {@code IndexOutOfBoundsException} serves both {@link RetCode#OUT_OF_RANGE_START_INDEX}
 * and {@link RetCode#OUT_OF_RANGE_END_INDEX}. This interface is what makes the
 * two separable again, without narrowing the catch types.
 *
 * <p>The mapping is <b>total</b> over the batch and streaming tiers — every
 * failure a call to an indicator raises implements it, including the length and
 * presence checks C cannot make (they report {@link RetCode#BAD_PARAM}, the code
 * C uses for an argument it can detect) — and <b>lossless</b>: distinct codes
 * never share one thrown representation.
 *
 * <p>The {@code io.github.talib.metadata} binder reports through it too.
 * Outside it, deliberately: {@link CoreBuilder}, which is not an indicator call.
 */
public interface TALibFailure {

   /** The condition reported, as the code C would have returned. */
   RetCode retCode();
}
