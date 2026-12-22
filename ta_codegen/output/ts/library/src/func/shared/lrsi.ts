// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { lrsi } from '../batch/lrsi.ts';
import type { lrsiOpen, lrsiOpenAndFill } from '../stream/lrsi.ts';

/** @internal */
export function lrsiLookbackPositional(optInGamma: number, core: Core = Core.DEFAULT): number {
  if (typeof optInGamma !== 'number') {
    return -1;
  }
  if (optInGamma === Core.REAL_DEFAULT) {
    optInGamma = 0.5;
  } else if (!(optInGamma >= 0e0 && optInGamma <= 9.9e-1)) {
    return -1;
  }
  let count4 = 0;
  let count8 = 0;
  /* No memory beyond the three bars of the structural lookback. */
  if (optInGamma === 0.0) {
    return 3 + core.unstableCount(FuncUnstId.LRSI, 0, 0);
  }
  /* The four taps share the pole gamma, 1/-ln(gamma) bars per e-fold, taken as
   * (1+gamma)/(2*(1-gamma)), which is never less. Stepped together they leave
   * gamma^age times a cubic of the age; 13 e-folds cover the worst cubic up to
   * K = 37 (rules_check.py). It bounds the taps, not their ratio.
   */
  count4 = (Math.ceil(23.0 * (1.0 + optInGamma) / (2.0 * (1.0 - optInGamma))) | 0);
  count8 = (Math.ceil(32.0 * (1.0 + optInGamma) / (2.0 * (1.0 - optInGamma))) | 0);
  /* 3: at gamma 0 the taps are the last four inputs. */
  return 3 + core.unstableCount(FuncUnstId.LRSI, count4, count8);
}

/** @internal */
export function lrsiDisplayShiftPositional(optInGamma: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (lrsiLookbackPositional(optInGamma, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['gamma', Core.REAL_DEFAULT, 0e0, 9.9e-1, 'in 0..0.99']] as const;

/**
 * Options of {@link lrsi}, {@link lrsiLookback}, {@link lrsiDisplayShift},
 * {@link lrsiOpen} and {@link lrsiOpenAndFill}. Every key is optional: an omitted
 * or `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface LrsiOptions {
  /**
   * Damping factor: a larger value is smoother and slower. For a platform that takes
   * `alpha`, pass `1 - alpha` (default 0.5; range 0 to 0.99; `Core.REAL_DEFAULT`
   * selects the default).
   */
  gamma?: number | undefined;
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
export function lrsiOptionsOf(funcName: string, options: LrsiOptions | undefined): LrsiOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'gamma' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'gamma startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link lrsi} returns, and {@link lrsiOpenAndFill} with its stream. */
export interface LrsiResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The Laguerre RSI, from 0 to 1. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link lrsi} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link LrsiOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function lrsiLookback(options?: LrsiOptions): number {
  const o = lrsiOptionsOf('LRSI lookback', options);
  return lrsiLookbackPositional(orDefault(o.gamma, Core.REAL_DEFAULT), coreOf('LRSI lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link lrsi}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link LrsiOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function lrsiDisplayShift(outputIdx: number, options?: LrsiOptions): number {
  const o = lrsiOptionsOf('LRSI displayShift', options);
  return lrsiDisplayShiftPositional(orDefault(o.gamma, Core.REAL_DEFAULT), outputIdx, coreOf('LRSI displayShift', o.core));
}
