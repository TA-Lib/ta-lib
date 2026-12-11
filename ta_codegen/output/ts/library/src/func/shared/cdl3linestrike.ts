// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, unknownOption } from '../../runtime/checks.ts';
import { CandleSettingType, Core } from '../../runtime/core.ts';
import type { cdl3linestrike } from '../batch/cdl3linestrike.ts';
import type { cdl3linestrikeOpen, cdl3linestrikeOpenAndFill } from '../stream/cdl3linestrike.ts';

/** @internal */
export function cdl3linestrikeLookbackPositional(core: Core = Core.DEFAULT): number {
  const Near_avgPeriod = core.candleSettings[CandleSettingType.NEAR].avgPeriod;
  return Near_avgPeriod + 3;
}

/** @internal */
export function cdl3linestrikeDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/**
 * Options of {@link cdl3linestrike}, {@link cdl3linestrikeLookback},
 * {@link cdl3linestrikeDisplayShift}, {@link cdl3linestrikeOpen} and
 * {@link cdl3linestrikeOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface Cdl3linestrikeOptions {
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
   * buffer or with an input.
   */
  outInteger?: Int32Array<ArrayBuffer> | undefined;
}

/** @internal */
export function cdl3linestrikeOptionsOf(funcName: string, options: Cdl3linestrikeOptions | undefined): Cdl3linestrikeOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outInteger') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outInteger');
    }
  }
  return options;
}

/**
 * What {@link cdl3linestrike} returns, and {@link cdl3linestrikeOpenAndFill} with
 * its stream.
 */
export interface Cdl3linestrikeResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * +100 for a white (rising) three-line strike, -100 for a black (falling)
   * three-line strike, 0 otherwise. Sign is the color of the first three candles:
   * candlecolor(i-1)*100. `values[k]` is the value at input bar `begIdx + k`.
   */
  values: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cdl3linestrike} consumes before its first
 * value: the index of the first bar with a value when the whole series is
 * requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link Cdl3linestrikeOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdl3linestrikeLookback(options?: Cdl3linestrikeOptions): number {
  const o = cdl3linestrikeOptionsOf('CDL3LINESTRIKE lookback', options);
  return cdl3linestrikeLookbackPositional(coreOf('CDL3LINESTRIKE lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cdl3linestrike}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link Cdl3linestrikeOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdl3linestrikeDisplayShift(outputIdx: number, options?: Cdl3linestrikeOptions): number {
  const o = cdl3linestrikeOptionsOf('CDL3LINESTRIKE displayShift', options);
  return cdl3linestrikeDisplayShiftPositional(outputIdx, coreOf('CDL3LINESTRIKE displayShift', o.core));
}
