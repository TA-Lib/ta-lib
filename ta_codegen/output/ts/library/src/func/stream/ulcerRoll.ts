// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, ulcerRollLookbackPositional, ulcerRollOptionsOf } from '../shared/ulcerRoll.ts';
import type { UlcerRollOptions, UlcerRollResult } from '../shared/ulcerRoll.ts';
import type { ulcerRoll } from '../batch/ulcerRoll.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live ULCER_ROLL stream: one value per closed bar, bit-identical to
 * {@link ulcerRoll} over the same series. Open it with {@link ulcerRollOpen} or
 * {@link ulcerRollOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ulcer_roll](https://ta-lib.org/functions/ulcer_roll).
 */
export class UlcerRollStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  highest: number = 0;
  /** @internal */
  highestAge: number = 0;
  /** @internal */
  sqDrawdown_Idx: number = 0;
  /** @internal */
  maxIdx_sqDrawdown: number = 0;
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cb_sqDrawdown: Float64Array = new Float64Array(1);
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
  static of(): UlcerRollStream {
    return new UlcerRollStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ulcerRoll} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('ULCER_ROLL advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input price series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +ulcerRollUpdateEvent(this, real);
    }
    ulcerRollStepImpl(this, real);
    this.left = left - 1;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input price series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ULCER_ROLL peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let value = 0;
    let tmp = 0;
    let drawdown = 0;
    let square = 0;
    let sumSq = 0;
    let i = 0;
    let j = 0;
    let cur_outReal = 0;
    let highest = sp.highest;
    let highestAge = sp.highestAge;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkIdx0 = 0;
    pkSlot0 = sp.winPos_i;
    pkVal0 = inReal;
    value = inReal;
    if (highestAge >= sp.optInTimePeriod - 1) {
      highest = value;
      highestAge = 0;
      for (i = 0; i < sp.optInTimePeriod; i += 1) {
        pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
        tmp = (pkIdx0 !== pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
        if (tmp > highest) {
          highest = tmp;
          highestAge = i;
        }
      }
    } else if (value >= highest) {
      highest = value;
    } else {
      highestAge += 1;
    }
    /* A zero high is a bar at its high: no drawdown. */
    square = 0.0;
    if (highest !== 0.0) {
      drawdown = 100.0 * (value - highest) / highest;
      square = drawdown * drawdown;
    }
    /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
     * in slot order, makes the last bit of a value depend on startIdx.
     * The slot about to be stored is outside the window, so the sum
     * goes around it and ends on the new square.
     */
    sumSq = 0.0;
    for (j = sp.sqDrawdown_Idx + 1; j < sp.optInTimePeriod; j += 1) {
      sumSq += sp.cb_sqDrawdown[j];
    }
    for (j = 0; j < sp.sqDrawdown_Idx; j += 1) {
      sumSq += sp.cb_sqDrawdown[j];
    }
    sumSq += square;
    cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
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
  clone(): UlcerRollStream {
    const c = new UlcerRollStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.highest = this.highest;
    c.highestAge = this.highestAge;
    c.sqDrawdown_Idx = this.sqDrawdown_Idx;
    c.maxIdx_sqDrawdown = this.maxIdx_sqDrawdown;
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inReal = this.win_i_inReal.slice();
    c.cb_sqDrawdown = this.cb_sqDrawdown.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function ulcerRollUpdateEvent(sp: UlcerRollStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('ULCER_ROLL update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('ULCER_ROLL update', 'real');
  }
  ulcerRollStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function ulcerRollStepImpl(sp: UlcerRollStream, inReal: number): void {
  const winPos_i = sp.winPos_i;
  const win_i_inReal = sp.win_i_inReal;
  win_i_inReal[winPos_i] = inReal;
  const optInTimePeriod = sp.optInTimePeriod;
  if (sp.highestAge >= optInTimePeriod - 1) {
    let highest = inReal;
    let highestAge = 0;
    let i = 0;
    for (i = 0; i < optInTimePeriod; i += 1) {
      const winCap_i = sp.winCap_i;
      const term = winPos_i + winCap_i - i;
      const tmp = win_i_inReal[term >= winCap_i ? term - winCap_i : term];
      if (tmp > highest) {
        highest = tmp;
        highestAge = i;
      }
    }
    sp.highest = highest;
    sp.highestAge = highestAge;
  } else if (inReal >= sp.highest) {
    sp.highest = inReal;
    sp.highestAge = 0;
  } else {
    sp.highestAge = sp.highestAge + 1;
  }
  const highest2 = sp.highest;
  let square = 0.0;
  if (highest2 !== 0.0) {
    const drawdown = 100.0 * (inReal - highest2) / highest2;
    square = drawdown * drawdown;
  }
  const sqDrawdown_Idx = sp.sqDrawdown_Idx;
  let sumSq = 0.0;
  let j = 0;
  for (j = sqDrawdown_Idx + 1; j < optInTimePeriod; j += 1) {
    sumSq += sp.cb_sqDrawdown[j];
  }
  for (j = 0; j < sqDrawdown_Idx; j += 1) {
    sumSq += sp.cb_sqDrawdown[j];
  }
  sp.cur_outReal = Math.sqrt((sumSq + square) / optInTimePeriod);
  sp.cb_sqDrawdown[sqDrawdown_Idx] = square;
  const sqDrawdown_Idx2 = sqDrawdown_Idx + 1;
  sp.sqDrawdown_Idx = sqDrawdown_Idx2;
  if (sqDrawdown_Idx2 > sp.maxIdx_sqDrawdown) {
    sp.sqDrawdown_Idx = 0;
  }
  const winPos_i2 = winPos_i + 1;
  sp.winPos_i = winPos_i2;
  if (winPos_i2 >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function ulcerRollOpenImpl(
  sp: UlcerRollStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let value = 0;
  let highest = 0;
  let tmp = 0;
  let drawdown = 0;
  let square = 0;
  let sumSq = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let today = 0;
  let highestAge = 0;
  let i = 0;
  let j = 0;
  let sqDrawdown!: Float64Array;
  let sqDrawdown_Idx = 0;
  let maxIdx_sqDrawdown = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = ((2 * (optInTimePeriod - 1)) | 0);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sqDrawdown = new Float64Array(optInTimePeriod);
  maxIdx_sqDrawdown = optInTimePeriod - 1;
  sqDrawdown_Idx = 0;
  /* Start on the oldest bar of the first output's window. highestAge counts
   * the bars since the cached high; the value here has the first bar rescan.
   */
  today = startIdx - (optInTimePeriod - 1);
  highestAge = optInTimePeriod - 1;
  highest = 0.0;
  outIdx = 0;
  while (today <= endIdx) {
    value = inReal[today];
    if (highestAge >= optInTimePeriod - 1) {
      highest = value;
      highestAge = 0;
      for (i = 0; i < optInTimePeriod; i += 1) {
        tmp = inReal[today - i];
        if (tmp > highest) {
          highest = tmp;
          highestAge = i;
        }
      }
    } else if (value >= highest) {
      highest = value;
      highestAge = 0;
    } else {
      highestAge += 1;
    }
    /* A zero high is a bar at its high: no drawdown. */
    square = 0.0;
    if (highest !== 0.0) {
      drawdown = 100.0 * (value - highest) / highest;
      square = drawdown * drawdown;
    }
    if (today >= startIdx) {
      /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
       * in slot order, makes the last bit of a value depend on startIdx.
       * The slot about to be stored is outside the window, so the sum
       * goes around it and ends on the new square.
       */
      sumSq = 0.0;
      for (j = sqDrawdown_Idx + 1; j < optInTimePeriod; j += 1) {
        sumSq += sqDrawdown[j];
      }
      for (j = 0; j < sqDrawdown_Idx; j += 1) {
        sumSq += sqDrawdown[j];
      }
      sumSq += square;
      outReal[((outIdx++ * outStride) | 0)] = Math.sqrt(sumSq / optInTimePeriod);
    }
    sqDrawdown[sqDrawdown_Idx] = square;
    sqDrawdown_Idx++;
    if (sqDrawdown_Idx > maxIdx_sqDrawdown) {
      sqDrawdown_Idx = 0;
    }
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inReal = new Float64Array(cap_i);
  capWin_i_inReal.set(inReal.subarray(historyLen - cap_i, historyLen), 0);
  const capCb_sqDrawdown = maxIdx_sqDrawdown + 1;
  if (capCb_sqDrawdown > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.highest = highest;
  sp.highestAge = highestAge;
  sp.sqDrawdown_Idx = sqDrawdown_Idx;
  sp.maxIdx_sqDrawdown = maxIdx_sqDrawdown;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inReal = capWin_i_inReal;
  sp.cb_sqDrawdown = sqDrawdown;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function ulcerRollOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): UlcerRollStream {
  const sp = UlcerRollStream.of();
  const retCode = ulcerRollOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ULCER_ROLL openAndFill', inReal.length, startIdx, ulcerRollLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ulcerRollLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ULCER_ROLL openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ULCER_ROLL openAndFill', retCode);
}

/** @internal */
export function ulcerRollOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): UlcerRollStream {
  const sp = UlcerRollStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = ulcerRollOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ULCER_ROLL open', inReal.length, startIdx, ulcerRollLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ulcerRollLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ULCER_ROLL open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ULCER_ROLL open', retCode);
}

/** @internal */
export function ulcerRollOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): UlcerRollStream {
  optInTimePeriod = requireInt32('ULCER_ROLL open', 'timePeriod', optInTimePeriod);
  requireArgument('ULCER_ROLL open', 'real', inReal);
  requireHistory('ULCER_ROLL open', 'real', inReal.length);
  return ulcerRollOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function ulcerRollOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): UlcerRollStream {
  optInTimePeriod = requireInt32('ULCER_ROLL openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ULCER_ROLL openAndFill', 'real', inReal);
  requireHistory('ULCER_ROLL openAndFill', 'real', inReal.length);
  const guardLookback = ulcerRollLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER_ROLL openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ULCER_ROLL openAndFill', inReal.length, guardLookback);
  requireOutput('ULCER_ROLL openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ULCER_ROLL openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ULCER_ROLL openAndFill', 'outReal', 'real');
  }
  return ulcerRollOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ULCER_ROLL stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link ulcerRoll} there.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UlcerRollOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ulcerRollLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { ulcerRollOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = ulcerRollOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function ulcerRollOpen(real: ArrayLike<number>, options?: UlcerRollOptions): UlcerRollStream {
  const o = ulcerRollOptionsOf('ULCER_ROLL open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER_ROLL open', o.core);
  return ulcerRollOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link ulcerRollOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link ulcerRoll}.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link UlcerRollOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ulcerRoll} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ulcerRollLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { ulcerRollOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = ulcerRollOpenAndFill(series, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function ulcerRollOpenAndFill(real: ArrayLike<number>, options?: UlcerRollOptions): UlcerRollResult & { stream: UlcerRollStream } {
  const o = ulcerRollOptionsOf('ULCER_ROLL openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER_ROLL openAndFill', o.core);
  const capacity = fillCapacity(ulcerRollLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = ulcerRollOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
