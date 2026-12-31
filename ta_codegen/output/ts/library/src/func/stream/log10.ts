// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { log10LookbackPositional, log10OptionsOf } from '../shared/log10.ts';
import type { Log10Options, Log10Result } from '../shared/log10.ts';
import type { log10 } from '../batch/log10.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live LOG10 stream: one value per closed bar, bit-identical to {@link log10}
 * over the same series. Open it with {@link log10Open} or
 * {@link log10OpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/log10](https://ta-lib.org/functions/log10).
 */
export class Log10Stream {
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
  static of(): Log10Stream {
    return new Log10Stream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link log10} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('LOG10 advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +log10UpdateEvent(this, real);
    }
    const cur_outReal = Math.log10(real);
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
      throw nonFiniteBar('LOG10 peek', 'real');
    }
    const inReal = real;
    let cur_outReal = 0;
    cur_outReal = Math.log10(inReal);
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
  clone(): Log10Stream {
    const c = new Log10Stream();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function log10UpdateEvent(sp: Log10Stream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('LOG10 update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('LOG10 update', 'real');
  }
  log10StepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function log10StepImpl(sp: Log10Stream, inReal: number): void {
  sp.cur_outReal = Math.log10(inReal);
}

function log10OpenImpl(
  sp: Log10Stream,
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
    outReal[((outIdx * outStride) | 0)] = Math.log10(inReal[i]);
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function log10OpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): Log10Stream {
  const sp = Log10Stream.of();
  const retCode = log10OpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('LOG10 openAndFill', inReal.length, startIdx, log10LookbackPositional(core));
  }
  throw streamFailure('LOG10 openAndFill', retCode);
}

/** @internal */
export function log10OpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
): Log10Stream {
  const sp = Log10Stream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = log10OpenImpl(sp, inReal, startIdx + 1 < inReal.length ? inReal.length - 1 : startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  if (retCode === RetCode.SUCCESS) {
    const begIdx = log10LookbackPositional(core);
    sp.outRangeBegIdx = begIdx < startIdx ? startIdx : begIdx;
    sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
    sp.left = sp.nextEvent - (inReal.length - sp.outRangeBegIdx);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('LOG10 open', inReal.length, startIdx, log10LookbackPositional(core));
  }
  throw streamFailure('LOG10 open', retCode);
}

/** @internal */
export function log10OpenPositional(
  inReal: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): Log10Stream {
  requireArgument('LOG10 open', 'real', inReal);
  requireHistory('LOG10 open', 'real', inReal.length);
  return log10OpenInternal(core, float64(inReal), 0);
}

/** @internal */
export function log10OpenAndFillPositional(
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): Log10Stream {
  requireArgument('LOG10 openAndFill', 'real', inReal);
  requireHistory('LOG10 openAndFill', 'real', inReal.length);
  const guardOutLen = openFillCount('LOG10 openAndFill', inReal.length, log10LookbackPositional(core));
  requireOutput('LOG10 openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('LOG10 openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('LOG10 openAndFill', 'outReal', 'real');
  }
  return log10OpenAndFillInternal(core, inRealF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live LOG10 stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link log10} there.
 *
 * @param real - Warm-up history. Input values.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link Log10Options}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `log10Lookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core` or an absent input.
 *
 * @example
 * ```ts
 * import { log10Open } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   0.1 + 9.9 * i / 251.0);
 * const stream = log10Open(series);
 * const peeked = stream.peek(7.129); // a forming bar: commits nothing
 * const updated = stream.update(7.129); // the bar closes
 * ```
 */
export function log10Open(real: ArrayLike<number>, options?: Log10Options): Log10Stream {
  const o = log10OptionsOf('LOG10 open', options);
  const core = coreOf('LOG10 open', o.core);
  return log10OpenPositional(real, core);
}

/**
 * {@link log10Open} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link log10}.
 *
 * @param real - Warm-up history. Input values.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link Log10Options}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link log10} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `log10Lookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input or a buffer too short, of
 *   the wrong type or starting where another buffer or a `Float64Array` input
 *   starts, or, on a history long enough to open, one sharing memory with another
 *   buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { log10OpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   0.1 + 9.9 * i / 251.0);
 * const { stream, begIdx, values } = log10OpenAndFill(series);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function log10OpenAndFill(real: ArrayLike<number>, options?: Log10Options): Log10Result & { stream: Log10Stream } {
  const o = log10OptionsOf('LOG10 openAndFill', options);
  const core = coreOf('LOG10 openAndFill', o.core);
  const capacity = fillCapacity(log10LookbackPositional(core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = log10OpenAndFillPositional(real, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
