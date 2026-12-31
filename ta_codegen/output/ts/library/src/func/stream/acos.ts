// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { acosLookbackPositional, acosOptionsOf } from '../shared/acos.ts';
import type { AcosOptions, AcosResult } from '../shared/acos.ts';
import type { acos } from '../batch/acos.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live ACOS stream: one value per closed bar, bit-identical to {@link acos} over
 * the same series. Open it with {@link acosOpen} or {@link acosOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/acos](https://ta-lib.org/functions/acos).
 */
export class AcosStream {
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
  static of(): AcosStream {
    return new AcosStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link acos} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('ACOS advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: input values (expected in \[-1, 1])
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +acosUpdateEvent(this, real);
    }
    const cur_outReal = Math.acos(real);
    this.cur_outReal = cur_outReal;
    this.left = (left - 1) | 0;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: input values (expected in \[-1, 1])
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ACOS peek', 'real');
    }
    const inReal = real;
    let cur_outReal = 0;
    cur_outReal = Math.acos(inReal);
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
  clone(): AcosStream {
    const c = new AcosStream();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function acosUpdateEvent(sp: AcosStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('ACOS update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('ACOS update', 'real');
  }
  acosStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function acosStepImpl(sp: AcosStream, inReal: number): void {
  sp.cur_outReal = Math.acos(inReal);
}

function acosOpenImpl(
  sp: AcosStream,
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
    outReal[((outIdx * outStride) | 0)] = Math.acos(inReal[i]);
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function acosOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): AcosStream {
  const sp = AcosStream.of();
  const retCode = acosOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ACOS openAndFill', inReal.length, startIdx, acosLookbackPositional(core));
  }
  throw streamFailure('ACOS openAndFill', retCode);
}

/** @internal */
export function acosOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
): AcosStream {
  const sp = AcosStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = acosOpenImpl(sp, inReal, startIdx + 1 < inReal.length ? inReal.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = acosLookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (inReal.length - sp.outRangeBegIdx);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ACOS open', inReal.length, startIdx, acosLookbackPositional(core));
  }
  throw streamFailure('ACOS open', retCode);
}

/** @internal */
export function acosOpenPositional(
  inReal: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): AcosStream {
  requireArgument('ACOS open', 'real', inReal);
  requireHistory('ACOS open', 'real', inReal.length);
  return acosOpenInternal(core, float64(inReal), 0);
}

/** @internal */
export function acosOpenAndFillPositional(
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): AcosStream {
  requireArgument('ACOS openAndFill', 'real', inReal);
  requireHistory('ACOS openAndFill', 'real', inReal.length);
  const guardOutLen = openFillCount('ACOS openAndFill', inReal.length, acosLookbackPositional(core));
  requireOutput('ACOS openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ACOS openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ACOS openAndFill', 'outReal', 'real');
  }
  return acosOpenAndFillInternal(core, inRealF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ACOS stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link acos} there.
 *
 * @param real - Warm-up history. input values (expected in \[-1, 1])
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AcosOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `acosLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core` or an absent input.
 *
 * @example
 * ```ts
 * import { acosOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) => -1 + 2 * i / 251.0);
 * const stream = acosOpen(series);
 * const peeked = stream.peek(0.42); // a forming bar: commits nothing
 * const updated = stream.update(0.42); // the bar closes
 * ```
 */
export function acosOpen(real: ArrayLike<number>, options?: AcosOptions): AcosStream {
  const o = acosOptionsOf('ACOS open', options);
  const core = coreOf('ACOS open', o.core);
  return acosOpenPositional(real, core);
}

/**
 * {@link acosOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link acos}.
 *
 * @param real - Warm-up history. input values (expected in \[-1, 1])
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AcosOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link acos} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `acosLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or a buffer too short, of the wrong
 *   type or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { acosOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) => -1 + 2 * i / 251.0);
 * const { stream, begIdx, values } = acosOpenAndFill(series);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function acosOpenAndFill(real: ArrayLike<number>, options?: AcosOptions): AcosResult & { stream: AcosStream } {
  const o = acosOptionsOf('ACOS openAndFill', options);
  const core = coreOf('ACOS openAndFill', o.core);
  const capacity = fillCapacity(acosLookbackPositional(core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = acosOpenAndFillPositional(real, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
