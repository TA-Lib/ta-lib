// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { kst } from '../batch/kst.ts';
import type { kstOpen, kstOpenAndFill } from '../stream/kst.ts';

/** @internal */
export function kstLookbackPositional(optInROC1Period: number, optInROC2Period: number, optInROC3Period: number, optInROC4Period: number, optInSMA1Period: number, optInSMA2Period: number, optInSMA3Period: number, optInSMA4Period: number, optInSignalPeriod: number, _core: Core = Core.DEFAULT): number {
  if ((optInROC1Period | 0) !== optInROC1Period) {
    return -1;
  }
  if ((optInROC2Period | 0) !== optInROC2Period) {
    return -1;
  }
  if ((optInROC3Period | 0) !== optInROC3Period) {
    return -1;
  }
  if ((optInROC4Period | 0) !== optInROC4Period) {
    return -1;
  }
  if ((optInSMA1Period | 0) !== optInSMA1Period) {
    return -1;
  }
  if ((optInSMA2Period | 0) !== optInSMA2Period) {
    return -1;
  }
  if ((optInSMA3Period | 0) !== optInSMA3Period) {
    return -1;
  }
  if ((optInSMA4Period | 0) !== optInSMA4Period) {
    return -1;
  }
  if ((optInSignalPeriod | 0) !== optInSignalPeriod) {
    return -1;
  }
  if (optInROC1Period === Core.INTEGER_DEFAULT) {
    optInROC1Period = 10;
  } else if (optInROC1Period < 1 || optInROC1Period > 100000) {
    return -1;
  }
  if (optInROC2Period === Core.INTEGER_DEFAULT) {
    optInROC2Period = 15;
  } else if (optInROC2Period < 1 || optInROC2Period > 100000) {
    return -1;
  }
  if (optInROC3Period === Core.INTEGER_DEFAULT) {
    optInROC3Period = 20;
  } else if (optInROC3Period < 1 || optInROC3Period > 100000) {
    return -1;
  }
  if (optInROC4Period === Core.INTEGER_DEFAULT) {
    optInROC4Period = 30;
  } else if (optInROC4Period < 1 || optInROC4Period > 100000) {
    return -1;
  }
  if (optInSMA1Period === Core.INTEGER_DEFAULT) {
    optInSMA1Period = 10;
  } else if (optInSMA1Period < 1 || optInSMA1Period > 100000) {
    return -1;
  }
  if (optInSMA2Period === Core.INTEGER_DEFAULT) {
    optInSMA2Period = 10;
  } else if (optInSMA2Period < 1 || optInSMA2Period > 100000) {
    return -1;
  }
  if (optInSMA3Period === Core.INTEGER_DEFAULT) {
    optInSMA3Period = 10;
  } else if (optInSMA3Period < 1 || optInSMA3Period > 100000) {
    return -1;
  }
  if (optInSMA4Period === Core.INTEGER_DEFAULT) {
    optInSMA4Period = 15;
  } else if (optInSMA4Period < 1 || optInSMA4Period > 100000) {
    return -1;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return -1;
  }
  let legMax = 0;
  let leg = 0;
  legMax = optInROC1Period + optInSMA1Period - 1;
  leg = optInROC2Period + optInSMA2Period - 1;
  if (leg > legMax) {
    legMax = leg;
  }
  leg = optInROC3Period + optInSMA3Period - 1;
  if (leg > legMax) {
    legMax = leg;
  }
  leg = optInROC4Period + optInSMA4Period - 1;
  if (leg > legMax) {
    legMax = leg;
  }
  return legMax + optInSignalPeriod - 1;
}

