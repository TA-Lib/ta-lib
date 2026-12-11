// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { fractal } from '../batch/fractal.ts';
import type { fractalOpen, fractalOpenAndFill } from '../stream/fractal.ts';

/** @internal */
export function fractalLookbackPositional(optInLeftBars: number, optInRightBars: number, _core: Core = Core.DEFAULT): number {
  if ((optInLeftBars | 0) !== optInLeftBars) {
    return -1;
  }
  if ((optInRightBars | 0) !== optInRightBars) {
    return -1;
  }
  if (optInLeftBars === Core.INTEGER_DEFAULT) {
    optInLeftBars = 2;
  } else if (optInLeftBars < 1 || optInLeftBars > 100000) {
    return -1;
  }
  if (optInRightBars === Core.INTEGER_DEFAULT) {
    optInRightBars = 2;
  } else if (optInRightBars < 1 || optInRightBars > 100000) {
    return -1;
  }
  return optInLeftBars + optInRightBars;
}

/** @internal */
export function fractalDisplayShiftPositional(optInLeftBars: number, optInRightBars: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (fractalLookbackPositional(optInLeftBars, optInRightBars, core) < 0) {
    return -2147483648;
  }
  if (optInLeftBars === Core.INTEGER_DEFAULT) {
    optInLeftBars = 2;
  } else if (optInLeftBars < 1 || optInLeftBars > 100000) {
    return -2147483648;
  }
  if (optInRightBars === Core.INTEGER_DEFAULT) {
    optInRightBars = 2;
  } else if (optInRightBars < 1 || optInRightBars > 100000) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  /* The flag written at a bar names the pivot this many bars back, which is
   * where a chart draws it.
   */
  return (-optInRightBars | 0);
}

/** @internal */
export const PARAM_RANGES = [['leftBars', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['rightBars', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link fractal}, {@link fractalLookback},
 * {@link fractalDisplayShift}, {@link fractalOpen} and {@link fractalOpenAndFill}.
 * Every key is optional: an omitted or `undefined` key takes its default, and a
 * call ignores the keys it has no use for. A key that is not one of these is
 * `TA_BAD_PARAM`.
 */
export interface FractalOptions {
  /**
   * Bars before the pivot that it must strictly dominate (default 2; range 1 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  leftBars?: number | undefined;
  /**
   * Bars after the pivot that it must strictly dominate, and the delay before the
   * verdict is reported (default 2; range 1 to 100000; `Core.INTEGER_DEFAULT`
   * selects the default).
   */
  rightBars?: number | undefined;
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
   * Buffer for `outSwingHigh`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input.
   */
  outSwingHigh?: Int32Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outSwingLow`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input.
   */
  outSwingLow?: Int32Array<ArrayBuffer> | undefined;
}

/** @internal */
export function fractalOptionsOf(funcName: string, options: FractalOptions | undefined): FractalOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'leftBars' && k !== 'rightBars' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outSwingHigh' && k !== 'outSwingLow') {
      unknownOption(funcName, options, k, 'leftBars rightBars startIdx endIdx core outSwingHigh outSwingLow');
    }
  }
  return options;
}

/** What {@link fractal} returns, and {@link fractalOpenAndFill} with its stream. */
export interface FractalResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * 100 when the bar `rightBars` back is a strict swing high, 0 otherwise.
   * `outSwingHigh[k]` is the value at input bar `begIdx + k`.
   */
  outSwingHigh: Int32Array<ArrayBuffer>;
  /**
   * 100 when the bar `rightBars` back is a strict swing low, 0 otherwise.
   * `outSwingLow[k]` is the value at input bar `begIdx + k`.
   */
  outSwingLow: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link fractal} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FractalOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function fractalLookback(options?: FractalOptions): number {
  const o = fractalOptionsOf('FRACTAL lookback', options);
  return fractalLookbackPositional(orDefault(o.leftBars, Core.INTEGER_DEFAULT), orDefault(o.rightBars, Core.INTEGER_DEFAULT), coreOf('FRACTAL lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link fractal}.
 *
 * The values are never shifted: this describes the drawing only.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FractalOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function fractalDisplayShift(outputIdx: number, options?: FractalOptions): number {
  const o = fractalOptionsOf('FRACTAL displayShift', options);
  return fractalDisplayShiftPositional(orDefault(o.leftBars, Core.INTEGER_DEFAULT), orDefault(o.rightBars, Core.INTEGER_DEFAULT), outputIdx, coreOf('FRACTAL displayShift', o.core));
}
