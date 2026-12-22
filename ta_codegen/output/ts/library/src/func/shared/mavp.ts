// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import type { mavp } from '../batch/mavp.ts';
import type { mavpOpen, mavpOpenAndFill } from '../stream/mavp.ts';

/** @internal */
export function mavpLookbackPositional(optInMinPeriod: number, optInMaxPeriod: number, optInMAType: MAType | typeof Core.INTEGER_DEFAULT, core: Core = Core.DEFAULT): number {
  if ((optInMinPeriod | 0) !== optInMinPeriod) {
    return -1;
  }
  if ((optInMaxPeriod | 0) !== optInMaxPeriod) {
    return -1;
  }
  if ((optInMAType | 0) !== optInMAType) {
    return -1;
  }
  if (optInMinPeriod === Core.INTEGER_DEFAULT) {
    optInMinPeriod = 2;
  } else if (optInMinPeriod < 1 || optInMinPeriod > 10000) {
    return -1;
  }
  if (optInMaxPeriod === Core.INTEGER_DEFAULT) {
    optInMaxPeriod = 30;
  } else if (optInMaxPeriod < 1 || optInMaxPeriod > 10000) {
    return -1;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return -1;
  }
  /* The same cross-parameter constraint mavp() rejects on. Each period is in
   * range on its own, so no prologue check can catch it, and without this the
   * lookback answers a usable number for a call that cannot run.
   */
  if (optInMinPeriod > optInMaxPeriod) {
    return -1;
  }
  return maLookbackPositional(optInMaxPeriod, (optInMAType as MAType), core);
}

/** @internal */
export function mavpDisplayShiftPositional(optInMinPeriod: number, optInMaxPeriod: number, optInMAType: MAType | typeof Core.INTEGER_DEFAULT, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (mavpLookbackPositional(optInMinPeriod, optInMaxPeriod, optInMAType, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['minPeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['maxPeriod', Core.INTEGER_DEFAULT, 1, 10000, 'in 1..10000'], ['maType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType']] as const;

/**
 * Options of {@link mavp}, {@link mavpLookback}, {@link mavpDisplayShift},
 * {@link mavpOpen} and {@link mavpOpenAndFill}. Every key is optional: an omitted
 * or `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface MavpOptions {
  /**
   * Lower clamp for the per-bar period (default 2; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  minPeriod?: number | undefined;
  /**
   * Upper clamp for the per-bar period (default 30; range 1 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  maxPeriod?: number | undefined;
  /**
   * Moving-average type applied (default `MAType.SMA`; values: 0=SMA, 1=EMA, 2=WMA,
   * 3=DEMA, 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT,
   * 12=ZLEMA, 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF, 17=USF; `Core.INTEGER_DEFAULT` or
   * `MAType.DEFAULT` selects the default).
   */
  maType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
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
export function mavpOptionsOf(funcName: string, options: MavpOptions | undefined): MavpOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'minPeriod' && k !== 'maxPeriod' && k !== 'maType' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'minPeriod maxPeriod maType startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link mavp} returns, and {@link mavpOpenAndFill} with its stream. */
export interface MavpResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * variable-period moving average. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link mavp} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MavpOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function mavpLookback(options?: MavpOptions): number {
  const o = mavpOptionsOf('MAVP lookback', options);
  return mavpLookbackPositional(orDefault(o.minPeriod, Core.INTEGER_DEFAULT), orDefault(o.maxPeriod, Core.INTEGER_DEFAULT), orDefault(o.maType, Core.INTEGER_DEFAULT), coreOf('MAVP lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link mavp}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MavpOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function mavpDisplayShift(outputIdx: number, options?: MavpOptions): number {
  const o = mavpOptionsOf('MAVP displayShift', options);
  return mavpDisplayShiftPositional(orDefault(o.minPeriod, Core.INTEGER_DEFAULT), orDefault(o.maxPeriod, Core.INTEGER_DEFAULT), orDefault(o.maType, Core.INTEGER_DEFAULT), outputIdx, coreOf('MAVP displayShift', o.core));
}
