// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { aroon } from '../batch/aroon.ts';
import type { aroonOpen, aroonOpenAndFill } from '../stream/aroon.ts';

/** @internal */
export function aroonLookbackPositional(optInTimePeriod: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  return optInTimePeriod;
}

/** @internal */
export function aroonDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (aroonLookbackPositional(optInTimePeriod, core) < 0) {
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
 * Options of {@link aroon}, {@link aroonLookback}, {@link aroonDisplayShift},
 * {@link aroonOpen} and {@link aroonOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface AroonOptions {
  /**
   * Lookback window length (default 14; range 2 to 100000; `Core.INTEGER_DEFAULT`
   * selects the default).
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
   * Buffer for `outAroonDown`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outAroonDown?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outAroonUp`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outAroonUp?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function aroonOptionsOf(funcName: string, options: AroonOptions | undefined): AroonOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outAroonDown' && k !== 'outAroonUp') {
      unknownOption(funcName, options, k, 'timePeriod startIdx endIdx core outAroonDown outAroonUp');
    }
  }
  return options;
}

/** What {@link aroon} returns, and {@link aroonOpenAndFill} with its stream. */
export interface AroonResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Recency of the lowest low (100 = it is the current bar, decaying as it ages).
   * `outAroonDown[k]` is the value at input bar `begIdx + k`.
   */
  outAroonDown: Float64Array<ArrayBuffer>;
  /**
   * Recency of the highest high (100 = it is the current bar, decaying as it ages).
   * `outAroonUp[k]` is the value at input bar `begIdx + k`.
   */
  outAroonUp: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link aroon} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AroonOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function aroonLookback(options?: AroonOptions): number {
  const o = aroonOptionsOf('AROON lookback', options);
  return aroonLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('AROON lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link aroon}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AroonOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function aroonDisplayShift(outputIdx: number, options?: AroonOptions): number {
  const o = aroonOptionsOf('AROON displayShift', options);
  return aroonDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('AROON displayShift', o.core));
}
