// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { stochLookbackPositional } from '../shared/stoch.ts';
import type { kdj } from '../batch/kdj.ts';
import type { kdjOpen, kdjOpenAndFill } from '../stream/kdj.ts';

/** @internal */
export function kdjLookbackPositional(optInFastK_Period: number, optInSlowK_Period: number, optInSlowK_MAType: MAType | typeof Core.INTEGER_DEFAULT, optInSlowD_Period: number, optInSlowD_MAType: MAType | typeof Core.INTEGER_DEFAULT, core: Core = Core.DEFAULT): number {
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
    optInFastK_Period = 9;
  } else if (optInFastK_Period < 1 || optInFastK_Period > 100000) {
    return -1;
  }
  if (optInSlowK_Period === Core.INTEGER_DEFAULT) {
    optInSlowK_Period = 3;
  } else if (optInSlowK_Period < 1 || optInSlowK_Period > 10000) {
    return -1;
  }
  if (optInSlowK_MAType === Core.INTEGER_DEFAULT || optInSlowK_MAType === MAType.DEFAULT) {
    optInSlowK_MAType = MAType.RMA;
  } else if (optInSlowK_MAType < MATypes.Min || optInSlowK_MAType > MATypes.Max) {
    return -1;
  }
  if (optInSlowD_Period === Core.INTEGER_DEFAULT) {
    optInSlowD_Period = 3;
  } else if (optInSlowD_Period < 1 || optInSlowD_Period > 10000) {
    return -1;
  }
  if (optInSlowD_MAType === Core.INTEGER_DEFAULT || optInSlowD_MAType === MAType.DEFAULT) {
    optInSlowD_MAType = MAType.RMA;
  } else if (optInSlowD_MAType < MATypes.Min || optInSlowD_MAType > MATypes.Max) {
    return -1;
  }
  return stochLookbackPositional(optInFastK_Period, optInSlowK_Period, (optInSlowK_MAType as MAType), optInSlowD_Period, (optInSlowD_MAType as MAType), core);
}

/** @internal */
export function kdjDisplayShiftPositional(optInFastK_Period: number, optInSlowK_Period: number, optInSlowK_MAType: MAType | typeof Core.INTEGER_DEFAULT, optInSlowD_Period: number, optInSlowD_MAType: MAType | typeof Core.INTEGER_DEFAULT, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (kdjLookbackPositional(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['fastKPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['slowKPeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['slowKMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType'], ['slowDPeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['slowDMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType']] as const;

/**
 * Options of {@link kdj}, {@link kdjLookback}, {@link kdjDisplayShift},
 * {@link kdjOpen} and {@link kdjOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface KdjOptions {
  /**
   * Lookback window for the raw stochastic high-low range (default 9; range 1 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  fastKPeriod?: number | undefined;
  /**
   * Smoothing period turning the raw stochastic into K (default 3; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  slowKPeriod?: number | undefined;
  /**
   * MA type used to smooth into K (default `MAType.RMA`; values: 0=SMA, 1=EMA,
   * 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED,
   * 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF;
   * `Core.INTEGER_DEFAULT` or `MAType.DEFAULT` selects the default).
   */
  slowKMaType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
  /**
   * Smoothing period for the D signal line (default 3; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  slowDPeriod?: number | undefined;
  /**
   * MA type used for the D line (default `MAType.RMA`; values: 0=SMA, 1=EMA, 2=WMA,
   * 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT,
   * 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF; `Core.INTEGER_DEFAULT` or
   * `MAType.DEFAULT` selects the default).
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
   * Buffer for `outK`, written from index 0 and allocated when omitted. It must hold
   * the values produced (for a batch call the input length always suffices, for an
   * `OpenAndFill` `historyLen - lookback`), and share no memory with another buffer
   * or with an input; a batch call may compute in place over a `Float64Array` input
   * of the same length.
   */
  outK?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outD`, written from index 0 and allocated when omitted. It must hold
   * the values produced (for a batch call the input length always suffices, for an
   * `OpenAndFill` `historyLen - lookback`), and share no memory with another buffer
   * or with an input; a batch call may compute in place over a `Float64Array` input
   * of the same length.
   */
  outD?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outJ`, written from index 0 and allocated when omitted. It must hold
   * the values produced (for a batch call the input length always suffices, for an
   * `OpenAndFill` `historyLen - lookback`), and share no memory with another buffer
   * or with an input; a batch call may compute in place over a `Float64Array` input
   * of the same length.
   */
  outJ?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function kdjOptionsOf(funcName: string, options: KdjOptions | undefined): KdjOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'fastKPeriod' && k !== 'slowKPeriod' && k !== 'slowKMaType' && k !== 'slowDPeriod' && k !== 'slowDMaType' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outK' && k !== 'outD' && k !== 'outJ') {
      unknownOption(funcName, options, k, 'fastKPeriod slowKPeriod slowKMaType slowDPeriod slowDMaType startIdx endIdx core outK outD outJ');
    }
  }
  return options;
}

/** What {@link kdj} returns, and {@link kdjOpenAndFill} with its stream. */
export interface KdjResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Raw stochastic smoothed by SlowK_Period MA. `outK[k]` is the value at input bar
   * `begIdx + k`.
   */
  outK: Float64Array<ArrayBuffer>;
  /**
   * Signal line: K smoothed by SlowD_Period MA. `outD[k]` is the value at input bar
   * `begIdx + k`.
   */
  outD: Float64Array<ArrayBuffer>;
  /**
   * Divergence line, three parts K less two parts D. `outJ[k]` is the value at input
   * bar `begIdx + k`.
   */
  outJ: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link kdj} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KdjOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kdjLookback(options?: KdjOptions): number {
  const o = kdjOptionsOf('KDJ lookback', options);
  return kdjLookbackPositional(orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowKPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowKMaType, Core.INTEGER_DEFAULT), orDefault(o.slowDPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowDMaType, Core.INTEGER_DEFAULT), coreOf('KDJ lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link kdj}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KdjOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kdjDisplayShift(outputIdx: number, options?: KdjOptions): number {
  const o = kdjOptionsOf('KDJ displayShift', options);
  return kdjDisplayShiftPositional(orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowKPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowKMaType, Core.INTEGER_DEFAULT), orDefault(o.slowDPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowDMaType, Core.INTEGER_DEFAULT), outputIdx, coreOf('KDJ displayShift', o.core));
}
