// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, maxindexLookbackPositional, maxindexOptionsOf } from '../shared/maxindex.ts';
import type { MaxindexOptions, MaxindexResult } from '../shared/maxindex.ts';
import type { maxindex } from '../batch/maxindex.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MAXINDEX stream: one value per closed bar, bit-identical to
 * {@link maxindex} over the same series. Open it with {@link maxindexOpen} or
 * {@link maxindexOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/maxindex](https://ta-lib.org/functions/maxindex).
 */
export class MaxindexStream {
  /** @internal */
  highest: number = 0;
  /** @internal */
  trailingIdx: number = 0;
  /** @internal */
  highestIdx: number = 0;
  /** @internal */
  today: number = 0;
  /** @internal */
  xMask: number = 0;
  /** @internal */
  x_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outInteger: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): MaxindexStream {
    return new MaxindexStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link maxindex} reports them over the same bars. Each accepted `update` and
   * each `advance` adds one to `count`.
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
      throw streamFailure('MAXINDEX advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input series to scan.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +maxindexUpdateEvent(this, real);
    }
    maxindexStepImpl(this, real);
    this.left = left - 1;
    return this.cur_outInteger;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input series to scan.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MAXINDEX peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let tmp = 0;
    let cur_outInteger = 0;
    let highest = sp.highest;
    let highestIdx = sp.highestIdx;
    let i = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = sp.today & sp.xMask;
    pkVal0 = inReal;
    tmp = inReal;
    if (highestIdx < sp.trailingIdx) {
      highestIdx = sp.trailingIdx;
      highest = ((highestIdx & sp.xMask) !== pkSlot0) ? sp.x_inReal[highestIdx & sp.xMask] : pkVal0;
      i = highestIdx;
      while (++i < sp.today) {
        tmp = sp.x_inReal[i & sp.xMask];
        if (tmp >= highest) {
          highestIdx = i;
          highest = tmp;
        }
      }
      if (i <= sp.today) {
        tmp = pkVal0;
        if (tmp >= highest) {
          highestIdx = i;
        }
      }
    } else if (tmp >= highest) {
      highestIdx = sp.today;
    }
    cur_outInteger = highestIdx;
    return cur_outInteger;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outInteger;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): MaxindexStream {
    const c = new MaxindexStream();
    c.highest = this.highest;
    c.trailingIdx = this.trailingIdx;
    c.highestIdx = this.highestIdx;
    c.today = this.today;
    c.xMask = this.xMask;
    c.x_inReal = this.x_inReal.slice();
    c.cur_outInteger = this.cur_outInteger;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function maxindexUpdateEvent(sp: MaxindexStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MAXINDEX update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('MAXINDEX update', 'real');
  }
  maxindexStepImpl(sp, real);
  sp.left--;
  return sp.cur_outInteger;
}

function maxindexStepImpl(sp: MaxindexStream, inReal: number): void {
  const x_inReal = sp.x_inReal;
  const today = sp.today;
  const xMask = sp.xMask;
  x_inReal[today & xMask] = inReal;
  const trailingIdx = sp.trailingIdx;
  if (sp.highestIdx < trailingIdx) {
    const highest_ = x_inReal[trailingIdx & xMask];
    let highest = highest_;
    let highestIdx = trailingIdx;
    let i = trailingIdx;
    while (++i <= today) {
      const tmp = x_inReal[i & xMask];
      if (tmp >= highest) {
        highestIdx = i;
        highest = tmp;
      }
    }
    sp.highest = highest;
    sp.highestIdx = highestIdx;
  } else if (inReal >= sp.highest) {
    sp.highestIdx = today;
    sp.highest = inReal;
  }
  sp.cur_outInteger = sp.highestIdx;
  sp.trailingIdx = trailingIdx + 1;
  sp.today = today + 1;
}

