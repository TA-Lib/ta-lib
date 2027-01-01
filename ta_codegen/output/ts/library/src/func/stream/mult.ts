// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { multLookbackPositional, multOptionsOf } from '../shared/mult.ts';
import type { MultOptions, MultResult } from '../shared/mult.ts';
import type { mult } from '../batch/mult.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MULT stream: one value per closed bar, bit-identical to {@link mult} over
 * the same series. Open it with {@link multOpen} or {@link multOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/mult](https://ta-lib.org/functions/mult).
 */
export class MultStream {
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
  static of(): MultStream {
    return new MultStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link mult} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MULT advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real0 - The bar's `real0` value: First operand series.
   * @param real1 - The bar's `real1` value: Second operand series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real0: number, real1: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(real0) || !isNumber(real1)) {
      return +multUpdateEvent(this, real0, real1);
    }
    const cur_outReal = real0 * real1;
    this.cur_outReal = cur_outReal;
    this.left = left - 1;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real0 - The bar's `real0` value: First operand series.
   * @param real1 - The bar's `real1` value: Second operand series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real0: number, real1: number): number {
    if (!Number.isFinite(real0) || !Number.isFinite(real1)) {
      throw nonFiniteBar('MULT peek', !Number.isFinite(real0) ? 'real0' : 'real1');
    }
    const inReal0 = real0;
    const inReal1 = real1;
    let cur_outReal = 0;
    cur_outReal = inReal0 * inReal1;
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
  clone(): MultStream {
    const c = new MultStream();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function multUpdateEvent(sp: MultStream, real0: number, real1: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MULT update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real0) || !Number.isFinite(real1)) {
    throw nonFiniteBar('MULT update', !Number.isFinite(real0) ? 'real0' : 'real1');
  }
  multStepImpl(sp, real0, real1);
  sp.left--;
  return sp.cur_outReal;
}

function multStepImpl(sp: MultStream, inReal0: number, inReal1: number): void {
  sp.cur_outReal = inReal0 * inReal1;
}

function multOpenImpl(
  sp: MultStream,
  inReal0: Float64Array,
  inReal1: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let i = 0;
  const historyLen = inReal0.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inReal1.length !== inReal0.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outIdx = 0;
  i = startIdx;
  while (i <= endIdx) {
    outReal[((outIdx * outStride) | 0)] = inReal0[i] * inReal1[i];
    outIdx += 1;
    i += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function multOpenAndFillInternal(
  core: Core,
  inReal0: Float64Array,
  inReal1: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): MultStream {
  const sp = MultStream.of();
  const retCode = multOpenImpl(sp, inReal0, inReal1, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MULT openAndFill', inReal0.length, startIdx, multLookbackPositional(core));
  }
  throw streamFailure('MULT openAndFill', retCode);
}

/** @internal */
export function multOpenInternal(
  core: Core,
  inReal0: Float64Array,
  inReal1: Float64Array,
  startIdx: number,
): MultStream {
  const sp = MultStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = multOpenImpl(sp, inReal0, inReal1, startIdx + 1 < inReal0.length ? inReal0.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = multLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (inReal0.length - sp.outRangeBegIdx);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MULT open', inReal0.length, startIdx, multLookbackPositional(core));
  }
  throw streamFailure('MULT open', retCode);
}

/** @internal */
export function multOpenPositional(
  inReal0: ArrayLike<number>,
  inReal1: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): MultStream {
  requireArgument('MULT open', 'real0', inReal0);
  requireHistory('MULT open', 'real0', inReal0.length);
  requireArgument('MULT open', 'real1', inReal1);
  requireHistoryLength('MULT open', 'real1', inReal1.length, inReal0.length);
  return multOpenInternal(core, float64(inReal0), float64(inReal1), 0);
}

/** @internal */
export function multOpenAndFillPositional(
  inReal0: ArrayLike<number>,
  inReal1: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MultStream {
  requireArgument('MULT openAndFill', 'real0', inReal0);
  requireHistory('MULT openAndFill', 'real0', inReal0.length);
  requireArgument('MULT openAndFill', 'real1', inReal1);
  const guardOutLen = openFillCount('MULT openAndFill', inReal0.length, multLookbackPositional(core));
  requireHistoryLength('MULT openAndFill', 'real1', inReal1.length, inReal0.length);
  requireOutput('MULT openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inReal0F64 = float64(inReal0);
  const inReal1F64 = float64(inReal1);
  if (outReal.buffer === inReal0F64.buffer && outReal.byteOffset === inReal0F64.byteOffset) {
    throw sharedMemory('MULT openAndFill', 'outReal', 'real0');
  }
  if (outReal.buffer === inReal1F64.buffer && outReal.byteOffset === inReal1F64.byteOffset) {
    throw sharedMemory('MULT openAndFill', 'outReal', 'real1');
  }
  if (guardOutLen > 0 && overlaps(outReal, inReal0F64)) {
    throw sharedMemory('MULT openAndFill', 'outReal', 'real0');
  }
  if (guardOutLen > 0 && overlaps(outReal, inReal1F64)) {
    throw sharedMemory('MULT openAndFill', 'outReal', 'real1');
  }
  return multOpenAndFillInternal(core, inReal0F64, inReal1F64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live MULT stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link mult} there.
 *
 * @param real0 - Warm-up history. First operand series.
 * @param real1 - Warm-up history. Second operand series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MultOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `multLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or histories of different lengths.
 *
 * @example
 * ```ts
 * import { multOpen } from 'ta-lib';
 *
 * const series0 = Float64Array.from({ length: 252 }, (_, i) =>
 *   (10 * (i % 40 - 20) * (i % 40 - 20) - 2000) / 201.0);
 * const series1 = Float64Array.from({ length: 252 }, (_, i) =>
 *   -5 + 10 * i / 251.0);
 * const stream = multOpen(series0, series1);
 * const peeked = stream.peek(4.2, 2.1); // a forming bar: commits nothing
 * const updated = stream.update(4.2, 2.1); // the bar closes
 * ```
 */
export function multOpen(real0: ArrayLike<number>, real1: ArrayLike<number>, options?: MultOptions): MultStream {
  const o = multOptionsOf('MULT open', options);
  const core = coreOf('MULT open', o.core);
  return multOpenPositional(real0, real1, core);
}

/**
 * {@link multOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link mult}.
 *
 * @param real0 - Warm-up history. First operand series.
 * @param real1 - Warm-up history. Second operand series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MultOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link mult} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `multLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, histories of different lengths or
 *   a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { multOpenAndFill } from 'ta-lib';
 *
 * const series0 = Float64Array.from({ length: 252 }, (_, i) =>
 *   (10 * (i % 40 - 20) * (i % 40 - 20) - 2000) / 201.0);
 * const series1 = Float64Array.from({ length: 252 }, (_, i) =>
 *   -5 + 10 * i / 251.0);
 * const { stream, begIdx, values } = multOpenAndFill(series0, series1);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function multOpenAndFill(real0: ArrayLike<number>, real1: ArrayLike<number>, options?: MultOptions): MultResult & { stream: MultStream } {
  const o = multOptionsOf('MULT openAndFill', options);
  const core = coreOf('MULT openAndFill', o.core);
  const capacity = fillCapacity(multLookbackPositional(core), real0, real1);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = multOpenAndFillPositional(real0, real1, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
