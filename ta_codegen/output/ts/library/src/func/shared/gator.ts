// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { rmaLookbackPositional } from '../shared/rma.ts';
import type { gator } from '../batch/gator.ts';
import type { gatorOpen, gatorOpenAndFill } from '../stream/gator.ts';

/** @internal */
export function gatorLookbackPositional(optInJawPeriod: number, optInJawShift: number, optInTeethPeriod: number, optInTeethShift: number, optInLipsPeriod: number, optInLipsShift: number, core: Core = Core.DEFAULT): number {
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
  let backJaw = 0;
  let backTeethUpper = 0;
  let backTeethLower = 0;
  let backLips = 0;
  let lookback = 0;
  let legLookback = 0;
  /* Each histogram pairs its two lines as a chart draws them: the line drawn
   * further ahead is read back by the difference of the two shifts. Each term
   * is that leg's rma_lookback plus its read-back, so every leg inherits
   * TA_FUNC_UNST_RMA.
   */
  backJaw = 0;
  backTeethUpper = 0;
  if (optInJawShift > optInTeethShift) {
    backJaw = optInJawShift - optInTeethShift;
  } else {
    backTeethUpper = optInTeethShift - optInJawShift;
  }
  backTeethLower = 0;
  backLips = 0;
  if (optInTeethShift > optInLipsShift) {
    backTeethLower = optInTeethShift - optInLipsShift;
  } else {
    backLips = optInLipsShift - optInTeethShift;
  }
  lookback = rmaLookbackPositional(optInJawPeriod, core) + backJaw;
  legLookback = rmaLookbackPositional(optInTeethPeriod, core) + backTeethUpper;
  if (legLookback > lookback) {
    lookback = legLookback;
  }
  legLookback = rmaLookbackPositional(optInTeethPeriod, core) + backTeethLower;
  if (legLookback > lookback) {
    lookback = legLookback;
  }
  legLookback = rmaLookbackPositional(optInLipsPeriod, core) + backLips;
  if (legLookback > lookback) {
    lookback = legLookback;
  }
  return lookback;
}

/** @internal */
export function gatorDisplayShiftPositional(optInJawPeriod: number, optInJawShift: number, optInTeethPeriod: number, optInTeethShift: number, optInLipsPeriod: number, optInLipsShift: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core) < 0) {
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
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 2) {
    return -2147483648;
  }
  if (outputIdx === 0) {
    return (optInJawShift < optInTeethShift) ? optInJawShift : optInTeethShift;
  }
  return (optInTeethShift < optInLipsShift) ? optInTeethShift : optInLipsShift;
}

/** @internal */
export const PARAM_RANGES = [['jawPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['jawShift', Core.INTEGER_DEFAULT, 0, 100000, 'in 0..100000'], ['teethPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['teethShift', Core.INTEGER_DEFAULT, 0, 100000, 'in 0..100000'], ['lipsPeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000'], ['lipsShift', Core.INTEGER_DEFAULT, 0, 100000, 'in 0..100000']] as const;

/**
 * Options of {@link gator}, {@link gatorLookback}, {@link gatorDisplayShift},
 * {@link gatorOpen} and {@link gatorOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface GatorOptions {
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
   * Buffer for `outUpper`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outUpper?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outLower`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outLower?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function gatorOptionsOf(funcName: string, options: GatorOptions | undefined): GatorOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'jawPeriod' && k !== 'jawShift' && k !== 'teethPeriod' && k !== 'teethShift' && k !== 'lipsPeriod' && k !== 'lipsShift' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outUpper' && k !== 'outLower') {
      unknownOption(funcName, options, k, 'jawPeriod jawShift teethPeriod teethShift lipsPeriod lipsShift startIdx endIdx core outUpper outLower');
    }
  }
  return options;
}

/** What {@link gator} returns, and {@link gatorOpenAndFill} with its stream. */
export interface GatorResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Gap between the Jaw and the Teeth, zero or above. `outUpper[k]` is the value at
   * input bar `begIdx + k`.
   */
  outUpper: Float64Array<ArrayBuffer>;
  /**
   * Gap between the Teeth and the Lips, zero or below. `outLower[k]` is the value at
   * input bar `begIdx + k`.
   */
  outLower: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link gator} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link GatorOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function gatorLookback(options?: GatorOptions): number {
  const o = gatorOptionsOf('GATOR lookback', options);
  return gatorLookbackPositional(orDefault(o.jawPeriod, Core.INTEGER_DEFAULT), orDefault(o.jawShift, Core.INTEGER_DEFAULT), orDefault(o.teethPeriod, Core.INTEGER_DEFAULT), orDefault(o.teethShift, Core.INTEGER_DEFAULT), orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT), orDefault(o.lipsShift, Core.INTEGER_DEFAULT), coreOf('GATOR lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link gator}.
 *
 * The values are never shifted: this describes the drawing only.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link GatorOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function gatorDisplayShift(outputIdx: number, options?: GatorOptions): number {
  const o = gatorOptionsOf('GATOR displayShift', options);
  return gatorDisplayShiftPositional(orDefault(o.jawPeriod, Core.INTEGER_DEFAULT), orDefault(o.jawShift, Core.INTEGER_DEFAULT), orDefault(o.teethPeriod, Core.INTEGER_DEFAULT), orDefault(o.teethShift, Core.INTEGER_DEFAULT), orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT), orDefault(o.lipsShift, Core.INTEGER_DEFAULT), outputIdx, coreOf('GATOR displayShift', o.core));
}
