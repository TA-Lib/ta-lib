/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

/**
 * What an indicator consumes. Mirrors C's {@code TA_InputParameterType}.
 */
public enum InputType {
    /** A bundle of OHLCV components; see {@link InputInfo#flags()}. */
    PRICE,
    /** A single {@code double[]} series. */
    REAL,
    /** A single {@code int[]} series. */
    INTEGER;

    /** The C type code (Price=0, Real=1, Integer=2). */
    public int code() { return ordinal(); }
}
