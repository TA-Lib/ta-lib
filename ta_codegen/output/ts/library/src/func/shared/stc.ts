// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import type { stc } from '../batch/stc.ts';
import type { stcOpen, stcOpenAndFill } from '../stream/stc.ts';

/** @internal */
export function stcLookbackPositional(optInFastPeriod: number, optInSlowPeriod: number, optInCyclePeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInFastPeriod | 0) !== optInFastPeriod) {
    return -1;
  }
  if ((optInSlowPeriod | 0) !== optInSlowPeriod) {
    return -1;
  }
  if ((optInCyclePeriod | 0) !== optInCyclePeriod) {
    return -1;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 23;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return -1;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 50;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return -1;
  }
  if (optInCyclePeriod === Core.INTEGER_DEFAULT) {
    optInCyclePeriod = 10;
  } else if (optInCyclePeriod < 2 || optInCyclePeriod > 100000) {
    return -1;
  }
  let tempInteger = 0;
  if (optInSlowPeriod < optInFastPeriod) {
    tempInteger = optInSlowPeriod;
    optInSlowPeriod = optInFastPeriod;
    optInFastPeriod = tempInteger;
  }
  /* The MACD line's own lookback, which is what inherits TA_FUNC_UNST_EMA,
   * then one window per stochastic stage. The two 0.5 smoothers seed on
   * their first input, so they add only the unstable period.
   */
  return emaLookbackPositional(optInSlowPeriod, core) + ((2 * (optInCyclePeriod - 1)) | 0) + core.unstableCount(FuncUnstId.STC, (((((5 * 10) | 0) + 1) / 2) | 0) + ((3 * (optInSlowPeriod + 1)) | 0), (((((5 * 19) | 0) + 1) / 2) | 0) + ((3 * (optInSlowPeriod + 1)) | 0));
}

/** @internal */
export function stcDisplayShiftPositional(optInFastPeriod: number, optInSlowPeriod: number, optInCyclePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (stcLookbackPositional(optInFastPeriod, optInSlowPeriod, optInCyclePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['fastPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['slowPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['cyclePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link stc}, {@link stcLookback}, {@link stcDisplayShift},
 * {@link stcOpen} and {@link stcOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface StcOptions {
  /**
   * Period of the fast EMA (default 23; range 2 to 100000; `Core.INTEGER_DEFAULT`
   * selects the default).
   */
  fastPeriod?: number | undefined;
  /**
   * Period of the slow EMA (default 50; range 2 to 100000; `Core.INTEGER_DEFAULT`
   * selects the default).
   */
  slowPeriod?: number | undefined;
  /**
   * Window of both stochastic stages (default 10; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  cyclePeriod?: number | undefined;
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
export function stcOptionsOf(funcName: string, options: StcOptions | undefined): StcOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'fastPeriod' && k !== 'slowPeriod' && k !== 'cyclePeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'fastPeriod slowPeriod cyclePeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link stc} returns, and {@link stcOpenAndFill} with its stream. */
export interface StcResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Schaff Trend Cycle, from 0 to 100. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link stc} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link StcOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function stcLookback(options?: StcOptions): number {
  const o = stcOptionsOf('STC lookback', options);
  return stcLookbackPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), orDefault(o.cyclePeriod, Core.INTEGER_DEFAULT), coreOf('STC lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link stc}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link StcOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function stcDisplayShift(outputIdx: number, options?: StcOptions): number {
  const o = stcOptionsOf('STC displayShift', options);
  return stcDisplayShiftPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), orDefault(o.cyclePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('STC displayShift', o.core));
}
