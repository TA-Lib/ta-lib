// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import type { pso } from '../batch/pso.ts';
import type { psoOpen, psoOpenAndFill } from '../stream/pso.ts';

/** @internal */
export function psoLookbackPositional(optInFastK_Period: number, optInEMAPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInFastK_Period | 0) !== optInFastK_Period) {
    return -1;
  }
  if ((optInEMAPeriod | 0) !== optInEMAPeriod) {
    return -1;
  }
  if (optInFastK_Period === Core.INTEGER_DEFAULT) {
    optInFastK_Period = 8;
  } else if (optInFastK_Period < 1 || optInFastK_Period > 100000) {
    return -1;
  }
  if (optInEMAPeriod === Core.INTEGER_DEFAULT) {
    optInEMAPeriod = 5;
  } else if (optInEMAPeriod < 1 || optInEMAPeriod > 100000) {
    return -1;
  }
  /* One Fast-K window, then the two EMA warm-ups the author stacks on top of
   * it: the first smooths the normalised Fast-K, the second smooths the
   * first. Both terms are exactly the lookback of the function they come
   * from, so neither is restated here -- which is also what makes PSO
   * inherit TA_FUNC_UNST_EMA from its callee rather than take an id of its
   * own, and what carries the Auto warm-up levels of #492 through both
   * passes without this file knowing their rule.
   */
  return optInFastK_Period - 1 + emaLookbackPositional(optInEMAPeriod, core) + emaLookbackPositional(optInEMAPeriod, core);
}

/** @internal */
export function psoDisplayShiftPositional(optInFastK_Period: number, optInEMAPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (psoLookbackPositional(optInFastK_Period, optInEMAPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['fastKPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['emaPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link pso}, {@link psoLookback}, {@link psoDisplayShift},
 * {@link psoOpen} and {@link psoOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface PsoOptions {
  /**
   * Time period for building the Fast-K line (default 8; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  fastKPeriod?: number | undefined;
  /**
   * Period of each of the two smoothing passes (default 5; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  emaPeriod?: number | undefined;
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
export function psoOptionsOf(funcName: string, options: PsoOptions | undefined): PsoOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'fastKPeriod' && k !== 'emaPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'fastKPeriod emaPeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link pso} returns, and {@link psoOpenAndFill} with its stream. */
export interface PsoResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Premier Stochastic Oscillator, -1 to +1. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link pso} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link PsoOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function psoLookback(options?: PsoOptions): number {
  const o = psoOptionsOf('PSO lookback', options);
  return psoLookbackPositional(orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT), orDefault(o.emaPeriod, Core.INTEGER_DEFAULT), coreOf('PSO lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link pso}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link PsoOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function psoDisplayShift(outputIdx: number, options?: PsoOptions): number {
  const o = psoOptionsOf('PSO displayShift', options);
  return psoDisplayShiftPositional(orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT), orDefault(o.emaPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('PSO displayShift', o.core));
}
