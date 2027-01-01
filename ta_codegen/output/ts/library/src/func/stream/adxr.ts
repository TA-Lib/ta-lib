// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { AdxStream, adxOpenAndFillInternal } from '../stream/adx.ts';
import { PARAM_RANGES, adxrLookbackPositional, adxrOptionsOf } from '../shared/adxr.ts';
import type { AdxrOptions, AdxrResult } from '../shared/adxr.ts';
import type { adxr } from '../batch/adxr.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live ADXR stream: one value per closed bar, bit-identical to {@link adxr} over
 * the same series. Open it with {@link adxrOpen} or {@link adxrOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/adxr](https://ta-lib.org/functions/adxr).
 */
export class AdxrStream {
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  lagPos0: number = 0;
  /** @internal */
  lagCap0: number = 0;
  /** @internal */
  lagBuf0: Float64Array = new Float64Array(1);
  /** @internal */
  sub0!: AdxStream;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): AdxrStream {
    return new AdxrStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link adxr} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.nextEvent - this.left);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.nextEvent - this.left > Core.INDEX_MAX) {
      throw streamFailure('ADXR advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(high) || !isNumber(low) || !isNumber(close)) {
      return +adxrUpdateEvent(this, high, low, close);
    }
    const cur_adx = this.sub0.step(high, low, close);
    const lagBuf0 = this.lagBuf0;
    const lagTap0_0 = lagBuf0[this.lagPos0];
    const lagPosL0 = this.lagPos0;
    lagBuf0[lagPosL0] = cur_adx;
    const lagPosL0_2 = lagPosL0 + 1;
    this.lagPos0 = lagPosL0_2 & ((lagPosL0_2 - this.lagCap0) >> 31);
    const cur_outReal = (cur_adx + lagTap0_0) / 2.0;
    this.cur_outReal = cur_outReal;
    this.left = left - 1;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number, close: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('ADXR peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let cur_adx = 0;
    let cur_outReal = 0;
    let lagTap0_0 = 0;
    cur_adx = sp.sub0.peek(inHigh, inLow, inClose);
    lagTap0_0 = sp.lagBuf0[sp.lagPos0];
    cur_outReal = ((cur_adx + lagTap0_0) / 2.0);
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): AdxrStream {
    const c = new AdxrStream();
    c.cur_outReal = this.cur_outReal;
    c.lagPos0 = this.lagPos0;
    c.lagCap0 = this.lagCap0;
    c.lagBuf0 = this.lagBuf0.slice();
    c.sub0 = this.sub0.clone();
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function adxrUpdateEvent(sp: AdxrStream, high: number, low: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('ADXR update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('ADXR update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  adxrStepImpl(sp, high, low, close);
  sp.left--;
  return sp.cur_outReal;
}

function adxrStepImpl(sp: AdxrStream, inHigh: number, inLow: number, inClose: number): void {
  const cur_adx = sp.sub0.step(inHigh, inLow, inClose);
  const lagBuf0 = sp.lagBuf0;
  const lagTap0_0 = lagBuf0[sp.lagPos0];
  const lagPosL0 = sp.lagPos0;
  lagBuf0[lagPosL0] = cur_adx;
  const lagPosL0_2 = lagPosL0 + 1;
  sp.lagPos0 = lagPosL0_2 & ((lagPosL0_2 - sp.lagCap0) >> 31);
  sp.cur_outReal = (cur_adx + lagTap0_0) / 2.0;
}

function adxrOpenImpl(
  sp: AdxrStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let adx!: Float64Array;
  let adxrLookback = 0;
  let outIdx = 0;
  let nbElement = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < adxrLookbackPositional(optInTimePeriod, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outReal = outStride === 1 ? outReal : new Float64Array(historyLen);
  let lagPos0 = 0;
  let lagCap0 = 0;
  let lagBuf0!: Float64Array;
  let lagD0_0 = 0;
  let lagNb0 = 0;
  /* Original implementation from Wilder's book was doing some integer
   * rounding in its calculations.
   *
   * This was understandable in the context that at the time the book
   * was written, most user were doing the calculation by hand.
   *
   * For a computer, rounding is unnecessary (and even problematic when inputs
   * are close to 1).
   *
   * TA-Lib does not do the rounding.
   */
  /* Move up the start index if there is not
   * enough initial data.
   * Always one price bar gets consumed.
   */
  adxrLookback = adxrLookbackPositional(optInTimePeriod, core);
  if (startIdx < adxrLookback) {
    startIdx = adxrLookback;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  adx = new Float64Array(endIdx - startIdx + optInTimePeriod);
  /* Compute ADX over a range that starts (period-1) bars earlier, so each
   * ADXR bar can pair the current ADX with the ADX from (period-1) bars ago.
   */
  const sub0 = adxOpenAndFillInternal(core, inHigh, inLow, inClose, startIdx - (optInTimePeriod - 1), optInTimePeriod, outBegIdx, outNBElement, adx);
  lagNb0 = outNBElement.value;
  /* ADXR[k] = (ADX[k] + ADX[k-(period-1)]) / 2. Walking a single cursor over
   * the ADXR output, the current ADX is adx[k+(period-1)] and the lagged one
   * is adx[k]; the ADX range holds (period-1) more elements than the output.
   */
  nbElement = outNBElement.value - (optInTimePeriod - 1);
  if (nbElement < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lagD0_0 = lagNb0 - nbElement;
  if (lagD0_0 < 1 || lagD0_0 > lagNb0 - 1) {
    return RetCode.INTERNAL_ERROR;
  }
  lagCap0 = lagD0_0;
  lagBuf0 = new Float64Array(lagCap0 > 0 ? lagCap0 : 1);
  lagBuf0.set(adx.subarray(lagNb0 - lagCap0, lagNb0), 0);
  lagPos0 = 0;
  for (outIdx = 0; outIdx < nbElement; outIdx += 1) {
    sc_outReal[outIdx] = ((adx[outIdx + (optInTimePeriod - 1)] + adx[outIdx]) / 2.0);
  }
  outBegIdx.value = startIdx;
  outNBElement.value = nbElement;
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.sub0 = sub0;
  sp.lagPos0 = lagPos0;
  sp.lagCap0 = lagCap0;
  sp.lagBuf0 = lagBuf0;
  sp.cur_outReal = sc_outReal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function adxrOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): AdxrStream {
  const sp = AdxrStream.of();
  const retCode = adxrOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ADXR openAndFill', inHigh.length, startIdx, adxrLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && adxrLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ADXR openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ADXR openAndFill', retCode);
}

/** @internal */
export function adxrOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): AdxrStream {
  const sp = AdxrStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = adxrOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ADXR open', inHigh.length, startIdx, adxrLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && adxrLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ADXR open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ADXR open', retCode);
}

/** @internal */
export function adxrOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): AdxrStream {
  optInTimePeriod = requireInt32('ADXR open', 'timePeriod', optInTimePeriod);
  requireArgument('ADXR open', 'prices.high', inHigh);
  requireHistory('ADXR open', 'prices.high', inHigh.length);
  requireArgument('ADXR open', 'prices.low', inLow);
  requireArgument('ADXR open', 'prices.close', inClose);
  requireHistoryLength('ADXR open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('ADXR open', 'prices.close', inClose.length, inHigh.length);
  return adxrOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function adxrOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): AdxrStream {
  optInTimePeriod = requireInt32('ADXR openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ADXR openAndFill', 'prices.high', inHigh);
  requireHistory('ADXR openAndFill', 'prices.high', inHigh.length);
  requireArgument('ADXR openAndFill', 'prices.low', inLow);
  requireArgument('ADXR openAndFill', 'prices.close', inClose);
  const guardLookback = adxrLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ADXR openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ADXR openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('ADXR openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('ADXR openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('ADXR openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ADXR openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ADXR openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('ADXR openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('ADXR openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('ADXR openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('ADXR openAndFill', 'outReal', 'prices.close');
  }
  return adxrOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ADXR stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link adxr} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AdxrOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `adxrLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { adxrOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = adxrOpen({ high, low, close }, { timePeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function adxrOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AdxrOptions): AdxrStream {
  requireArgument('ADXR open', 'prices', prices);
  const o = adxrOptionsOf('ADXR open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ADXR open', o.core);
  return adxrOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, core);
}

/**
 * {@link adxrOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link adxr}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AdxrOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link adxr} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `adxrLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { adxrOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = adxrOpenAndFill({ high, low, close }, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function adxrOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AdxrOptions): AdxrResult & { stream: AdxrStream } {
  requireArgument('ADXR openAndFill', 'prices', prices);
  const o = adxrOptionsOf('ADXR openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ADXR openAndFill', o.core);
  const capacity = fillCapacity(adxrLookbackPositional(optInTimePeriod, core), prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = adxrOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
