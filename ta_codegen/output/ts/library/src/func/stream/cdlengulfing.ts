// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { cdlengulfingLookbackPositional, cdlengulfingOptionsOf } from '../shared/cdlengulfing.ts';
import type { CdlengulfingOptions, CdlengulfingResult } from '../shared/cdlengulfing.ts';
import type { cdlengulfing } from '../batch/cdlengulfing.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live CDLENGULFING stream: one value per closed bar, bit-identical to
 * {@link cdlengulfing} over the same series. Open it with {@link cdlengulfingOpen}
 * or {@link cdlengulfingOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cdlengulfing](https://ta-lib.org/functions/cdlengulfing).
 */
export class CdlengulfingStream {
  /** @internal */
  lag1_inOpen: number = 0;
  /** @internal */
  lag1_inClose: number = 0;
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
  static of(): CdlengulfingStream {
    return new CdlengulfingStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link cdlengulfing} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('CDLENGULFING advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +cdlengulfingUpdateEvent(this, open, high, low, close);
    }
    const term: number = close >= open ? 1 : -1;
    let answer = 0;
    if ((term === 1 && (this.lag1_inClose >= this.lag1_inOpen ? 1 : -1) === -1 && ((close >= this.lag1_inOpen && open < this.lag1_inClose) || (close > this.lag1_inOpen && open <= this.lag1_inClose))) || (term === -1 && (this.lag1_inClose >= this.lag1_inOpen ? 1 : -1) === 1 && ((open >= this.lag1_inClose && close < this.lag1_inOpen) || (open > this.lag1_inClose && close <= this.lag1_inOpen)))) {
      if (open !== this.lag1_inClose && close !== this.lag1_inOpen) {
        answer = (term * 100) | 0;
      } else {
        answer = (term * 80) | 0;
      }
    }
    this.lag1_inOpen = open;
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
      throw nonFiniteBar('CDLENGULFING peek', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inOpen = open;
    const inClose = close;
    let cur_outInteger = 0;
    if (((inClose >= inOpen) ? 1 : -1) === 1 &&
         ((sp.lag1_inClose >= sp.lag1_inOpen) ? 1 : -1) === -1 && /* white engulfs black */
         (inClose >= sp.lag1_inOpen &&
           inOpen < sp.lag1_inClose ||
          inClose > sp.lag1_inOpen &&
           inOpen <= sp.lag1_inClose) ||
        ((inClose >= inOpen) ? 1 : -1) === -1 &&
         ((sp.lag1_inClose >= sp.lag1_inOpen) ? 1 : -1) === 1 &&  /* black engulfs white */
         (inOpen >= sp.lag1_inClose &&
           inClose < sp.lag1_inOpen ||
          inOpen > sp.lag1_inClose &&
           inClose <= sp.lag1_inOpen))
    {
      if (inOpen !== sp.lag1_inClose && inClose !== sp.lag1_inOpen) {
        cur_outInteger = ((((inClose >= inOpen) ? 1 : -1) * 100) | 0);
      } else {
        cur_outInteger = ((((inClose >= inOpen) ? 1 : -1) * 80) | 0);
      }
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
  clone(): CdlengulfingStream {
    const c = new CdlengulfingStream();
    c.lag1_inOpen = this.lag1_inOpen;
    c.lag1_inClose = this.lag1_inClose;
    c.cur_outInteger = this.cur_outInteger;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function cdlengulfingUpdateEvent(sp: CdlengulfingStream, open: number, high: number, low: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('CDLENGULFING update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('CDLENGULFING update', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  cdlengulfingStepImpl(sp, open, high, low, close);
  sp.left--;
  return sp.cur_outInteger;
}

function cdlengulfingStepImpl(sp: CdlengulfingStream, inOpen: number, _inHigh: number, _inLow: number, inClose: number): void {
  const term: number = inClose >= inOpen ? 1 : -1;
  if ((term === 1 && (sp.lag1_inClose >= sp.lag1_inOpen ? 1 : -1) === -1 && ((inClose >= sp.lag1_inOpen && inOpen < sp.lag1_inClose) || (inClose > sp.lag1_inOpen && inOpen <= sp.lag1_inClose))) || (term === -1 && (sp.lag1_inClose >= sp.lag1_inOpen ? 1 : -1) === 1 && ((inOpen >= sp.lag1_inClose && inClose < sp.lag1_inOpen) || (inOpen > sp.lag1_inClose && inClose <= sp.lag1_inOpen)))) {
    if (inOpen !== sp.lag1_inClose && inClose !== sp.lag1_inOpen) {
      sp.cur_outInteger = (term * 100) | 0;
    } else {
      sp.cur_outInteger = (term * 80) | 0;
    }
  } else {
    sp.cur_outInteger = 0;
  }
  sp.lag1_inOpen = inOpen;
  sp.lag1_inClose = inClose;
}

function cdlengulfingOpenImpl(
  sp: CdlengulfingStream,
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
  lookbackTotal = cdlengulfingLookbackPositional(core);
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
   */
  outIdx = 0;
  do {
    if (((inClose[i] >= inOpen[i]) ? 1 : -1) === 1 &&
         ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === -1 && /* white engulfs black */
         (inClose[i] >= inOpen[i - 1] &&
           inOpen[i] < inClose[i - 1] ||
          inClose[i] > inOpen[i - 1] &&
           inOpen[i] <= inClose[i - 1]) ||
        ((inClose[i] >= inOpen[i]) ? 1 : -1) === -1 &&
         ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === 1 &&  /* black engulfs white */
         (inOpen[i] >= inClose[i - 1] &&
           inClose[i] < inOpen[i - 1] ||
          inOpen[i] > inClose[i - 1] &&
           inClose[i] <= inOpen[i - 1]))
    {
      if (inOpen[i] !== inClose[i - 1] && inClose[i] !== inOpen[i - 1]) {
        outInteger[((outIdx++ * outStride) | 0)] = ((((inClose[i] >= inOpen[i]) ? 1 : -1) * 100) | 0);
      } else {
        outInteger[((outIdx++ * outStride) | 0)] = ((((inClose[i] >= inOpen[i]) ? 1 : -1) * 80) | 0);
      }
    } else {
      outInteger[((outIdx++ * outStride) | 0)] = 0;
    }
    i += 1;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.lag1_inOpen = inOpen[historyLen - 1];
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.cur_outInteger = outInteger[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

function cdlengulfingOpenSinkFrame(
  sp: CdlengulfingStream,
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
  lookbackTotal = cdlengulfingLookbackPositional(core);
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
   */
  outIdx = 0;
  while (i < endIdx) {
    outIdx += 1;
    i += 1;
  }
  if (((inClose[i] >= inOpen[i]) ? 1 : -1) === 1 &&
       ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === -1 && /* white engulfs black */
       (inClose[i] >= inOpen[i - 1] &&
         inOpen[i] < inClose[i - 1] ||
        inClose[i] > inOpen[i - 1] &&
         inOpen[i] <= inClose[i - 1]) ||
      ((inClose[i] >= inOpen[i]) ? 1 : -1) === -1 &&
       ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === 1 &&  /* black engulfs white */
       (inOpen[i] >= inClose[i - 1] &&
         inClose[i] < inOpen[i - 1] ||
        inOpen[i] > inClose[i - 1] &&
         inClose[i] <= inOpen[i - 1]))
  {
    if (inOpen[i] !== inClose[i - 1] && inClose[i] !== inOpen[i - 1]) {
      outInteger[0] = ((((inClose[i] >= inOpen[i]) ? 1 : -1) * 100) | 0);
      outIdx += 1;
    } else {
      outInteger[0] = ((((inClose[i] >= inOpen[i]) ? 1 : -1) * 80) | 0);
      outIdx += 1;
    }
  } else {
    outInteger[0] = 0;
    outIdx += 1;
  }
  i += 1;
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.lag1_inOpen = inOpen[historyLen - 1];
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.cur_outInteger = outInteger[0];
  return RetCode.SUCCESS;
}

/** @internal */
export function cdlengulfingOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): CdlengulfingStream {
  const sp = CdlengulfingStream.of();
  const retCode = cdlengulfingOpenImpl(sp, core, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outInteger, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CDLENGULFING openAndFill', inOpen.length, startIdx, cdlengulfingLookbackPositional(core));
  }
  throw streamFailure('CDLENGULFING openAndFill', retCode);
}

/** @internal */
export function cdlengulfingOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
): CdlengulfingStream {
  const sp = CdlengulfingStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outInteger = new Int32Array(1);
  const retCode = cdlengulfingOpenSinkFrame(sp, core, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, sink_outInteger);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CDLENGULFING open', inOpen.length, startIdx, cdlengulfingLookbackPositional(core));
  }
  throw streamFailure('CDLENGULFING open', retCode);
}

/** @internal */
export function cdlengulfingOpenPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): CdlengulfingStream {
  requireArgument('CDLENGULFING open', 'prices.open', inOpen);
  requireHistory('CDLENGULFING open', 'prices.open', inOpen.length);
  requireArgument('CDLENGULFING open', 'prices.high', inHigh);
  requireArgument('CDLENGULFING open', 'prices.low', inLow);
  requireArgument('CDLENGULFING open', 'prices.close', inClose);
  requireHistoryLength('CDLENGULFING open', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('CDLENGULFING open', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('CDLENGULFING open', 'prices.close', inClose.length, inOpen.length);
  return cdlengulfingOpenInternal(core, float64(inOpen), float64(inHigh), float64(inLow), float64(inClose), 0);
}

/** @internal */
export function cdlengulfingOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): CdlengulfingStream {
  requireArgument('CDLENGULFING openAndFill', 'prices.open', inOpen);
  requireHistory('CDLENGULFING openAndFill', 'prices.open', inOpen.length);
  requireArgument('CDLENGULFING openAndFill', 'prices.high', inHigh);
  requireArgument('CDLENGULFING openAndFill', 'prices.low', inLow);
  requireArgument('CDLENGULFING openAndFill', 'prices.close', inClose);
  const guardOutLen = openFillCount('CDLENGULFING openAndFill', inOpen.length, cdlengulfingLookbackPositional(core));
  requireHistoryLength('CDLENGULFING openAndFill', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('CDLENGULFING openAndFill', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('CDLENGULFING openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('CDLENGULFING openAndFill', 'outInteger', outInteger, guardOutLen, Int32Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outInteger.buffer === inOpenF64.buffer && outInteger.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('CDLENGULFING openAndFill', 'outInteger', 'prices.open');
  }
  if (outInteger.buffer === inHighF64.buffer && outInteger.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CDLENGULFING openAndFill', 'outInteger', 'prices.high');
  }
  if (outInteger.buffer === inLowF64.buffer && outInteger.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CDLENGULFING openAndFill', 'outInteger', 'prices.low');
  }
  if (outInteger.buffer === inCloseF64.buffer && outInteger.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CDLENGULFING openAndFill', 'outInteger', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDLENGULFING openAndFill', 'outInteger', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDLENGULFING openAndFill', 'outInteger', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDLENGULFING openAndFill', 'outInteger', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDLENGULFING openAndFill', 'outInteger', 'prices.close');
  }
  return cdlengulfingOpenAndFillInternal(core, inOpenF64, inHighF64, inLowF64, inCloseF64, 0, new MInteger(), new MInteger(), outInteger);
}

/**
 * Opens a live CDLENGULFING stream over the warm-up history: `value()` starts at
 * the last history bar, bit-identical to {@link cdlengulfing} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CdlengulfingOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cdlengulfingLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input or
 *   histories of different lengths.
 *
 * @example
 * ```ts
 * import { cdlengulfingOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = cdlengulfingOpen({ open, high, low, close });
 * const peeked = stream.peek(100.2, 101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function cdlengulfingOpen(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CdlengulfingOptions): CdlengulfingStream {
  requireArgument('CDLENGULFING open', 'prices', prices);
  const o = cdlengulfingOptionsOf('CDLENGULFING open', options);
  const core = coreOf('CDLENGULFING open', o.core);
  return cdlengulfingOpenPositional(prices.open, prices.high, prices.low, prices.close, core);
}

/**
 * {@link cdlengulfingOpen} that also computes the outputs over the whole history
 * in the same pass, bit-identically to {@link cdlengulfing}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link CdlengulfingOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link cdlengulfing} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cdlengulfingLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input,
 *   histories of different lengths or a buffer too short, of the wrong type or
 *   starting where another buffer or a `Float64Array` input starts, or, on a history
 *   long enough to open, one sharing memory with another buffer or a `Float64Array`
 *   input.
 *
 * @example
 * ```ts
 * import { cdlengulfingOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = cdlengulfingOpenAndFill({ open, high, low, close });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function cdlengulfingOpenAndFill(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CdlengulfingOptions): CdlengulfingResult & { stream: CdlengulfingStream } {
  requireArgument('CDLENGULFING openAndFill', 'prices', prices);
  const o = cdlengulfingOptionsOf('CDLENGULFING openAndFill', options);
  const core = coreOf('CDLENGULFING openAndFill', o.core);
  const capacity = fillCapacity(cdlengulfingLookbackPositional(core), prices.open, prices.high, prices.low, prices.close);
  const outInteger = o.outInteger === undefined ? new Int32Array(capacity) : o.outInteger;
  const stream = cdlengulfingOpenAndFillPositional(prices.open, prices.high, prices.low, prices.close, outInteger, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outInteger.length ? outInteger : outInteger.subarray(0, range.count) };
}
