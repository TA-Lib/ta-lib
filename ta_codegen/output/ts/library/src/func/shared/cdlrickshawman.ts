// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { CandleSettingType, Core } from '../../runtime/core.ts';
import type { cdlrickshawman } from '../batch/cdlrickshawman.ts';
import type { cdlrickshawmanOpen, cdlrickshawmanOpenAndFill } from '../stream/cdlrickshawman.ts';

/** @internal */
export function cdlrickshawmanLookbackPositional(core: Core = Core.DEFAULT): number {
  const BodyDoji_avgPeriod = core.candleSettings[CandleSettingType.BODY_DOJI].avgPeriod;
  const Near_avgPeriod = core.candleSettings[CandleSettingType.NEAR].avgPeriod;
  const ShadowLong_avgPeriod = core.candleSettings[CandleSettingType.SHADOW_LONG].avgPeriod;
  return ((BodyDoji_avgPeriod > ShadowLong_avgPeriod ? BodyDoji_avgPeriod : ShadowLong_avgPeriod) > Near_avgPeriod ? (BodyDoji_avgPeriod > ShadowLong_avgPeriod ? BodyDoji_avgPeriod : ShadowLong_avgPeriod) : Near_avgPeriod);
}

/** @internal */
export function cdlrickshawmanDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link cdlrickshawman}, {@link cdlrickshawmanLookback},
 * {@link cdlrickshawmanDisplayShift}, {@link cdlrickshawmanOpen} and
 * {@link cdlrickshawmanOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface CdlrickshawmanOptions {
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
export function cdlrickshawmanOptionsOf(funcName: string, options: CdlrickshawmanOptions | undefined): CdlrickshawmanOptions {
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
 * What {@link cdlrickshawman} returns, and {@link cdlrickshawmanOpenAndFill} with
 * its stream.
 */
export interface CdlrickshawmanResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * +100 when the pattern is present, 0 otherwise. Never -100; the positive value
   * does not imply bullish, it signals uncertainty. `values[k]` is the value at
   * input bar `begIdx + k`.
   */
  values: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cdlrickshawman} consumes before its first
 * value: the index of the first bar with a value when the whole series is
 * requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdlrickshawmanOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlrickshawmanLookback(options?: CdlrickshawmanOptions): number {
  const o = cdlrickshawmanOptionsOf('CDLRICKSHAWMAN lookback', options);
  return cdlrickshawmanLookbackPositional(coreOf('CDLRICKSHAWMAN lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cdlrickshawman}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdlrickshawmanOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlrickshawmanDisplayShift(outputIdx: number, options?: CdlrickshawmanOptions): number {
  const o = cdlrickshawmanOptionsOf('CDLRICKSHAWMAN displayShift', options);
  return cdlrickshawmanDisplayShiftPositional(outputIdx, coreOf('CDLRICKSHAWMAN displayShift', o.core));
}
