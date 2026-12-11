// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { sarext } from '../batch/sarext.ts';
import type { sarextOpen, sarextOpenAndFill } from '../stream/sarext.ts';

/** @internal */
export function sarextLookbackPositional(optInStartValue: number, optInOffsetOnReverse: number, optInAccelerationInitLong: number, optInAccelerationLong: number, optInAccelerationMaxLong: number, optInAccelerationInitShort: number, optInAccelerationShort: number, optInAccelerationMaxShort: number, _core: Core = Core.DEFAULT): number {
  if (typeof optInStartValue !== 'number') {
    return -1;
  }
  if (typeof optInOffsetOnReverse !== 'number') {
    return -1;
  }
  if (typeof optInAccelerationInitLong !== 'number') {
    return -1;
  }
  if (typeof optInAccelerationLong !== 'number') {
    return -1;
  }
  if (typeof optInAccelerationMaxLong !== 'number') {
    return -1;
  }
  if (typeof optInAccelerationInitShort !== 'number') {
    return -1;
  }
  if (typeof optInAccelerationShort !== 'number') {
    return -1;
  }
  if (typeof optInAccelerationMaxShort !== 'number') {
    return -1;
  }
  if (optInStartValue === Core.REAL_DEFAULT) {
    optInStartValue = 0.0;
  } else if (!(optInStartValue >= Core.REAL_MIN && optInStartValue <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInOffsetOnReverse === Core.REAL_DEFAULT) {
    optInOffsetOnReverse = 0.0;
  } else if (!(optInOffsetOnReverse >= 0e0 && optInOffsetOnReverse <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInAccelerationInitLong === Core.REAL_DEFAULT) {
    optInAccelerationInitLong = 0.02;
  } else if (!(optInAccelerationInitLong >= 0e0 && optInAccelerationInitLong <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInAccelerationLong === Core.REAL_DEFAULT) {
    optInAccelerationLong = 0.02;
  } else if (!(optInAccelerationLong >= 0e0 && optInAccelerationLong <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInAccelerationMaxLong === Core.REAL_DEFAULT) {
    optInAccelerationMaxLong = 0.2;
  } else if (!(optInAccelerationMaxLong >= 0e0 && optInAccelerationMaxLong <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInAccelerationInitShort === Core.REAL_DEFAULT) {
    optInAccelerationInitShort = 0.02;
  } else if (!(optInAccelerationInitShort >= 0e0 && optInAccelerationInitShort <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInAccelerationShort === Core.REAL_DEFAULT) {
    optInAccelerationShort = 0.02;
  } else if (!(optInAccelerationShort >= 0e0 && optInAccelerationShort <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInAccelerationMaxShort === Core.REAL_DEFAULT) {
    optInAccelerationMaxShort = 0.2;
  } else if (!(optInAccelerationMaxShort >= 0e0 && optInAccelerationMaxShort <= Core.REAL_MAX)) {
    return -1;
  }
  /* SAR always sacrifices one price bar to establish the
   * initial extreme price.
   */
  return 1;
}

/** @internal */
export function sarextDisplayShiftPositional(optInStartValue: number, optInOffsetOnReverse: number, optInAccelerationInitLong: number, optInAccelerationLong: number, optInAccelerationMaxLong: number, optInAccelerationInitShort: number, optInAccelerationShort: number, optInAccelerationMaxShort: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (sarextLookbackPositional(optInStartValue, optInOffsetOnReverse, optInAccelerationInitLong, optInAccelerationLong, optInAccelerationMaxLong, optInAccelerationInitShort, optInAccelerationShort, optInAccelerationMaxShort, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['startValue', Core.REAL_DEFAULT, Core.REAL_MIN, Core.REAL_MAX, 'in -3e37..3e37'], ['offsetOnReverse', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['accelerationInitLong', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['accelerationLong', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['accelerationMaxLong', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['accelerationInitShort', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['accelerationShort', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['accelerationMaxShort', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37']] as const;

/**
 * Options of {@link sarext}, {@link sarextLookback}, {@link sarextDisplayShift},
 * {@link sarextOpen} and {@link sarextOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface SarextOptions {
  /**
   * Initial SAR/direction: 0 auto, >0 start long at value, \<0 start short at -value
   * (default 0; `Core.REAL_DEFAULT` selects the default).
   */
  startValue?: number | undefined;
  /**
   * Fractional offset applied to the stop on each reversal (default 0; minimum 0;
   * `Core.REAL_DEFAULT` selects the default).
   */
  offsetOnReverse?: number | undefined;
  /**
   * Initial acceleration factor when long (default 0.02; minimum 0;
   * `Core.REAL_DEFAULT` selects the default).
   */
  accelerationInitLong?: number | undefined;
  /**
   * AF increment per new long extreme (default 0.02; minimum 0; `Core.REAL_DEFAULT`
   * selects the default).
   */
  accelerationLong?: number | undefined;
  /**
   * Cap on the long acceleration factor (default 0.2; minimum 0; `Core.REAL_DEFAULT`
   * selects the default).
   */
  accelerationMaxLong?: number | undefined;
  /**
   * Initial acceleration factor when short (default 0.02; minimum 0;
   * `Core.REAL_DEFAULT` selects the default).
   */
  accelerationInitShort?: number | undefined;
  /**
   * AF increment per new short extreme (default 0.02; minimum 0; `Core.REAL_DEFAULT`
   * selects the default).
   */
  accelerationShort?: number | undefined;
  /**
   * Cap on the short acceleration factor (default 0.2; minimum 0;
   * `Core.REAL_DEFAULT` selects the default).
   */
  accelerationMaxShort?: number | undefined;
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
export function sarextOptionsOf(funcName: string, options: SarextOptions | undefined): SarextOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startValue' && k !== 'offsetOnReverse' && k !== 'accelerationInitLong' && k !== 'accelerationLong' && k !== 'accelerationMaxLong' && k !== 'accelerationInitShort' && k !== 'accelerationShort' && k !== 'accelerationMaxShort' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'startValue offsetOnReverse accelerationInitLong accelerationLong accelerationMaxLong accelerationInitShort accelerationShort accelerationMaxShort startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link sarext} returns, and {@link sarextOpenAndFill} with its stream. */
export interface SarextResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * SAR stop level; positive while long, negative while short. `values[k]` is the
   * value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link sarext} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SarextOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function sarextLookback(options?: SarextOptions): number {
  const o = sarextOptionsOf('SAREXT lookback', options);
  return sarextLookbackPositional(orDefault(o.startValue, Core.REAL_DEFAULT), orDefault(o.offsetOnReverse, Core.REAL_DEFAULT), orDefault(o.accelerationInitLong, Core.REAL_DEFAULT), orDefault(o.accelerationLong, Core.REAL_DEFAULT), orDefault(o.accelerationMaxLong, Core.REAL_DEFAULT), orDefault(o.accelerationInitShort, Core.REAL_DEFAULT), orDefault(o.accelerationShort, Core.REAL_DEFAULT), orDefault(o.accelerationMaxShort, Core.REAL_DEFAULT), coreOf('SAREXT lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link sarext}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SarextOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function sarextDisplayShift(outputIdx: number, options?: SarextOptions): number {
  const o = sarextOptionsOf('SAREXT displayShift', options);
  return sarextDisplayShiftPositional(orDefault(o.startValue, Core.REAL_DEFAULT), orDefault(o.offsetOnReverse, Core.REAL_DEFAULT), orDefault(o.accelerationInitLong, Core.REAL_DEFAULT), orDefault(o.accelerationLong, Core.REAL_DEFAULT), orDefault(o.accelerationMaxLong, Core.REAL_DEFAULT), orDefault(o.accelerationInitShort, Core.REAL_DEFAULT), orDefault(o.accelerationShort, Core.REAL_DEFAULT), orDefault(o.accelerationMaxShort, Core.REAL_DEFAULT), outputIdx, coreOf('SAREXT displayShift', o.core));
}
