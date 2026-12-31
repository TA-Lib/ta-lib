// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, percentrankLookbackPositional, percentrankOptionsOf } from '../shared/percentrank.ts';
import type { PercentrankOptions, PercentrankResult } from '../shared/percentrank.ts';
import type { percentrank } from '../batch/percentrank.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live PERCENTRANK stream: one value per closed bar, bit-identical to
 * {@link percentrank} over the same series. Open it with {@link percentrankOpen}
 * or {@link percentrankOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/percentrank](https://ta-lib.org/functions/percentrank).
 */
export class PercentrankStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inReal: Float64Array = new Float64Array(1);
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
  static of(): PercentrankStream {
    return new PercentrankStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link percentrank} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('PERCENTRANK advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price/value series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +percentrankUpdateEvent(this, real);
    }
    percentrankStepImpl(this, real);
    this.left = (left - 1) | 0;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price/value series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('PERCENTRANK peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let i = 0;
    let count = 0;
    let current = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = sp.winPos_i + sp.winCap_i;
    pkVal0 = inReal;
    current = inReal;
    count = 0;
    for (i = sp.optInTimePeriod; i >= 1; i -= 1) {
      count += +(((sp.winPos_i + sp.winCap_i - i !== pkSlot0) ? sp.win_i_inReal[sp.winPos_i + sp.winCap_i - i] : pkVal0) < current);
    }
    /* Divide, then scale. (count/N)*100 and 100*count/N are different
     * doubles and the reference implementations round the first way.
     */
    cur_outReal = count / sp.optInTimePeriod * 100.0;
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
  clone(): PercentrankStream {
    const c = new PercentrankStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inReal = this.win_i_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function percentrankUpdateEvent(sp: PercentrankStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('PERCENTRANK update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('PERCENTRANK update', 'real');
  }
  percentrankStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function percentrankStepImpl(sp: PercentrankStream, inReal: number): void {
  const winPos_i = sp.winPos_i;
  const win_i_inReal = sp.win_i_inReal;
  const term = winPos_i + sp.winCap_i;
  win_i_inReal[term] = inReal;
  let count = 0;
  let i = 0;
  for (i = sp.optInTimePeriod; i >= 1; i -= 1) {
    count += +(win_i_inReal[term - i] < inReal);
  }
  sp.cur_outReal = count / sp.optInTimePeriod * 100.0;
  win_i_inReal[winPos_i] = inReal;
  const winPos_i2 = winPos_i + 1;
  sp.winPos_i = winPos_i2;
  if (winPos_i2 >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function percentrankOpenImpl(
  sp: PercentrankStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let count = 0;
  let current = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 100;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = percentrankLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outIdx = 0;
  today = startIdx;
  while (today <= endIdx) {
    current = inReal[today];
    count = 0;
    for (i = optInTimePeriod; i >= 1; i -= 1) {
      count += +(inReal[today - i] < current);
    }
    /* Divide, then scale. (count/N)*100 and 100*count/N are different
     * doubles and the reference implementations round the first way.
     */
    outReal[((outIdx * outStride) | 0)] = count / optInTimePeriod * 100.0;
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod + 1;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inReal = new Float64Array(2 * cap_i);
  capWin_i_inReal.set(inReal.subarray(historyLen - cap_i, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inReal = capWin_i_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function percentrankOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): PercentrankStream {
  const sp = PercentrankStream.of();
  const retCode = percentrankOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PERCENTRANK openAndFill', inReal.length, startIdx, percentrankLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && percentrankLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('PERCENTRANK openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('PERCENTRANK openAndFill', retCode);
}

/** @internal */
export function percentrankOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): PercentrankStream {
  const sp = PercentrankStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = percentrankOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PERCENTRANK open', inReal.length, startIdx, percentrankLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && percentrankLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('PERCENTRANK open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('PERCENTRANK open', retCode);
}

/** @internal */
export function percentrankOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): PercentrankStream {
  optInTimePeriod = requireInt32('PERCENTRANK open', 'timePeriod', optInTimePeriod);
  requireArgument('PERCENTRANK open', 'real', inReal);
  requireHistory('PERCENTRANK open', 'real', inReal.length);
  return percentrankOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function percentrankOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): PercentrankStream {
  optInTimePeriod = requireInt32('PERCENTRANK openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('PERCENTRANK openAndFill', 'real', inReal);
  requireHistory('PERCENTRANK openAndFill', 'real', inReal.length);
  const guardLookback = percentrankLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('PERCENTRANK openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('PERCENTRANK openAndFill', inReal.length, guardLookback);
  requireOutput('PERCENTRANK openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('PERCENTRANK openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('PERCENTRANK openAndFill', 'outReal', 'real');
  }
  return percentrankOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live PERCENTRANK stream over the warm-up history: `value()` starts at
 * the last history bar, bit-identical to {@link percentrank} there.
 *
 * @param real - Warm-up history. Source price/value series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link PercentrankOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `percentrankLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { percentrankOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = percentrankOpen(series, { timePeriod: 100 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function percentrankOpen(real: ArrayLike<number>, options?: PercentrankOptions): PercentrankStream {
  const o = percentrankOptionsOf('PERCENTRANK open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('PERCENTRANK open', o.core);
  return percentrankOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link percentrankOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link percentrank}.
 *
 * @param real - Warm-up history. Source price/value series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link PercentrankOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link percentrank} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `percentrankLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { percentrankOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = percentrankOpenAndFill(series, {
 *   timePeriod: 100,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function percentrankOpenAndFill(real: ArrayLike<number>, options?: PercentrankOptions): PercentrankResult & { stream: PercentrankStream } {
  const o = percentrankOptionsOf('PERCENTRANK openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('PERCENTRANK openAndFill', o.core);
  const capacity = fillCapacity(percentrankLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = percentrankOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
