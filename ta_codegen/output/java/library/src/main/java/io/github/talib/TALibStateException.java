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
 * The library failed for a reason that is not the caller's argument: an
 * invariant it owns was broken.
 *
 * <p>An {@link IllegalStateException}, which is what the API documents and what
 * a caller catches. {@link #retCode()} is {@link RetCode#INTERNAL_ERROR};
 * {@link RetCode#ALLOC_ERR} is C parity and never raised. Not expected in normal
 * use.
 */
public final class TALibStateException extends IllegalStateException implements TALibFailure {
   private static final long serialVersionUID = 1L;

   private final RetCode retCode;

   TALibStateException(String message, RetCode retCode) {
      super(message);
      this.retCode = retCode;
   }

   @Override
   public RetCode retCode() {
      return retCode;
   }
}
