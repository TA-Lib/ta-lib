// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { CandleSettingType, Core } from '../../runtime/core.ts';
import type { cdleveningstar } from '../batch/cdleveningstar.ts';
import type { cdleveningstarOpen, cdleveningstarOpenAndFill } from '../stream/cdleveningstar.ts';

/** @internal */
export function cdleveningstarLookbackPositional(optInPenetration: number, core: Core = Core.DEFAULT): number {
  if (typeof optInPenetration !== 'number') {
    return -1;
  }
  if (optInPenetration === Core.REAL_DEFAULT) {
    optInPenetration = 0.3;
  } else if (!(optInPenetration >= 0e0 && optInPenetration <= Core.REAL_MAX)) {
    return -1;
  }
  const BodyLong_avgPeriod = core.candleSettings[CandleSettingType.BODY_LONG].avgPeriod;
  const BodyShort_avgPeriod = core.candleSettings[CandleSettingType.BODY_SHORT].avgPeriod;
  return (BodyShort_avgPeriod > BodyLong_avgPeriod ? BodyShort_avgPeriod : BodyLong_avgPeriod) + 2;
}

/** @internal */
export function cdleveningstarDisplayShiftPositional(optInPenetration: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (cdleveningstarLookbackPositional(optInPenetration, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['penetration', Core.REAL_DEFAULT, 0e0, Core.REAL_MAX, 'in 0..3e37']] as const;

/**
 * Options of {@link cdleveningstar}, {@link cdleveningstarLookback},
 * {@link cdleveningstarDisplayShift}, {@link cdleveningstarOpen} and
 * {@link cdleveningstarOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface CdleveningstarOptions {
  /**
   * Fraction of the 1st candle's real body the 3rd close must penetrate below the
   * 1st close; larger requires deeper penetration (default 0.3; minimum 0;
   * `Core.REAL_DEFAULT` selects the default).
   */
  penetration?: number | undefined;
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
export function cdleveningstarOptionsOf(funcName: string, options: CdleveningstarOptions | undefined): CdleveningstarOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'penetration' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outInteger') {
      unknownOption(funcName, options, k, 'penetration startIdx endIdx core outInteger');
    }
  }
  return options;
}

/**
 * What {@link cdleveningstar} returns, and {@link cdleveningstarOpenAndFill} with
 * its stream.
 */
export interface CdleveningstarResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * -100 when detected (always bearish), 0 otherwise. Never emits +100. `values[k]`
   * is the value at input bar `begIdx + k`.
   */
  values: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cdleveningstar} consumes before its first
 * value: the index of the first bar with a value when the whole series is
 * requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdleveningstarOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdleveningstarLookback(options?: CdleveningstarOptions): number {
  const o = cdleveningstarOptionsOf('CDLEVENINGSTAR lookback', options);
  return cdleveningstarLookbackPositional(orDefault(o.penetration, Core.REAL_DEFAULT), coreOf('CDLEVENINGSTAR lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cdleveningstar}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdleveningstarOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdleveningstarDisplayShift(outputIdx: number, options?: CdleveningstarOptions): number {
  const o = cdleveningstarOptionsOf('CDLEVENINGSTAR displayShift', options);
  return cdleveningstarDisplayShiftPositional(orDefault(o.penetration, Core.REAL_DEFAULT), outputIdx, coreOf('CDLEVENINGSTAR displayShift', o.core));
}
