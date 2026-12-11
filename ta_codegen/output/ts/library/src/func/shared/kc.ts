// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { atrLookbackPositional } from '../shared/atr.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import type { kc } from '../batch/kc.ts';
import type { kcOpen, kcOpenAndFill } from '../stream/kc.ts';

/** @internal */
export function kcLookbackPositional(optInTimePeriod: number, optInATRPeriod: number, optInNbDev: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if ((optInATRPeriod | 0) !== optInATRPeriod) {
    return -1;
  }
  if (typeof optInNbDev !== 'number') {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInATRPeriod === Core.INTEGER_DEFAULT) {
    optInATRPeriod = 10;
  } else if (optInATRPeriod < 1 || optInATRPeriod > 100000) {
    return -1;
  }
  if (optInNbDev === Core.REAL_DEFAULT) {
    optInNbDev = 2.0;
  } else if (!(optInNbDev >= Core.REAL_MIN && optInNbDev <= Core.REAL_MAX)) {
    return -1;
  }
  let emaLookback = 0;
  let atrLookback = 0;
  /* A band value needs BOTH the centre line and the ATR at the same bar, so the
   * first valid output is the later of the two lookbacks. Each term is exactly
   * the lookback of the function it comes from and is never restated here, which
   * is what makes KC inherit TA_FUNC_UNST_EMA and TA_FUNC_UNST_ATR from its two
   * callees. Reporting the honest max keeps outBegIdx == lookback (issue #99),
   * which streaming's Open depends on.
   */
  emaLookback = emaLookbackPositional(optInTimePeriod, core);
  atrLookback = atrLookbackPositional(optInATRPeriod, core);
  return (emaLookback > atrLookback) ? emaLookback : atrLookback;
}

/** @internal */
export function kcDisplayShiftPositional(optInTimePeriod: number, optInATRPeriod: number, optInNbDev: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['atrPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['nbDev', Core.REAL_DEFAULT, Core.REAL_MIN, Core.REAL_MAX, 'in -3e37..3e37']] as const;

/**
 * Options of {@link kc}, {@link kcLookback}, {@link kcDisplayShift},
 * {@link kcOpen} and {@link kcOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface KcOptions {
  /**
   * Smoothing period of the typical price moving average (default 20; range 2 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Smoothing period of the Average True Range (default 10; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  atrPeriod?: number | undefined;
  /**
   * Multiplier applied to the Average True Range (default 2; `Core.REAL_DEFAULT`
   * selects the default).
   */
  nbDev?: number | undefined;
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
   * Buffer for `outUpperBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outUpperBand?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMiddleBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMiddleBand?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outLowerBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outLowerBand?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function kcOptionsOf(funcName: string, options: KcOptions | undefined): KcOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'atrPeriod' && k !== 'nbDev' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outUpperBand' && k !== 'outMiddleBand' && k !== 'outLowerBand') {
      unknownOption(funcName, options, k, 'timePeriod atrPeriod nbDev startIdx endIdx core outUpperBand outMiddleBand outLowerBand');
    }
  }
  return options;
}

/** What {@link kc} returns, and {@link kcOpenAndFill} with its stream. */
export interface KcResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Centre line plus the scaled Average True Range. `outUpperBand[k]` is the value
   * at input bar `begIdx + k`.
   */
  outUpperBand: Float64Array<ArrayBuffer>;
  /**
   * Exponential moving average of the typical price. `outMiddleBand[k]` is the value
   * at input bar `begIdx + k`.
   */
  outMiddleBand: Float64Array<ArrayBuffer>;
  /**
   * Centre line minus the scaled Average True Range. `outLowerBand[k]` is the value
   * at input bar `begIdx + k`.
   */
  outLowerBand: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link kc} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KcOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kcLookback(options?: KcOptions): number {
  const o = kcOptionsOf('KC lookback', options);
  return kcLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.atrPeriod, Core.INTEGER_DEFAULT), orDefault(o.nbDev, Core.REAL_DEFAULT), coreOf('KC lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link kc}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KcOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kcDisplayShift(outputIdx: number, options?: KcOptions): number {
  const o = kcOptionsOf('KC displayShift', options);
  return kcDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.atrPeriod, Core.INTEGER_DEFAULT), orDefault(o.nbDev, Core.REAL_DEFAULT), outputIdx, coreOf('KC displayShift', o.core));
}
