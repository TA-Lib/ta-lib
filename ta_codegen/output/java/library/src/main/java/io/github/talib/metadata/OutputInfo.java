/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

/**
 * One output of an indicator.
 *
 * @param type      whether the series is real or integer
 * @param paramName the parameter's name, e.g. {@code outReal}
 * @param flags     drawing/semantic hints (see {@link OutputFlags})
 */
public record OutputInfo(OutputType type, String paramName, int flags) {
}
