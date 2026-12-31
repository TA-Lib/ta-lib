// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { asinLookbackPositional, asinOptionsOf } from '../shared/asin.ts';
import type { AsinOptions, AsinResult } from '../shared/asin.ts';
import type { asin } from '../batch/asin.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live ASIN stream: one value per closed bar, bit-identical to {@link asin} over
 * the same series. Open it with {@link asinOpen} or {@link asinOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/asin](https://ta-lib.org/functions/asin).
 */
export class AsinStream {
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
  static of(): AsinStream {
    return new AsinStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link asin} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('ASIN advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input values (domain \[-1,1] for a real
   *   result)
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +asinUpdateEvent(this, real);
    }
    const cur_outReal = Math.asin(real);
    this.cur_outReal = cur_outReal;
    this.left = (left - 1) | 0;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input values (domain \[-1,1] for a real
   *   result)
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ASIN peek', 'real');
    }
    const inReal = real;
    let cur_outReal = 0;
    cur_outReal = Math.asin(inReal);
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
  clone(): AsinStream {
    const c = new AsinStream();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function asinUpdateEvent(sp: AsinStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('ASIN update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('ASIN update', 'real');
  }
  asinStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function asinStepImpl(sp: AsinStream, inReal: number): void {
  sp.cur_outReal = Math.asin(inReal);
}

function asinOpenImpl(
  sp: AsinStream,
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
    outReal[((outIdx * outStride) | 0)] = Math.asin(inReal[i]);
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function asinOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): AsinStream {
  const sp = AsinStream.of();
  const retCode = asinOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ASIN openAndFill', inReal.length, startIdx, asinLookbackPositional(core));
  }
  throw streamFailure('ASIN openAndFill', retCode);
}

/** @internal */
export function asinOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
): AsinStream {
  const sp = AsinStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = asinOpenImpl(sp, inReal, startIdx + 1 < inReal.length ? inReal.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = asinLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (inReal.length - sp.outRangeBegIdx);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ASIN open', inReal.length, startIdx, asinLookbackPositional(core));
  }
  throw streamFailure('ASIN open', retCode);
}

/** @internal */
export function asinOpenPositional(
  inReal: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): AsinStream {
  requireArgument('ASIN open', 'real', inReal);
  requireHistory('ASIN open', 'real', inReal.length);
  return asinOpenInternal(core, float64(inReal), 0);
}

/** @internal */
export function asinOpenAndFillPositional(
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): AsinStream {
  requireArgument('ASIN openAndFill', 'real', inReal);
  requireHistory('ASIN openAndFill', 'real', inReal.length);
  const guardOutLen = openFillCount('ASIN openAndFill', inReal.length, asinLookbackPositional(core));
  requireOutput('ASIN openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ASIN openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ASIN openAndFill', 'outReal', 'real');
  }
  return asinOpenAndFillInternal(core, inRealF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ASIN stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link asin} there.
 *
 * @param real - Warm-up history. Input values (domain \[-1,1] for a real result)
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AsinOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `asinLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core` or an absent input.
 *
 * @example
 * ```ts
 * import { asinOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) => -1 + 2 * i / 251.0);
 * const stream = asinOpen(series);
 * const peeked = stream.peek(0.42); // a forming bar: commits nothing
 * const updated = stream.update(0.42); // the bar closes
 * ```
 */
export function asinOpen(real: ArrayLike<number>, options?: AsinOptions): AsinStream {
  const o = asinOptionsOf('ASIN open', options);
  const core = coreOf('ASIN open', o.core);
  return asinOpenPositional(real, core);
}

/**
 * {@link asinOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link asin}.
 *
 * @param real - Warm-up history. Input values (domain \[-1,1] for a real result)
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AsinOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link asin} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `asinLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or a buffer too short, of the wrong
 *   type or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { asinOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) => -1 + 2 * i / 251.0);
 * const { stream, begIdx, values } = asinOpenAndFill(series);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function asinOpenAndFill(real: ArrayLike<number>, options?: AsinOptions): AsinResult & { stream: AsinStream } {
  const o = asinOptionsOf('ASIN openAndFill', options);
  const core = coreOf('ASIN openAndFill', o.core);
  const capacity = fillCapacity(asinLookbackPositional(core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = asinOpenAndFillPositional(real, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
