// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { orderStepPick } from '../../runtime/bits.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { wadLookbackPositional, wadOptionsOf } from '../shared/wad.ts';
import type { WadOptions, WadResult } from '../shared/wad.ts';
import type { wad } from '../batch/wad.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live WAD stream: one value per closed bar, bit-identical to {@link wad} over
 * the same series. Open it with {@link wadOpen} or {@link wadOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/wad](https://ta-lib.org/functions/wad).
 */
export class WadStream {
  /** @internal */
  sum: number = 0;
  /** @internal */
  prevClose: number = 0;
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
  static of(): WadStream {
    return new WadStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link wad} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('WAD advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +wadUpdateEvent(this, high, low, close);
    }
    let trueLow = low;
    const prevClose = this.prevClose;
    if (prevClose < low) {
      trueLow = prevClose;
    }
    let trueHigh = high;
    if (prevClose > high) {
      trueHigh = prevClose;
    }
    orderStepPick[0] = -0.0;
    orderStepPick[1] = close - trueLow;
    orderStepPick[2] = -(trueHigh - close);
    const sum = this.sum + orderStepPick[+(prevClose < close) | (+(close < prevClose) << 1)];
    this.sum = sum;
    this.cur_outReal = sum;
    this.prevClose = close;
    this.left = left - 1;
    return sum;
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
      throw nonFiniteBar('WAD peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    {
      let close = 0;
      let trueLow = 0;
      let trueHigh = 0;
      let rise = 0;
      let fall = 0;
      let cur_outReal = 0;
      let sum = sp.sum;
      close = inClose;
      trueLow = inLow;
      if (sp.prevClose < trueLow) {
        trueLow = sp.prevClose;
      }
      trueHigh = inHigh;
      if (sp.prevClose > trueHigh) {
        trueHigh = sp.prevClose;
      }
      rise = close - trueLow;
      fall = trueHigh - close;
      if (close > sp.prevClose) {
        sum += rise;
      } else if (close < sp.prevClose) {
        sum -= fall;
      }
      cur_outReal = sum;
      return cur_outReal;
    }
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
  clone(): WadStream {
    const c = new WadStream();
    c.sum = this.sum;
    c.prevClose = this.prevClose;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function wadUpdateEvent(sp: WadStream, high: number, low: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('WAD update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('WAD update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  wadStepImpl(sp, high, low, close);
  sp.left--;
  return sp.cur_outReal;
}

function wadStepImpl(sp: WadStream, inHigh: number, inLow: number, inClose: number): void {
  let trueLow = inLow;
  const prevClose = sp.prevClose;
  if (prevClose < inLow) {
    trueLow = prevClose;
  }
  let trueHigh = inHigh;
  if (prevClose > inHigh) {
    trueHigh = prevClose;
  }
  orderStepPick[0] = -0.0;
  orderStepPick[1] = inClose - trueLow;
  orderStepPick[2] = -(trueHigh - inClose);
  const sum = sp.sum + orderStepPick[+(prevClose < inClose) | (+(inClose < prevClose) << 1)];
  sp.sum = sum;
  sp.cur_outReal = sum;
  sp.prevClose = inClose;
}

function wadOpenImpl(
  sp: WadStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let sum = 0;
  let prevClose = 0;
  let close = 0;
  let trueLow = 0;
  let trueHigh = 0;
  let rise = 0;
  let fall = 0;
  let i = 0;
  let outIdx = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Williams' Accumulation/Distribution, in the form Steven Achelis
   * published (Technical Analysis from A to Z, 2nd ed., p.368) and the form
   * every modern vendor ships: each bar's close is measured against the TRUE
   * range extreme -- the previous close when it lies outside today's bar --
   * and the results accumulate.
   *
   *    TRH = max( prevClose, high )      TRL = min( prevClose, low )
   *    AD  = close - TRL   if close > prevClose
   *        = close - TRH   if close < prevClose
   *        = 0             if close == prevClose
   *    WAD = running sum of AD
   *
   * NO VOLUME IS CONSUMED, despite the name. Larry Williams' original
   * multiplies the move by volume; Achelis' modification drops it, the
   * industry attached Williams' name to the modification anyway, and Tulip,
   * pandas-ta-classic, cTrader, TC2000, WealthCharts and MultiCharts all ship
   * the no-volume form. Shipping the volume form under this name would
   * surprise every user, so this is the one place the usual "the original
   * author wins" rule is set aside. The volume-weighted series is a different
   * indicator. What is left once the multiplier is gone is a signed
   * close-to-close move clipped by the true-range extreme and accumulated --
   * momentum measured on the true range -- which is why this is grouped with
   * the other no-volume directional lines (PLUS_DM, MINUS_DM, BOP, WILLR)
   * rather than with AD/OBV.
   *
   * The three-way branch is written with plain > and < rather than any
   * epsilon: the flat arm must fire on exactly-equal consecutive closes and
   * on nothing else, which also keeps -0.0 and NaN behaviour identical
   * across the C, Rust, Java and .NET backends.
   *
   * prevClose is carried in a scalar, so outReal may alias any input: every
   * read of bar i happens before the store at outIdx <= i, and no earlier
   * bar is ever re-read.
   */
  sum = 0.0;
  outIdx = 0;
  /* The first bar of the requested range is measured against itself, i.e. it
   * contributes exactly 0.0. The accumulator therefore restarts wherever the
   * caller starts, which is why this function is flagged path_dependent.
   */
  prevClose = inClose[startIdx];
  for (i = startIdx; i <= endIdx; i += 1) {
    close = inClose[i];
    trueLow = inLow[i];
    if (prevClose < trueLow) {
      trueLow = prevClose;
    }
    trueHigh = inHigh[i];
    if (prevClose > trueHigh) {
      trueHigh = prevClose;
    }
    rise = close - trueLow;
    fall = trueHigh - close;
    orderStepPick[0] = -0.0;
    orderStepPick[1] = rise;
    orderStepPick[2] = -fall;
    sum = sum + orderStepPick[+(prevClose < close) | (+(close < prevClose) << 1)];
    outReal[((outIdx * outStride) | 0)] = sum;
    outIdx = outIdx + 1;
    prevClose = close;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.sum = sum;
  sp.prevClose = prevClose;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function wadOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): WadStream {
  const sp = WadStream.of();
  const retCode = wadOpenImpl(sp, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('WAD openAndFill', inHigh.length, startIdx, wadLookbackPositional(core));
  }
  throw streamFailure('WAD openAndFill', retCode);
}

/** @internal */
export function wadOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
): WadStream {
  const sp = WadStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = wadOpenImpl(sp, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('WAD open', inHigh.length, startIdx, wadLookbackPositional(core));
  }
  throw streamFailure('WAD open', retCode);
}

/** @internal */
export function wadOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): WadStream {
  requireArgument('WAD open', 'prices.high', inHigh);
  requireHistory('WAD open', 'prices.high', inHigh.length);
  requireArgument('WAD open', 'prices.low', inLow);
  requireArgument('WAD open', 'prices.close', inClose);
  requireHistoryLength('WAD open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('WAD open', 'prices.close', inClose.length, inHigh.length);
  return wadOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0);
}

/** @internal */
export function wadOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): WadStream {
  requireArgument('WAD openAndFill', 'prices.high', inHigh);
  requireHistory('WAD openAndFill', 'prices.high', inHigh.length);
  requireArgument('WAD openAndFill', 'prices.low', inLow);
  requireArgument('WAD openAndFill', 'prices.close', inClose);
  const guardOutLen = openFillCount('WAD openAndFill', inHigh.length, wadLookbackPositional(core));
  requireHistoryLength('WAD openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('WAD openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('WAD openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('WAD openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('WAD openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('WAD openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('WAD openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('WAD openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('WAD openAndFill', 'outReal', 'prices.close');
  }
  return wadOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live WAD stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link wad} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link WadOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `wadLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or histories of different lengths.
 *
 * @example
 * ```ts
 * import { wadOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = wadOpen({ high, low, close });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function wadOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: WadOptions): WadStream {
  requireArgument('WAD open', 'prices', prices);
  const o = wadOptionsOf('WAD open', options);
  const core = coreOf('WAD open', o.core);
  return wadOpenPositional(prices.high, prices.low, prices.close, core);
}

/**
 * {@link wadOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link wad}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link WadOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link wad} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `wadLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, histories of different lengths or
 *   a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { wadOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = wadOpenAndFill({ high, low, close });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function wadOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: WadOptions): WadResult & { stream: WadStream } {
  requireArgument('WAD openAndFill', 'prices', prices);
  const o = wadOptionsOf('WAD openAndFill', options);
  const core = coreOf('WAD openAndFill', o.core);
  const capacity = fillCapacity(wadLookbackPositional(core), prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = wadOpenAndFillPositional(prices.high, prices.low, prices.close, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
