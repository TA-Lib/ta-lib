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
 *  KM       Kartik Maheshwari
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120226 KM     Initial Version (#627).
 *  120226 MF,CC  One division per new peak; 4 bars per batch pass (#627).
 */

import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireHistory, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';

/* Using ulcer_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

/** @internal */
export function ulcerLookbackPositional(optInTimePeriod: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return -1;
  }
  return optInTimePeriod - 1;
}

/** @internal */
export function ulcerDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (ulcerLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export function ulcerImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let peak = 0;
  let scale = 0;
  let value = 0;
  let drawdown = 0;
  let sumSq = 0;
  let p0 = 0;
  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let lookback = 0;
  let today = 0;
  let outIdx = 0;
  let i = 0;
  let j = 0;
  let b = 0;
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
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  outIdx = 0;
  today = startIdx;
  /* 4 bars per pass, each lane with its own peak, scale and sum, scanned in
   * the base's order: the same bits, with 4 independent chains in flight.
   * Every window of a pass is read before any of its outputs is written, and
   * the next pass reads past them, so outReal may alias inReal.
   */
  while (today + 3 <= endIdx) {
    b = today - lookback;
    p0 = inReal[b];
    p1 = inReal[b + 1];
    p2 = inReal[b + 2];
    p3 = inReal[b + 3];
    c0 = 0.0;
    if (p0 !== 0.0) {
      c0 = 100.0 / p0;
    }
    c1 = 0.0;
    if (p1 !== 0.0) {
      c1 = 100.0 / p1;
    }
    c2 = 0.0;
    if (p2 !== 0.0) {
      c2 = 100.0 / p2;
    }
    c3 = 0.0;
    if (p3 !== 0.0) {
      c3 = 100.0 / p3;
    }
    s0 = 0.0;
    s1 = 0.0;
    s2 = 0.0;
    s3 = 0.0;
    for (j = 1; j < optInTimePeriod; j += 1) {
      value = inReal[b + j];
      if (value > p0) {
        p0 = value;
        c0 = 0.0;
        if (p0 !== 0.0) {
          c0 = 100.0 / p0;
        }
      }
      drawdown = (value - p0) * c0;
      s0 += drawdown * drawdown;
      value = inReal[b + j + 1];
      if (value > p1) {
        p1 = value;
        c1 = 0.0;
        if (p1 !== 0.0) {
          c1 = 100.0 / p1;
        }
      }
      drawdown = (value - p1) * c1;
      s1 += drawdown * drawdown;
      value = inReal[b + j + 2];
      if (value > p2) {
        p2 = value;
        c2 = 0.0;
        if (p2 !== 0.0) {
          c2 = 100.0 / p2;
        }
      }
      drawdown = (value - p2) * c2;
      s2 += drawdown * drawdown;
      value = inReal[b + j + 3];
      if (value > p3) {
        p3 = value;
        c3 = 0.0;
        if (p3 !== 0.0) {
          c3 = 100.0 / p3;
        }
      }
      drawdown = (value - p3) * c3;
      s3 += drawdown * drawdown;
    }
    outReal[outIdx] = Math.sqrt(s0 / optInTimePeriod);
    outReal[outIdx + 1] = Math.sqrt(s1 / optInTimePeriod);
    outReal[outIdx + 2] = Math.sqrt(s2 / optInTimePeriod);
    outReal[outIdx + 3] = Math.sqrt(s3 / optInTimePeriod);
    outIdx += 4;
    today += 4;
  }
  while (today <= endIdx) {
    peak = 0.0;
    scale = 0.0;
    sumSq = 0.0;
    for (i = optInTimePeriod; i-- !== 0; ) {
      value = inReal[today - i];
      if (i === optInTimePeriod - 1 || value > peak) {
        peak = value;
        scale = 0.0;
        if (peak !== 0.0) {
          scale = 100.0 / peak;
        }
      }
      drawdown = (value - peak) * scale;
      sumSq += drawdown * drawdown;
    }
    outReal[outIdx++] = Math.sqrt(sumSq / optInTimePeriod);
    today += 1;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 10000, 'in 2..10000']] as const;

/** @internal */
export function ulcerPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('ULCER', 'startIdx', startIdx);
  endIdx = requireInt32('ULCER', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('ULCER', 'timePeriod', optInTimePeriod);
  requireIndexRange('ULCER', startIdx, endIdx);
  const guardLookback = ulcerLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('ULCER', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('ULCER', 'real', inReal, guardInLen);
  requireOutput('ULCER', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('ULCER', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ulcerImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULCER', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link ulcer}, {@link ulcerLookback}, {@link ulcerDisplayShift},
 * {@link ulcerOpen} and {@link ulcerOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface UlcerOptions {
  /**
   * Bars in each window (default 14; range 2 to 10000; `Core.INTEGER_DEFAULT`
   * selects the default).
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
export function ulcerOptionsOf(funcName: string, options: UlcerOptions | undefined): UlcerOptions {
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

/** What {@link ulcer} returns, and {@link ulcerOpenAndFill} with its stream. */
export interface UlcerResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Root mean square of the percent drawdowns from the window's running peak.
   * `values[k]` is the value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link ulcer} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UlcerOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ulcerLookback(options?: UlcerOptions): number {
  const o = ulcerOptionsOf('ULCER lookback', options);
  return ulcerLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('ULCER lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link ulcer}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UlcerOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function ulcerDisplayShift(outputIdx: number, options?: UlcerOptions): number {
  const o = ulcerOptionsOf('ULCER displayShift', options);
  return ulcerDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('ULCER displayShift', o.core));
}

/**
 * Peter Martin's Ulcer Index: the root mean square of the percent drawdowns from
 * the highest earlier value in each N-bar window. It reads downside volatility
 * only: 0 while the series keeps making new highs, rising with the depth and the
 * duration of declines; upside swings do not count. The Ulcer Index is the
 * denominator of the Martin ratio (Ulcer Performance Index).
 *
 * Formula and more info at
 * [ta-lib.org/functions/ulcer](https://ta-lib.org/functions/ulcer).
 *
 * **Notes**
 * - **The input is assumed positive.** The highest earlier value in the window is
 *   the divisor. Where it is exactly 0 the bar counts as no drawdown. A series
 *   that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here: a peak near zero is a small divisor and the output can
 *   be very large; no error is returned.
 * - The peak starts over at the first bar of each window, as in Martin's own
 *   computation, so the first value needs N bars. ULCER_ROLL measures each bar
 *   from the high of the N bars ending at it instead, the form StockCharts and
 *   TradingView publish.
 * - Every bar of the window counts in the mean, new highs included.
 * - The result is in percent, between 0 and 100 on positive input: 5 is a
 *   root-mean-square drawdown of 5% of the peak.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link ulcerLookback} is a success with empty outputs.
 *
 * @param real - Input price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link UlcerOptions}.
 * @returns `begIdx` and the values; see {@link UlcerResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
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
 * import { ulcer } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = ulcer(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ulcerRoll`](https://ta-lib.org/functions/ulcer_roll)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`sortino`](https://ta-lib.org/functions/sortino)
 */
export function ulcer(real: ArrayLike<number>, options?: UlcerOptions): UlcerResult {
  const o = ulcerOptionsOf('ULCER', options);
  if (o.endIdx === undefined) {
    requireSeries('ULCER', 'real', real);
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  startIdx = requireInt32('ULCER', 'startIdx', startIdx);
  endIdx = requireInt32('ULCER', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('ULCER', 'timePeriod', optInTimePeriod);
  requireIndexRange('ULCER', startIdx, endIdx);
  const guardLookback = ulcerLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('ULCER', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('ULCER', 'real', inReal, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('ULCER', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealF64 = float64(inReal);
  if (outRealArg !== undefined && overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('ULCER', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ulcerImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULCER', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live ULCER stream: one value per closed bar, bit-identical to {@link ulcer}
 * over the same series. Open it with {@link ulcerOpen} or
 * {@link ulcerOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ulcer](https://ta-lib.org/functions/ulcer).
 */
export class UlcerStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inReal: Float64Array = new Float64Array(1);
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
  static of(core: Core): UlcerStream {
    return new UlcerStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ulcer} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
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
      throw streamFailure('ULCER advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      throw streamFailure('ULCER update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ULCER update', 'real');
    }
    ulcerStepImpl(this, real);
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
      throw nonFiniteBar('ULCER peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let peak = 0;
    let scale = 0;
    let value = 0;
    let drawdown = 0;
    let sumSq = 0;
    let i = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkIdx0 = 0;
    pkSlot0 = sp.winPos_i;
    pkVal0 = inReal;
    peak = 0.0;
    scale = 0.0;
    sumSq = 0.0;
    for (i = sp.optInTimePeriod; i-- !== 0; ) {
      pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
      value = (pkIdx0 !== pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
      if (i === sp.optInTimePeriod - 1 || value > peak) {
        peak = value;
        scale = 0.0;
        if (peak !== 0.0) {
          scale = 100.0 / peak;
        }
      }
      drawdown = (value - peak) * scale;
      sumSq += drawdown * drawdown;
    }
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
  clone(): UlcerStream {
    const c = new UlcerStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inReal = this.win_i_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function ulcerStepImpl(sp: UlcerStream, inReal: number): void {
  let peak = 0;
  let scale = 0;
  let value = 0;
  let drawdown = 0;
  let sumSq = 0;
  let i = 0;
  sp.win_i_inReal[sp.winPos_i] = inReal;
  peak = 0.0;
  scale = 0.0;
  sumSq = 0.0;
  for (i = sp.optInTimePeriod; i-- !== 0; ) {
    value = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
    if (i === sp.optInTimePeriod - 1 || value > peak) {
      peak = value;
      scale = 0.0;
      if (peak !== 0.0) {
        scale = 100.0 / peak;
      }
    }
    drawdown = (value - peak) * scale;
    sumSq += drawdown * drawdown;
  }
  sp.cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
  sp.winPos_i = sp.winPos_i + 1;
  if (sp.winPos_i >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function ulcerOpenImpl(
  sp: UlcerStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let lookback = 0;
  let today = 0;
  let outIdx = 0;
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
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = startIdx;
  outIdx = 0;
  today = startIdx;
  /* Each window is summed afresh, oldest bar first, so a value does not
   * depend on startIdx. Keep the term unconditional: at a new peak or a tie
   * it is +0.0, a zero peak gives a zero scale, and a test around it is a
   * second branch per bar.
   */
  while (today <= endIdx) {
    let peak = 0;
    let scale = 0;
    let value = 0;
    let drawdown = 0;
    let sumSq = 0;
    let i = 0;
    peak = 0.0;
    scale = 0.0;
    sumSq = 0.0;
    for (i = optInTimePeriod; i-- !== 0; ) {
      value = inReal[today - i];
      if (i === optInTimePeriod - 1 || value > peak) {
        peak = value;
        scale = 0.0;
        if (peak !== 0.0) {
          scale = 100.0 / peak;
        }
      }
      drawdown = (value - peak) * scale;
      sumSq += drawdown * drawdown;
    }
    outReal[((outIdx++ * outStride) | 0)] = Math.sqrt(sumSq / optInTimePeriod);
    today += 1;
  }
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inReal = inReal.slice(historyLen - cap_i, historyLen);
  sp.optInTimePeriod = optInTimePeriod;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inReal = capWin_i_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function ulcerOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): UlcerStream {
  const sp = UlcerStream.of(core);
  const retCode = ulcerOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ULCER openAndFill', inReal.length, startIdx, ulcerLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ulcerLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ULCER openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ULCER openAndFill', retCode);
}

/** @internal */
export function ulcerOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): UlcerStream {
  const sp = UlcerStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = ulcerOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ULCER open', inReal.length, startIdx, ulcerLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ulcerLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ULCER open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ULCER open', retCode);
}

/** @internal */
export function ulcerOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): UlcerStream {
  optInTimePeriod = requireInt32('ULCER open', 'timePeriod', optInTimePeriod);
  requireArgument('ULCER open', 'real', inReal);
  requireHistory('ULCER open', 'real', inReal.length);
  return ulcerOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function ulcerOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): UlcerStream {
  optInTimePeriod = requireInt32('ULCER openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ULCER openAndFill', 'real', inReal);
  requireHistory('ULCER openAndFill', 'real', inReal.length);
  const guardLookback = ulcerLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ULCER openAndFill', inReal.length, guardLookback);
  requireOutput('ULCER openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ULCER openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ULCER openAndFill', 'outReal', 'real');
  }
  return ulcerOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ULCER stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link ulcer} there.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UlcerOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ulcerLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { ulcerOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = ulcerOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function ulcerOpen(real: ArrayLike<number>, options?: UlcerOptions): UlcerStream {
  const o = ulcerOptionsOf('ULCER open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER open', o.core);
  return ulcerOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link ulcerOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link ulcer}.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link UlcerOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ulcer} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ulcerLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { ulcerOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = ulcerOpenAndFill(series, { timePeriod: 14 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function ulcerOpenAndFill(real: ArrayLike<number>, options?: UlcerOptions): UlcerResult & { stream: UlcerStream } {
  const o = ulcerOptionsOf('ULCER openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER openAndFill', o.core);
  const capacity = fillCapacity(ulcerLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = ulcerOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
