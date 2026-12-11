// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { vidya } from '../batch/vidya.ts';
import type { vidyaOpen, vidyaOpenAndFill } from '../stream/vidya.ts';

/** @internal */
export function vidyaLookbackPositional(optInTimePeriod: number, optInCMOPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if ((optInCMOPeriod | 0) !== optInCMOPeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 12;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInCMOPeriod === Core.INTEGER_DEFAULT) {
    optInCMOPeriod = 9;
  } else if (optInCMOPeriod < 2 || optInCMOPeriod > 100000) {
    return -1;
  }
  let root = 0;
  root = (Math.sqrt(optInCMOPeriod) | 0);
  if (optInTimePeriod === 1) {
    return core.unstableCount(FuncUnstId.VIDYA, 0, 0);
  }
  return optInCMOPeriod + core.unstableCount(FuncUnstId.VIDYA, ((((((((2 * 4) | 0) * (optInTimePeriod + 1)) | 0) * root) | 0) > 100000000) ? 100000000 : ((((((2 * 4) | 0) * (optInTimePeriod + 1)) | 0) * root) | 0)), ((((((((2 * 8) | 0) * (optInTimePeriod + 1)) | 0) * root) | 0) > 100000000) ? 100000000 : ((((((2 * 8) | 0) * (optInTimePeriod + 1)) | 0) * root) | 0)));
}

/** @internal */
export function vidyaDisplayShiftPositional(optInTimePeriod: number, optInCMOPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['cmoPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link vidya}, {@link vidyaLookback}, {@link vidyaDisplayShift},
 * {@link vidyaOpen} and {@link vidyaOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface VidyaOptions {
  /**
   * The EMA length whose alpha the CMO scales (default 12; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Number of trailing price changes in the CMO (default 9; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  cmoPeriod?: number | undefined;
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
export function vidyaOptionsOf(funcName: string, options: VidyaOptions | undefined): VidyaOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'cmoPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod cmoPeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link vidya} returns, and {@link vidyaOpenAndFill} with its stream. */
export interface VidyaResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Variable Index Dynamic Average line. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link vidya} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VidyaOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function vidyaLookback(options?: VidyaOptions): number {
  const o = vidyaOptionsOf('VIDYA lookback', options);
  return vidyaLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.cmoPeriod, Core.INTEGER_DEFAULT), coreOf('VIDYA lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link vidya}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VidyaOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function vidyaDisplayShift(outputIdx: number, options?: VidyaOptions): number {
  const o = vidyaOptionsOf('VIDYA displayShift', options);
  return vidyaDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.cmoPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('VIDYA displayShift', o.core));
}
