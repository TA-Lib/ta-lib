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
 * {@code startIdx} or {@code endIdx} is outside {@code [0, }{@link
 * Core#INDEX_MAX}{@code ]}, or {@code endIdx} precedes {@code startIdx}.
 *
 * <p>An {@link IndexOutOfBoundsException}, which is what the API documents and
 * what a caller catches; {@link #retCode()} distinguishes
 * {@link RetCode#OUT_OF_RANGE_START_INDEX} from {@link RetCode#OUT_OF_RANGE_END_INDEX},
 * which the type alone cannot.
 */
public final class TALibIndexException extends IndexOutOfBoundsException implements TALibFailure {
   private static final long serialVersionUID = 1L;

   private final RetCode retCode;

   TALibIndexException(String message, RetCode retCode) {
      super(message);
      this.retCode = retCode;
   }

   @Override
   public RetCode retCode() {
      return retCode;
   }
}
