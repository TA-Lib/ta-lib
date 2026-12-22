// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import type { macdext } from '../batch/macdext.ts';
import type { macdextOpen, macdextOpenAndFill } from '../stream/macdext.ts';

/** @internal */
export function macdextLookbackPositional(optInFastPeriod: number, optInFastMAType: MAType | typeof Core.INTEGER_DEFAULT, optInSlowPeriod: number, optInSlowMAType: MAType | typeof Core.INTEGER_DEFAULT, optInSignalPeriod: number, optInSignalMAType: MAType | typeof Core.INTEGER_DEFAULT, core: Core = Core.DEFAULT): number {
  if ((optInFastPeriod | 0) !== optInFastPeriod) {
    return -1;
  }
  if ((optInFastMAType | 0) !== optInFastMAType) {
    return -1;
  }
  if ((optInSlowPeriod | 0) !== optInSlowPeriod) {
    return -1;
  }
  if ((optInSlowMAType | 0) !== optInSlowMAType) {
    return -1;
  }
  if ((optInSignalPeriod | 0) !== optInSignalPeriod) {
    return -1;
  }
  if ((optInSignalMAType | 0) !== optInSignalMAType) {
    return -1;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 12;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 10000) {
    return -1;
  }
  if (optInFastMAType === Core.INTEGER_DEFAULT || optInFastMAType === MAType.DEFAULT) {
    optInFastMAType = MAType.SMA;
  } else if (optInFastMAType < MATypes.Min || optInFastMAType > MATypes.Max) {
    return -1;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 26;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 10000) {
    return -1;
  }
  if (optInSlowMAType === Core.INTEGER_DEFAULT || optInSlowMAType === MAType.DEFAULT) {
    optInSlowMAType = MAType.SMA;
  } else if (optInSlowMAType < MATypes.Min || optInSlowMAType > MATypes.Max) {
    return -1;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 10000) {
    return -1;
  }
  if (optInSignalMAType === Core.INTEGER_DEFAULT || optInSignalMAType === MAType.DEFAULT) {
    optInSignalMAType = MAType.SMA;
  } else if (optInSignalMAType < MATypes.Min || optInSignalMAType > MATypes.Max) {
    return -1;
  }
  let tempInteger = 0;
  let lookbackLargest = 0;
  /* Find the MA with the largest lookback */
  lookbackLargest = maLookbackPositional(optInFastPeriod, (optInFastMAType as MAType), core);
  tempInteger = maLookbackPositional(optInSlowPeriod, (optInSlowMAType as MAType), core);
  if (tempInteger > lookbackLargest) {
    lookbackLargest = tempInteger;
  }
  /* Add to the largest MA lookback the signal line lookback */
  return lookbackLargest + maLookbackPositional(optInSignalPeriod, (optInSignalMAType as MAType), core);
}

/** @internal */
export function macdextDisplayShiftPositional(optInFastPeriod: number, optInFastMAType: MAType | typeof Core.INTEGER_DEFAULT, optInSlowPeriod: number, optInSlowMAType: MAType | typeof Core.INTEGER_DEFAULT, optInSignalPeriod: number, optInSignalMAType: MAType | typeof Core.INTEGER_DEFAULT, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (macdextLookbackPositional(optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['fastPeriod', Core.INTEGER_DEFAULT, 2, 10000, 'in 2..10000'], ['fastMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType'], ['slowPeriod', Core.INTEGER_DEFAULT, 2, 10000, 'in 2..10000'], ['slowMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType'], ['signalPeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['signalMaType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType']] as const;

/**
 * Options of {@link macdext}, {@link macdextLookback},
 * {@link macdextDisplayShift}, {@link macdextOpen} and {@link macdextOpenAndFill}.
 * Every key is optional: an omitted or `undefined` key takes its default, and a
 * call ignores the keys it has no use for. A key that is not one of these is
 * `TA_BAD_PARAM`.
 */
export interface MacdextOptions {
  /**
   * Period of the fast MA (default 12; range 2 to 10000; `Core.INTEGER_DEFAULT`
   * selects the default).
   */
  fastPeriod?: number | undefined;
  /**
   * MA type for the fast MA (default `MAType.SMA`; values: 0=SMA, 1=EMA, 2=WMA,
   * 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT,
   * 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF; `Core.INTEGER_DEFAULT` or
   * `MAType.DEFAULT` selects the default).
   */
  fastMaType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
  /**
   * Period of the slow MA (default 26; range 2 to 10000; `Core.INTEGER_DEFAULT`
   * selects the default).
   */
  slowPeriod?: number | undefined;
  /**
   * MA type for the slow MA (default `MAType.SMA`; values: 0=SMA, 1=EMA, 2=WMA,
   * 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT,
   * 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF; `Core.INTEGER_DEFAULT` or
   * `MAType.DEFAULT` selects the default).
   */
  slowMaType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
  /**
   * Period of the signal-line MA (default 9; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  signalPeriod?: number | undefined;
  /**
   * MA type for the signal line (default `MAType.SMA`; values: 0=SMA, 1=EMA, 2=WMA,
   * 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT,
   * 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF; `Core.INTEGER_DEFAULT` or
   * `MAType.DEFAULT` selects the default).
   */
  signalMaType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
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
   * Buffer for `outMacd`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outMacd?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMacdSignal`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMacdSignal?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMacdHist`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMacdHist?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function macdextOptionsOf(funcName: string, options: MacdextOptions | undefined): MacdextOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'fastPeriod' && k !== 'fastMaType' && k !== 'slowPeriod' && k !== 'slowMaType' && k !== 'signalPeriod' && k !== 'signalMaType' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outMacd' && k !== 'outMacdSignal' && k !== 'outMacdHist') {
      unknownOption(funcName, options, k, 'fastPeriod fastMaType slowPeriod slowMaType signalPeriod signalMaType startIdx endIdx core outMacd outMacdSignal outMacdHist');
    }
  }
  return options;
}

/** What {@link macdext} returns, and {@link macdextOpenAndFill} with its stream. */
export interface MacdextResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * MACD line: fast MA minus slow MA. `outMacd[k]` is the value at input bar
   * `begIdx + k`.
   */
  outMacd: Float64Array<ArrayBuffer>;
  /**
   * Signal line: MA of the MACD line. `outMacdSignal[k]` is the value at input bar
   * `begIdx + k`.
   */
  outMacdSignal: Float64Array<ArrayBuffer>;
  /**
   * Histogram: MACD minus signal. `outMacdHist[k]` is the value at input bar
   * `begIdx + k`.
   */
  outMacdHist: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link macdext} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MacdextOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function macdextLookback(options?: MacdextOptions): number {
  const o = macdextOptionsOf('MACDEXT lookback', options);
  return macdextLookbackPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.fastMaType, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowMaType, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), orDefault(o.signalMaType, Core.INTEGER_DEFAULT), coreOf('MACDEXT lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link macdext}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MacdextOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function macdextDisplayShift(outputIdx: number, options?: MacdextOptions): number {
  const o = macdextOptionsOf('MACDEXT displayShift', options);
  return macdextDisplayShiftPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.fastMaType, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowMaType, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), orDefault(o.signalMaType, Core.INTEGER_DEFAULT), outputIdx, coreOf('MACDEXT displayShift', o.core));
}
