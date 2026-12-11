// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { NO_OPTIONS, coreOf, isPlainOptions, notPlainOptions, orDefault, unknownOption } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import type { ichimoku } from '../batch/ichimoku.ts';
import type { ichimokuOpen, ichimokuOpenAndFill } from '../stream/ichimoku.ts';

/** @internal */
export function ichimokuLookbackPositional(optInTenkanPeriod: number, optInKijunPeriod: number, optInSenkouBPeriod: number, _core: Core = Core.DEFAULT): number {
  if ((optInTenkanPeriod | 0) !== optInTenkanPeriod) {
    return -1;
  }
  if ((optInKijunPeriod | 0) !== optInKijunPeriod) {
    return -1;
  }
  if ((optInSenkouBPeriod | 0) !== optInSenkouBPeriod) {
    return -1;
  }
  if (optInTenkanPeriod === Core.INTEGER_DEFAULT) {
    optInTenkanPeriod = 9;
  } else if (optInTenkanPeriod < 2 || optInTenkanPeriod > 100000) {
    return -1;
  }
  if (optInKijunPeriod === Core.INTEGER_DEFAULT) {
    optInKijunPeriod = 26;
  } else if (optInKijunPeriod < 2 || optInKijunPeriod > 100000) {
    return -1;
  }
  if (optInSenkouBPeriod === Core.INTEGER_DEFAULT) {
    optInSenkouBPeriod = 52;
  } else if (optInSenkouBPeriod < 2 || optInSenkouBPeriod > 100000) {
    return -1;
  }
  let longest = 0;
  /* Nothing orders the three periods: any of them can be the longest. */
  longest = optInTenkanPeriod;
  if (optInKijunPeriod > longest) {
    longest = optInKijunPeriod;
  }
  if (optInSenkouBPeriod > longest) {
    longest = optInSenkouBPeriod;
  }
  return longest - 1;
}

/** @internal */
export function ichimokuDisplayShiftPositional(optInTenkanPeriod: number, optInKijunPeriod: number, optInSenkouBPeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core) < 0) {
    return -2147483648;
  }
  if (optInTenkanPeriod === Core.INTEGER_DEFAULT) {
    optInTenkanPeriod = 9;
  } else if (optInTenkanPeriod < 2 || optInTenkanPeriod > 100000) {
    return -2147483648;
  }
  if (optInKijunPeriod === Core.INTEGER_DEFAULT) {
    optInKijunPeriod = 26;
  } else if (optInKijunPeriod < 2 || optInKijunPeriod > 100000) {
    return -2147483648;
  }
  if (optInSenkouBPeriod === Core.INTEGER_DEFAULT) {
    optInSenkouBPeriod = 52;
  } else if (optInSenkouBPeriod < 2 || optInSenkouBPeriod > 100000) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 4) {
    return -2147483648;
  }
  if (outputIdx === 0 || outputIdx === 1) {
    return 0;
  }
  /* Positive: the two spans are drawn ahead of the bar that computed them. */
  if (outputIdx === 2 || outputIdx === 3) {
    return optInKijunPeriod;
  }
  return 0;
}

/** @internal */
export const PARAM_RANGES = [['tenkanPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['kijunPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000'], ['senkouBPeriod', Core.INTEGER_DEFAULT, 2, 100000, 'in 2..100000']] as const;

/**
 * Options of {@link ichimoku}, {@link ichimokuLookback},
 * {@link ichimokuDisplayShift}, {@link ichimokuOpen} and
 * {@link ichimokuOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface IchimokuOptions {
  /**
   * Period of the conversion line (default 9; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  tenkanPeriod?: number | undefined;
  /**
   * Period of the base line, and the forward shift of the two spans (default 26;
   * range 2 to 100000; `Core.INTEGER_DEFAULT` selects the default).
   */
  kijunPeriod?: number | undefined;
  /**
   * Period of the second leading span (default 52; range 2 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  senkouBPeriod?: number | undefined;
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
   * Buffer for `outTenkanSen`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outTenkanSen?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outKijunSen`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outKijunSen?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outSenkouSpanA`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outSenkouSpanA?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outSenkouSpanB`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outSenkouSpanB?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function ichimokuOptionsOf(funcName: string, options: IchimokuOptions | undefined): IchimokuOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'tenkanPeriod' && k !== 'kijunPeriod' && k !== 'senkouBPeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outTenkanSen' && k !== 'outKijunSen' && k !== 'outSenkouSpanA' && k !== 'outSenkouSpanB') {
      unknownOption(funcName, options, k, 'tenkanPeriod kijunPeriod senkouBPeriod startIdx endIdx core outTenkanSen outKijunSen outSenkouSpanA outSenkouSpanB');
    }
  }
  return options;
}

/** What {@link ichimoku} returns, and {@link ichimokuOpenAndFill} with its stream. */
export interface IchimokuResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Conversion line. `outTenkanSen[k]` is the value at input bar `begIdx + k`. */
  outTenkanSen: Float64Array<ArrayBuffer>;
  /** Base line. `outKijunSen[k]` is the value at input bar `begIdx + k`. */
  outKijunSen: Float64Array<ArrayBuffer>;
  /**
   * First leading span, drawn ahead by the base period. `outSenkouSpanA[k]` is the
   * value at input bar `begIdx + k`.
   */
  outSenkouSpanA: Float64Array<ArrayBuffer>;
  /**
   * Second leading span, drawn ahead by the base period. `outSenkouSpanB[k]` is the
   * value at input bar `begIdx + k`.
   */
  outSenkouSpanB: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link ichimoku} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link IchimokuOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ichimokuLookback(options?: IchimokuOptions): number {
  const o = ichimokuOptionsOf('ICHIMOKU lookback', options);
  return ichimokuLookbackPositional(orDefault(o.tenkanPeriod, Core.INTEGER_DEFAULT), orDefault(o.kijunPeriod, Core.INTEGER_DEFAULT), orDefault(o.senkouBPeriod, Core.INTEGER_DEFAULT), coreOf('ICHIMOKU lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link ichimoku}.
 *
 * The values are never shifted: this describes the drawing only.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link IchimokuOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ichimokuDisplayShift(outputIdx: number, options?: IchimokuOptions): number {
  const o = ichimokuOptionsOf('ICHIMOKU displayShift', options);
  return ichimokuDisplayShiftPositional(orDefault(o.tenkanPeriod, Core.INTEGER_DEFAULT), orDefault(o.kijunPeriod, Core.INTEGER_DEFAULT), orDefault(o.senkouBPeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('ICHIMOKU displayShift', o.core));
}
