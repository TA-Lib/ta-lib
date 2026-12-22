// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import type { stoch } from '../batch/stoch.ts';
import type { stochOpen, stochOpenAndFill } from '../stream/stoch.ts';

/** @internal */
export function stochLookbackPositional(optInFastK_Period: number, optInSlowK_Period: number, optInSlowK_MAType: MAType | typeof Core.INTEGER_DEFAULT, optInSlowD_Period: number, optInSlowD_MAType: MAType | typeof Core.INTEGER_DEFAULT, core: Core = Core.DEFAULT): number {
  if ((optInFastK_Period | 0) !== optInFastK_Period) {
    return -1;
  }
  if ((optInSlowK_Period | 0) !== optInSlowK_Period) {
    return -1;
  }
  if ((optInSlowK_MAType | 0) !== optInSlowK_MAType) {
    return -1;
  }
  if ((optInSlowD_Period | 0) !== optInSlowD_Period) {
    return -1;
  }
  if ((optInSlowD_MAType | 0) !== optInSlowD_MAType) {
    return -1;
  }
  if (optInFastK_Period === Core.INTEGER_DEFAULT) {
    optInFastK_Period = 5;
  } else if (optInFastK_Period < 1 || optInFastK_Period > 100000) {
    return -1;
  }
  if (optInSlowK_Period === Core.INTEGER_DEFAULT) {
    optInSlowK_Period = 3;
  } else if (optInSlowK_Period < 1 || optInSlowK_Period > 10000) {
    return -1;
  }
  if (optInSlowK_MAType === Core.INTEGER_DEFAULT || optInSlowK_MAType === MAType.DEFAULT) {
    optInSlowK_MAType = MAType.SMA;
  } else if (optInSlowK_MAType < MATypes.Min || optInSlowK_MAType > MATypes.Max) {
    return -1;
  }
  if (optInSlowD_Period === Core.INTEGER_DEFAULT) {
    optInSlowD_Period = 3;
  } else if (optInSlowD_Period < 1 || optInSlowD_Period > 10000) {
    return -1;
  }
  if (optInSlowD_MAType === Core.INTEGER_DEFAULT || optInSlowD_MAType === MAType.DEFAULT) {
    optInSlowD_MAType = MAType.SMA;
  } else if (optInSlowD_MAType < MATypes.Min || optInSlowD_MAType > MATypes.Max) {
    return -1;
  }
  let retValue = 0;
  /* Account for the initial data needed for Fast-K. */
  retValue = optInFastK_Period - 1;
  /* Add the smoothing being done for %K slow */
  retValue += maLookbackPositional(optInSlowK_Period, (optInSlowK_MAType as MAType), core);
  /* Add the smoothing being done for %D slow. */
  retValue += maLookbackPositional(optInSlowD_Period, (optInSlowD_MAType as MAType), core);
  return retValue;
}

/** @internal */
export function stochDisplayShiftPositional(optInFastK_Period: number, optInSlowK_Period: number, optInSlowK_MAType: MAType | typeof Core.INTEGER_DEFAULT, optInSlowD_Period: number, optInSlowD_MAType: MAType | typeof Core.INTEGER_DEFAULT, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (stochLookbackPositional(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['fastKPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['slowKPeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['slowKMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType'], ['slowDPeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['slowDMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType']] as const;

/**
 * Options of {@link stoch}, {@link stochLookback}, {@link stochDisplayShift},
 * {@link stochOpen} and {@link stochOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface StochOptions {
  /**
   * Lookback window for the raw %K high-low range (default 5; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  fastKPeriod?: number | undefined;
  /**
   * Smoothing period turning FastK into SlowK (default 3; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  slowKPeriod?: number | undefined;
  /**
   * MA type used to smooth into SlowK (default `MAType.SMA`; values: 0=SMA, 1=EMA,
   * 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED,
   * 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF;
   * `Core.INTEGER_DEFAULT` or `MAType.DEFAULT` selects the default).
   */
  slowKMaType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
  /**
   * Smoothing period for the SlowD signal line (default 3; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  slowDPeriod?: number | undefined;
  /**
   * MA type used for the SlowD line (default `MAType.SMA`; values: 0=SMA, 1=EMA,
   * 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED,
   * 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF;
   * `Core.INTEGER_DEFAULT` or `MAType.DEFAULT` selects the default).
   */
  slowDMaType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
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
   * Buffer for `outSlowK`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outSlowK?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outSlowD`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outSlowD?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function stochOptionsOf(funcName: string, options: StochOptions | undefined): StochOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'fastKPeriod' && k !== 'slowKPeriod' && k !== 'slowKMaType' && k !== 'slowDPeriod' && k !== 'slowDMaType' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outSlowK' && k !== 'outSlowD') {
      unknownOption(funcName, options, k, 'fastKPeriod slowKPeriod slowKMaType slowDPeriod slowDMaType startIdx endIdx core outSlowK outSlowD');
    }
  }
  return options;
}

/** What {@link stoch} returns, and {@link stochOpenAndFill} with its stream. */
export interface StochResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Raw FastK smoothed by SlowK_Period MA. `outSlowK[k]` is the value at input bar
   * `begIdx + k`.
   */
  outSlowK: Float64Array<ArrayBuffer>;
  /**
   * Signal line: SlowK smoothed by SlowD_Period MA. `outSlowD[k]` is the value at
   * input bar `begIdx + k`.
   */
  outSlowD: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link stoch} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link StochOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function stochLookback(options?: StochOptions): number {
  const o = stochOptionsOf('STOCH lookback', options);
  return stochLookbackPositional(orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowKPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowKMaType, Core.INTEGER_DEFAULT), orDefault(o.slowDPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowDMaType, Core.INTEGER_DEFAULT), coreOf('STOCH lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link stoch}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link StochOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function stochDisplayShift(outputIdx: number, options?: StochOptions): number {
  const o = stochOptionsOf('STOCH displayShift', options);
  return stochDisplayShiftPositional(orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowKPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowKMaType, Core.INTEGER_DEFAULT), orDefault(o.slowDPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowDMaType, Core.INTEGER_DEFAULT), outputIdx, coreOf('STOCH displayShift', o.core));
}
