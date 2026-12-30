/* TA-LIB Copyright (c) 1999-2027, Mario Fortier
 * SPDX-License-Identifier: BSD-3-Clause
 */

/* GENERATED FILE — do not edit. Produced by ta_codegen
 * (generator/src/backends/java_metadata.rs) from ta_codegen/input/.
 * MF,CC
 */

package io.github.talib.metadata;

import io.github.talib.Core;
import io.github.talib.FuncUnstId;
import io.github.talib.RetCode;
import io.github.talib.TALibArgumentException;
import java.util.List;
import java.util.Optional;

/**
 * Everything the library knows about one indicator's guarded,
 * double-precision batch form.
 *
 * @param name          the canonical upper-case name, e.g. {@code SMA}
 * @param group         the functional group, e.g. {@code Overlap Studies}
 * @param hint          a one-line description ({@code ""} when none)
 * @param flags         see {@link FuncFlags}
 * @param inputs        inputs in call order
 * @param optInputs     optional parameters in call order
 * @param outputs       outputs in call order
 */
public record FuncInfo(
       String name,
       String group,
       String hint,
       int flags,
       List<InputInfo> inputs,
       List<OptInputInfo> optInputs,
       List<OutputInfo> outputs) {

    /** Whether every bit in {@code mask} is set (see {@link FuncFlags}). */
    public boolean hasFlags(int mask) {
       return (flags & mask) == mask;
    }

    /**
     * Metadata no flag can carry, such as an output's reference levels, as one
     * JSON object. The same bytes as C's {@code TA_GetFuncAttributes}. Ignore a
     * key you do not know: a release may add one
     * (<a href="https://ta-lib.org/spec/abstract/#attributes">keys</a>).
     *
     * @return the attributes of the function this record names; {@code "{}"}
     *         when it has none or names no function
     */
    public String attributes() {
       return Functions.attributesOf(name);
    }

    /**
     * The candle settings this function reads (see {@link CandleSettingFlags}):
     * {@link io.github.talib.CoreBuilder#candleSetting} on any other changes
     * neither its lookback nor its output.
     *
     * @return the bits; 0 when the function reads none, as some {@code CDL*}
     *         functions do, or this record names no function
     */
    public int candleSettings() {
       return Functions.candleSettingsOf(name);
    }

    /**
     * The id that sets this function's unstable period through
     * {@link io.github.talib.CoreBuilder#unstablePeriod}.
     *
     * @return the id; empty when the function has no unstable period or this
     *         record names no function
     */
    public Optional<FuncUnstId> unstableId() {
       return Optional.ofNullable(Functions.unstableIdOf(name));
    }

    /**
     * Begins a call to this function with arguments bound at run time,
     * against {@link Core#DEFAULT}. See {@link ParamHolder}.
     */
    public ParamHolder newCall() {
       return newCall(Core.DEFAULT);
    }

    /**
     * Begins a call to this function with arguments bound at run time,
     * against a specific {@link Core}. See {@link ParamHolder}.
     *
     * @throws TALibArgumentException carrying {@link RetCode#BAD_PARAM} if
     *         {@code core} is null
     */
    public ParamHolder newCall(Core core) {
       if (core == null) {
          throw new TALibArgumentException(name + ": core is null", RetCode.BAD_PARAM);
       }
       return new ParamHolder(this, core);
    }
}
