// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { cdl3outsideLookbackPositional, cdl3outsideOptionsOf } from '../shared/cdl3outside.ts';
import type { Cdl3outsideOptions, Cdl3outsideResult } from '../shared/cdl3outside.ts';
import type { cdl3outside } from '../batch/cdl3outside.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live CDL3OUTSIDE stream: one value per closed bar, bit-identical to
 * {@link cdl3outside} over the same series. Open it with {@link cdl3outsideOpen}
 * or {@link cdl3outsideOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cdl3outside](https://ta-lib.org/functions/cdl3outside).
 */
export class Cdl3outsideStream {
  /** @internal */
  lag1_inOpen: number = 0;
  /** @internal */
  lag2_inOpen: number = 0;
  /** @internal */
  lag1_inClose: number = 0;
  /** @internal */
  lag2_inClose: number = 0;
  /** @internal */
  cur_outInteger: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): Cdl3outsideStream {
    return new Cdl3outsideStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link cdl3outside} reports them over the same bars. Each accepted `update` and
   * each `advance` adds one to `count`.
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
      throw streamFailure('CDL3OUTSIDE advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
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
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(open) || !isNumber(high) || !isNumber(low) || !isNumber(close)) {
      return +cdl3outsideUpdateEvent(this, open, high, low, close);
    }
    const lag1_inClose = this.lag1_inClose;
    const lag1_inOpen = this.lag1_inOpen;
    const term: number = lag1_inClose >= lag1_inOpen ? 1 : -1;
    const answer: number = (term === 1 && (this.lag2_inClose >= this.lag2_inOpen ? 1 : -1) === -1 && lag1_inClose > this.lag2_inOpen && lag1_inOpen < this.lag2_inClose && close > lag1_inClose) || (term === -1 && (this.lag2_inClose >= this.lag2_inOpen ? 1 : -1) === 1 && lag1_inOpen > this.lag2_inClose && lag1_inClose < this.lag2_inOpen && close < lag1_inClose) ? (term * 100) | 0 : 0;
    this.lag2_inOpen = lag1_inOpen;
    this.lag1_inOpen = open;
    this.lag2_inClose = lag1_inClose;
    this.lag1_inClose = close;
    this.cur_outInteger = answer;
    this.left = left - 1;
    return answer;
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
      throw nonFiniteBar('CDL3OUTSIDE peek', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inClose = close;
    let cur_outInteger = 0;
    if (((sp.lag1_inClose >= sp.lag1_inOpen) ? 1 : -1) === 1 &&
         ((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) === -1 && /* white engulfs black */
         sp.lag1_inClose > sp.lag2_inOpen &&
         sp.lag1_inOpen < sp.lag2_inClose &&
         inClose > sp.lag1_inClose ||                             /* third candle higher */
        ((sp.lag1_inClose >= sp.lag1_inOpen) ? 1 : -1) === -1 &&
         ((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) === 1 &&  /* black engulfs white */
         sp.lag1_inOpen > sp.lag2_inClose &&
         sp.lag1_inClose < sp.lag2_inOpen &&
         inClose < sp.lag1_inClose)                               /* third candle lower */
    {
      cur_outInteger = ((((sp.lag1_inClose >= sp.lag1_inOpen) ? 1 : -1) * 100) | 0);
    } else {
      cur_outInteger = 0;
    }
    return cur_outInteger;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outInteger;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): Cdl3outsideStream {
    const c = new Cdl3outsideStream();
    c.lag1_inOpen = this.lag1_inOpen;
    c.lag2_inOpen = this.lag2_inOpen;
    c.lag1_inClose = this.lag1_inClose;
    c.lag2_inClose = this.lag2_inClose;
    c.cur_outInteger = this.cur_outInteger;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function cdl3outsideUpdateEvent(sp: Cdl3outsideStream, open: number, high: number, low: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('CDL3OUTSIDE update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('CDL3OUTSIDE update', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  cdl3outsideStepImpl(sp, open, high, low, close);
  sp.left--;
  return sp.cur_outInteger;
}

function cdl3outsideStepImpl(sp: Cdl3outsideStream, inOpen: number, _inHigh: number, _inLow: number, inClose: number): void {
  const lag1_inClose = sp.lag1_inClose;
  const lag1_inOpen = sp.lag1_inOpen;
  const term: number = lag1_inClose >= lag1_inOpen ? 1 : -1;
  if ((term === 1 && (sp.lag2_inClose >= sp.lag2_inOpen ? 1 : -1) === -1 && lag1_inClose > sp.lag2_inOpen && lag1_inOpen < sp.lag2_inClose && inClose > lag1_inClose) || (term === -1 && (sp.lag2_inClose >= sp.lag2_inOpen ? 1 : -1) === 1 && lag1_inOpen > sp.lag2_inClose && lag1_inClose < sp.lag2_inOpen && inClose < lag1_inClose)) {
    sp.cur_outInteger = (term * 100) | 0;
  } else {
    sp.cur_outInteger = 0;
  }
  sp.lag2_inOpen = lag1_inOpen;
  sp.lag1_inOpen = inOpen;
  sp.lag2_inClose = lag1_inClose;
  sp.lag1_inClose = inClose;
}

function cdl3outsideOpenImpl(
  sp: Cdl3outsideStream,
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
  outStride: number,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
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
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = cdl3outsideLookbackPositional(core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Do the calculation using tight loops. */
  /* Add-up the initial period, except for the last value. */
  i = startIdx;
  /* Proceed with the calculation for the requested range.
   * Must have:
   * - first: black (white) real body
   * - second: white (black) real body that engulfs the prior real body
   * - third: candle that closes higher (lower) than the second candle
   */
  outIdx = 0;
  do {
    if (((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === 1 &&
         ((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === -1 && /* white engulfs black */
         inClose[i - 1] > inOpen[i - 2] &&
         inOpen[i - 1] < inClose[i - 2] &&
         inClose[i] > inClose[i - 1] ||                         /* third candle higher */
        ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === -1 &&
         ((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === 1 &&  /* black engulfs white */
         inOpen[i - 1] > inClose[i - 2] &&
         inClose[i - 1] < inOpen[i - 2] &&
         inClose[i] < inClose[i - 1])                           /* third candle lower */
    {
      outInteger[((outIdx++ * outStride) | 0)] = ((((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) * 100) | 0);
    } else {
      outInteger[((outIdx++ * outStride) | 0)] = 0;
    }
    i += 1;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.lag1_inOpen = inOpen[historyLen - 1];
  sp.lag2_inOpen = inOpen[historyLen - 2];
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.lag2_inClose = inClose[historyLen - 2];
  sp.cur_outInteger = outInteger[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

function cdl3outsideOpenSinkFrame(
  sp: Cdl3outsideStream,
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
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
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = cdl3outsideLookbackPositional(core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Do the calculation using tight loops. */
  /* Add-up the initial period, except for the last value. */
  i = startIdx;
  /* Proceed with the calculation for the requested range.
   * Must have:
   * - first: black (white) real body
   * - second: white (black) real body that engulfs the prior real body
   * - third: candle that closes higher (lower) than the second candle
   */
  outIdx = 0;
  while (i < endIdx) {
    outIdx += 1;
    i += 1;
  }
  if (((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === 1 &&
       ((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === -1 && /* white engulfs black */
       inClose[i - 1] > inOpen[i - 2] &&
       inOpen[i - 1] < inClose[i - 2] &&
       inClose[i] > inClose[i - 1] ||                         /* third candle higher */
      ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === -1 &&
       ((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === 1 &&  /* black engulfs white */
       inOpen[i - 1] > inClose[i - 2] &&
       inClose[i - 1] < inOpen[i - 2] &&
       inClose[i] < inClose[i - 1])                           /* third candle lower */
  {
    outInteger[0] = ((((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) * 100) | 0);
    outIdx += 1;
  } else {
    outInteger[0] = 0;
    outIdx += 1;
  }
  i += 1;
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.lag1_inOpen = inOpen[historyLen - 1];
  sp.lag2_inOpen = inOpen[historyLen - 2];
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.lag2_inClose = inClose[historyLen - 2];
  sp.cur_outInteger = outInteger[0];
  return RetCode.SUCCESS;
}

/** @internal */
export function cdl3outsideOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): Cdl3outsideStream {
  const sp = Cdl3outsideStream.of();
  const retCode = cdl3outsideOpenImpl(sp, core, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outInteger, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CDL3OUTSIDE openAndFill', inOpen.length, startIdx, cdl3outsideLookbackPositional(core));
  }
  throw streamFailure('CDL3OUTSIDE openAndFill', retCode);
}

/** @internal */
export function cdl3outsideOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
): Cdl3outsideStream {
  const sp = Cdl3outsideStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outInteger = new Int32Array(1);
  const retCode = cdl3outsideOpenSinkFrame(sp, core, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, sink_outInteger);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CDL3OUTSIDE open', inOpen.length, startIdx, cdl3outsideLookbackPositional(core));
  }
  throw streamFailure('CDL3OUTSIDE open', retCode);
}

/** @internal */
export function cdl3outsideOpenPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): Cdl3outsideStream {
  requireArgument('CDL3OUTSIDE open', 'prices.open', inOpen);
  requireHistory('CDL3OUTSIDE open', 'prices.open', inOpen.length);
  requireArgument('CDL3OUTSIDE open', 'prices.high', inHigh);
  requireArgument('CDL3OUTSIDE open', 'prices.low', inLow);
  requireArgument('CDL3OUTSIDE open', 'prices.close', inClose);
  requireHistoryLength('CDL3OUTSIDE open', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('CDL3OUTSIDE open', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('CDL3OUTSIDE open', 'prices.close', inClose.length, inOpen.length);
  return cdl3outsideOpenInternal(core, float64(inOpen), float64(inHigh), float64(inLow), float64(inClose), 0);
}

/** @internal */
export function cdl3outsideOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): Cdl3outsideStream {
  requireArgument('CDL3OUTSIDE openAndFill', 'prices.open', inOpen);
  requireHistory('CDL3OUTSIDE openAndFill', 'prices.open', inOpen.length);
  requireArgument('CDL3OUTSIDE openAndFill', 'prices.high', inHigh);
  requireArgument('CDL3OUTSIDE openAndFill', 'prices.low', inLow);
  requireArgument('CDL3OUTSIDE openAndFill', 'prices.close', inClose);
  const guardOutLen = openFillCount('CDL3OUTSIDE openAndFill', inOpen.length, cdl3outsideLookbackPositional(core));
  requireHistoryLength('CDL3OUTSIDE openAndFill', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('CDL3OUTSIDE openAndFill', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('CDL3OUTSIDE openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('CDL3OUTSIDE openAndFill', 'outInteger', outInteger, guardOutLen, Int32Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outInteger.buffer === inOpenF64.buffer && outInteger.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('CDL3OUTSIDE openAndFill', 'outInteger', 'prices.open');
  }
  if (outInteger.buffer === inHighF64.buffer && outInteger.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CDL3OUTSIDE openAndFill', 'outInteger', 'prices.high');
  }
  if (outInteger.buffer === inLowF64.buffer && outInteger.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CDL3OUTSIDE openAndFill', 'outInteger', 'prices.low');
  }
  if (outInteger.buffer === inCloseF64.buffer && outInteger.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CDL3OUTSIDE openAndFill', 'outInteger', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDL3OUTSIDE openAndFill', 'outInteger', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDL3OUTSIDE openAndFill', 'outInteger', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDL3OUTSIDE openAndFill', 'outInteger', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDL3OUTSIDE openAndFill', 'outInteger', 'prices.close');
  }
  return cdl3outsideOpenAndFillInternal(core, inOpenF64, inHighF64, inLowF64, inCloseF64, 0, new MInteger(), new MInteger(), outInteger);
}

/**
 * Opens a live CDL3OUTSIDE stream over the warm-up history: `value()` starts at
 * the last history bar, bit-identical to {@link cdl3outside} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link Cdl3outsideOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cdl3outsideLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input or
 *   histories of different lengths.
 *
 * @example
 * ```ts
 * import { cdl3outsideOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = cdl3outsideOpen({ open, high, low, close });
 * const peeked = stream.peek(100.2, 101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function cdl3outsideOpen(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: Cdl3outsideOptions): Cdl3outsideStream {
  requireArgument('CDL3OUTSIDE open', 'prices', prices);
  const o = cdl3outsideOptionsOf('CDL3OUTSIDE open', options);
  const core = coreOf('CDL3OUTSIDE open', o.core);
  return cdl3outsideOpenPositional(prices.open, prices.high, prices.low, prices.close, core);
}

/**
 * {@link cdl3outsideOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link cdl3outside}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link Cdl3outsideOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link cdl3outside} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cdl3outsideLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input,
 *   histories of different lengths or a buffer too short, of the wrong type or
 *   starting where another buffer or a `Float64Array` input starts, or, on a history
 *   long enough to open, one sharing memory with another buffer or a `Float64Array`
 *   input.
 *
 * @example
 * ```ts
 * import { cdl3outsideOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = cdl3outsideOpenAndFill({ open, high, low, close });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function cdl3outsideOpenAndFill(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: Cdl3outsideOptions): Cdl3outsideResult & { stream: Cdl3outsideStream } {
  requireArgument('CDL3OUTSIDE openAndFill', 'prices', prices);
  const o = cdl3outsideOptionsOf('CDL3OUTSIDE openAndFill', options);
  const core = coreOf('CDL3OUTSIDE openAndFill', o.core);
  const capacity = fillCapacity(cdl3outsideLookbackPositional(core), prices.open, prices.high, prices.low, prices.close);
  const outInteger = o.outInteger === undefined ? new Int32Array(capacity) : o.outInteger;
  const stream = cdl3outsideOpenAndFillPositional(prices.open, prices.high, prices.low, prices.close, outInteger, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outInteger.length ? outInteger : outInteger.subarray(0, range.count) };
}
