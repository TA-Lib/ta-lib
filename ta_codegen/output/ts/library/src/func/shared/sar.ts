// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { sar } from '../batch/sar.ts';
import type { sarOpen, sarOpenAndFill } from '../stream/sar.ts';

/** @internal */
export function sarLookbackPositional(optInAcceleration: number, optInMaximum: number, _core: Core = Core.DEFAULT): number {
  if (typeof optInAcceleration !== 'number') {
    return -1;
  }
  if (typeof optInMaximum !== 'number') {
    return -1;
  }
  if (optInAcceleration === Core.REAL_DEFAULT) {
    optInAcceleration = 0.02;
  } else if (!(optInAcceleration >= 0e0 && optInAcceleration <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInMaximum === Core.REAL_DEFAULT) {
    optInMaximum = 0.2;
  } else if (!(optInMaximum >= 0e0 && optInMaximum <= Core.REAL_MAX)) {
    return -1;
  }
  /* SAR always sacrify one price bar to establish the
   * initial extreme price.
   */
  return 1;
}

/** @internal */
export function sarDisplayShiftPositional(optInAcceleration: number, optInMaximum: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (sarLookbackPositional(optInAcceleration, optInMaximum, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['acceleration', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['maximum', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37']] as const;

/**
 * Options of {@link sar}, {@link sarLookback}, {@link sarDisplayShift},
 * {@link sarOpen} and {@link sarOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface SarOptions {
  /**
   * Step added to the acceleration factor on each new extreme point (default 0.02;
   * minimum 0; `Core.REAL_DEFAULT` selects the default).
   */
  acceleration?: number | undefined;
  /**
   * Ceiling on the acceleration factor (default 0.2; minimum 0; `Core.REAL_DEFAULT`
   * selects the default).
   */
  maximum?: number | undefined;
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
export function sarOptionsOf(funcName: string, options: SarOptions | undefined): SarOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'acceleration' && k !== 'maximum' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'acceleration maximum startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link sar} returns, and {@link sarOpenAndFill} with its stream. */
export interface SarResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Parabolic SAR stop/reverse level per bar. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link sar} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SarOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function sarLookback(options?: SarOptions): number {
  const o = sarOptionsOf('SAR lookback', options);
  return sarLookbackPositional(orDefault(o.acceleration, Core.REAL_DEFAULT), orDefault(o.maximum, Core.REAL_DEFAULT), coreOf('SAR lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link sar}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SarOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function sarDisplayShift(outputIdx: number, options?: SarOptions): number {
  const o = sarOptionsOf('SAR displayShift', options);
  return sarDisplayShiftPositional(orDefault(o.acceleration, Core.REAL_DEFAULT), orDefault(o.maximum, Core.REAL_DEFAULT), outputIdx, coreOf('SAR displayShift', o.core));
}
