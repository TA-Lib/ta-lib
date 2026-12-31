// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, minindexLookbackPositional, minindexOptionsOf } from '../shared/minindex.ts';
import type { MinindexOptions, MinindexResult } from '../shared/minindex.ts';
import type { minindex } from '../batch/minindex.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MININDEX stream: one value per closed bar, bit-identical to
 * {@link minindex} over the same series. Open it with {@link minindexOpen} or
 * {@link minindexOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/minindex](https://ta-lib.org/functions/minindex).
 */
export class MinindexStream {
  /** @internal */
  lowest: number = 0;
  /** @internal */
  trailingIdx: number = 0;
  /** @internal */
  lowestIdx: number = 0;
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
  static of(): MinindexStream {
    return new MinindexStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link minindex} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('MININDEX advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Series to scan for its minimum.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +minindexUpdateEvent(this, real);
    }
    minindexStepImpl(this, real);
    this.left = left - 1;
    return this.cur_outInteger;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Series to scan for its minimum.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MININDEX peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let tmp = 0;
    let cur_outInteger = 0;
    let i = 0;
    let lowest = sp.lowest;
    let lowestIdx = sp.lowestIdx;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = sp.today & sp.xMask;
    pkVal0 = inReal;
    tmp = inReal;
    if (lowestIdx < sp.trailingIdx) {
      lowestIdx = sp.trailingIdx;
      lowest = ((lowestIdx & sp.xMask) !== pkSlot0) ? sp.x_inReal[lowestIdx & sp.xMask] : pkVal0;
      i = lowestIdx;
      while (++i < sp.today) {
        tmp = sp.x_inReal[i & sp.xMask];
        if (tmp <= lowest) {
          lowestIdx = i;
          lowest = tmp;
        }
      }
      if (i <= sp.today) {
        tmp = pkVal0;
        if (tmp <= lowest) {
          lowestIdx = i;
        }
      }
    } else if (tmp <= lowest) {
      lowestIdx = sp.today;
    }
    cur_outInteger = lowestIdx;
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
  clone(): MinindexStream {
    const c = new MinindexStream();
    c.lowest = this.lowest;
    c.trailingIdx = this.trailingIdx;
    c.lowestIdx = this.lowestIdx;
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

function minindexUpdateEvent(sp: MinindexStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MININDEX update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('MININDEX update', 'real');
  }
  minindexStepImpl(sp, real);
  sp.left--;
  return sp.cur_outInteger;
}

function minindexStepImpl(sp: MinindexStream, inReal: number): void {
  const x_inReal = sp.x_inReal;
  const today = sp.today;
  const xMask = sp.xMask;
  x_inReal[today & xMask] = inReal;
  const trailingIdx = sp.trailingIdx;
  if (sp.lowestIdx < trailingIdx) {
    const lowest_ = x_inReal[trailingIdx & xMask];
    let i = trailingIdx;
    let lowest = lowest_;
    let lowestIdx = trailingIdx;
    while (++i <= today) {
      const tmp = x_inReal[i & xMask];
      if (tmp <= lowest) {
        lowestIdx = i;
        lowest = tmp;
      }
    }
    sp.lowest = lowest;
    sp.lowestIdx = lowestIdx;
  } else if (inReal <= sp.lowest) {
    sp.lowestIdx = today;
    sp.lowest = inReal;
  }
  sp.cur_outInteger = sp.lowestIdx;
  sp.trailingIdx = trailingIdx + 1;
  sp.today = today + 1;
}

function minindexOpenImpl(
  sp: MinindexStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
  outStride: number,
): RetCode {
  let lowest = 0;
  let tmp = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let trailingIdx = 0;
  let lowestIdx = 0;
  let today = 0;
  let i = 0;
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
  lowestIdx = -1;
  lowest = 0.0;
  while (today <= endIdx) {
    tmp = inReal[today];
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      lowest = inReal[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmp = inReal[i];
        if (tmp <= lowest) {
          lowestIdx = i;
          lowest = tmp;
        }
      }
    } else if (tmp <= lowest) {
      lowestIdx = today;
      lowest = tmp;
    }
    outInteger[((outIdx++ * outStride) | 0)] = lowestIdx;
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
  sp.lowest = lowest;
  sp.trailingIdx = trailingIdx;
  sp.lowestIdx = lowestIdx;
  sp.today = today;
  sp.xMask = physX - 1;
  sp.x_inReal = capX_inReal;
  sp.cur_outInteger = outInteger[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function minindexOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): MinindexStream {
  const sp = MinindexStream.of();
  const retCode = minindexOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outInteger, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MININDEX openAndFill', inReal.length, startIdx, minindexLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minindexLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MININDEX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MININDEX openAndFill', retCode);
}

/** @internal */
export function minindexOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): MinindexStream {
  const sp = MinindexStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outInteger = new Int32Array(1);
  const retCode = minindexOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outInteger, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MININDEX open', inReal.length, startIdx, minindexLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minindexLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MININDEX open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MININDEX open', retCode);
}

/** @internal */
export function minindexOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): MinindexStream {
  optInTimePeriod = requireInt32('MININDEX open', 'timePeriod', optInTimePeriod);
  requireArgument('MININDEX open', 'real', inReal);
  requireHistory('MININDEX open', 'real', inReal.length);
  return minindexOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function minindexOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): MinindexStream {
  optInTimePeriod = requireInt32('MININDEX openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('MININDEX openAndFill', 'real', inReal);
  requireHistory('MININDEX openAndFill', 'real', inReal.length);
  const guardLookback = minindexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MININDEX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('MININDEX openAndFill', inReal.length, guardLookback);
  requireOutput('MININDEX openAndFill', 'outInteger', outInteger, guardOutLen, Int32Array);
  const inRealF64 = float64(inReal);
  if (outInteger.buffer === inRealF64.buffer && outInteger.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MININDEX openAndFill', 'outInteger', 'real');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inRealF64)) {
    throw sharedMemory('MININDEX openAndFill', 'outInteger', 'real');
  }
  return minindexOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outInteger);
}

/**
 * Opens a live MININDEX stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link minindex} there.
 *
 * @param real - Warm-up history. Series to scan for its minimum.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MinindexOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minindexLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { minindexOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = minindexOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function minindexOpen(real: ArrayLike<number>, options?: MinindexOptions): MinindexStream {
  const o = minindexOptionsOf('MININDEX open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MININDEX open', o.core);
  return minindexOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link minindexOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link minindex}.
 *
 * @param real - Warm-up history. Series to scan for its minimum.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MinindexOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link minindex} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minindexLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { minindexOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = minindexOpenAndFill(series, {
 *   timePeriod: 30,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function minindexOpenAndFill(real: ArrayLike<number>, options?: MinindexOptions): MinindexResult & { stream: MinindexStream } {
  const o = minindexOptionsOf('MININDEX openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MININDEX openAndFill', o.core);
  const capacity = fillCapacity(minindexLookbackPositional(optInTimePeriod, core), real);
  const outInteger = o.outInteger === undefined ? new Int32Array(capacity) : o.outInteger;
  const stream = minindexOpenAndFillPositional(real, optInTimePeriod, outInteger, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outInteger.length ? outInteger : outInteger.subarray(0, range.count) };
}
