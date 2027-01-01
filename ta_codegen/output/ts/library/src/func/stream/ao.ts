// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, aoLookbackPositional, aoOptionsOf } from '../shared/ao.ts';
import type { AoOptions, AoResult } from '../shared/ao.ts';
import type { ao } from '../batch/ao.ts';

/**** Streaming API *****/

/* Using ao_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live AO stream: one value per closed bar, bit-identical to {@link ao} over the
 * same series. Open it with {@link aoOpen} or {@link aoOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ao](https://ta-lib.org/functions/ao).
 */
export class AoStream {
  /** @internal */
  optInFastPeriod: number = 0;
  /** @internal */
  optInSlowPeriod: number = 0;
  /** @internal */
  sumFast: number = 0;
  /** @internal */
  sumSlow: number = 0;
  /** @internal */
  fastIntervalMask: number = 0;
  /** @internal */
  slowIntervalMask: number = 0;
  /** @internal */
  advancedCount: number = 0;
  /** @internal */
  ringPos_trailingFastIdx: number = 0;
  /** @internal */
  ringCap_trailingFastIdx: number = 0;
  /** @internal */
  ring_trailingFastIdx_derived: Float64Array = new Float64Array(1);
  /** @internal */
  ringPos_trailingSlowIdx: number = 0;
  /** @internal */
  ringCap_trailingSlowIdx: number = 0;
  /** @internal */
  ring_trailingSlowIdx_derived: Float64Array = new Float64Array(1);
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
  static of(): AoStream {
    return new AoStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ao} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('AO advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(high) || !isNumber(low)) {
      return +aoUpdateEvent(this, high, low);
    }
    const medianPrice = (high + low) / 2.0;
    const ring_trailingFastIdx_derived = this.ring_trailingFastIdx_derived;
    const fast = this.sumFast + (medianPrice - ring_trailingFastIdx_derived[this.ringPos_trailingFastIdx]);
    const ring_trailingSlowIdx_derived = this.ring_trailingSlowIdx_derived;
    const slow = this.sumSlow + (medianPrice - ring_trailingSlowIdx_derived[this.ringPos_trailingSlowIdx]);
    this.sumFast = fast;
    this.sumSlow = slow;
    const cur_outReal = fast / this.optInFastPeriod - slow / this.optInSlowPeriod;
    this.cur_outReal = cur_outReal;
    const ringPosL_trailingFastIdx = this.ringPos_trailingFastIdx;
    ring_trailingFastIdx_derived[ringPosL_trailingFastIdx] = medianPrice;
    const ringPosL_trailingFastIdx2 = ringPosL_trailingFastIdx + 1;
    this.ringPos_trailingFastIdx = ringPosL_trailingFastIdx2 & ((ringPosL_trailingFastIdx2 - this.ringCap_trailingFastIdx) >> 31);
    const ringPosL_trailingSlowIdx = this.ringPos_trailingSlowIdx;
    ring_trailingSlowIdx_derived[ringPosL_trailingSlowIdx] = medianPrice;
    const ringPosL_trailingSlowIdx2 = ringPosL_trailingSlowIdx + 1;
    this.ringPos_trailingSlowIdx = ringPosL_trailingSlowIdx2 & ((ringPosL_trailingSlowIdx2 - this.ringCap_trailingSlowIdx) >> 31);
    this.left = left - 1;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('AO peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let fast = 0;
    let slow = 0;
    let medianPrice = 0;
    let cur_outReal = 0;
    let sumFast = sp.sumFast;
    let sumSlow = sp.sumSlow;
    medianPrice = (inHigh + inLow) / 2.0;
    fast = sumFast + (medianPrice - sp.ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx]);
    slow = sumSlow + (medianPrice - sp.ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx]);
    cur_outReal = fast / sp.optInFastPeriod - slow / sp.optInSlowPeriod;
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
  clone(): AoStream {
    const c = new AoStream();
    c.optInFastPeriod = this.optInFastPeriod;
    c.optInSlowPeriod = this.optInSlowPeriod;
    c.sumFast = this.sumFast;
    c.sumSlow = this.sumSlow;
    c.fastIntervalMask = this.fastIntervalMask;
    c.slowIntervalMask = this.slowIntervalMask;
    c.advancedCount = this.advancedCount;
    c.ringPos_trailingFastIdx = this.ringPos_trailingFastIdx;
    c.ringCap_trailingFastIdx = this.ringCap_trailingFastIdx;
    c.ring_trailingFastIdx_derived = this.ring_trailingFastIdx_derived.slice();
    c.ringPos_trailingSlowIdx = this.ringPos_trailingSlowIdx;
    c.ringCap_trailingSlowIdx = this.ringCap_trailingSlowIdx;
    c.ring_trailingSlowIdx_derived = this.ring_trailingSlowIdx_derived.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function aoRunEvents(sp: AoStream): void {
  const count = sp.nextEvent - sp.left;
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (((count - sp.advancedCount) & sp.fastIntervalMask) === 0) {
    sp.sumFast = aoRefresh(sp);
  }
  let next = count + ((sp.advancedCount - count - 1) & sp.fastIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  if (((count - sp.advancedCount) & sp.slowIntervalMask) === 0) {
    sp.sumSlow = aoRefresh2(sp);
  }
  next = count + ((sp.advancedCount - count - 1) & sp.slowIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  sp.nextEvent = nextEvent;
  sp.left = nextEvent - count;
}

function aoUpdateEvent(sp: AoStream, high: number, low: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('AO update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('AO update', !Number.isFinite(high) ? 'high' : 'low');
  }
  aoStepImpl(sp, high, low);
  sp.left--;
  aoRunEvents(sp);
  return sp.cur_outReal;
}

function aoRefresh(sp: AoStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = 0.0;
  t1 = 0.0;
  t2 = 0.0;
  t3 = sp.ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx];
  for (j = sp.optInFastPeriod - 1; j >= 1; j -= 1) {
    tempReal = t0 + sp.ring_trailingFastIdx_derived[(sp.ringPos_trailingFastIdx + sp.ringCap_trailingFastIdx - j >= sp.ringCap_trailingFastIdx) ? sp.ringPos_trailingFastIdx + sp.ringCap_trailingFastIdx - j - sp.ringCap_trailingFastIdx : sp.ringPos_trailingFastIdx + sp.ringCap_trailingFastIdx - j];
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function aoRefresh2(sp: AoStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let k = 0;
  t0 = 0.0;
  t1 = 0.0;
  t2 = 0.0;
  t3 = sp.ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx];
  for (k = sp.optInSlowPeriod - 1; k >= 1; k -= 1) {
    tempReal = t0 + sp.ring_trailingSlowIdx_derived[(sp.ringPos_trailingSlowIdx + sp.ringCap_trailingSlowIdx - k >= sp.ringCap_trailingSlowIdx) ? sp.ringPos_trailingSlowIdx + sp.ringCap_trailingSlowIdx - k - sp.ringCap_trailingSlowIdx : sp.ringPos_trailingSlowIdx + sp.ringCap_trailingSlowIdx - k];
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function aoStepImpl(sp: AoStream, inHigh: number, inLow: number): void {
  const medianPrice = (inHigh + inLow) / 2.0;
  const ring_trailingFastIdx_derived = sp.ring_trailingFastIdx_derived;
  const fast = sp.sumFast + (medianPrice - ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx]);
  const ring_trailingSlowIdx_derived = sp.ring_trailingSlowIdx_derived;
  const slow = sp.sumSlow + (medianPrice - ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx]);
  sp.sumFast = fast;
  sp.sumSlow = slow;
  sp.cur_outReal = fast / sp.optInFastPeriod - slow / sp.optInSlowPeriod;
  const ringPosL_trailingFastIdx = sp.ringPos_trailingFastIdx;
  ring_trailingFastIdx_derived[ringPosL_trailingFastIdx] = medianPrice;
  const ringPosL_trailingFastIdx2 = ringPosL_trailingFastIdx + 1;
  sp.ringPos_trailingFastIdx = ringPosL_trailingFastIdx2 & ((ringPosL_trailingFastIdx2 - sp.ringCap_trailingFastIdx) >> 31);
  const ringPosL_trailingSlowIdx = sp.ringPos_trailingSlowIdx;
  ring_trailingSlowIdx_derived[ringPosL_trailingSlowIdx] = medianPrice;
  const ringPosL_trailingSlowIdx2 = ringPosL_trailingSlowIdx + 1;
  sp.ringPos_trailingSlowIdx = ringPosL_trailingSlowIdx2 & ((ringPosL_trailingSlowIdx2 - sp.ringCap_trailingSlowIdx) >> 31);
}

function aoOpenImpl(
  sp: AoStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let sumFast = 0;
  let fast = 0;
  let sumSlow = 0;
  let slow = 0;
  let medianPrice = 0;
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let i = 0;
  let j = 0;
  let k = 0;
  let outIdx = 0;
  let trailingFastIdx = 0;
  let trailingSlowIdx = 0;
  let lookbackTotal = 0;
  let fastInterval = 0;
  let slowInterval = 0;
  let barsUntilFast = 0;
  let barsUntilSlow = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 5;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 34;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  fastInterval = 4096;
  while (fastInterval < ((32 * optInFastPeriod) | 0)) {
    fastInterval <<= 1;
  }
  slowInterval = 4096;
  while (slowInterval < ((32 * optInSlowPeriod) | 0)) {
    slowInterval <<= 1;
  }
  sumFast = 0.0;
  sumSlow = 0.0;
  trailingFastIdx = startIdx - (optInFastPeriod - 1);
  trailingSlowIdx = startIdx - (optInSlowPeriod - 1);
  i = startIdx - lookbackTotal;
  while (i <= startIdx) {
    medianPrice = (inHigh[i] + inLow[i]) / 2.0;
    if (i >= trailingFastIdx) {
      sumFast += medianPrice;
    }
    if (i >= trailingSlowIdx) {
      sumSlow += medianPrice;
    }
    i = i + 1;
  }
  outIdx = 0;
  outReal[((outIdx * outStride) | 0)] = sumFast / optInFastPeriod - sumSlow / optInSlowPeriod;
  outIdx += 1;
  barsUntilFast = fastInterval;
  barsUntilSlow = slowInterval;
  /* A stream never runs in place: read each leaving value at its step, and
   * re-sum each total from the bars before i on its own bars.
   */
  while (i <= endIdx) {
    barsUntilFast -= 1;
    if (barsUntilFast <= 0) {
      barsUntilFast = fastInterval;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0;
      for (j = i - (optInFastPeriod - 1); j < i; j += 1) {
        tempReal = t0 + (inHigh[j] + inLow[j]) / 2.0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumFast = t0 + t1 + (t2 + t3);
    }
    barsUntilSlow -= 1;
    if (barsUntilSlow <= 0) {
      barsUntilSlow = slowInterval;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0;
      for (k = i - (optInSlowPeriod - 1); k < i; k += 1) {
        tempReal = t0 + (inHigh[k] + inLow[k]) / 2.0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumSlow = t0 + t1 + (t2 + t3);
    }
    medianPrice = (inHigh[i] + inLow[i]) / 2.0;
    fast = sumFast + (medianPrice - (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0);
    slow = sumSlow + (medianPrice - (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0);
    sumFast = fast;
    sumSlow = slow;
    i = i + 1;
    trailingFastIdx = trailingFastIdx + 1;
    trailingSlowIdx = trailingSlowIdx + 1;
    outReal[((outIdx * outStride) | 0)] = fast / optInFastPeriod - slow / optInSlowPeriod;
    outIdx += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const cap_trailingFastIdx = i - trailingFastIdx;
  if (cap_trailingFastIdx < 1 || cap_trailingFastIdx > historyLen || cap_trailingFastIdx < optInFastPeriod - 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingFastIdx = cap_trailingFastIdx > 0 ? cap_trailingFastIdx : 1;
  const capRing_trailingFastIdx_derived = new Float64Array(allocN_trailingFastIdx);
  for (let fillJ = historyLen - cap_trailingFastIdx; fillJ < historyLen; fillJ++) {
    capRing_trailingFastIdx_derived[fillJ - (historyLen - cap_trailingFastIdx)] = (inHigh[fillJ] + inLow[fillJ]) / 2.0;
  }
  const cap_trailingSlowIdx = i - trailingSlowIdx;
  if (cap_trailingSlowIdx < 1 || cap_trailingSlowIdx > historyLen || cap_trailingSlowIdx < optInSlowPeriod - 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingSlowIdx = cap_trailingSlowIdx > 0 ? cap_trailingSlowIdx : 1;
  const capRing_trailingSlowIdx_derived = new Float64Array(allocN_trailingSlowIdx);
  for (let fillJ = historyLen - cap_trailingSlowIdx; fillJ < historyLen; fillJ++) {
    capRing_trailingSlowIdx_derived[fillJ - (historyLen - cap_trailingSlowIdx)] = (inHigh[fillJ] + inLow[fillJ]) / 2.0;
  }
  sp.optInFastPeriod = optInFastPeriod;
  sp.optInSlowPeriod = optInSlowPeriod;
  sp.sumFast = sumFast;
  sp.sumSlow = sumSlow;
  sp.fastIntervalMask = (fastInterval - 1) | 0;
  sp.slowIntervalMask = (slowInterval - 1) | 0;
  sp.advancedCount = 0;
  sp.ringPos_trailingFastIdx = 0;
  sp.ringCap_trailingFastIdx = cap_trailingFastIdx;
  sp.ring_trailingFastIdx_derived = capRing_trailingFastIdx_derived;
  sp.ringPos_trailingSlowIdx = 0;
  sp.ringCap_trailingSlowIdx = cap_trailingSlowIdx;
  sp.ring_trailingSlowIdx_derived = capRing_trailingSlowIdx_derived;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function aoOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): AoStream {
  const sp = AoStream.of();
  const retCode = aoOpenImpl(sp, core, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    aoRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('AO openAndFill', inHigh.length, startIdx, aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core) < 0) {
    throw rejectedParams('AO openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  throw streamFailure('AO openAndFill', retCode);
}

/** @internal */
export function aoOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
): AoStream {
  const sp = AoStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = aoOpenImpl(sp, core, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    aoRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('AO open', inHigh.length, startIdx, aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core) < 0) {
    throw rejectedParams('AO open', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  throw streamFailure('AO open', retCode);
}

/** @internal */
export function aoOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  core: Core = Core.DEFAULT,
): AoStream {
  optInFastPeriod = requireInt32('AO open', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('AO open', 'slowPeriod', optInSlowPeriod);
  requireArgument('AO open', 'prices.high', inHigh);
  requireHistory('AO open', 'prices.high', inHigh.length);
  requireArgument('AO open', 'prices.low', inLow);
  requireHistoryLength('AO open', 'prices.low', inLow.length, inHigh.length);
  return aoOpenInternal(core, float64(inHigh), float64(inLow), 0, optInFastPeriod, optInSlowPeriod);
}

/** @internal */
export function aoOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): AoStream {
  optInFastPeriod = requireInt32('AO openAndFill', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('AO openAndFill', 'slowPeriod', optInSlowPeriod);
  requireArgument('AO openAndFill', 'prices.high', inHigh);
  requireHistory('AO openAndFill', 'prices.high', inHigh.length);
  requireArgument('AO openAndFill', 'prices.low', inLow);
  const guardLookback = aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AO openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  const guardOutLen = openFillCount('AO openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('AO openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('AO openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('AO openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('AO openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('AO openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('AO openAndFill', 'outReal', 'prices.low');
  }
  return aoOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInFastPeriod, optInSlowPeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live AO stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link ao} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AoOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `aoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { aoOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = aoOpen({ high, low }, { fastPeriod: 5, slowPeriod: 34 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function aoOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AoOptions): AoStream {
  requireArgument('AO open', 'prices', prices);
  const o = aoOptionsOf('AO open', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AO open', o.core);
  return aoOpenPositional(prices.high, prices.low, optInFastPeriod, optInSlowPeriod, core);
}

/**
 * {@link aoOpen} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link ao}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AoOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ao} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `aoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { aoOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const { stream, begIdx, values } = aoOpenAndFill({ high, low }, {
 *   fastPeriod: 5,
 *   slowPeriod: 34,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function aoOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AoOptions): AoResult & { stream: AoStream } {
  requireArgument('AO openAndFill', 'prices', prices);
  const o = aoOptionsOf('AO openAndFill', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AO openAndFill', o.core);
  const capacity = fillCapacity(aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core), prices.high, prices.low);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = aoOpenAndFillPositional(prices.high, prices.low, optInFastPeriod, optInSlowPeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
