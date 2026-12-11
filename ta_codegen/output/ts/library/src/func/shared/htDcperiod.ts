// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { htDcperiod } from '../batch/htDcperiod.ts';
import type { htDcperiodOpen, htDcperiodOpenAndFill } from '../stream/htDcperiod.ts';

/** @internal */
export function htDcperiodLookbackPositional(core: Core = Core.DEFAULT): number {
  /* See mama_lookback for an explanation of these */
  return 32 + core.unstableCount(FuncUnstId.HT_DCPERIOD, (80 + ((50 * 4) | 0)), (80 + ((50 * 8) | 0)));
}

/** @internal */
export function htDcperiodDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link htDcperiod}, {@link htDcperiodLookback},
 * {@link htDcperiodDisplayShift}, {@link htDcperiodOpen} and
 * {@link htDcperiodOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface HtDcperiodOptions {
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
export function htDcperiodOptionsOf(funcName: string, options: HtDcperiodOptions | undefined): HtDcperiodOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outReal');
    }
  }
  return options;
}

/**
 * What {@link htDcperiod} returns, and {@link htDcperiodOpenAndFill} with its
 * stream.
 */
export interface HtDcperiodResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Smoothed dominant cycle period in bars. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link htDcperiod} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HtDcperiodOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function htDcperiodLookback(options?: HtDcperiodOptions): number {
  const o = htDcperiodOptionsOf('HT_DCPERIOD lookback', options);
  return htDcperiodLookbackPositional(coreOf('HT_DCPERIOD lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link htDcperiod}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HtDcperiodOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function htDcperiodDisplayShift(outputIdx: number, options?: HtDcperiodOptions): number {
  const o = htDcperiodOptionsOf('HT_DCPERIOD displayShift', options);
  return htDcperiodDisplayShiftPositional(outputIdx, coreOf('HT_DCPERIOD displayShift', o.core));
}
