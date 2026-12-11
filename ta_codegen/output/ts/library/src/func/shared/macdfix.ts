// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import type { macdfix } from '../batch/macdfix.ts';
import type { macdfixOpen, macdfixOpenAndFill } from '../stream/macdfix.ts';

/** @internal */
export function macdfixLookbackPositional(optInSignalPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInSignalPeriod | 0) !== optInSignalPeriod) {
    return -1;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return -1;
  }
  /* The lookback is driven by the signal line output.
   *
   * (must also account for the initial data consume
   *  by the fix 26 period EMA).
   */
  return emaLookbackPositional(26, core) + emaLookbackPositional(optInSignalPeriod, core);
}

/** @internal */
export function macdfixDisplayShiftPositional(optInSignalPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (macdfixLookbackPositional(optInSignalPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['signalPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link macdfix}, {@link macdfixLookback},
 * {@link macdfixDisplayShift}, {@link macdfixOpen} and {@link macdfixOpenAndFill}.
 * Every key is optional: an omitted or `undefined` key takes its default, and a
 * call ignores the keys it has no use for. A key that is not one of these is
 * `TA_BAD_PARAM`.
 */
export interface MacdfixOptions {
  /**
   * Smoothing period for the signal line (default 9; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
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
   * Buffer for `outMacd`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outMacd?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMacdSignal`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMacdSignal?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMacdHist`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMacdHist?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function macdfixOptionsOf(funcName: string, options: MacdfixOptions | undefined): MacdfixOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'signalPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outMacd' && k !== 'outMacdSignal' && k !== 'outMacdHist') {
      unknownOption(funcName, options, k, 'signalPeriod startIdx endIdx core outMacd outMacdSignal outMacdHist');
    }
  }
  return options;
}

/** What {@link macdfix} returns, and {@link macdfixOpenAndFill} with its stream. */
export interface MacdfixResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Fixed EMA12 minus EMA26. `outMacd[k]` is the value at input bar `begIdx + k`. */
  outMacd: Float64Array<ArrayBuffer>;
  /** EMA of the MACD line. `outMacdSignal[k]` is the value at input bar `begIdx + k`. */
  outMacdSignal: Float64Array<ArrayBuffer>;
  /** MACD minus signal. `outMacdHist[k]` is the value at input bar `begIdx + k`. */
  outMacdHist: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link macdfix} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MacdfixOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function macdfixLookback(options?: MacdfixOptions): number {
  const o = macdfixOptionsOf('MACDFIX lookback', options);
  return macdfixLookbackPositional(orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), coreOf('MACDFIX lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link macdfix}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MacdfixOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function macdfixDisplayShift(outputIdx: number, options?: MacdfixOptions): number {
  const o = macdfixOptionsOf('MACDFIX displayShift', options);
  return macdfixDisplayShiftPositional(orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('MACDFIX displayShift', o.core));
}
