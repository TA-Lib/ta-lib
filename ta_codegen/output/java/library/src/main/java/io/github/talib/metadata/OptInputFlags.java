/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

/**
 * Display hints for an optional parameter. Values match C's {@code TA_OPTIN_*}.
 */
public final class OptInputFlags {

   private OptInputFlags() { }

   /** Expressed as a percentage. */
   public static final int IS_PERCENT = 0x00100000;

   /** Expressed in degrees. */
   public static final int IS_DEGREE = 0x00200000;

   /** Expressed in currency. */
   public static final int IS_CURRENCY = 0x00400000;

   /** Advanced: hide from a basic UI. */
   public static final int ADVANCED = 0x01000000;

}
