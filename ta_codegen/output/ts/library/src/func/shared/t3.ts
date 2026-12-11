// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { t3 } from '../batch/t3.ts';
import type { t3Open, t3OpenAndFill } from '../stream/t3.ts';

/** @internal */
export function t3LookbackPositional(optInTimePeriod: number, optInVFactor: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInVFactor !== 'number') {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 5;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInVFactor === Core.REAL_DEFAULT) {
    optInVFactor = 0.7;
  } else if (!(optInVFactor >= 0e0 && optInVFactor <= 1e0)) {
    return -1;
  }
  /* Sized by measurement on price series; it is not a bound. The six stages
   * share the pole (n-1)/(n+1) and are stepped together, so a seed can cancel
   * itself in the early outputs and show late: such a seed needs up to
   * 13*n bars at PREC_4 and 18.5*n at PREC_8.
   */
  return ((6 * (optInTimePeriod - 1)) | 0) + core.unstableCount(FuncUnstId.T3, (optInTimePeriod > 1) ? (((((((11 * (4 + 4)) | 0) * optInTimePeriod) | 0) + 7) / 8) | 0) : 0, (optInTimePeriod > 1) ? (((((((11 * (8 + 4)) | 0) * optInTimePeriod) | 0) + 7) / 8) | 0) : 0);
}

/** @internal */
export function t3DisplayShiftPositional(optInTimePeriod: number, optInVFactor: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (t3LookbackPositional(optInTimePeriod, optInVFactor, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['vFactor', Core.REAL_DEFAULT, 0e0, 1e0, 'in 0..1']] as const;

/**
 * Options of {@link t3}, {@link t3Lookback}, {@link t3DisplayShift},
 * {@link t3Open} and {@link t3OpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface T3Options {
  /**
   * EMA period for each of the six stages (default 5; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Volume factor weighting the coefficients (0 = plain triple EMA, higher = more
   * DEMA-like sharpening) (default 0.7; range 0 to 1; `Core.REAL_DEFAULT` selects
   * the default).
   */
  vFactor?: number | undefined;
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
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outReal?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function t3OptionsOf(funcName: string, options: T3Options | undefined): T3Options {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'vFactor' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod vFactor startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link t3} returns, and {@link t3OpenAndFill} with its stream. */
export interface T3Result {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** T3 smoothed line. `values[k]` is the value at input bar `begIdx + k`. */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link t3} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link T3Options}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function t3Lookback(options?: T3Options): number {
  const o = t3OptionsOf('T3 lookback', options);
  return t3LookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.vFactor, Core.REAL_DEFAULT), coreOf('T3 lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link t3}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link T3Options}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function t3DisplayShift(outputIdx: number, options?: T3Options): number {
  const o = t3OptionsOf('T3 displayShift', options);
  return t3DisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.vFactor, Core.REAL_DEFAULT), outputIdx, coreOf('T3 displayShift', o.core));
}
