// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { vortex } from '../batch/vortex.ts';
import type { vortexOpen, vortexOpenAndFill } from '../stream/vortex.ts';

/** @internal */
export function vortexLookbackPositional(optInTimePeriod: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return -1;
  }
  /* Every per-bar term (TR, |H-prevL|, |L-prevH|) needs the prior bar, so
   * bar 0 is consumed exactly as TA_TRANGE consumes it, and the window then
   * needs optInTimePeriod terms: 1 + (optInTimePeriod - 1) = optInTimePeriod.
   * First valid output index is n, not n-1.
   */
  return optInTimePeriod;
}

/** @internal */
export function vortexDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (vortexLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link vortex}, {@link vortexLookback}, {@link vortexDisplayShift},
 * {@link vortexOpen} and {@link vortexOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface VortexOptions {
  /**
   * Number of bars in the rolling sums (default 14; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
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
   * Buffer for `outPlusVi`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outPlusVi?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMinusVi`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMinusVi?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function vortexOptionsOf(funcName: string, options: VortexOptions | undefined): VortexOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outPlusVi' && k !== 'outMinusVi') {
      unknownOption(funcName, options, k, 'timePeriod startIdx endIdx core outPlusVi outMinusVi');
    }
  }
  return options;
}

/** What {@link vortex} returns, and {@link vortexOpenAndFill} with its stream. */
export interface VortexResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Positive vortex line (+VI). `outPlusVi[k]` is the value at input bar
   * `begIdx + k`.
   */
  outPlusVi: Float64Array<ArrayBuffer>;
  /**
   * Negative vortex line (−VI). `outMinusVi[k]` is the value at input bar
   * `begIdx + k`.
   */
  outMinusVi: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link vortex} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VortexOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function vortexLookback(options?: VortexOptions): number {
  const o = vortexOptionsOf('VORTEX lookback', options);
  return vortexLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('VORTEX lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link vortex}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VortexOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function vortexDisplayShift(outputIdx: number, options?: VortexOptions): number {
  const o = vortexOptionsOf('VORTEX displayShift', options);
  return vortexDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('VORTEX displayShift', o.core));
}
