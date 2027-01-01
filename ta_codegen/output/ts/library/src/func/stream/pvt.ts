// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { pvtLookbackPositional, pvtOptionsOf } from '../shared/pvt.ts';
import type { PvtOptions, PvtResult } from '../shared/pvt.ts';
import type { pvt } from '../batch/pvt.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live PVT stream: one value per closed bar, bit-identical to {@link pvt} over
 * the same series. Open it with {@link pvtOpen} or {@link pvtOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/pvt](https://ta-lib.org/functions/pvt).
 */
export class PvtStream {
  /** @internal */
  prevPVT: number = 0;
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
  static of(): PvtStream {
    return new PvtStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link pvt} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('PVT advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param close - The bar's `close` value: Close price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(close: number, volume: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(close) || !isNumber(volume)) {
      return +pvtUpdateEvent(this, close, volume);
    }
    const prevClose = this.prevClose;
    if (prevClose !== 0.0) {
      this.prevPVT = this.prevPVT + (close - prevClose) / prevClose * volume;
    }
    const cur_outReal = this.prevPVT;
    this.cur_outReal = cur_outReal;
    this.prevClose = close;
    this.left = left - 1;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param close - The bar's `close` value: Close price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(close: number, volume: number): number {
    if (!Number.isFinite(close) || !Number.isFinite(volume)) {
      throw nonFiniteBar('PVT peek', !Number.isFinite(close) ? 'close' : 'volume');
    }
    const sp = this;
    const inClose = close;
    const inVolume = volume;
    let tempClose = 0;
    let cur_outReal = 0;
    let prevPVT = sp.prevPVT;
    tempClose = inClose;
    /* Exact test, never an epsilon band: a band carries the quote unit and
     * would zero the indicator for every instrument priced under it (#253).
     * A zero previous close contributes nothing rather than Inf/NaN (#112).
     */
    if (sp.prevClose !== 0.0) {
      prevPVT += (tempClose - sp.prevClose) / sp.prevClose * inVolume;
    }
    cur_outReal = prevPVT;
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
  clone(): PvtStream {
    const c = new PvtStream();
    c.prevPVT = this.prevPVT;
    c.prevClose = this.prevClose;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function pvtUpdateEvent(sp: PvtStream, close: number, volume: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('PVT update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(close) || !Number.isFinite(volume)) {
    throw nonFiniteBar('PVT update', !Number.isFinite(close) ? 'close' : 'volume');
  }
  pvtStepImpl(sp, close, volume);
  sp.left--;
  return sp.cur_outReal;
}

function pvtStepImpl(sp: PvtStream, inClose: number, inVolume: number): void {
  const prevClose = sp.prevClose;
  if (prevClose !== 0.0) {
    sp.prevPVT = sp.prevPVT + (inClose - prevClose) / prevClose * inVolume;
  }
  sp.cur_outReal = sp.prevPVT;
  sp.prevClose = inClose;
}

function pvtOpenImpl(
  sp: PvtStream,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let prevPVT = 0;
  let prevClose = 0;
  let tempClose = 0;
  const historyLen = inClose.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inVolume.length !== inClose.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  prevPVT = 0.0;
  prevClose = inClose[startIdx];
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    tempClose = inClose[i];
    /* Exact test, never an epsilon band: a band carries the quote unit and
     * would zero the indicator for every instrument priced under it (#253).
     * A zero previous close contributes nothing rather than Inf/NaN (#112).
     */
    if (prevClose !== 0.0) {
      prevPVT += (tempClose - prevClose) / prevClose * inVolume[i];
    }
    outReal[((outIdx++ * outStride) | 0)] = prevPVT;
    prevClose = tempClose;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.prevPVT = prevPVT;
  sp.prevClose = prevClose;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function pvtOpenAndFillInternal(
  core: Core,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): PvtStream {
  const sp = PvtStream.of();
  const retCode = pvtOpenImpl(sp, inClose, inVolume, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PVT openAndFill', inClose.length, startIdx, pvtLookbackPositional(core));
  }
  throw streamFailure('PVT openAndFill', retCode);
}

/** @internal */
export function pvtOpenInternal(
  core: Core,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
): PvtStream {
  const sp = PvtStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = pvtOpenImpl(sp, inClose, inVolume, startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PVT open', inClose.length, startIdx, pvtLookbackPositional(core));
  }
  throw streamFailure('PVT open', retCode);
}

/** @internal */
export function pvtOpenPositional(
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): PvtStream {
  requireArgument('PVT open', 'prices.close', inClose);
  requireHistory('PVT open', 'prices.close', inClose.length);
  requireArgument('PVT open', 'prices.volume', inVolume);
  requireHistoryLength('PVT open', 'prices.volume', inVolume.length, inClose.length);
  return pvtOpenInternal(core, float64(inClose), float64(inVolume), 0);
}

/** @internal */
export function pvtOpenAndFillPositional(
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): PvtStream {
  requireArgument('PVT openAndFill', 'prices.close', inClose);
  requireHistory('PVT openAndFill', 'prices.close', inClose.length);
  requireArgument('PVT openAndFill', 'prices.volume', inVolume);
  const guardOutLen = openFillCount('PVT openAndFill', inClose.length, pvtLookbackPositional(core));
  requireHistoryLength('PVT openAndFill', 'prices.volume', inVolume.length, inClose.length);
  requireOutput('PVT openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('PVT openAndFill', 'outReal', 'prices.close');
  }
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('PVT openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('PVT openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('PVT openAndFill', 'outReal', 'prices.volume');
  }
  return pvtOpenAndFillInternal(core, inCloseF64, inVolumeF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live PVT stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link pvt} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `close`: Close price of each bar. `volume`: Volume of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link PvtOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `pvtLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or histories of different lengths.
 *
 * @example
 * ```ts
 * import { pvtOpen } from 'ta-lib';
 *
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = pvtOpen({ close, volume });
 * const peeked = stream.peek(100.9, 12345); // a forming bar: commits nothing
 * const updated = stream.update(100.9, 12345); // the bar closes
 * ```
 */
export function pvtOpen(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: PvtOptions): PvtStream {
  requireArgument('PVT open', 'prices', prices);
  const o = pvtOptionsOf('PVT open', options);
  const core = coreOf('PVT open', o.core);
  return pvtOpenPositional(prices.close, prices.volume, core);
}

/**
 * {@link pvtOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link pvt}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `close`: Close price of each bar. `volume`: Volume of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link PvtOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link pvt} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `pvtLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, histories of different lengths or
 *   a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { pvtOpenAndFill } from 'ta-lib';
 *
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = pvtOpenAndFill({ close, volume });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function pvtOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: PvtOptions): PvtResult & { stream: PvtStream } {
  requireArgument('PVT openAndFill', 'prices', prices);
  const o = pvtOptionsOf('PVT openAndFill', options);
  const core = coreOf('PVT openAndFill', o.core);
  const capacity = fillCapacity(pvtLookbackPositional(core), prices.close, prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = pvtOpenAndFillPositional(prices.close, prices.volume, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
