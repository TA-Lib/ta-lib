// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import type { adosc } from '../batch/adosc.ts';
import type { adoscOpen, adoscOpenAndFill } from '../stream/adosc.ts';

/** @internal */
export function adoscLookbackPositional(optInFastPeriod: number, optInSlowPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInFastPeriod | 0) !== optInFastPeriod) {
    return -1;
  }
  if ((optInSlowPeriod | 0) !== optInSlowPeriod) {
    return -1;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 3;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return -1;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 10;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return -1;
  }
  let slowestPeriod = 0;
  /* Use the slowest EMA period to evaluate the total lookback. */
  if (optInFastPeriod < optInSlowPeriod) {
    slowestPeriod = optInSlowPeriod;
  } else {
    slowestPeriod = optInFastPeriod;
  }
  /* Both EMAs seed on one value at one bar, so two starts differ by a fast
   * term less a slow one, and the two can cancel in the first outputs: an
   * Auto level is held against what is left.
   */
  return emaLookbackPositional(slowestPeriod, core) + ((core.unstableCount(FuncUnstId.EMA, 1, 1) != core.unstableCount(FuncUnstId.EMA, 0, 0)) ? (core.unstableCount(FuncUnstId.EMA, ((((((15 * (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) | 0) + ((3 * ((((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 2) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 2) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 4) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 4) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 8) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 8) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 16) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 16) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 32) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 32) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 64) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 64) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 128) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 128) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 256) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 256) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 512) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 512) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 1024) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 1024) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 2048) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 2048) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 4096) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 4096) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 8192) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 8192) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 16384) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 16384) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 32768) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 32768) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 65536) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 65536) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)))) | 0) + 7) / 8) | 0)), ((((((15 * (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) | 0) + ((3 * ((((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 2) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 2) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 4) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 4) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 8) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 8) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 16) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 16) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 32) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 32) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 64) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 64) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 128) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 128) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 256) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 256) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 512) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 512) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 1024) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 1024) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 2048) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 2048) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 4096) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 4096) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 8192) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 8192) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 16384) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 16384) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 32768) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 32768) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)) + (((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 65536) | 0)) < (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) ? ((((optInFastPeriod > optInSlowPeriod ? optInFastPeriod : optInSlowPeriod) / 65536) | 0)) : (optInFastPeriod < optInSlowPeriod ? optInFastPeriod : optInSlowPeriod)))) | 0) + 7) / 8) | 0))) - core.unstableCount(FuncUnstId.EMA, 0, 0)) : 0);
}

/** @internal */
export function adoscDisplayShiftPositional(optInFastPeriod: number, optInSlowPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (adoscLookbackPositional(optInFastPeriod, optInSlowPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['fastPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['slowPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link adosc}, {@link adoscLookback}, {@link adoscDisplayShift},
 * {@link adoscOpen} and {@link adoscOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface AdoscOptions {
  /**
   * Period of the fast A/D EMA (default 3; range 2 to 100000; `Core.INTEGER_DEFAULT`
   * selects the default).
   */
  fastPeriod?: number | undefined;
  /**
   * Period of the slow A/D EMA (default 10; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  slowPeriod?: number | undefined;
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
export function adoscOptionsOf(funcName: string, options: AdoscOptions | undefined): AdoscOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'fastPeriod' && k !== 'slowPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'fastPeriod slowPeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link adosc} returns, and {@link adoscOpenAndFill} with its stream. */
export interface AdoscResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Fast-EMA minus slow-EMA of the A/D line. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link adosc} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AdoscOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function adoscLookback(options?: AdoscOptions): number {
  const o = adoscOptionsOf('ADOSC lookback', options);
  return adoscLookbackPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), coreOf('ADOSC lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link adosc}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AdoscOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function adoscDisplayShift(outputIdx: number, options?: AdoscOptions): number {
  const o = adoscOptionsOf('ADOSC displayShift', options);
  return adoscDisplayShiftPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('ADOSC displayShift', o.core));
}
