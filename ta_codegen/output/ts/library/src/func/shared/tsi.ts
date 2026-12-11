// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import type { tsi } from '../batch/tsi.ts';
import type { tsiOpen, tsiOpenAndFill } from '../stream/tsi.ts';

/** @internal */
export function tsiLookbackPositional(optInFirstPeriod: number, optInSecondPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInFirstPeriod | 0) !== optInFirstPeriod) {
    return -1;
  }
  if ((optInSecondPeriod | 0) !== optInSecondPeriod) {
    return -1;
  }
  if (optInFirstPeriod === Core.INTEGER_DEFAULT) {
    optInFirstPeriod = 25;
  } else if (optInFirstPeriod < 2 || optInFirstPeriod > 100000) {
    return -1;
  }
  if (optInSecondPeriod === Core.INTEGER_DEFAULT) {
    optInSecondPeriod = 13;
  } else if (optInSecondPeriod < 2 || optInSecondPeriod > 100000) {
    return -1;
  }
  /* One bar forms the first close-to-close change, then the two EMA warm-ups
   * the pipeline stacks on it. Each term is exactly the lookback of the
   * function it comes from, which is also what makes TSI inherit
   * TA_FUNC_UNST_EMA from its callee.
   */
  return 1 + emaLookbackPositional(optInFirstPeriod, core) + emaLookbackPositional(optInSecondPeriod, core);
}

/** @internal */
export function tsiDisplayShiftPositional(optInFirstPeriod: number, optInSecondPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (tsiLookbackPositional(optInFirstPeriod, optInSecondPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['firstPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['secondPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link tsi}, {@link tsiLookback}, {@link tsiDisplayShift},
 * {@link tsiOpen} and {@link tsiOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface TsiOptions {
  /**
   * Period of the first smoothing, applied to the raw momentum (default 25; range 2
   * to 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  firstPeriod?: number | undefined;
  /**
   * Period of the second smoothing, applied to the first (default 13; range 2 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  secondPeriod?: number | undefined;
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
export function tsiOptionsOf(funcName: string, options: TsiOptions | undefined): TsiOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'firstPeriod' && k !== 'secondPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'firstPeriod secondPeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link tsi} returns, and {@link tsiOpenAndFill} with its stream. */
export interface TsiResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * True Strength Index, -100 to +100. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link tsi} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link TsiOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function tsiLookback(options?: TsiOptions): number {
  const o = tsiOptionsOf('TSI lookback', options);
  return tsiLookbackPositional(orDefault(o.firstPeriod, Core.INTEGER_DEFAULT), orDefault(o.secondPeriod, Core.INTEGER_DEFAULT), coreOf('TSI lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link tsi}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link TsiOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function tsiDisplayShift(outputIdx: number, options?: TsiOptions): number {
  const o = tsiOptionsOf('TSI displayShift', options);
  return tsiDisplayShiftPositional(orDefault(o.firstPeriod, Core.INTEGER_DEFAULT), orDefault(o.secondPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('TSI displayShift', o.core));
}
