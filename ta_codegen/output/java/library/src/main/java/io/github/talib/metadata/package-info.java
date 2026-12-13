/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

/**
 * Runtime introspection: what the library's functions are, what they take,
 * and how to call one whose name is not known until run time.
 *
 * <p>The Java face of the C library's {@code ta_abstract} interface, and
 * generated from the same definitions as the indicators themselves, so a
 * row here cannot describe a method that does not exist.
 *
 * <p>{@link io.github.talib.metadata.Functions#all()} enumerates every function;
 * {@link io.github.talib.metadata.Functions#byName(java.lang.String)} looks one up.
 * Each {@link io.github.talib.metadata.FuncInfo} carries its group, its flags and its
 * input/optional-input/output descriptors, and mints a
 * {@link io.github.talib.metadata.ParamHolder} to bind arguments into:
 *
 * <pre>{@code
 * FuncInfo rsi = Functions.byName("RSI");
 * double[] out = new double[close.length];
 * OutRange r = rsi.newCall()
 *     .setInput(0, close)
 *     .setOptInput(0, 14)
 *     .setOutput(0, out)
 *     .call(0, close.length - 1);
 * }</pre>
 *
 * <p>Binding is checked, not reflective: the dispatch onto the typed method
 * is a generated {@code switch}, so the library stays AOT- and
 * jlink-friendly and a signature change is a compile error rather than a
 * run-time one. The typed API on {@link io.github.talib.Core} remains the
 * faster and safer choice whenever the function is known at compile time.
 */
package io.github.talib.metadata;

