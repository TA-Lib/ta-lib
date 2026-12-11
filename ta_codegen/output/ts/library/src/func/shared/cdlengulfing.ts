// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { cdlengulfing } from '../batch/cdlengulfing.ts';
import type { cdlengulfingOpen, cdlengulfingOpenAndFill } from '../stream/cdlengulfing.ts';

/** @internal */
export function cdlengulfingLookbackPositional(_core: Core = Core.DEFAULT): number {
  return 2;
}

/** @internal */
export function cdlengulfingDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link cdlengulfing}, {@link cdlengulfingLookback},
 * {@link cdlengulfingDisplayShift}, {@link cdlengulfingOpen} and
 * {@link cdlengulfingOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface CdlengulfingOptions {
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
export function cdlengulfingOptionsOf(funcName: string, options: CdlengulfingOptions | undefined): CdlengulfingOptions {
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
 * What {@link cdlengulfing} returns, and {@link cdlengulfingOpenAndFill} with its
 * stream.
 */
export interface CdlengulfingResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * +100/+80 (bullish, white engulfs black), -100/-80 (bearish, black engulfs
   * white), 0 otherwise. Magnitude 100 when the second body strictly engulfs both
   * ends; 80 when the bodies share an exact endpoint (open\[i]==close\[i-1] or
   * close\[i]==open\[i-1]). `values[k]` is the value at input bar `begIdx + k`.
   */
  values: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cdlengulfing} consumes before its first
 * value: the index of the first bar with a value when the whole series is
 * requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdlengulfingOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlengulfingLookback(options?: CdlengulfingOptions): number {
  const o = cdlengulfingOptionsOf('CDLENGULFING lookback', options);
  return cdlengulfingLookbackPositional(coreOf('CDLENGULFING lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cdlengulfing}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdlengulfingOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlengulfingDisplayShift(outputIdx: number, options?: CdlengulfingOptions): number {
  const o = cdlengulfingOptionsOf('CDLENGULFING displayShift', options);
  return cdlengulfingDisplayShiftPositional(outputIdx, coreOf('CDLENGULFING displayShift', o.core));
}
