// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { frama } from '../batch/frama.ts';
import type { framaOpen, framaOpenAndFill } from '../stream/frama.ts';

/** @internal */
export function framaLookbackPositional(optInTimePeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 16;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  let root = 0;
  root = (Math.sqrt(optInTimePeriod) | 0);
  /* The range check cannot demand an even period; without this the lookback
   * answers a usable number for a call that cannot run.
   */
  if (((optInTimePeriod % 2) | 0) !== 0) {
    return -1;
  }
  return optInTimePeriod + core.unstableCount(FuncUnstId.FRAMA, ((((((((9 * (4 + 4)) | 0) * (root + 2)) | 0) / 2) | 0) < ((99 * 10) | 0)) ? ((((((9 * (4 + 4)) | 0) * (root + 2)) | 0) / 2) | 0) : ((99 * 10) | 0)), ((((((((9 * (8 + 4)) | 0) * (root + 2)) | 0) / 2) | 0) < ((99 * 19) | 0)) ? ((((((9 * (8 + 4)) | 0) * (root + 2)) | 0) / 2) | 0) : ((99 * 19) | 0)));
}

/** @internal */
export function framaDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (framaLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link frama}, {@link framaLookback}, {@link framaDisplayShift},
 * {@link framaOpen} and {@link framaOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface FramaOptions {
  /**
   * Number of bars in the window, split into two equal halves (default 16; range 2
   * to 100000; `Core.INTEGER_DEFAULT` selects the default).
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
export function framaOptionsOf(funcName: string, options: FramaOptions | undefined): FramaOptions {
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

/** What {@link frama} returns, and {@link framaOpenAndFill} with its stream. */
export interface FramaResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Adaptive moving average line. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link frama} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FramaOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function framaLookback(options?: FramaOptions): number {
  const o = framaOptionsOf('FRAMA lookback', options);
  return framaLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('FRAMA lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link frama}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FramaOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function framaDisplayShift(outputIdx: number, options?: FramaOptions): number {
  const o = framaOptionsOf('FRAMA displayShift', options);
  return framaDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('FRAMA displayShift', o.core));
}
