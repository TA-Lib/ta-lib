// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { swmaLookbackPositional, swmaOptionsOf } from '../shared/swma.ts';
import type { SwmaOptions, SwmaResult } from '../shared/swma.ts';
import type { swma } from '../batch/swma.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live SWMA stream: one value per closed bar, bit-identical to {@link swma} over
 * the same series. Open it with {@link swmaOpen} or {@link swmaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/swma](https://ta-lib.org/functions/swma).
 */
export class SwmaStream {
  /** @internal */
  lag1_inReal: number = 0;
  /** @internal */
  lag2_inReal: number = 0;
  /** @internal */
  lag3_inReal: number = 0;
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
  static of(): SwmaStream {
    return new SwmaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link swma} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('SWMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Data to smooth.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +swmaUpdateEvent(this, real);
    }
    const anchor = this.lag1_inReal;
    const lag2_inReal = this.lag2_inReal;
    const cur_outReal = anchor + (this.lag3_inReal - anchor + (real - anchor) + 2.0 * (lag2_inReal - anchor)) / 6.0;
    this.cur_outReal = cur_outReal;
    this.lag3_inReal = lag2_inReal;
    this.lag2_inReal = anchor;
    this.lag1_inReal = real;
    this.left = (left - 1) | 0;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Data to smooth.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SWMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let anchor = 0;
    let cur_outReal = 0;
    anchor = sp.lag1_inReal;
    cur_outReal = anchor + (sp.lag3_inReal - anchor + (inReal - anchor) + 2.0 * (sp.lag2_inReal - anchor)) / 6.0;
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
  clone(): SwmaStream {
    const c = new SwmaStream();
    c.lag1_inReal = this.lag1_inReal;
    c.lag2_inReal = this.lag2_inReal;
    c.lag3_inReal = this.lag3_inReal;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function swmaUpdateEvent(sp: SwmaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('SWMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('SWMA update', 'real');
  }
  swmaStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function swmaStepImpl(sp: SwmaStream, inReal: number): void {
  const anchor = sp.lag1_inReal;
  const lag2_inReal = sp.lag2_inReal;
  sp.cur_outReal = anchor + (sp.lag3_inReal - anchor + (inReal - anchor) + 2.0 * (lag2_inReal - anchor)) / 6.0;
  sp.lag3_inReal = lag2_inReal;
  sp.lag2_inReal = anchor;
  sp.lag1_inReal = inReal;
}

function swmaOpenImpl(
  sp: SwmaStream,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let inIdx = 0;
  let outIdx = 0;
  let anchor = 0;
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
  if (startIdx < 3) {
    startIdx = 3;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Summing the differences from one bar of the window, rather than
   * the four weighted bars, returns a flat window exactly. Keep that form.
   */
  outIdx = 0;
  inIdx = startIdx;
  while (inIdx <= endIdx) {
    anchor = inReal[inIdx - 1];
    outReal[((outIdx++ * outStride) | 0)] = anchor + (inReal[inIdx - 3] - anchor + (inReal[inIdx] - anchor) + 2.0 * (inReal[inIdx - 2] - anchor)) / 6.0;
    inIdx += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.lag1_inReal = inReal[historyLen - 1];
  sp.lag2_inReal = inReal[historyLen - 2];
  sp.lag3_inReal = inReal[historyLen - 3];
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function swmaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): SwmaStream {
  const sp = SwmaStream.of();
  const retCode = swmaOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SWMA openAndFill', inReal.length, startIdx, swmaLookbackPositional(core));
  }
  throw streamFailure('SWMA openAndFill', retCode);
}

/** @internal */
export function swmaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
): SwmaStream {
  const sp = SwmaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = swmaOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SWMA open', inReal.length, startIdx, swmaLookbackPositional(core));
  }
  throw streamFailure('SWMA open', retCode);
}

/** @internal */
export function swmaOpenPositional(
  inReal: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): SwmaStream {
  requireArgument('SWMA open', 'real', inReal);
  requireHistory('SWMA open', 'real', inReal.length);
  return swmaOpenInternal(core, float64(inReal), 0);
}

/** @internal */
export function swmaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): SwmaStream {
  requireArgument('SWMA openAndFill', 'real', inReal);
  requireHistory('SWMA openAndFill', 'real', inReal.length);
  const guardOutLen = openFillCount('SWMA openAndFill', inReal.length, swmaLookbackPositional(core));
  requireOutput('SWMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('SWMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('SWMA openAndFill', 'outReal', 'real');
  }
  return swmaOpenAndFillInternal(core, inRealF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live SWMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link swma} there.
 *
 * @param real - Warm-up history. Data to smooth.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SwmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `swmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core` or an absent input.
 *
 * @example
 * ```ts
 * import { swmaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = swmaOpen(series);
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function swmaOpen(real: ArrayLike<number>, options?: SwmaOptions): SwmaStream {
  const o = swmaOptionsOf('SWMA open', options);
  const core = coreOf('SWMA open', o.core);
  return swmaOpenPositional(real, core);
}

/**
 * {@link swmaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link swma}.
 *
 * @param real - Warm-up history. Data to smooth.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link SwmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link swma} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `swmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or a buffer too short, of the wrong
 *   type or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { swmaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = swmaOpenAndFill(series);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function swmaOpenAndFill(real: ArrayLike<number>, options?: SwmaOptions): SwmaResult & { stream: SwmaStream } {
  const o = swmaOptionsOf('SWMA openAndFill', options);
  const core = coreOf('SWMA openAndFill', o.core);
  const capacity = fillCapacity(swmaLookbackPositional(core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = swmaOpenAndFillPositional(real, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
