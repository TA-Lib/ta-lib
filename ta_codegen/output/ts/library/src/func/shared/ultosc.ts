// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { smaLookbackPositional } from '../shared/sma.ts';
import type { ultosc } from '../batch/ultosc.ts';
import type { ultoscOpen, ultoscOpenAndFill } from '../stream/ultosc.ts';

/** @internal */
export function ultoscLookbackPositional(optInTimePeriod1: number, optInTimePeriod2: number, optInTimePeriod3: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod1 | 0) !== optInTimePeriod1) {
    return -1;
  }
  if ((optInTimePeriod2 | 0) !== optInTimePeriod2) {
    return -1;
  }
  if ((optInTimePeriod3 | 0) !== optInTimePeriod3) {
    return -1;
  }
  if (optInTimePeriod1 === Core.INTEGER_DEFAULT) {
    optInTimePeriod1 = 7;
  } else if (optInTimePeriod1 < 1 || optInTimePeriod1 > 100000) {
    return -1;
  }
  if (optInTimePeriod2 === Core.INTEGER_DEFAULT) {
    optInTimePeriod2 = 14;
  } else if (optInTimePeriod2 < 1 || optInTimePeriod2 > 100000) {
    return -1;
  }
  if (optInTimePeriod3 === Core.INTEGER_DEFAULT) {
    optInTimePeriod3 = 28;
  } else if (optInTimePeriod3 < 1 || optInTimePeriod3 > 100000) {
    return -1;
  }
  let maxPeriod = 0;
  /* Lookback for the Ultimate Oscillator is the lookback of the SMA with the longest
   * time period, plus 1 for the True Range.
   */
  maxPeriod = ((optInTimePeriod1 > optInTimePeriod2 ? optInTimePeriod1 : optInTimePeriod2) > optInTimePeriod3 ? (optInTimePeriod1 > optInTimePeriod2 ? optInTimePeriod1 : optInTimePeriod2) : optInTimePeriod3);
  return smaLookbackPositional(maxPeriod, core) + 1;
}

/** @internal */
export function ultoscDisplayShiftPositional(optInTimePeriod1: number, optInTimePeriod2: number, optInTimePeriod3: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (ultoscLookbackPositional(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod1', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['timePeriod2', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['timePeriod3', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link ultosc}, {@link ultoscLookback}, {@link ultoscDisplayShift},
 * {@link ultoscOpen} and {@link ultoscOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface UltoscOptions {
  /**
   * Bars for one averaging window (default 7; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod1?: number | undefined;
  /**
   * Bars for another averaging window (default 14; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod2?: number | undefined;
  /**
   * Bars for another averaging window (default 28; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod3?: number | undefined;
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
export function ultoscOptionsOf(funcName: string, options: UltoscOptions | undefined): UltoscOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod1' && k !== 'timePeriod2' && k !== 'timePeriod3' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod1 timePeriod2 timePeriod3 startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link ultosc} returns, and {@link ultoscOpenAndFill} with its stream. */
export interface UltoscResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Ultimate Oscillator value. `values[k]` is the value at input bar `begIdx + k`. */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link ultosc} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UltoscOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ultoscLookback(options?: UltoscOptions): number {
  const o = ultoscOptionsOf('ULTOSC lookback', options);
  return ultoscLookbackPositional(orDefault(o.timePeriod1, Core.INTEGER_DEFAULT), orDefault(o.timePeriod2, Core.INTEGER_DEFAULT), orDefault(o.timePeriod3, Core.INTEGER_DEFAULT), coreOf('ULTOSC lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link ultosc}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UltoscOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ultoscDisplayShift(outputIdx: number, options?: UltoscOptions): number {
  const o = ultoscOptionsOf('ULTOSC displayShift', options);
  return ultoscDisplayShiftPositional(orDefault(o.timePeriod1, Core.INTEGER_DEFAULT), orDefault(o.timePeriod2, Core.INTEGER_DEFAULT), orDefault(o.timePeriod3, Core.INTEGER_DEFAULT), outputIdx, coreOf('ULTOSC displayShift', o.core));
}
