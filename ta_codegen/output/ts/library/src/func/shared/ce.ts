// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { atrLookbackPositional } from '../shared/atr.ts';
import type { ce } from '../batch/ce.ts';
import type { ceOpen, ceOpenAndFill } from '../stream/ce.ts';

/** @internal */
export function ceLookbackPositional(optInTimePeriod: number, optInMultiplier: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInMultiplier !== 'number') {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 22;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInMultiplier === Core.REAL_DEFAULT) {
    optInMultiplier = 3.0;
  } else if (!(optInMultiplier >= 0e0 && optInMultiplier <= Core.REAL_MAX)) {
    return -1;
  }
  /* The ATR term is never restated here, which is what makes CE inherit
   * TA_FUNC_UNST_ATR. It is at least the extreme window's own lookback.
   */
  return atrLookbackPositional(optInTimePeriod, core);
}

/** @internal */
export function ceDisplayShiftPositional(optInTimePeriod: number, optInMultiplier: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (ceLookbackPositional(optInTimePeriod, optInMultiplier, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['multiplier', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37']] as const;

/**
 * Options of {@link ce}, {@link ceLookback}, {@link ceDisplayShift},
 * {@link ceOpen} and {@link ceOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface CeOptions {
  /**
   * Window of the highest high and lowest low, and smoothing period of the Average
   * True Range (default 22; range 2 to 100000; `Core.INTEGER_DEFAULT` selects the
   * default).
   */
  timePeriod?: number | undefined;
  /**
   * Multiplier applied to the Average True Range to offset the lines (default 3;
   * minimum 0; `Core.REAL_DEFAULT` selects the default).
   */
  multiplier?: number | undefined;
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
   * Buffer for `outLong`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outLong?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outShort`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outShort?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function ceOptionsOf(funcName: string, options: CeOptions | undefined): CeOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'multiplier' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outLong' && k !== 'outShort') {
      unknownOption(funcName, options, k, 'timePeriod multiplier startIdx endIdx core outLong outShort');
    }
  }
  return options;
}

/** What {@link ce} returns, and {@link ceOpenAndFill} with its stream. */
export interface CeResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Highest high less the multiple of the Average True Range; the stop for a long
   * position. `outLong[k]` is the value at input bar `begIdx + k`.
   */
  outLong: Float64Array<ArrayBuffer>;
  /**
   * Lowest low plus the multiple of the Average True Range; the stop for a short
   * position. `outShort[k]` is the value at input bar `begIdx + k`.
   */
  outShort: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link ce} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CeOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ceLookback(options?: CeOptions): number {
  const o = ceOptionsOf('CE lookback', options);
  return ceLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.multiplier, Core.REAL_DEFAULT), coreOf('CE lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link ce}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CeOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ceDisplayShift(outputIdx: number, options?: CeOptions): number {
  const o = ceOptionsOf('CE displayShift', options);
  return ceDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.multiplier, Core.REAL_DEFAULT), outputIdx, coreOf('CE displayShift', o.core));
}
