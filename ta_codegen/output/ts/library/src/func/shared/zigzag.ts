// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { zigzag } from '../batch/zigzag.ts';
import type { zigzagOpen, zigzagOpenAndFill } from '../stream/zigzag.ts';

/** @internal */
export function zigzagLookbackPositional(optInSensitivity: number, optInMinTrendLength: number, _core: Core = Core.DEFAULT): number {
  if (typeof optInSensitivity !== 'number') {
    return -1;
  }
  if ((optInMinTrendLength | 0) !== optInMinTrendLength) {
    return -1;
  }
  if (optInSensitivity === Core.REAL_DEFAULT) {
    optInSensitivity = 5.0;
  } else if (!(optInSensitivity >= 0e0 && optInSensitivity <= 1e2)) {
    return -1;
  }
  if (optInMinTrendLength === Core.INTEGER_DEFAULT) {
    optInMinTrendLength = 1;
  } else if (optInMinTrendLength < 1 || optInMinTrendLength > 100000) {
    return -1;
  }
  /* The first bar at which a reversal off the seed can fire. The gate counts
   * from the pivot's OWN bar and the seed is a pivot like any other, so the
   * earliest reversal is optInMinTrendLength bars after the seed, which sits
   * that many bars before the first output.
   *
   * Independent of the sensitivity: the threshold decides WHETHER a reversal
   * fires, never how early it may.
   */
  return optInMinTrendLength;
}

/** @internal */
export function zigzagDisplayShiftPositional(optInSensitivity: number, optInMinTrendLength: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['sensitivity', Core.REAL_DEFAULT, 0e0, 1e2, 'in 0..100'], ['minTrendLength', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link zigzag}, {@link zigzagLookback}, {@link zigzagDisplayShift},
 * {@link zigzagOpen} and {@link zigzagOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface ZigzagOptions {
  /**
   * Minimum move away from the current extreme that reverses the leg, in percent
   * (default 5; range 0 to 100; `Core.REAL_DEFAULT` selects the default).
   */
  sensitivity?: number | undefined;
  /**
   * Minimum number of bars between two pivots (default 1; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  minTrendLength?: number | undefined;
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
   * Buffer for `outZigZag`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outZigZag?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outTrend`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input.
   */
  outTrend?: Int32Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outPivotIdx`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input.
   */
  outPivotIdx?: Int32Array<ArrayBuffer> | undefined;
}

/** @internal */
export function zigzagOptionsOf(funcName: string, options: ZigzagOptions | undefined): ZigzagOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'sensitivity' && k !== 'minTrendLength' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outZigZag' && k !== 'outTrend' && k !== 'outPivotIdx') {
      unknownOption(funcName, options, k, 'sensitivity minTrendLength startIdx endIdx core outZigZag outTrend outPivotIdx');
    }
  }
  return options;
}

/** What {@link zigzag} returns, and {@link zigzagOpenAndFill} with its stream. */
export interface ZigzagResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Price of the swing extreme currently being tracked. `outZigZag[k]` is the value
   * at input bar `begIdx + k`.
   */
  outZigZag: Float64Array<ArrayBuffer>;
  /**
   * +1 while the leg is up, -1 while it is down. `outTrend[k]` is the value at input
   * bar `begIdx + k`.
   */
  outTrend: Int32Array<ArrayBuffer>;
  /**
   * Absolute index, into the input, of the bar that extreme sits on.
   * `outPivotIdx[k]` is the value at input bar `begIdx + k`.
   */
  outPivotIdx: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link zigzag} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ZigzagOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function zigzagLookback(options?: ZigzagOptions): number {
  const o = zigzagOptionsOf('ZIGZAG lookback', options);
  return zigzagLookbackPositional(orDefault(o.sensitivity, Core.REAL_DEFAULT), orDefault(o.minTrendLength, Core.INTEGER_DEFAULT), coreOf('ZIGZAG lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link zigzag}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ZigzagOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function zigzagDisplayShift(outputIdx: number, options?: ZigzagOptions): number {
  const o = zigzagOptionsOf('ZIGZAG displayShift', options);
  return zigzagDisplayShiftPositional(orDefault(o.sensitivity, Core.REAL_DEFAULT), orDefault(o.minTrendLength, Core.INTEGER_DEFAULT), outputIdx, coreOf('ZIGZAG displayShift', o.core));
}
