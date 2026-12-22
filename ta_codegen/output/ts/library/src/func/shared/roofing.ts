// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { roofing } from '../batch/roofing.ts';
import type { roofingOpen, roofingOpenAndFill } from '../stream/roofing.ts';

/** @internal */
export function roofingLookbackPositional(optInLPPeriod: number, optInHPPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInLPPeriod | 0) !== optInLPPeriod) {
    return -1;
  }
  if ((optInHPPeriod | 0) !== optInHPPeriod) {
    return -1;
  }
  if (optInLPPeriod === Core.INTEGER_DEFAULT) {
    optInLPPeriod = 10;
  } else if (optInLPPeriod < 2 || optInLPPeriod > 10000) {
    return -1;
  }
  if (optInHPPeriod === Core.INTEGER_DEFAULT) {
    optInHPPeriod = 48;
  } else if (optInHPPeriod < 3 || optInHPPeriod > 10000) {
    return -1;
  }
  let structural = 0;
  /* SSF's lookback for the last stage. The seed bar's 0 is never an output.
   *
   * Auto: the high-pass has a double pole at 1 - alpha1 and the SuperSmoother a
   * complex pair at radius exp(-1.414*3.14159/LP); either one's e-fold costs at
   * most its own period over 4.4422 bars, taken as 5/22 of it. The slower stage
   * sets the per-level part. The four slots start apart, so the difference of
   * two starts is any mix of the four modes: against the largest it ever shows,
   * the worst mix costs 5 more e-folds of the longer period and 2 of the
   * shorter, sized at K = 37 (rules_check.py).
   */
  structural = optInLPPeriod - 1;
  if (structural < 3) {
    structural = 3;
  }
  if (optInLPPeriod > optInHPPeriod) {
    return structural + core.unstableCount(FuncUnstId.ROOFING, (((((5 * ((((10 + 5) * optInLPPeriod) | 0) + ((2 * optInHPPeriod) | 0))) | 0) + 21) / 22) | 0), (((((5 * ((((19 + 5) * optInLPPeriod) | 0) + ((2 * optInHPPeriod) | 0))) | 0) + 21) / 22) | 0));
  }
  return structural + core.unstableCount(FuncUnstId.ROOFING, (((((5 * ((((10 + 5) * optInHPPeriod) | 0) + ((2 * optInLPPeriod) | 0))) | 0) + 21) / 22) | 0), (((((5 * ((((19 + 5) * optInHPPeriod) | 0) + ((2 * optInLPPeriod) | 0))) | 0) + 21) / 22) | 0));
}

/** @internal */
export function roofingDisplayShiftPositional(optInLPPeriod: number, optInHPPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['lpPeriod', Core.INTEGER_DEFAULT, 2, 10000, 'in 2..10000'], ['hpPeriod', Core.INTEGER_DEFAULT, 3, 10000, 'in 3..10000']] as const;

/**
 * Options of {@link roofing}, {@link roofingLookback},
 * {@link roofingDisplayShift}, {@link roofingOpen} and {@link roofingOpenAndFill}.
 * Every key is optional: an omitted or `undefined` key takes its default, and a
 * call ignores the keys it has no use for. A key that is not one of these is
 * `TA_BAD_PARAM`.
 */
export interface RoofingOptions {
  /**
   * SuperSmoother critical period; shorter cycles are removed (default 10; range 2
   * to 10000; `Core.INTEGER_DEFAULT` selects the default).
   */
  lpPeriod?: number | undefined;
  /**
   * High-pass critical period; longer cycles are removed (default 48; range 3 to
   * 10000; `Core.INTEGER_DEFAULT` selects the default).
   */
  hpPeriod?: number | undefined;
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
export function roofingOptionsOf(funcName: string, options: RoofingOptions | undefined): RoofingOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'lpPeriod' && k !== 'hpPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'lpPeriod hpPeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link roofing} returns, and {@link roofingOpenAndFill} with its stream. */
export interface RoofingResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The band between the two periods, centred on zero. `values[k]` is the value at
   * input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link roofing} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RoofingOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function roofingLookback(options?: RoofingOptions): number {
  const o = roofingOptionsOf('ROOFING lookback', options);
  return roofingLookbackPositional(orDefault(o.lpPeriod, Core.INTEGER_DEFAULT), orDefault(o.hpPeriod, Core.INTEGER_DEFAULT), coreOf('ROOFING lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link roofing}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RoofingOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function roofingDisplayShift(outputIdx: number, options?: RoofingOptions): number {
  const o = roofingOptionsOf('ROOFING displayShift', options);
  return roofingDisplayShiftPositional(orDefault(o.lpPeriod, Core.INTEGER_DEFAULT), orDefault(o.hpPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('ROOFING displayShift', o.core));
}
