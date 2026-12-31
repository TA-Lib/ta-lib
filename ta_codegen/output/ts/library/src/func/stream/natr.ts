// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, natrLookbackPositional, natrOptionsOf } from '../shared/natr.ts';
import type { NatrOptions, NatrResult } from '../shared/natr.ts';
import type { natr } from '../batch/natr.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live NATR stream: one value per closed bar, bit-identical to {@link natr} over
 * the same series. Open it with {@link natrOpen} or {@link natrOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/natr](https://ta-lib.org/functions/natr).
 */
export class NatrStream {
  /** @internal */
  prevATR: number = 0;
  /** @internal */
  wAlpha: number = 0;
  /** @internal */
  wBeta: number = 0;
  /** @internal */
  lag1_inClose: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): NatrStream {
    return new NatrStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link natr} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('NATR advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
    const left = this.left;
    if (left <= 0 || !finite(high) || !finite(low) || !finite(close)) {
      return +natrUpdateEvent(this, high, low, close);
    }
    const tempCY = this.lag1_inClose;
    let greatest = high - low;
    const abs = Math.abs;
    const val2 = abs(tempCY - high);
    if (val2 > greatest) {
      greatest = val2;
    }
    const val3 = abs(tempCY - low);
    if (val3 > greatest) {
      greatest = val3;
    }
    const prevATR = fma(this.wBeta, this.prevATR, this.wAlpha * greatest);
    this.prevATR = prevATR;
    const answer: number = close !== 0.0 ? prevATR / close * 100.0 : 0.0;
    this.lag1_inClose = close;
    this.cur_outReal = answer;
    this.left = (left - 1) | 0;
    return answer;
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
      throw nonFiniteBar('NATR peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let tempValue = 0;
    let val2 = 0;
    let val3 = 0;
    let greatest = 0;
    let tempCY = 0;
    let tempLT = 0;
    let tempHT = 0;
    let cur_outReal = 0;
    let prevATR = sp.prevATR;
    /* Find the greatest of the 3 values. */
    tempLT = inLow;
    tempHT = inHigh;
    tempCY = sp.lag1_inClose;
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    prevATR = fma(sp.wBeta, prevATR, sp.wAlpha * greatest);
    tempValue = inClose;
    if (tempValue !== 0.0) {
      cur_outReal = prevATR / tempValue * 100.0;
    } else {
      cur_outReal = 0.0;
    }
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
  clone(): NatrStream {
    const c = new NatrStream();
    c.prevATR = this.prevATR;
    c.wAlpha = this.wAlpha;
    c.wBeta = this.wBeta;
    c.lag1_inClose = this.lag1_inClose;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function natrUpdateEvent(sp: NatrStream, high: number, low: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('NATR update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('NATR update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  natrStepImpl(sp, high, low, close);
  sp.left--;
  return sp.cur_outReal;
}

function natrStepImpl(sp: NatrStream, inHigh: number, inLow: number, inClose: number): void {
  const tempCY = sp.lag1_inClose;
  let greatest = inHigh - inLow;
  const abs = Math.abs;
  const val2 = abs(tempCY - inHigh);
  if (val2 > greatest) {
    greatest = val2;
  }
  const val3 = abs(tempCY - inLow);
  if (val3 > greatest) {
    greatest = val3;
  }
  const prevATR = fma(sp.wBeta, sp.prevATR, sp.wAlpha * greatest);
  sp.prevATR = prevATR;
  if (inClose !== 0.0) {
    sp.cur_outReal = prevATR / inClose * 100.0;
  } else {
    sp.cur_outReal = 0.0;
  }
  sp.lag1_inClose = inClose;
}

function natrOpenImpl(
  sp: NatrStream,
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
  let i = 0;
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let nbATR = 0;
  let prevATR = 0;
  let periodTotal = 0;
  let tempValue = 0;
  let wAlpha = 0;
  let wBeta = 0;
  let val2 = 0;
  let val3 = 0;
  let greatest = 0;
  let tempCY = 0;
  let tempLT = 0;
  let tempHT = 0;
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
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* This function is very similar as ATR, except
   * it is being normalized as follow:
   *
   *    NATR = (ATR(period) / Close) * 100
   *
   *
   * Normalization make the ATR function more relevant
   * in the folllowing scenario:
   *    - Long term analysis where the price changes drastically.
   *    - Cross-market or cross-security ATR comparison.
   *
   * More Info:
   *      Technical Analysis of Stock & Commodities (TASC)
   *      May 2006 by John Forman
   */
  /* Average True Range is the greatest of the following:
   *
   *  val1 = distance from today's high to today's low.
   *  val2 = distance from yesterday's close to today's high.
   *  val3 = distance from yesterday's close to today's low.
   *
   * These value are averaged for the specified period using
   * Wilder method. This method have an unstable period comparable
   * to an Exponential Moving Average (EMA).
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackTotal = natrLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* wAlpha is derived FROM wBeta, never the reverse: only that order makes
   * wAlpha + wBeta exactly 1 (Sterbenz -- wBeta lands in [0.5, 1)), and it
   * measures closer to the exact recursion than the 1/period-first spelling
   * at nearly every period. The order is a gated contract, not a preference:
   * swapping it reddens the frozen-release comparison.
   */
  wBeta = (optInTimePeriod - 1) / optInTimePeriod;
  wAlpha = 1.0 - wBeta;
  /* The True Range of each bar is computed inline in a single
   * pass. No temporary buffer is needed.
   *
   * The arithmetic order below is the bit-exactness contract
   * (do not reorder):
   *  - True Range: start from high-low, then compare/replace
   *    with the two previous-close distances, in that order.
   *  - Seed: the first 'period' True Range values are summed,
   *    accumulated from 0.0 in input order, then divided by
   *    the period.
   *  - Wilder smoothing: ONE statement. Splitting it back
   *    unfuses the multiply-add and puts a second latency on
   *    the recurrence's dependency chain.
   *
   * Each output is normalized by the close of its own bar; a
   * close of zero yields 0.0.
   *
   * In-place (outReal being one of the input arrays) is
   * supported: each output is written only after every input
   * read at or before its bar, and the output index is always
   * smaller than the bar index of any remaining read.
   */
  /* The first True Range needs the two price bars at
   * startIdx-lookbackTotal+1 (a previous close is consumed).
   */
  today = startIdx - lookbackTotal + 1;
  /* Seed the ATR with a simple average of the True Range
   * for the first 'period' bars.
   */
  periodTotal = 0.0;
  i = optInTimePeriod;
  while (i-- > 0) {
    /* Find the greatest of the 3 values. */
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    periodTotal += greatest;
    today += 1;
  }
  prevATR = periodTotal / optInTimePeriod;
  /* Skip the unstable period. */
  i = lookbackTotal - optInTimePeriod;
  while (i !== 0) {
    /* Find the greatest of the 3 values. */
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    prevATR = fma(wBeta, prevATR, wAlpha * greatest);
    today += 1;
    i -= 1;
  }
  /* Now start to write the final NATR in the caller
   * provided outReal.
   */
  outIdx = 1;
  /* NATR is the ATR as a percentage of the close, so it is scale-free and
   * the divisor only has to be non-zero. An exact test, not the fixed
   * TA_IS_ZERO band it used to be: a close carries the quote unit, and that
   * band zeroed the whole output for any instrument quoted below it (#253).
   */
  tempValue = inClose[startIdx];
  if (tempValue !== 0.0) {
    outReal[((0 * outStride) | 0)] = prevATR / tempValue * 100.0;
  } else {
    outReal[((0 * outStride) | 0)] = 0.0;
  }
  /* Now do the number of requested NATR. */
  nbATR = endIdx - startIdx;
  while (nbATR !== 0) {
    /* Find the greatest of the 3 values. */
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    prevATR = fma(wBeta, prevATR, wAlpha * greatest);
    tempValue = inClose[today];
    if (tempValue !== 0.0) {
      outReal[((outIdx * outStride) | 0)] = prevATR / tempValue * 100.0;
    } else {
      outReal[((outIdx * outStride) | 0)] = 0.0;
    }
    outIdx += 1;
    today += 1;
    nbATR -= 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.prevATR = prevATR;
  sp.wAlpha = wAlpha;
  sp.wBeta = wBeta;
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function natrOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): NatrStream {
  const sp = NatrStream.of();
  const retCode = natrOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('NATR openAndFill', inHigh.length, startIdx, natrLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && natrLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('NATR openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('NATR openAndFill', retCode);
}

/** @internal */
export function natrOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): NatrStream {
  const sp = NatrStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = natrOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('NATR open', inHigh.length, startIdx, natrLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && natrLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('NATR open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('NATR open', retCode);
}

/** @internal */
export function natrOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): NatrStream {
  optInTimePeriod = requireInt32('NATR open', 'timePeriod', optInTimePeriod);
  requireArgument('NATR open', 'prices.high', inHigh);
  requireHistory('NATR open', 'prices.high', inHigh.length);
  requireArgument('NATR open', 'prices.low', inLow);
  requireArgument('NATR open', 'prices.close', inClose);
  requireHistoryLength('NATR open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('NATR open', 'prices.close', inClose.length, inHigh.length);
  return natrOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function natrOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): NatrStream {
  optInTimePeriod = requireInt32('NATR openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('NATR openAndFill', 'prices.high', inHigh);
  requireHistory('NATR openAndFill', 'prices.high', inHigh.length);
  requireArgument('NATR openAndFill', 'prices.low', inLow);
  requireArgument('NATR openAndFill', 'prices.close', inClose);
  const guardLookback = natrLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('NATR openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('NATR openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('NATR openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('NATR openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('NATR openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('NATR openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('NATR openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('NATR openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('NATR openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('NATR openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('NATR openAndFill', 'outReal', 'prices.close');
  }
  return natrOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live NATR stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link natr} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link NatrOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `natrLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { natrOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = natrOpen({ high, low, close }, { timePeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function natrOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: NatrOptions): NatrStream {
  requireArgument('NATR open', 'prices', prices);
  const o = natrOptionsOf('NATR open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('NATR open', o.core);
  return natrOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, core);
}

/**
 * {@link natrOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link natr}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link NatrOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link natr} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `natrLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { natrOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = natrOpenAndFill({ high, low, close }, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function natrOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: NatrOptions): NatrResult & { stream: NatrStream } {
  requireArgument('NATR openAndFill', 'prices', prices);
  const o = natrOptionsOf('NATR openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('NATR openAndFill', o.core);
  const capacity = fillCapacity(natrLookbackPositional(optInTimePeriod, core), prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = natrOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
