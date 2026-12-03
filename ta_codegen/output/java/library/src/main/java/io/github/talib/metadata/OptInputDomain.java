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

import java.util.List;

/**
 * The values an optional parameter accepts. {@link OptInputInfo#type()} names
 * the record, for a {@code switch} on Java 17.
 */
public sealed interface OptInputDomain {

    /**
     * A {@code double} within {@code [min, max]}.
     *
     * @param min                the smallest accepted value
     * @param max                the largest accepted value
     * @param precision          the decimals a UI should show
     * @param suggestedStart     where a parameter sweep starts
     * @param suggestedEnd       where a parameter sweep ends
     * @param suggestedIncrement a parameter sweep's step
     */
    record RealRange(double min, double max, int precision, double suggestedStart,
                     double suggestedEnd, double suggestedIncrement) implements OptInputDomain {
    }

    /**
     * An {@code int} within {@code [min, max]}.
     *
     * @param min                the smallest accepted value
     * @param max                the largest accepted value
     * @param suggestedStart     where a parameter sweep starts
     * @param suggestedEnd       where a parameter sweep ends
     * @param suggestedIncrement a parameter sweep's step
     */
    record IntegerRange(int min, int max, int suggestedStart, int suggestedEnd,
                        int suggestedIncrement) implements OptInputDomain {
    }

    /**
     * An {@code int} from a fixed set, such as a moving-average type.
     *
     * @param values the accepted values, each with its display name
     */
    record IntegerList(List<NamedValue> values) implements OptInputDomain {
    }

    /**
     * A {@code double} from a fixed set.
     *
     * @param values the accepted values, each with its display name
     */
    record RealList(List<NamedRealValue> values) implements OptInputDomain {
    }

    /**
     * One choice of an {@link IntegerList}.
     *
     * @param value the value to bind
     * @param name  its display name, e.g. {@code SMA}
     */
    record NamedValue(int value, String name) {
    }

    /**
     * One choice of a {@link RealList}.
     *
     * @param value the value to bind
     * @param name  its display name
     */
    record NamedRealValue(double value, String name) {
    }
}
