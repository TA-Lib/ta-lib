// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { percentrankLookbackPositional } from '../shared/percentrank.ts';
import { rocpLookbackPositional } from '../shared/rocp.ts';
import { rsiLookbackPositional } from '../shared/rsi.ts';
import type { crsi } from '../batch/crsi.ts';
import type { crsiOpen, crsiOpenAndFill } from '../stream/crsi.ts';

/** @internal */
export function crsiLookbackPositional(optInTimePeriod: number, optInStreakPeriod: number, optInRankPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if ((optInStreakPeriod | 0) !== optInStreakPeriod) {
    return -1;
  }
  if ((optInRankPeriod | 0) !== optInRankPeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 3;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInStreakPeriod === Core.INTEGER_DEFAULT) {
    optInStreakPeriod = 2;
  } else if (optInStreakPeriod < 2 || optInStreakPeriod > 100000) {
    return -1;
  }
  if (optInRankPeriod === Core.INTEGER_DEFAULT) {
    optInRankPeriod = 100;
  } else if (optInRankPeriod < 2 || optInRankPeriod > 10000) {
    return -1;
  }
  let retValue = 0;
  retValue = rsiLookbackPositional(optInTimePeriod, core);
  retValue = (retValue > (rsiLookbackPositional(optInStreakPeriod, core) + 1) ? retValue : (rsiLookbackPositional(optInStreakPeriod, core) + 1));
  retValue = (retValue > (percentrankLookbackPositional(optInRankPeriod, core) + rocpLookbackPositional(1, core)) ? retValue : (percentrankLookbackPositional(optInRankPeriod, core) + rocpLookbackPositional(1, core)));
  return retValue;
}

/** @internal */
export function crsiDisplayShiftPositional(optInTimePeriod: number, optInStreakPeriod: number, optInRankPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (crsiLookbackPositional(optInTimePeriod, optInStreakPeriod, optInRankPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['streakPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['rankPeriod', Core.INTEGER_DEFAULT, 2, 10000, 'in 2..10000']] as const;

/**
 * Options of {@link crsi}, {@link crsiLookback}, {@link crsiDisplayShift},
 * {@link crsiOpen} and {@link crsiOpenAndFill}. Every key is optional: an omitted
 * or `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface CrsiOptions {
  /**
   * Period of the RSI of the closes (default 3; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Period of the RSI of the up/down streak (default 2; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  streakPeriod?: number | undefined;
  /**
   * Number of earlier one-bar returns each return is ranked against (default 100;
   * range 2 to 10000; `Core.INTEGER_DEFAULT` selects the default).
   */
  rankPeriod?: number | undefined;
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
export function crsiOptionsOf(funcName: string, options: CrsiOptions | undefined): CrsiOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'streakPeriod' && k !== 'rankPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod streakPeriod rankPeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link crsi} returns, and {@link crsiOpenAndFill} with its stream. */
export interface CrsiResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The averaged reading, 0 to 100. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link crsi} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CrsiOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function crsiLookback(options?: CrsiOptions): number {
  const o = crsiOptionsOf('CRSI lookback', options);
  return crsiLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.streakPeriod, Core.INTEGER_DEFAULT), orDefault(o.rankPeriod, Core.INTEGER_DEFAULT), coreOf('CRSI lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link crsi}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CrsiOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function crsiDisplayShift(outputIdx: number, options?: CrsiOptions): number {
  const o = crsiOptionsOf('CRSI displayShift', options);
  return crsiDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.streakPeriod, Core.INTEGER_DEFAULT), orDefault(o.rankPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('CRSI displayShift', o.core));
}
