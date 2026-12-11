// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { linearregLookbackPositional } from '../shared/linearreg.ts';
import { midpriceLookbackPositional } from '../shared/midprice.ts';
import { smaLookbackPositional } from '../shared/sma.ts';
import { stddevLookbackPositional } from '../shared/stddev.ts';
import { trangeLookbackPositional } from '../shared/trange.ts';
import type { sqzmom } from '../batch/sqzmom.ts';
import type { sqzmomOpen, sqzmomOpenAndFill } from '../stream/sqzmom.ts';

/** @internal */
export function sqzmomLookbackPositional(optInBBPeriod: number, optInNbDev: number, optInKCPeriod: number, optInFactorWide: number, optInFactorNormal: number, optInFactorNarrow: number, core: Core = Core.DEFAULT): number {
  if ((optInBBPeriod | 0) !== optInBBPeriod) {
    return -1;
  }
  if (typeof optInNbDev !== 'number') {
    return -1;
  }
  if ((optInKCPeriod | 0) !== optInKCPeriod) {
    return -1;
  }
  if (typeof optInFactorWide !== 'number') {
    return -1;
  }
  if (typeof optInFactorNormal !== 'number') {
    return -1;
  }
  if (typeof optInFactorNarrow !== 'number') {
    return -1;
  }
  if (optInBBPeriod === Core.INTEGER_DEFAULT) {
    optInBBPeriod = 20;
  } else if (optInBBPeriod < 2 || optInBBPeriod > 100000) {
    return -1;
  }
  if (optInNbDev === Core.REAL_DEFAULT) {
    optInNbDev = 2.0;
  } else if (!(optInNbDev >= 0e0 && optInNbDev <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInKCPeriod === Core.INTEGER_DEFAULT) {
    optInKCPeriod = 20;
  } else if (optInKCPeriod < 2 || optInKCPeriod > 100000) {
    return -1;
  }
  if (optInFactorWide === Core.REAL_DEFAULT) {
    optInFactorWide = 2.0;
  } else if (!(optInFactorWide >= 0e0 && optInFactorWide <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInFactorNormal === Core.REAL_DEFAULT) {
    optInFactorNormal = 1.5;
  } else if (!(optInFactorNormal >= 0e0 && optInFactorNormal <= Core.REAL_MAX)) {
    return -1;
  }
  if (optInFactorNarrow === Core.REAL_DEFAULT) {
    optInFactorNarrow = 1.0;
  } else if (!(optInFactorNarrow >= 0e0 && optInFactorNarrow <= Core.REAL_MAX)) {
    return -1;
  }
  let lookbackTotal = 0;
  let leg = 0;
  /* The range check cannot order the three factors; without this the lookback
   * answers a usable number for a call that cannot run.
   */
  if (optInFactorNormal > optInFactorWide || optInFactorNarrow > optInFactorNormal) {
    return -1;
  }
  /* Three chains reach the first bar at which both outputs exist, and the
   * first output is the longest of them:
   *
   *   bands        sma(b) / stddev(b)           = b-1
   *   compression  trange -> sma(k)             = 1 + (k-1) = k
   *   momentum     midprice(k) -> linearreg(k)  = (k-1) + (k-1) = 2(k-1)
   *
   * The Keltner centre, sma(k) on the close, is k-1 and never dominates the
   * momentum chain it also feeds. At b = k = 20 the three read 19, 20 and 38,
   * which is where pandas, ta4j and trading-signals put their first value.
   * The factors scale a band that already exists, so they do not enter.
   */
  lookbackTotal = smaLookbackPositional(optInBBPeriod, core);
  leg = stddevLookbackPositional(optInBBPeriod, 1.0, core);
  if (leg > lookbackTotal) {
    lookbackTotal = leg;
  }
  leg = trangeLookbackPositional(core) + smaLookbackPositional(optInKCPeriod, core);
  if (leg > lookbackTotal) {
    lookbackTotal = leg;
  }
  leg = midpriceLookbackPositional(optInKCPeriod, core) + linearregLookbackPositional(optInKCPeriod, core);
  if (leg > lookbackTotal) {
    lookbackTotal = leg;
  }
  return lookbackTotal;
}

/** @internal */
export function sqzmomDisplayShiftPositional(optInBBPeriod: number, optInNbDev: number, optInKCPeriod: number, optInFactorWide: number, optInFactorNormal: number, optInFactorNarrow: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (sqzmomLookbackPositional(optInBBPeriod, optInNbDev, optInKCPeriod, optInFactorWide, optInFactorNormal, optInFactorNarrow, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['bbPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['nbDev', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['kcPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['factorWide', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['factorNormal', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37'], ['factorNarrow', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37']] as const;

/**
 * Options of {@link sqzmom}, {@link sqzmomLookback}, {@link sqzmomDisplayShift},
 * {@link sqzmomOpen} and {@link sqzmomOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface SqzmomOptions {
  /**
   * Number of bars in the Bollinger Band window (default 20; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  bbPeriod?: number | undefined;
  /**
   * Number of standard deviations the Bollinger Bands are placed at (default 2;
   * minimum 0; `Core.REAL_DEFAULT` selects the default).
   */
  nbDev?: number | undefined;
  /**
   * Number of bars in the Keltner Channel, the true-range mean and the regression
   * (default 20; range 2 to 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  kcPeriod?: number | undefined;
  /**
   * Keltner width, in true-range means, of the widest channel (default 2; minimum 0;
   * `Core.REAL_DEFAULT` selects the default).
   */
  factorWide?: number | undefined;
  /**
   * Keltner width of the classic channel (default 1.5; minimum 0;
   * `Core.REAL_DEFAULT` selects the default).
   */
  factorNormal?: number | undefined;
  /**
   * Keltner width of the tightest channel (default 1; minimum 0; `Core.REAL_DEFAULT`
   * selects the default).
   */
  factorNarrow?: number | undefined;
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
   * Buffer for `outMomentum`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMomentum?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outSqueeze`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input.
   */
  outSqueeze?: Int32Array<ArrayBuffer> | undefined;
}

/** @internal */
export function sqzmomOptionsOf(funcName: string, options: SqzmomOptions | undefined): SqzmomOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'bbPeriod' && k !== 'nbDev' && k !== 'kcPeriod' && k !== 'factorWide' && k !== 'factorNormal' && k !== 'factorNarrow' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outMomentum' && k !== 'outSqueeze') {
      unknownOption(funcName, options, k, 'bbPeriod nbDev kcPeriod factorWide factorNormal factorNarrow startIdx endIdx core outMomentum outSqueeze');
    }
  }
  return options;
}

/** What {@link sqzmom} returns, and {@link sqzmomOpenAndFill} with its stream. */
export interface SqzmomResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Linear regression of the close against the Donchian/SMA anchor. `outMomentum[k]`
   * is the value at input bar `begIdx + k`.
   */
  outMomentum: Float64Array<ArrayBuffer>;
  /**
   * Compression level: 3 narrow, 2 normal, 1 wide, -1 released, 0 otherwise.
   * `outSqueeze[k]` is the value at input bar `begIdx + k`.
   */
  outSqueeze: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link sqzmom} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SqzmomOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function sqzmomLookback(options?: SqzmomOptions): number {
  const o = sqzmomOptionsOf('SQZMOM lookback', options);
  return sqzmomLookbackPositional(orDefault(o.bbPeriod, Core.INTEGER_DEFAULT), orDefault(o.nbDev, Core.REAL_DEFAULT), orDefault(o.kcPeriod, Core.INTEGER_DEFAULT), orDefault(o.factorWide, Core.REAL_DEFAULT), orDefault(o.factorNormal, Core.REAL_DEFAULT), orDefault(o.factorNarrow, Core.REAL_DEFAULT), coreOf('SQZMOM lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link sqzmom}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SqzmomOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function sqzmomDisplayShift(outputIdx: number, options?: SqzmomOptions): number {
  const o = sqzmomOptionsOf('SQZMOM displayShift', options);
  return sqzmomDisplayShiftPositional(orDefault(o.bbPeriod, Core.INTEGER_DEFAULT), orDefault(o.nbDev, Core.REAL_DEFAULT), orDefault(o.kcPeriod, Core.INTEGER_DEFAULT), orDefault(o.factorWide, Core.REAL_DEFAULT), orDefault(o.factorNormal, Core.REAL_DEFAULT), orDefault(o.factorNarrow, Core.REAL_DEFAULT), outputIdx, coreOf('SQZMOM displayShift', o.core));
}
