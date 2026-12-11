// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { fisher } from '../batch/fisher.ts';
import type { fisherOpen, fisherOpenAndFill } from '../stream/fisher.ts';

/** @internal */
export function fisherLookbackPositional(optInTimePeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  /* The smoothed values of two starts differ by 0.67 times less each bar on
   * any input, 2.5 bars per e-fold, while the limiter treats both alike.
   * The 6 e-folds added to K are the gain from that difference to the
   * outputs, against the largest difference the seed causes: the
   * transform's slope at the limit, 1/(1 - 0.99^2), about 50, times
   * 0.67/(0.67 - 0.5) for its own 0.5 pole, plus a bar for the trigger.
   * Not a bound when the limiter moves one start alone: 0.999 is fed back,
   * and a channel position that stays above 0.986 keeps it there.
   */
  return optInTimePeriod - 1 + core.unstableCount(FuncUnstId.FISHER, (((((5 * (10 + 6)) | 0) + 1) / 2) | 0), (((((5 * (19 + 6)) | 0) + 1) / 2) | 0));
}

/** @internal */
export function fisherDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (fisherLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link fisher}, {@link fisherLookback}, {@link fisherDisplayShift},
 * {@link fisherOpen} and {@link fisherOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface FisherOptions {
  /**
   * Number of bars in the channel the midpoint is located in (default 10; range 2 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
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
   * Buffer for `outFisher`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outFisher?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outTrigger`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outTrigger?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function fisherOptionsOf(funcName: string, options: FisherOptions | undefined): FisherOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outFisher' && k !== 'outTrigger') {
      unknownOption(funcName, options, k, 'timePeriod startIdx endIdx core outFisher outTrigger');
    }
  }
  return options;
}

/** What {@link fisher} returns, and {@link fisherOpenAndFill} with its stream. */
export interface FisherResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Fisher Transform value. `outFisher[k]` is the value at input bar `begIdx + k`. */
  outFisher: Float64Array<ArrayBuffer>;
  /**
   * Fisher value of the previous bar. `outTrigger[k]` is the value at input bar
   * `begIdx + k`.
   */
  outTrigger: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link fisher} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FisherOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function fisherLookback(options?: FisherOptions): number {
  const o = fisherOptionsOf('FISHER lookback', options);
  return fisherLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('FISHER lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link fisher}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FisherOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function fisherDisplayShift(outputIdx: number, options?: FisherOptions): number {
  const o = fisherOptionsOf('FISHER displayShift', options);
  return fisherDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('FISHER displayShift', o.core));
}
