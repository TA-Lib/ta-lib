// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { usf } from '../batch/usf.ts';
import type { usfOpen, usfOpenAndFill } from '../stream/usf.ts';

/** @internal */
export function usfLookbackPositional(optInTimePeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 10000) {
    return -1;
  }
  let structural = 0;
  if (optInTimePeriod === 1) {
    return core.unstableCount(FuncUnstId.USF, 0, 0);
  }
  /* Ehlers' three-bar seed is state, never an output. */
  structural = optInTimePeriod - 1;
  if (structural < 3) {
    structural = 3;
  }
  return structural + core.unstableCount(FuncUnstId.USF, ((optInTimePeriod > 1) ? (((((((7 * (10 + 2)) | 0) * optInTimePeriod) | 0) + 30) / 31) | 0) : 0), ((optInTimePeriod > 1) ? (((((((7 * (19 + 2)) | 0) * optInTimePeriod) | 0) + 30) / 31) | 0) : 0));
}

/** @internal */
export function usfDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (usfLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000']] as const;

/**
 * Options of {@link usf}, {@link usfLookback}, {@link usfDisplayShift},
 * {@link usfOpen} and {@link usfOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface UsfOptions {
  /**
   * Critical period. A larger value smooths more; from 20 up, only cycles shorter
   * than about 0.7 of it are reduced (default 20; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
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
export function usfOptionsOf(funcName: string, options: UsfOptions | undefined): UsfOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link usf} returns, and {@link usfOpenAndFill} with its stream. */
export interface UsfResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The smoothed line, on the same scale as the input. `values[k]` is the value at
   * input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link usf} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UsfOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function usfLookback(options?: UsfOptions): number {
  const o = usfOptionsOf('USF lookback', options);
  return usfLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('USF lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link usf}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UsfOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function usfDisplayShift(outputIdx: number, options?: UsfOptions): number {
  const o = usfOptionsOf('USF displayShift', options);
  return usfDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('USF displayShift', o.core));
}
