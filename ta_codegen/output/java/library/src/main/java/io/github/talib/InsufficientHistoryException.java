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
 * Thrown by a streaming {@code xxxOpen}/{@code xxxOpenAndFill} when the
 * supplied history holds fewer than {@code xxxLookback(...) + 1} bars, an
 * empty one included — the one routine, data-dependent open failure a
 * streaming caller may want to catch separately (accumulate more bars and
 * retry). An out-of-range parameter, a null argument or aliased output arrays
 * throw {@link TALibArgumentException}; a history longer than
 * {@link Core#INDEX_MAX} + 1 bars throws {@link TALibIndexException}.
 *
 * <p>Still an {@link IllegalArgumentException} by inheritance, so an existing
 * {@code catch} keeps working, and it reports
 * {@link RetCode#INSUFFICIENT_HISTORY} through {@link TALibFailure#retCode()}.
 */
public final class InsufficientHistoryException extends TALibArgumentException {
    private static final long serialVersionUID = 1L;

    public InsufficientHistoryException(String message) {
        super(message, RetCode.INSUFFICIENT_HISTORY);
    }
}
