// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { adxLookbackPositional } from '../shared/adx.ts';
import { minusDiLookbackPositional } from '../shared/minusDi.ts';
import { plusDiLookbackPositional } from '../shared/plusDi.ts';
import type { dmi } from '../batch/dmi.ts';
import type { dmiOpen, dmiOpenAndFill } from '../stream/dmi.ts';

/** @internal */
export function dmiLookbackPositional(optInTimePeriod: number, optInADXPeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if ((optInADXPeriod | 0) !== optInADXPeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInADXPeriod === Core.INTEGER_DEFAULT) {
    optInADXPeriod = 14;
  } else if (optInADXPeriod < 2 || optInADXPeriod > 100000) {
    return -1;
  }
  let longestPeriod = 0;
  let retValue = 0;
  let diLookback = 0;
  longestPeriod = optInTimePeriod;
  if (optInADXPeriod > longestPeriod) {
    longestPeriod = optInADXPeriod;
  }
  retValue = adxLookbackPositional(longestPeriod, core) + optInTimePeriod + optInADXPeriod - ((2 * longestPeriod) | 0);
  diLookback = plusDiLookbackPositional(optInTimePeriod, core);
  if (diLookback > retValue) {
    retValue = diLookback;
  }
  diLookback = minusDiLookbackPositional(optInTimePeriod, core);
  if (diLookback > retValue) {
    retValue = diLookback;
  }
  return retValue;
}

/** @internal */
export function dmiDisplayShiftPositional(optInTimePeriod: number, optInADXPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['adxPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link dmi}, {@link dmiLookback}, {@link dmiDisplayShift},
 * {@link dmiOpen} and {@link dmiOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface DmiOptions {
  /**
   * Wilder smoothing period of +DI and -DI (default 14; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Wilder smoothing period of the ADX (default 14; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  adxPeriod?: number | undefined;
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
   * Buffer for `outPlusDi`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outPlusDi?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMinusDi`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMinusDi?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outAdx`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outAdx?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function dmiOptionsOf(funcName: string, options: DmiOptions | undefined): DmiOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'adxPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outPlusDi' && k !== 'outMinusDi' && k !== 'outAdx') {
      unknownOption(funcName, options, k, 'timePeriod adxPeriod startIdx endIdx core outPlusDi outMinusDi outAdx');
    }
  }
  return options;
}

/** What {@link dmi} returns, and {@link dmiOpenAndFill} with its stream. */
export interface DmiResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * +DI, the strength of upward movement (0-100). `outPlusDi[k]` is the value at
   * input bar `begIdx + k`.
   */
  outPlusDi: Float64Array<ArrayBuffer>;
  /**
   * -DI, the strength of downward movement (0-100). `outMinusDi[k]` is the value at
   * input bar `begIdx + k`.
   */
  outMinusDi: Float64Array<ArrayBuffer>;
  /**
   * ADX, the strength of the trend in either direction (0-100). `outAdx[k]` is the
   * value at input bar `begIdx + k`.
   */
  outAdx: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link dmi} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DmiOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function dmiLookback(options?: DmiOptions): number {
  const o = dmiOptionsOf('DMI lookback', options);
  return dmiLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.adxPeriod, Core.INTEGER_DEFAULT), coreOf('DMI lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link dmi}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DmiOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function dmiDisplayShift(outputIdx: number, options?: DmiOptions): number {
  const o = dmiOptionsOf('DMI displayShift', options);
  return dmiDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.adxPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('DMI displayShift', o.core));
}
