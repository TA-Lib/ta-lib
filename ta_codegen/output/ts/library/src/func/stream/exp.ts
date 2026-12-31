// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { expLookbackPositional, expOptionsOf } from '../shared/exp.ts';
import type { ExpOptions, ExpResult } from '../shared/exp.ts';
import type { exp } from '../batch/exp.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live EXP stream: one value per closed bar, bit-identical to {@link exp} over
 * the same series. Open it with {@link expOpen} or {@link expOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/exp](https://ta-lib.org/functions/exp).
 */
export class ExpStream {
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
  static of(): ExpStream {
    return new ExpStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link exp} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('EXP advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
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
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +expUpdateEvent(this, real);
    }
    const cur_outReal = Math.exp(real);
    this.cur_outReal = cur_outReal;
    this.left = (left - 1) | 0;
    return cur_outReal;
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
      throw nonFiniteBar('EXP peek', 'real');
    }
    const inReal = real;
    let cur_outReal = 0;
    cur_outReal = Math.exp(inReal);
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
  clone(): ExpStream {
    const c = new ExpStream();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function expUpdateEvent(sp: ExpStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('EXP update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('EXP update', 'real');
  }
  expStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function expStepImpl(sp: ExpStream, inReal: number): void {
  sp.cur_outReal = Math.exp(inReal);
}

function expOpenImpl(
  sp: ExpStream,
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
    outReal[((outIdx * outStride) | 0)] = Math.exp(inReal[i]);
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function expOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): ExpStream {
  const sp = ExpStream.of();
  const retCode = expOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('EXP openAndFill', inReal.length, startIdx, expLookbackPositional(core));
  }
  throw streamFailure('EXP openAndFill', retCode);
}

/** @internal */
export function expOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
): ExpStream {
  const sp = ExpStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = expOpenImpl(sp, inReal, startIdx + 1 < inReal.length ? inReal.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = expLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (inReal.length - sp.outRangeBegIdx);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('EXP open', inReal.length, startIdx, expLookbackPositional(core));
  }
  throw streamFailure('EXP open', retCode);
}

/** @internal */
export function expOpenPositional(
  inReal: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): ExpStream {
  requireArgument('EXP open', 'real', inReal);
  requireHistory('EXP open', 'real', inReal.length);
  return expOpenInternal(core, float64(inReal), 0);
}

/** @internal */
export function expOpenAndFillPositional(
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): ExpStream {
  requireArgument('EXP openAndFill', 'real', inReal);
  requireHistory('EXP openAndFill', 'real', inReal.length);
  const guardOutLen = openFillCount('EXP openAndFill', inReal.length, expLookbackPositional(core));
  requireOutput('EXP openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('EXP openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('EXP openAndFill', 'outReal', 'real');
  }
  return expOpenAndFillInternal(core, inRealF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live EXP stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link exp} there.
 *
 * @param real - Warm-up history. Input values.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ExpOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `expLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core` or an absent input.
 *
 * @example
 * ```ts
 * import { expOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   -5 + 10 * i / 251.0);
 * const stream = expOpen(series);
 * const peeked = stream.peek(2.1); // a forming bar: commits nothing
 * const updated = stream.update(2.1); // the bar closes
 * ```
 */
export function expOpen(real: ArrayLike<number>, options?: ExpOptions): ExpStream {
  const o = expOptionsOf('EXP open', options);
  const core = coreOf('EXP open', o.core);
  return expOpenPositional(real, core);
}

/**
 * {@link expOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link exp}.
 *
 * @param real - Warm-up history. Input values.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link ExpOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link exp} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `expLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or a buffer too short, of the wrong
 *   type or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { expOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   -5 + 10 * i / 251.0);
 * const { stream, begIdx, values } = expOpenAndFill(series);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function expOpenAndFill(real: ArrayLike<number>, options?: ExpOptions): ExpResult & { stream: ExpStream } {
  const o = expOptionsOf('EXP openAndFill', options);
  const core = coreOf('EXP openAndFill', o.core);
  const capacity = fillCapacity(expLookbackPositional(core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = expOpenAndFillPositional(real, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
