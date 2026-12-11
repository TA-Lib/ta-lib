// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { smaLookbackPositional } from '../shared/sma.ts';
import type { wavetrend } from '../batch/wavetrend.ts';
import type { wavetrendOpen, wavetrendOpenAndFill } from '../stream/wavetrend.ts';

/** @internal */
export function wavetrendLookbackPositional(optInChannelPeriod: number, optInAveragePeriod: number, optInSignalPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInChannelPeriod | 0) !== optInChannelPeriod) {
    return -1;
  }
  if ((optInAveragePeriod | 0) !== optInAveragePeriod) {
    return -1;
  }
  if ((optInSignalPeriod | 0) !== optInSignalPeriod) {
    return -1;
  }
  if (optInChannelPeriod === Core.INTEGER_DEFAULT) {
    optInChannelPeriod = 10;
  } else if (optInChannelPeriod < 2 || optInChannelPeriod > 100000) {
    return -1;
  }
  if (optInAveragePeriod === Core.INTEGER_DEFAULT) {
    optInAveragePeriod = 21;
  } else if (optInAveragePeriod < 1 || optInAveragePeriod > 100000) {
    return -1;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 4;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return -1;
  }
  /* Keep every term a callee's own lookback: that is how WAVETREND inherits
   * TA_FUNC_UNST_EMA, once per exponential stage.
   */
  return emaLookbackPositional(optInChannelPeriod, core) + emaLookbackPositional(optInChannelPeriod, core) + emaLookbackPositional(optInAveragePeriod, core) + smaLookbackPositional(optInSignalPeriod, core);
}

/** @internal */
export function wavetrendDisplayShiftPositional(optInChannelPeriod: number, optInAveragePeriod: number, optInSignalPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['channelPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['averagePeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['signalPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link wavetrend}, {@link wavetrendLookback},
 * {@link wavetrendDisplayShift}, {@link wavetrendOpen} and
 * {@link wavetrendOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface WavetrendOptions {
  /**
   * Period of the price channel, used by both the average and the deviation (default
   * 10; range 2 to 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  channelPeriod?: number | undefined;
  /**
   * Smoothing for the oscillator line (default 21; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  averagePeriod?: number | undefined;
  /**
   * Period of the simple average making the signal line (default 4; range 1 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  signalPeriod?: number | undefined;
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
   * Buffer for `outWt1`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outWt1?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outWt2`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outWt2?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function wavetrendOptionsOf(funcName: string, options: WavetrendOptions | undefined): WavetrendOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'channelPeriod' && k !== 'averagePeriod' && k !== 'signalPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outWt1' && k !== 'outWt2') {
      unknownOption(funcName, options, k, 'channelPeriod averagePeriod signalPeriod startIdx endIdx core outWt1 outWt2');
    }
  }
  return options;
}

/**
 * What {@link wavetrend} returns, and {@link wavetrendOpenAndFill} with its
 * stream.
 */
export interface WavetrendResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** WaveTrend oscillator line. `outWt1[k]` is the value at input bar `begIdx + k`. */
  outWt1: Float64Array<ArrayBuffer>;
  /**
   * Simple average of the oscillator line. `outWt2[k]` is the value at input bar
   * `begIdx + k`.
   */
  outWt2: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link wavetrend} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link WavetrendOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function wavetrendLookback(options?: WavetrendOptions): number {
  const o = wavetrendOptionsOf('WAVETREND lookback', options);
  return wavetrendLookbackPositional(orDefault(o.channelPeriod, Core.INTEGER_DEFAULT), orDefault(o.averagePeriod, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), coreOf('WAVETREND lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link wavetrend}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link WavetrendOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function wavetrendDisplayShift(outputIdx: number, options?: WavetrendOptions): number {
  const o = wavetrendOptionsOf('WAVETREND displayShift', options);
  return wavetrendDisplayShiftPositional(orDefault(o.channelPeriod, Core.INTEGER_DEFAULT), orDefault(o.averagePeriod, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('WAVETREND displayShift', o.core));
}
