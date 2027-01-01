// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, acLookbackPositional, acOptionsOf } from '../shared/ac.ts';
import type { AcOptions, AcResult } from '../shared/ac.ts';
import type { ac } from '../batch/ac.ts';

/**** Streaming API *****/

/* Using ac_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live AC stream: one value per closed bar, bit-identical to {@link ac} over the
 * same series. Open it with {@link acOpen} or {@link acOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ac](https://ta-lib.org/functions/ac).
 */
export class AcStream {
  /** @internal */
  optInFastPeriod: number = 0;
  /** @internal */
  optInSlowPeriod: number = 0;
  /** @internal */
  optInSignalPeriod: number = 0;
  /** @internal */
  sumFast: number = 0;
  /** @internal */
  sumSlow: number = 0;
  /** @internal */
  sumSignal: number = 0;
  /** @internal */
  oscBuffer_Idx: number = 0;
  /** @internal */
  maxIdx_oscBuffer: number = 0;
  /** @internal */
  fastIntervalMask: number = 0;
  /** @internal */
  barsUntilFastResidue: number = 0;
  /** @internal */
  slowIntervalMask: number = 0;
  /** @internal */
  barsUntilSlowResidue: number = 0;
  /** @internal */
  signalIntervalMask: number = 0;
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
  cb_oscBuffer: Float64Array = new Float64Array(1);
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
  static of(): AcStream {
    return new AcStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ac} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('AC advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +acUpdateEvent(this, high, low);
    }
    const medianPrice = (high + low) / 2.0;
    const ring_trailingFastIdx_derived = this.ring_trailingFastIdx_derived;
    const fast = this.sumFast + (medianPrice - ring_trailingFastIdx_derived[this.ringPos_trailingFastIdx]);
    const ring_trailingSlowIdx_derived = this.ring_trailingSlowIdx_derived;
    const slow = this.sumSlow + (medianPrice - ring_trailingSlowIdx_derived[this.ringPos_trailingSlowIdx]);
    this.sumFast = fast;
    this.sumSlow = slow;
    const osc = fast / this.optInFastPeriod - slow / this.optInSlowPeriod;
    const oscBuffer_Idx = this.oscBuffer_Idx;
    const cb_oscBuffer = this.cb_oscBuffer;
    const trailingOsc = cb_oscBuffer[oscBuffer_Idx];
    cb_oscBuffer[oscBuffer_Idx] = osc;
    const signalSum = this.sumSignal + (osc - trailingOsc);
    this.sumSignal = signalSum;
    const cur_outReal = osc - signalSum / this.optInSignalPeriod;
    this.cur_outReal = cur_outReal;
    const oscBuffer_Idx2 = oscBuffer_Idx + 1;
    this.oscBuffer_Idx = oscBuffer_Idx2;
    if (oscBuffer_Idx2 > this.maxIdx_oscBuffer) {
      this.oscBuffer_Idx = 0;
    }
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
      throw nonFiniteBar('AC peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let fast = 0;
    let slow = 0;
    let signalSum = 0;
    let medianPrice = 0;
    let trailingOsc = 0;
    let osc = 0;
    let tempReal = 0;
    let cur_outReal = 0;
    let sumFast = sp.sumFast;
    let sumSignal = sp.sumSignal;
    let sumSlow = sp.sumSlow;
    medianPrice = (inHigh + inLow) / 2.0;
    fast = sumFast + (medianPrice - sp.ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx]);
    slow = sumSlow + (medianPrice - sp.ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx]);
    osc = fast / sp.optInFastPeriod - slow / sp.optInSlowPeriod;
    trailingOsc = sp.cb_oscBuffer[sp.oscBuffer_Idx];
    signalSum = sumSignal + (osc - trailingOsc);
    tempReal = osc - signalSum / sp.optInSignalPeriod;
    cur_outReal = tempReal;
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
  clone(): AcStream {
    const c = new AcStream();
    c.optInFastPeriod = this.optInFastPeriod;
    c.optInSlowPeriod = this.optInSlowPeriod;
    c.optInSignalPeriod = this.optInSignalPeriod;
    c.sumFast = this.sumFast;
    c.sumSlow = this.sumSlow;
    c.sumSignal = this.sumSignal;
    c.oscBuffer_Idx = this.oscBuffer_Idx;
    c.maxIdx_oscBuffer = this.maxIdx_oscBuffer;
    c.fastIntervalMask = this.fastIntervalMask;
    c.barsUntilFastResidue = this.barsUntilFastResidue;
    c.slowIntervalMask = this.slowIntervalMask;
    c.barsUntilSlowResidue = this.barsUntilSlowResidue;
    c.signalIntervalMask = this.signalIntervalMask;
    c.advancedCount = this.advancedCount;
    c.ringPos_trailingFastIdx = this.ringPos_trailingFastIdx;
    c.ringCap_trailingFastIdx = this.ringCap_trailingFastIdx;
    c.ring_trailingFastIdx_derived = this.ring_trailingFastIdx_derived.slice();
    c.ringPos_trailingSlowIdx = this.ringPos_trailingSlowIdx;
    c.ringCap_trailingSlowIdx = this.ringCap_trailingSlowIdx;
    c.ring_trailingSlowIdx_derived = this.ring_trailingSlowIdx_derived.slice();
    c.cb_oscBuffer = this.cb_oscBuffer.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function acRunEvents(sp: AcStream): void {
  const count = sp.nextEvent - sp.left;
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (((count - sp.advancedCount) & sp.fastIntervalMask) === sp.barsUntilFastResidue) {
    sp.sumFast = acRefresh(sp);
  }
  let next = count + ((sp.barsUntilFastResidue + sp.advancedCount - count - 1) & sp.fastIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  if (((count - sp.advancedCount) & sp.slowIntervalMask) === sp.barsUntilSlowResidue) {
    sp.sumSlow = acRefresh2(sp);
  }
  next = count + ((sp.barsUntilSlowResidue + sp.advancedCount - count - 1) & sp.slowIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  if (((count - sp.advancedCount) & sp.signalIntervalMask) === 0) {
    sp.sumSignal = acRefresh3(sp);
  }
  next = count + ((sp.advancedCount - count - 1) & sp.signalIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  sp.nextEvent = nextEvent;
  sp.left = nextEvent - count;
}

function acUpdateEvent(sp: AcStream, high: number, low: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('AC update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('AC update', !Number.isFinite(high) ? 'high' : 'low');
  }
  acStepImpl(sp, high, low);
  sp.left--;
  acRunEvents(sp);
  return sp.cur_outReal;
}

function acRefresh(sp: AcStream): number {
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

function acRefresh2(sp: AcStream): number {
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

function acRefresh3(sp: AcStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = sp.cb_oscBuffer[sp.oscBuffer_Idx];
  t1 = 0.0;
  t2 = 0.0;
  t3 = 0.0;
  j = sp.oscBuffer_Idx + 1;
  while (j + 3 < sp.optInSignalPeriod) {
    t1 += sp.cb_oscBuffer[j];
    t2 += sp.cb_oscBuffer[j + 1];
    t3 += sp.cb_oscBuffer[j + 2];
    t0 += sp.cb_oscBuffer[j + 3];
    j += 4;
  }
  if (j < sp.optInSignalPeriod) {
    t1 += sp.cb_oscBuffer[j];
  }
  if (j + 1 < sp.optInSignalPeriod) {
    t2 += sp.cb_oscBuffer[j + 1];
  }
  if (j + 2 < sp.optInSignalPeriod) {
    t3 += sp.cb_oscBuffer[j + 2];
  }
  for (j = (sp.optInSignalPeriod - sp.oscBuffer_Idx) & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  j = 0;
  while (j + 3 < sp.oscBuffer_Idx) {
    t0 += sp.cb_oscBuffer[j];
    t1 += sp.cb_oscBuffer[j + 1];
    t2 += sp.cb_oscBuffer[j + 2];
    t3 += sp.cb_oscBuffer[j + 3];
    j += 4;
  }
  if (j < sp.oscBuffer_Idx) {
    t0 += sp.cb_oscBuffer[j];
  }
  if (j + 1 < sp.oscBuffer_Idx) {
    t1 += sp.cb_oscBuffer[j + 1];
  }
  if (j + 2 < sp.oscBuffer_Idx) {
    t2 += sp.cb_oscBuffer[j + 2];
  }
  for (j = sp.oscBuffer_Idx & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function acStepImpl(sp: AcStream, inHigh: number, inLow: number): void {
  const medianPrice = (inHigh + inLow) / 2.0;
  const ring_trailingFastIdx_derived = sp.ring_trailingFastIdx_derived;
  const fast = sp.sumFast + (medianPrice - ring_trailingFastIdx_derived[sp.ringPos_trailingFastIdx]);
  const ring_trailingSlowIdx_derived = sp.ring_trailingSlowIdx_derived;
  const slow = sp.sumSlow + (medianPrice - ring_trailingSlowIdx_derived[sp.ringPos_trailingSlowIdx]);
  sp.sumFast = fast;
  sp.sumSlow = slow;
  const osc = fast / sp.optInFastPeriod - slow / sp.optInSlowPeriod;
  const oscBuffer_Idx = sp.oscBuffer_Idx;
  const cb_oscBuffer = sp.cb_oscBuffer;
  const trailingOsc = cb_oscBuffer[oscBuffer_Idx];
  cb_oscBuffer[oscBuffer_Idx] = osc;
  const signalSum = sp.sumSignal + (osc - trailingOsc);
  sp.sumSignal = signalSum;
  sp.cur_outReal = osc - signalSum / sp.optInSignalPeriod;
  const oscBuffer_Idx2 = oscBuffer_Idx + 1;
  sp.oscBuffer_Idx = oscBuffer_Idx2;
  if (oscBuffer_Idx2 > sp.maxIdx_oscBuffer) {
    sp.oscBuffer_Idx = 0;
  }
  const ringPosL_trailingFastIdx = sp.ringPos_trailingFastIdx;
  ring_trailingFastIdx_derived[ringPosL_trailingFastIdx] = medianPrice;
  const ringPosL_trailingFastIdx2 = ringPosL_trailingFastIdx + 1;
  sp.ringPos_trailingFastIdx = ringPosL_trailingFastIdx2 & ((ringPosL_trailingFastIdx2 - sp.ringCap_trailingFastIdx) >> 31);
  const ringPosL_trailingSlowIdx = sp.ringPos_trailingSlowIdx;
  ring_trailingSlowIdx_derived[ringPosL_trailingSlowIdx] = medianPrice;
  const ringPosL_trailingSlowIdx2 = ringPosL_trailingSlowIdx + 1;
  sp.ringPos_trailingSlowIdx = ringPosL_trailingSlowIdx2 & ((ringPosL_trailingSlowIdx2 - sp.ringCap_trailingSlowIdx) >> 31);
}

function acOpenImpl(
  sp: AcStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let sumFast = 0;
  let fast = 0;
  let sumSlow = 0;
  let slow = 0;
  let sumSignal = 0;
  let signalSum = 0;
  let medianPrice = 0;
  let trailingOsc = 0;
  let osc = 0;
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
  let oscStartIdx = 0;
  let lookbackTotal = 0;
  let fastInterval = 0;
  let slowInterval = 0;
  let signalInterval = 0;
  let barsUntilFast = 0;
  let barsUntilSlow = 0;
  let barsUntilSignal = 0;
  let oscBuffer!: Float64Array;
  let oscBuffer_Idx = 0;
  let maxIdx_oscBuffer = 0;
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
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 5;
  } else if (optInSignalPeriod < 2 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInSignalPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  oscBuffer = new Float64Array(optInSignalPeriod);
  maxIdx_oscBuffer = optInSignalPeriod - 1;
  oscBuffer_Idx = 0;
  fastInterval = 4096;
  while (fastInterval < ((32 * optInFastPeriod) | 0)) {
    fastInterval <<= 1;
  }
  slowInterval = 4096;
  while (slowInterval < ((32 * optInSlowPeriod) | 0)) {
    slowInterval <<= 1;
  }
  signalInterval = 4096;
  while (signalInterval < ((32 * optInSignalPeriod) | 0)) {
    signalInterval <<= 1;
  }
  oscStartIdx = startIdx - (optInSignalPeriod - 1);
  sumFast = 0.0;
  sumSlow = 0.0;
  sumSignal = 0.0;
  trailingFastIdx = oscStartIdx - (optInFastPeriod - 1);
  trailingSlowIdx = oscStartIdx - (optInSlowPeriod - 1);
  i = startIdx - lookbackTotal;
  while (i <= oscStartIdx) {
    medianPrice = (inHigh[i] + inLow[i]) / 2.0;
    if (i >= trailingFastIdx) {
      sumFast += medianPrice;
    }
    if (i >= trailingSlowIdx) {
      sumSlow += medianPrice;
    }
    i = i + 1;
  }
  osc = sumFast / optInFastPeriod - sumSlow / optInSlowPeriod;
  oscBuffer[oscBuffer_Idx] = osc;
  sumSignal += osc;
  oscBuffer_Idx++;
  if (oscBuffer_Idx > maxIdx_oscBuffer) {
    oscBuffer_Idx = 0;
  }
  barsUntilFast = fastInterval;
  barsUntilSlow = slowInterval;
  /* The oscillator's re-sums count from oscStartIdx, so they run through the
   * bars before the first output too.
   */
  while (i <= startIdx) {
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
    sumFast += medianPrice - (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0;
    sumSlow += medianPrice - (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0;
    osc = sumFast / optInFastPeriod - sumSlow / optInSlowPeriod;
    i = i + 1;
    trailingFastIdx = trailingFastIdx + 1;
    trailingSlowIdx = trailingSlowIdx + 1;
    oscBuffer[oscBuffer_Idx] = osc;
    sumSignal += osc;
    oscBuffer_Idx++;
    if (oscBuffer_Idx > maxIdx_oscBuffer) {
      oscBuffer_Idx = 0;
    }
  }
  outIdx = 0;
  outReal[((outIdx * outStride) | 0)] = osc - sumSignal / optInSignalPeriod;
  outIdx += 1;
  barsUntilSignal = signalInterval;
  /* A stream never runs in place: read each leaving value at its step, and
   * re-sum each total from the values before i on its own bars.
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
    barsUntilSignal -= 1;
    if (barsUntilSignal <= 0) {
      barsUntilSignal = signalInterval;
      t0 = oscBuffer[oscBuffer_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = oscBuffer_Idx + 1;
      while (j + 3 < optInSignalPeriod) {
        t1 += oscBuffer[j];
        t2 += oscBuffer[j + 1];
        t3 += oscBuffer[j + 2];
        t0 += oscBuffer[j + 3];
        j += 4;
      }
      if (j < optInSignalPeriod) {
        t1 += oscBuffer[j];
      }
      if (j + 1 < optInSignalPeriod) {
        t2 += oscBuffer[j + 1];
      }
      if (j + 2 < optInSignalPeriod) {
        t3 += oscBuffer[j + 2];
      }
      for (j = (optInSignalPeriod - oscBuffer_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < oscBuffer_Idx) {
        t0 += oscBuffer[j];
        t1 += oscBuffer[j + 1];
        t2 += oscBuffer[j + 2];
        t3 += oscBuffer[j + 3];
        j += 4;
      }
      if (j < oscBuffer_Idx) {
        t0 += oscBuffer[j];
      }
      if (j + 1 < oscBuffer_Idx) {
        t1 += oscBuffer[j + 1];
      }
      if (j + 2 < oscBuffer_Idx) {
        t2 += oscBuffer[j + 2];
      }
      for (j = oscBuffer_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumSignal = t0 + t1 + (t2 + t3);
    }
    medianPrice = (inHigh[i] + inLow[i]) / 2.0;
    fast = sumFast + (medianPrice - (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0);
    slow = sumSlow + (medianPrice - (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0);
    sumFast = fast;
    sumSlow = slow;
    osc = fast / optInFastPeriod - slow / optInSlowPeriod;
    i = i + 1;
    trailingFastIdx = trailingFastIdx + 1;
    trailingSlowIdx = trailingSlowIdx + 1;
    trailingOsc = oscBuffer[oscBuffer_Idx];
    oscBuffer[oscBuffer_Idx] = osc;
    signalSum = sumSignal + (osc - trailingOsc);
    sumSignal = signalSum;
    tempReal = osc - signalSum / optInSignalPeriod;
    outReal[((outIdx * outStride) | 0)] = tempReal;
    outIdx += 1;
    oscBuffer_Idx++;
    if (oscBuffer_Idx > maxIdx_oscBuffer) {
      oscBuffer_Idx = 0;
    }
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
  const capCb_oscBuffer = maxIdx_oscBuffer + 1;
  if (capCb_oscBuffer > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInFastPeriod = optInFastPeriod;
  sp.optInSlowPeriod = optInSlowPeriod;
  sp.optInSignalPeriod = optInSignalPeriod;
  sp.sumFast = sumFast;
  sp.sumSlow = sumSlow;
  sp.sumSignal = sumSignal;
  sp.oscBuffer_Idx = oscBuffer_Idx;
  sp.maxIdx_oscBuffer = maxIdx_oscBuffer;
  sp.fastIntervalMask = (fastInterval - 1) | 0;
  sp.barsUntilFastResidue = ((outIdx + barsUntilFast - 1) & (fastInterval - 1)) | 0;
  sp.slowIntervalMask = (slowInterval - 1) | 0;
  sp.barsUntilSlowResidue = ((outIdx + barsUntilSlow - 1) & (slowInterval - 1)) | 0;
  sp.signalIntervalMask = (signalInterval - 1) | 0;
  sp.advancedCount = 0;
  sp.ringPos_trailingFastIdx = 0;
  sp.ringCap_trailingFastIdx = cap_trailingFastIdx;
  sp.ring_trailingFastIdx_derived = capRing_trailingFastIdx_derived;
  sp.ringPos_trailingSlowIdx = 0;
  sp.ringCap_trailingSlowIdx = cap_trailingSlowIdx;
  sp.ring_trailingSlowIdx_derived = capRing_trailingSlowIdx_derived;
  sp.cb_oscBuffer = oscBuffer;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function acOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): AcStream {
  const sp = AcStream.of();
  const retCode = acOpenImpl(sp, core, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    acRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('AC openAndFill', inHigh.length, startIdx, acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('AC openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  throw streamFailure('AC openAndFill', retCode);
}

/** @internal */
export function acOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
): AcStream {
  const sp = AcStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = acOpenImpl(sp, core, inHigh, inLow, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    acRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('AC open', inHigh.length, startIdx, acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('AC open', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  throw streamFailure('AC open', retCode);
}

/** @internal */
export function acOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  core: Core = Core.DEFAULT,
): AcStream {
  optInFastPeriod = requireInt32('AC open', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('AC open', 'slowPeriod', optInSlowPeriod);
  optInSignalPeriod = requireInt32('AC open', 'signalPeriod', optInSignalPeriod);
  requireArgument('AC open', 'prices.high', inHigh);
  requireHistory('AC open', 'prices.high', inHigh.length);
  requireArgument('AC open', 'prices.low', inLow);
  requireHistoryLength('AC open', 'prices.low', inLow.length, inHigh.length);
  return acOpenInternal(core, float64(inHigh), float64(inLow), 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
}

/** @internal */
export function acOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): AcStream {
  optInFastPeriod = requireInt32('AC openAndFill', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('AC openAndFill', 'slowPeriod', optInSlowPeriod);
  optInSignalPeriod = requireInt32('AC openAndFill', 'signalPeriod', optInSignalPeriod);
  requireArgument('AC openAndFill', 'prices.high', inHigh);
  requireHistory('AC openAndFill', 'prices.high', inHigh.length);
  requireArgument('AC openAndFill', 'prices.low', inLow);
  const guardLookback = acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AC openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardOutLen = openFillCount('AC openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('AC openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('AC openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('AC openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('AC openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('AC openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('AC openAndFill', 'outReal', 'prices.low');
  }
  return acOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live AC stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link ac} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AcOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `acLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { acOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = acOpen({ high, low }, {
 *   fastPeriod: 5,
 *   slowPeriod: 34,
 *   signalPeriod: 5,
 * });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function acOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AcOptions): AcStream {
  requireArgument('AC open', 'prices', prices);
  const o = acOptionsOf('AC open', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AC open', o.core);
  return acOpenPositional(prices.high, prices.low, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
}

/**
 * {@link acOpen} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link ac}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AcOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ac} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `acLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { acOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const { stream, begIdx, values } = acOpenAndFill({ high, low }, {
 *   fastPeriod: 5,
 *   slowPeriod: 34,
 *   signalPeriod: 5,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function acOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AcOptions): AcResult & { stream: AcStream } {
  requireArgument('AC openAndFill', 'prices', prices);
  const o = acOptionsOf('AC openAndFill', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AC openAndFill', o.core);
  const capacity = fillCapacity(acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core), prices.high, prices.low);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = acOpenAndFillPositional(prices.high, prices.low, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
