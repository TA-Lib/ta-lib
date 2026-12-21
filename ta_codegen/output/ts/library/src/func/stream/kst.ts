// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, kstLookbackPositional, kstOptionsOf } from '../shared/kst.ts';
import type { KstOptions, KstResult } from '../shared/kst.ts';
import type { kst } from '../batch/kst.ts';

/**** Streaming API *****/

/* Using kst_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

/**
 * A live KST stream: one value per closed bar, bit-identical to {@link kst} over
 * the same series. Open it with {@link kstOpen} or {@link kstOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kst](https://ta-lib.org/functions/kst).
 */
export class KstStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInROC1Period: number = 0;
  /** @internal */
  optInROC2Period: number = 0;
  /** @internal */
  optInROC3Period: number = 0;
  /** @internal */
  optInROC4Period: number = 0;
  /** @internal */
  optInSMA1Period: number = 0;
  /** @internal */
  optInSMA2Period: number = 0;
  /** @internal */
  optInSMA3Period: number = 0;
  /** @internal */
  optInSMA4Period: number = 0;
  /** @internal */
  optInSignalPeriod: number = 0;
  /** @internal */
  total1: number = 0;
  /** @internal */
  total2: number = 0;
  /** @internal */
  total3: number = 0;
  /** @internal */
  total4: number = 0;
  /** @internal */
  sigTotal: number = 0;
  /** @internal */
  ring1_Idx: number = 0;
  /** @internal */
  ring2_Idx: number = 0;
  /** @internal */
  ring3_Idx: number = 0;
  /** @internal */
  ring4_Idx: number = 0;
  /** @internal */
  sigRing_Idx: number = 0;
  /** @internal */
  maxIdx_ring1: number = 0;
  /** @internal */
  maxIdx_ring2: number = 0;
  /** @internal */
  maxIdx_ring3: number = 0;
  /** @internal */
  maxIdx_ring4: number = 0;
  /** @internal */
  maxIdx_sigRing: number = 0;
  /** @internal */
  interval1Mask: number = 0;
  /** @internal */
  barsUntil1Residue: number = 0;
  /** @internal */
  interval2Mask: number = 0;
  /** @internal */
  barsUntil2Residue: number = 0;
  /** @internal */
  interval3Mask: number = 0;
  /** @internal */
  barsUntil3Residue: number = 0;
  /** @internal */
  interval4Mask: number = 0;
  /** @internal */
  barsUntil4Residue: number = 0;
  /** @internal */
  sigIntervalMask: number = 0;
  /** @internal */
  advancedCount: number = 0;
  /** @internal */
  ringPos_den1: number = 0;
  /** @internal */
  ringCap_den1: number = 0;
  /** @internal */
  ring_den1_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  ringPos_den2: number = 0;
  /** @internal */
  ringCap_den2: number = 0;
  /** @internal */
  ring_den2_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  ringPos_den3: number = 0;
  /** @internal */
  ringCap_den3: number = 0;
  /** @internal */
  ring_den3_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  ringPos_den4: number = 0;
  /** @internal */
  ringCap_den4: number = 0;
  /** @internal */
  ring_den4_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cb_ring1: Float64Array = new Float64Array(1);
  /** @internal */
  cb_ring2: Float64Array = new Float64Array(1);
  /** @internal */
  cb_ring3: Float64Array = new Float64Array(1);
  /** @internal */
  cb_ring4: Float64Array = new Float64Array(1);
  /** @internal */
  cb_sigRing: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outKST: number = 0;
  /** @internal */
  cur_outKSTSignal: number = 0;
  // The first outRangeCount `update` cannot take its fast path at: the step
  // to it lands on a re-sum, or it is the ceiling.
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
  static of(core: Core): KstStream {
    return new KstStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link kst} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('KST advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
    this.advancedCount++;
    if (this.outRangeBegIdx + this.nextEvent <= Core.INDEX_MAX) {
      this.nextEvent++;
    }
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param real - The bar's `real` value: Source price series (canonically the
   *   close)
   * @param out - Receives the outputs and is returned; a new {@link KstOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(real: number, out?: KstOut): KstOut {
    if (this.outRangeCount >= this.nextEvent) {
      return kstUpdateEvent(this, real, out);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KST update', 'KstOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('KST update', 'real');
    }
    kstStepImpl(this, real);
    this.outRangeCount++;
    if (out === undefined) {
      out = new KstOut();
    }
    out.outKst = this.cur_outKST;
    out.outKstSignal = this.cur_outKSTSignal;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price series (canonically the
   *   close)
   * @param out - Receives the outputs and is returned; a new {@link KstOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(real: number, out?: KstOut): KstOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KST peek', 'KstOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('KST peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let prior = 0;
    let roc = 0;
    let kst = 0;
    let sig = 0;
    let sum = 0;
    let rcma1 = 0;
    let rcma2 = 0;
    let rcma3 = 0;
    let rcma4 = 0;
    let cur_outKST = 0;
    let cur_outKSTSignal = 0;
    let ring1_Idx = sp.ring1_Idx;
    let ring2_Idx = sp.ring2_Idx;
    let ring3_Idx = sp.ring3_Idx;
    let ring4_Idx = sp.ring4_Idx;
    let sigRing_Idx = sp.sigRing_Idx;
    let sigTotal = sp.sigTotal;
    let total1 = sp.total1;
    let total2 = sp.total2;
    let total3 = sp.total3;
    let total4 = sp.total4;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkSlot1 = -1;
    let pkVal1 = 0;
    let pkSlot2 = -1;
    let pkVal2 = 0;
    let pkSlot3 = -1;
    let pkVal3 = 0;
    if (sp.ringCap_den1 === 0) {
      pkSlot0 = 0;
      pkVal0 = inReal;
    }
    if (sp.ringCap_den2 === 0) {
      pkSlot1 = 0;
      pkVal1 = inReal;
    }
    if (sp.ringCap_den3 === 0) {
      pkSlot2 = 0;
      pkVal2 = inReal;
    }
    if (sp.ringCap_den4 === 0) {
      pkSlot3 = 0;
      pkVal3 = inReal;
    }
    prior = (sp.ringPos_den1 !== pkSlot0) ? sp.ring_den1_inReal[sp.ringPos_den1] : pkVal0;
    roc = (prior !== 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
    sum = total1 + (roc - sp.cb_ring1[ring1_Idx]);
    rcma1 = (sp.optInSMA1Period === 1) ? roc : sum / sp.optInSMA1Period;
    prior = (sp.ringPos_den2 !== pkSlot1) ? sp.ring_den2_inReal[sp.ringPos_den2] : pkVal1;
    roc = (prior !== 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
    sum = total2 + (roc - sp.cb_ring2[ring2_Idx]);
    rcma2 = (sp.optInSMA2Period === 1) ? roc : sum / sp.optInSMA2Period;
    prior = (sp.ringPos_den3 !== pkSlot2) ? sp.ring_den3_inReal[sp.ringPos_den3] : pkVal2;
    roc = (prior !== 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
    sum = total3 + (roc - sp.cb_ring3[ring3_Idx]);
    rcma3 = (sp.optInSMA3Period === 1) ? roc : sum / sp.optInSMA3Period;
    prior = (sp.ringPos_den4 !== pkSlot3) ? sp.ring_den4_inReal[sp.ringPos_den4] : pkVal3;
    roc = (prior !== 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
    sum = total4 + (roc - sp.cb_ring4[ring4_Idx]);
    rcma4 = (sp.optInSMA4Period === 1) ? roc : sum / sp.optInSMA4Period;
    let _fma0: number;
    {
      const _a: number = 3.0, _b: number = rcma3, _c: number = rcma1 + 2.0 * rcma2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma0 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    kst = _fma0 + 4.0 * rcma4;
    sum = sigTotal + (kst - sp.cb_sigRing[sigRing_Idx]);
    sig = (sp.optInSignalPeriod === 1) ? kst : sum / sp.optInSignalPeriod;
    cur_outKST = kst;
    cur_outKSTSignal = sig;
    if (out === undefined) {
      out = new KstOut();
    }
    out.outKst = cur_outKST;
    out.outKstSignal = cur_outKSTSignal;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link KstOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: KstOut): KstOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KST value', 'KstOut');
    }
    if (out === undefined) {
      out = new KstOut();
    }
    out.outKst = this.cur_outKST;
    out.outKstSignal = this.cur_outKSTSignal;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): KstStream {
    const c = new KstStream(this.core);
    c.optInROC1Period = this.optInROC1Period;
    c.optInROC2Period = this.optInROC2Period;
    c.optInROC3Period = this.optInROC3Period;
    c.optInROC4Period = this.optInROC4Period;
    c.optInSMA1Period = this.optInSMA1Period;
    c.optInSMA2Period = this.optInSMA2Period;
    c.optInSMA3Period = this.optInSMA3Period;
    c.optInSMA4Period = this.optInSMA4Period;
    c.optInSignalPeriod = this.optInSignalPeriod;
    c.total1 = this.total1;
    c.total2 = this.total2;
    c.total3 = this.total3;
    c.total4 = this.total4;
    c.sigTotal = this.sigTotal;
    c.ring1_Idx = this.ring1_Idx;
    c.ring2_Idx = this.ring2_Idx;
    c.ring3_Idx = this.ring3_Idx;
    c.ring4_Idx = this.ring4_Idx;
    c.sigRing_Idx = this.sigRing_Idx;
    c.maxIdx_ring1 = this.maxIdx_ring1;
    c.maxIdx_ring2 = this.maxIdx_ring2;
    c.maxIdx_ring3 = this.maxIdx_ring3;
    c.maxIdx_ring4 = this.maxIdx_ring4;
    c.maxIdx_sigRing = this.maxIdx_sigRing;
    c.interval1Mask = this.interval1Mask;
    c.barsUntil1Residue = this.barsUntil1Residue;
    c.interval2Mask = this.interval2Mask;
    c.barsUntil2Residue = this.barsUntil2Residue;
    c.interval3Mask = this.interval3Mask;
    c.barsUntil3Residue = this.barsUntil3Residue;
    c.interval4Mask = this.interval4Mask;
    c.barsUntil4Residue = this.barsUntil4Residue;
    c.sigIntervalMask = this.sigIntervalMask;
    c.advancedCount = this.advancedCount;
    c.ringPos_den1 = this.ringPos_den1;
    c.ringCap_den1 = this.ringCap_den1;
    c.ring_den1_inReal = this.ring_den1_inReal.slice();
    c.ringPos_den2 = this.ringPos_den2;
    c.ringCap_den2 = this.ringCap_den2;
    c.ring_den2_inReal = this.ring_den2_inReal.slice();
    c.ringPos_den3 = this.ringPos_den3;
    c.ringCap_den3 = this.ringCap_den3;
    c.ring_den3_inReal = this.ring_den3_inReal.slice();
    c.ringPos_den4 = this.ringPos_den4;
    c.ringCap_den4 = this.ringCap_den4;
    c.ring_den4_inReal = this.ring_den4_inReal.slice();
    c.cb_ring1 = this.cb_ring1.slice();
    c.cb_ring2 = this.cb_ring2.slice();
    c.cb_ring3 = this.cb_ring3.slice();
    c.cb_ring4 = this.cb_ring4.slice();
    c.cb_sigRing = this.cb_sigRing.slice();
    c.cur_outKST = this.cur_outKST;
    c.cur_outKSTSignal = this.cur_outKSTSignal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one KST bar, as `update`, `peek` and `value` return them. Passed
 * back to one of them, it is filled and returned again, so no result object is
 * created; it holds its values until the next call that writes it. A new one holds
 * `NaN`.
 */
export class KstOut {
  /** Know Sure Thing line. */
  outKst: number = NaN;
  /** Simple moving average of the line. */
  outKstSignal: number = NaN;
}

function kstRunEvents(sp: KstStream): void {
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (((sp.outRangeCount - sp.advancedCount) & sp.interval1Mask) === sp.barsUntil1Residue) {
    sp.total1 = kstRefresh(sp);
  }
  let next = sp.outRangeCount + ((sp.barsUntil1Residue + sp.advancedCount - sp.outRangeCount - 1) & sp.interval1Mask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  if (((sp.outRangeCount - sp.advancedCount) & sp.interval2Mask) === sp.barsUntil2Residue) {
    sp.total2 = kstRefresh2(sp);
  }
  next = sp.outRangeCount + ((sp.barsUntil2Residue + sp.advancedCount - sp.outRangeCount - 1) & sp.interval2Mask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  if (((sp.outRangeCount - sp.advancedCount) & sp.interval3Mask) === sp.barsUntil3Residue) {
    sp.total3 = kstRefresh3(sp);
  }
  next = sp.outRangeCount + ((sp.barsUntil3Residue + sp.advancedCount - sp.outRangeCount - 1) & sp.interval3Mask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  if (((sp.outRangeCount - sp.advancedCount) & sp.interval4Mask) === sp.barsUntil4Residue) {
    sp.total4 = kstRefresh4(sp);
  }
  next = sp.outRangeCount + ((sp.barsUntil4Residue + sp.advancedCount - sp.outRangeCount - 1) & sp.interval4Mask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  if (((sp.outRangeCount - sp.advancedCount) & sp.sigIntervalMask) === 0) {
    sp.sigTotal = kstRefresh5(sp);
  }
  next = sp.outRangeCount + ((sp.advancedCount - sp.outRangeCount - 1) & sp.sigIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  sp.nextEvent = nextEvent;
}

function kstUpdateEvent(sp: KstStream, real: number, out?: KstOut): KstOut {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('KST update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('KST update', 'KstOut');
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('KST update', 'real');
  }
  kstStepImpl(sp, real);
  sp.outRangeCount++;
  kstRunEvents(sp);
  if (out === undefined) {
    out = new KstOut();
  }
  out.outKst = sp.cur_outKST;
  out.outKstSignal = sp.cur_outKSTSignal;
  return out;
}

function kstRefresh(sp: KstStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = sp.cb_ring1[sp.ring1_Idx];
  t1 = 0.0;
  t2 = 0.0;
  t3 = 0.0;
  j = sp.ring1_Idx + 1;
  while (j + 3 < sp.optInSMA1Period) {
    t1 += sp.cb_ring1[j];
    t2 += sp.cb_ring1[j + 1];
    t3 += sp.cb_ring1[j + 2];
    t0 += sp.cb_ring1[j + 3];
    j += 4;
  }
  if (j < sp.optInSMA1Period) {
    t1 += sp.cb_ring1[j];
  }
  if (j + 1 < sp.optInSMA1Period) {
    t2 += sp.cb_ring1[j + 1];
  }
  if (j + 2 < sp.optInSMA1Period) {
    t3 += sp.cb_ring1[j + 2];
  }
  for (j = (sp.optInSMA1Period - sp.ring1_Idx) & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  j = 0;
  while (j + 3 < sp.ring1_Idx) {
    t0 += sp.cb_ring1[j];
    t1 += sp.cb_ring1[j + 1];
    t2 += sp.cb_ring1[j + 2];
    t3 += sp.cb_ring1[j + 3];
    j += 4;
  }
  if (j < sp.ring1_Idx) {
    t0 += sp.cb_ring1[j];
  }
  if (j + 1 < sp.ring1_Idx) {
    t1 += sp.cb_ring1[j + 1];
  }
  if (j + 2 < sp.ring1_Idx) {
    t2 += sp.cb_ring1[j + 2];
  }
  for (j = sp.ring1_Idx & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function kstRefresh2(sp: KstStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = sp.cb_ring2[sp.ring2_Idx];
  t1 = 0.0;
  t2 = 0.0;
  t3 = 0.0;
  j = sp.ring2_Idx + 1;
  while (j + 3 < sp.optInSMA2Period) {
    t1 += sp.cb_ring2[j];
    t2 += sp.cb_ring2[j + 1];
    t3 += sp.cb_ring2[j + 2];
    t0 += sp.cb_ring2[j + 3];
    j += 4;
  }
  if (j < sp.optInSMA2Period) {
    t1 += sp.cb_ring2[j];
  }
  if (j + 1 < sp.optInSMA2Period) {
    t2 += sp.cb_ring2[j + 1];
  }
  if (j + 2 < sp.optInSMA2Period) {
    t3 += sp.cb_ring2[j + 2];
  }
  for (j = (sp.optInSMA2Period - sp.ring2_Idx) & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  j = 0;
  while (j + 3 < sp.ring2_Idx) {
    t0 += sp.cb_ring2[j];
    t1 += sp.cb_ring2[j + 1];
    t2 += sp.cb_ring2[j + 2];
    t3 += sp.cb_ring2[j + 3];
    j += 4;
  }
  if (j < sp.ring2_Idx) {
    t0 += sp.cb_ring2[j];
  }
  if (j + 1 < sp.ring2_Idx) {
    t1 += sp.cb_ring2[j + 1];
  }
  if (j + 2 < sp.ring2_Idx) {
    t2 += sp.cb_ring2[j + 2];
  }
  for (j = sp.ring2_Idx & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function kstRefresh3(sp: KstStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = sp.cb_ring3[sp.ring3_Idx];
  t1 = 0.0;
  t2 = 0.0;
  t3 = 0.0;
  j = sp.ring3_Idx + 1;
  while (j + 3 < sp.optInSMA3Period) {
    t1 += sp.cb_ring3[j];
    t2 += sp.cb_ring3[j + 1];
    t3 += sp.cb_ring3[j + 2];
    t0 += sp.cb_ring3[j + 3];
    j += 4;
  }
  if (j < sp.optInSMA3Period) {
    t1 += sp.cb_ring3[j];
  }
  if (j + 1 < sp.optInSMA3Period) {
    t2 += sp.cb_ring3[j + 1];
  }
  if (j + 2 < sp.optInSMA3Period) {
    t3 += sp.cb_ring3[j + 2];
  }
  for (j = (sp.optInSMA3Period - sp.ring3_Idx) & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  j = 0;
  while (j + 3 < sp.ring3_Idx) {
    t0 += sp.cb_ring3[j];
    t1 += sp.cb_ring3[j + 1];
    t2 += sp.cb_ring3[j + 2];
    t3 += sp.cb_ring3[j + 3];
    j += 4;
  }
  if (j < sp.ring3_Idx) {
    t0 += sp.cb_ring3[j];
  }
  if (j + 1 < sp.ring3_Idx) {
    t1 += sp.cb_ring3[j + 1];
  }
  if (j + 2 < sp.ring3_Idx) {
    t2 += sp.cb_ring3[j + 2];
  }
  for (j = sp.ring3_Idx & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function kstRefresh4(sp: KstStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = sp.cb_ring4[sp.ring4_Idx];
  t1 = 0.0;
  t2 = 0.0;
  t3 = 0.0;
  j = sp.ring4_Idx + 1;
  while (j + 3 < sp.optInSMA4Period) {
    t1 += sp.cb_ring4[j];
    t2 += sp.cb_ring4[j + 1];
    t3 += sp.cb_ring4[j + 2];
    t0 += sp.cb_ring4[j + 3];
    j += 4;
  }
  if (j < sp.optInSMA4Period) {
    t1 += sp.cb_ring4[j];
  }
  if (j + 1 < sp.optInSMA4Period) {
    t2 += sp.cb_ring4[j + 1];
  }
  if (j + 2 < sp.optInSMA4Period) {
    t3 += sp.cb_ring4[j + 2];
  }
  for (j = (sp.optInSMA4Period - sp.ring4_Idx) & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  j = 0;
  while (j + 3 < sp.ring4_Idx) {
    t0 += sp.cb_ring4[j];
    t1 += sp.cb_ring4[j + 1];
    t2 += sp.cb_ring4[j + 2];
    t3 += sp.cb_ring4[j + 3];
    j += 4;
  }
  if (j < sp.ring4_Idx) {
    t0 += sp.cb_ring4[j];
  }
  if (j + 1 < sp.ring4_Idx) {
    t1 += sp.cb_ring4[j + 1];
  }
  if (j + 2 < sp.ring4_Idx) {
    t2 += sp.cb_ring4[j + 2];
  }
  for (j = sp.ring4_Idx & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function kstRefresh5(sp: KstStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = sp.cb_sigRing[sp.sigRing_Idx];
  t1 = 0.0;
  t2 = 0.0;
  t3 = 0.0;
  j = sp.sigRing_Idx + 1;
  while (j + 3 < sp.optInSignalPeriod) {
    t1 += sp.cb_sigRing[j];
    t2 += sp.cb_sigRing[j + 1];
    t3 += sp.cb_sigRing[j + 2];
    t0 += sp.cb_sigRing[j + 3];
    j += 4;
  }
  if (j < sp.optInSignalPeriod) {
    t1 += sp.cb_sigRing[j];
  }
  if (j + 1 < sp.optInSignalPeriod) {
    t2 += sp.cb_sigRing[j + 1];
  }
  if (j + 2 < sp.optInSignalPeriod) {
    t3 += sp.cb_sigRing[j + 2];
  }
  for (j = (sp.optInSignalPeriod - sp.sigRing_Idx) & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  j = 0;
  while (j + 3 < sp.sigRing_Idx) {
    t0 += sp.cb_sigRing[j];
    t1 += sp.cb_sigRing[j + 1];
    t2 += sp.cb_sigRing[j + 2];
    t3 += sp.cb_sigRing[j + 3];
    j += 4;
  }
  if (j < sp.sigRing_Idx) {
    t0 += sp.cb_sigRing[j];
  }
  if (j + 1 < sp.sigRing_Idx) {
    t1 += sp.cb_sigRing[j + 1];
  }
  if (j + 2 < sp.sigRing_Idx) {
    t2 += sp.cb_sigRing[j + 2];
  }
  for (j = sp.sigRing_Idx & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function kstStepImpl(sp: KstStream, inReal: number): void {
  let prior = 0;
  let roc = 0;
  let kst = 0;
  let sig = 0;
  let sum = 0;
  let rcma1 = 0;
  let rcma2 = 0;
  let rcma3 = 0;
  let rcma4 = 0;
  let ringPosL_den1 = 0;
  let ringPosL_den2 = 0;
  let ringPosL_den3 = 0;
  let ringPosL_den4 = 0;
  if (sp.ringCap_den1 === 0) {
    sp.ring_den1_inReal[0] = inReal;
  }
  if (sp.ringCap_den2 === 0) {
    sp.ring_den2_inReal[0] = inReal;
  }
  if (sp.ringCap_den3 === 0) {
    sp.ring_den3_inReal[0] = inReal;
  }
  if (sp.ringCap_den4 === 0) {
    sp.ring_den4_inReal[0] = inReal;
  }
  prior = sp.ring_den1_inReal[sp.ringPos_den1];
  roc = (prior !== 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
  sum = sp.total1 + (roc - sp.cb_ring1[sp.ring1_Idx]);
  sp.total1 = sum;
  rcma1 = (sp.optInSMA1Period === 1) ? roc : sum / sp.optInSMA1Period;
  sp.cb_ring1[sp.ring1_Idx] = roc;
  sp.ring1_Idx = sp.ring1_Idx + 1;
  if (sp.ring1_Idx > sp.maxIdx_ring1) {
    sp.ring1_Idx = 0;
  }
  prior = sp.ring_den2_inReal[sp.ringPos_den2];
  roc = (prior !== 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
  sum = sp.total2 + (roc - sp.cb_ring2[sp.ring2_Idx]);
  sp.total2 = sum;
  rcma2 = (sp.optInSMA2Period === 1) ? roc : sum / sp.optInSMA2Period;
  sp.cb_ring2[sp.ring2_Idx] = roc;
  sp.ring2_Idx = sp.ring2_Idx + 1;
  if (sp.ring2_Idx > sp.maxIdx_ring2) {
    sp.ring2_Idx = 0;
  }
  prior = sp.ring_den3_inReal[sp.ringPos_den3];
  roc = (prior !== 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
  sum = sp.total3 + (roc - sp.cb_ring3[sp.ring3_Idx]);
  sp.total3 = sum;
  rcma3 = (sp.optInSMA3Period === 1) ? roc : sum / sp.optInSMA3Period;
  sp.cb_ring3[sp.ring3_Idx] = roc;
  sp.ring3_Idx = sp.ring3_Idx + 1;
  if (sp.ring3_Idx > sp.maxIdx_ring3) {
    sp.ring3_Idx = 0;
  }
  prior = sp.ring_den4_inReal[sp.ringPos_den4];
  roc = (prior !== 0.0) ? (inReal / prior - 1.0) * 100.0 : 0.0;
  sum = sp.total4 + (roc - sp.cb_ring4[sp.ring4_Idx]);
  sp.total4 = sum;
  rcma4 = (sp.optInSMA4Period === 1) ? roc : sum / sp.optInSMA4Period;
  sp.cb_ring4[sp.ring4_Idx] = roc;
  sp.ring4_Idx = sp.ring4_Idx + 1;
  if (sp.ring4_Idx > sp.maxIdx_ring4) {
    sp.ring4_Idx = 0;
  }
  let _fma1: number;
  {
    const _a: number = 3.0, _b: number = rcma3, _c: number = rcma1 + 2.0 * rcma2;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    _fma1 = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  kst = _fma1 + 4.0 * rcma4;
  sum = sp.sigTotal + (kst - sp.cb_sigRing[sp.sigRing_Idx]);
  sp.sigTotal = sum;
  sig = (sp.optInSignalPeriod === 1) ? kst : sum / sp.optInSignalPeriod;
  sp.cb_sigRing[sp.sigRing_Idx] = kst;
  sp.sigRing_Idx = sp.sigRing_Idx + 1;
  if (sp.sigRing_Idx > sp.maxIdx_sigRing) {
    sp.sigRing_Idx = 0;
  }
  sp.cur_outKST = kst;
  sp.cur_outKSTSignal = sig;
  ringPosL_den1 = sp.ringPos_den1;
  sp.ring_den1_inReal[ringPosL_den1] = inReal;
  ringPosL_den1 = ringPosL_den1 + 1;
  ringPosL_den1 = ringPosL_den1 & (ringPosL_den1 - sp.ringCap_den1 >> 31);
  sp.ringPos_den1 = ringPosL_den1;
  ringPosL_den2 = sp.ringPos_den2;
  sp.ring_den2_inReal[ringPosL_den2] = inReal;
  ringPosL_den2 = ringPosL_den2 + 1;
  ringPosL_den2 = ringPosL_den2 & (ringPosL_den2 - sp.ringCap_den2 >> 31);
  sp.ringPos_den2 = ringPosL_den2;
  ringPosL_den3 = sp.ringPos_den3;
  sp.ring_den3_inReal[ringPosL_den3] = inReal;
  ringPosL_den3 = ringPosL_den3 + 1;
  ringPosL_den3 = ringPosL_den3 & (ringPosL_den3 - sp.ringCap_den3 >> 31);
  sp.ringPos_den3 = ringPosL_den3;
  ringPosL_den4 = sp.ringPos_den4;
  sp.ring_den4_inReal[ringPosL_den4] = inReal;
  ringPosL_den4 = ringPosL_den4 + 1;
  ringPosL_den4 = ringPosL_den4 & (ringPosL_den4 - sp.ringCap_den4 >> 31);
  sp.ringPos_den4 = ringPosL_den4;
}

function kstOpenImpl(
  sp: KstStream,
  inReal: Float64Array,
  startIdx: number,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInSMA1Period: number,
  optInSMA2Period: number,
  optInSMA3Period: number,
  optInSMA4Period: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outKST: Float64Array,
  outKSTSignal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let outIdx = 0;
  let inIdx = 0;
  let lookbackTotal = 0;
  let sigStart = 0;
  let den1 = 0;
  let den2 = 0;
  let den3 = 0;
  let den4 = 0;
  let prior = 0;
  let roc = 0;
  let kst = 0;
  let sig = 0;
  let sum = 0;
  let total1 = 0;
  let total2 = 0;
  let total3 = 0;
  let total4 = 0;
  let sigTotal = 0;
  let rcma1 = 0;
  let rcma2 = 0;
  let rcma3 = 0;
  let rcma4 = 0;
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  let interval1 = 0;
  let interval2 = 0;
  let interval3 = 0;
  let interval4 = 0;
  let sigInterval = 0;
  let barsUntil1 = 0;
  let barsUntil2 = 0;
  let barsUntil3 = 0;
  let barsUntil4 = 0;
  let barsUntilSig = 0;
  let ring1!: Float64Array;
  let ring1_Idx = 0;
  let maxIdx_ring1 = 0;
  let ring2!: Float64Array;
  let ring2_Idx = 0;
  let maxIdx_ring2 = 0;
  let ring3!: Float64Array;
  let ring3_Idx = 0;
  let maxIdx_ring3 = 0;
  let ring4!: Float64Array;
  let ring4_Idx = 0;
  let maxIdx_ring4 = 0;
  let sigRing!: Float64Array;
  let sigRing_Idx = 0;
  let maxIdx_sigRing = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInROC1Period === Core.INTEGER_DEFAULT) {
    optInROC1Period = 10;
  } else if (optInROC1Period < 1 || optInROC1Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC2Period === Core.INTEGER_DEFAULT) {
    optInROC2Period = 15;
  } else if (optInROC2Period < 1 || optInROC2Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC3Period === Core.INTEGER_DEFAULT) {
    optInROC3Period = 20;
  } else if (optInROC3Period < 1 || optInROC3Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC4Period === Core.INTEGER_DEFAULT) {
    optInROC4Period = 30;
  } else if (optInROC4Period < 1 || optInROC4Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSMA1Period === Core.INTEGER_DEFAULT) {
    optInSMA1Period = 10;
  } else if (optInSMA1Period < 1 || optInSMA1Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSMA2Period === Core.INTEGER_DEFAULT) {
    optInSMA2Period = 10;
  } else if (optInSMA2Period < 1 || optInSMA2Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSMA3Period === Core.INTEGER_DEFAULT) {
    optInSMA3Period = 10;
  } else if (optInSMA3Period < 1 || optInSMA3Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSMA4Period === Core.INTEGER_DEFAULT) {
    optInSMA4Period = 15;
  } else if (optInSMA4Period < 1 || optInSMA4Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInSMA1Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  ring1 = new Float64Array(optInSMA1Period);
  maxIdx_ring1 = optInSMA1Period - 1;
  ring1_Idx = 0;
  if (optInSMA2Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  ring2 = new Float64Array(optInSMA2Period);
  maxIdx_ring2 = optInSMA2Period - 1;
  ring2_Idx = 0;
  if (optInSMA3Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  ring3 = new Float64Array(optInSMA3Period);
  maxIdx_ring3 = optInSMA3Period - 1;
  ring3_Idx = 0;
  if (optInSMA4Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  ring4 = new Float64Array(optInSMA4Period);
  maxIdx_ring4 = optInSMA4Period - 1;
  ring4_Idx = 0;
  if (optInSignalPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sigRing = new Float64Array(optInSignalPeriod);
  maxIdx_sigRing = optInSignalPeriod - 1;
  sigRing_Idx = 0;
  sigStart = startIdx - (optInSignalPeriod - 1);
  sigTotal = 0.0;
  total4 = sigTotal;
  total3 = total4;
  total2 = total3;
  total1 = total2;
  inIdx = sigStart - (optInSMA1Period - 1);
  den1 = inIdx - optInROC1Period;
  while (inIdx <= sigStart) {
    prior = inReal[den1];
    den1 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    total1 += roc;
    ring1[ring1_Idx] = roc;
    ring1_Idx++;
    if (ring1_Idx > maxIdx_ring1) {
      ring1_Idx = 0;
    }
    inIdx += 1;
  }
  inIdx = sigStart - (optInSMA2Period - 1);
  den2 = inIdx - optInROC2Period;
  while (inIdx <= sigStart) {
    prior = inReal[den2];
    den2 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    total2 += roc;
    ring2[ring2_Idx] = roc;
    ring2_Idx++;
    if (ring2_Idx > maxIdx_ring2) {
      ring2_Idx = 0;
    }
    inIdx += 1;
  }
  inIdx = sigStart - (optInSMA3Period - 1);
  den3 = inIdx - optInROC3Period;
  while (inIdx <= sigStart) {
    prior = inReal[den3];
    den3 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    total3 += roc;
    ring3[ring3_Idx] = roc;
    ring3_Idx++;
    if (ring3_Idx > maxIdx_ring3) {
      ring3_Idx = 0;
    }
    inIdx += 1;
  }
  inIdx = sigStart - (optInSMA4Period - 1);
  den4 = inIdx - optInROC4Period;
  while (inIdx <= sigStart) {
    prior = inReal[den4];
    den4 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    total4 += roc;
    ring4[ring4_Idx] = roc;
    ring4_Idx++;
    if (ring4_Idx > maxIdx_ring4) {
      ring4_Idx = 0;
    }
    inIdx += 1;
  }
  interval1 = 4096;
  while (interval1 < ((32 * optInSMA1Period) | 0)) {
    interval1 <<= 1;
  }
  interval2 = 4096;
  while (interval2 < ((32 * optInSMA2Period) | 0)) {
    interval2 <<= 1;
  }
  interval3 = 4096;
  while (interval3 < ((32 * optInSMA3Period) | 0)) {
    interval3 <<= 1;
  }
  interval4 = 4096;
  while (interval4 < ((32 * optInSMA4Period) | 0)) {
    interval4 <<= 1;
  }
  sigInterval = 4096;
  while (sigInterval < ((32 * optInSignalPeriod) | 0)) {
    sigInterval <<= 1;
  }
  /* sigStart's bar ends each leg's seed, as in sma.c's stream. */
  rcma1 = total1 / optInSMA1Period;
  rcma2 = total2 / optInSMA2Period;
  rcma3 = total3 / optInSMA3Period;
  rcma4 = total4 / optInSMA4Period;
  inIdx = sigStart;
  kst = fma(3.0, rcma3, rcma1 + 2.0 * rcma2) + 4.0 * rcma4;
  sigTotal += kst;
  sigRing[sigRing_Idx] = kst;
  sigRing_Idx++;
  if (sigRing_Idx > maxIdx_sigRing) {
    sigRing_Idx = 0;
  }
  inIdx += 1;
  barsUntil1 = interval1;
  barsUntil2 = interval2;
  barsUntil3 = interval3;
  barsUntil4 = interval4;
  /* The legs' re-sums count from sigStart, so they run through the bars
   * before the first output too.
   */
  while (inIdx <= startIdx) {
    barsUntil1 -= 1;
    if (barsUntil1 <= 0) {
      barsUntil1 = interval1;
      t0 = ring1[ring1_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = ring1_Idx + 1;
      while (j + 3 < optInSMA1Period) {
        t1 += ring1[j];
        t2 += ring1[j + 1];
        t3 += ring1[j + 2];
        t0 += ring1[j + 3];
        j += 4;
      }
      if (j < optInSMA1Period) {
        t1 += ring1[j];
      }
      if (j + 1 < optInSMA1Period) {
        t2 += ring1[j + 1];
      }
      if (j + 2 < optInSMA1Period) {
        t3 += ring1[j + 2];
      }
      for (j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < ring1_Idx) {
        t0 += ring1[j];
        t1 += ring1[j + 1];
        t2 += ring1[j + 2];
        t3 += ring1[j + 3];
        j += 4;
      }
      if (j < ring1_Idx) {
        t0 += ring1[j];
      }
      if (j + 1 < ring1_Idx) {
        t1 += ring1[j + 1];
      }
      if (j + 2 < ring1_Idx) {
        t2 += ring1[j + 2];
      }
      for (j = ring1_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      total1 = t0 + t1 + (t2 + t3);
    }
    barsUntil2 -= 1;
    if (barsUntil2 <= 0) {
      barsUntil2 = interval2;
      t0 = ring2[ring2_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = ring2_Idx + 1;
      while (j + 3 < optInSMA2Period) {
        t1 += ring2[j];
        t2 += ring2[j + 1];
        t3 += ring2[j + 2];
        t0 += ring2[j + 3];
        j += 4;
      }
      if (j < optInSMA2Period) {
        t1 += ring2[j];
      }
      if (j + 1 < optInSMA2Period) {
        t2 += ring2[j + 1];
      }
      if (j + 2 < optInSMA2Period) {
        t3 += ring2[j + 2];
      }
      for (j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < ring2_Idx) {
        t0 += ring2[j];
        t1 += ring2[j + 1];
        t2 += ring2[j + 2];
        t3 += ring2[j + 3];
        j += 4;
      }
      if (j < ring2_Idx) {
        t0 += ring2[j];
      }
      if (j + 1 < ring2_Idx) {
        t1 += ring2[j + 1];
      }
      if (j + 2 < ring2_Idx) {
        t2 += ring2[j + 2];
      }
      for (j = ring2_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      total2 = t0 + t1 + (t2 + t3);
    }
    barsUntil3 -= 1;
    if (barsUntil3 <= 0) {
      barsUntil3 = interval3;
      t0 = ring3[ring3_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = ring3_Idx + 1;
      while (j + 3 < optInSMA3Period) {
        t1 += ring3[j];
        t2 += ring3[j + 1];
        t3 += ring3[j + 2];
        t0 += ring3[j + 3];
        j += 4;
      }
      if (j < optInSMA3Period) {
        t1 += ring3[j];
      }
      if (j + 1 < optInSMA3Period) {
        t2 += ring3[j + 1];
      }
      if (j + 2 < optInSMA3Period) {
        t3 += ring3[j + 2];
      }
      for (j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < ring3_Idx) {
        t0 += ring3[j];
        t1 += ring3[j + 1];
        t2 += ring3[j + 2];
        t3 += ring3[j + 3];
        j += 4;
      }
      if (j < ring3_Idx) {
        t0 += ring3[j];
      }
      if (j + 1 < ring3_Idx) {
        t1 += ring3[j + 1];
      }
      if (j + 2 < ring3_Idx) {
        t2 += ring3[j + 2];
      }
      for (j = ring3_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      total3 = t0 + t1 + (t2 + t3);
    }
    barsUntil4 -= 1;
    if (barsUntil4 <= 0) {
      barsUntil4 = interval4;
      t0 = ring4[ring4_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = ring4_Idx + 1;
      while (j + 3 < optInSMA4Period) {
        t1 += ring4[j];
        t2 += ring4[j + 1];
        t3 += ring4[j + 2];
        t0 += ring4[j + 3];
        j += 4;
      }
      if (j < optInSMA4Period) {
        t1 += ring4[j];
      }
      if (j + 1 < optInSMA4Period) {
        t2 += ring4[j + 1];
      }
      if (j + 2 < optInSMA4Period) {
        t3 += ring4[j + 2];
      }
      for (j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < ring4_Idx) {
        t0 += ring4[j];
        t1 += ring4[j + 1];
        t2 += ring4[j + 2];
        t3 += ring4[j + 3];
        j += 4;
      }
      if (j < ring4_Idx) {
        t0 += ring4[j];
      }
      if (j + 1 < ring4_Idx) {
        t1 += ring4[j + 1];
      }
      if (j + 2 < ring4_Idx) {
        t2 += ring4[j + 2];
      }
      for (j = ring4_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      total4 = t0 + t1 + (t2 + t3);
    }
    prior = inReal[den1];
    den1 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    sum = total1 + (roc - ring1[ring1_Idx]);
    total1 = sum;
    rcma1 = (optInSMA1Period === 1) ? roc : sum / optInSMA1Period;
    ring1[ring1_Idx] = roc;
    ring1_Idx++;
    if (ring1_Idx > maxIdx_ring1) {
      ring1_Idx = 0;
    }
    prior = inReal[den2];
    den2 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    sum = total2 + (roc - ring2[ring2_Idx]);
    total2 = sum;
    rcma2 = (optInSMA2Period === 1) ? roc : sum / optInSMA2Period;
    ring2[ring2_Idx] = roc;
    ring2_Idx++;
    if (ring2_Idx > maxIdx_ring2) {
      ring2_Idx = 0;
    }
    prior = inReal[den3];
    den3 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    sum = total3 + (roc - ring3[ring3_Idx]);
    total3 = sum;
    rcma3 = (optInSMA3Period === 1) ? roc : sum / optInSMA3Period;
    ring3[ring3_Idx] = roc;
    ring3_Idx++;
    if (ring3_Idx > maxIdx_ring3) {
      ring3_Idx = 0;
    }
    prior = inReal[den4];
    den4 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    sum = total4 + (roc - ring4[ring4_Idx]);
    total4 = sum;
    rcma4 = (optInSMA4Period === 1) ? roc : sum / optInSMA4Period;
    ring4[ring4_Idx] = roc;
    ring4_Idx++;
    if (ring4_Idx > maxIdx_ring4) {
      ring4_Idx = 0;
    }
    let _fma2: number;
    {
      const _a: number = 3.0, _b: number = rcma3, _c: number = rcma1 + 2.0 * rcma2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma2 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    kst = _fma2 + 4.0 * rcma4;
    sigTotal += kst;
    sigRing[sigRing_Idx] = kst;
    sigRing_Idx++;
    if (sigRing_Idx > maxIdx_sigRing) {
      sigRing_Idx = 0;
    }
    inIdx += 1;
  }
  outIdx = 0;
  outKST[((outIdx * outStride) | 0)] = kst;
  outKSTSignal[((outIdx * outStride) | 0)] = (optInSignalPeriod === 1) ? kst : sigTotal / optInSignalPeriod;
  outIdx += 1;
  barsUntilSig = sigInterval;
  while (inIdx <= endIdx) {
    barsUntil1 -= 1;
    if (barsUntil1 <= 0) {
      barsUntil1 = interval1;
      t0 = ring1[ring1_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = ring1_Idx + 1;
      while (j + 3 < optInSMA1Period) {
        t1 += ring1[j];
        t2 += ring1[j + 1];
        t3 += ring1[j + 2];
        t0 += ring1[j + 3];
        j += 4;
      }
      if (j < optInSMA1Period) {
        t1 += ring1[j];
      }
      if (j + 1 < optInSMA1Period) {
        t2 += ring1[j + 1];
      }
      if (j + 2 < optInSMA1Period) {
        t3 += ring1[j + 2];
      }
      for (j = (optInSMA1Period - ring1_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < ring1_Idx) {
        t0 += ring1[j];
        t1 += ring1[j + 1];
        t2 += ring1[j + 2];
        t3 += ring1[j + 3];
        j += 4;
      }
      if (j < ring1_Idx) {
        t0 += ring1[j];
      }
      if (j + 1 < ring1_Idx) {
        t1 += ring1[j + 1];
      }
      if (j + 2 < ring1_Idx) {
        t2 += ring1[j + 2];
      }
      for (j = ring1_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      total1 = t0 + t1 + (t2 + t3);
    }
    barsUntil2 -= 1;
    if (barsUntil2 <= 0) {
      barsUntil2 = interval2;
      t0 = ring2[ring2_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = ring2_Idx + 1;
      while (j + 3 < optInSMA2Period) {
        t1 += ring2[j];
        t2 += ring2[j + 1];
        t3 += ring2[j + 2];
        t0 += ring2[j + 3];
        j += 4;
      }
      if (j < optInSMA2Period) {
        t1 += ring2[j];
      }
      if (j + 1 < optInSMA2Period) {
        t2 += ring2[j + 1];
      }
      if (j + 2 < optInSMA2Period) {
        t3 += ring2[j + 2];
      }
      for (j = (optInSMA2Period - ring2_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < ring2_Idx) {
        t0 += ring2[j];
        t1 += ring2[j + 1];
        t2 += ring2[j + 2];
        t3 += ring2[j + 3];
        j += 4;
      }
      if (j < ring2_Idx) {
        t0 += ring2[j];
      }
      if (j + 1 < ring2_Idx) {
        t1 += ring2[j + 1];
      }
      if (j + 2 < ring2_Idx) {
        t2 += ring2[j + 2];
      }
      for (j = ring2_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      total2 = t0 + t1 + (t2 + t3);
    }
    barsUntil3 -= 1;
    if (barsUntil3 <= 0) {
      barsUntil3 = interval3;
      t0 = ring3[ring3_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = ring3_Idx + 1;
      while (j + 3 < optInSMA3Period) {
        t1 += ring3[j];
        t2 += ring3[j + 1];
        t3 += ring3[j + 2];
        t0 += ring3[j + 3];
        j += 4;
      }
      if (j < optInSMA3Period) {
        t1 += ring3[j];
      }
      if (j + 1 < optInSMA3Period) {
        t2 += ring3[j + 1];
      }
      if (j + 2 < optInSMA3Period) {
        t3 += ring3[j + 2];
      }
      for (j = (optInSMA3Period - ring3_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < ring3_Idx) {
        t0 += ring3[j];
        t1 += ring3[j + 1];
        t2 += ring3[j + 2];
        t3 += ring3[j + 3];
        j += 4;
      }
      if (j < ring3_Idx) {
        t0 += ring3[j];
      }
      if (j + 1 < ring3_Idx) {
        t1 += ring3[j + 1];
      }
      if (j + 2 < ring3_Idx) {
        t2 += ring3[j + 2];
      }
      for (j = ring3_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      total3 = t0 + t1 + (t2 + t3);
    }
    barsUntil4 -= 1;
    if (barsUntil4 <= 0) {
      barsUntil4 = interval4;
      t0 = ring4[ring4_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = ring4_Idx + 1;
      while (j + 3 < optInSMA4Period) {
        t1 += ring4[j];
        t2 += ring4[j + 1];
        t3 += ring4[j + 2];
        t0 += ring4[j + 3];
        j += 4;
      }
      if (j < optInSMA4Period) {
        t1 += ring4[j];
      }
      if (j + 1 < optInSMA4Period) {
        t2 += ring4[j + 1];
      }
      if (j + 2 < optInSMA4Period) {
        t3 += ring4[j + 2];
      }
      for (j = (optInSMA4Period - ring4_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < ring4_Idx) {
        t0 += ring4[j];
        t1 += ring4[j + 1];
        t2 += ring4[j + 2];
        t3 += ring4[j + 3];
        j += 4;
      }
      if (j < ring4_Idx) {
        t0 += ring4[j];
      }
      if (j + 1 < ring4_Idx) {
        t1 += ring4[j + 1];
      }
      if (j + 2 < ring4_Idx) {
        t2 += ring4[j + 2];
      }
      for (j = ring4_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      total4 = t0 + t1 + (t2 + t3);
    }
    barsUntilSig -= 1;
    if (barsUntilSig <= 0) {
      barsUntilSig = sigInterval;
      t0 = sigRing[sigRing_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = sigRing_Idx + 1;
      while (j + 3 < optInSignalPeriod) {
        t1 += sigRing[j];
        t2 += sigRing[j + 1];
        t3 += sigRing[j + 2];
        t0 += sigRing[j + 3];
        j += 4;
      }
      if (j < optInSignalPeriod) {
        t1 += sigRing[j];
      }
      if (j + 1 < optInSignalPeriod) {
        t2 += sigRing[j + 1];
      }
      if (j + 2 < optInSignalPeriod) {
        t3 += sigRing[j + 2];
      }
      for (j = (optInSignalPeriod - sigRing_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < sigRing_Idx) {
        t0 += sigRing[j];
        t1 += sigRing[j + 1];
        t2 += sigRing[j + 2];
        t3 += sigRing[j + 3];
        j += 4;
      }
      if (j < sigRing_Idx) {
        t0 += sigRing[j];
      }
      if (j + 1 < sigRing_Idx) {
        t1 += sigRing[j + 1];
      }
      if (j + 2 < sigRing_Idx) {
        t2 += sigRing[j + 2];
      }
      for (j = sigRing_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sigTotal = t0 + t1 + (t2 + t3);
    }
    prior = inReal[den1];
    den1 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    sum = total1 + (roc - ring1[ring1_Idx]);
    total1 = sum;
    rcma1 = (optInSMA1Period === 1) ? roc : sum / optInSMA1Period;
    ring1[ring1_Idx] = roc;
    ring1_Idx++;
    if (ring1_Idx > maxIdx_ring1) {
      ring1_Idx = 0;
    }
    prior = inReal[den2];
    den2 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    sum = total2 + (roc - ring2[ring2_Idx]);
    total2 = sum;
    rcma2 = (optInSMA2Period === 1) ? roc : sum / optInSMA2Period;
    ring2[ring2_Idx] = roc;
    ring2_Idx++;
    if (ring2_Idx > maxIdx_ring2) {
      ring2_Idx = 0;
    }
    prior = inReal[den3];
    den3 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    sum = total3 + (roc - ring3[ring3_Idx]);
    total3 = sum;
    rcma3 = (optInSMA3Period === 1) ? roc : sum / optInSMA3Period;
    ring3[ring3_Idx] = roc;
    ring3_Idx++;
    if (ring3_Idx > maxIdx_ring3) {
      ring3_Idx = 0;
    }
    prior = inReal[den4];
    den4 += 1;
    roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
    sum = total4 + (roc - ring4[ring4_Idx]);
    total4 = sum;
    rcma4 = (optInSMA4Period === 1) ? roc : sum / optInSMA4Period;
    ring4[ring4_Idx] = roc;
    ring4_Idx++;
    if (ring4_Idx > maxIdx_ring4) {
      ring4_Idx = 0;
    }
    let _fma3: number;
    {
      const _a: number = 3.0, _b: number = rcma3, _c: number = rcma1 + 2.0 * rcma2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma3 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    kst = _fma3 + 4.0 * rcma4;
    sum = sigTotal + (kst - sigRing[sigRing_Idx]);
    sigTotal = sum;
    sig = (optInSignalPeriod === 1) ? kst : sum / optInSignalPeriod;
    sigRing[sigRing_Idx] = kst;
    sigRing_Idx++;
    if (sigRing_Idx > maxIdx_sigRing) {
      sigRing_Idx = 0;
    }
    outKST[((outIdx * outStride) | 0)] = kst;
    outKSTSignal[((outIdx * outStride) | 0)] = sig;
    outIdx += 1;
    inIdx += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_den1 = inIdx - den1;
  if (cap_den1 < 0 || cap_den1 > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_den1 = cap_den1 > 0 ? cap_den1 : 1;
  const capRing_den1_inReal = new Float64Array(allocN_den1);
  capRing_den1_inReal.set(inReal.subarray(historyLen - cap_den1, historyLen), 0);
  const cap_den2 = inIdx - den2;
  if (cap_den2 < 0 || cap_den2 > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_den2 = cap_den2 > 0 ? cap_den2 : 1;
  const capRing_den2_inReal = new Float64Array(allocN_den2);
  capRing_den2_inReal.set(inReal.subarray(historyLen - cap_den2, historyLen), 0);
  const cap_den3 = inIdx - den3;
  if (cap_den3 < 0 || cap_den3 > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_den3 = cap_den3 > 0 ? cap_den3 : 1;
  const capRing_den3_inReal = new Float64Array(allocN_den3);
  capRing_den3_inReal.set(inReal.subarray(historyLen - cap_den3, historyLen), 0);
  const cap_den4 = inIdx - den4;
  if (cap_den4 < 0 || cap_den4 > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_den4 = cap_den4 > 0 ? cap_den4 : 1;
  const capRing_den4_inReal = new Float64Array(allocN_den4);
  capRing_den4_inReal.set(inReal.subarray(historyLen - cap_den4, historyLen), 0);
  const capCb_ring1 = maxIdx_ring1 + 1;
  if (capCb_ring1 > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const capCb_ring2 = maxIdx_ring2 + 1;
  if (capCb_ring2 > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const capCb_ring3 = maxIdx_ring3 + 1;
  if (capCb_ring3 > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const capCb_ring4 = maxIdx_ring4 + 1;
  if (capCb_ring4 > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const capCb_sigRing = maxIdx_sigRing + 1;
  if (capCb_sigRing > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInROC1Period = optInROC1Period;
  sp.optInROC2Period = optInROC2Period;
  sp.optInROC3Period = optInROC3Period;
  sp.optInROC4Period = optInROC4Period;
  sp.optInSMA1Period = optInSMA1Period;
  sp.optInSMA2Period = optInSMA2Period;
  sp.optInSMA3Period = optInSMA3Period;
  sp.optInSMA4Period = optInSMA4Period;
  sp.optInSignalPeriod = optInSignalPeriod;
  sp.total1 = total1;
  sp.total2 = total2;
  sp.total3 = total3;
  sp.total4 = total4;
  sp.sigTotal = sigTotal;
  sp.ring1_Idx = ring1_Idx;
  sp.ring2_Idx = ring2_Idx;
  sp.ring3_Idx = ring3_Idx;
  sp.ring4_Idx = ring4_Idx;
  sp.sigRing_Idx = sigRing_Idx;
  sp.maxIdx_ring1 = maxIdx_ring1;
  sp.maxIdx_ring2 = maxIdx_ring2;
  sp.maxIdx_ring3 = maxIdx_ring3;
  sp.maxIdx_ring4 = maxIdx_ring4;
  sp.maxIdx_sigRing = maxIdx_sigRing;
  sp.interval1Mask = (interval1 - 1) | 0;
  sp.barsUntil1Residue = ((outIdx + barsUntil1 - 1) & (interval1 - 1)) | 0;
  sp.interval2Mask = (interval2 - 1) | 0;
  sp.barsUntil2Residue = ((outIdx + barsUntil2 - 1) & (interval2 - 1)) | 0;
  sp.interval3Mask = (interval3 - 1) | 0;
  sp.barsUntil3Residue = ((outIdx + barsUntil3 - 1) & (interval3 - 1)) | 0;
  sp.interval4Mask = (interval4 - 1) | 0;
  sp.barsUntil4Residue = ((outIdx + barsUntil4 - 1) & (interval4 - 1)) | 0;
  sp.sigIntervalMask = (sigInterval - 1) | 0;
  sp.advancedCount = 0;
  sp.ringPos_den1 = 0;
  sp.ringCap_den1 = cap_den1;
  sp.ring_den1_inReal = capRing_den1_inReal;
  sp.ringPos_den2 = 0;
  sp.ringCap_den2 = cap_den2;
  sp.ring_den2_inReal = capRing_den2_inReal;
  sp.ringPos_den3 = 0;
  sp.ringCap_den3 = cap_den3;
  sp.ring_den3_inReal = capRing_den3_inReal;
  sp.ringPos_den4 = 0;
  sp.ringCap_den4 = cap_den4;
  sp.ring_den4_inReal = capRing_den4_inReal;
  sp.cb_ring1 = ring1;
  sp.cb_ring2 = ring2;
  sp.cb_ring3 = ring3;
  sp.cb_ring4 = ring4;
  sp.cb_sigRing = sigRing;
  sp.cur_outKST = outKST[(outNBElement.value - 1) * outStride];
  sp.cur_outKSTSignal = outKSTSignal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function kstOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInSMA1Period: number,
  optInSMA2Period: number,
  optInSMA3Period: number,
  optInSMA4Period: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outKST: Float64Array,
  outKSTSignal: Float64Array,
): KstStream {
  const sp = KstStream.of(core);
  const retCode = kstOpenImpl(sp, inReal, startIdx, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outBegIdx, outNBElement, outKST, outKSTSignal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    kstRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('KST openAndFill', inReal.length, startIdx, kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core) < 0) {
    throw rejectedParams('KST openAndFill', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
  }
  throw streamFailure('KST openAndFill', retCode);
}

/** @internal */
export function kstOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInSMA1Period: number,
  optInSMA2Period: number,
  optInSMA3Period: number,
  optInSMA4Period: number,
  optInSignalPeriod: number,
): KstStream {
  const sp = KstStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outKST = new Float64Array(1);
  const sink_outKSTSignal = new Float64Array(1);
  const retCode = kstOpenImpl(sp, inReal, startIdx, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outBegIdx, outNBElement, sink_outKST, sink_outKSTSignal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    kstRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('KST open', inReal.length, startIdx, kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core) < 0) {
    throw rejectedParams('KST open', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
  }
  throw streamFailure('KST open', retCode);
}

/** @internal */
export function kstOpenPositional(
  inReal: ArrayLike<number>,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInSMA1Period: number,
  optInSMA2Period: number,
  optInSMA3Period: number,
  optInSMA4Period: number,
  optInSignalPeriod: number,
  core: Core = Core.DEFAULT,
): KstStream {
  optInROC1Period = requireInt32('KST open', 'roc1Period', optInROC1Period);
  optInROC2Period = requireInt32('KST open', 'roc2Period', optInROC2Period);
  optInROC3Period = requireInt32('KST open', 'roc3Period', optInROC3Period);
  optInROC4Period = requireInt32('KST open', 'roc4Period', optInROC4Period);
  optInSMA1Period = requireInt32('KST open', 'sma1Period', optInSMA1Period);
  optInSMA2Period = requireInt32('KST open', 'sma2Period', optInSMA2Period);
  optInSMA3Period = requireInt32('KST open', 'sma3Period', optInSMA3Period);
  optInSMA4Period = requireInt32('KST open', 'sma4Period', optInSMA4Period);
  optInSignalPeriod = requireInt32('KST open', 'signalPeriod', optInSignalPeriod);
  requireArgument('KST open', 'real', inReal);
  requireHistory('KST open', 'real', inReal.length);
  return kstOpenInternal(core, float64(inReal), 0, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
}

/** @internal */
export function kstOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInROC1Period: number,
  optInROC2Period: number,
  optInROC3Period: number,
  optInROC4Period: number,
  optInSMA1Period: number,
  optInSMA2Period: number,
  optInSMA3Period: number,
  optInSMA4Period: number,
  optInSignalPeriod: number,
  outKST: Float64Array,
  outKSTSignal: Float64Array,
  core: Core = Core.DEFAULT,
): KstStream {
  optInROC1Period = requireInt32('KST openAndFill', 'roc1Period', optInROC1Period);
  optInROC2Period = requireInt32('KST openAndFill', 'roc2Period', optInROC2Period);
  optInROC3Period = requireInt32('KST openAndFill', 'roc3Period', optInROC3Period);
  optInROC4Period = requireInt32('KST openAndFill', 'roc4Period', optInROC4Period);
  optInSMA1Period = requireInt32('KST openAndFill', 'sma1Period', optInSMA1Period);
  optInSMA2Period = requireInt32('KST openAndFill', 'sma2Period', optInSMA2Period);
  optInSMA3Period = requireInt32('KST openAndFill', 'sma3Period', optInSMA3Period);
  optInSMA4Period = requireInt32('KST openAndFill', 'sma4Period', optInSMA4Period);
  optInSignalPeriod = requireInt32('KST openAndFill', 'signalPeriod', optInSignalPeriod);
  requireArgument('KST openAndFill', 'real', inReal);
  requireHistory('KST openAndFill', 'real', inReal.length);
  const guardLookback = kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('KST openAndFill', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
  }
  const guardOutLen = openFillCount('KST openAndFill', inReal.length, guardLookback);
  requireOutput('KST openAndFill', 'outKst', outKST, guardOutLen, Float64Array);
  requireOutput('KST openAndFill', 'outKstSignal', outKSTSignal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outKST.buffer === inRealF64.buffer && outKST.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('KST openAndFill', 'outKst', 'real');
  }
  if (outKSTSignal.buffer === inRealF64.buffer && outKSTSignal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('KST openAndFill', 'outKstSignal', 'real');
  }
  if (outKST.buffer === outKSTSignal.buffer && outKST.byteOffset === outKSTSignal.byteOffset) {
    throw sharedMemory('KST openAndFill', 'outKst', 'outKstSignal');
  }
  if (guardOutLen > 0 && overlaps(outKST, inRealF64)) {
    throw sharedMemory('KST openAndFill', 'outKst', 'real');
  }
  if (guardOutLen > 0 && overlaps(outKSTSignal, inRealF64)) {
    throw sharedMemory('KST openAndFill', 'outKstSignal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outKST, outKSTSignal)) {
    throw sharedMemory('KST openAndFill', 'outKst', 'outKstSignal');
  }
  return kstOpenAndFillInternal(core, inRealF64, 0, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, new MInteger(), new MInteger(), outKST, outKSTSignal);
}

/**
 * Opens a live KST stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link kst} there.
 *
 * @param real - Warm-up history. Source price series (canonically the close)
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KstOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `kstLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { kstOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = kstOpen(series, {
 *   roc1Period: 10,
 *   roc2Period: 15,
 *   roc3Period: 20,
 *   roc4Period: 30,
 *   sma1Period: 10,
 *   sma2Period: 10,
 *   sma3Period: 10,
 *   sma4Period: 15,
 *   signalPeriod: 9,
 * });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function kstOpen(real: ArrayLike<number>, options?: KstOptions): KstStream {
  const o = kstOptionsOf('KST open', options);
  const optInROC1Period = orDefault(o.roc1Period, Core.INTEGER_DEFAULT);
  const optInROC2Period = orDefault(o.roc2Period, Core.INTEGER_DEFAULT);
  const optInROC3Period = orDefault(o.roc3Period, Core.INTEGER_DEFAULT);
  const optInROC4Period = orDefault(o.roc4Period, Core.INTEGER_DEFAULT);
  const optInSMA1Period = orDefault(o.sma1Period, Core.INTEGER_DEFAULT);
  const optInSMA2Period = orDefault(o.sma2Period, Core.INTEGER_DEFAULT);
  const optInSMA3Period = orDefault(o.sma3Period, Core.INTEGER_DEFAULT);
  const optInSMA4Period = orDefault(o.sma4Period, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('KST open', o.core);
  return kstOpenPositional(real, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core);
}

/**
 * {@link kstOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link kst}.
 *
 * @param real - Warm-up history. Source price series (canonically the close)
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link KstOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link kst} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `kstLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { kstOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outKst,
 *   outKstSignal,
 * } = kstOpenAndFill(series, {
 *   roc1Period: 10,
 *   roc2Period: 15,
 *   roc3Period: 20,
 *   roc4Period: 30,
 *   sma1Period: 10,
 *   sma2Period: 10,
 *   sma3Period: 10,
 *   sma4Period: 15,
 *   signalPeriod: 9,
 * });
 * // outKst[k] is the value at bar begIdx + k
 * ```
 */
export function kstOpenAndFill(real: ArrayLike<number>, options?: KstOptions): KstResult & { stream: KstStream } {
  const o = kstOptionsOf('KST openAndFill', options);
  const optInROC1Period = orDefault(o.roc1Period, Core.INTEGER_DEFAULT);
  const optInROC2Period = orDefault(o.roc2Period, Core.INTEGER_DEFAULT);
  const optInROC3Period = orDefault(o.roc3Period, Core.INTEGER_DEFAULT);
  const optInROC4Period = orDefault(o.roc4Period, Core.INTEGER_DEFAULT);
  const optInSMA1Period = orDefault(o.sma1Period, Core.INTEGER_DEFAULT);
  const optInSMA2Period = orDefault(o.sma2Period, Core.INTEGER_DEFAULT);
  const optInSMA3Period = orDefault(o.sma3Period, Core.INTEGER_DEFAULT);
  const optInSMA4Period = orDefault(o.sma4Period, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('KST openAndFill', o.core);
  const capacity = fillCapacity(kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core), real);
  const outKST = o.outKst === undefined ? new Float64Array(capacity) : o.outKst;
  const outKSTSignal = o.outKstSignal === undefined ? new Float64Array(capacity) : o.outKstSignal;
  const stream = kstOpenAndFillPositional(real, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outKST, outKSTSignal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outKst: range.count === outKST.length ? outKST : outKST.subarray(0, range.count), outKstSignal: range.count === outKSTSignal.length ? outKSTSignal : outKSTSignal.subarray(0, range.count) };
}
