/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

/**
 * One input of an indicator.
 *
 * @param type      what kind of series this is
 * @param paramName the parameter's name, e.g. {@code inReal} or {@code inPriceHLC}
 * @param flags     for {@link InputType#PRICE}, the OHLCV components consumed, and
 *                  for every input, the signs its bars may hold (see {@link InputFlags})
 */
public record InputInfo(InputType type, String paramName, int flags) {
}
