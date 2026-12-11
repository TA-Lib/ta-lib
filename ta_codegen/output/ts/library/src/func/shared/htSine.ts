// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { htSine } from '../batch/htSine.ts';
import type { htSineOpen, htSineOpenAndFill } from '../stream/htSine.ts';

/** @internal */
export function htSineLookbackPositional(core: Core = Core.DEFAULT): number {
  /* 31 input are skip
   * +32 output are skip to account for misc lookback
   * ---
   *  63 Total Lookback
   *
   * 31 is for being compatible with Tradestation.
   * See mama_lookback for an explanation of the "32".
   */
  return 63 + core.unstableCount(FuncUnstId.HT_SINE, (80 + ((50 * 4) | 0)), (80 + ((50 * 8) | 0)));
}

/** @internal */
export function htSineDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link htSine}, {@link htSineLookback}, {@link htSineDisplayShift},
 * {@link htSineOpen} and {@link htSineOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface HtSineOptions {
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
   * Buffer for `outSine`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outSine?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outLeadSine`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outLeadSine?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function htSineOptionsOf(funcName: string, options: HtSineOptions | undefined): HtSineOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outSine' && k !== 'outLeadSine') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outSine outLeadSine');
    }
  }
  return options;
}

/** What {@link htSine} returns, and {@link htSineOpenAndFill} with its stream. */
export interface HtSineResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Sine of the dominant-cycle phase. `outSine[k]` is the value at input bar
   * `begIdx + k`.
   */
  outSine: Float64Array<ArrayBuffer>;
  /**
   * Sine of the phase advanced 45 degrees (lead). `outLeadSine[k]` is the value at
   * input bar `begIdx + k`.
   */
  outLeadSine: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link htSine} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HtSineOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function htSineLookback(options?: HtSineOptions): number {
  const o = htSineOptionsOf('HT_SINE lookback', options);
  return htSineLookbackPositional(coreOf('HT_SINE lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link htSine}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HtSineOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function htSineDisplayShift(outputIdx: number, options?: HtSineOptions): number {
  const o = htSineOptionsOf('HT_SINE displayShift', options);
  return htSineDisplayShiftPositional(outputIdx, coreOf('HT_SINE displayShift', o.core));
}
