// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, rvolLookbackPositional, rvolOptionsOf } from '../shared/rvol.ts';
import type { RvolOptions, RvolResult } from '../shared/rvol.ts';
import type { rvol } from '../batch/rvol.ts';

/**** Streaming API *****/

/**
 * A live RVOL stream: one value per closed bar, bit-identical to {@link rvol} over
 * the same series. Open it with {@link rvolOpen} or {@link rvolOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/rvol](https://ta-lib.org/functions/rvol).
 */
export class RvolStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  periodTotal: number = 0;
  /** @internal */
  nullRun: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inVolume: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): RvolStream {
    return new RvolStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link rvol} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.outRangeCount);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('RVOL advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(volume: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('RVOL update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(volume)) {
      throw nonFiniteBar('RVOL update', 'volume');
    }
    rvolStepImpl(this, volume);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(volume: number): number {
    if (!Number.isFinite(volume)) {
      throw nonFiniteBar('RVOL peek', 'volume');
    }
    const sp = this;
    const inVolume = volume;
    let baseline = 0;
    let todayVolume = 0;
    let cur_outReal = 0;
    /* Drop the trailing bar BEFORE adding today's. Up to the first dead
     * window, that order makes each baseline bit-identical to the moving
     * average of the same period at the previous bar; the reverse order
     * differs only in the last ulp, so no tolerance can tell the two apart.
     */
    baseline = sp.periodTotal / sp.optInTimePeriod;
    todayVolume = inVolume;
    /* After both reads (input and output may be one buffer) and before the
     * total moves, or the divide keeps the old total live across the reset.
     */
    cur_outReal = todayVolume / baseline;
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): RvolStream {
    const c = new RvolStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.periodTotal = this.periodTotal;
    c.nullRun = this.nullRun;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_inVolume = this.ring_trailingIdx_inVolume.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function rvolStepImpl(sp: RvolStream, inVolume: number): void {
  let baseline = 0;
  let todayVolume = 0;
  let trailingVolume = 0;
  let liveIn = 0;
  let ringPosL_trailingIdx = 0;
  let ringCapL_trailingIdx = 0;
  /* Drop the trailing bar BEFORE adding today's. Up to the first dead
   * window, that order makes each baseline bit-identical to the moving
   * average of the same period at the previous bar; the reverse order
   * differs only in the last ulp, so no tolerance can tell the two apart.
   */
  baseline = sp.periodTotal / sp.optInTimePeriod;
  trailingVolume = sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
  todayVolume = inVolume;
  /* After both reads (input and output may be one buffer) and before the
   * total moves, or the divide keeps the old total live across the reset.
   */
  sp.cur_outReal = todayVolume / baseline;
  sp.periodTotal -= trailingVolume;
  sp.periodTotal += todayVolume;
  liveIn = +(!(Math.abs(todayVolume) <= 0.0));
  sp.nullRun = (sp.nullRun + 1) & (liveIn - 1);
  if (sp.nullRun >= sp.optInTimePeriod) {
    sp.periodTotal = 0.0;
  }
  ringCapL_trailingIdx = sp.ringCap_trailingIdx;
  ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  sp.ring_trailingIdx_inVolume[ringPosL_trailingIdx] = inVolume;
  ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
  ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
  sp.ringPos_trailingIdx = ringPosL_trailingIdx;
}

function rvolOpenImpl(
  sp: RvolStream,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let periodTotal = 0;
  let baseline = 0;
  let todayVolume = 0;
  let trailingVolume = 0;
  let i = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let nullRun = 0;
  let liveIn = 0;
  const historyLen = inVolume.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* One bar more than a moving average of the same period: today is excluded
   * from its own baseline.
   */
  lookbackTotal = optInTimePeriod;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  periodTotal = 0.0;
  trailingIdx = startIdx - lookbackTotal;
  /* Consecutive zero-volume bars, ending at the last one added. Once they
   * fill a window the total is exactly zero, where add-then-subtract would
   * leave the rounding residue of the volumes that departed, of either sign.
   * The run advances through a mask: as a select or a product gcc compiles
   * it to a branch that mispredicts on scattered zero volumes. The test is
   * fabs(v) <= 0.0 rather than == 0.0: the same result, NaN included, from
   * one flag instead of two.
   */
  nullRun = 0;
  i = trailingIdx;
  while (i < startIdx) {
    periodTotal += inVolume[i];
    liveIn = +(!(Math.abs(inVolume[i]) <= 0.0));
    nullRun = (nullRun + 1) & (liveIn - 1);
    i = i + 1;
  }
  outIdx = 0;
  while (i <= endIdx) {
    /* Drop the trailing bar BEFORE adding today's. Up to the first dead
     * window, that order makes each baseline bit-identical to the moving
     * average of the same period at the previous bar; the reverse order
     * differs only in the last ulp, so no tolerance can tell the two apart.
     */
    baseline = periodTotal / optInTimePeriod;
    trailingVolume = inVolume[trailingIdx];
    trailingIdx = trailingIdx + 1;
    todayVolume = inVolume[i];
    i = i + 1;
    /* After both reads (input and output may be one buffer) and before the
     * total moves, or the divide keeps the old total live across the reset.
     */
    outReal[((outIdx * outStride) | 0)] = todayVolume / baseline;
    outIdx = outIdx + 1;
    periodTotal -= trailingVolume;
    periodTotal += todayVolume;
    liveIn = +(!(Math.abs(todayVolume) <= 0.0));
    nullRun = (nullRun + 1) & (liveIn - 1);
    if (nullRun >= optInTimePeriod) {
      periodTotal = 0.0;
    }
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const cap_trailingIdx = i - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inVolume = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inVolume.set(inVolume.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.periodTotal = periodTotal;
  sp.nullRun = nullRun;
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_inVolume = capRing_trailingIdx_inVolume;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function rvolOpenAndFillInternal(
  core: Core,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RvolStream {
  const sp = RvolStream.of(core);
  const retCode = rvolOpenImpl(sp, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RVOL openAndFill', inVolume.length, startIdx, rvolLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rvolLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('RVOL openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('RVOL openAndFill', retCode);
}

/** @internal */
export function rvolOpenInternal(
  core: Core,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): RvolStream {
  const sp = RvolStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = rvolOpenImpl(sp, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RVOL open', inVolume.length, startIdx, rvolLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rvolLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('RVOL open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('RVOL open', retCode);
}

/** @internal */
export function rvolOpenPositional(
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): RvolStream {
  optInTimePeriod = requireInt32('RVOL open', 'timePeriod', optInTimePeriod);
  requireArgument('RVOL open', 'prices.volume', inVolume);
  requireHistory('RVOL open', 'prices.volume', inVolume.length);
  return rvolOpenInternal(core, float64(inVolume), 0, optInTimePeriod);
}

/** @internal */
export function rvolOpenAndFillPositional(
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): RvolStream {
  optInTimePeriod = requireInt32('RVOL openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('RVOL openAndFill', 'prices.volume', inVolume);
  requireHistory('RVOL openAndFill', 'prices.volume', inVolume.length);
  const guardLookback = rvolLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('RVOL openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('RVOL openAndFill', inVolume.length, guardLookback);
  requireOutput('RVOL openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('RVOL openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('RVOL openAndFill', 'outReal', 'prices.volume');
  }
  return rvolOpenAndFillInternal(core, inVolumeF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live RVOL stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link rvol} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `volume`: Volume of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RvolOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rvolLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { rvolOpen } from 'ta-lib';
 *
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = rvolOpen({ volume }, { timePeriod: 20 });
 * const peeked = stream.peek(12345); // a forming bar: commits nothing
 * const updated = stream.update(12345); // the bar closes
 * ```
 */
export function rvolOpen(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: RvolOptions): RvolStream {
  requireArgument('RVOL open', 'prices', prices);
  const o = rvolOptionsOf('RVOL open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RVOL open', o.core);
  return rvolOpenPositional(prices.volume, optInTimePeriod, core);
}

/**
 * {@link rvolOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link rvol}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `volume`: Volume of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link RvolOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link rvol} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rvolLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { rvolOpenAndFill } from 'ta-lib';
 *
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = rvolOpenAndFill({ volume }, {
 *   timePeriod: 20,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function rvolOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: RvolOptions): RvolResult & { stream: RvolStream } {
  requireArgument('RVOL openAndFill', 'prices', prices);
  const o = rvolOptionsOf('RVOL openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RVOL openAndFill', o.core);
  const capacity = fillCapacity(rvolLookbackPositional(optInTimePeriod, core), prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = rvolOpenAndFillPositional(prices.volume, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
