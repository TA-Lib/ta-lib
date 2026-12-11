// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { CandleSettingType, Core } from '../../runtime/core.ts';
import type { cdlgravestonedoji } from '../batch/cdlgravestonedoji.ts';
import type { cdlgravestonedojiOpen, cdlgravestonedojiOpenAndFill } from '../stream/cdlgravestonedoji.ts';

/** @internal */
export function cdlgravestonedojiLookbackPositional(core: Core = Core.DEFAULT): number {
  const BodyDoji_avgPeriod = core.candleSettings[CandleSettingType.BODY_DOJI].avgPeriod;
  const ShadowVeryShort_avgPeriod = core.candleSettings[CandleSettingType.SHADOW_VERY_SHORT].avgPeriod;
  return (BodyDoji_avgPeriod > ShadowVeryShort_avgPeriod ? BodyDoji_avgPeriod : ShadowVeryShort_avgPeriod);
}

/** @internal */
export function cdlgravestonedojiDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link cdlgravestonedoji}, {@link cdlgravestonedojiLookback},
 * {@link cdlgravestonedojiDisplayShift}, {@link cdlgravestonedojiOpen} and
 * {@link cdlgravestonedojiOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface CdlgravestonedojiOptions {
  /**
   * First bar of the requested range (default 0). The lookback's bars before it are
   * still read. Batch calls only.
   */
  startIdx?: number | undefined;
  /**
   * Last bar of the requested range, inclusive (default the last bar of the first
   * input). Batch calls only.
   */
  endIdx?: number | undefined;
  /**
   * Unstable periods and candle settings to compute with; `Core.DEFAULT` when
   * omitted.
   */
  core?: Core | undefined;
  /**
   * Buffer for `values`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input.
   */
  outInteger?: Int32Array<ArrayBuffer> | undefined;
}

/** @internal */
export function cdlgravestonedojiOptionsOf(funcName: string, options: CdlgravestonedojiOptions | undefined): CdlgravestonedojiOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outInteger') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outInteger');
    }
  }
  return options;
}

/**
 * What {@link cdlgravestonedoji} returns, and {@link cdlgravestonedojiOpenAndFill}
 * with its stream.
 */
export interface CdlgravestonedojiResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * +100 on a detected gravestone doji, 0 otherwise. Never negative; the positive
   * sign is not a directional signal (evaluate relative to the trend). `values[k]`
   * is the value at input bar `begIdx + k`.
   */
  values: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cdlgravestonedoji} consumes before its first
 * value: the index of the first bar with a value when the whole series is
 * requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdlgravestonedojiOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlgravestonedojiLookback(options?: CdlgravestonedojiOptions): number {
  const o = cdlgravestonedojiOptionsOf('CDLGRAVESTONEDOJI lookback', options);
  return cdlgravestonedojiLookbackPositional(coreOf('CDLGRAVESTONEDOJI lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cdlgravestonedoji}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdlgravestonedojiOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlgravestonedojiDisplayShift(outputIdx: number, options?: CdlgravestonedojiOptions): number {
  const o = cdlgravestonedojiOptionsOf('CDLGRAVESTONEDOJI displayShift', options);
  return cdlgravestonedojiDisplayShiftPositional(outputIdx, coreOf('CDLGRAVESTONEDOJI displayShift', o.core));
}
