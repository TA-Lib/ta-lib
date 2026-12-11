// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { coppock } from '../batch/coppock.ts';
import type { coppockOpen, coppockOpenAndFill } from '../stream/coppock.ts';

/** @internal */
export function coppockLookbackPositional(optInWMAPeriod: number, optInROC1Period: number, optInROC2Period: number, _core: Core = Core.DEFAULT): number {
  if ((optInWMAPeriod | 0) !== optInWMAPeriod) {
    return -1;
  }
  if ((optInROC1Period | 0) !== optInROC1Period) {
    return -1;
  }
  if ((optInROC2Period | 0) !== optInROC2Period) {
    return -1;
  }
  if (optInWMAPeriod === Core.INTEGER_DEFAULT) {
    optInWMAPeriod = 10;
  } else if (optInWMAPeriod < 1 || optInWMAPeriod > 100000) {
    return -1;
  }
  if (optInROC1Period === Core.INTEGER_DEFAULT) {
    optInROC1Period = 11;
  } else if (optInROC1Period < 1 || optInROC1Period > 100000) {
    return -1;
  }
  if (optInROC2Period === Core.INTEGER_DEFAULT) {
    optInROC2Period = 14;
  } else if (optInROC2Period < 1 || optInROC2Period > 100000) {
    return -1;
  }
  /* The ROC sum needs max(p1,p2) prior bars before it exists at all, and the
   * WMA needs optInWMAPeriod values of that sum -> the first output sits at
   * max(p1,p2) + optInWMAPeriod - 1. The lookback keys off the MAX, which is
   * why optInROC1Period > optInROC2Period is accepted rather than rejected:
   * the formula is symmetric in the two ROCs (issue #362, decision 2).
   */
  if (optInROC1Period > optInROC2Period) {
    return optInROC1Period + optInWMAPeriod - 1;
  }
  return optInROC2Period + optInWMAPeriod - 1;
}

/** @internal */
export function coppockDisplayShiftPositional(optInWMAPeriod: number, optInROC1Period: number, optInROC2Period: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (coppockLookbackPositional(optInWMAPeriod, optInROC1Period, optInROC2Period, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['wmaPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['roc1Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['roc2Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link coppock}, {@link coppockLookback},
 * {@link coppockDisplayShift}, {@link coppockOpen} and {@link coppockOpenAndFill}.
 * Every key is optional: an omitted or `undefined` key takes its default, and a
 * call ignores the keys it has no use for. A key that is not one of these is
 * `TA_BAD_PARAM`.
 */
export interface CoppockOptions {
  /**
   * Smoothing period for the ROC sum (default 10; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  wmaPeriod?: number | undefined;
  /**
   * Short rate-of-change period (default 11; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc1Period?: number | undefined;
  /**
   * Long rate-of-change period (default 14; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc2Period?: number | undefined;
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
export function coppockOptionsOf(funcName: string, options: CoppockOptions | undefined): CoppockOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'wmaPeriod' && k !== 'roc1Period' && k !== 'roc2Period' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'wmaPeriod roc1Period roc2Period startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link coppock} returns, and {@link coppockOpenAndFill} with its stream. */
export interface CoppockResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Coppock Curve value. `values[k]` is the value at input bar `begIdx + k`. */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link coppock} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CoppockOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function coppockLookback(options?: CoppockOptions): number {
  const o = coppockOptionsOf('COPPOCK lookback', options);
  return coppockLookbackPositional(orDefault(o.wmaPeriod, Core.INTEGER_DEFAULT), orDefault(o.roc1Period, Core.INTEGER_DEFAULT), orDefault(o.roc2Period, Core.INTEGER_DEFAULT), coreOf('COPPOCK lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link coppock}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CoppockOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function coppockDisplayShift(outputIdx: number, options?: CoppockOptions): number {
  const o = coppockOptionsOf('COPPOCK displayShift', options);
  return coppockDisplayShiftPositional(orDefault(o.wmaPeriod, Core.INTEGER_DEFAULT), orDefault(o.roc1Period, Core.INTEGER_DEFAULT), orDefault(o.roc2Period, Core.INTEGER_DEFAULT), outputIdx, coreOf('COPPOCK displayShift', o.core));
}
