// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { uniosc } from '../batch/uniosc.ts';
import type { unioscOpen, unioscOpenAndFill } from '../stream/uniosc.ts';

/** @internal */
export function unioscLookbackPositional(optInTimePeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 2000) {
    return -1;
  }
  let structural = 0;
  /* SSF's count for the smoother, plus the two bars of the difference. The
   * first step from the zero state is its own peak, a reading of 1 or -1
   * whatever its size, and is withheld.
   *
   * Auto: a measurement, not a bound. The smoother forgets its start at SSF's
   * 7P/31 bars an e-fold. The peaks of two starts then differ until a bar sets
   * a new one above both, and until that they decay together: 150 bars is what
   * 0.991 takes to bring a peak 3.9 times too high back down. A quiet stretch
   * after a larger move outlasts any count.
   */
  structural = optInTimePeriod - 1;
  if (structural < 3) {
    structural = 3;
  }
  return structural + 2 + core.unstableCount(FuncUnstId.UNIOSC, (((((((7 * (10 + 5)) | 0) * optInTimePeriod) | 0) + 30) / 31) | 0) + 150, (((((((7 * (19 + 5)) | 0) * optInTimePeriod) | 0) + 30) / 31) | 0) + 150);
}

/** @internal */
export function unioscDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (unioscLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 2000, 'in 2..2000']] as const;

/**
 * Options of {@link uniosc}, {@link unioscLookback}, {@link unioscDisplayShift},
 * {@link unioscOpen} and {@link unioscOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface UnioscOptions {
  /**
   * Band edge: the SuperSmoother's critical period. A larger value follows slower
   * cycles (default 20; range 2 to 2000; `Core.INTEGER_DEFAULT` selects the
   * default).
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
export function unioscOptionsOf(funcName: string, options: UnioscOptions | undefined): UnioscOptions {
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

/** What {@link uniosc} returns, and {@link unioscOpenAndFill} with its stream. */
export interface UnioscResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The oscillator, from -1 to 1. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link uniosc} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UnioscOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function unioscLookback(options?: UnioscOptions): number {
  const o = unioscOptionsOf('UNIOSC lookback', options);
  return unioscLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('UNIOSC lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link uniosc}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UnioscOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function unioscDisplayShift(outputIdx: number, options?: UnioscOptions): number {
  const o = unioscOptionsOf('UNIOSC displayShift', options);
  return unioscDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('UNIOSC displayShift', o.core));
}
