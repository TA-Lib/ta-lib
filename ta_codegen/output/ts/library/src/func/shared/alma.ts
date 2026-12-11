// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { alma } from '../batch/alma.ts';
import type { almaOpen, almaOpenAndFill } from '../stream/alma.ts';

/** @internal */
export function almaLookbackPositional(optInTimePeriod: number, optInSigma: number, optInOffset: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInSigma !== 'number') {
    return -1;
  }
  if (typeof optInOffset !== 'number') {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 9;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInSigma === Core.REAL_DEFAULT) {
    optInSigma = 6.0;
  } else if (!(optInSigma >= 1e-2 && optInSigma <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInOffset === Core.REAL_DEFAULT) {
    optInOffset = 0.85;
  } else if (!(optInOffset >= 0e0 && optInOffset <= 1e0)) {
    return -1;
  }
  return optInTimePeriod - 1;
}

/** @internal */
export function almaDisplayShiftPositional(optInTimePeriod: number, optInSigma: number, optInOffset: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['sigma', Core.REAL_DEFAULT, 1e-2, Core.REAL_MAX, 'in 0.01..3e37'], ['offset', Core.REAL_DEFAULT, 0e0, 1e0, 'in 0..1']] as const;

/**
 * Options of {@link alma}, {@link almaLookback}, {@link almaDisplayShift},
 * {@link almaOpen} and {@link almaOpenAndFill}. Every key is optional: an omitted
 * or `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface AlmaOptions {
  /**
   * Number of bars in the window (default 9; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Divides the period to give the Gaussian's width in bars (default 6; minimum
   * 0.01; `Core.REAL_DEFAULT` selects the default).
   */
  sigma?: number | undefined;
  /**
   * Position of the peak weight, 0 at the oldest bar and 1 at the newest (default
   * 0.85; range 0 to 1; `Core.REAL_DEFAULT` selects the default).
   */
  offset?: number | undefined;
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
export function almaOptionsOf(funcName: string, options: AlmaOptions | undefined): AlmaOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'sigma' && k !== 'offset' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod sigma offset startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link alma} returns, and {@link almaOpenAndFill} with its stream. */
export interface AlmaResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Arnaud Legoux Moving Average line. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link alma} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AlmaOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function almaLookback(options?: AlmaOptions): number {
  const o = almaOptionsOf('ALMA lookback', options);
  return almaLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.sigma, Core.REAL_DEFAULT), orDefault(o.offset, Core.REAL_DEFAULT), coreOf('ALMA lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link alma}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AlmaOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function almaDisplayShift(outputIdx: number, options?: AlmaOptions): number {
  const o = almaOptionsOf('ALMA displayShift', options);
  return almaDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.sigma, Core.REAL_DEFAULT), orDefault(o.offset, Core.REAL_DEFAULT), outputIdx, coreOf('ALMA displayShift', o.core));
}
