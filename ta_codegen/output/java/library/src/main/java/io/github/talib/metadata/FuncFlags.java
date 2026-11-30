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
 * Bit flags on a {@link FuncInfo}. Values match C's {@code TA_FUNC_FLG_*}.
 */
public final class FuncFlags {

   private FuncFlags() { }

   /** Output overlays the price chart. */
   public static final int OVERLAP_STUDY = 0x01000000;

   /** A streaming (one-bar-at-a-time) API exists. */
   public static final int STREAMING = 0x02000000;

   /** Output is over the volume data. */
   public static final int VOLUME_USED = 0x04000000;

   /** Owns an unstable-period id. */
   public static final int UNSTABLE_PERIOD = 0x08000000;

   /** A candlestick pattern function: every integer output is a pattern output. */
   public static final int CANDLESTICK = 0x10000000;

   /** Output depends on where the caller started, so it may never converge across ranges. */
   public static final int PATH_DEPENDENT = 0x20000000;

   /** Some inputs have no finite result, so a successful call can return NaN or +/-Infinity. */
   public static final int NAN_INF_OUTPUT = 0x40000000;

   /** A period of 1 performs no smoothing: the output is a bit-exact copy of the input. */
   public static final int PERIOD1_IDENTITY = 0x00000001;

   /** At least one output carries {@code OutputFlags.DISPLAY_SHIFT}; without it every output's display shift is 0. */
   public static final int DISPLAY_SHIFT = 0x00000002;

   /** The function calls a transcendental math function, so a value may differ slightly between languages, between a stream and a batch call, and between machines. Not set on a function that reaches one only when an MA-type parameter selects MAMA, ALMA or SSF. */
   public static final int USES_TRANSCENDENTAL = 0x00000004;

   /** The function assumes its input is positive. A series that reaches or crosses zero, such as an oscillator or a spread, gets a successful call and an output that may have no meaning: the data is not checked. */
   public static final int POSITIVE_INPUT = 0x00000008;

}
