// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, vidyaLookbackPositional, vidyaOptionsOf } from '../shared/vidya.ts';
import type { VidyaOptions, VidyaResult } from '../shared/vidya.ts';
import type { vidya } from '../batch/vidya.ts';

/**** Streaming API *****/

/**
 * A live VIDYA stream: one value per closed bar, bit-identical to {@link vidya}
 * over the same series. Open it with {@link vidyaOpen} or
 * {@link vidyaOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vidya](https://ta-lib.org/functions/vidya).
 */
export class VidyaStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInCMOPeriod: number = 0;
  /** @internal */
  nullRun: number = 0;
  /** @internal */
  upSum: number = 0;
  /** @internal */
  downSum: number = 0;
  /** @internal */
  prevValue: number = 0;
  /** @internal */
  trailingValue: number = 0;
  /** @internal */
  alpha: number = 0;
  /** @internal */
  prevVIDYA: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  // The first outRangeCount `update` cannot take its fast path at: 0 where a
  // period of 1 leaves the step, else the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): VidyaStream {
    return new VidyaStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link vidya} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('VIDYA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Data on which to compute the average.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeCount >= this.nextEvent) {
      return +vidyaUpdateEvent(this, real);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('VIDYA update', 'real');
    }
    vidyaFastStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Data on which to compute the average.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('VIDYA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let live = 0;
    let sum = 0;
    let diff = 0;
    let up = 0;
    let tempReal = 0;
    let k = 0;
    let cur_outReal = 0;
    let downSum = sp.downSum;
    let nullRun = sp.nullRun;
    let prevVIDYA = sp.prevVIDYA;
    let prevValue = sp.prevValue;
    let upSum = sp.upSum;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    tempReal = inReal;
    diff = tempReal - prevValue;
    prevValue = tempReal;
    up = (diff + Math.abs(diff)) * 0.5;
    upSum += up;
    downSum += up - diff;
    live = +(!(Math.abs(diff) <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    if (nullRun >= sp.optInCMOPeriod) {
      k = 0.0;
    } else {
      sum = upSum + downSum;
      diff = Math.abs(upSum - downSum);
      if (sum > diff) {
        k = sp.alpha * (100.0 * diff / sum / 100.0);
      } else if (sum > 0.0) {
        k = 100.0 * diff / sum / 100.0;
        if (k > 1.0) {
          k = 1.0;
        }
        k = sp.alpha * k;
      } else {
        k = 0.0;
      }
    }
    prevVIDYA = fma(prevValue - prevVIDYA, k, prevVIDYA);
    cur_outReal = prevVIDYA;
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
  clone(): VidyaStream {
    const c = new VidyaStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInCMOPeriod = this.optInCMOPeriod;
    c.nullRun = this.nullRun;
    c.upSum = this.upSum;
    c.downSum = this.downSum;
    c.prevValue = this.prevValue;
    c.trailingValue = this.trailingValue;
    c.alpha = this.alpha;
    c.prevVIDYA = this.prevVIDYA;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_inReal = this.ring_trailingIdx_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function vidyaUpdateEvent(sp: VidyaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('VIDYA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('VIDYA update', 'real');
  }
  vidyaStepImpl(sp, real);
  sp.outRangeCount++;
  return sp.cur_outReal;
}

function vidyaFastStepImpl(sp: VidyaStream, inReal: number): void {
  let live = 0;
  let sum = 0;
  let diff = 0;
  let up = 0;
  let tempReal = 0;
  let k = 0;
  let ringPosL_trailingIdx = 0;
  let ringCapL_trailingIdx = 0;
  tempReal = inReal;
  diff = tempReal - sp.prevValue;
  sp.prevValue = tempReal;
  up = (diff + Math.abs(diff)) * 0.5;
  sp.upSum += up;
  sp.downSum += up - diff;
  live = +(!(Math.abs(diff) <= 0.0));
  sp.nullRun = (sp.nullRun + 1) & (live - 1);
  if (sp.nullRun >= sp.optInCMOPeriod) {
    sp.nullRun = sp.optInCMOPeriod;
    sp.upSum = 0.0;
    sp.downSum = 0.0;
    k = 0.0;
  } else {
    sum = sp.upSum + sp.downSum;
    diff = Math.abs(sp.upSum - sp.downSum);
    if (sum > diff) {
      k = sp.alpha * (100.0 * diff / sum / 100.0);
    } else if (sum > 0.0) {
      k = 100.0 * diff / sum / 100.0;
      if (k > 1.0) {
        k = 1.0;
      }
      k = sp.alpha * k;
    } else {
      k = 0.0;
    }
  }
  sp.prevVIDYA = fma(sp.prevValue - sp.prevVIDYA, k, sp.prevVIDYA);
  sp.cur_outReal = sp.prevVIDYA;
  tempReal = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
  diff = tempReal - sp.trailingValue;
  sp.trailingValue = tempReal;
  up = (diff + Math.abs(diff)) * 0.5;
  sp.upSum -= up;
  sp.downSum -= up - diff;
  ringCapL_trailingIdx = sp.ringCap_trailingIdx;
  ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
  ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
  ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
  sp.ringPos_trailingIdx = ringPosL_trailingIdx;
}

function vidyaStepImpl(sp: VidyaStream, inReal: number): void {
  let live = 0;
  let sum = 0;
  let diff = 0;
  let up = 0;
  let tempReal = 0;
  let k = 0;
  let ringPosL_trailingIdx = 0;
  let ringCapL_trailingIdx = 0;
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
    return;
  }
  tempReal = inReal;
  diff = tempReal - sp.prevValue;
  sp.prevValue = tempReal;
  up = (diff + Math.abs(diff)) * 0.5;
  sp.upSum += up;
  sp.downSum += up - diff;
  live = +(!(Math.abs(diff) <= 0.0));
  sp.nullRun = (sp.nullRun + 1) & (live - 1);
  if (sp.nullRun >= sp.optInCMOPeriod) {
    sp.nullRun = sp.optInCMOPeriod;
    sp.upSum = 0.0;
    sp.downSum = 0.0;
    k = 0.0;
  } else {
    sum = sp.upSum + sp.downSum;
    diff = Math.abs(sp.upSum - sp.downSum);
    if (sum > diff) {
      k = sp.alpha * (100.0 * diff / sum / 100.0);
    } else if (sum > 0.0) {
      k = 100.0 * diff / sum / 100.0;
      if (k > 1.0) {
        k = 1.0;
      }
      k = sp.alpha * k;
    } else {
      k = 0.0;
    }
  }
  sp.prevVIDYA = fma(sp.prevValue - sp.prevVIDYA, k, sp.prevVIDYA);
  sp.cur_outReal = sp.prevVIDYA;
  tempReal = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
  diff = tempReal - sp.trailingValue;
  sp.trailingValue = tempReal;
  up = (diff + Math.abs(diff)) * 0.5;
  sp.upSum -= up;
  sp.downSum -= up - diff;
  ringCapL_trailingIdx = sp.ringCap_trailingIdx;
  ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
  ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
  ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
  sp.ringPos_trailingIdx = ringPosL_trailingIdx;
}

function vidyaOpenImpl(
  sp: VidyaStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInCMOPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let outIdx = 0;
  let today = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let nullRun = 0;
  let live = 0;
  let upSum = 0;
  let downSum = 0;
  let sum = 0;
  let diff = 0;
  let up = 0;
  let tempReal = 0;
  let prevValue = 0;
  let trailingValue = 0;
  let alpha = 0;
  let k = 0;
  let prevVIDYA = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 12;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInCMOPeriod === Core.INTEGER_DEFAULT) {
    optInCMOPeriod = 9;
  } else if (optInCMOPeriod < 2 || optInCMOPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1) {
    let fillLb = vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.optInCMOPeriod = optInCMOPeriod;
    sp.nullRun = 0;
    sp.upSum = 0;
    sp.downSum = 0;
    sp.prevValue = 0;
    sp.trailingValue = 0;
    sp.alpha = 0;
    sp.prevVIDYA = 0;
    sp.ringPos_trailingIdx = 0;
    sp.ringCap_trailingIdx = 0;
    sp.ring_trailingIdx_inReal = new Float64Array(1);
    outBegIdx.value = fillLb;
    outNBElement.value = historyLen - fillLb;
    if (outStride === 0) {
      outReal[0] = inReal[historyLen - 1];
    } else {
      for (let fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++) {
        outReal[fillIdx] = inReal[fillLb + fillIdx];
      }
    }
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  alpha = 2.0 / (optInTimePeriod + 1);
  /* The CMO below is TA_CMOU's loop, spelling and nullRun reset included, so
   * that from the first full window on VIDYA equals the composite of TA_CMOU,
   * capped at 100, bit for bit. The recursion is seeded on the window's first
   * price and steps through the warm-up with the CMO of the changes seen so far. The
   * unstable period enters it that many bars before startIdx.
   *
   * |CMO| cannot exceed 100 in exact arithmetic, but the sums drift once the
   * changes shrink below their rounding, so the ratio is capped at 1. While
   * sum > |up - down| it needs no cap, and the hot arm pays no extra test.
   */
  today = startIdx - lookbackTotal;
  trailingIdx = today + 1;
  prevValue = inReal[today];
  trailingValue = prevValue;
  prevVIDYA = prevValue;
  upSum = 0.0;
  downSum = 0.0;
  nullRun = 0;
  for (i = 0; i < optInCMOPeriod; i += 1) {
    today += 1;
    tempReal = inReal[today];
    diff = tempReal - prevValue;
    prevValue = tempReal;
    up = (diff + Math.abs(diff)) * 0.5;
    upSum += up;
    downSum += up - diff;
    live = +(!(Math.abs(diff) <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    sum = upSum + downSum;
    if (sum > 0.0) {
      k = alpha * (Math.abs(100.0 * (upSum - downSum) / sum) / 100.0);
    } else {
      k = 0.0;
    }
    {
      const _a: number = prevValue - prevVIDYA, _b: number = k, _c: number = prevVIDYA;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevVIDYA = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
  }
  /* Each bar below drops the change that leaves the window after its own
   * update, ready for the next bar, as in TA_CMOU.
   */
  tempReal = inReal[trailingIdx];
  diff = tempReal - trailingValue;
  trailingValue = tempReal;
  trailingIdx += 1;
  up = (diff + Math.abs(diff)) * 0.5;
  upSum -= up;
  downSum -= up - diff;
  today += 1;
  /* Skip the unstable period: the whole computation, nothing written. */
  while (today <= startIdx) {
    tempReal = inReal[today];
    diff = tempReal - prevValue;
    prevValue = tempReal;
    up = (diff + Math.abs(diff)) * 0.5;
    upSum += up;
    downSum += up - diff;
    live = +(!(Math.abs(diff) <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    if (nullRun >= optInCMOPeriod) {
      nullRun = optInCMOPeriod;
      upSum = 0.0;
      downSum = 0.0;
      k = 0.0;
    } else {
      sum = upSum + downSum;
      diff = Math.abs(upSum - downSum);
      if (sum > diff) {
        k = alpha * (100.0 * diff / sum / 100.0);
      } else if (sum > 0.0) {
        k = 100.0 * diff / sum / 100.0;
        if (k > 1.0) {
          k = 1.0;
        }
        k = alpha * k;
      } else {
        k = 0.0;
      }
    }
    {
      const _a: number = prevValue - prevVIDYA, _b: number = k, _c: number = prevVIDYA;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevVIDYA = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    tempReal = inReal[trailingIdx];
    diff = tempReal - trailingValue;
    trailingValue = tempReal;
    trailingIdx += 1;
    up = (diff + Math.abs(diff)) * 0.5;
    upSum -= up;
    downSum -= up - diff;
    today += 1;
  }
  outReal[((0 * outStride) | 0)] = prevVIDYA;
  outIdx = 1;
  while (today <= endIdx) {
    tempReal = inReal[today];
    diff = tempReal - prevValue;
    prevValue = tempReal;
    up = (diff + Math.abs(diff)) * 0.5;
    upSum += up;
    downSum += up - diff;
    live = +(!(Math.abs(diff) <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    if (nullRun >= optInCMOPeriod) {
      nullRun = optInCMOPeriod;
      upSum = 0.0;
      downSum = 0.0;
      k = 0.0;
    } else {
      sum = upSum + downSum;
      diff = Math.abs(upSum - downSum);
      if (sum > diff) {
        k = alpha * (100.0 * diff / sum / 100.0);
      } else if (sum > 0.0) {
        k = 100.0 * diff / sum / 100.0;
        if (k > 1.0) {
          k = 1.0;
        }
        k = alpha * k;
      } else {
        k = 0.0;
      }
    }
    {
      const _a: number = prevValue - prevVIDYA, _b: number = k, _c: number = prevVIDYA;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevVIDYA = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    outReal[((outIdx++ * outStride) | 0)] = prevVIDYA;
    tempReal = inReal[trailingIdx];
    diff = tempReal - trailingValue;
    trailingValue = tempReal;
    trailingIdx += 1;
    up = (diff + Math.abs(diff)) * 0.5;
    upSum -= up;
    downSum -= up - diff;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_trailingIdx = today - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inReal = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inReal.set(inReal.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInCMOPeriod = optInCMOPeriod;
  sp.nullRun = nullRun;
  sp.upSum = upSum;
  sp.downSum = downSum;
  sp.prevValue = prevValue;
  sp.trailingValue = trailingValue;
  sp.alpha = alpha;
  sp.prevVIDYA = prevVIDYA;
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function vidyaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInCMOPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): VidyaStream {
  const sp = VidyaStream.of(core);
  const retCode = vidyaOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInCMOPeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VIDYA openAndFill', inReal.length, startIdx, vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core) < 0) {
    throw rejectedParams('VIDYA openAndFill', PARAM_RANGES, optInTimePeriod, optInCMOPeriod);
  }
  throw streamFailure('VIDYA openAndFill', retCode);
}

/** @internal */
export function vidyaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInCMOPeriod: number,
): VidyaStream {
  const sp = VidyaStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = vidyaOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInCMOPeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VIDYA open', inReal.length, startIdx, vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core) < 0) {
    throw rejectedParams('VIDYA open', PARAM_RANGES, optInTimePeriod, optInCMOPeriod);
  }
  throw streamFailure('VIDYA open', retCode);
}

/** @internal */
export function vidyaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInCMOPeriod: number,
  core: Core = Core.DEFAULT,
): VidyaStream {
  optInTimePeriod = requireInt32('VIDYA open', 'timePeriod', optInTimePeriod);
  optInCMOPeriod = requireInt32('VIDYA open', 'cmoPeriod', optInCMOPeriod);
  requireArgument('VIDYA open', 'real', inReal);
  requireHistory('VIDYA open', 'real', inReal.length);
  return vidyaOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInCMOPeriod);
}

/** @internal */
export function vidyaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInCMOPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): VidyaStream {
  optInTimePeriod = requireInt32('VIDYA openAndFill', 'timePeriod', optInTimePeriod);
  optInCMOPeriod = requireInt32('VIDYA openAndFill', 'cmoPeriod', optInCMOPeriod);
  requireArgument('VIDYA openAndFill', 'real', inReal);
  requireHistory('VIDYA openAndFill', 'real', inReal.length);
  const guardLookback = vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VIDYA openAndFill', PARAM_RANGES, optInTimePeriod, optInCMOPeriod);
  }
  const guardOutLen = openFillCount('VIDYA openAndFill', inReal.length, guardLookback);
  requireOutput('VIDYA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('VIDYA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('VIDYA openAndFill', 'outReal', 'real');
  }
  return vidyaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInCMOPeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live VIDYA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link vidya} there.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VidyaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vidyaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { vidyaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = vidyaOpen(series, { timePeriod: 12, cmoPeriod: 9 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function vidyaOpen(real: ArrayLike<number>, options?: VidyaOptions): VidyaStream {
  const o = vidyaOptionsOf('VIDYA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInCMOPeriod = orDefault(o.cmoPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VIDYA open', o.core);
  return vidyaOpenPositional(real, optInTimePeriod, optInCMOPeriod, core);
}

/**
 * {@link vidyaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link vidya}.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link VidyaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link vidya} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vidyaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { vidyaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = vidyaOpenAndFill(series, {
 *   timePeriod: 12,
 *   cmoPeriod: 9,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function vidyaOpenAndFill(real: ArrayLike<number>, options?: VidyaOptions): VidyaResult & { stream: VidyaStream } {
  const o = vidyaOptionsOf('VIDYA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInCMOPeriod = orDefault(o.cmoPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VIDYA openAndFill', o.core);
  const capacity = fillCapacity(vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = vidyaOpenAndFillPositional(real, optInTimePeriod, optInCMOPeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function vidyaStepTape(sp: VidyaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let live = 0;
  let sum = 0;
  let diff = 0;
  let up = 0;
  let tempReal = 0;
  let k = 0;
  tempReal = inReal;
  diff = tempReal - sp.prevValue;
  sp.prevValue = tempReal;
  up = (diff + Math.abs(diff)) * 0.5;
  sp.upSum += up;
  sp.downSum += up - diff;
  live = +(!(Math.abs(diff) <= 0.0));
  sp.nullRun = (sp.nullRun + 1) & (live - 1);
  if (sp.nullRun >= sp.optInCMOPeriod) {
    sp.nullRun = sp.optInCMOPeriod;
    sp.upSum = 0.0;
    sp.downSum = 0.0;
    k = 0.0;
  } else {
    sum = sp.upSum + sp.downSum;
    diff = Math.abs(sp.upSum - sp.downSum);
    if (sum > diff) {
      k = sp.alpha * (100.0 * diff / sum / 100.0);
    } else if (sum > 0.0) {
      k = 100.0 * diff / sum / 100.0;
      if (k > 1.0) {
        k = 1.0;
      }
      k = sp.alpha * k;
    } else {
      k = 0.0;
    }
  }
  sp.prevVIDYA = fma(sp.prevValue - sp.prevVIDYA, k, sp.prevVIDYA);
  sp.cur_outReal = sp.prevVIDYA;
  tempReal = tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask];
  diff = tempReal - sp.trailingValue;
  sp.trailingValue = tempReal;
  up = (diff + Math.abs(diff)) * 0.5;
  sp.upSum -= up;
  sp.downSum -= up - diff;
  sp.outRangeCount++;
  return sp.cur_outReal;
}

/** @internal */
export function vidyaPeekTape(sp: VidyaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  let live = 0;
  let sum = 0;
  let diff = 0;
  let up = 0;
  let tempReal = 0;
  let k = 0;
  let cur_outReal = 0;
  let downSum = sp.downSum;
  let nullRun = sp.nullRun;
  let prevVIDYA = sp.prevVIDYA;
  let prevValue = sp.prevValue;
  let upSum = sp.upSum;
  tempReal = inReal;
  diff = tempReal - prevValue;
  prevValue = tempReal;
  up = (diff + Math.abs(diff)) * 0.5;
  upSum += up;
  downSum += up - diff;
  live = +(!(Math.abs(diff) <= 0.0));
  nullRun = (nullRun + 1) & (live - 1);
  if (nullRun >= sp.optInCMOPeriod) {
    k = 0.0;
  } else {
    sum = upSum + downSum;
    diff = Math.abs(upSum - downSum);
    if (sum > diff) {
      k = sp.alpha * (100.0 * diff / sum / 100.0);
    } else if (sum > 0.0) {
      k = 100.0 * diff / sum / 100.0;
      if (k > 1.0) {
        k = 1.0;
      }
      k = sp.alpha * k;
    } else {
      k = 0.0;
    }
  }
  prevVIDYA = fma(prevValue - prevVIDYA, k, prevVIDYA);
  cur_outReal = prevVIDYA;
  return cur_outReal;
}

/** @internal */
export function vidyaTapeDetach(sp: VidyaStream): number {
  let reach = 0;
  sp.ring_trailingIdx_inReal = new Float64Array(0);
  if (sp.ringCap_trailingIdx > reach) {
    reach = sp.ringCap_trailingIdx;
  }
  return reach;
}
