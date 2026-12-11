// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { atrLookbackPositional } from '../shared/atr.ts';
import type { cksp } from '../batch/cksp.ts';
import type { ckspOpen, ckspOpenAndFill } from '../stream/cksp.ts';

/** @internal */
export function ckspLookbackPositional(optInTimePeriod: number, optInMultiplier: number, optInStopPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInMultiplier !== 'number') {
    return -1;
  }
  if ((optInStopPeriod | 0) !== optInStopPeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInMultiplier === Core.REAL_DEFAULT) {
    optInMultiplier = 1.0;
  } else if (!(optInMultiplier >= 0e0 && optInMultiplier <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInStopPeriod === Core.INTEGER_DEFAULT) {
    optInStopPeriod = 9;
  } else if (optInStopPeriod < 1 || optInStopPeriod > 100000) {
    return -1;
  }
  /* The first stops need the Average True Range at their own bar, and the
   * stop window reaches optInStopPeriod-1 first stops further back. The ATR
   * term is never restated here, which is what makes CKSP inherit
   * TA_FUNC_UNST_ATR.
   *
   * A stop can rest on a first stop optInStopPeriod-1 bars old, whose ATR
   * was that much closer to its seed: the first difference two starts show
   * is the smaller for it, and an Auto level is held against that one.
   */
  return atrLookbackPositional(optInTimePeriod, core) + optInStopPeriod - 1 + ((core.unstableCount(FuncUnstId.ATR, 1, 1) != core.unstableCount(FuncUnstId.ATR, 0, 0)) ? (core.unstableCount(FuncUnstId.ATR, optInStopPeriod - 1, optInStopPeriod - 1) - core.unstableCount(FuncUnstId.ATR, 0, 0)) : 0);
}

/** @internal */
export function ckspDisplayShiftPositional(optInTimePeriod: number, optInMultiplier: number, optInStopPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (ckspLookbackPositional(optInTimePeriod, optInMultiplier, optInStopPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['multiplier', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['stopPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link cksp}, {@link ckspLookback}, {@link ckspDisplayShift},
 * {@link ckspOpen} and {@link ckspOpenAndFill}. Every key is optional: an omitted
 * or `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface CkspOptions {
  /**
   * Window of the highest high and lowest low, and smoothing period of the Average
   * True Range (default 10; range 2 to 100000; `Core.INTEGER_DEFAULT` selects the
   * default).
   */
  timePeriod?: number | undefined;
  /**
   * Multiplier applied to the Average True Range to offset the first stops (default
   * 1; minimum 0; `Core.REAL_DEFAULT` selects the default).
   */
  multiplier?: number | undefined;
  /**
   * Window over which each first stop takes its extreme (default 9; range 1 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  stopPeriod?: number | undefined;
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
   * Buffer for `outHighStop`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outHighStop?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outLowStop`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outLowStop?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function ckspOptionsOf(funcName: string, options: CkspOptions | undefined): CkspOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'multiplier' && k !== 'stopPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outHighStop' && k !== 'outLowStop') {
      unknownOption(funcName, options, k, 'timePeriod multiplier stopPeriod startIdx endIdx core outHighStop outLowStop');
    }
  }
  return options;
}

/** What {@link cksp} returns, and {@link ckspOpenAndFill} with its stream. */
export interface CkspResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Highest of the recent first high stops; usually plotted as the short stop.
   * `outHighStop[k]` is the value at input bar `begIdx + k`.
   */
  outHighStop: Float64Array<ArrayBuffer>;
  /**
   * Lowest of the recent first low stops; usually plotted as the long stop.
   * `outLowStop[k]` is the value at input bar `begIdx + k`.
   */
  outLowStop: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cksp} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CkspOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ckspLookback(options?: CkspOptions): number {
  const o = ckspOptionsOf('CKSP lookback', options);
  return ckspLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.multiplier, Core.REAL_DEFAULT), orDefault(o.stopPeriod, Core.INTEGER_DEFAULT), coreOf('CKSP lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cksp}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CkspOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ckspDisplayShift(outputIdx: number, options?: CkspOptions): number {
  const o = ckspOptionsOf('CKSP displayShift', options);
  return ckspDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.multiplier, Core.REAL_DEFAULT), orDefault(o.stopPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('CKSP displayShift', o.core));
}
