// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { MaStream, maOpenAndFillInternal, maStepTarget } from '../stream/ma.ts';
import { PARAM_RANGES, disparityLookbackPositional, disparityOptionsOf } from '../shared/disparity.ts';
import type { DisparityOptions, DisparityResult } from '../shared/disparity.ts';
import type { disparity } from '../batch/disparity.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live DISPARITY stream: one value per closed bar, bit-identical to
 * {@link disparity} over the same series. Open it with {@link disparityOpen} or
 * {@link disparityOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/disparity](https://ta-lib.org/functions/disparity).
 */
export class DisparityStream {
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  lookback: number = 0;
  /** @internal */
  windowed: number = 0;
  /** @internal */
  zeroRun: number = 0;
  /** @internal */
  sub0!: MaStream;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): DisparityStream {
    return new DisparityStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link disparity} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('DISPARITY advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input data series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +disparityUpdateEvent(this, real);
    }
    const cur_tempBuffer = this.sub0.step(real);
    const lookback = this.lookback;
    let zeroRun = Math.abs(real) <= 0.0 ? this.zeroRun + 1 : 0;
    let cur_outReal = 0;
    if (this.windowed !== 0 && zeroRun > lookback) {
      zeroRun = lookback;
    } else if (cur_tempBuffer !== 0.0) {
      cur_outReal = (real - cur_tempBuffer) / cur_tempBuffer * 100.0;
    }
    this.zeroRun = zeroRun;
    this.cur_outReal = cur_outReal;
    this.left = (left - 1) | 0;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input data series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('DISPARITY peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let average = 0;
    let x = 0;
    let cur_tempBuffer = 0;
    let cur_outReal = 0;
    cur_tempBuffer = sp.sub0.peek(inReal);
    let lookback = sp.lookback;
    let windowed = sp.windowed;
    let zeroRun = sp.zeroRun;
    cur_outReal = cur_tempBuffer;
    x = inReal;
    average = cur_outReal;
    zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
    if (windowed !== 0 && zeroRun > lookback) {
      zeroRun = lookback;
      cur_outReal = 0.0;
    } else if (average !== 0.0) {
      cur_outReal = (x - average) / average * 100.0;
    } else {
      cur_outReal = 0.0;
    }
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
  clone(): DisparityStream {
    const c = new DisparityStream();
    c.cur_outReal = this.cur_outReal;
    c.lookback = this.lookback;
    c.windowed = this.windowed;
    c.zeroRun = this.zeroRun;
    c.sub0 = this.sub0.clone();
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function disparityUpdateEvent(sp: DisparityStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('DISPARITY update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('DISPARITY update', 'real');
  }
  disparityStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function disparityStepImpl(sp: DisparityStream, inReal: number): void {
  const cur_tempBuffer = sp.sub0.step(inReal);
  const lookback = sp.lookback;
  let zeroRun = Math.abs(inReal) <= 0.0 ? sp.zeroRun + 1 : 0;
  let cur_outReal = 0;
  if (sp.windowed !== 0 && zeroRun > lookback) {
    zeroRun = lookback;
  } else if (cur_tempBuffer !== 0.0) {
    cur_outReal = (inReal - cur_tempBuffer) / cur_tempBuffer * 100.0;
  }
  sp.zeroRun = zeroRun;
  sp.cur_outReal = cur_outReal;
}

function disparityOpenImpl(
  sp: DisparityStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let tempBuffer!: Float64Array;
  let x = 0;
  let average = 0;
  let lookback = 0;
  let windowed = 0;
  let zeroRun = 0;
  let beg = 0;
  let nb = 0;
  let i = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outReal = outStride === 1 ? outReal : new Float64Array(historyLen);
  if (maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* In place, an average written to outReal would overwrite input the map
   * still reads; only then does it go to scratch.
   */
  tempBuffer = sc_outReal;
  const sub0 = maOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, (optInMAType as MAType), outBegIdx, outNBElement, tempBuffer);
  lookback = maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core);
  beg = outBegIdx.value;
  nb = outNBElement.value;
  /* The windowed types leave a rounding residue, not 0, over a window of
   * zero bars; zeroRun answers those bars with 0 as the spec does.
   */
  windowed = +(optInMAType === MAType.SMA || optInMAType === MAType.WMA || optInMAType === MAType.TRIMA || optInMAType === MAType.HMA);
  zeroRun = 0;
  for (i = beg - lookback; i < beg; i += 1) {
    zeroRun = (Math.abs(inReal[i]) <= 0.0) ? zeroRun + 1 : 0;
  }
  for (i = 0; i < nb; i += 1) {
    x = inReal[beg + i];
    average = tempBuffer[i];
    zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
    if (windowed !== 0 && zeroRun > lookback) {
      zeroRun = lookback;
      sc_outReal[i] = 0.0;
    } else if (average !== 0.0) {
      sc_outReal[i] = (x - average) / average * 100.0;
    } else {
      sc_outReal[i] = 0.0;
    }
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.sub0 = maStepTarget(sub0);
  sp.lookback = lookback;
  sp.windowed = windowed;
  sp.zeroRun = zeroRun;
  sp.cur_outReal = sc_outReal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function disparityOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): DisparityStream {
  const sp = DisparityStream.of();
  const retCode = disparityOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DISPARITY openAndFill', inReal.length, startIdx, disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('DISPARITY openAndFill', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  throw streamFailure('DISPARITY openAndFill', retCode);
}

/** @internal */
export function disparityOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
): DisparityStream {
  const sp = DisparityStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = disparityOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInMAType, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DISPARITY open', inReal.length, startIdx, disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('DISPARITY open', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  throw streamFailure('DISPARITY open', retCode);
}

/** @internal */
export function disparityOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): DisparityStream {
  optInTimePeriod = requireInt32('DISPARITY open', 'timePeriod', optInTimePeriod);
  optInMAType = requireInt32('DISPARITY open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('DISPARITY open', 'real', inReal);
  requireHistory('DISPARITY open', 'real', inReal.length);
  return disparityOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInMAType);
}

/** @internal */
export function disparityOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): DisparityStream {
  optInTimePeriod = requireInt32('DISPARITY openAndFill', 'timePeriod', optInTimePeriod);
  optInMAType = requireInt32('DISPARITY openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('DISPARITY openAndFill', 'real', inReal);
  requireHistory('DISPARITY openAndFill', 'real', inReal.length);
  const guardLookback = disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('DISPARITY openAndFill', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  const guardOutLen = openFillCount('DISPARITY openAndFill', inReal.length, guardLookback);
  requireOutput('DISPARITY openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('DISPARITY openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('DISPARITY openAndFill', 'outReal', 'real');
  }
  return disparityOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInMAType, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live DISPARITY stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link disparity} there.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DisparityOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `disparityLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { MAType, disparityOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = disparityOpen(series, { timePeriod: 20, maType: MAType.SMA });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function disparityOpen(real: ArrayLike<number>, options?: DisparityOptions): DisparityStream {
  const o = disparityOptionsOf('DISPARITY open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('DISPARITY open', o.core);
  return disparityOpenPositional(real, optInTimePeriod, optInMAType, core);
}

/**
 * {@link disparityOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link disparity}.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link DisparityOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link disparity} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `disparityLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, disparityOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = disparityOpenAndFill(series, {
 *   timePeriod: 20,
 *   maType: MAType.SMA,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function disparityOpenAndFill(real: ArrayLike<number>, options?: DisparityOptions): DisparityResult & { stream: DisparityStream } {
  const o = disparityOptionsOf('DISPARITY openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('DISPARITY openAndFill', o.core);
  const capacity = fillCapacity(disparityLookbackPositional(optInTimePeriod, optInMAType, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = disparityOpenAndFillPositional(real, optInTimePeriod, optInMAType, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
