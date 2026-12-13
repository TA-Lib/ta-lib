/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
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
