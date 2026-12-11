// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { dpo } from '../batch/dpo.ts';
import type { dpoOpen, dpoOpenAndFill } from '../stream/dpo.ts';

/** @internal */
export function dpoLookbackPositional(optInTimePeriod: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  /* The max is load-bearing, not cosmetic. The displaced read reaches back
   * optInTimePeriod/2+1 bars, which exceeds the moving average's own
   * optInTimePeriod-1 at a period of 2, and a bare optInTimePeriod-1 would
   * then read inReal[-1].
   */
  return ((optInTimePeriod - 1) > (((optInTimePeriod / 2) | 0) + 1) ? (optInTimePeriod - 1) : (((optInTimePeriod / 2) | 0) + 1));
}

/** @internal */
export function dpoDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (dpoLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  /* The value computed at a bar detrends the price this many bars back,
   * which is where a chart draws it.
   */
  return (-(((optInTimePeriod / 2) | 0) + 1) | 0);
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link dpo}, {@link dpoLookback}, {@link dpoDisplayShift},
 * {@link dpoOpen} and {@link dpoOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface DpoOptions {
  /**
   * Number of bars spanned by the moving average being removed; the displacement is
   * derived from it (default 20; range 2 to 100000; `Core.INTEGER_DEFAULT` selects
   * the default).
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
export function dpoOptionsOf(funcName: string, options: DpoOptions | undefined): DpoOptions {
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

/** What {@link dpo} returns, and {@link dpoOpenAndFill} with its stream. */
export interface DpoResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Detrended Price Oscillator value, in the units of the input. `values[k]` is the
   * value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link dpo} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DpoOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function dpoLookback(options?: DpoOptions): number {
  const o = dpoOptionsOf('DPO lookback', options);
  return dpoLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('DPO lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link dpo}.
 *
 * The values are never shifted: this describes the drawing only.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DpoOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function dpoDisplayShift(outputIdx: number, options?: DpoOptions): number {
  const o = dpoOptionsOf('DPO displayShift', options);
  return dpoDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('DPO displayShift', o.core));
}
