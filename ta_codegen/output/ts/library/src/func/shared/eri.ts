// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import type { eri } from '../batch/eri.ts';
import type { eriOpen, eriOpenAndFill } from '../stream/eri.ts';

/** @internal */
export function eriLookbackPositional(optInTimePeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 13;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return -1;
  }
  /* Exactly the EMA of close underneath: its lookback, unstable period
   * included, is this function's lookback.
   */
  return emaLookbackPositional(optInTimePeriod, core);
}

/** @internal */
export function eriDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (eriLookbackPositional(optInTimePeriod, core) < 0) {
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
 * Options of {@link eri}, {@link eriLookback}, {@link eriDisplayShift},
 * {@link eriOpen} and {@link eriOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface EriOptions {
  /**
   * Number of bars in the EMA of close (default 13; range 1 to 100000;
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
   * Buffer for `outBullPower`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outBullPower?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outBearPower`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outBearPower?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function eriOptionsOf(funcName: string, options: EriOptions | undefined): EriOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outBullPower' && k !== 'outBearPower') {
      unknownOption(funcName, options, k, 'timePeriod startIdx endIdx core outBullPower outBearPower');
    }
  }
  return options;
}

/** What {@link eri} returns, and {@link eriOpenAndFill} with its stream. */
export interface EriResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * High minus the EMA of close. `outBullPower[k]` is the value at input bar
   * `begIdx + k`.
   */
  outBullPower: Float64Array<ArrayBuffer>;
  /**
   * Low minus the EMA of close. `outBearPower[k]` is the value at input bar
   * `begIdx + k`.
   */
  outBearPower: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link eri} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link EriOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function eriLookback(options?: EriOptions): number {
  const o = eriOptionsOf('ERI lookback', options);
  return eriLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('ERI lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link eri}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link EriOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function eriDisplayShift(outputIdx: number, options?: EriOptions): number {
  const o = eriOptionsOf('ERI displayShift', options);
  return eriDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('ERI displayShift', o.core));
}
