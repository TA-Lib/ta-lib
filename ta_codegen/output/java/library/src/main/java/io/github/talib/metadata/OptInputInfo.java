/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

/**
 * One optional parameter of an indicator, with its domain.
 *
 * @param type         which {@link OptInputDomain} record {@code domain} is
 * @param paramName    the parameter's name, e.g. {@code optInTimePeriod}
 * @param flags        display hints (see {@link OptInputFlags})
 * @param displayName  a human-readable label, e.g. {@code Time Period}
 * @param hint         per-parameter help text ({@code ""} when none)
 * @param defaultValue the value {@code Integer.MIN_VALUE} (or the real-default
 *                     sentinel) selects
 * @param domain       the values the parameter accepts
 */
public record OptInputInfo(
       OptInputType type,
       String paramName,
       int flags,
       String displayName,
       String hint,
       double defaultValue,
       OptInputDomain domain) {
}
