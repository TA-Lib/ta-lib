/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

/**
 * The domain of an optional parameter. Mirrors C's
 * {@code TA_OptInputParameterType} and names which {@link OptInputDomain}
 * record {@link OptInputInfo#domain()} is.
 */
public enum OptInputType {
    /** A {@code double} within {@code [min, max]}. */
    REAL_RANGE,
    /** A {@code double} from a fixed set (unused by the shipped functions). */
    REAL_LIST,
    /** An {@code int} within {@code [min, max]}. */
    INTEGER_RANGE,
    /** An {@code int} from the enumerated {@link OptInputDomain.IntegerList}. */
    INTEGER_LIST;

    /** The C type code (RealRange=0, RealList=1, IntegerRange=2, IntegerList=3). */
    public int code() { return ordinal(); }
}
