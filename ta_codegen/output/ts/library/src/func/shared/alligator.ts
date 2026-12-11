// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { rmaLookbackPositional } from '../shared/rma.ts';
import type { alligator } from '../batch/alligator.ts';
import type { alligatorOpen, alligatorOpenAndFill } from '../stream/alligator.ts';

/** @internal */
export function alligatorLookbackPositional(optInJawPeriod: number, optInJawShift: number, optInTeethPeriod: number, optInTeethShift: number, optInLipsPeriod: number, optInLipsShift: number, core: Core = Core.DEFAULT): number {
  if ((optInJawPeriod | 0) !== optInJawPeriod) {
    return -1;
  }
  if ((optInJawShift | 0) !== optInJawShift) {
    return -1;
  }
  if ((optInTeethPeriod | 0) !== optInTeethPeriod) {
    return -1;
  }
  if ((optInTeethShift | 0) !== optInTeethShift) {
    return -1;
  }
  if ((optInLipsPeriod | 0) !== optInLipsPeriod) {
    return -1;
  }
  if ((optInLipsShift | 0) !== optInLipsShift) {
    return -1;
  }
  if (optInJawPeriod === Core.INTEGER_DEFAULT) {
    optInJawPeriod = 13;
  } else if (optInJawPeriod < 1 || optInJawPeriod > 100000) {
    return -1;
  }
  if (optInJawShift === Core.INTEGER_DEFAULT) {
    optInJawShift = 8;
  } else if (optInJawShift < 0 || optInJawShift > 100000) {
    return -1;
  }
  if (optInTeethPeriod === Core.INTEGER_DEFAULT) {
    optInTeethPeriod = 8;
  } else if (optInTeethPeriod < 1 || optInTeethPeriod > 100000) {
    return -1;
  }
  if (optInTeethShift === Core.INTEGER_DEFAULT) {
    optInTeethShift = 5;
  } else if (optInTeethShift < 0 || optInTeethShift > 100000) {
    return -1;
  }
  if (optInLipsPeriod === Core.INTEGER_DEFAULT) {
    optInLipsPeriod = 5;
  } else if (optInLipsPeriod < 1 || optInLipsPeriod > 100000) {
    return -1;
  }
  if (optInLipsShift === Core.INTEGER_DEFAULT) {
    optInLipsShift = 3;
  } else if (optInLipsShift < 0 || optInLipsShift > 100000) {
    return -1;
  }
  let jawLookback = 0;
  let teethLookback = 0;
  let lipsLookback = 0;
  let lookback = 0;
  /* Each term is exactly its leg's rma_lookback, never restated, so all three
   * legs inherit TA_FUNC_UNST_RMA. Nothing orders the periods: any leg can be
   * the longest.
   */
  jawLookback = rmaLookbackPositional(optInJawPeriod, core);
  teethLookback = rmaLookbackPositional(optInTeethPeriod, core);
  lipsLookback = rmaLookbackPositional(optInLipsPeriod, core);
  lookback = (jawLookback > teethLookback) ? jawLookback : teethLookback;
  return (lookback > lipsLookback) ? lookback : lipsLookback;
}

/** @internal */
export function alligatorDisplayShiftPositional(optInJawPeriod: number, optInJawShift: number, optInTeethPeriod: number, optInTeethShift: number, optInLipsPeriod: number, optInLipsShift: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core) < 0) {
    return -2147483648;
  }
  if (optInJawPeriod === Core.INTEGER_DEFAULT) {
    optInJawPeriod = 13;
  } else if (optInJawPeriod < 1 || optInJawPeriod > 100000) {
    return -2147483648;
  }
  if (optInJawShift === Core.INTEGER_DEFAULT) {
    optInJawShift = 8;
  } else if (optInJawShift < 0 || optInJawShift > 100000) {
    return -2147483648;
  }
  if (optInTeethPeriod === Core.INTEGER_DEFAULT) {
    optInTeethPeriod = 8;
  } else if (optInTeethPeriod < 1 || optInTeethPeriod > 100000) {
    return -2147483648;
  }
  if (optInTeethShift === Core.INTEGER_DEFAULT) {
    optInTeethShift = 5;
  } else if (optInTeethShift < 0 || optInTeethShift > 100000) {
    return -2147483648;
  }
  if (optInLipsPeriod === Core.INTEGER_DEFAULT) {
    optInLipsPeriod = 5;
  } else if (optInLipsPeriod < 1 || optInLipsPeriod > 100000) {
    return -2147483648;
  }
  if (optInLipsShift === Core.INTEGER_DEFAULT) {
    optInLipsShift = 3;
  } else if (optInLipsShift < 0 || optInLipsShift > 100000) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  if (outputIdx === 0) {
    return optInJawShift;
  }
  if (outputIdx === 1) {
    return optInTeethShift;
  }
  return optInLipsShift;
}

