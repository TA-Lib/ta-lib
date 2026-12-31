// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, maxddLookbackPositional, maxddOptionsOf } from '../shared/maxdd.ts';
import type { MaxddOptions, MaxddResult } from '../shared/maxdd.ts';
import type { maxdd } from '../batch/maxdd.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MAXDD stream: one value per closed bar, bit-identical to {@link maxdd}
 * over the same series. Open it with {@link maxddOpen} or
 * {@link maxddOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/maxdd](https://ta-lib.org/functions/maxdd).
 */
export class MaxddStream {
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
  static of(): MaxddStream {
    return new MaxddStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link maxdd} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MAXDD advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input price or equity series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +maxddUpdateEvent(this, real);
    }
    maxddStepImpl(this, real);
    this.left = (left - 1) | 0;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input price or equity series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MAXDD peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let peak = 0;
    let trough = 0;
    let value = 0;
    let drawdown = 0;
    let maxDrawdown = 0;
    let i = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = sp.winPos_i + sp.winCap_i;
    pkVal0 = inReal;
    peak = 0.0;
    trough = 0.0;
    maxDrawdown = 0.0;
    for (i = sp.optInTimePeriod; i-- !== 0; ) {
      value = (sp.winPos_i + sp.winCap_i - i !== pkSlot0) ? sp.win_i_inReal[sp.winPos_i + sp.winCap_i - i] : pkVal0;
      if (i === sp.optInTimePeriod - 1 || value > peak) {
        if (peak > 0.0) {
          drawdown = (peak - trough) / peak;
          if (drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        }
        peak = value;
        trough = value;
      } else if (value < trough) {
        trough = value;
      }
    }
    if (peak > 0.0) {
      drawdown = (peak - trough) / peak;
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
      }
    }
    cur_outReal = 100.0 * maxDrawdown;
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
  clone(): MaxddStream {
    const c = new MaxddStream();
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

function maxddUpdateEvent(sp: MaxddStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MAXDD update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('MAXDD update', 'real');
  }
  maxddStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function maxddStepImpl(sp: MaxddStream, inReal: number): void {
  const winPos_i = sp.winPos_i;
  const win_i_inReal = sp.win_i_inReal;
  const term = winPos_i + sp.winCap_i;
  win_i_inReal[term] = inReal;
  const optInTimePeriod = sp.optInTimePeriod;
  let peak = 0.0;
  let trough = 0.0;
  let maxDrawdown = 0.0;
  let drawdown = 0;
  let i = 0;
  for (i = optInTimePeriod; i-- !== 0; ) {
    const value = win_i_inReal[term - i];
    if (i === optInTimePeriod - 1 || value > peak) {
      if (peak > 0.0) {
        drawdown = (peak - trough) / peak;
        if (drawdown > maxDrawdown) {
          maxDrawdown = drawdown;
        }
      }
      peak = value;
      trough = value;
    } else if (value < trough) {
      trough = value;
    }
  }
  if (peak > 0.0) {
    drawdown = (peak - trough) / peak;
    if (drawdown > maxDrawdown) {
      maxDrawdown = drawdown;
    }
  }
  sp.cur_outReal = 100.0 * maxDrawdown;
  win_i_inReal[winPos_i] = inReal;
  const winPos_i2 = winPos_i + 1;
  sp.winPos_i = winPos_i2;
  if (winPos_i2 >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function maxddOpenImpl(
  sp: MaxddStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let lookback = 0;
  let today = 0;
  let outIdx = 0;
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
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = startIdx;
  outIdx = 0;
  today = startIdx;
  /* Each window is scanned afresh, oldest bar first, so a value does not
   * depend on startIdx. For a fixed positive peak the rounded drawdown
   * only grows as the value falls, so the lowest value of each peak's run
   * gives the run's largest drawdown, bit for bit. A peak <= 0 gives no
   * drawdown above the 0 every window starts from.
   */
  while (today <= endIdx) {
    let peak = 0;
    let trough = 0;
    let value = 0;
    let drawdown = 0;
    let maxDrawdown = 0;
    let i = 0;
    peak = 0.0;
    trough = 0.0;
    maxDrawdown = 0.0;
    for (i = optInTimePeriod; i-- !== 0; ) {
      value = inReal[today - i];
      if (i === optInTimePeriod - 1 || value > peak) {
        if (peak > 0.0) {
          drawdown = (peak - trough) / peak;
          if (drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        }
        peak = value;
        trough = value;
      } else if (value < trough) {
        trough = value;
      }
    }
    if (peak > 0.0) {
      drawdown = (peak - trough) / peak;
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
      }
    }
    outReal[((outIdx++ * outStride) | 0)] = 100.0 * maxDrawdown;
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
export function maxddOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): MaxddStream {
  const sp = MaxddStream.of();
  const retCode = maxddOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAXDD openAndFill', inReal.length, startIdx, maxddLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && maxddLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MAXDD openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MAXDD openAndFill', retCode);
}

/** @internal */
export function maxddOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): MaxddStream {
  const sp = MaxddStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = maxddOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAXDD open', inReal.length, startIdx, maxddLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && maxddLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MAXDD open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MAXDD open', retCode);
}

/** @internal */
export function maxddOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): MaxddStream {
  optInTimePeriod = requireInt32('MAXDD open', 'timePeriod', optInTimePeriod);
  requireArgument('MAXDD open', 'real', inReal);
  requireHistory('MAXDD open', 'real', inReal.length);
  return maxddOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function maxddOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MaxddStream {
  optInTimePeriod = requireInt32('MAXDD openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('MAXDD openAndFill', 'real', inReal);
  requireHistory('MAXDD openAndFill', 'real', inReal.length);
  const guardLookback = maxddLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAXDD openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('MAXDD openAndFill', inReal.length, guardLookback);
  requireOutput('MAXDD openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MAXDD openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('MAXDD openAndFill', 'outReal', 'real');
  }
  return maxddOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live MAXDD stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link maxdd} there.
 *
 * @param real - Warm-up history. Input price or equity series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaxddOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maxddLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { maxddOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = maxddOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function maxddOpen(real: ArrayLike<number>, options?: MaxddOptions): MaxddStream {
  const o = maxddOptionsOf('MAXDD open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MAXDD open', o.core);
  return maxddOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link maxddOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link maxdd}.
 *
 * @param real - Warm-up history. Input price or equity series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MaxddOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link maxdd} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maxddLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { maxddOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = maxddOpenAndFill(series, { timePeriod: 14 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function maxddOpenAndFill(real: ArrayLike<number>, options?: MaxddOptions): MaxddResult & { stream: MaxddStream } {
  const o = maxddOptionsOf('MAXDD openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MAXDD openAndFill', o.core);
  const capacity = fillCapacity(maxddLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = maxddOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