/** @internal */
export function kstDisplayShiftPositional(optInROC1Period: number, optInROC2Period: number, optInROC3Period: number, optInROC4Period: number, optInSMA1Period: number, optInSMA2Period: number, optInSMA3Period: number, optInSMA4Period: number, optInSignalPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['roc1Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['roc2Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['roc3Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['roc4Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['sma1Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['sma2Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['sma3Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['sma4Period', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['signalPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/**
 * Options of {@link kst}, {@link kstLookback}, {@link kstDisplayShift},
 * {@link kstOpen} and {@link kstOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface KstOptions {
  /**
   * Rate-of-change period of leg 1 (weight 1) (default 10; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc1Period?: number | undefined;
  /**
   * Rate-of-change period of leg 2 (weight 2) (default 15; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc2Period?: number | undefined;
  /**
   * Rate-of-change period of leg 3 (weight 3) (default 20; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc3Period?: number | undefined;
  /**
   * Rate-of-change period of leg 4 (weight 4) (default 30; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  roc4Period?: number | undefined;
  /**
   * Simple-moving-average period smoothing leg 1 (default 10; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  sma1Period?: number | undefined;
  /**
   * Simple-moving-average period smoothing leg 2 (default 10; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  sma2Period?: number | undefined;
  /**
   * Simple-moving-average period smoothing leg 3 (default 10; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  sma3Period?: number | undefined;
  /**
   * Simple-moving-average period smoothing leg 4 (default 15; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  sma4Period?: number | undefined;
  /**
   * Simple-moving-average period of the signal line (default 9; range 1 to 100000;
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
   * Buffer for `outKst`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outKst?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outKstSignal`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outKstSignal?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function kstOptionsOf(funcName: string, options: KstOptions | undefined): KstOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'roc1Period' && k !== 'roc2Period' && k !== 'roc3Period' && k !== 'roc4Period' && k !== 'sma1Period' && k !== 'sma2Period' && k !== 'sma3Period' && k !== 'sma4Period' && k !== 'signalPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outKst' && k !== 'outKstSignal') {
      unknownOption(funcName, options, k, 'roc1Period roc2Period roc3Period roc4Period sma1Period sma2Period sma3Period sma4Period signalPeriod startIdx endIdx core outKst outKstSignal');
    }
  }
  return options;
}

/** What {@link kst} returns, and {@link kstOpenAndFill} with its stream. */
export interface KstResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Know Sure Thing line. `outKst[k]` is the value at input bar `begIdx + k`. */
  outKst: Float64Array<ArrayBuffer>;
  /**
   * Simple moving average of the line. `outKstSignal[k]` is the value at input bar
   * `begIdx + k`.
   */
  outKstSignal: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link kst} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KstOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kstLookback(options?: KstOptions): number {
  const o = kstOptionsOf('KST lookback', options);
  return kstLookbackPositional(orDefault(o.roc1Period, Core.INTEGER_DEFAULT), orDefault(o.roc2Period, Core.INTEGER_DEFAULT), orDefault(o.roc3Period, Core.INTEGER_DEFAULT), orDefault(o.roc4Period, Core.INTEGER_DEFAULT), orDefault(o.sma1Period, Core.INTEGER_DEFAULT), orDefault(o.sma2Period, Core.INTEGER_DEFAULT), orDefault(o.sma3Period, Core.INTEGER_DEFAULT), orDefault(o.sma4Period, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), coreOf('KST lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link kst}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KstOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function kstDisplayShift(outputIdx: number, options?: KstOptions): number {
  const o = kstOptionsOf('KST displayShift', options);
  return kstDisplayShiftPositional(orDefault(o.roc1Period, Core.INTEGER_DEFAULT), orDefault(o.roc2Period, Core.INTEGER_DEFAULT), orDefault(o.roc3Period, Core.INTEGER_DEFAULT), orDefault(o.roc4Period, Core.INTEGER_DEFAULT), orDefault(o.sma1Period, Core.INTEGER_DEFAULT), orDefault(o.sma2Period, Core.INTEGER_DEFAULT), orDefault(o.sma3Period, Core.INTEGER_DEFAULT), orDefault(o.sma4Period, Core.INTEGER_DEFAULT), orDefault(o.signalPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('KST displayShift', o.core));
}
