/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

/**
 * What an indicator produces. Mirrors C's {@code TA_OutputParameterType}.
 */
public enum OutputType {
    /** A {@code double[]} series. */
    REAL,
    /** An {@code int[]} series (candlestick patterns, index outputs). */
    INTEGER;

    /** The C type code (Real=0, Integer=1). */
    public int code() { return ordinal(); }
}
