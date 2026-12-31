// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, avgdevLookbackPositional, avgdevOptionsOf } from '../shared/avgdev.ts';
import type { AvgdevOptions, AvgdevResult } from '../shared/avgdev.ts';
import type { avgdev } from '../batch/avgdev.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live AVGDEV stream: one value per closed bar, bit-identical to {@link avgdev}
 * over the same series. Open it with {@link avgdevOpen} or
 * {@link avgdevOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/avgdev](https://ta-lib.org/functions/avgdev).
 */
export class AvgdevStream {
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
  static of(): AvgdevStream {
    return new AvgdevStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link avgdev} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('AVGDEV advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: source series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +avgdevUpdateEvent(this, real);
    }
    avgdevStepImpl(this, real);
    this.left = (left - 1) | 0;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: source series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('AVGDEV peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let todaySum = 0;
    let todayMean = 0;
    let todayDev = 0;
    let i = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = sp.winPos_i + sp.winCap_i;
    pkVal0 = inReal;
    todaySum = 0.0;
    for (i = 0; i < sp.optInTimePeriod; i += 1) {
      todaySum += (sp.winPos_i + sp.winCap_i - i !== pkSlot0) ? sp.win_i_inReal[sp.winPos_i + sp.winCap_i - i] : pkVal0;
    }
    todayMean = todaySum / sp.optInTimePeriod;
    todayDev = 0.0;
    for (i = 0; i < sp.optInTimePeriod; i += 1) {
      todayDev += Math.abs(((sp.winPos_i + sp.winCap_i - i !== pkSlot0) ? sp.win_i_inReal[sp.winPos_i + sp.winCap_i - i] : pkVal0) - todayMean);
    }
    cur_outReal = todayDev / sp.optInTimePeriod;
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
  clone(): AvgdevStream {
    const c = new AvgdevStream();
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

function avgdevUpdateEvent(sp: AvgdevStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('AVGDEV update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('AVGDEV update', 'real');
  }
  avgdevStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function avgdevStepImpl(sp: AvgdevStream, inReal: number): void {
  const winPos_i = sp.winPos_i;
  const term = winPos_i + sp.winCap_i;
  const win_i_inReal = sp.win_i_inReal;
  win_i_inReal[term] = inReal;
  let todaySum = 0.0;
  let i = 0;
  for (i = 0; i < sp.optInTimePeriod; i += 1) {
    todaySum += win_i_inReal[term - i];
  }
  const optInTimePeriod = sp.optInTimePeriod;
  const todayMean = todaySum / optInTimePeriod;
  let todayDev = 0.0;
  for (i = 0; i < optInTimePeriod; i += 1) {
    todayDev += Math.abs(win_i_inReal[term - i] - todayMean);
  }
  sp.cur_outReal = todayDev / optInTimePeriod;
  win_i_inReal[winPos_i] = inReal;
  const winPos_i2 = winPos_i + 1;
  sp.winPos_i = winPos_i2;
  if (winPos_i2 >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function avgdevOpenImpl(
  sp: AvgdevStream,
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
  let lookback = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  today = startIdx;
  /* Make sure there is still something to evaluate. */
  if (today > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Process the initial DM and TR */
  outBegIdx.value = today;
  outIdx = 0;
  while (today <= endIdx) {
    let todaySum = 0;
    let todayMean = 0;
    let todayDev = 0;
    let i = 0;
    todaySum = 0.0;
    for (i = 0; i < optInTimePeriod; i += 1) {
      todaySum += inReal[today - i];
    }
    todayMean = todaySum / optInTimePeriod;
    todayDev = 0.0;
    for (i = 0; i < optInTimePeriod; i += 1) {
      todayDev += Math.abs(inReal[today - i] - todayMean);
    }
    outReal[((outIdx * outStride) | 0)] = todayDev / optInTimePeriod;
    outIdx += 1;
    today += 1;
  }
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod;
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
export function avgdevOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): AvgdevStream {
  const sp = AvgdevStream.of();
  const retCode = avgdevOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('AVGDEV openAndFill', inReal.length, startIdx, avgdevLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && avgdevLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('AVGDEV openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('AVGDEV openAndFill', retCode);
}

/** @internal */
export function avgdevOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): AvgdevStream {
  const sp = AvgdevStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = avgdevOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('AVGDEV open', inReal.length, startIdx, avgdevLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && avgdevLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('AVGDEV open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('AVGDEV open', retCode);
}

/** @internal */
export function avgdevOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): AvgdevStream {
  optInTimePeriod = requireInt32('AVGDEV open', 'timePeriod', optInTimePeriod);
  requireArgument('AVGDEV open', 'real', inReal);
  requireHistory('AVGDEV open', 'real', inReal.length);
  return avgdevOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function avgdevOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): AvgdevStream {
  optInTimePeriod = requireInt32('AVGDEV openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('AVGDEV openAndFill', 'real', inReal);
  requireHistory('AVGDEV openAndFill', 'real', inReal.length);
  const guardLookback = avgdevLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AVGDEV openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('AVGDEV openAndFill', inReal.length, guardLookback);
  requireOutput('AVGDEV openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('AVGDEV openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('AVGDEV openAndFill', 'outReal', 'real');
  }
  return avgdevOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live AVGDEV stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link avgdev} there.
 *
 * @param real - Warm-up history. source series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AvgdevOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `avgdevLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { avgdevOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = avgdevOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function avgdevOpen(real: ArrayLike<number>, options?: AvgdevOptions): AvgdevStream {
  const o = avgdevOptionsOf('AVGDEV open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AVGDEV open', o.core);
  return avgdevOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link avgdevOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link avgdev}.
 *
 * @param real - Warm-up history. source series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AvgdevOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link avgdev} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `avgdevLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { avgdevOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = avgdevOpenAndFill(series, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function avgdevOpenAndFill(real: ArrayLike<number>, options?: AvgdevOptions): AvgdevResult & { stream: AvgdevStream } {
  const o = avgdevOptionsOf('AVGDEV openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AVGDEV openAndFill', o.core);
  const capacity = fillCapacity(avgdevLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = avgdevOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
