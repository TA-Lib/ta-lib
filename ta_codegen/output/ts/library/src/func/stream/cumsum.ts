// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { cumsumLookbackPositional, cumsumOptionsOf } from '../shared/cumsum.ts';
import type { CumsumOptions, CumsumResult } from '../shared/cumsum.ts';
import type { cumsum } from '../batch/cumsum.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live CUMSUM stream: one value per closed bar, bit-identical to {@link cumsum}
 * over the same series. Open it with {@link cumsumOpen} or
 * {@link cumsumOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cumsum](https://ta-lib.org/functions/cumsum).
 */
export class CumsumStream {
  /** @internal */
  total: number = 0;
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
  static of(): CumsumStream {
    return new CumsumStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link cumsum} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('CUMSUM advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source series (canonically a per-bar net
   *   figure, e.g. advances − declines)
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +cumsumUpdateEvent(this, real);
    }
    const total = this.total + real;
    this.total = total;
    this.cur_outReal = total;
    this.left = (left - 1) | 0;
    return total;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source series (canonically a per-bar net
   *   figure, e.g. advances − declines)
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('CUMSUM peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let cur_outReal = 0;
    let total = sp.total;
    total += inReal;
    cur_outReal = total;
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
  clone(): CumsumStream {
    const c = new CumsumStream();
    c.total = this.total;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function cumsumUpdateEvent(sp: CumsumStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('CUMSUM update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('CUMSUM update', 'real');
  }
  cumsumStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function cumsumStepImpl(sp: CumsumStream, inReal: number): void {
  const total = sp.total + inReal;
  sp.total = total;
  sp.cur_outReal = total;
}

function cumsumOpenImpl(
  sp: CumsumStream,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let total = 0;
  let i = 0;
  let outIdx = 0;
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
  /* Running total from the ANCHOR bar forward: the accumulator re-seeds at
   * startIdx, exactly as every shipped path-dependent accumulator does
   * (ad.c anchors at startIdx with ad = 0.0, obv.c seeds at
   * inVolume[startIdx]) -- TA_CUMSUM(3, 7, x)[0] is x[3], NOT sum(x[0..3]).
   * "From bar 0" could only mean "from the start of whatever buffer the
   * caller passed", under which a composed call handed inReal + off silently
   * changes answer; the path_dependent flag exists to declare this class
   * (issue #372). Left-to-right, one double, no compensation -- ad.c's own
   * plain += convention, and what both external oracles compute bit-exactly.
   *
   * Two statements, not outReal[outIdx] = (total += ...): a value-producing
   * compound assignment appears in zero input files, and Rust has no
   * assignment expression, so the one-liner cannot lower to a required
   * backend.
   */
  total = 0.0;
  for (i = startIdx, outIdx = 0; i <= endIdx; i += 1, outIdx += 1) {
    total += inReal[i];
    outReal[((outIdx * outStride) | 0)] = total;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.total = total;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function cumsumOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): CumsumStream {
  const sp = CumsumStream.of();
  const retCode = cumsumOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CUMSUM openAndFill', inReal.length, startIdx, cumsumLookbackPositional(core));
  }
  throw streamFailure('CUMSUM openAndFill', retCode);
}

/** @internal */
export function cumsumOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
): CumsumStream {
  const sp = CumsumStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = cumsumOpenImpl(sp, inReal, startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CUMSUM open', inReal.length, startIdx, cumsumLookbackPositional(core));
  }
  throw streamFailure('CUMSUM open', retCode);
}

/** @internal */
export function cumsumOpenPositional(
  inReal: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): CumsumStream {
  requireArgument('CUMSUM open', 'real', inReal);
  requireHistory('CUMSUM open', 'real', inReal.length);
  return cumsumOpenInternal(core, float64(inReal), 0);
}

/** @internal */
export function cumsumOpenAndFillPositional(
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): CumsumStream {
  requireArgument('CUMSUM openAndFill', 'real', inReal);
  requireHistory('CUMSUM openAndFill', 'real', inReal.length);
  const guardOutLen = openFillCount('CUMSUM openAndFill', inReal.length, cumsumLookbackPositional(core));
  requireOutput('CUMSUM openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('CUMSUM openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('CUMSUM openAndFill', 'outReal', 'real');
  }
  return cumsumOpenAndFillInternal(core, inRealF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live CUMSUM stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link cumsum} there.
 *
 * @param real - Warm-up history. Source series (canonically a per-bar net figure,
 *   e.g. advances − declines)
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CumsumOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cumsumLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core` or an absent input.
 *
 * @example
 * ```ts
 * import { cumsumOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = cumsumOpen(series);
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function cumsumOpen(real: ArrayLike<number>, options?: CumsumOptions): CumsumStream {
  const o = cumsumOptionsOf('CUMSUM open', options);
  const core = coreOf('CUMSUM open', o.core);
  return cumsumOpenPositional(real, core);
}

/**
 * {@link cumsumOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link cumsum}.
 *
 * @param real - Warm-up history. Source series (canonically a per-bar net figure,
 *   e.g. advances − declines)
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link CumsumOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link cumsum} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cumsumLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input or a buffer too short, of
 *   the wrong type or starting where another buffer or a `Float64Array` input
 *   starts, or, on a history long enough to open, one sharing memory with another
 *   buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { cumsumOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = cumsumOpenAndFill(series);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function cumsumOpenAndFill(real: ArrayLike<number>, options?: CumsumOptions): CumsumResult & { stream: CumsumStream } {
  const o = cumsumOptionsOf('CUMSUM openAndFill', options);
  const core = coreOf('CUMSUM openAndFill', o.core);
  const capacity = fillCapacity(cumsumLookbackPositional(core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = cumsumOpenAndFillPositional(real, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
