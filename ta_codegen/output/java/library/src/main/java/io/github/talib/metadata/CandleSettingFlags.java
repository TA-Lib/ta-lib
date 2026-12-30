/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

/**
 * The candle settings a function reads, {@link FuncInfo#candleSettings()}. Values match C's {@code TA_CANDLE_FLG_*}: the bit of a setting is {@code 1 <<} the ordinal of its {@link io.github.talib.CandleSettingType}.
 */
public final class CandleSettingFlags {

   private CandleSettingFlags() { }

   /** The function reads {@link io.github.talib.CandleSettingType#BODY_LONG}. */
   public static final int BODY_LONG = 0x00000001;

   /** The function reads {@link io.github.talib.CandleSettingType#BODY_VERY_LONG}. */
   public static final int BODY_VERY_LONG = 0x00000002;

   /** The function reads {@link io.github.talib.CandleSettingType#BODY_SHORT}. */
   public static final int BODY_SHORT = 0x00000004;

   /** The function reads {@link io.github.talib.CandleSettingType#BODY_DOJI}. */
   public static final int BODY_DOJI = 0x00000008;

   /** The function reads {@link io.github.talib.CandleSettingType#SHADOW_LONG}. */
   public static final int SHADOW_LONG = 0x00000010;

   /** The function reads {@link io.github.talib.CandleSettingType#SHADOW_VERY_LONG}. */
   public static final int SHADOW_VERY_LONG = 0x00000020;

   /** The function reads {@link io.github.talib.CandleSettingType#SHADOW_SHORT}. */
   public static final int SHADOW_SHORT = 0x00000040;

   /** The function reads {@link io.github.talib.CandleSettingType#SHADOW_VERY_SHORT}. */
   public static final int SHADOW_VERY_SHORT = 0x00000080;

   /** The function reads {@link io.github.talib.CandleSettingType#NEAR}. */
   public static final int NEAR = 0x00000100;

   /** The function reads {@link io.github.talib.CandleSettingType#FAR}. */
   public static final int FAR = 0x00000200;

   /** The function reads {@link io.github.talib.CandleSettingType#EQUAL}. */
   public static final int EQUAL = 0x00000400;

}
