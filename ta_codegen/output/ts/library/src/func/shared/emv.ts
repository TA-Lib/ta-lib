// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { smaLookbackPositional } from '../shared/sma.ts';
import type { emv } from '../batch/emv.ts';
import type { emvOpen, emvOpenAndFill } from '../stream/emv.ts';

/** @internal */
export function emvLookbackPositional(optInTimePeriod: number, optInVolumeDivisor: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInVolumeDivisor !== 'number') {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return -1;
  }
  if (optInVolumeDivisor === Core.REAL_DEFAULT) {
    optInVolumeDivisor = 10000.0;
  } else if (!(optInVolumeDivisor >= 1e0 && optInVolumeDivisor <= Core.REAL_MAX)) {
    return -1;
  }
  return 1 + smaLookbackPositional(optInTimePeriod, core);
}

/** @internal */
export function emvDisplayShiftPositional(optInTimePeriod: number, optInVolumeDivisor: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['volumeDivisor', Core.REAL_DEFAULT, 1e0, Core.REAL_MAX, 'in 1..3e37']] as const;

/**
 * Options of {@link emv}, {@link emvLookback}, {@link emvDisplayShift},
 * {@link emvOpen} and {@link emvOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface EmvOptions {
  /**
   * Number of one-bar values in the simple moving average (default 14; range 1 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Volume is divided by this before it forms the box ratio (default 10000; minimum
   * 1; `Core.REAL_DEFAULT` selects the default).
   */
  volumeDivisor?: number | undefined;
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
export function emvOptionsOf(funcName: string, options: EmvOptions | undefined): EmvOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'volumeDivisor' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod volumeDivisor startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link emv} returns, and {@link emvOpenAndFill} with its stream. */
export interface EmvResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Ease of Movement, averaged over the window. `values[k]` is the value at input
   * bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link emv} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link EmvOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function emvLookback(options?: EmvOptions): number {
  const o = emvOptionsOf('EMV lookback', options);
  return emvLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.volumeDivisor, Core.REAL_DEFAULT), coreOf('EMV lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link emv}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link EmvOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function emvDisplayShift(outputIdx: number, options?: EmvOptions): number {
  const o = emvOptionsOf('EMV displayShift', options);
  return emvDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.volumeDivisor, Core.REAL_DEFAULT), outputIdx, coreOf('EMV displayShift', o.core));
}
