/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  121005 MF     First Version
 */

package io.github.talib;

/**
 * The condition a call reported, mirroring C's {@code TA_RetCode}.
 *
 * <p>The public API raises rather than returning one, so this is reached
 * through a caught failure: every exception the library throws implements
 * {@link TALibFailure}, whose {@link TALibFailure#retCode()} answers the member
 * below. The numbers are C's, and are what the cross-language harness compares —
 * Java's ordinals are not, which is why {@link #asCInt()} exists.
 */
public enum RetCode
{
    /** The call completed; the reported range says how much was written. */
    SUCCESS(0),
    /** The catch-all rejection ({@code TA_BAD_PARAM}). */
    BAD_PARAM(2),
    /** C parity only: never returned or thrown here. */
    ALLOC_ERR(3),
    /** Abstract API only: the {@code FuncInfo} is not a row of {@code Functions}. */
    INVALID_HANDLE(6),
    /** Abstract API only: a setter was given a value of another kind than its slot. */
    INVALID_PARAM_HOLDER_TYPE(8),
    /** Abstract API only: the call was refused, an input is not bound. */
    INPUT_NOT_ALL_INITIALIZE(10),
    /** Abstract API only: the call was refused, an output is not bound. */
    OUTPUT_NOT_ALL_INITIALIZE(11),
    /** {@code startIdx} outside the addressable index domain. */
    OUT_OF_RANGE_START_INDEX(12),
    /** {@code endIdx} outside the domain, or below {@code startIdx}. */
    OUT_OF_RANGE_END_INDEX(13),
    /**
     * A stream opener was given fewer than {@code lookback + 1} bars — the
     * library's one recoverable condition. Streaming only: a batch range that
     * ends before the lookback is {@link #SUCCESS} with a zero count.
     */
    INSUFFICIENT_HISTORY(17),
    /** An invariant the library owns was violated. */
    INTERNAL_ERROR(5000);

    private final int cValue;

    RetCode(int cValue) {
        this.cValue = cValue;
    }

    /**
     * This code's {@code TA_RetCode} number.
     *
     * <p>Carried on the member rather than derived by a {@code switch}, so a new
     * member cannot reach the wire as whatever a {@code default:} arm said.
     */
    public int asCInt() {
        return cValue;
    }
};
