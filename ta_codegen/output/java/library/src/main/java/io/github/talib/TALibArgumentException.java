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
 * An argument was rejected: an optional parameter outside its documented range,
 * two outputs sharing one array, or an array too short for the values the call
 * would read or write. Also what the {@code io.github.talib.metadata} binder
 * throws for a misuse of its own, carrying {@code BAD_PARAM} or an Abstract API
 * code.
 *
 * <p>An {@link IllegalArgumentException}, which is what the API documents and
 * what a caller catches; the {@link RetCode} says which condition it was.
 */
public class TALibArgumentException extends IllegalArgumentException implements TALibFailure {
   private static final long serialVersionUID = 1L;

   private final RetCode retCode;

   /** Public for the {@code io.github.talib.metadata} package, which throws it too. */
   public TALibArgumentException(String message, RetCode retCode) {
      super(message);
      this.retCode = retCode;
   }

   @Override
   public RetCode retCode() {
      return retCode;
   }
}
