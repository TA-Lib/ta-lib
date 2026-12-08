/*! TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */


/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112826 MF,CC  Initial Version (#628).
 */

import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireHistory, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';

/** @internal */
export function ulcerRollLookbackPositional(optInTimePeriod: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return -1;
  }
  return ((2 * (optInTimePeriod - 1)) | 0);
}

/** @internal */
export function ulcerRollDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (ulcerRollLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

let ulcerRoll_sqDrawdown_slot: Float64Array | null = null;

/** @internal */
export function ulcerRollImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let value = 0;
  let highest = 0;
  let tmp = 0;
  let drawdown = 0;
  let square = 0;
  let sumSq = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let today = 0;
  let highestAge = 0;
  let i = 0;
  let j = 0;
  let sqDrawdown!: Float64Array;
  let sqDrawdown_Idx = 0;
  let maxIdx_sqDrawdown = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = ((2 * (optInTimePeriod - 1)) | 0);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 30) {
    sqDrawdown = ulcerRoll_sqDrawdown_slot ?? new Float64Array(30);
    ulcerRoll_sqDrawdown_slot = null;
  } else {
    sqDrawdown = new Float64Array(optInTimePeriod);
  }
  if (sqDrawdown.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_sqDrawdown = optInTimePeriod - 1;
  sqDrawdown_Idx = 0;
  /* Start on the oldest bar of the first output's window. highestAge counts
   * the bars since the cached high; the value here has the first bar rescan.
   */
  today = startIdx - (optInTimePeriod - 1);
  highestAge = optInTimePeriod - 1;
  highest = 0.0;
  outIdx = 0;
  while (today <= endIdx) {
    value = inReal[today];
    if (highestAge >= optInTimePeriod - 1) {
      highest = value;
      highestAge = 0;
      for (i = 0; i < optInTimePeriod; i += 1) {
        tmp = inReal[today - i];
        if (tmp > highest) {
          highest = tmp;
          highestAge = i;
        }
      }
    } else if (value >= highest) {
      highest = value;
      highestAge = 0;
    } else {
      highestAge += 1;
    }
    /* A zero high is a bar at its high: no drawdown. */
    square = 0.0;
    if (highest !== 0.0) {
      drawdown = 100.0 * (value - highest) / highest;
      square = drawdown * drawdown;
    }
    if (today >= startIdx) {
      /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
       * in slot order, makes the last bit of a value depend on startIdx.
       * The slot about to be stored is outside the window, so the sum
       * goes around it and ends on the new square.
       */
      sumSq = 0.0;
      for (j = sqDrawdown_Idx + 1; j < optInTimePeriod; j += 1) {
        sumSq += sqDrawdown[j];
      }
      for (j = 0; j < sqDrawdown_Idx; j += 1) {
        sumSq += sqDrawdown[j];
      }
      sumSq += square;
      outReal[outIdx++] = Math.sqrt(sumSq / optInTimePeriod);
    }
    sqDrawdown[sqDrawdown_Idx] = square;
    sqDrawdown_Idx++;
    if (sqDrawdown_Idx > maxIdx_sqDrawdown) {
      sqDrawdown_Idx = 0;
    }
    today += 1;
  }
  if (sqDrawdown.length === 30) {
    ulcerRoll_sqDrawdown_slot = sqDrawdown;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 10000, 'in 2..10000']] as const;

