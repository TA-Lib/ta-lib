// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { nviLookbackPositional, nviOptionsOf } from '../shared/nvi.ts';
import type { NviOptions, NviResult } from '../shared/nvi.ts';
import type { nvi } from '../batch/nvi.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live NVI stream: one value per closed bar, bit-identical to {@link nvi} over
 * the same series. Open it with {@link nviOpen} or {@link nviOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/nvi](https://ta-lib.org/functions/nvi).
 */
export class NviStream {
  /** @internal */
  prevNVI: number = 0;
  /** @internal */
  prevClose: number = 0;
  /** @internal */
  prevVolume: number = 0;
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
  static of(): NviStream {
    return new NviStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link nvi} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('NVI advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +nviUpdateEvent(this, close, volume);
    }
    if (volume < this.prevVolume && this.prevClose !== 0.0) {
      let tempNVI = this.prevNVI;
      tempNVI += (close - this.prevClose) / this.prevClose * tempNVI;
      if (Number.isFinite(tempNVI)) {
        this.prevNVI = tempNVI;
      }
    }
    const cur_outReal = this.prevNVI;
    this.cur_outReal = cur_outReal;
    this.prevClose = close;
    this.prevVolume = volume;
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
      throw nonFiniteBar('NVI peek', !Number.isFinite(close) ? 'close' : 'volume');
    }
    const sp = this;
    const inClose = close;
    const inVolume = volume;
    let tempClose = 0;
    let tempVolume = 0;
    let tempNVI = 0;
    let cur_outReal = 0;
    let prevNVI = sp.prevNVI;
    tempClose = inClose;
    tempVolume = inVolume;
    /* prevClose != 0 guards the percentage-change division: a zero previous
     * close is a degenerate input that would otherwise emit NaN/Inf; carry
     * the index forward unchanged instead. Never triggers on real prices.
     */
    if (tempVolume < sp.prevVolume && sp.prevClose !== 0.0) {
      /* The index is a running product, so it has no upper bound: enough
       * compounding gains push it past the largest double. Keep the last
       * representable value instead of writing +/-Inf, which no caller can
       * chart and which poisons every arithmetic downstream of it. Real
       * price series never come close.
       *
       * Written as a compound assignment on the copy, exactly as the update
       * was before the guard: spelling it `a + r*a` would match the FMA
       * fusion detector and silently re-round every bar, not just the
       * overflowing one.
       */
      tempNVI = prevNVI;
      tempNVI += (tempClose - sp.prevClose) / sp.prevClose * tempNVI;
      if ((Number.isFinite(tempNVI))) {
        prevNVI = tempNVI;
      }
    }
    cur_outReal = prevNVI;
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
  clone(): NviStream {
    const c = new NviStream();
    c.prevNVI = this.prevNVI;
    c.prevClose = this.prevClose;
    c.prevVolume = this.prevVolume;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function nviUpdateEvent(sp: NviStream, close: number, volume: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('NVI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(close) || !Number.isFinite(volume)) {
    throw nonFiniteBar('NVI update', !Number.isFinite(close) ? 'close' : 'volume');
  }
  nviStepImpl(sp, close, volume);
  sp.left--;
  return sp.cur_outReal;
}

function nviStepImpl(sp: NviStream, inClose: number, inVolume: number): void {
  let tempNVI = 0;
  let tempClose = inClose;
  let tempVolume = inVolume;
  /* prevClose != 0 guards the percentage-change division: a zero previous
   * close is a degenerate input that would otherwise emit NaN/Inf; carry
   * the index forward unchanged instead. Never triggers on real prices.
   */
  if (tempVolume < sp.prevVolume && sp.prevClose !== 0.0) {
    /* The index is a running product, so it has no upper bound: enough
     * compounding gains push it past the largest double. Keep the last
     * representable value instead of writing +/-Inf, which no caller can
     * chart and which poisons every arithmetic downstream of it. Real
     * price series never come close.
     *
     * Written as a compound assignment on the copy, exactly as the update
     * was before the guard: spelling it `a + r*a` would match the FMA
     * fusion detector and silently re-round every bar, not just the
     * overflowing one.
     */
    tempNVI = sp.prevNVI;
    tempNVI += (tempClose - sp.prevClose) / sp.prevClose * tempNVI;
    if ((Number.isFinite(tempNVI))) {
      sp.prevNVI = tempNVI;
    }
  }
  sp.cur_outReal = sp.prevNVI;
  sp.prevClose = tempClose;
  sp.prevVolume = tempVolume;
}

function nviOpenImpl(
  sp: NviStream,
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
  let prevNVI = 0;
  let prevClose = 0;
  let prevVolume = 0;
  let tempClose = 0;
  let tempVolume = 0;
  let tempNVI = 0;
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
  /* The index is a running cumulative value seeded at 1000, updated only on
   * bars whose volume decreased versus the prior bar (Negative Volume).
   */
  prevNVI = 1000.0;
  prevClose = inClose[startIdx];
  prevVolume = inVolume[startIdx];
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    tempClose = inClose[i];
    tempVolume = inVolume[i];
    /* prevClose != 0 guards the percentage-change division: a zero previous
     * close is a degenerate input that would otherwise emit NaN/Inf; carry
     * the index forward unchanged instead. Never triggers on real prices.
     */
    if (tempVolume < prevVolume && prevClose !== 0.0) {
      /* The index is a running product, so it has no upper bound: enough
       * compounding gains push it past the largest double. Keep the last
       * representable value instead of writing +/-Inf, which no caller can
       * chart and which poisons every arithmetic downstream of it. Real
       * price series never come close.
       *
       * Written as a compound assignment on the copy, exactly as the update
       * was before the guard: spelling it `a + r*a` would match the FMA
       * fusion detector and silently re-round every bar, not just the
       * overflowing one.
       */
      tempNVI = prevNVI;
      tempNVI += (tempClose - prevClose) / prevClose * tempNVI;
      if ((Number.isFinite(tempNVI))) {
        prevNVI = tempNVI;
      }
    }
    outReal[((outIdx++ * outStride) | 0)] = prevNVI;
    prevClose = tempClose;
    prevVolume = tempVolume;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.prevNVI = prevNVI;
  sp.prevClose = prevClose;
  sp.prevVolume = prevVolume;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function nviOpenAndFillInternal(
  core: Core,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): NviStream {
  const sp = NviStream.of();
  const retCode = nviOpenImpl(sp, inClose, inVolume, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('NVI openAndFill', inClose.length, startIdx, nviLookbackPositional(core));
  }
  throw streamFailure('NVI openAndFill', retCode);
}

/** @internal */
export function nviOpenInternal(
  core: Core,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
): NviStream {
  const sp = NviStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = nviOpenImpl(sp, inClose, inVolume, startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('NVI open', inClose.length, startIdx, nviLookbackPositional(core));
  }
  throw streamFailure('NVI open', retCode);
}

/** @internal */
export function nviOpenPositional(
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): NviStream {
  requireArgument('NVI open', 'prices.close', inClose);
  requireHistory('NVI open', 'prices.close', inClose.length);
  requireArgument('NVI open', 'prices.volume', inVolume);
  requireHistoryLength('NVI open', 'prices.volume', inVolume.length, inClose.length);
  return nviOpenInternal(core, float64(inClose), float64(inVolume), 0);
}

/** @internal */
export function nviOpenAndFillPositional(
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): NviStream {
  requireArgument('NVI openAndFill', 'prices.close', inClose);
  requireHistory('NVI openAndFill', 'prices.close', inClose.length);
  requireArgument('NVI openAndFill', 'prices.volume', inVolume);
  const guardOutLen = openFillCount('NVI openAndFill', inClose.length, nviLookbackPositional(core));
  requireHistoryLength('NVI openAndFill', 'prices.volume', inVolume.length, inClose.length);
  requireOutput('NVI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('NVI openAndFill', 'outReal', 'prices.close');
  }
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('NVI openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('NVI openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('NVI openAndFill', 'outReal', 'prices.volume');
  }
  return nviOpenAndFillInternal(core, inCloseF64, inVolumeF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live NVI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link nvi} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `close`: Close price of each bar. `volume`: Volume of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link NviOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `nviLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or histories of different lengths.
 *
 * @example
 * ```ts
 * import { nviOpen } from 'ta-lib';
 *
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = nviOpen({ close, volume });
 * const peeked = stream.peek(100.9, 12345); // a forming bar: commits nothing
 * const updated = stream.update(100.9, 12345); // the bar closes
 * ```
 */
export function nviOpen(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: NviOptions): NviStream {
  requireArgument('NVI open', 'prices', prices);
  const o = nviOptionsOf('NVI open', options);
  const core = coreOf('NVI open', o.core);
  return nviOpenPositional(prices.close, prices.volume, core);
}

/**
 * {@link nviOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link nvi}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `close`: Close price of each bar. `volume`: Volume of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link NviOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link nvi} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `nviLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, histories of different lengths or
 *   a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { nviOpenAndFill } from 'ta-lib';
 *
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = nviOpenAndFill({ close, volume });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function nviOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: NviOptions): NviResult & { stream: NviStream } {
  requireArgument('NVI openAndFill', 'prices', prices);
  const o = nviOptionsOf('NVI openAndFill', options);
  const core = coreOf('NVI openAndFill', o.core);
  const capacity = fillCapacity(nviLookbackPositional(core), prices.close, prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = nviOpenAndFillPositional(prices.close, prices.volume, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
