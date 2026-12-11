// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { sqrtLookbackPositional, sqrtOptionsOf } from '../shared/sqrt.ts';
import type { SqrtOptions, SqrtResult } from '../shared/sqrt.ts';
import type { sqrt } from '../batch/sqrt.ts';

/**** Streaming API *****/

/**
 * A live SQRT stream: one value per closed bar, bit-identical to {@link sqrt} over
 * the same series. Open it with {@link sqrtOpen} or {@link sqrtOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/sqrt](https://ta-lib.org/functions/sqrt).
 */
export class SqrtStream {
  /** @internal */
  core: Core;
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): SqrtStream {
    return new SqrtStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link sqrt} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.outRangeCount);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('SQRT advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input values.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('SQRT update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SQRT update', 'real');
    }
    sqrtStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input values.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SQRT peek', 'real');
    }
    const inReal = real;
    let cur_outReal = 0;
    cur_outReal = Math.sqrt(inReal);
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): SqrtStream {
    const c = new SqrtStream(this.core);
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function sqrtStepImpl(sp: SqrtStream, inReal: number): void {
  sp.cur_outReal = Math.sqrt(inReal);
}

function sqrtOpenImpl(
  sp: SqrtStream,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let i = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  for (i = startIdx, outIdx = 0; i <= endIdx; i += 1, outIdx += 1) {
    outReal[((outIdx * outStride) | 0)] = Math.sqrt(inReal[i]);
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function sqrtOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): SqrtStream {
  const sp = SqrtStream.of(core);
  const retCode = sqrtOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SQRT openAndFill', inReal.length, startIdx, sqrtLookbackPositional(core));
  }
  throw streamFailure('SQRT openAndFill', retCode);
}

/** @internal */
export function sqrtOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
): SqrtStream {
  const sp = SqrtStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = sqrtOpenImpl(sp, inReal, startIdx + 1 < inReal.length ? inReal.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = sqrtLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.outRangeCount = inReal.length - sp.outRangeBegIdx;
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SQRT open', inReal.length, startIdx, sqrtLookbackPositional(core));
  }
  throw streamFailure('SQRT open', retCode);
}

/** @internal */
export function sqrtOpenPositional(
  inReal: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): SqrtStream {
  requireArgument('SQRT open', 'real', inReal);
  requireHistory('SQRT open', 'real', inReal.length);
  return sqrtOpenInternal(core, float64(inReal), 0);
}

/** @internal */
export function sqrtOpenAndFillPositional(
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): SqrtStream {
  requireArgument('SQRT openAndFill', 'real', inReal);
  requireHistory('SQRT openAndFill', 'real', inReal.length);
  const guardOutLen = openFillCount('SQRT openAndFill', inReal.length, sqrtLookbackPositional(core));
  requireOutput('SQRT openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('SQRT openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('SQRT openAndFill', 'outReal', 'real');
  }
  return sqrtOpenAndFillInternal(core, inRealF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live SQRT stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link sqrt} there.
 *
 * @param real - Warm-up history. Input values.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SqrtOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `sqrtLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core` or an absent input.
 *
 * @example
 * ```ts
 * import { sqrtOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) => 100 * i / 251.0);
 * const stream = sqrtOpen(series);
 * const peeked = stream.peek(71); // a forming bar: commits nothing
 * const updated = stream.update(71); // the bar closes
 * ```
 */
export function sqrtOpen(real: ArrayLike<number>, options?: SqrtOptions): SqrtStream {
  const o = sqrtOptionsOf('SQRT open', options);
  const core = coreOf('SQRT open', o.core);
  return sqrtOpenPositional(real, core);
}

/**
 * {@link sqrtOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link sqrt}.
 *
 * @param real - Warm-up history. Input values.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link SqrtOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link sqrt} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `sqrtLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or a buffer too short, of the wrong
 *   type or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { sqrtOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) => 100 * i / 251.0);
 * const { stream, begIdx, values } = sqrtOpenAndFill(series);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function sqrtOpenAndFill(real: ArrayLike<number>, options?: SqrtOptions): SqrtResult & { stream: SqrtStream } {
  const o = sqrtOptionsOf('SQRT openAndFill', options);
  const core = coreOf('SQRT openAndFill', o.core);
  const capacity = fillCapacity(sqrtLookbackPositional(core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = sqrtOpenAndFillPositional(real, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
