// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { asi } from '../batch/asi.ts';
import type { asiOpen, asiOpenAndFill } from '../stream/asi.ts';

/** @internal */
export function asiLookbackPositional(optInLimitMove: number, _core: Core = Core.DEFAULT): number {
  if (typeof optInLimitMove !== 'number') {
    return -1;
  }
  if (optInLimitMove === Core.REAL_DEFAULT) {
    optInLimitMove = 3.0;
  } else if (!(optInLimitMove >= 1e-8 && optInLimitMove <= Core.REAL_MAX)) {
    return -1;
  }
  return 0;
}

/** @internal */
export function asiDisplayShiftPositional(optInLimitMove: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (asiLookbackPositional(optInLimitMove, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['limitMove', Core.REAL_DEFAULT, 1e-8, Core.REAL_MAX, 'in 0.00000001..3e37']] as const;

/**
 * Options of {@link asi}, {@link asiLookback}, {@link asiDisplayShift},
 * {@link asiOpen} and {@link asiOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface AsiOptions {
  /**
   * Limit move, the largest one-bar price move the index is scaled against, in price
   * units (default 3; minimum 0.00000001; `Core.REAL_DEFAULT` selects the default).
   */
  limitMove?: number | undefined;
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
export function asiOptionsOf(funcName: string, options: AsiOptions | undefined): AsiOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'limitMove' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'limitMove startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link asi} returns, and {@link asiOpenAndFill} with its stream. */
export interface AsiResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Running total of the swing index from the first bar of the range. `values[k]` is
   * the value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link asi} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AsiOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function asiLookback(options?: AsiOptions): number {
  const o = asiOptionsOf('ASI lookback', options);
  return asiLookbackPositional(orDefault(o.limitMove, Core.REAL_DEFAULT), coreOf('ASI lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link asi}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AsiOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function asiDisplayShift(outputIdx: number, options?: AsiOptions): number {
  const o = asiOptionsOf('ASI displayShift', options);
  return asiDisplayShiftPositional(orDefault(o.limitMove, Core.REAL_DEFAULT), outputIdx, coreOf('ASI displayShift', o.core));
}
