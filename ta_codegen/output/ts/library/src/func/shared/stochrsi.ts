// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { rsiLookbackPositional } from '../shared/rsi.ts';
import { stochfLookbackPositional } from '../shared/stochf.ts';
import type { stochrsi } from '../batch/stochrsi.ts';
import type { stochrsiOpen, stochrsiOpenAndFill } from '../stream/stochrsi.ts';

/** @internal */
export function stochrsiLookbackPositional(optInTimePeriod: number, optInFastK_Period: number, optInFastD_Period: number, optInFastD_MAType: MAType | typeof Core.INTEGER_DEFAULT, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if ((optInFastK_Period | 0) !== optInFastK_Period) {
    return -1;
  }
  if ((optInFastD_Period | 0) !== optInFastD_Period) {
    return -1;
  }
  if ((optInFastD_MAType | 0) !== optInFastD_MAType) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInFastK_Period === Core.INTEGER_DEFAULT) {
    optInFastK_Period = 5;
  } else if (optInFastK_Period < 1 || optInFastK_Period > 100000) {
    return -1;
  }
  if (optInFastD_Period === Core.INTEGER_DEFAULT) {
    optInFastD_Period = 3;
  } else if (optInFastD_Period < 1 || optInFastD_Period > 10000) {
    return -1;
  }
  if (optInFastD_MAType === Core.INTEGER_DEFAULT || optInFastD_MAType === MAType.DEFAULT) {
    optInFastD_MAType = MAType.SMA;
  } else if (optInFastD_MAType < MATypes.Min || optInFastD_MAType > MATypes.Max) {
    return -1;
  }
  let retValue = 0;
  retValue = rsiLookbackPositional(optInTimePeriod, core) + stochfLookbackPositional(optInFastK_Period, optInFastD_Period, (optInFastD_MAType as MAType), core);
  return retValue;
}

/** @internal */
export function stochrsiDisplayShiftPositional(optInTimePeriod: number, optInFastK_Period: number, optInFastD_Period: number, optInFastD_MAType: MAType | typeof Core.INTEGER_DEFAULT, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (stochrsiLookbackPositional(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['fastKPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['fastDPeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['fastDMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType']] as const;

/**
 * Options of {@link stochrsi}, {@link stochrsiLookback},
 * {@link stochrsiDisplayShift}, {@link stochrsiOpen} and
 * {@link stochrsiOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface StochrsiOptions {
  /**
   * RSI period (default 14; range 2 to 100000; `Core.INTEGER_DEFAULT` selects the
   * default).
   */
  timePeriod?: number | undefined;
  /**
   * Lookback window for the RSI min/max stochastic (default 5; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  fastKPeriod?: number | undefined;
  /**
   * Smoothing period for %D (default 3; range 1 to 10000; `Core.INTEGER_DEFAULT`
   * selects the default).
   */
  fastDPeriod?: number | undefined;
  /**
   * MA type used to smooth %D (default `MAType.SMA`; values: 0=SMA, 1=EMA, 2=WMA,
   * 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT,
   * 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF; `Core.INTEGER_DEFAULT` or
   * `MAType.DEFAULT` selects the default).
   */
  fastDMaType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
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
   * Buffer for `outFastK`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outFastK?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outFastD`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outFastD?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function stochrsiOptionsOf(funcName: string, options: StochrsiOptions | undefined): StochrsiOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'fastKPeriod' && k !== 'fastDPeriod' && k !== 'fastDMaType' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outFastK' && k !== 'outFastD') {
      unknownOption(funcName, options, k, 'timePeriod fastKPeriod fastDPeriod fastDMaType startIdx endIdx core outFastK outFastD');
    }
  }
  return options;
}

/** What {@link stochrsi} returns, and {@link stochrsiOpenAndFill} with its stream. */
export interface StochrsiResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Unsmoothed stochastic of the RSI (raw %K). `outFastK[k]` is the value at input
   * bar `begIdx + k`.
   */
  outFastK: Float64Array<ArrayBuffer>;
  /**
   * %K smoothed over FastD_Period (signal line). `outFastD[k]` is the value at input
   * bar `begIdx + k`.
   */
  outFastD: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link stochrsi} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link StochrsiOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function stochrsiLookback(options?: StochrsiOptions): number {
  const o = stochrsiOptionsOf('STOCHRSI lookback', options);
  return stochrsiLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT), orDefault(o.fastDPeriod, Core.INTEGER_DEFAULT), orDefault(o.fastDMaType, Core.INTEGER_DEFAULT), coreOf('STOCHRSI lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link stochrsi}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link StochrsiOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function stochrsiDisplayShift(outputIdx: number, options?: StochrsiOptions): number {
  const o = stochrsiOptionsOf('STOCHRSI displayShift', options);
  return stochrsiDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT), orDefault(o.fastDPeriod, Core.INTEGER_DEFAULT), orDefault(o.fastDMaType, Core.INTEGER_DEFAULT), outputIdx, coreOf('STOCHRSI displayShift', o.core));
}
