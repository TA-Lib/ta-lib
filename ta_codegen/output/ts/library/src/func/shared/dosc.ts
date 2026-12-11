// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { rsiLookbackPositional } from '../shared/rsi.ts';
import { smaLookbackPositional } from '../shared/sma.ts';
import type { dosc } from '../batch/dosc.ts';
import type { doscOpen, doscOpenAndFill } from '../stream/dosc.ts';

/** @internal */
export function doscLookbackPositional(optInTimePeriod: number, optInFirstPeriod: number, optInSecondPeriod: number, optInSignalPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if ((optInFirstPeriod | 0) !== optInFirstPeriod) {
    return -1;
  }
  if ((optInSecondPeriod | 0) !== optInSecondPeriod) {
    return -1;
  }
  if ((optInSignalPeriod | 0) !== optInSignalPeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInFirstPeriod === Core.INTEGER_DEFAULT) {
    optInFirstPeriod = 5;
  } else if (optInFirstPeriod < 2 || optInFirstPeriod > 100000) {
    return -1;
  }
  if (optInSecondPeriod === Core.INTEGER_DEFAULT) {
    optInSecondPeriod = 3;
  } else if (optInSecondPeriod < 2 || optInSecondPeriod > 100000) {
    return -1;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 2 || optInSignalPeriod > 100000) {
    return -1;
  }
  /* Keep every term a callee's lookback call: that is how DOSC inherits
   * TA_FUNC_UNST_RSI and TA_FUNC_UNST_EMA with no id of its own. The EMA
   * term counts twice, once per smoothing stage.
   */
  return rsiLookbackPositional(optInTimePeriod, core) + emaLookbackPositional(optInFirstPeriod, core) + emaLookbackPositional(optInSecondPeriod, core) + smaLookbackPositional(optInSignalPeriod, core);
}

/** @internal */
export function doscDisplayShiftPositional(optInTimePeriod: number, optInFirstPeriod: number, optInSecondPeriod: number, optInSignalPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (doscLookbackPositional(optInTimePeriod, optInFirstPeriod, optInSecondPeriod, optInSignalPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['firstPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['secondPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['signalPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link dosc}, {@link doscLookback}, {@link doscDisplayShift},
 * {@link doscOpen} and {@link doscOpenAndFill}. Every key is optional: an omitted
 * or `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface DoscOptions {
  /**
   * Period of the RSI (default 14; range 2 to 100000; `Core.INTEGER_DEFAULT` selects
   * the default).
   */
  timePeriod?: number | undefined;
  /**
   * Period of the first smoothing, applied to the RSI (default 5; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  firstPeriod?: number | undefined;
  /**
   * Period of the second smoothing, applied to the first (default 3; range 2 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  secondPeriod?: number | undefined;
  /**
   * Period of the simple average subtracted from the smoothed line (default 9; range
   * 2 to 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  signalPeriod?: number | undefined;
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
export function doscOptionsOf(funcName: string, options: DoscOptions | undefined): DoscOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'firstPeriod' && k !== 'secondPeriod' && k !== 'signalPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod firstPeriod secondPeriod signalPeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link dosc} returns, and {@link doscOpenAndFill} with its stream. */
export interface DoscResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Derivative Oscillator, in RSI points, centred on zero. `values[k]` is the value
   * at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link dosc} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DoscOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function doscLookback(options?: DoscOptions): number {
  const o = doscOptionsOf('DOSC lookback', options);
  return doscLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.firstPeriod, Core.INTEGER_DEFAULT), orDefault(o.secondPeriod, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), coreOf('DOSC lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link dosc}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DoscOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function doscDisplayShift(outputIdx: number, options?: DoscOptions): number {
  const o = doscOptionsOf('DOSC displayShift', options);
  return doscDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.firstPeriod, Core.INTEGER_DEFAULT), orDefault(o.secondPeriod, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('DOSC displayShift', o.core));
}
