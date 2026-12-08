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
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  112605 MF   Fix outBegIdx when startIdx != 0
 */

import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, requireArgument, requireHistory, requireHistoryLength, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';

/** @internal */
export function medpriceLookbackPositional(_core: Core = Core.DEFAULT): number {
  /* This function have no lookback needed. */
  return 0;
}

/** @internal */
export function medpriceDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export function medpriceImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let outIdx = 0;
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  /* MEDPRICE = (High + Low ) / 2
   * This is the high and low of the same price bar.
   *
   * See MIDPRICE to use instead the highest high and lowest
   * low over multiple price bar.
   */
  outIdx = 0;
  i = startIdx;
  if (i <= endIdx) {
    const _wn = endIdx - i + 1;
    const _w2_0 = outIdx;
    const _w0_0 = i;
    const _w1_0 = i;
    for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
      outReal[(_w2_0 + _wk) | 0] = (inHigh[(_w0_0 + _wk) | 0] + inLow[(_w1_0 + _wk) | 0]) / 2.0;
      outReal[(_w2_0 + _wk + 1) | 0] = (inHigh[(_w0_0 + _wk + 1) | 0] + inLow[(_w1_0 + _wk + 1) | 0]) / 2.0;
      outReal[(_w2_0 + _wk + 2) | 0] = (inHigh[(_w0_0 + _wk + 2) | 0] + inLow[(_w1_0 + _wk + 2) | 0]) / 2.0;
      outReal[(_w2_0 + _wk + 3) | 0] = (inHigh[(_w0_0 + _wk + 3) | 0] + inLow[(_w1_0 + _wk + 3) | 0]) / 2.0;
    }
    for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
      outReal[(_w2_0 + _wk) | 0] = (inHigh[(_w0_0 + _wk) | 0] + inLow[(_w1_0 + _wk) | 0]) / 2.0;
    }
    i += _wn;
    outIdx += _wn;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function medpricePositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('MEDPRICE', 'startIdx', startIdx);
  endIdx = requireInt32('MEDPRICE', 'endIdx', endIdx);
  requireIndexRange('MEDPRICE', startIdx, endIdx);
  const guardStart = clampedStart('MEDPRICE', startIdx, medpriceLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('MEDPRICE', 'prices.high', inHigh, guardInLen);
  requireLength('MEDPRICE', 'prices.low', inLow, guardInLen);
  requireOutput('MEDPRICE', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('MEDPRICE', 'outReal', 'prices.high');
  }
  if (overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('MEDPRICE', 'outReal', 'prices.low');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = medpriceImpl(core, startIdx, endIdx, inHighF64, inLowF64, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MEDPRICE', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link medprice}, {@link medpriceLookback},
 * {@link medpriceDisplayShift}, {@link medpriceOpen} and
 * {@link medpriceOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface MedpriceOptions {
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
export function medpriceOptionsOf(funcName: string, options: MedpriceOptions | undefined): MedpriceOptions {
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

/** What {@link medprice} returns, and {@link medpriceOpenAndFill} with its stream. */
export interface MedpriceResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Midpoint of each bar's high and low. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link medprice} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MedpriceOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function medpriceLookback(options?: MedpriceOptions): number {
  const o = medpriceOptionsOf('MEDPRICE lookback', options);
  return medpriceLookbackPositional(coreOf('MEDPRICE lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link medprice}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MedpriceOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function medpriceDisplayShift(outputIdx: number, options?: MedpriceOptions): number {
  const o = medpriceOptionsOf('MEDPRICE displayShift', options);
  return medpriceDisplayShiftPositional(outputIdx, coreOf('MEDPRICE displayShift', o.core));
}

/**
 * Median Price: the midpoint of each bar's high and low. A price-transform
 * overlay.
 *
 * Formula and more info at
 * [ta-lib.org/functions/medprice](https://ta-lib.org/functions/medprice).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link medpriceLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MedpriceOptions}.
 * @returns `begIdx` and the values; see {@link MedpriceResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { medprice } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = medprice({ high, low });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`midprice`](https://ta-lib.org/functions/midprice)
 * @see [`avgprice`](https://ta-lib.org/functions/avgprice)
 * @see [`typprice`](https://ta-lib.org/functions/typprice)
 * @see [`wclprice`](https://ta-lib.org/functions/wclprice)
 */
export function medprice(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MedpriceOptions): MedpriceResult {
  requireArgument('MEDPRICE', 'prices', prices);
  const o = medpriceOptionsOf('MEDPRICE', options);
  if (o.endIdx === undefined) {
    requireSeries('MEDPRICE', 'prices.high', prices.high);
    requireSeries('MEDPRICE', 'prices.low', prices.low);
  }
  const core = coreOf('MEDPRICE', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outRealArg = o.outReal;
  startIdx = requireInt32('MEDPRICE', 'startIdx', startIdx);
  endIdx = requireInt32('MEDPRICE', 'endIdx', endIdx);
  requireIndexRange('MEDPRICE', startIdx, endIdx);
  const guardStart = clampedStart('MEDPRICE', startIdx, medpriceLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('MEDPRICE', 'prices.high', inHigh, guardInLen);
  requireLength('MEDPRICE', 'prices.low', inLow, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('MEDPRICE', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outRealArg !== undefined && overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('MEDPRICE', 'outReal', 'prices.high');
  }
  if (outRealArg !== undefined && overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('MEDPRICE', 'outReal', 'prices.low');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = medpriceImpl(core, startIdx, endIdx, inHighF64, inLowF64, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MEDPRICE', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live MEDPRICE stream: one value per closed bar, bit-identical to
 * {@link medprice} over the same series. Open it with {@link medpriceOpen} or
 * {@link medpriceOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/medprice](https://ta-lib.org/functions/medprice).
 */
export class MedpriceStream {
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
  static of(core: Core): MedpriceStream {
    return new MedpriceStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link medprice} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('MEDPRICE advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('MEDPRICE update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('MEDPRICE update', !Number.isFinite(high) ? 'high' : 'low');
    }
    medpriceStepImpl(this, high, low);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('MEDPRICE peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const inHigh = high;
    const inLow = low;
    let cur_outReal = 0;
    cur_outReal = (inHigh + inLow) / 2.0;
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
  clone(): MedpriceStream {
    const c = new MedpriceStream(this.core);
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function medpriceStepImpl(sp: MedpriceStream, inHigh: number, inLow: number): void {
  sp.cur_outReal = (inHigh + inLow) / 2.0;
}

function medpriceOpenImpl(
  sp: MedpriceStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let i = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* MEDPRICE = (High + Low ) / 2
   * This is the high and low of the same price bar.
   *
   * See MIDPRICE to use instead the highest high and lowest
   * low over multiple price bar.
   */
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    outReal[((outIdx++ * outStride) | 0)] = (inHigh[i] + inLow[i]) / 2.0;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function medpriceOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): MedpriceStream {
  const sp = MedpriceStream.of(core);
  const retCode = medpriceOpenImpl(sp, inHigh, inLow, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MEDPRICE openAndFill', inHigh.length, startIdx, medpriceLookbackPositional(core));
  }
  throw streamFailure('MEDPRICE openAndFill', retCode);
}

/** @internal */
export function medpriceOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
): MedpriceStream {
  const sp = MedpriceStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = medpriceOpenImpl(sp, inHigh, inLow, startIdx + 1 < inHigh.length ? inHigh.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = medpriceLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.outRangeCount = inHigh.length - sp.outRangeBegIdx;
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MEDPRICE open', inHigh.length, startIdx, medpriceLookbackPositional(core));
  }
  throw streamFailure('MEDPRICE open', retCode);
}

/** @internal */
export function medpriceOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): MedpriceStream {
  requireArgument('MEDPRICE open', 'prices.high', inHigh);
  requireHistory('MEDPRICE open', 'prices.high', inHigh.length);
  requireArgument('MEDPRICE open', 'prices.low', inLow);
  requireHistoryLength('MEDPRICE open', 'prices.low', inLow.length, inHigh.length);
  return medpriceOpenInternal(core, float64(inHigh), float64(inLow), 0);
}

/** @internal */
export function medpriceOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MedpriceStream {
  requireArgument('MEDPRICE openAndFill', 'prices.high', inHigh);
  requireHistory('MEDPRICE openAndFill', 'prices.high', inHigh.length);
  requireArgument('MEDPRICE openAndFill', 'prices.low', inLow);
  const guardOutLen = openFillCount('MEDPRICE openAndFill', inHigh.length, medpriceLookbackPositional(core));
  requireHistoryLength('MEDPRICE openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('MEDPRICE openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('MEDPRICE openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('MEDPRICE openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('MEDPRICE openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('MEDPRICE openAndFill', 'outReal', 'prices.low');
  }
  return medpriceOpenAndFillInternal(core, inHighF64, inLowF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live MEDPRICE stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link medprice} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MedpriceOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `medpriceLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { medpriceOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = medpriceOpen({ high, low });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function medpriceOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MedpriceOptions): MedpriceStream {
  requireArgument('MEDPRICE open', 'prices', prices);
  const o = medpriceOptionsOf('MEDPRICE open', options);
  const core = coreOf('MEDPRICE open', o.core);
  return medpriceOpenPositional(prices.high, prices.low, core);
}

/**
 * {@link medpriceOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link medprice}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MedpriceOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link medprice} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `medpriceLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, histories of different
 *   lengths or a buffer too short, of the wrong type or starting where another
 *   buffer or a `Float64Array` input starts, or, on a history long enough to open,
 *   one sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { medpriceOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const { stream, begIdx, values } = medpriceOpenAndFill({ high, low });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function medpriceOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MedpriceOptions): MedpriceResult & { stream: MedpriceStream } {
  requireArgument('MEDPRICE openAndFill', 'prices', prices);
  const o = medpriceOptionsOf('MEDPRICE openAndFill', options);
  const core = coreOf('MEDPRICE openAndFill', o.core);
  const capacity = fillCapacity(medpriceLookbackPositional(core), prices.high, prices.low);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = medpriceOpenAndFillPositional(prices.high, prices.low, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
