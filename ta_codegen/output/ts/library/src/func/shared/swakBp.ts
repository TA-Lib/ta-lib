// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { FuncUnstId } from '../../enums.ts';
import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { swakBp } from '../batch/swakBp.ts';
import type { swakBpOpen, swakBpOpenAndFill } from '../stream/swakBp.ts';

/** @internal */
export function swakBpLookbackPositional(optInTimePeriod: number, optInDelta: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (typeof optInDelta !== 'number') {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 5 || optInTimePeriod > 2000) {
    return -1;
  }
  if (optInDelta === Core.REAL_DEFAULT) {
    optInDelta = 0.1;
  } else if (!(optInDelta >= 5e-2 && optInDelta <= 5e-1)) {
    return -1;
  }
  let count4 = 0;
  let count8 = 0;
  /* ceil( (K+1)*P / (6*delta) ) per level, in this order of operations: the
   * count is defined as this double expression, not as the real quotient.
   */
  count4 = (Math.ceil((((11 * optInTimePeriod) | 0)) / (6.0 * optInDelta)) | 0);
  count8 = (Math.ceil((((20 * optInTimePeriod) | 0)) / (6.0 * optInDelta)) | 0);
  /* No structural lookback: the two input slots and the two output slots are
   * seeded from the first bar rather than read from before it, and there is
   * no callee whose lookback could be inherited.
   */
  return core.unstableCount(FuncUnstId.SWAK_BP, count4, count8);
}

/** @internal */
export function swakBpDisplayShiftPositional(optInTimePeriod: number, optInDelta: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (swakBpLookbackPositional(optInTimePeriod, optInDelta, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 5, 2000, 'in 5..2000'], ['delta', Core.REAL_DEFAULT, 5e-2, 5e-1, 'in 0.05..0.5']] as const;

/**
 * Options of {@link swakBp}, {@link swakBpLookback}, {@link swakBpDisplayShift},
 * {@link swakBpOpen} and {@link swakBpOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface SwakBpOptions {
  /**
   * Centre period of the band; the filter passes this one untouched (default 20;
   * range 5 to 2000; `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Half-bandwidth as a fraction of the centre period; smaller is a narrower band
   * and a longer settling transient (default 0.1; range 0.05 to 0.5;
   * `Core.REAL_DEFAULT` selects the default).
   */
  delta?: number | undefined;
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
export function swakBpOptionsOf(funcName: string, options: SwakBpOptions | undefined): SwakBpOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'delta' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod delta startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link swakBp} returns, and {@link swakBpOpenAndFill} with its stream. */
export interface SwakBpResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The extracted cycle, centred on zero. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link swakBp} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * It includes `core`'s unstable period for this function.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SwakBpOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function swakBpLookback(options?: SwakBpOptions): number {
  const o = swakBpOptionsOf('SWAK_BP lookback', options);
  return swakBpLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.delta, Core.REAL_DEFAULT), coreOf('SWAK_BP lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link swakBp}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SwakBpOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function swakBpDisplayShift(outputIdx: number, options?: SwakBpOptions): number {
  const o = swakBpOptionsOf('SWAK_BP displayShift', options);
  return swakBpDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.delta, Core.REAL_DEFAULT), outputIdx, coreOf('SWAK_BP displayShift', o.core));
}
