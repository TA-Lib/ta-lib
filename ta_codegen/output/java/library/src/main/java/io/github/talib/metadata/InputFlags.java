/* TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

/**
 * An input's flag word, {@link InputInfo#flags()}: the OHLCV components a {@link InputType#PRICE} input consumes ({@code PRICE_*}), and the signs any input's bars may hold for the result to mean something ({@link #POSITIVE}, {@link #NEGATIVE}, {@link #ZERO}). Values match C's {@code TA_IN_*}. Every input sets at least one sign, so test single bits, never compare the word whole.
 * <p>A sign is admitted only where a bar of it gives the formula's true value, not a guarded placeholder; an input admitting every sign sets all three. On a {@link InputType#PRICE} input they speak for the open, high, low and close; volume is never negative. Declaration only: the data is not checked, and a bar outside them gets a successful call and a value that may have no meaning.
 */
public final class InputFlags {

   private InputFlags() { }

   /** Open. */
   public static final int PRICE_OPEN = 0x00000001;

   /** High. */
   public static final int PRICE_HIGH = 0x00000002;

   /** Low. */
   public static final int PRICE_LOW = 0x00000004;

   /** Close. */
   public static final int PRICE_CLOSE = 0x00000008;

   /** Volume. */
   public static final int PRICE_VOLUME = 0x00000010;

   /** Open interest. */
   public static final int PRICE_OPENINTEREST = 0x00000020;

   /** Positive values are admitted. */
   public static final int POSITIVE = 0x00000100;

   /** Negative values are admitted. */
   public static final int NEGATIVE = 0x00000200;

   /** Zero is admitted. */
   public static final int ZERO = 0x00000400;

}
