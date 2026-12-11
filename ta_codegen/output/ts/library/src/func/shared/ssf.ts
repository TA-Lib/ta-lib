// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { ssf } from '../batch/ssf.ts';
import type { ssfOpen, ssfOpenAndFill } from '../stream/ssf.ts';

/** @internal */
export function ssfLookbackPositional(optInTimePeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 10000) {
    return -1;
  }
  let structural = 0;
  if (optInTimePeriod === 1) {
    return core.unstableCount(FuncUnstId.SSF, 0, 0);
  }
  /* The seed occupies three bars, so the first output is a recursion step
   * even at periods 2 and 3; from 4 up the lookback is EMA's P-1.
   *
   * Auto: the poles are a complex pair at radius exp(-1.414*3.14159/P), so an
   * e-fold costs P/4.44221 bars, taken as 7P/31. Two output slots carry the
   * seed, so the difference of two starts is R*r^k*cos(k*w + phi) with R and
   * phi free; against the largest difference it ever shows, the worst phase
   * leaves ln(R/S) at most 2.51 (P = 2), 1.39 at a long period. The fixed
   * part 2 covers it at every period with the 7/31 rounding (rules_check.py).
   */
  structural = optInTimePeriod - 1;
  if (structural < 3) {
    structural = 3;
  }
  return structural + core.unstableCount(FuncUnstId.SSF, (((((((7 * (10 + 2)) | 0) * optInTimePeriod) | 0) + 30) / 31) | 0), (((((((7 * (19 + 2)) | 0) * optInTimePeriod) | 0) + 30) / 31) | 0));
}

/** @internal */
export function ssfDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (ssfLookbackPositional(optInTimePeriod, core) < 0) {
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
 * Options of {@link ssf}, {@link ssfLookback}, {@link ssfDisplayShift},
 * {@link ssfOpen} and {@link ssfOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface SsfOptions {
  /**
   * Critical period: the wavelength that divides the pass band and the reject band
   * (default 10; range 1 to 10000; `Core.INTEGER_DEFAULT` selects the default).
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
export function ssfOptionsOf(funcName: string, options: SsfOptions | undefined): SsfOptions {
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

/** What {@link ssf} returns, and {@link ssfOpenAndFill} with its stream. */
export interface SsfResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The smoothed line, on the same scale as the input. `values[k]` is the value at
   * input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link ssf} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SsfOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ssfLookback(options?: SsfOptions): number {
  const o = ssfOptionsOf('SSF lookback', options);
  return ssfLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('SSF lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link ssf}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SsfOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ssfDisplayShift(outputIdx: number, options?: SsfOptions): number {
  const o = ssfOptionsOf('SSF displayShift', options);
  return ssfDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('SSF displayShift', o.core));
}
