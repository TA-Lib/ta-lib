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
 * The signs an input's bars may hold for the result to mean something, in {@link InputInfo#signs()}. Values match C's {@code TA_IN_POSITIVE}, {@code TA_IN_NEGATIVE} and {@code TA_IN_ZERO}, the same bits as {@link OutputFlags#POSITIVE}, {@link OutputFlags#NEGATIVE} and {@link OutputFlags#ZERO}.
 * <p>A sign is admitted only where a bar of it gives the formula's true value, not a guarded placeholder; an input admitting every sign sets all three. On a {@link InputType#PRICE} input they speak for the open, high, low and close; volume is never negative. Declaration only: the data is not checked, and a bar outside them gets a successful call and a value that may have no meaning.
 */
public final class InputSigns {

   private InputSigns() { }

   /** Positive values are admitted. */
   public static final int POSITIVE = 0x00000100;

   /** Negative values are admitted. */
   public static final int NEGATIVE = 0x00000200;

   /** Zero is admitted. */
   public static final int ZERO = 0x00000400;

}
