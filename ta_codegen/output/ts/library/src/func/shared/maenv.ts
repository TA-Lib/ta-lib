// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import type { maenv } from '../batch/maenv.ts';
import type { maenvOpen, maenvOpenAndFill } from '../stream/maenv.ts';

/** @internal */
export function maenvLookbackPositional(optInTimePeriod: number, optInPercentUp: number, optInPercentDn: number, optInMAType: MAType | typeof Core.INTEGER_DEFAULT, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInPercentUp !== 'number') {
    return -1;
  }
  if (typeof optInPercentDn !== 'number') {
    return -1;
  }
  if ((optInMAType | 0) !== optInMAType) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 10000) {
    return -1;
  }
  if (optInPercentUp === Core.REAL_DEFAULT) {
    optInPercentUp = 10.0;
  } else if (!(optInPercentUp >= Core.REAL_MIN && optInPercentUp <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInPercentDn === Core.REAL_DEFAULT) {
    optInPercentDn = 10.0;
  } else if (!(optInPercentDn >= Core.REAL_MIN && optInPercentDn <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return -1;
  }
  return maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core);
}

/** @internal */
export function maenvDisplayShiftPositional(optInTimePeriod: number, optInPercentUp: number, optInPercentDn: number, optInMAType: MAType | typeof Core.INTEGER_DEFAULT, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['percentUp', Core.REAL_DEFAULT, Core.REAL_MIN, Core.REAL_MAX, 'in -3e37..3e37'], ['percentDn', Core.REAL_DEFAULT, Core.REAL_MIN, Core.REAL_MAX, 'in -3e37..3e37'], ['maType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType']] as const;

/**
 * Options of {@link maenv}, {@link maenvLookback}, {@link maenvDisplayShift},
 * {@link maenvOpen} and {@link maenvOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface MaenvOptions {
  /**
   * Periods of the moving average (default 20; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Percent of the moving average added to form the upper band (default 10;
   * `Core.REAL_DEFAULT` selects the default).
   */
  percentUp?: number | undefined;
  /**
   * Percent of the moving average subtracted to form the lower band (default 10;
   * `Core.REAL_DEFAULT` selects the default).
   */
  percentDn?: number | undefined;
  /**
   * Moving-average type for the middle band (default `MAType.SMA`; values: 0=SMA,
   * 1=EMA, 2=WMA, 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED,
   * 11=DEFAULT, 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF;
   * `Core.INTEGER_DEFAULT` or `MAType.DEFAULT` selects the default).
   */
  maType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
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
   * Buffer for `outUpperBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outUpperBand?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMiddleBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMiddleBand?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outLowerBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outLowerBand?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function maenvOptionsOf(funcName: string, options: MaenvOptions | undefined): MaenvOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'percentUp' && k !== 'percentDn' && k !== 'maType' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outUpperBand' && k !== 'outMiddleBand' && k !== 'outLowerBand') {
      unknownOption(funcName, options, k, 'timePeriod percentUp percentDn maType startIdx endIdx core outUpperBand outMiddleBand outLowerBand');
    }
  }
  return options;
}

/** What {@link maenv} returns, and {@link maenvOpenAndFill} with its stream. */
export interface MaenvResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The moving average plus the upper percentage of it. `outUpperBand[k]` is the
   * value at input bar `begIdx + k`.
   */
  outUpperBand: Float64Array<ArrayBuffer>;
  /** The moving average. `outMiddleBand[k]` is the value at input bar `begIdx + k`. */
  outMiddleBand: Float64Array<ArrayBuffer>;
  /**
   * The moving average minus the lower percentage of it. `outLowerBand[k]` is the
   * value at input bar `begIdx + k`.
   */
  outLowerBand: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link maenv} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaenvOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function maenvLookback(options?: MaenvOptions): number {
  const o = maenvOptionsOf('MAENV lookback', options);
  return maenvLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.percentUp, Core.REAL_DEFAULT), orDefault(o.percentDn, Core.REAL_DEFAULT), orDefault(o.maType, Core.INTEGER_DEFAULT), coreOf('MAENV lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link maenv}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaenvOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function maenvDisplayShift(outputIdx: number, options?: MaenvOptions): number {
  const o = maenvOptionsOf('MAENV displayShift', options);
  return maenvDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.percentUp, Core.REAL_DEFAULT), orDefault(o.percentDn, Core.REAL_DEFAULT), orDefault(o.maType, Core.INTEGER_DEFAULT), outputIdx, coreOf('MAENV displayShift', o.core));
}
