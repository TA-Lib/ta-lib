// TA-LIB Copyright (c) 1999-2027, Mario Fortier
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

/* Using rvol_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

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
  optInTimePeriod: number = 0;
  /** @internal */
  periodTotal: number = 0;
  /** @internal */
  trailingVolume: number = 0;
  /** @internal */
  periodReal: number = 0;
  /** @internal */
  nullRun: number = 0;
  /** @internal */
  resumIntervalMask: number = 0;
  /** @internal */
  advancedCount: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inVolume: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  // The count `update` cannot take its fast path at, `left` bars from now: the
  // step to it lands on a re-sum, or it is the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): RvolStream {
    return new RvolStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link rvol} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('RVOL advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.advancedCount++;
    if (this.outRangeBegIdx + this.nextEvent <= Core.INDEX_MAX) {
      this.nextEvent++;
    } else {
      this.left--;
    }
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
    const left = this.left;
    if (left <= 0 || !finite(volume)) {
      return +rvolUpdateEvent(this, volume);
    }
    const ring_trailingIdx_inVolume = this.ring_trailingIdx_inVolume;
    const trailingVolume = ring_trailingIdx_inVolume[this.ringPos_trailingIdx];
    this.trailingVolume = trailingVolume;
    const optInTimePeriod = this.optInTimePeriod;
    const baseline = optInTimePeriod === 1 ? trailingVolume : this.periodTotal / this.periodReal;
    const cur_outReal = volume / baseline;
    this.cur_outReal = cur_outReal;
    this.periodTotal = this.periodTotal + (volume - trailingVolume);
    const nullRun = (this.nullRun + 1) & (+(!(Math.abs(volume) <= 0.0)) - 1);
    this.nullRun = nullRun;
    if (nullRun >= optInTimePeriod) {
      this.periodTotal = 0.0;
    }
    const ringPosL_trailingIdx = this.ringPos_trailingIdx;
    ring_trailingIdx_inVolume[ringPosL_trailingIdx] = volume;
    const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
    this.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - this.ringCap_trailingIdx) >> 31);
    this.left = (left - 1) | 0;
    return cur_outReal;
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
    let trailingVolume = 0;
    baseline = sp.periodTotal / sp.periodReal;
    trailingVolume = sp.ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
    baseline = (sp.optInTimePeriod === 1) ? trailingVolume : baseline;
    todayVolume = inVolume;
    cur_outReal = todayVolume / baseline;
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
  clone(): RvolStream {
    const c = new RvolStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.periodTotal = this.periodTotal;
    c.trailingVolume = this.trailingVolume;
    c.periodReal = this.periodReal;
    c.nullRun = this.nullRun;
    c.resumIntervalMask = this.resumIntervalMask;
    c.advancedCount = this.advancedCount;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_inVolume = this.ring_trailingIdx_inVolume.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function rvolRunEvents(sp: RvolStream): void {
  const count = sp.nextEvent - sp.left;
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (((count - sp.advancedCount) & sp.resumIntervalMask) === 0) {
    sp.periodTotal = rvolRefresh(sp);
  }
  const next = count + ((sp.advancedCount - count - 1) & sp.resumIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  sp.nextEvent = nextEvent;
  sp.left = nextEvent - count;
}

function rvolUpdateEvent(sp: RvolStream, volume: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('RVOL update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(volume)) {
    throw nonFiniteBar('RVOL update', 'volume');
  }
  rvolStepImpl(sp, volume);
  sp.left--;
  rvolRunEvents(sp);
  return sp.cur_outReal;
}

function rvolRefresh(sp: RvolStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = 0.0;
  t1 = 0.0;
  t2 = 0.0;
  t3 = sp.trailingVolume;
  for (j = sp.optInTimePeriod; j >= 2; j -= 1) {
    tempReal = t0 + sp.ring_trailingIdx_inVolume[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  tempReal = t0 + t1 + (t2 + t3);
  /* Through j: for a plain i - 1 a stream copies every bar into its handle. */
  j = 1;
  tempReal += sp.ring_trailingIdx_inVolume[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] - sp.trailingVolume;
  if (sp.nullRun >= sp.optInTimePeriod) {
    tempReal = 0.0;
  }
  return tempReal;
}

function rvolStepImpl(sp: RvolStream, inVolume: number): void {
  const ring_trailingIdx_inVolume = sp.ring_trailingIdx_inVolume;
  const trailingVolume = ring_trailingIdx_inVolume[sp.ringPos_trailingIdx];
  sp.trailingVolume = trailingVolume;
  const optInTimePeriod = sp.optInTimePeriod;
  const baseline = optInTimePeriod === 1 ? trailingVolume : sp.periodTotal / sp.periodReal;
  sp.cur_outReal = inVolume / baseline;
  sp.periodTotal = sp.periodTotal + (inVolume - trailingVolume);
  const nullRun = (sp.nullRun + 1) & (+(!(Math.abs(inVolume) <= 0.0)) - 1);
  sp.nullRun = nullRun;
  if (nullRun >= optInTimePeriod) {
    sp.periodTotal = 0.0;
  }
  const ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  ring_trailingIdx_inVolume[ringPosL_trailingIdx] = inVolume;
  const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
  sp.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - sp.ringCap_trailingIdx) >> 31);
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
  let tempReal = 0;
  let periodReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  let resumInterval = 0;
  let barsUntilResum = 0;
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
  lookbackTotal = optInTimePeriod;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  trailingIdx = startIdx - lookbackTotal;
  periodTotal = 0.0;
  nullRun = 0;
  i = trailingIdx;
  while (i < startIdx) {
    periodTotal += inVolume[i];
    liveIn = +(!(Math.abs(inVolume[i]) <= 0.0));
    nullRun = (nullRun + 1) & (liveIn - 1);
    i = i + 1;
  }
  resumInterval = 4096;
  while (resumInterval < ((32 * optInTimePeriod) | 0)) {
    resumInterval <<= 1;
  }
  outIdx = 0;
  periodReal = optInTimePeriod;
  baseline = periodTotal / periodReal;
  trailingVolume = inVolume[trailingIdx];
  trailingIdx = trailingIdx + 1;
  baseline = (optInTimePeriod === 1) ? trailingVolume : baseline;
  todayVolume = inVolume[i];
  i = i + 1;
  outReal[((outIdx * outStride) | 0)] = todayVolume / baseline;
  outIdx += 1;
  periodTotal += todayVolume - trailingVolume;
  liveIn = +(!(Math.abs(todayVolume) <= 0.0));
  nullRun = (nullRun + 1) & (liveIn - 1);
  if (nullRun >= optInTimePeriod) {
    periodTotal = 0.0;
  }
  barsUntilResum = resumInterval;
  /* The output reads the carried total and the step moves it after, so a
   * peek divides a total no step of its own changed. The re-sum lands where
   * the batch's does: it re-sums the window the previous output divided,
   * from the bar that left it, then takes that output's step again.
   */
  while (i <= endIdx) {
    barsUntilResum -= 1;
    if (barsUntilResum <= 0) {
      barsUntilResum = resumInterval;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = trailingVolume;
      for (j = optInTimePeriod; j >= 2; j -= 1) {
        tempReal = t0 + inVolume[i - j];
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      tempReal = t0 + t1 + (t2 + t3);
      /* Through j: for a plain i - 1 a stream copies every bar into its handle. */
      j = 1;
      tempReal += inVolume[i - j] - trailingVolume;
      if (nullRun >= optInTimePeriod) {
        tempReal = 0.0;
      }
      periodTotal = tempReal;
    }
    baseline = periodTotal / periodReal;
    trailingVolume = inVolume[trailingIdx];
    trailingIdx = trailingIdx + 1;
    baseline = (optInTimePeriod === 1) ? trailingVolume : baseline;
    todayVolume = inVolume[i];
    i = i + 1;
    outReal[((outIdx * outStride) | 0)] = todayVolume / baseline;
    outIdx += 1;
    periodTotal += todayVolume - trailingVolume;
    liveIn = +(!(Math.abs(todayVolume) <= 0.0));
    nullRun = (nullRun + 1) & (liveIn - 1);
    if (nullRun >= optInTimePeriod) {
      periodTotal = 0.0;
    }
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const cap_trailingIdx = i - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen || cap_trailingIdx < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inVolume = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inVolume.set(inVolume.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.periodTotal = periodTotal;
  sp.trailingVolume = trailingVolume;
  sp.periodReal = periodReal;
  sp.nullRun = nullRun;
  sp.resumIntervalMask = (resumInterval - 1) | 0;
  sp.advancedCount = 0;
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
  const sp = RvolStream.of();
  const retCode = rvolOpenImpl(sp, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    rvolRunEvents(sp);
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
  const sp = RvolStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = rvolOpenImpl(sp, inVolume, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    rvolRunEvents(sp);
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
