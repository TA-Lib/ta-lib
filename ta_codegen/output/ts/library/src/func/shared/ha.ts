// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { ha } from '../batch/ha.ts';
import type { haOpen, haOpenAndFill } from '../stream/ha.ts';

/** @internal */
export function haLookbackPositional(core: Core = Core.DEFAULT): number {
  /* 13/9 is 1/ln(2) rounded up: the open is the only state, and it shows
   * the whole first difference at its first bar.
   */
  return core.unstableCount(FuncUnstId.HA, (((((13 * 10) | 0) + 8) / 9) | 0), (((((13 * 19) | 0) + 8) / 9) | 0));
}

/** @internal */
export function haDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 4) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link ha}, {@link haLookback}, {@link haDisplayShift},
 * {@link haOpen} and {@link haOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface HaOptions {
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
   * Buffer for `outHaOpen`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outHaOpen?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outHaHigh`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outHaHigh?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outHaLow`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outHaLow?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outHaClose`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outHaClose?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function haOptionsOf(funcName: string, options: HaOptions | undefined): HaOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outHaOpen' && k !== 'outHaHigh' && k !== 'outHaLow' && k !== 'outHaClose') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outHaOpen outHaHigh outHaLow outHaClose');
    }
  }
  return options;
}

/** What {@link ha} returns, and {@link haOpenAndFill} with its stream. */
export interface HaResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Heikin-Ashi open. `outHaOpen[k]` is the value at input bar `begIdx + k`. */
  outHaOpen: Float64Array<ArrayBuffer>;
  /** Heikin-Ashi high. `outHaHigh[k]` is the value at input bar `begIdx + k`. */
  outHaHigh: Float64Array<ArrayBuffer>;
  /** Heikin-Ashi low. `outHaLow[k]` is the value at input bar `begIdx + k`. */
  outHaLow: Float64Array<ArrayBuffer>;
  /** Heikin-Ashi close. `outHaClose[k]` is the value at input bar `begIdx + k`. */
  outHaClose: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link ha} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HaOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function haLookback(options?: HaOptions): number {
  const o = haOptionsOf('HA lookback', options);
  return haLookbackPositional(coreOf('HA lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link ha}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HaOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function haDisplayShift(outputIdx: number, options?: HaOptions): number {
  const o = haOptionsOf('HA displayShift', options);
  return haDisplayShiftPositional(outputIdx, coreOf('HA displayShift', o.core));
}
