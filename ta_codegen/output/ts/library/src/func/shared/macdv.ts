// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { atrLookbackPositional } from '../shared/atr.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import type { macdv } from '../batch/macdv.ts';
import type { macdvOpen, macdvOpenAndFill } from '../stream/macdv.ts';

/** @internal */
export function macdvLookbackPositional(optInFastPeriod: number, optInSlowPeriod: number, optInSignalPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInFastPeriod | 0) !== optInFastPeriod) {
    return -1;
  }
  if ((optInSlowPeriod | 0) !== optInSlowPeriod) {
    return -1;
  }
  if ((optInSignalPeriod | 0) !== optInSignalPeriod) {
    return -1;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 12;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return -1;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 26;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return -1;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return -1;
  }
  let tempInteger = 0;
  let lookbackLine = 0;
  let lookbackATR = 0;
  /* Make sure slow is really slower than
   * the fast period! if not, swap...
   */
  if (optInSlowPeriod < optInFastPeriod) {
    /* swap */
    tempInteger = optInSlowPeriod;
    optInSlowPeriod = optInFastPeriod;
    optInFastPeriod = tempInteger;
  }
  /* The line needs the slow EMA and the Average True Range on the same bar,
   * so its first bar is the later of their two lookbacks. Each term is
   * exactly the lookback of the function it comes from and is never restated
   * here, which is what makes MACDV inherit TA_FUNC_UNST_EMA and
   * TA_FUNC_UNST_ATR from its callees.
   */
  lookbackLine = emaLookbackPositional(optInSlowPeriod, core);
  lookbackATR = atrLookbackPositional(optInSlowPeriod, core);
  if (lookbackATR > lookbackLine) {
    lookbackLine = lookbackATR;
  }
  return lookbackLine + emaLookbackPositional(optInSignalPeriod, core);
}

/** @internal */
export function macdvDisplayShiftPositional(optInFastPeriod: number, optInSlowPeriod: number, optInSignalPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['fastPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['slowPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['signalPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link macdv}, {@link macdvLookback}, {@link macdvDisplayShift},
 * {@link macdvOpen} and {@link macdvOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface MacdvOptions {
  /**
   * Period of the fast EMA (default 12; range 2 to 100000; `Core.INTEGER_DEFAULT`
   * selects the default).
   */
  fastPeriod?: number | undefined;
  /**
   * Period of the slow EMA and of the Average True Range (default 26; range 2 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  slowPeriod?: number | undefined;
  /**
   * Smoothing period of the signal line (default 9; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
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
   * Buffer for `outMacdv`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outMacdv?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMacdvSignal`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMacdvSignal?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMacdvHist`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMacdvHist?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function macdvOptionsOf(funcName: string, options: MacdvOptions | undefined): MacdvOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'fastPeriod' && k !== 'slowPeriod' && k !== 'signalPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outMacdv' && k !== 'outMacdvSignal' && k !== 'outMacdvHist') {
      unknownOption(funcName, options, k, 'fastPeriod slowPeriod signalPeriod startIdx endIdx core outMacdv outMacdvSignal outMacdvHist');
    }
  }
  return options;
}

/** What {@link macdv} returns, and {@link macdvOpenAndFill} with its stream. */
export interface MacdvResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Fast EMA minus slow EMA, divided by the Average True Range, times 100.
   * `outMacdv[k]` is the value at input bar `begIdx + k`.
   */
  outMacdv: Float64Array<ArrayBuffer>;
  /**
   * EMA of the MACD-V line. `outMacdvSignal[k]` is the value at input bar
   * `begIdx + k`.
   */
  outMacdvSignal: Float64Array<ArrayBuffer>;
  /**
   * MACD-V minus signal line. `outMacdvHist[k]` is the value at input bar
   * `begIdx + k`.
   */
  outMacdvHist: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link macdv} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MacdvOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function macdvLookback(options?: MacdvOptions): number {
  const o = macdvOptionsOf('MACDV lookback', options);
  return macdvLookbackPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), coreOf('MACDV lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link macdv}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MacdvOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function macdvDisplayShift(outputIdx: number, options?: MacdvOptions): number {
  const o = macdvOptionsOf('MACDV displayShift', options);
  return macdvDisplayShiftPositional(orDefault(o.fastPeriod, Core.INTEGER_DEFAULT), orDefault(o.slowPeriod, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('MACDV displayShift', o.core));
}
