// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { cpr } from '../batch/cpr.ts';
import type { cprOpen, cprOpenAndFill } from '../stream/cpr.ts';

/** @internal */
export function cprLookbackPositional(_core: Core = Core.DEFAULT): number {
  return 1;
}

/** @internal */
export function cprDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link cpr}, {@link cprLookback}, {@link cprDisplayShift},
 * {@link cprOpen} and {@link cprOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface CprOptions {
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
   * Buffer for `outUpperBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outUpperBand?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMiddleBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMiddleBand?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outLowerBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outLowerBand?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function cprOptionsOf(funcName: string, options: CprOptions | undefined): CprOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outUpperBand' && k !== 'outMiddleBand' && k !== 'outLowerBand') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outUpperBand outMiddleBand outLowerBand');
    }
  }
  return options;
}

/** What {@link cpr} returns, and {@link cprOpenAndFill} with its stream. */
export interface CprResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The higher of the two outer lines. `outUpperBand[k]` is the value at input bar
   * `begIdx + k`.
   */
  outUpperBand: Float64Array<ArrayBuffer>;
  /** The central pivot. `outMiddleBand[k]` is the value at input bar `begIdx + k`. */
  outMiddleBand: Float64Array<ArrayBuffer>;
  /**
   * The lower of the two outer lines. `outLowerBand[k]` is the value at input bar
   * `begIdx + k`.
   */
  outLowerBand: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cpr} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CprOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cprLookback(options?: CprOptions): number {
  const o = cprOptionsOf('CPR lookback', options);
  return cprLookbackPositional(coreOf('CPR lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cpr}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CprOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cprDisplayShift(outputIdx: number, options?: CprOptions): number {
  const o = cprOptionsOf('CPR displayShift', options);
  return cprDisplayShiftPositional(outputIdx, coreOf('CPR displayShift', o.core));
}