/** @internal */
export const PARAM_RANGES = [['jawPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['jawShift', Core.INTEGER_DEFAULT, 0, 100000, 'in 0..100000'], ['teethPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['teethShift', Core.INTEGER_DEFAULT, 0, 100000, 'in 0..100000'], ['lipsPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['lipsShift', Core.INTEGER_DEFAULT, 0, 100000, 'in 0..100000']] as const;

/**
 * Options of {@link alligator}, {@link alligatorLookback},
 * {@link alligatorDisplayShift}, {@link alligatorOpen} and
 * {@link alligatorOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface AlligatorOptions {
  /**
   * Number of bars in the jaw's smoothed moving average (default 13; range 1 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  jawPeriod?: number | undefined;
  /**
   * Bars ahead of the computing bar at which a chart draws the jaw (default 8; range
   * 0 to 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  jawShift?: number | undefined;
  /**
   * Number of bars in the teeth's smoothed moving average (default 8; range 1 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  teethPeriod?: number | undefined;
  /**
   * Bars ahead of the computing bar at which a chart draws the teeth (default 5;
   * range 0 to 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  teethShift?: number | undefined;
  /**
   * Number of bars in the lips' smoothed moving average (default 5; range 1 to
   * 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  lipsPeriod?: number | undefined;
  /**
   * Bars ahead of the computing bar at which a chart draws the lips (default 3;
   * range 0 to 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  lipsShift?: number | undefined;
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
   * Buffer for `outJaw`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outJaw?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outTeeth`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outTeeth?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outLips`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outLips?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function alligatorOptionsOf(funcName: string, options: AlligatorOptions | undefined): AlligatorOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'jawPeriod' && k !== 'jawShift' && k !== 'teethPeriod' && k !== 'teethShift' && k !== 'lipsPeriod' && k !== 'lipsShift' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outJaw' && k !== 'outTeeth' && k !== 'outLips') {
      unknownOption(funcName, options, k, 'jawPeriod jawShift teethPeriod teethShift lipsPeriod lipsShift startIdx endIdx core outJaw outTeeth outLips');
    }
  }
  return options;
}

/**
 * What {@link alligator} returns, and {@link alligatorOpenAndFill} with its
 * stream.
 */
export interface AlligatorResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Jaw: the slowest line, drawn ahead by the jaw shift. `outJaw[k]` is the value at
   * input bar `begIdx + k`.
   */
  outJaw: Float64Array<ArrayBuffer>;
  /**
   * Teeth: the middle line, drawn ahead by the teeth shift. `outTeeth[k]` is the
   * value at input bar `begIdx + k`.
   */
  outTeeth: Float64Array<ArrayBuffer>;
  /**
   * Lips: the fastest line, drawn ahead by the lips shift. `outLips[k]` is the value
   * at input bar `begIdx + k`.
   */
  outLips: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link alligator} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AlligatorOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function alligatorLookback(options?: AlligatorOptions): number {
  const o = alligatorOptionsOf('ALLIGATOR lookback', options);
  return alligatorLookbackPositional(orDefault(o.jawPeriod, Core.INTEGER_DEFAULT), orDefault(o.jawShift, Core.INTEGER_DEFAULT), orDefault(o.teethPeriod, Core.INTEGER_DEFAULT), orDefault(o.teethShift, Core.INTEGER_DEFAULT), orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT), orDefault(o.lipsShift, Core.INTEGER_DEFAULT), coreOf('ALLIGATOR lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link alligator}.
 *
 * The values are never shifted: this describes the drawing only.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AlligatorOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function alligatorDisplayShift(outputIdx: number, options?: AlligatorOptions): number {
  const o = alligatorOptionsOf('ALLIGATOR displayShift', options);
  return alligatorDisplayShiftPositional(orDefault(o.jawPeriod, Core.INTEGER_DEFAULT), orDefault(o.jawShift, Core.INTEGER_DEFAULT), orDefault(o.teethPeriod, Core.INTEGER_DEFAULT), orDefault(o.teethShift, Core.INTEGER_DEFAULT), orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT), orDefault(o.lipsShift, Core.INTEGER_DEFAULT), outputIdx, coreOf('ALLIGATOR displayShift', o.core));
}
