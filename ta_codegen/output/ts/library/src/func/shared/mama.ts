// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { mama } from '../batch/mama.ts';
import type { mamaOpen, mamaOpenAndFill } from '../stream/mama.ts';

/** @internal */
export function mamaLookbackPositional(optInFastLimit: number, optInSlowLimit: number, core: Core = Core.DEFAULT): number {
  if (typeof optInFastLimit !== 'number') {
    return -1;
  }
  if (typeof optInSlowLimit !== 'number') {
    return -1;
  }
  if (optInFastLimit === Core.REAL_DEFAULT) {
    optInFastLimit = 0.5;
  } else if (!(optInFastLimit >= 1e-2 && optInFastLimit <= 9.9e-1)) {
    return -1;
  }
  if (optInSlowLimit === Core.REAL_DEFAULT) {
    optInSlowLimit = 0.05;
  } else if (!(optInSlowLimit >= 1e-2 && optInSlowLimit <= 9.9e-1)) {
    return -1;
  }
  let limit = 0;
  let count4 = 0;
  let count8 = 0;
  /* ceil( 2*K / max(fast, slow) ) per level, in this order of operations: the
   * count is defined as this double expression, not as the real quotient.
   */
  limit = (optInFastLimit > optInSlowLimit) ? optInFastLimit : optInSlowLimit;
  count4 = (Math.ceil(20.0 / limit) | 0);
  count8 = (Math.ceil(38.0 / limit) | 0);
  /* Lookback is a fix amount + the unstable period.
   *
   *
   * The fix lookback is 32 and is establish as follow:
   *
   *         12 price bar to be compatible with the implementation
   *            of TradeStation found in John Ehlers book.
   *          6 price bars for the Detrender
   *          6 price bars for Q1
   *          3 price bars for jI
   *          3 price bars for jQ
   *          1 price bar for Re/Im
   *          1 price bar for the Delta Phase
   *        -------
   *         32 Total
   */
  return 32 + core.unstableCount(FuncUnstId.MAMA, (80 + ((50 * 4) | 0)) + count4, (80 + ((50 * 8) | 0)) + count8);
}

/** @internal */
export function mamaDisplayShiftPositional(optInFastLimit: number, optInSlowLimit: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (mamaLookbackPositional(optInFastLimit, optInSlowLimit, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['fastLimit', Core.REAL_DEFAULT, 1e-2, 9.9e-1, 'in 0.01..0.99'], ['slowLimit', Core.REAL_DEFAULT, 1e-2, 9.9e-1, 'in 0.01..0.99']] as const;

/**
 * Options of {@link mama}, {@link mamaLookback}, {@link mamaDisplayShift},
 * {@link mamaOpen} and {@link mamaOpenAndFill}. Every key is optional: an omitted
 * or `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface MamaOptions {
  /**
   * Upper bound on the adaptive smoothing factor (default 0.5; range 0.01 to 0.99;
   * `Core.REAL_DEFAULT` selects the default).
   */
  fastLimit?: number | undefined;
  /**
   * Lower bound on the adaptive smoothing factor (default 0.05; range 0.01 to 0.99;
   * `Core.REAL_DEFAULT` selects the default).
   */
  slowLimit?: number | undefined;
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
   * Buffer for `outMama`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outMama?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outFama`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outFama?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function mamaOptionsOf(funcName: string, options: MamaOptions | undefined): MamaOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'fastLimit' && k !== 'slowLimit' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outMama' && k !== 'outFama') {
      unknownOption(funcName, options, k, 'fastLimit slowLimit startIdx endIdx core outMama outFama');
    }
  }
  return options;
}

/** What {@link mama} returns, and {@link mamaOpenAndFill} with its stream. */
export interface MamaResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Adaptive moving average (fast line). `outMama[k]` is the value at input bar
   * `begIdx + k`.
   */
  outMama: Float64Array<ArrayBuffer>;
  /**
   * Following adaptive moving average, using half the alpha (slow line).
   * `outFama[k]` is the value at input bar `begIdx + k`.
   */
  outFama: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link mama} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MamaOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function mamaLookback(options?: MamaOptions): number {
  const o = mamaOptionsOf('MAMA lookback', options);
  return mamaLookbackPositional(orDefault(o.fastLimit, Core.REAL_DEFAULT), orDefault(o.slowLimit, Core.REAL_DEFAULT), coreOf('MAMA lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link mama}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MamaOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function mamaDisplayShift(outputIdx: number, options?: MamaOptions): number {
  const o = mamaOptionsOf('MAMA displayShift', options);
  return mamaDisplayShiftPositional(orDefault(o.fastLimit, Core.REAL_DEFAULT), orDefault(o.slowLimit, Core.REAL_DEFAULT), outputIdx, coreOf('MAMA displayShift', o.core));
}
