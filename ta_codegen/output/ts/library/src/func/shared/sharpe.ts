// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { sharpe } from '../batch/sharpe.ts';
import type { sharpeOpen, sharpeOpenAndFill } from '../stream/sharpe.ts';

/** @internal */
export function sharpeLookbackPositional(optInTimePeriod: number, optInRiskFreeRate: number, optInAnnualization: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInRiskFreeRate !== 'number') {
    return -1;
  }
  if (typeof optInAnnualization !== 'number') {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInRiskFreeRate === Core.REAL_DEFAULT) {
    optInRiskFreeRate = 0.0;
  } else if (!(optInRiskFreeRate >= Core.REAL_MIN && optInRiskFreeRate <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInAnnualization === Core.REAL_DEFAULT) {
    optInAnnualization = 252.0;
  } else if (!(optInAnnualization >= 0e0 && optInAnnualization <= Core.REAL_MAX)) {
    return -1;
  }
  return optInTimePeriod;
}

/** @internal */
export function sharpeDisplayShiftPositional(optInTimePeriod: number, optInRiskFreeRate: number, optInAnnualization: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (sharpeLookbackPositional(optInTimePeriod, optInRiskFreeRate, optInAnnualization, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['riskFreeRate', Core.REAL_DEFAULT, Core.REAL_MIN, Core.REAL_MAX, 'in -3e37..3e37'], ['annualization', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37']] as const;

/**
 * Options of {@link sharpe}, {@link sharpeLookback}, {@link sharpeDisplayShift},
 * {@link sharpeOpen} and {@link sharpeOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface SharpeOptions {
  /**
   * Number of returns in the window; one price more is read (default 20; range 2 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Risk-free return per bar, subtracted from each return (default 0;
   * `Core.REAL_DEFAULT` selects the default).
   */
  riskFreeRate?: number | undefined;
  /**
   * Bars per year; the per-bar ratio is multiplied by its square root (default 252;
   * minimum 0; `Core.REAL_DEFAULT` selects the default).
   */
  annualization?: number | undefined;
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
export function sharpeOptionsOf(funcName: string, options: SharpeOptions | undefined): SharpeOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'riskFreeRate' && k !== 'annualization' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod riskFreeRate annualization startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link sharpe} returns, and {@link sharpeOpenAndFill} with its stream. */
export interface SharpeResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Annualized Sharpe ratio of the trailing window, or ±Inf or NaN where the window
   * has no spread. `values[k]` is the value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link sharpe} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SharpeOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function sharpeLookback(options?: SharpeOptions): number {
  const o = sharpeOptionsOf('SHARPE lookback', options);
  return sharpeLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.riskFreeRate, Core.REAL_DEFAULT), orDefault(o.annualization, Core.REAL_DEFAULT), coreOf('SHARPE lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link sharpe}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SharpeOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function sharpeDisplayShift(outputIdx: number, options?: SharpeOptions): number {
  const o = sharpeOptionsOf('SHARPE displayShift', options);
  return sharpeDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.riskFreeRate, Core.REAL_DEFAULT), orDefault(o.annualization, Core.REAL_DEFAULT), outputIdx, coreOf('SHARPE displayShift', o.core));
}