/** @internal */
export function ulcerRollPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('ULCER_ROLL', 'startIdx', startIdx);
  endIdx = requireInt32('ULCER_ROLL', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('ULCER_ROLL', 'timePeriod', optInTimePeriod);
  requireIndexRange('ULCER_ROLL', startIdx, endIdx);
  const guardLookback = ulcerRollLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER_ROLL', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('ULCER_ROLL', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('ULCER_ROLL', 'real', inReal, guardInLen);
  requireOutput('ULCER_ROLL', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('ULCER_ROLL', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ulcerRollImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULCER_ROLL', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link ulcerRoll}, {@link ulcerRollLookback},
 * {@link ulcerRollDisplayShift}, {@link ulcerRollOpen} and
 * {@link ulcerRollOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface UlcerRollOptions {
  /**
   * Bars in the rolling high, and drawdowns in the mean (default 14; range 2 to
   * 10000; `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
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
export function ulcerRollOptionsOf(funcName: string, options: UlcerRollOptions | undefined): UlcerRollOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/**
 * What {@link ulcerRoll} returns, and {@link ulcerRollOpenAndFill} with its
 * stream.
 */
export interface UlcerRollResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Root mean square of the percent drawdowns from the rolling high. `values[k]` is
   * the value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link ulcerRoll} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UlcerRollOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ulcerRollLookback(options?: UlcerRollOptions): number {
  const o = ulcerRollOptionsOf('ULCER_ROLL lookback', options);
  return ulcerRollLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('ULCER_ROLL lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link ulcerRoll}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UlcerRollOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ulcerRollDisplayShift(outputIdx: number, options?: UlcerRollOptions): number {
  const o = ulcerRollOptionsOf('ULCER_ROLL displayShift', options);
  return ulcerRollDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('ULCER_ROLL displayShift', o.core));
}

/**
 * The Ulcer Index over a rolling high: the root mean square of the last N percent
 * drawdowns, each taken from the highest value of the N bars ending there. It
 * reads downside volatility only: 0 while the series keeps making new highs,
 * rising with the depth and the duration of declines; upside swings do not count.
 * The Ulcer Index is the denominator of the Martin ratio (Ulcer Performance
 * Index).
 *
 * Formula and more info at
 * [ta-lib.org/functions/ulcer_roll](https://ta-lib.org/functions/ulcer_roll).
 *
 * **Notes**
 * - **The input is assumed positive.** The high of each bar's window is the
 *   divisor. Where it is exactly 0 the bar counts as no drawdown. A series that
 *   reaches or crosses zero, such as an oscillator or a spread, has no meaningful
 *   result here: a high near zero is a small divisor and the output can be very
 *   large; no error is returned.
 * - The high rolls with each bar, the form StockCharts and TradingView publish: a
 *   drawdown is measured from a high up to N-1 bars before its own bar. In Peter
 *   Martin's original the high starts over at the first bar of each N-bar window,
 *   so a drawdown there is measured only from a high inside the window.
 * - A drawdown reads the N-1 bars before its own and the mean spans N drawdowns,
 *   so the first value needs 2N-1 bars.
 * - The result is in percent, between 0 and 100 on positive input: 5 is a
 *   root-mean-square drawdown of 5% of the high.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link ulcerRollLookback} is a success with empty outputs.
 *
 * @param real - Input price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link UlcerRollOptions}.
 * @returns `begIdx` and the values; see {@link UlcerRollResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type or a buffer sharing memory
 *   with a `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { ulcerRoll } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = ulcerRoll(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ulcer`](https://ta-lib.org/functions/ulcer)
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`sortino`](https://ta-lib.org/functions/sortino)
 */
export function ulcerRoll(real: ArrayLike<number>, options?: UlcerRollOptions): UlcerRollResult {
  const o = ulcerRollOptionsOf('ULCER_ROLL', options);
  if (o.endIdx === undefined) {
    requireSeries('ULCER_ROLL', 'real', real);
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER_ROLL', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  startIdx = requireInt32('ULCER_ROLL', 'startIdx', startIdx);
  endIdx = requireInt32('ULCER_ROLL', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('ULCER_ROLL', 'timePeriod', optInTimePeriod);
  requireIndexRange('ULCER_ROLL', startIdx, endIdx);
  const guardLookback = ulcerRollLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER_ROLL', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('ULCER_ROLL', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('ULCER_ROLL', 'real', inReal, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('ULCER_ROLL', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealF64 = float64(inReal);
  if (outRealArg !== undefined && overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('ULCER_ROLL', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ulcerRollImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULCER_ROLL', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live ULCER_ROLL stream: one value per closed bar, bit-identical to
 * {@link ulcerRoll} over the same series. Open it with {@link ulcerRollOpen} or
 * {@link ulcerRollOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ulcer_roll](https://ta-lib.org/functions/ulcer_roll).
 */
export class UlcerRollStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  highest: number = 0;
  /** @internal */
  highestAge: number = 0;
  /** @internal */
  sqDrawdown_Idx: number = 0;
  /** @internal */
  maxIdx_sqDrawdown: number = 0;
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cb_sqDrawdown: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): UlcerRollStream {
    return new UlcerRollStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ulcerRoll} reports them over the same bars. Each accepted `update` and
   * each `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.outRangeCount);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('ULCER_ROLL advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input price series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('ULCER_ROLL update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ULCER_ROLL update', 'real');
    }
    ulcerRollStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input price series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ULCER_ROLL peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let value = 0;
    let tmp = 0;
    let drawdown = 0;
    let square = 0;
    let sumSq = 0;
    let i = 0;
    let j = 0;
    let cur_outReal = 0;
    let highest = sp.highest;
    let highestAge = sp.highestAge;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkIdx0 = 0;
    pkSlot0 = sp.winPos_i;
    pkVal0 = inReal;
    value = inReal;
    if (highestAge >= sp.optInTimePeriod - 1) {
      highest = value;
      highestAge = 0;
      for (i = 0; i < sp.optInTimePeriod; i += 1) {
        pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
        tmp = (pkIdx0 !== pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
        if (tmp > highest) {
          highest = tmp;
          highestAge = i;
        }
      }
    } else if (value >= highest) {
      highest = value;
    } else {
      highestAge += 1;
    }
    /* A zero high is a bar at its high: no drawdown. */
    square = 0.0;
    if (highest !== 0.0) {
      drawdown = 100.0 * (value - highest) / highest;
      square = drawdown * drawdown;
    }
    /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
     * in slot order, makes the last bit of a value depend on startIdx.
     * The slot about to be stored is outside the window, so the sum
     * goes around it and ends on the new square.
     */
    sumSq = 0.0;
    for (j = sp.sqDrawdown_Idx + 1; j < sp.optInTimePeriod; j += 1) {
      sumSq += sp.cb_sqDrawdown[j];
    }
    for (j = 0; j < sp.sqDrawdown_Idx; j += 1) {
      sumSq += sp.cb_sqDrawdown[j];
    }
    sumSq += square;
    cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): UlcerRollStream {
    const c = new UlcerRollStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.highest = this.highest;
    c.highestAge = this.highestAge;
    c.sqDrawdown_Idx = this.sqDrawdown_Idx;
    c.maxIdx_sqDrawdown = this.maxIdx_sqDrawdown;
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inReal = this.win_i_inReal.slice();
    c.cb_sqDrawdown = this.cb_sqDrawdown.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function ulcerRollStepImpl(sp: UlcerRollStream, inReal: number): void {
  let value = 0;
  let tmp = 0;
  let drawdown = 0;
  let square = 0;
  let sumSq = 0;
  let i = 0;
  let j = 0;
  sp.win_i_inReal[sp.winPos_i] = inReal;
  value = inReal;
  if (sp.highestAge >= sp.optInTimePeriod - 1) {
    sp.highest = value;
    sp.highestAge = 0;
    for (i = 0; i < sp.optInTimePeriod; i += 1) {
      tmp = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
      if (tmp > sp.highest) {
        sp.highest = tmp;
        sp.highestAge = i;
      }
    }
  } else if (value >= sp.highest) {
    sp.highest = value;
    sp.highestAge = 0;
  } else {
    sp.highestAge += 1;
  }
  /* A zero high is a bar at its high: no drawdown. */
  square = 0.0;
  if (sp.highest !== 0.0) {
    drawdown = 100.0 * (value - sp.highest) / sp.highest;
    square = drawdown * drawdown;
  }
  /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
   * in slot order, makes the last bit of a value depend on startIdx.
   * The slot about to be stored is outside the window, so the sum
   * goes around it and ends on the new square.
   */
  sumSq = 0.0;
  for (j = sp.sqDrawdown_Idx + 1; j < sp.optInTimePeriod; j += 1) {
    sumSq += sp.cb_sqDrawdown[j];
  }
  for (j = 0; j < sp.sqDrawdown_Idx; j += 1) {
    sumSq += sp.cb_sqDrawdown[j];
  }
  sumSq += square;
  sp.cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
  sp.cb_sqDrawdown[sp.sqDrawdown_Idx] = square;
  sp.sqDrawdown_Idx = sp.sqDrawdown_Idx + 1;
  if (sp.sqDrawdown_Idx > sp.maxIdx_sqDrawdown) {
    sp.sqDrawdown_Idx = 0;
  }
  sp.winPos_i = sp.winPos_i + 1;
  if (sp.winPos_i >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function ulcerRollOpenImpl(
  sp: UlcerRollStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let value = 0;
  let highest = 0;
  let tmp = 0;
  let drawdown = 0;
  let square = 0;
  let sumSq = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let today = 0;
  let highestAge = 0;
  let i = 0;
  let j = 0;
  let sqDrawdown!: Float64Array;
  let sqDrawdown_Idx = 0;
  let maxIdx_sqDrawdown = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = ((2 * (optInTimePeriod - 1)) | 0);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sqDrawdown = new Float64Array(optInTimePeriod);
  maxIdx_sqDrawdown = optInTimePeriod - 1;
  sqDrawdown_Idx = 0;
  /* Start on the oldest bar of the first output's window. highestAge counts
   * the bars since the cached high; the value here has the first bar rescan.
   */
  today = startIdx - (optInTimePeriod - 1);
  highestAge = optInTimePeriod - 1;
  highest = 0.0;
  outIdx = 0;
  while (today <= endIdx) {
    value = inReal[today];
    if (highestAge >= optInTimePeriod - 1) {
      highest = value;
      highestAge = 0;
      for (i = 0; i < optInTimePeriod; i += 1) {
        tmp = inReal[today - i];
        if (tmp > highest) {
          highest = tmp;
          highestAge = i;
        }
      }
    } else if (value >= highest) {
      highest = value;
      highestAge = 0;
    } else {
      highestAge += 1;
    }
    /* A zero high is a bar at its high: no drawdown. */
    square = 0.0;
    if (highest !== 0.0) {
      drawdown = 100.0 * (value - highest) / highest;
      square = drawdown * drawdown;
    }
    if (today >= startIdx) {
      /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
       * in slot order, makes the last bit of a value depend on startIdx.
       * The slot about to be stored is outside the window, so the sum
       * goes around it and ends on the new square.
       */
      sumSq = 0.0;
      for (j = sqDrawdown_Idx + 1; j < optInTimePeriod; j += 1) {
        sumSq += sqDrawdown[j];
      }
      for (j = 0; j < sqDrawdown_Idx; j += 1) {
        sumSq += sqDrawdown[j];
      }
      sumSq += square;
      outReal[((outIdx++ * outStride) | 0)] = Math.sqrt(sumSq / optInTimePeriod);
    }
    sqDrawdown[sqDrawdown_Idx] = square;
    sqDrawdown_Idx++;
    if (sqDrawdown_Idx > maxIdx_sqDrawdown) {
      sqDrawdown_Idx = 0;
    }
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inReal = inReal.slice(historyLen - cap_i, historyLen);
  const capCb_sqDrawdown = maxIdx_sqDrawdown + 1;
  if (capCb_sqDrawdown > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.highest = highest;
  sp.highestAge = highestAge;
  sp.sqDrawdown_Idx = sqDrawdown_Idx;
  sp.maxIdx_sqDrawdown = maxIdx_sqDrawdown;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inReal = capWin_i_inReal;
  sp.cb_sqDrawdown = sqDrawdown;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function ulcerRollOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): UlcerRollStream {
  const sp = UlcerRollStream.of(core);
  const retCode = ulcerRollOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ULCER_ROLL openAndFill', inReal.length, startIdx, ulcerRollLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ulcerRollLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ULCER_ROLL openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ULCER_ROLL openAndFill', retCode);
}

/** @internal */
export function ulcerRollOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): UlcerRollStream {
  const sp = UlcerRollStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = ulcerRollOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ULCER_ROLL open', inReal.length, startIdx, ulcerRollLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ulcerRollLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ULCER_ROLL open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ULCER_ROLL open', retCode);
}

/** @internal */
export function ulcerRollOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): UlcerRollStream {
  optInTimePeriod = requireInt32('ULCER_ROLL open', 'timePeriod', optInTimePeriod);
  requireArgument('ULCER_ROLL open', 'real', inReal);
  requireHistory('ULCER_ROLL open', 'real', inReal.length);
  return ulcerRollOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function ulcerRollOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): UlcerRollStream {
  optInTimePeriod = requireInt32('ULCER_ROLL openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ULCER_ROLL openAndFill', 'real', inReal);
  requireHistory('ULCER_ROLL openAndFill', 'real', inReal.length);
  const guardLookback = ulcerRollLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER_ROLL openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ULCER_ROLL openAndFill', inReal.length, guardLookback);
  requireOutput('ULCER_ROLL openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ULCER_ROLL openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ULCER_ROLL openAndFill', 'outReal', 'real');
  }
  return ulcerRollOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ULCER_ROLL stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link ulcerRoll} there.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UlcerRollOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ulcerRollLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { ulcerRollOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = ulcerRollOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function ulcerRollOpen(real: ArrayLike<number>, options?: UlcerRollOptions): UlcerRollStream {
  const o = ulcerRollOptionsOf('ULCER_ROLL open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER_ROLL open', o.core);
  return ulcerRollOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link ulcerRollOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link ulcerRoll}.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link UlcerRollOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ulcerRoll} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ulcerRollLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { ulcerRollOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = ulcerRollOpenAndFill(series, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function ulcerRollOpenAndFill(real: ArrayLike<number>, options?: UlcerRollOptions): UlcerRollResult & { stream: UlcerRollStream } {
  const o = ulcerRollOptionsOf('ULCER_ROLL openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER_ROLL openAndFill', o.core);
  const capacity = fillCapacity(ulcerRollLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = ulcerRollOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
