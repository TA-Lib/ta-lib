// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { orderStepPick } from '../../runtime/bits.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { obvLookbackPositional, obvOptionsOf } from '../shared/obv.ts';
import type { ObvOptions, ObvResult } from '../shared/obv.ts';
import type { obv } from '../batch/obv.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live OBV stream: one value per closed bar, bit-identical to {@link obv} over
 * the same series. Open it with {@link obvOpen} or {@link obvOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/obv](https://ta-lib.org/functions/obv).
 */
export class ObvStream {
  /** @internal */
  prevReal: number = 0;
  /** @internal */
  prevOBV: number = 0;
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
  static of(): ObvStream {
    return new ObvStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link obv} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('OBV advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Price series, typically close.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number, volume: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(real) || !isNumber(volume)) {
      return +obvUpdateEvent(this, real, volume);
    }
    orderStepPick[0] = -0.0;
    orderStepPick[1] = volume;
    orderStepPick[2] = -volume;
    const prevReal = this.prevReal;
    const prevOBV = this.prevOBV + orderStepPick[+(prevReal < real) | (+(real < prevReal) << 1)];
    this.prevOBV = prevOBV;
    this.cur_outReal = prevOBV;
    this.prevReal = real;
    this.left = left - 1;
    return prevOBV;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Price series, typically close.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number, volume: number): number {
    if (!Number.isFinite(real) || !Number.isFinite(volume)) {
      throw nonFiniteBar('OBV peek', !Number.isFinite(real) ? 'real' : 'volume');
    }
    const sp = this;
    const inReal = real;
    const inVolume = volume;
    let tempReal = 0;
    let cur_outReal = 0;
    let prevOBV = sp.prevOBV;
    tempReal = inReal;
    if (tempReal > sp.prevReal) {
      prevOBV += inVolume;
    } else if (tempReal < sp.prevReal) {
      prevOBV -= inVolume;
    }
    cur_outReal = prevOBV;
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
  clone(): ObvStream {
    const c = new ObvStream();
    c.prevReal = this.prevReal;
    c.prevOBV = this.prevOBV;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function obvUpdateEvent(sp: ObvStream, real: number, volume: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('OBV update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real) || !Number.isFinite(volume)) {
    throw nonFiniteBar('OBV update', !Number.isFinite(real) ? 'real' : 'volume');
  }
  obvStepImpl(sp, real, volume);
  sp.left--;
  return sp.cur_outReal;
}

function obvStepImpl(sp: ObvStream, inReal: number, inVolume: number): void {
  orderStepPick[0] = -0.0;
  orderStepPick[1] = inVolume;
  orderStepPick[2] = -inVolume;
  const prevReal = sp.prevReal;
  const prevOBV = sp.prevOBV + orderStepPick[+(prevReal < inReal) | (+(inReal < prevReal) << 1)];
  sp.prevOBV = prevOBV;
  sp.cur_outReal = prevOBV;
  sp.prevReal = inReal;
}

function obvOpenImpl(
  sp: ObvStream,
  inReal: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let prevReal = 0;
  let tempReal = 0;
  let prevOBV = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inVolume.length !== inReal.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  prevOBV = inVolume[startIdx];
  prevReal = inReal[startIdx];
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    tempReal = inReal[i];
    orderStepPick[0] = -0.0;
    orderStepPick[1] = inVolume[i];
    orderStepPick[2] = -inVolume[i];
    prevOBV = prevOBV + orderStepPick[+(prevReal < tempReal) | (+(tempReal < prevReal) << 1)];
    outReal[((outIdx++ * outStride) | 0)] = prevOBV;
    prevReal = tempReal;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.prevReal = prevReal;
  sp.prevOBV = prevOBV;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function obvOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): ObvStream {
  const sp = ObvStream.of();
  const retCode = obvOpenImpl(sp, inReal, inVolume, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('OBV openAndFill', inReal.length, startIdx, obvLookbackPositional(core));
  }
  throw streamFailure('OBV openAndFill', retCode);
}

/** @internal */
export function obvOpenInternal(
  core: Core,
  inReal: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
): ObvStream {
  const sp = ObvStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = obvOpenImpl(sp, inReal, inVolume, startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('OBV open', inReal.length, startIdx, obvLookbackPositional(core));
  }
  throw streamFailure('OBV open', retCode);
}

/** @internal */
export function obvOpenPositional(
  inReal: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): ObvStream {
  requireArgument('OBV open', 'real', inReal);
  requireHistory('OBV open', 'real', inReal.length);
  requireArgument('OBV open', 'prices.volume', inVolume);
  requireHistoryLength('OBV open', 'prices.volume', inVolume.length, inReal.length);
  return obvOpenInternal(core, float64(inReal), float64(inVolume), 0);
}

/** @internal */
export function obvOpenAndFillPositional(
  inReal: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): ObvStream {
  requireArgument('OBV openAndFill', 'real', inReal);
  requireHistory('OBV openAndFill', 'real', inReal.length);
  requireArgument('OBV openAndFill', 'prices.volume', inVolume);
  const guardOutLen = openFillCount('OBV openAndFill', inReal.length, obvLookbackPositional(core));
  requireHistoryLength('OBV openAndFill', 'prices.volume', inVolume.length, inReal.length);
  requireOutput('OBV openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('OBV openAndFill', 'outReal', 'real');
  }
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('OBV openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('OBV openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('OBV openAndFill', 'outReal', 'prices.volume');
  }
  return obvOpenAndFillInternal(core, inRealF64, inVolumeF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live OBV stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link obv} there.
 *
 * @param real - Warm-up history. Price series, typically close.
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `volume`: Volume of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ObvOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `obvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or histories of different lengths.
 *
 * @example
 * ```ts
 * import { obvOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = obvOpen(series, { volume });
 * const peeked = stream.peek(100.9, 12345); // a forming bar: commits nothing
 * const updated = stream.update(100.9, 12345); // the bar closes
 * ```
 */
export function obvOpen(real: ArrayLike<number>, prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: ObvOptions): ObvStream {
  requireArgument('OBV open', 'prices', prices);
  const o = obvOptionsOf('OBV open', options);
  const core = coreOf('OBV open', o.core);
  return obvOpenPositional(real, prices.volume, core);
}

/**
 * {@link obvOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link obv}.
 *
 * @param real - Warm-up history. Price series, typically close.
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `volume`: Volume of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link ObvOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link obv} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `obvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, histories of different lengths or
 *   a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { obvOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = obvOpenAndFill(series, { volume });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function obvOpenAndFill(real: ArrayLike<number>, prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: ObvOptions): ObvResult & { stream: ObvStream } {
  requireArgument('OBV openAndFill', 'prices', prices);
  const o = obvOptionsOf('OBV openAndFill', options);
  const core = coreOf('OBV openAndFill', o.core);
  const capacity = fillCapacity(obvLookbackPositional(core), real, prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = obvOpenAndFillPositional(real, prices.volume, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
