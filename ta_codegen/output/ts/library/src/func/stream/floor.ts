// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { floorLookbackPositional, floorOptionsOf } from '../shared/floor.ts';
import type { FloorOptions, FloorResult } from '../shared/floor.ts';
import type { floor } from '../batch/floor.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live FLOOR stream: one value per closed bar, bit-identical to {@link floor}
 * over the same series. Open it with {@link floorOpen} or
 * {@link floorOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/floor](https://ta-lib.org/functions/floor).
 */
export class FloorStream {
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
  static of(): FloorStream {
    return new FloorStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link floor} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('FLOOR advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +floorUpdateEvent(this, real);
    }
    const cur_outReal = Math.floor(real);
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
      throw nonFiniteBar('FLOOR peek', 'real');
    }
    const inReal = real;
    let cur_outReal = 0;
    cur_outReal = Math.floor(inReal);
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
  clone(): FloorStream {
    const c = new FloorStream();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function floorUpdateEvent(sp: FloorStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('FLOOR update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('FLOOR update', 'real');
  }
  floorStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function floorStepImpl(sp: FloorStream, inReal: number): void {
  sp.cur_outReal = Math.floor(inReal);
}

function floorOpenImpl(
  sp: FloorStream,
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
    outReal[((outIdx * outStride) | 0)] = Math.floor(inReal[i]);
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function floorOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): FloorStream {
  const sp = FloorStream.of();
  const retCode = floorOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('FLOOR openAndFill', inReal.length, startIdx, floorLookbackPositional(core));
  }
  throw streamFailure('FLOOR openAndFill', retCode);
}

/** @internal */
export function floorOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
): FloorStream {
  const sp = FloorStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = floorOpenImpl(sp, inReal, startIdx + 1 < inReal.length ? inReal.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = floorLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (inReal.length - sp.outRangeBegIdx);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('FLOOR open', inReal.length, startIdx, floorLookbackPositional(core));
  }
  throw streamFailure('FLOOR open', retCode);
}

/** @internal */
export function floorOpenPositional(
  inReal: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): FloorStream {
  requireArgument('FLOOR open', 'real', inReal);
  requireHistory('FLOOR open', 'real', inReal.length);
  return floorOpenInternal(core, float64(inReal), 0);
}

/** @internal */
export function floorOpenAndFillPositional(
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): FloorStream {
  requireArgument('FLOOR openAndFill', 'real', inReal);
  requireHistory('FLOOR openAndFill', 'real', inReal.length);
  const guardOutLen = openFillCount('FLOOR openAndFill', inReal.length, floorLookbackPositional(core));
  requireOutput('FLOOR openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('FLOOR openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('FLOOR openAndFill', 'outReal', 'real');
  }
  return floorOpenAndFillInternal(core, inRealF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live FLOOR stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link floor} there.
 *
 * @param real - Warm-up history. Input values.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FloorOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `floorLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core` or an absent input.
 *
 * @example
 * ```ts
 * import { floorOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) => -3 + 6 * i / 251.0);
 * const stream = floorOpen(series);
 * const peeked = stream.peek(1.26); // a forming bar: commits nothing
 * const updated = stream.update(1.26); // the bar closes
 * ```
 */
export function floorOpen(real: ArrayLike<number>, options?: FloorOptions): FloorStream {
  const o = floorOptionsOf('FLOOR open', options);
  const core = coreOf('FLOOR open', o.core);
  return floorOpenPositional(real, core);
}

/**
 * {@link floorOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link floor}.
 *
 * @param real - Warm-up history. Input values.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link FloorOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link floor} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `floorLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input or a buffer too short, of
 *   the wrong type or starting where another buffer or a `Float64Array` input
 *   starts, or, on a history long enough to open, one sharing memory with another
 *   buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { floorOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) => -3 + 6 * i / 251.0);
 * const { stream, begIdx, values } = floorOpenAndFill(series);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function floorOpenAndFill(real: ArrayLike<number>, options?: FloorOptions): FloorResult & { stream: FloorStream } {
  const o = floorOptionsOf('FLOOR openAndFill', options);
  const core = coreOf('FLOOR openAndFill', o.core);
  const capacity = fillCapacity(floorLookbackPositional(core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = floorOpenAndFillPositional(real, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
