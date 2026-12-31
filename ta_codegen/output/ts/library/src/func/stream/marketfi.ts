// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { marketfiLookbackPositional, marketfiOptionsOf } from '../shared/marketfi.ts';
import type { MarketfiOptions, MarketfiResult } from '../shared/marketfi.ts';
import type { marketfi } from '../batch/marketfi.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MARKETFI stream: one value per closed bar, bit-identical to
 * {@link marketfi} over the same series. Open it with {@link marketfiOpen} or
 * {@link marketfiOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/marketfi](https://ta-lib.org/functions/marketfi).
 */
export class MarketfiStream {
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
  static of(): MarketfiStream {
    return new MarketfiStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link marketfi} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('MARKETFI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, volume: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(high) || !isNumber(low) || !isNumber(volume)) {
      return +marketfiUpdateEvent(this, high, low, volume);
    }
    const answer: number = volume !== 0.0 ? (high - low) / volume : 0.0;
    this.cur_outReal = answer;
    this.left = left - 1;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number, volume: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(volume)) {
      throw nonFiniteBar('MARKETFI peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'volume');
    }
    const inHigh = high;
    const inLow = low;
    const inVolume = volume;
    let cur_outReal = 0;
    /* A zero-volume bar would divide by zero. Neither reference guards
     * it -- they emit +/-Inf, or NaN when the range is zero too -- but
     * issue #112 settled that a successful call never emits NaN or Inf,
     * so an untraded bar facilitated no movement and reports 0.
     *
     * The comparison is an exact != 0.0 rather than TA_IS_ZERO, whose
     * 1e-14 band is an absolute threshold and meaningless against an
     * unbounded volume scale. Same reasoning as the prevClose guard in
     * ta_codegen/input/nvi/nvi.c.
     */
    if (inVolume !== 0.0) {
      cur_outReal = (inHigh - inLow) / inVolume;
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
  clone(): MarketfiStream {
    const c = new MarketfiStream();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function marketfiUpdateEvent(sp: MarketfiStream, high: number, low: number, volume: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MARKETFI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(volume)) {
    throw nonFiniteBar('MARKETFI update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'volume');
  }
  marketfiStepImpl(sp, high, low, volume);
  sp.left--;
  return sp.cur_outReal;
}

function marketfiStepImpl(sp: MarketfiStream, inHigh: number, inLow: number, inVolume: number): void {
  /* A zero-volume bar would divide by zero. Neither reference guards
   * it -- they emit +/-Inf, or NaN when the range is zero too -- but
   * issue #112 settled that a successful call never emits NaN or Inf,
   * so an untraded bar facilitated no movement and reports 0.
   *
   * The comparison is an exact != 0.0 rather than TA_IS_ZERO, whose
   * 1e-14 band is an absolute threshold and meaningless against an
   * unbounded volume scale. Same reasoning as the prevClose guard in
   * ta_codegen/input/nvi/nvi.c.
   */
  if (inVolume !== 0.0) {
    sp.cur_outReal = (inHigh - inLow) / inVolume;
  } else {
    sp.cur_outReal = 0.0;
  }
}

function marketfiOpenImpl(
  sp: MarketfiStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  inVolume: Float64Array,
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
  if (inLow.length !== inHigh.length || inVolume.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Bill Williams' Market Facilitation Index: the price range a bar
   * travelled per unit of volume traded, i.e. how much movement the
   * market "facilitated" per tick.
   *
   *      MARKETFI = ( High - Low ) / Volume
   *
   * Stateless and per-bar: no seeding, no smoothing, no accumulator and
   * no unstable period, so the output for a bar never depends on where
   * the caller started the range.
   *
   * Retail material often abbreviates this "MFI" or "BW MFI". TA_MFI is
   * already the Money Flow Index, so this carries the name Tulip and
   * pandas-ta-classic use.
   */
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    /* A zero-volume bar would divide by zero. Neither reference guards
     * it -- they emit +/-Inf, or NaN when the range is zero too -- but
     * issue #112 settled that a successful call never emits NaN or Inf,
     * so an untraded bar facilitated no movement and reports 0.
     *
     * The comparison is an exact != 0.0 rather than TA_IS_ZERO, whose
     * 1e-14 band is an absolute threshold and meaningless against an
     * unbounded volume scale. Same reasoning as the prevClose guard in
     * ta_codegen/input/nvi/nvi.c.
     */
    if (inVolume[i] !== 0.0) {
      outReal[((outIdx++ * outStride) | 0)] = (inHigh[i] - inLow[i]) / inVolume[i];
    } else {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    }
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function marketfiOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): MarketfiStream {
  const sp = MarketfiStream.of();
  const retCode = marketfiOpenImpl(sp, inHigh, inLow, inVolume, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MARKETFI openAndFill', inHigh.length, startIdx, marketfiLookbackPositional(core));
  }
  throw streamFailure('MARKETFI openAndFill', retCode);
}

/** @internal */
export function marketfiOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
): MarketfiStream {
  const sp = MarketfiStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = marketfiOpenImpl(sp, inHigh, inLow, inVolume, startIdx + 1 < inHigh.length ? inHigh.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = marketfiLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (inHigh.length - sp.outRangeBegIdx);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MARKETFI open', inHigh.length, startIdx, marketfiLookbackPositional(core));
  }
  throw streamFailure('MARKETFI open', retCode);
}

/** @internal */
export function marketfiOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): MarketfiStream {
  requireArgument('MARKETFI open', 'prices.high', inHigh);
  requireHistory('MARKETFI open', 'prices.high', inHigh.length);
  requireArgument('MARKETFI open', 'prices.low', inLow);
  requireArgument('MARKETFI open', 'prices.volume', inVolume);
  requireHistoryLength('MARKETFI open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('MARKETFI open', 'prices.volume', inVolume.length, inHigh.length);
  return marketfiOpenInternal(core, float64(inHigh), float64(inLow), float64(inVolume), 0);
}

/** @internal */
export function marketfiOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MarketfiStream {
  requireArgument('MARKETFI openAndFill', 'prices.high', inHigh);
  requireHistory('MARKETFI openAndFill', 'prices.high', inHigh.length);
  requireArgument('MARKETFI openAndFill', 'prices.low', inLow);
  requireArgument('MARKETFI openAndFill', 'prices.volume', inVolume);
  const guardOutLen = openFillCount('MARKETFI openAndFill', inHigh.length, marketfiLookbackPositional(core));
  requireHistoryLength('MARKETFI openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('MARKETFI openAndFill', 'prices.volume', inVolume.length, inHigh.length);
  requireOutput('MARKETFI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('MARKETFI openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('MARKETFI openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('MARKETFI openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('MARKETFI openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('MARKETFI openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('MARKETFI openAndFill', 'outReal', 'prices.volume');
  }
  return marketfiOpenAndFillInternal(core, inHighF64, inLowF64, inVolumeF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live MARKETFI stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link marketfi} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `volume`: Volume
 *   of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MarketfiOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `marketfiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { marketfiOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = marketfiOpen({ high, low, volume });
 * const peeked = stream.peek(101.4, 99.1, 12345); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 12345); // the bar closes
 * ```
 */
export function marketfiOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: MarketfiOptions): MarketfiStream {
  requireArgument('MARKETFI open', 'prices', prices);
  const o = marketfiOptionsOf('MARKETFI open', options);
  const core = coreOf('MARKETFI open', o.core);
  return marketfiOpenPositional(prices.high, prices.low, prices.volume, core);
}

/**
 * {@link marketfiOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link marketfi}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `volume`: Volume
 *   of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MarketfiOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link marketfi} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `marketfiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, histories of different
 *   lengths or a buffer too short, of the wrong type or starting where another
 *   buffer or a `Float64Array` input starts, or, on a history long enough to open,
 *   one sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { marketfiOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = marketfiOpenAndFill({ high, low, volume });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function marketfiOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: MarketfiOptions): MarketfiResult & { stream: MarketfiStream } {
  requireArgument('MARKETFI openAndFill', 'prices', prices);
  const o = marketfiOptionsOf('MARKETFI openAndFill', options);
  const core = coreOf('MARKETFI openAndFill', o.core);
  const capacity = fillCapacity(marketfiLookbackPositional(core), prices.high, prices.low, prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = marketfiOpenAndFillPositional(prices.high, prices.low, prices.volume, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