function maxindexOpenImpl(
  sp: MaxindexStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
  outStride: number,
): RetCode {
  let highest = 0;
  let tmp = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let trailingIdx = 0;
  let today = 0;
  let i = 0;
  let highestIdx = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Identify the minimum number of price bar needed
   * to identify at least one output over the specified
   * period.
   */
  nbInitialElementNeeded = optInTimePeriod - 1;
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Proceed with the calculation for the requested range.
   * (The integer output can never share the real input's buffer —
   * different element type; issue #130.)
   */
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - nbInitialElementNeeded;
  highestIdx = -1;
  highest = 0.0;
  while (today <= endIdx) {
    tmp = inReal[today];
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      highest = inReal[highestIdx];
      i = highestIdx;
      while (++i <= today) {
        tmp = inReal[i];
        if (tmp >= highest) {
          highestIdx = i;
          highest = tmp;
        }
      }
    } else if (tmp >= highest) {
      highestIdx = today;
      highest = tmp;
    }
    outInteger[((outIdx++ * outStride) | 0)] = highestIdx;
    trailingIdx += 1;
    today += 1;
  }
  /* Keep the outBegIdx relative to the
   * caller input before returning.
   */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const capX = today - trailingIdx + 1;
  if (capX < 1 || capX > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  let physX = 1;
  while (physX < capX) {
    physX <<= 1;
  }
  const capX_inReal = new Float64Array(physX);
  for (let fillJ = historyLen - capX; fillJ < historyLen; fillJ++) {
    capX_inReal[fillJ & (physX - 1)] = inReal[fillJ];
  }
  sp.highest = highest;
  sp.trailingIdx = trailingIdx;
  sp.highestIdx = highestIdx;
  sp.today = today;
  sp.xMask = physX - 1;
  sp.x_inReal = capX_inReal;
  sp.cur_outInteger = outInteger[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function maxindexOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): MaxindexStream {
  const sp = MaxindexStream.of();
  const retCode = maxindexOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outInteger, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAXINDEX openAndFill', inReal.length, startIdx, maxindexLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && maxindexLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MAXINDEX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MAXINDEX openAndFill', retCode);
}

/** @internal */
export function maxindexOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): MaxindexStream {
  const sp = MaxindexStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outInteger = new Int32Array(1);
  const retCode = maxindexOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outInteger, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAXINDEX open', inReal.length, startIdx, maxindexLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && maxindexLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MAXINDEX open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MAXINDEX open', retCode);
}

/** @internal */
export function maxindexOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): MaxindexStream {
  optInTimePeriod = requireInt32('MAXINDEX open', 'timePeriod', optInTimePeriod);
  requireArgument('MAXINDEX open', 'real', inReal);
  requireHistory('MAXINDEX open', 'real', inReal.length);
  return maxindexOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function maxindexOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): MaxindexStream {
  optInTimePeriod = requireInt32('MAXINDEX openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('MAXINDEX openAndFill', 'real', inReal);
  requireHistory('MAXINDEX openAndFill', 'real', inReal.length);
  const guardLookback = maxindexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAXINDEX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('MAXINDEX openAndFill', inReal.length, guardLookback);
  requireOutput('MAXINDEX openAndFill', 'outInteger', outInteger, guardOutLen, Int32Array);
  const inRealF64 = float64(inReal);
  if (outInteger.buffer === inRealF64.buffer && outInteger.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MAXINDEX openAndFill', 'outInteger', 'real');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inRealF64)) {
    throw sharedMemory('MAXINDEX openAndFill', 'outInteger', 'real');
  }
  return maxindexOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outInteger);
}

/**
 * Opens a live MAXINDEX stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link maxindex} there.
 *
 * @param real - Warm-up history. Input series to scan.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaxindexOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maxindexLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { maxindexOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = maxindexOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function maxindexOpen(real: ArrayLike<number>, options?: MaxindexOptions): MaxindexStream {
  const o = maxindexOptionsOf('MAXINDEX open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MAXINDEX open', o.core);
  return maxindexOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link maxindexOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link maxindex}.
 *
 * @param real - Warm-up history. Input series to scan.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MaxindexOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link maxindex} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maxindexLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { maxindexOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = maxindexOpenAndFill(series, {
 *   timePeriod: 30,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function maxindexOpenAndFill(real: ArrayLike<number>, options?: MaxindexOptions): MaxindexResult & { stream: MaxindexStream } {
  const o = maxindexOptionsOf('MAXINDEX openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MAXINDEX openAndFill', o.core);
  const capacity = fillCapacity(maxindexLookbackPositional(optInTimePeriod, core), real);
  const outInteger = o.outInteger === undefined ? new Int32Array(capacity) : o.outInteger;
  const stream = maxindexOpenAndFillPositional(real, optInTimePeriod, outInteger, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outInteger.length ? outInteger : outInteger.subarray(0, range.count) };
}
