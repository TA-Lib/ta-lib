// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { CandleSettingType, Core } from '../../runtime/core.ts';
import type { cdlrisefall3methods } from '../batch/cdlrisefall3methods.ts';
import type { cdlrisefall3methodsOpen, cdlrisefall3methodsOpenAndFill } from '../stream/cdlrisefall3methods.ts';

/** @internal */
export function cdlrisefall3methodsLookbackPositional(core: Core = Core.DEFAULT): number {
  const BodyLong_avgPeriod = core.candleSettings[CandleSettingType.BODY_LONG].avgPeriod;
  const BodyShort_avgPeriod = core.candleSettings[CandleSettingType.BODY_SHORT].avgPeriod;
  return (BodyShort_avgPeriod > BodyLong_avgPeriod ? BodyShort_avgPeriod : BodyLong_avgPeriod) + 4;
}

/** @internal */
export function cdlrisefall3methodsDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link cdlrisefall3methods}, {@link cdlrisefall3methodsLookback},
 * {@link cdlrisefall3methodsDisplayShift}, {@link cdlrisefall3methodsOpen} and
 * {@link cdlrisefall3methodsOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface Cdlrisefall3methodsOptions {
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
export function cdlrisefall3methodsOptionsOf(funcName: string, options: Cdlrisefall3methodsOptions | undefined): Cdlrisefall3methodsOptions {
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
 * What {@link cdlrisefall3methods} returns, and
 * {@link cdlrisefall3methodsOpenAndFill} with its stream.
 */
export interface Cdlrisefall3methodsResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * +100 when candle 1 is white (rising/bullish continuation), -100 when candle 1 is
   * black (falling/bearish continuation), 0 otherwise. Sign = 100 * color of candle 1.
   * `values[k]` is the value at input bar `begIdx + k`.
   */
  values: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cdlrisefall3methods} consumes before its
 * first value: the index of the first bar with a value when the whole series is
 * requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link Cdlrisefall3methodsOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlrisefall3methodsLookback(options?: Cdlrisefall3methodsOptions): number {
  const o = cdlrisefall3methodsOptionsOf('CDLRISEFALL3METHODS lookback', options);
  return cdlrisefall3methodsLookbackPositional(coreOf('CDLRISEFALL3METHODS lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cdlrisefall3methods}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link Cdlrisefall3methodsOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlrisefall3methodsDisplayShift(outputIdx: number, options?: Cdlrisefall3methodsOptions): number {
  const o = cdlrisefall3methodsOptionsOf('CDLRISEFALL3METHODS displayShift', options);
  return cdlrisefall3methodsDisplayShiftPositional(outputIdx, coreOf('CDLRISEFALL3METHODS displayShift', o.core));
}
