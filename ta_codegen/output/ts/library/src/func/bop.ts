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
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  112605 MF    Initial coding.
 *  082326 MF,CC Fix #253. Test the bar range exactly instead of against the
 *               fixed TA_IS_ZERO_OR_NEG band, which zeroed the output for any
 *               instrument quoted small enough to fall under it.
 *  120926 MF,CC #691 TS batch divides on every bar and picks the result.
 *               Bit-identical.
 *  121026 MF,CC C alternate: store the quotient, then overwrite it, so gcc
 *               vectorizes the loop.
 */

import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, requireArgument, requireHistory, requireHistoryLength, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';

/* Using bop_ALT1 for TA_ALT={BATCH,TS} */

/** @internal */
export function bopLookbackPositional(_core: Core = Core.DEFAULT): number {
  return 0;
}

/** @internal */
export function bopDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export function bopImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let outIdx = 0;
  let i = 0;
  let tempReal = 0;
  let ratio = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  /* BOP = (Close - Open)/(High - Low) */
  outIdx = 0;
  i = startIdx;
  if (i <= endIdx) {
    const _wn = endIdx - i + 1;
    const _w1_0 = i;
    const _w2_0 = i;
    const _w0_0 = i;
    const _w3_0 = i;
    const _w4_0 = outIdx;
    for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
      /* BOP is a fraction of the bar's own range, so it is scale-free and the
       * divisor only has to be positive. An exact test, not the fixed
       * TA_IS_ZERO_OR_NEG band it used to be: the range carries the quote unit,
       * and that band zeroed the output for any instrument quoted below it
       * (issue #253).
       */
      tempReal = inHigh[(_w1_0 + _wk) | 0] - inLow[(_w2_0 + _wk) | 0];
      ratio = (inClose[(_w0_0 + _wk) | 0] - inOpen[(_w3_0 + _wk) | 0]) / tempReal;
      outReal[(_w4_0 + _wk) | 0] = (tempReal <= 0.0) ? 0.0 : ratio;
      tempReal = inHigh[(_w1_0 + _wk + 1) | 0] - inLow[(_w2_0 + _wk + 1) | 0];
      ratio = (inClose[(_w0_0 + _wk + 1) | 0] - inOpen[(_w3_0 + _wk + 1) | 0]) / tempReal;
      outReal[(_w4_0 + _wk + 1) | 0] = (tempReal <= 0.0) ? 0.0 : ratio;
      tempReal = inHigh[(_w1_0 + _wk + 2) | 0] - inLow[(_w2_0 + _wk + 2) | 0];
      ratio = (inClose[(_w0_0 + _wk + 2) | 0] - inOpen[(_w3_0 + _wk + 2) | 0]) / tempReal;
      outReal[(_w4_0 + _wk + 2) | 0] = (tempReal <= 0.0) ? 0.0 : ratio;
      tempReal = inHigh[(_w1_0 + _wk + 3) | 0] - inLow[(_w2_0 + _wk + 3) | 0];
      ratio = (inClose[(_w0_0 + _wk + 3) | 0] - inOpen[(_w3_0 + _wk + 3) | 0]) / tempReal;
      outReal[(_w4_0 + _wk + 3) | 0] = (tempReal <= 0.0) ? 0.0 : ratio;
    }
    for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
      /* BOP is a fraction of the bar's own range, so it is scale-free and the
       * divisor only has to be positive. An exact test, not the fixed
       * TA_IS_ZERO_OR_NEG band it used to be: the range carries the quote unit,
       * and that band zeroed the output for any instrument quoted below it
       * (issue #253).
       */
      tempReal = inHigh[(_w1_0 + _wk) | 0] - inLow[(_w2_0 + _wk) | 0];
      ratio = (inClose[(_w0_0 + _wk) | 0] - inOpen[(_w3_0 + _wk) | 0]) / tempReal;
      outReal[(_w4_0 + _wk) | 0] = (tempReal <= 0.0) ? 0.0 : ratio;
    }
    i += _wn;
    outIdx += _wn;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function bopPositional(
  startIdx: number,
  endIdx: number,
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('BOP', 'startIdx', startIdx);
  endIdx = requireInt32('BOP', 'endIdx', endIdx);
  requireIndexRange('BOP', startIdx, endIdx);
  const guardStart = clampedStart('BOP', startIdx, bopLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('BOP', 'prices.open', inOpen, guardInLen);
  requireLength('BOP', 'prices.high', inHigh, guardInLen);
  requireLength('BOP', 'prices.low', inLow, guardInLen);
  requireLength('BOP', 'prices.close', inClose, guardInLen);
  requireOutput('BOP', 'outReal', outReal, guardOutLen, Float64Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (overlapsPartly(outReal, inOpenF64)) {
    throw sharedMemory('BOP', 'outReal', 'prices.open');
  }
  if (overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('BOP', 'outReal', 'prices.high');
  }
  if (overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('BOP', 'outReal', 'prices.low');
  }
  if (overlapsPartly(outReal, inCloseF64)) {
    throw sharedMemory('BOP', 'outReal', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = bopImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('BOP', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link bop}, {@link bopLookback}, {@link bopDisplayShift},
 * {@link bopOpen} and {@link bopOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface BopOptions {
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
export function bopOptionsOf(funcName: string, options: BopOptions | undefined): BopOptions {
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

/** What {@link bop} returns, and {@link bopOpenAndFill} with its stream. */
export interface BopResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Balance of Power value per bar. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link bop} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link BopOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function bopLookback(options?: BopOptions): number {
  const o = bopOptionsOf('BOP lookback', options);
  return bopLookbackPositional(coreOf('BOP lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link bop}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link BopOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function bopDisplayShift(outputIdx: number, options?: BopOptions): number {
  const o = bopOptionsOf('BOP displayShift', options);
  return bopDisplayShiftPositional(outputIdx, coreOf('BOP displayShift', o.core));
}

/**
 * Balance Of Power compares where the close sits relative to the open, normalized
 * by the bar's high-low range. A per-bar oscillator with no smoothing. Positive:
 * close above open (buyers dominated); negative: sellers dominated.
 *
 * Formula and more info at
 * [ta-lib.org/functions/bop](https://ta-lib.org/functions/bop).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link bopLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `open`: Open price of
 *   each bar. `high`: High price of each bar. `low`: Low price of each bar. `close`:
 *   Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link BopOptions}.
 * @returns `begIdx` and the values; see {@link BopResult}. Each output is a view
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
 * import { bop } from 'ta-lib';
 *
 * const open = new Float64Array(252); // your data, oldest first
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = bop({ open, high, low, close });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`imi`](https://ta-lib.org/functions/imi)
 * @see [`qstick`](https://ta-lib.org/functions/qstick)
 */
export function bop(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: BopOptions): BopResult {
  requireArgument('BOP', 'prices', prices);
  const o = bopOptionsOf('BOP', options);
  if (o.endIdx === undefined) {
    requireSeries('BOP', 'prices.open', prices.open);
    requireSeries('BOP', 'prices.high', prices.high);
    requireSeries('BOP', 'prices.low', prices.low);
    requireSeries('BOP', 'prices.close', prices.close);
  }
  const core = coreOf('BOP', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.open.length - 1 : o.endIdx;
  const inOpen = prices.open;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  startIdx = requireInt32('BOP', 'startIdx', startIdx);
  endIdx = requireInt32('BOP', 'endIdx', endIdx);
  requireIndexRange('BOP', startIdx, endIdx);
  const guardStart = clampedStart('BOP', startIdx, bopLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('BOP', 'prices.open', inOpen, guardInLen);
  requireLength('BOP', 'prices.high', inHigh, guardInLen);
  requireLength('BOP', 'prices.low', inLow, guardInLen);
  requireLength('BOP', 'prices.close', inClose, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('BOP', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outRealArg !== undefined && overlapsPartly(outReal, inOpenF64)) {
    throw sharedMemory('BOP', 'outReal', 'prices.open');
  }
  if (outRealArg !== undefined && overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('BOP', 'outReal', 'prices.high');
  }
  if (outRealArg !== undefined && overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('BOP', 'outReal', 'prices.low');
  }
  if (outRealArg !== undefined && overlapsPartly(outReal, inCloseF64)) {
    throw sharedMemory('BOP', 'outReal', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = bopImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('BOP', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live BOP stream: one value per closed bar, bit-identical to {@link bop} over
 * the same series. Open it with {@link bopOpen} or {@link bopOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/bop](https://ta-lib.org/functions/bop).
 */
export class BopStream {
  /** @internal */
  core: Core;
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
  static of(core: Core): BopStream {
    return new BopStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link bop} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('BOP advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(open: number, high: number, low: number, close: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('BOP update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('BOP update', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    bopStepImpl(this, open, high, low, close);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(open: number, high: number, low: number, close: number): number {
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('BOP peek', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const inOpen = open;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let tempReal = 0;
    let cur_outReal = 0;
    /* BOP is a fraction of the bar's own range, so it is scale-free and the
     * divisor only has to be positive. An exact test, not the fixed
     * TA_IS_ZERO_OR_NEG band it used to be: the range carries the quote unit,
     * and that band zeroed the output for any instrument quoted below it
     * (issue #253).
     */
    tempReal = inHigh - inLow;
    if (tempReal <= 0.0) {
      cur_outReal = 0.0;
    } else {
      cur_outReal = (inClose - inOpen) / tempReal;
    }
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
  clone(): BopStream {
    const c = new BopStream(this.core);
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function bopStepImpl(sp: BopStream, inOpen: number, inHigh: number, inLow: number, inClose: number): void {
  let tempReal = 0;
  /* BOP is a fraction of the bar's own range, so it is scale-free and the
   * divisor only has to be positive. An exact test, not the fixed
   * TA_IS_ZERO_OR_NEG band it used to be: the range carries the quote unit,
   * and that band zeroed the output for any instrument quoted below it
   * (issue #253).
   */
  tempReal = inHigh - inLow;
  if (tempReal <= 0.0) {
    sp.cur_outReal = 0.0;
  } else {
    sp.cur_outReal = (inClose - inOpen) / tempReal;
  }
}

function bopOpenImpl(
  sp: BopStream,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let i = 0;
  let tempReal = 0;
  const historyLen = inOpen.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inHigh.length !== inOpen.length || inLow.length !== inOpen.length || inClose.length !== inOpen.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* BOP = (Close - Open)/(High - Low) */
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    /* BOP is a fraction of the bar's own range, so it is scale-free and the
     * divisor only has to be positive. An exact test, not the fixed
     * TA_IS_ZERO_OR_NEG band it used to be: the range carries the quote unit,
     * and that band zeroed the output for any instrument quoted below it
     * (issue #253).
     */
    tempReal = inHigh[i] - inLow[i];
    if (tempReal <= 0.0) {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    } else {
      outReal[((outIdx++ * outStride) | 0)] = (inClose[i] - inOpen[i]) / tempReal;
    }
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function bopOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): BopStream {
  const sp = BopStream.of(core);
  const retCode = bopOpenImpl(sp, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BOP openAndFill', inOpen.length, startIdx, bopLookbackPositional(core));
  }
  throw streamFailure('BOP openAndFill', retCode);
}

/** @internal */
export function bopOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
): BopStream {
  const sp = BopStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = bopOpenImpl(sp, inOpen, inHigh, inLow, inClose, startIdx + 1 < inOpen.length ? inOpen.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = bopLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.outRangeCount = inOpen.length - sp.outRangeBegIdx;
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BOP open', inOpen.length, startIdx, bopLookbackPositional(core));
  }
  throw streamFailure('BOP open', retCode);
}

/** @internal */
export function bopOpenPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): BopStream {
  requireArgument('BOP open', 'prices.open', inOpen);
  requireHistory('BOP open', 'prices.open', inOpen.length);
  requireArgument('BOP open', 'prices.high', inHigh);
  requireArgument('BOP open', 'prices.low', inLow);
  requireArgument('BOP open', 'prices.close', inClose);
  requireHistoryLength('BOP open', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('BOP open', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('BOP open', 'prices.close', inClose.length, inOpen.length);
  return bopOpenInternal(core, float64(inOpen), float64(inHigh), float64(inLow), float64(inClose), 0);
}

/** @internal */
export function bopOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): BopStream {
  requireArgument('BOP openAndFill', 'prices.open', inOpen);
  requireHistory('BOP openAndFill', 'prices.open', inOpen.length);
  requireArgument('BOP openAndFill', 'prices.high', inHigh);
  requireArgument('BOP openAndFill', 'prices.low', inLow);
  requireArgument('BOP openAndFill', 'prices.close', inClose);
  const guardOutLen = openFillCount('BOP openAndFill', inOpen.length, bopLookbackPositional(core));
  requireHistoryLength('BOP openAndFill', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('BOP openAndFill', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('BOP openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('BOP openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inOpenF64.buffer && outReal.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('BOP openAndFill', 'outReal', 'prices.open');
  }
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('BOP openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('BOP openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('BOP openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inOpenF64)) {
    throw sharedMemory('BOP openAndFill', 'outReal', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('BOP openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('BOP openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('BOP openAndFill', 'outReal', 'prices.close');
  }
  return bopOpenAndFillInternal(core, inOpenF64, inHighF64, inLowF64, inCloseF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live BOP stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link bop} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link BopOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `bopLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or histories of different lengths.
 *
 * @example
 * ```ts
 * import { bopOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = bopOpen({ open, high, low, close });
 * const peeked = stream.peek(100.2, 101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function bopOpen(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: BopOptions): BopStream {
  requireArgument('BOP open', 'prices', prices);
  const o = bopOptionsOf('BOP open', options);
  const core = coreOf('BOP open', o.core);
  return bopOpenPositional(prices.open, prices.high, prices.low, prices.close, core);
}

/**
 * {@link bopOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link bop}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link BopOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link bop} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `bopLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, histories of different lengths or
 *   a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { bopOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = bopOpenAndFill({ open, high, low, close });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function bopOpenAndFill(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: BopOptions): BopResult & { stream: BopStream } {
  requireArgument('BOP openAndFill', 'prices', prices);
  const o = bopOptionsOf('BOP openAndFill', options);
  const core = coreOf('BOP openAndFill', o.core);
  const capacity = fillCapacity(bopLookbackPositional(core), prices.open, prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = bopOpenAndFillPositional(prices.open, prices.high, prices.low, prices.close, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
