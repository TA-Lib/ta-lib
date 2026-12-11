// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { rogerssatchell } from '../batch/rogerssatchell.ts';
import type { rogerssatchellOpen, rogerssatchellOpenAndFill } from '../stream/rogerssatchell.ts';

/** @internal */
export function rogerssatchellLookbackPositional(optInTimePeriod: number, optInAnnualization: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInAnnualization !== 'number') {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInAnnualization === Core.REAL_DEFAULT) {
    optInAnnualization = 252.0;
  } else if (!(optInAnnualization >= 0e0 && optInAnnualization <= Core.REAL_MAX)) {
    return -1;
  }
  return optInTimePeriod - 1;
}

/** @internal */
export function rogerssatchellDisplayShiftPositional(optInTimePeriod: number, optInAnnualization: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (rogerssatchellLookbackPositional(optInTimePeriod, optInAnnualization, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['annualization', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37']] as const;

/**
 * Options of {@link rogerssatchell}, {@link rogerssatchellLookback},
 * {@link rogerssatchellDisplayShift}, {@link rogerssatchellOpen} and
 * {@link rogerssatchellOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface RogerssatchellOptions {
  /**
   * Number of bars in the window. `n = 1` is the paper's own single-bar estimator
   * (default 10; range 1 to 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Periods per year. Pass 1 for the per-bar figure (default 252; minimum 0;
   * `Core.REAL_DEFAULT` selects the default).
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
export function rogerssatchellOptionsOf(funcName: string, options: RogerssatchellOptions | undefined): RogerssatchellOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'annualization' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod annualization startIdx endIdx core outReal');
    }
  }
  return options;
}

/**
 * What {@link rogerssatchell} returns, and {@link rogerssatchellOpenAndFill} with
 * its stream.
 */
export interface RogerssatchellResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Estimated volatility, in log-return units. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link rogerssatchell} consumes before its first
 * value: the index of the first bar with a value when the whole series is
 * requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RogerssatchellOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function rogerssatchellLookback(options?: RogerssatchellOptions): number {
  const o = rogerssatchellOptionsOf('ROGERSSATCHELL lookback', options);
  return rogerssatchellLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.annualization, Core.REAL_DEFAULT), coreOf('ROGERSSATCHELL lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link rogerssatchell}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RogerssatchellOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function rogerssatchellDisplayShift(outputIdx: number, options?: RogerssatchellOptions): number {
  const o = rogerssatchellOptionsOf('ROGERSSATCHELL displayShift', options);
  return rogerssatchellDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.annualization, Core.REAL_DEFAULT), outputIdx, coreOf('ROGERSSATCHELL displayShift', o.core));
}
