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
 *  082126 MF,CC  First version (issue #237).
 */

import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, requireArgument, requireHistory, requireHistoryLength, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';

/** @internal */
export function vwapLookbackPositional(_core: Core = Core.DEFAULT): number {
  /* Cumulative from the first bar of the requested range, so the very
   * first bar already has a complete answer and nothing is consumed
   * before it. Same shape as ta_AD.c and ta_OBV.c.
   */
  return 0;
}

/** @internal */
export function vwapDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export function vwapImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sumPV = 0;
  let sumV = 0;
  let typPrice = 0;
  let volume = 0;
  let tempReal = 0;
  let vwap = 0;
  let outIdx = 0;
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  /* Volume Weighted Average Price: the average typical price paid per
   * unit of volume, accumulated from the first bar of the range.
   *
   *    VWAP = sum( TYPPRICE * Volume ) / sum( Volume )
   *
   * Every charting package anchors this to a trading session and resets
   * the two sums at each session boundary. TA-Lib takes no timestamp on
   * any function, so the anchor is the caller's choice of range: pass one
   * session's slice of bars to get that session's VWAP. This is how AD
   * and OBV, the other two cumulative volume functions, are already used
   * across session boundaries (issue #237).
   */
  sumPV = 0.0;
  sumV = 0.0;
  vwap = 0.0;
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    /* The typical price is written exactly as in ta_TYPPRICE.c so that the
     * two agree bit for bit and this stays a true composite of it.
     */
    typPrice = (inHigh[i] + inLow[i] + inClose[i]) / 3.0;
    volume = inVolume[i];
    /* A bar is weighted only if both of its terms are real numbers. That is
     * the whole condition: a NaN or an infinity in the price or the volume
     * is the only way a bar cannot be weighted, and every other bar --
     * including one that traded nothing -- is weighted normally.
     *
     * The test gates BOTH adds. Letting the volume in without its matching
     * price term would leave a weight in the divisor that nothing paid for,
     * biasing every later value: a NaN close with a good volume would drag
     * the next value 25% low.
     *
     * Skipping the bar is what makes this recoverable. These are CUMULATIVE
     * sums with no trailing term to subtract anything back out, so a single
     * non-finite bar allowed in would leave both sums non-finite for the
     * REST of the call -- the line would repeat one stale value on every
     * later bar however clean it was, silently, and looking like a plausible
     * price the whole way. Skipping keeps the state usable, so the average
     * resumes on the very next bar that can be weighted.
     *
     * Testing the two INPUTS, not the product and not the candidate sums, is
     * a measured choice:
     *
     *   - The candidate sums would have to be committed conditionally, which
     *     puts four cmovs in the loop-carried dependency chain and costs
     *     +60% on this loop. Both forms below leave the adds unconditional
     *     inside a predicted branch and measure free.
     *   - The product alone would also detect every unusable bar, one test
     *     instead of two, and measures the same. But it would additionally
     *     drop a WELL-FORMED bar whose price and volume are both finite and
     *     whose product merely overflows -- silently, and taking that bar's
     *     volume out of the divisor with it. Testing the inputs leaves that
     *     case exactly as it was before this guard existed: the overflow
     *     reaches the sum and the call reports Inf, which is the documented
     *     `double` overflow class rather than an indicator defect, and is
     *     louder than a freeze.
     *
     * So this changes behaviour for one thing only: a bar whose price or
     * volume is not a finite number. On finite data the test is always true
     * and no value the function has ever produced moves. Only the batch path
     * needs it -- the streaming Update/Peek entry points reject a non-finite
     * bar with TA_BAD_PARAM before it reaches any accumulator.
     */
    /* The product is kept in its own statement so no compiler may contract it
     * into an FMA. Contracting here would make the C output disagree with the
     * Rust, Java and C# backends under the cross-language bitwise gate. Same
     * reason as in ta_codegen/input/vwma/vwma.c.
     *
     * Computed before the guard rather than inside it, and unconditionally,
     * so it stays a per-bar temporary. Assigned only on the taken arm it
     * would instead be live across bars, and the streaming tier would carry
     * it as a fourth state field in every handle -- 8 bytes to hold a value
     * no later bar reads. The multiply on a skipped bar is discarded.
     */
    tempReal = typPrice * volume;
    if ((Number.isFinite(typPrice)) && (Number.isFinite(volume))) {
      sumPV += tempReal;
      sumV += volume;
    }
    /* Bars that traded nothing carry no weight, so a zero-volume bar in
     * the middle of a series leaves both sums untouched and repeats the
     * previous value on its own -- no arm needed for that. A bar skipped
     * by the guard above repeats it for the same reason.
     *
     * The arm below is for the one case the ratio cannot express: a
     * leading run of bars before any volume has traded, where there are
     * no weights at all and the weighted mean is undefined. The last
     * value computed is carried forward instead, which is 0.0 until the
     * first bar with volume. Volume is non-negative, so once the divisor
     * leaves zero it never returns and this arm cannot fire again.
     *
     * A successful call therefore never emits NaN or Inf (issue #112),
     * which is the divergence from pandas-ta-classic and from
     * trading-signals: the first emits NaN there, the second no bar at
     * all. Testing sumV rather than the bar's own volume also keeps a
     * negative divisor -- which no non-negative volume series can
     * produce -- out of a price-scale output, as ta_CMF.c does.
     */
    if (sumV > 0.0) {
      vwap = sumPV / sumV;
    }
    outReal[outIdx++] = vwap;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function vwapPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('VWAP', 'startIdx', startIdx);
  endIdx = requireInt32('VWAP', 'endIdx', endIdx);
  requireIndexRange('VWAP', startIdx, endIdx);
  const guardStart = clampedStart('VWAP', startIdx, vwapLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('VWAP', 'prices.high', inHigh, guardInLen);
  requireLength('VWAP', 'prices.low', inLow, guardInLen);
  requireLength('VWAP', 'prices.close', inClose, guardInLen);
  requireLength('VWAP', 'prices.volume', inVolume, guardInLen);
  requireOutput('VWAP', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  if (overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('VWAP', 'outReal', 'prices.high');
  }
  if (overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('VWAP', 'outReal', 'prices.low');
  }
  if (overlapsPartly(outReal, inCloseF64)) {
    throw sharedMemory('VWAP', 'outReal', 'prices.close');
  }
  if (overlapsPartly(outReal, inVolumeF64)) {
    throw sharedMemory('VWAP', 'outReal', 'prices.volume');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vwapImpl(core, startIdx, endIdx, inHighF64, inLowF64, inCloseF64, inVolumeF64, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VWAP', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link vwap}, {@link vwapLookback}, {@link vwapDisplayShift},
 * {@link vwapOpen} and {@link vwapOpenAndFill}. Every key is optional: an omitted
 * or `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface VwapOptions {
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
export function vwapOptionsOf(funcName: string, options: VwapOptions | undefined): VwapOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link vwap} returns, and {@link vwapOpenAndFill} with its stream. */
export interface VwapResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Volume weighted average price, cumulative from the first bar of the range.
   * `values[k]` is the value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link vwap} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VwapOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function vwapLookback(options?: VwapOptions): number {
  const o = vwapOptionsOf('VWAP lookback', options);
  return vwapLookbackPositional(coreOf('VWAP lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link vwap}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VwapOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function vwapDisplayShift(outputIdx: number, options?: VwapOptions): number {
  const o = vwapOptionsOf('VWAP displayShift', options);
  return vwapDisplayShiftPositional(outputIdx, coreOf('VWAP displayShift', o.core));
}

/**
 * Volume Weighted Average Price: the average price paid per unit of volume traded,
 * accumulated from the first bar of the range onward. Because every bar is
 * weighted by the volume that traded on it, VWAP tracks where the bulk of the
 * money actually changed hands rather than where the last trade printed. Price
 * above VWAP is read as buyers paying up relative to the session's average cost,
 * price below it as the reverse, which is why execution desks quote fills against
 * it. VWAP is a running mean, not a moving average: it has no window and no decay,
 * so each new bar carries a smaller share of the total and the line grows steadily
 * more sluggish the further it runs from its anchor. It stays within the range of
 * the typical prices it averages, but over a long trending range it can sit far
 * from the current price.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vwap](https://ta-lib.org/functions/vwap).
 *
 * **Notes**
 * - The sums run from the first bar of the range and are never reset. Charting
 *   packages anchor VWAP to a trading session and restart it at each session
 *   boundary; no TA-Lib function takes a timestamp or a session boundary, so the
 *   anchor is the range the caller asks for — pass one session's bars to get that
 *   session's VWAP. This is how AD and OBV, the other cumulative volume functions,
 *   are already used across sessions.
 * - Volume is expected to be non-negative. A zero-volume bar carries no weight, so
 *   one occurring after volume has traded leaves the average exactly where it was.
 *   Before *any* volume has traded there are no weights at all and the weighted
 *   mean is undefined; those bars carry the previous value forward, which is 0
 *   until the first bar with volume. A successful call never emits NaN or ±Inf.
 *   Other implementations differ here: pandas-ta-classic divides through and emits
 *   NaN, and trading-signals emits no value for the bar at all.
 * - A bar whose price or volume is not a finite number cannot be weighted, so it
 *   is left out of the average entirely and repeats the previous value. It is
 *   skipped, not absorbed: the running average stays usable and resumes on the
 *   next bar that can be weighted, rather than being held at one stale value for
 *   the remainder of the range.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link vwapLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 *   `volume`: Volume of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link VwapOptions}.
 * @returns `begIdx` and the values; see {@link VwapResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an input too short for the
 *   range, a buffer that is empty, too short or of the wrong type or a buffer
 *   sharing memory with a `Float64Array` input it is not. Checked before anything is
 *   written.
 *
 * @example
 * ```ts
 * import { vwap } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = vwap({ high, low, close, volume });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ad`](https://ta-lib.org/functions/ad)
 * @see [`obv`](https://ta-lib.org/functions/obv)
 * @see [`typprice`](https://ta-lib.org/functions/typprice)
 * @see [`vwma`](https://ta-lib.org/functions/vwma)
 */
export function vwap(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: VwapOptions): VwapResult {
  requireArgument('VWAP', 'prices', prices);
  const o = vwapOptionsOf('VWAP', options);
  if (o.endIdx === undefined) {
    requireSeries('VWAP', 'prices.high', prices.high);
    requireSeries('VWAP', 'prices.low', prices.low);
    requireSeries('VWAP', 'prices.close', prices.close);
    requireSeries('VWAP', 'prices.volume', prices.volume);
  }
  const core = coreOf('VWAP', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const inVolume = prices.volume;
  const outRealArg = o.outReal;
  startIdx = requireInt32('VWAP', 'startIdx', startIdx);
  endIdx = requireInt32('VWAP', 'endIdx', endIdx);
  requireIndexRange('VWAP', startIdx, endIdx);
  const guardStart = clampedStart('VWAP', startIdx, vwapLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('VWAP', 'prices.high', inHigh, guardInLen);
  requireLength('VWAP', 'prices.low', inLow, guardInLen);
  requireLength('VWAP', 'prices.close', inClose, guardInLen);
  requireLength('VWAP', 'prices.volume', inVolume, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('VWAP', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  if (outRealArg !== undefined && overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('VWAP', 'outReal', 'prices.high');
  }
  if (outRealArg !== undefined && overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('VWAP', 'outReal', 'prices.low');
  }
  if (outRealArg !== undefined && overlapsPartly(outReal, inCloseF64)) {
    throw sharedMemory('VWAP', 'outReal', 'prices.close');
  }
  if (outRealArg !== undefined && overlapsPartly(outReal, inVolumeF64)) {
    throw sharedMemory('VWAP', 'outReal', 'prices.volume');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vwapImpl(core, startIdx, endIdx, inHighF64, inLowF64, inCloseF64, inVolumeF64, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VWAP', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live VWAP stream: one value per closed bar, bit-identical to {@link vwap} over
 * the same series. Open it with {@link vwapOpen} or {@link vwapOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vwap](https://ta-lib.org/functions/vwap).
 */
export class VwapStream {
  /** @internal */
  core: Core;
  /** @internal */
  sumPV: number = 0;
  /** @internal */
  sumV: number = 0;
  /** @internal */
  vwap: number = 0;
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
  static of(core: Core): VwapStream {
    return new VwapStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link vwap} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('VWAP advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, volume: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('VWAP update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close) || !Number.isFinite(volume)) {
      throw nonFiniteBar('VWAP update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : !Number.isFinite(close) ? 'close' : 'volume');
    }
    vwapStepImpl(this, high, low, close, volume);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number, close: number, volume: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close) || !Number.isFinite(volume)) {
      throw nonFiniteBar('VWAP peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : !Number.isFinite(close) ? 'close' : 'volume');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    const inVolume = volume;
    {
      let typPrice = 0;
      let volume = 0;
      let tempReal = 0;
      let cur_outReal = 0;
      let sumPV = sp.sumPV;
      let sumV = sp.sumV;
      let vwap = sp.vwap;
      /* The typical price is written exactly as in ta_TYPPRICE.c so that the
       * two agree bit for bit and this stays a true composite of it.
       */
      typPrice = (inHigh + inLow + inClose) / 3.0;
      volume = inVolume;
      /* A bar is weighted only if both of its terms are real numbers. That is
       * the whole condition: a NaN or an infinity in the price or the volume
       * is the only way a bar cannot be weighted, and every other bar --
       * including one that traded nothing -- is weighted normally.
       *
       * The test gates BOTH adds. Letting the volume in without its matching
       * price term would leave a weight in the divisor that nothing paid for,
       * biasing every later value: a NaN close with a good volume would drag
       * the next value 25% low.
       *
       * Skipping the bar is what makes this recoverable. These are CUMULATIVE
       * sums with no trailing term to subtract anything back out, so a single
       * non-finite bar allowed in would leave both sums non-finite for the
       * REST of the call -- the line would repeat one stale value on every
       * later bar however clean it was, silently, and looking like a plausible
       * price the whole way. Skipping keeps the state usable, so the average
       * resumes on the very next bar that can be weighted.
       *
       * Testing the two INPUTS, not the product and not the candidate sums, is
       * a measured choice:
       *
       *   - The candidate sums would have to be committed conditionally, which
       *     puts four cmovs in the loop-carried dependency chain and costs
       *     +60% on this loop. Both forms below leave the adds unconditional
       *     inside a predicted branch and measure free.
       *   - The product alone would also detect every unusable bar, one test
       *     instead of two, and measures the same. But it would additionally
       *     drop a WELL-FORMED bar whose price and volume are both finite and
       *     whose product merely overflows -- silently, and taking that bar's
       *     volume out of the divisor with it. Testing the inputs leaves that
       *     case exactly as it was before this guard existed: the overflow
       *     reaches the sum and the call reports Inf, which is the documented
       *     `double` overflow class rather than an indicator defect, and is
       *     louder than a freeze.
       *
       * So this changes behaviour for one thing only: a bar whose price or
       * volume is not a finite number. On finite data the test is always true
       * and no value the function has ever produced moves. Only the batch path
       * needs it -- the streaming Update/Peek entry points reject a non-finite
       * bar with TA_BAD_PARAM before it reaches any accumulator.
       */
      /* The product is kept in its own statement so no compiler may contract it
       * into an FMA. Contracting here would make the C output disagree with the
       * Rust, Java and C# backends under the cross-language bitwise gate. Same
       * reason as in ta_codegen/input/vwma/vwma.c.
       *
       * Computed before the guard rather than inside it, and unconditionally,
       * so it stays a per-bar temporary. Assigned only on the taken arm it
       * would instead be live across bars, and the streaming tier would carry
       * it as a fourth state field in every handle -- 8 bytes to hold a value
       * no later bar reads. The multiply on a skipped bar is discarded.
       */
      tempReal = typPrice * volume;
      if ((Number.isFinite(typPrice)) && (Number.isFinite(volume))) {
        sumPV += tempReal;
        sumV += volume;
      }
      /* Bars that traded nothing carry no weight, so a zero-volume bar in
       * the middle of a series leaves both sums untouched and repeats the
       * previous value on its own -- no arm needed for that. A bar skipped
       * by the guard above repeats it for the same reason.
       *
       * The arm below is for the one case the ratio cannot express: a
       * leading run of bars before any volume has traded, where there are
       * no weights at all and the weighted mean is undefined. The last
       * value computed is carried forward instead, which is 0.0 until the
       * first bar with volume. Volume is non-negative, so once the divisor
       * leaves zero it never returns and this arm cannot fire again.
       *
       * A successful call therefore never emits NaN or Inf (issue #112),
       * which is the divergence from pandas-ta-classic and from
       * trading-signals: the first emits NaN there, the second no bar at
       * all. Testing sumV rather than the bar's own volume also keeps a
       * negative divisor -- which no non-negative volume series can
       * produce -- out of a price-scale output, as ta_CMF.c does.
       */
      if (sumV > 0.0) {
        vwap = sumPV / sumV;
      }
      cur_outReal = vwap;
      return cur_outReal;
    }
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
  clone(): VwapStream {
    const c = new VwapStream(this.core);
    c.sumPV = this.sumPV;
    c.sumV = this.sumV;
    c.vwap = this.vwap;
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function vwapStepImpl(sp: VwapStream, inHigh: number, inLow: number, inClose: number, inVolume: number): void {
  let typPrice = 0;
  let volume = 0;
  let tempReal = 0;
  /* The typical price is written exactly as in ta_TYPPRICE.c so that the
   * two agree bit for bit and this stays a true composite of it.
   */
  typPrice = (inHigh + inLow + inClose) / 3.0;
  volume = inVolume;
  /* A bar is weighted only if both of its terms are real numbers. That is
   * the whole condition: a NaN or an infinity in the price or the volume
   * is the only way a bar cannot be weighted, and every other bar --
   * including one that traded nothing -- is weighted normally.
   *
   * The test gates BOTH adds. Letting the volume in without its matching
   * price term would leave a weight in the divisor that nothing paid for,
   * biasing every later value: a NaN close with a good volume would drag
   * the next value 25% low.
   *
   * Skipping the bar is what makes this recoverable. These are CUMULATIVE
   * sums with no trailing term to subtract anything back out, so a single
   * non-finite bar allowed in would leave both sums non-finite for the
   * REST of the call -- the line would repeat one stale value on every
   * later bar however clean it was, silently, and looking like a plausible
   * price the whole way. Skipping keeps the state usable, so the average
   * resumes on the very next bar that can be weighted.
   *
   * Testing the two INPUTS, not the product and not the candidate sums, is
   * a measured choice:
   *
   *   - The candidate sums would have to be committed conditionally, which
   *     puts four cmovs in the loop-carried dependency chain and costs
   *     +60% on this loop. Both forms below leave the adds unconditional
   *     inside a predicted branch and measure free.
   *   - The product alone would also detect every unusable bar, one test
   *     instead of two, and measures the same. But it would additionally
   *     drop a WELL-FORMED bar whose price and volume are both finite and
   *     whose product merely overflows -- silently, and taking that bar's
   *     volume out of the divisor with it. Testing the inputs leaves that
   *     case exactly as it was before this guard existed: the overflow
   *     reaches the sum and the call reports Inf, which is the documented
   *     `double` overflow class rather than an indicator defect, and is
   *     louder than a freeze.
   *
   * So this changes behaviour for one thing only: a bar whose price or
   * volume is not a finite number. On finite data the test is always true
   * and no value the function has ever produced moves. Only the batch path
   * needs it -- the streaming Update/Peek entry points reject a non-finite
   * bar with TA_BAD_PARAM before it reaches any accumulator.
   */
  /* The product is kept in its own statement so no compiler may contract it
   * into an FMA. Contracting here would make the C output disagree with the
   * Rust, Java and C# backends under the cross-language bitwise gate. Same
   * reason as in ta_codegen/input/vwma/vwma.c.
   *
   * Computed before the guard rather than inside it, and unconditionally,
   * so it stays a per-bar temporary. Assigned only on the taken arm it
   * would instead be live across bars, and the streaming tier would carry
   * it as a fourth state field in every handle -- 8 bytes to hold a value
   * no later bar reads. The multiply on a skipped bar is discarded.
   */
  tempReal = typPrice * volume;
  if ((Number.isFinite(typPrice)) && (Number.isFinite(volume))) {
    sp.sumPV += tempReal;
    sp.sumV += volume;
  }
  /* Bars that traded nothing carry no weight, so a zero-volume bar in
   * the middle of a series leaves both sums untouched and repeats the
   * previous value on its own -- no arm needed for that. A bar skipped
   * by the guard above repeats it for the same reason.
   *
   * The arm below is for the one case the ratio cannot express: a
   * leading run of bars before any volume has traded, where there are
   * no weights at all and the weighted mean is undefined. The last
   * value computed is carried forward instead, which is 0.0 until the
   * first bar with volume. Volume is non-negative, so once the divisor
   * leaves zero it never returns and this arm cannot fire again.
   *
   * A successful call therefore never emits NaN or Inf (issue #112),
   * which is the divergence from pandas-ta-classic and from
   * trading-signals: the first emits NaN there, the second no bar at
   * all. Testing sumV rather than the bar's own volume also keeps a
   * negative divisor -- which no non-negative volume series can
   * produce -- out of a price-scale output, as ta_CMF.c does.
   */
  if (sp.sumV > 0.0) {
    sp.vwap = sp.sumPV / sp.sumV;
  }
  sp.cur_outReal = sp.vwap;
}

function vwapOpenImpl(
  sp: VwapStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let sumPV = 0;
  let sumV = 0;
  let typPrice = 0;
  let volume = 0;
  let tempReal = 0;
  let vwap = 0;
  let outIdx = 0;
  let i = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length || inVolume.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Volume Weighted Average Price: the average typical price paid per
   * unit of volume, accumulated from the first bar of the range.
   *
   *    VWAP = sum( TYPPRICE * Volume ) / sum( Volume )
   *
   * Every charting package anchors this to a trading session and resets
   * the two sums at each session boundary. TA-Lib takes no timestamp on
   * any function, so the anchor is the caller's choice of range: pass one
   * session's slice of bars to get that session's VWAP. This is how AD
   * and OBV, the other two cumulative volume functions, are already used
   * across session boundaries (issue #237).
   */
  sumPV = 0.0;
  sumV = 0.0;
  vwap = 0.0;
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    /* The typical price is written exactly as in ta_TYPPRICE.c so that the
     * two agree bit for bit and this stays a true composite of it.
     */
    typPrice = (inHigh[i] + inLow[i] + inClose[i]) / 3.0;
    volume = inVolume[i];
    /* A bar is weighted only if both of its terms are real numbers. That is
     * the whole condition: a NaN or an infinity in the price or the volume
     * is the only way a bar cannot be weighted, and every other bar --
     * including one that traded nothing -- is weighted normally.
     *
     * The test gates BOTH adds. Letting the volume in without its matching
     * price term would leave a weight in the divisor that nothing paid for,
     * biasing every later value: a NaN close with a good volume would drag
     * the next value 25% low.
     *
     * Skipping the bar is what makes this recoverable. These are CUMULATIVE
     * sums with no trailing term to subtract anything back out, so a single
     * non-finite bar allowed in would leave both sums non-finite for the
     * REST of the call -- the line would repeat one stale value on every
     * later bar however clean it was, silently, and looking like a plausible
     * price the whole way. Skipping keeps the state usable, so the average
     * resumes on the very next bar that can be weighted.
     *
     * Testing the two INPUTS, not the product and not the candidate sums, is
     * a measured choice:
     *
     *   - The candidate sums would have to be committed conditionally, which
     *     puts four cmovs in the loop-carried dependency chain and costs
     *     +60% on this loop. Both forms below leave the adds unconditional
     *     inside a predicted branch and measure free.
     *   - The product alone would also detect every unusable bar, one test
     *     instead of two, and measures the same. But it would additionally
     *     drop a WELL-FORMED bar whose price and volume are both finite and
     *     whose product merely overflows -- silently, and taking that bar's
     *     volume out of the divisor with it. Testing the inputs leaves that
     *     case exactly as it was before this guard existed: the overflow
     *     reaches the sum and the call reports Inf, which is the documented
     *     `double` overflow class rather than an indicator defect, and is
     *     louder than a freeze.
     *
     * So this changes behaviour for one thing only: a bar whose price or
     * volume is not a finite number. On finite data the test is always true
     * and no value the function has ever produced moves. Only the batch path
     * needs it -- the streaming Update/Peek entry points reject a non-finite
     * bar with TA_BAD_PARAM before it reaches any accumulator.
     */
    /* The product is kept in its own statement so no compiler may contract it
     * into an FMA. Contracting here would make the C output disagree with the
     * Rust, Java and C# backends under the cross-language bitwise gate. Same
     * reason as in ta_codegen/input/vwma/vwma.c.
     *
     * Computed before the guard rather than inside it, and unconditionally,
     * so it stays a per-bar temporary. Assigned only on the taken arm it
     * would instead be live across bars, and the streaming tier would carry
     * it as a fourth state field in every handle -- 8 bytes to hold a value
     * no later bar reads. The multiply on a skipped bar is discarded.
     */
    tempReal = typPrice * volume;
    if ((Number.isFinite(typPrice)) && (Number.isFinite(volume))) {
      sumPV += tempReal;
      sumV += volume;
    }
    /* Bars that traded nothing carry no weight, so a zero-volume bar in
     * the middle of a series leaves both sums untouched and repeats the
     * previous value on its own -- no arm needed for that. A bar skipped
     * by the guard above repeats it for the same reason.
     *
     * The arm below is for the one case the ratio cannot express: a
     * leading run of bars before any volume has traded, where there are
     * no weights at all and the weighted mean is undefined. The last
     * value computed is carried forward instead, which is 0.0 until the
     * first bar with volume. Volume is non-negative, so once the divisor
     * leaves zero it never returns and this arm cannot fire again.
     *
     * A successful call therefore never emits NaN or Inf (issue #112),
     * which is the divergence from pandas-ta-classic and from
     * trading-signals: the first emits NaN there, the second no bar at
     * all. Testing sumV rather than the bar's own volume also keeps a
     * negative divisor -- which no non-negative volume series can
     * produce -- out of a price-scale output, as ta_CMF.c does.
     */
    if (sumV > 0.0) {
      vwap = sumPV / sumV;
    }
    outReal[((outIdx++ * outStride) | 0)] = vwap;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.sumPV = sumPV;
  sp.sumV = sumV;
  sp.vwap = vwap;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function vwapOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): VwapStream {
  const sp = VwapStream.of(core);
  const retCode = vwapOpenImpl(sp, inHigh, inLow, inClose, inVolume, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VWAP openAndFill', inHigh.length, startIdx, vwapLookbackPositional(core));
  }
  throw streamFailure('VWAP openAndFill', retCode);
}

/** @internal */
export function vwapOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
): VwapStream {
  const sp = VwapStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = vwapOpenImpl(sp, inHigh, inLow, inClose, inVolume, startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VWAP open', inHigh.length, startIdx, vwapLookbackPositional(core));
  }
  throw streamFailure('VWAP open', retCode);
}

/** @internal */
export function vwapOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): VwapStream {
  requireArgument('VWAP open', 'prices.high', inHigh);
  requireHistory('VWAP open', 'prices.high', inHigh.length);
  requireArgument('VWAP open', 'prices.low', inLow);
  requireArgument('VWAP open', 'prices.close', inClose);
  requireArgument('VWAP open', 'prices.volume', inVolume);
  requireHistoryLength('VWAP open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('VWAP open', 'prices.close', inClose.length, inHigh.length);
  requireHistoryLength('VWAP open', 'prices.volume', inVolume.length, inHigh.length);
  return vwapOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), float64(inVolume), 0);
}

/** @internal */
export function vwapOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): VwapStream {
  requireArgument('VWAP openAndFill', 'prices.high', inHigh);
  requireHistory('VWAP openAndFill', 'prices.high', inHigh.length);
  requireArgument('VWAP openAndFill', 'prices.low', inLow);
  requireArgument('VWAP openAndFill', 'prices.close', inClose);
  requireArgument('VWAP openAndFill', 'prices.volume', inVolume);
  const guardOutLen = openFillCount('VWAP openAndFill', inHigh.length, vwapLookbackPositional(core));
  requireHistoryLength('VWAP openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('VWAP openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireHistoryLength('VWAP openAndFill', 'prices.volume', inVolume.length, inHigh.length);
  requireOutput('VWAP openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('VWAP openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('VWAP openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('VWAP openAndFill', 'outReal', 'prices.close');
  }
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('VWAP openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('VWAP openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('VWAP openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('VWAP openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('VWAP openAndFill', 'outReal', 'prices.volume');
  }
  return vwapOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, inVolumeF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live VWAP stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link vwap} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar. `volume`: Volume of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VwapOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vwapLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or histories of different lengths.
 *
 * @example
 * ```ts
 * import { vwapOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = vwapOpen({ high, low, close, volume });
 * const peeked = stream.peek(101.4, 99.1, 100.9, 12345); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9, 12345); // the bar closes
 * ```
 */
export function vwapOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: VwapOptions): VwapStream {
  requireArgument('VWAP open', 'prices', prices);
  const o = vwapOptionsOf('VWAP open', options);
  const core = coreOf('VWAP open', o.core);
  return vwapOpenPositional(prices.high, prices.low, prices.close, prices.volume, core);
}

/**
 * {@link vwapOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link vwap}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar. `volume`: Volume of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link VwapOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link vwap} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vwapLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, histories of different lengths or
 *   a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { vwapOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = vwapOpenAndFill({ high, low, close, volume });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function vwapOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: VwapOptions): VwapResult & { stream: VwapStream } {
  requireArgument('VWAP openAndFill', 'prices', prices);
  const o = vwapOptionsOf('VWAP openAndFill', options);
  const core = coreOf('VWAP openAndFill', o.core);
  const capacity = fillCapacity(vwapLookbackPositional(core), prices.high, prices.low, prices.close, prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = vwapOpenAndFillPositional(prices.high, prices.low, prices.close, prices.volume, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
