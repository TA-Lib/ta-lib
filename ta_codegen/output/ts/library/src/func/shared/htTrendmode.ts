// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { htTrendmode } from '../batch/htTrendmode.ts';
import type { htTrendmodeOpen, htTrendmodeOpenAndFill } from '../stream/htTrendmode.ts';

/** @internal */
export function htTrendmodeLookbackPositional(core: Core = Core.DEFAULT): number {
  /* 31 input are skip
   * +32 output are skip to account for misc lookback
   * ---
   *  63 Total Lookback
   *
   * 31 is for being compatible with Tradestation.
   * See mama_lookback for an explanation of the "32".
   *
   * The flag of two starts is equal or not, at either level: the Auto count
   * buys a rarer late disagreement.
   */
  return 63 + core.unstableCount(FuncUnstId.HT_TRENDMODE, 120 + ((20 * 4) | 0), 120 + ((20 * 8) | 0));
}

/** @internal */
export function htTrendmodeDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link htTrendmode}, {@link htTrendmodeLookback},
 * {@link htTrendmodeDisplayShift}, {@link htTrendmodeOpen} and
 * {@link htTrendmodeOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface HtTrendmodeOptions {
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
   * buffer or with an input.
   */
  outInteger?: Int32Array<ArrayBuffer> | undefined;
}

/** @internal */
export function htTrendmodeOptionsOf(funcName: string, options: HtTrendmodeOptions | undefined): HtTrendmodeOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outInteger') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outInteger');
    }
  }
  return options;
}

/**
 * What {@link htTrendmode} returns, and {@link htTrendmodeOpenAndFill} with its
 * stream.
 */
export interface HtTrendmodeResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * 1 = trend mode, 0 = cycle mode. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link htTrendmode} consumes before its first
 * value: the index of the first bar with a value when the whole series is
 * requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HtTrendmodeOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function htTrendmodeLookback(options?: HtTrendmodeOptions): number {
  const o = htTrendmodeOptionsOf('HT_TRENDMODE lookback', options);
  return htTrendmodeLookbackPositional(coreOf('HT_TRENDMODE lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link htTrendmode}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HtTrendmodeOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function htTrendmodeDisplayShift(outputIdx: number, options?: HtTrendmodeOptions): number {
  const o = htTrendmodeOptionsOf('HT_TRENDMODE displayShift', options);
  return htTrendmodeDisplayShiftPositional(outputIdx, coreOf('HT_TRENDMODE displayShift', o.core));
}
