// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { bopLookbackPositional, bopOptionsOf } from '../shared/bop.ts';
import type { BopOptions, BopResult } from '../shared/bop.ts';
import type { bop } from '../batch/bop.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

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
  static of(): BopStream {
    return new BopStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link bop} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('BOP advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +bopUpdateEvent(this, open, high, low, close);
    }
    const tempReal = high - low;
    const answer: number = tempReal <= 0.0 ? 0.0 : (close - open) / tempReal;
    this.cur_outReal = answer;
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
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): BopStream {
    const c = new BopStream();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function bopUpdateEvent(sp: BopStream, open: number, high: number, low: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('BOP update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('BOP update', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  bopStepImpl(sp, open, high, low, close);
  sp.left--;
  return sp.cur_outReal;
}

function bopStepImpl(sp: BopStream, inOpen: number, inHigh: number, inLow: number, inClose: number): void {
  /* BOP is a fraction of the bar's own range, so it is scale-free and the
   * divisor only has to be positive. An exact test, not the fixed
   * TA_IS_ZERO_OR_NEG band it used to be: the range carries the quote unit,
   * and that band zeroed the output for any instrument quoted below it
   * (issue #253).
   */
  let tempReal = inHigh - inLow;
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
  const sp = BopStream.of();
  const retCode = bopOpenImpl(sp, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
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
  const sp = BopStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = bopOpenImpl(sp, inOpen, inHigh, inLow, inClose, startIdx + 1 < inOpen.length ? inOpen.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = bopLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (inOpen.length - sp.outRangeBegIdx);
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
