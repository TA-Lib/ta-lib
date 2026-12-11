// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import type { kvo } from '../batch/kvo.ts';
import type { kvoOpen, kvoOpenAndFill } from '../stream/kvo.ts';

/** @internal */
export function kvoLookbackPositional(optInFastPeriod: number, optInSlowPeriod: number, optInSignalPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInFastPeriod | 0) !== optInFastPeriod) {
    return -1;
  }
  if ((optInSlowPeriod | 0) !== optInSlowPeriod) {
    return -1;
  }
  if ((optInSignalPeriod | 0) !== optInSignalPeriod) {
    return -1;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 34;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return -1;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 55;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return -1;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 13;
  } else if (optInSignalPeriod < 2 || optInSignalPeriod > 100000) {
    return -1;
  }
  let longestPeriod = 0;
  /* The three EMAs seed on one bar, so one EMA lookback of the longest
   * covers all three. The 1 is the reference bar before it.
   */
  longestPeriod = optInFastPeriod;
  if (optInSlowPeriod > longestPeriod) {
    longestPeriod = optInSlowPeriod;
  }
  if (optInSignalPeriod > longestPeriod) {
    longestPeriod = optInSignalPeriod;
  }
  return 1 + emaLookbackPositional(longestPeriod, core) + ((core.unstableCount(FuncUnstId.EMA, 1, 1) != core.unstableCount(FuncUnstId.EMA, 0, 0)) ? (core.unstableCount(FuncUnstId.EMA, ((((optInFastPeriod > (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod) ? optInFastPeriod : (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod)) > 1) ? ((((((((((4 * 10) | 0) + 23) / 3) | 0) * (optInFastPeriod > (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod) ? optInFastPeriod : (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod))) | 0) + 1) / 2) | 0) : 0) - (((optInFastPeriod > (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod) ? optInFastPeriod : (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod)) > 1) ? (((((10 * (optInFastPeriod > (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod) ? optInFastPeriod : (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod))) | 0) + 1) / 2) | 0) : 0)), ((((optInFastPeriod > (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod) ? optInFastPeriod : (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod)) > 1) ? ((((((((((4 * 19) | 0) + 23) / 3) | 0) * (optInFastPeriod > (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod) ? optInFastPeriod : (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod))) | 0) + 1) / 2) | 0) : 0) - (((optInFastPeriod > (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod) ? optInFastPeriod : (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod)) > 1) ? (((((19 * (optInFastPeriod > (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod) ? optInFastPeriod : (optInSlowPeriod > optInSignalPeriod ? optInSlowPeriod : optInSignalPeriod))) | 0) + 1) / 2) | 0) : 0))) - core.unstableCount(FuncUnstId.EMA, 0, 0)) : 0);
}

/** @internal */
export function kvoDisplayShiftPositional(optInFastPeriod: number, optInSlowPeriod: number, optInSignalPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['fastPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['slowPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['signalPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link kvo}, {@link kvoLookback}, {@link kvoDisplayShift},
 * {@link kvoOpen} and {@link kvoOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface KvoOptions {
  /**
   * Period of the faster smoothing of the volume force (default 34; range 2 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  fastPeriod?: number | undefined;
  /**
   * Period of the slower smoothing of the volume force (default 55; range 2 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  slowPeriod?: number | undefined;
  /**
   * Smoothing period of the trigger line (default 13; range 2 to 100000;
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
   * Buffer for `outKvo`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outKvo?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outKvoSignal`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outKvoSignal?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function kvoOptionsOf(funcName: string, options: KvoOptions | undefined): KvoOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'fastPeriod' && k !== 'slowPeriod' && k !== 'signalPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outKvo' && k !== 'outKvoSignal') {
      unknownOption(funcName, options, k, 'fastPeriod slowPeriod signalPeriod startIdx endIdx core outKvo outKvoSignal');
    }
  }
  return options;
}

/** What {@link kvo} returns, and {@link kvoOpenAndFill} with its stream. */
export interface KvoResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Klinger Volume Oscillator. `outKvo[k]` is the value at input bar `begIdx + k`. */
  outKvo: Float64Array<ArrayBuffer>;
  /**
   * Trigger line, an exponential average of the oscillator. `outKvoSignal[k]` is the
   * value at input bar `begIdx + k`.
   */
  outKvoSignal: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link kvo} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KvoOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kvoLookback(options?: KvoOptions): number {
  const o = kvoOptionsOf('KVO lookback', options);
  return kvoLookbackPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), coreOf('KVO lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link kvo}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KvoOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kvoDisplayShift(outputIdx: number, options?: KvoOptions): number {
  const o = kvoOptionsOf('KVO displayShift', options);
  return kvoDisplayShiftPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('KVO displayShift', o.core));
}
