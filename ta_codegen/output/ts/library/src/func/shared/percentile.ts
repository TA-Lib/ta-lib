// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { percentile } from '../batch/percentile.ts';
import type { percentileOpen, percentileOpenAndFill } from '../stream/percentile.ts';

/** @internal */
export function percentileLookbackPositional(optInTimePeriod: number, optInPercentile: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInPercentile !== 'number') {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 100;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return -1;
  }
  if (optInPercentile === Core.REAL_DEFAULT) {
    optInPercentile = 50.0;
  } else if (!(optInPercentile >= 0e0 && optInPercentile <= 1e2)) {
    return -1;
  }
  return optInTimePeriod - 1;
}

/** @internal */
export function percentileDisplayShiftPositional(optInTimePeriod: number, optInPercentile: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (percentileLookbackPositional(optInTimePeriod, optInPercentile, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 10000, 'in 2..10000'], ['percentile', Core.REAL_DEFAULT, 0e0, 1e2, 'in 0..100']] as const;

/**
 * Options of {@link percentile}, {@link percentileLookback},
 * {@link percentileDisplayShift}, {@link percentileOpen} and
 * {@link percentileOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface PercentileOptions {
  /**
   * Number of bars in the trailing window (default 100; range 2 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Percentage position within the sorted window (default 50; range 0 to 100;
   * `Core.REAL_DEFAULT` selects the default).
   */
  percentile?: number | undefined;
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
export function percentileOptionsOf(funcName: string, options: PercentileOptions | undefined): PercentileOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'percentile' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod percentile startIdx endIdx core outReal');
    }
  }
  return options;
}

/**
 * What {@link percentile} returns, and {@link percentileOpenAndFill} with its
 * stream.
 */
export interface PercentileResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The value at the requested rank within the trailing window. `values[k]` is the
   * value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link percentile} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link PercentileOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function percentileLookback(options?: PercentileOptions): number {
  const o = percentileOptionsOf('PERCENTILE lookback', options);
  return percentileLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.percentile, Core.REAL_DEFAULT), coreOf('PERCENTILE lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link percentile}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link PercentileOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function percentileDisplayShift(outputIdx: number, options?: PercentileOptions): number {
  const o = percentileOptionsOf('PERCENTILE displayShift', options);
  return percentileDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.percentile, Core.REAL_DEFAULT), outputIdx, coreOf('PERCENTILE displayShift', o.core));
}
