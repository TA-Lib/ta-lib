// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  092926 MF,CC  First version (#472).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Single-mode stream alternate (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, kstLookbackPositional, kstOptionsOf } from '../shared/kst.ts';
import type { KstOptions, KstResult, kstLookback } from '../shared/kst.ts';

let kst_ring1_slot: Float64Array | null = null;
let kst_ring2_slot: Float64Array | null = null;
let kst_ring3_slot: Float64Array | null = null;
let kst_ring4_slot: Float64Array | null = null;
let kst_sigRing_slot: Float64Array | null = null;

/** @internal */
export function kstImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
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
): RetCode {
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
  let runEndIdx = 0;
  let interval1 = 0;
  let interval2 = 0;
  let interval3 = 0;
  let interval4 = 0;
  let sigInterval = 0;
  let next1 = 0;
  let next2 = 0;
  let next3 = 0;
  let next4 = 0;
  let sigNext = 0;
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
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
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
  if ((outKST === outKSTSignal)) {
    return RetCode.BAD_PARAM;
  }
  /* Bit-exact with TA_ROC per leg into TA_SMA, each SMA called at the start
   * its consumer needs: keep sma.c's running-sum order in every sum, its
   * copy at period 1, and the left-to-right weighted sum, or the composite
   * differential stops being exact. The slot each sum's first step reads
   * holds 0.0, so that step is the exact add that ends sma.c's seed. Each
   * ring holds its stage's last SMA-period values, so the only inputs read
   * are the current bar and each leg's lagged denominator, both at or after
   * the slot the outputs write: outKST or outKSTSignal may alias inReal.
   */
  lookbackTotal = kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (optInSMA1Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInSMA1Period <= 256) {
    ring1 = kst_ring1_slot ?? new Float64Array(256);
    kst_ring1_slot = null;
  } else {
    ring1 = new Float64Array(optInSMA1Period);
  }
  if (ring1.length < optInSMA1Period) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_ring1 = optInSMA1Period - 1;
  ring1_Idx = 0;
  if (optInSMA2Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInSMA2Period <= 256) {
    ring2 = kst_ring2_slot ?? new Float64Array(256);
    kst_ring2_slot = null;
  } else {
    ring2 = new Float64Array(optInSMA2Period);
  }
  if (ring2.length < optInSMA2Period) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_ring2 = optInSMA2Period - 1;
  ring2_Idx = 0;
  if (optInSMA3Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInSMA3Period <= 256) {
    ring3 = kst_ring3_slot ?? new Float64Array(256);
    kst_ring3_slot = null;
  } else {
    ring3 = new Float64Array(optInSMA3Period);
  }
  if (ring3.length < optInSMA3Period) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_ring3 = optInSMA3Period - 1;
  ring3_Idx = 0;
  if (optInSMA4Period < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInSMA4Period <= 256) {
    ring4 = kst_ring4_slot ?? new Float64Array(256);
    kst_ring4_slot = null;
  } else {
    ring4 = new Float64Array(optInSMA4Period);
  }
  if (ring4.length < optInSMA4Period) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_ring4 = optInSMA4Period - 1;
  ring4_Idx = 0;
  if (optInSignalPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInSignalPeriod <= 256) {
    sigRing = kst_sigRing_slot ?? new Float64Array(256);
    kst_sigRing_slot = null;
  } else {
    sigRing = new Float64Array(optInSignalPeriod);
  }
  if (sigRing.length < optInSignalPeriod) {
    return RetCode.INTERNAL_ERROR;
  }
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
  while (inIdx < sigStart) {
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
  ring1[ring1_Idx] = 0.0;
  inIdx = sigStart - (optInSMA2Period - 1);
  den2 = inIdx - optInROC2Period;
  while (inIdx < sigStart) {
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
  ring2[ring2_Idx] = 0.0;
  inIdx = sigStart - (optInSMA3Period - 1);
  den3 = inIdx - optInROC3Period;
  while (inIdx < sigStart) {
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
  ring3[ring3_Idx] = 0.0;
  inIdx = sigStart - (optInSMA4Period - 1);
  den4 = inIdx - optInROC4Period;
  while (inIdx < sigStart) {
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
  ring4[ring4_Idx] = 0.0;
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
  next1 = sigStart + interval1;
  next2 = sigStart + interval2;
  next3 = sigStart + interval3;
  next4 = sigStart + interval4;
  sigNext = startIdx + sigInterval;
  /* Each sum re-sums as sma.c does, counting from its own first output:
   * the legs' from sigStart, the signal's from startIdx.
   */
  inIdx = sigStart;
  while (inIdx < startIdx) {
    runEndIdx = startIdx - 1;
    if (next1 <= runEndIdx) {
      runEndIdx = next1 - 1;
    }
    if (next2 <= runEndIdx) {
      runEndIdx = next2 - 1;
    }
    if (next3 <= runEndIdx) {
      runEndIdx = next3 - 1;
    }
    if (next4 <= runEndIdx) {
      runEndIdx = next4 - 1;
    }
    while (inIdx <= runEndIdx) {
      prior = inReal[den1];
      den1 += 1;
      roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
      total1 += roc - ring1[ring1_Idx];
      rcma1 = (optInSMA1Period === 1) ? roc : total1 / optInSMA1Period;
      ring1[ring1_Idx] = roc;
      ring1_Idx++;
      if (ring1_Idx > maxIdx_ring1) {
        ring1_Idx = 0;
      }
      prior = inReal[den2];
      den2 += 1;
      roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
      total2 += roc - ring2[ring2_Idx];
      rcma2 = (optInSMA2Period === 1) ? roc : total2 / optInSMA2Period;
      ring2[ring2_Idx] = roc;
      ring2_Idx++;
      if (ring2_Idx > maxIdx_ring2) {
        ring2_Idx = 0;
      }
      prior = inReal[den3];
      den3 += 1;
      roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
      total3 += roc - ring3[ring3_Idx];
      rcma3 = (optInSMA3Period === 1) ? roc : total3 / optInSMA3Period;
      ring3[ring3_Idx] = roc;
      ring3_Idx++;
      if (ring3_Idx > maxIdx_ring3) {
        ring3_Idx = 0;
      }
      prior = inReal[den4];
      den4 += 1;
      roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
      total4 += roc - ring4[ring4_Idx];
      rcma4 = (optInSMA4Period === 1) ? roc : total4 / optInSMA4Period;
      ring4[ring4_Idx] = roc;
      ring4_Idx++;
      if (ring4_Idx > maxIdx_ring4) {
        ring4_Idx = 0;
      }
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
      sigTotal += kst;
      sigRing[sigRing_Idx] = kst;
      sigRing_Idx++;
      if (sigRing_Idx > maxIdx_sigRing) {
        sigRing_Idx = 0;
      }
      inIdx += 1;
    }
    if (inIdx <= endIdx && inIdx === next1) {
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
      next1 += interval1;
    }
    if (inIdx <= endIdx && inIdx === next2) {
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
      next2 += interval2;
    }
    if (inIdx <= endIdx && inIdx === next3) {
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
      next3 += interval3;
    }
    if (inIdx <= endIdx && inIdx === next4) {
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
      next4 += interval4;
    }
  }
  sigRing[sigRing_Idx] = 0.0;
  outIdx = 0;
  if (optInSMA1Period === 1 || optInSMA2Period === 1 || optInSMA3Period === 1 || optInSMA4Period === 1 || optInSignalPeriod === 1) {
    while (inIdx <= endIdx) {
      runEndIdx = endIdx;
      if (next1 <= runEndIdx) {
        runEndIdx = next1 - 1;
      }
      if (next2 <= runEndIdx) {
        runEndIdx = next2 - 1;
      }
      if (next3 <= runEndIdx) {
        runEndIdx = next3 - 1;
      }
      if (next4 <= runEndIdx) {
        runEndIdx = next4 - 1;
      }
      if (sigNext <= runEndIdx) {
        runEndIdx = sigNext - 1;
      }
      while (inIdx <= runEndIdx) {
        prior = inReal[den1];
        den1 += 1;
        roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
        total1 += roc - ring1[ring1_Idx];
        rcma1 = (optInSMA1Period === 1) ? roc : total1 / optInSMA1Period;
        ring1[ring1_Idx] = roc;
        ring1_Idx++;
        if (ring1_Idx > maxIdx_ring1) {
          ring1_Idx = 0;
        }
        prior = inReal[den2];
        den2 += 1;
        roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
        total2 += roc - ring2[ring2_Idx];
        rcma2 = (optInSMA2Period === 1) ? roc : total2 / optInSMA2Period;
        ring2[ring2_Idx] = roc;
        ring2_Idx++;
        if (ring2_Idx > maxIdx_ring2) {
          ring2_Idx = 0;
        }
        prior = inReal[den3];
        den3 += 1;
        roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
        total3 += roc - ring3[ring3_Idx];
        rcma3 = (optInSMA3Period === 1) ? roc : total3 / optInSMA3Period;
        ring3[ring3_Idx] = roc;
        ring3_Idx++;
        if (ring3_Idx > maxIdx_ring3) {
          ring3_Idx = 0;
        }
        prior = inReal[den4];
        den4 += 1;
        roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
        total4 += roc - ring4[ring4_Idx];
        rcma4 = (optInSMA4Period === 1) ? roc : total4 / optInSMA4Period;
        ring4[ring4_Idx] = roc;
        ring4_Idx++;
        if (ring4_Idx > maxIdx_ring4) {
          ring4_Idx = 0;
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
        sigTotal += kst - sigRing[sigRing_Idx];
        sig = (optInSignalPeriod === 1) ? kst : sigTotal / optInSignalPeriod;
        sigRing[sigRing_Idx] = kst;
        sigRing_Idx++;
        if (sigRing_Idx > maxIdx_sigRing) {
          sigRing_Idx = 0;
        }
        outKST[outIdx] = kst;
        outKSTSignal[outIdx] = sig;
        outIdx += 1;
        inIdx += 1;
      }
      if (inIdx <= endIdx && inIdx === next1) {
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
        next1 += interval1;
      }
      if (inIdx <= endIdx && inIdx === next2) {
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
        next2 += interval2;
      }
      if (inIdx <= endIdx && inIdx === next3) {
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
        next3 += interval3;
      }
      if (inIdx <= endIdx && inIdx === next4) {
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
        next4 += interval4;
      }
      if (inIdx <= endIdx && inIdx === sigNext) {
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
        sigNext += sigInterval;
      }
    }
  } else {
    while (inIdx <= endIdx) {
      runEndIdx = endIdx;
      if (next1 <= runEndIdx) {
        runEndIdx = next1 - 1;
      }
      if (next2 <= runEndIdx) {
        runEndIdx = next2 - 1;
      }
      if (next3 <= runEndIdx) {
        runEndIdx = next3 - 1;
      }
      if (next4 <= runEndIdx) {
        runEndIdx = next4 - 1;
      }
      if (sigNext <= runEndIdx) {
        runEndIdx = sigNext - 1;
      }
      while (inIdx <= runEndIdx) {
        prior = inReal[den1];
        den1 += 1;
        roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
        total1 += roc - ring1[ring1_Idx];
        rcma1 = total1 / optInSMA1Period;
        ring1[ring1_Idx] = roc;
        ring1_Idx++;
        if (ring1_Idx > maxIdx_ring1) {
          ring1_Idx = 0;
        }
        prior = inReal[den2];
        den2 += 1;
        roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
        total2 += roc - ring2[ring2_Idx];
        rcma2 = total2 / optInSMA2Period;
        ring2[ring2_Idx] = roc;
        ring2_Idx++;
        if (ring2_Idx > maxIdx_ring2) {
          ring2_Idx = 0;
        }
        prior = inReal[den3];
        den3 += 1;
        roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
        total3 += roc - ring3[ring3_Idx];
        rcma3 = total3 / optInSMA3Period;
        ring3[ring3_Idx] = roc;
        ring3_Idx++;
        if (ring3_Idx > maxIdx_ring3) {
          ring3_Idx = 0;
        }
        prior = inReal[den4];
        den4 += 1;
        roc = (prior !== 0.0) ? (inReal[inIdx] / prior - 1.0) * 100.0 : 0.0;
        total4 += roc - ring4[ring4_Idx];
        rcma4 = total4 / optInSMA4Period;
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
        sigTotal += kst - sigRing[sigRing_Idx];
        sig = sigTotal / optInSignalPeriod;
        sigRing[sigRing_Idx] = kst;
        sigRing_Idx++;
        if (sigRing_Idx > maxIdx_sigRing) {
          sigRing_Idx = 0;
        }
        outKST[outIdx] = kst;
        outKSTSignal[outIdx] = sig;
        outIdx += 1;
        inIdx += 1;
      }
      if (inIdx <= endIdx && inIdx === next1) {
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
        next1 += interval1;
      }
      if (inIdx <= endIdx && inIdx === next2) {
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
        next2 += interval2;
      }
      if (inIdx <= endIdx && inIdx === next3) {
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
        next3 += interval3;
      }
      if (inIdx <= endIdx && inIdx === next4) {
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
        next4 += interval4;
      }
      if (inIdx <= endIdx && inIdx === sigNext) {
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
        sigNext += sigInterval;
      }
    }
  }
  if (ring1.length === 256) {
    kst_ring1_slot = ring1;
  }
  if (ring2.length === 256) {
    kst_ring2_slot = ring2;
  }
  if (ring3.length === 256) {
    kst_ring3_slot = ring3;
  }
  if (ring4.length === 256) {
    kst_ring4_slot = ring4;
  }
  if (sigRing.length === 256) {
    kst_sigRing_slot = sigRing;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function kstPositional(
  startIdx: number,
  endIdx: number,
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
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KST', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KST', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInROC1Period !== 'number' || (optInROC1Period | 0) !== optInROC1Period) {
    optInROC1Period = requireInt32('KST', 'roc1Period', optInROC1Period);
  }
  if (optInROC1Period === 0) {
    optInROC1Period = 0;
  }
  if (typeof optInROC2Period !== 'number' || (optInROC2Period | 0) !== optInROC2Period) {
    optInROC2Period = requireInt32('KST', 'roc2Period', optInROC2Period);
  }
  if (optInROC2Period === 0) {
    optInROC2Period = 0;
  }
  if (typeof optInROC3Period !== 'number' || (optInROC3Period | 0) !== optInROC3Period) {
    optInROC3Period = requireInt32('KST', 'roc3Period', optInROC3Period);
  }
  if (optInROC3Period === 0) {
    optInROC3Period = 0;
  }
  if (typeof optInROC4Period !== 'number' || (optInROC4Period | 0) !== optInROC4Period) {
    optInROC4Period = requireInt32('KST', 'roc4Period', optInROC4Period);
  }
  if (optInROC4Period === 0) {
    optInROC4Period = 0;
  }
  if (typeof optInSMA1Period !== 'number' || (optInSMA1Period | 0) !== optInSMA1Period) {
    optInSMA1Period = requireInt32('KST', 'sma1Period', optInSMA1Period);
  }
  if (optInSMA1Period === 0) {
    optInSMA1Period = 0;
  }
  if (typeof optInSMA2Period !== 'number' || (optInSMA2Period | 0) !== optInSMA2Period) {
    optInSMA2Period = requireInt32('KST', 'sma2Period', optInSMA2Period);
  }
  if (optInSMA2Period === 0) {
    optInSMA2Period = 0;
  }
  if (typeof optInSMA3Period !== 'number' || (optInSMA3Period | 0) !== optInSMA3Period) {
    optInSMA3Period = requireInt32('KST', 'sma3Period', optInSMA3Period);
  }
  if (optInSMA3Period === 0) {
    optInSMA3Period = 0;
  }
  if (typeof optInSMA4Period !== 'number' || (optInSMA4Period | 0) !== optInSMA4Period) {
    optInSMA4Period = requireInt32('KST', 'sma4Period', optInSMA4Period);
  }
  if (optInSMA4Period === 0) {
    optInSMA4Period = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('KST', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KST', startIdx, endIdx);
  }
  const guardLookback = kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('KST', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('KST', 'real', inReal, guardInLen);
  }
  if (!(outKST instanceof Float64Array && outKST.length >= guardOutLen && outKST.length > 0 && Number.isInteger(outKST.length))) {
    requireOutput('KST', 'outKst', outKST, guardOutLen, Float64Array);
  }
  if (!(outKSTSignal instanceof Float64Array && outKSTSignal.length >= guardOutLen && outKSTSignal.length > 0 && Number.isInteger(outKSTSignal.length))) {
    requireOutput('KST', 'outKstSignal', outKSTSignal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outKST !== inRealF64 && overlaps(outKST, inRealF64)) {
    if (overlapsPartly(outKST, inRealF64)) {
      throw sharedMemory('KST', 'outKst', 'real');
    }
    inRealBody = outKST;
  }
  if (outKSTSignal !== inRealF64 && overlaps(outKSTSignal, inRealF64)) {
    if (overlapsPartly(outKSTSignal, inRealF64)) {
      throw sharedMemory('KST', 'outKstSignal', 'real');
    }
    inRealBody = outKSTSignal;
  }
  if (overlaps(outKST, outKSTSignal)) {
    throw sharedMemory('KST', 'outKst', 'outKstSignal');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kstImpl(core, startIdx, endIdx, inRealBody, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outBegIdx, outNBElement, outKST, outKSTSignal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KST', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Know Sure Thing: Martin J. Pring's momentum oscillator, a weighted sum of four
 * smoothed rates of change with a moving-average signal line. Each leg smooths a
 * rate of change over a different span, and the longer legs carry the larger
 * weights, so the line follows the dominant trend while the short legs make it
 * turn early. Readings above zero mean the combined momentum is positive. The
 * usual signals are the line crossing its signal line and the line changing
 * direction. The level is unbounded, and the usual comparison is against the
 * line's own history.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kst](https://ta-lib.org/functions/kst).
 *
 * **Notes**
 * - **The input is assumed positive.** The price each rate of change looks back to
 *   is its divisor. Near zero the divisor is small and the output very large; no
 *   error is returned. A series that reaches or crosses zero, such as an
 *   oscillator or a spread, has no meaningful result here.
 * - The weights are 1 to 4 and nothing divides by their total. Pring's daily table
 *   prints each leg's SMA period times its weight (a total of 120) only to show
 *   how much the longest leg dominates.
 * - Both outputs start at the first bar where the signal line exists, so the first
 *   few bars where the KST line alone is defined are not emitted. Setting the
 *   signal period to 1 returns the line from its own first bar, and the signal
 *   output is then a copy of it.
 * - Each rate of change follows `ROC`: a zero price in the denominator makes that
 *   term 0.
 * - The legs can be in any order. The weights go with leg position, not with the
 *   length of the rate of change.
 * - Pring's daily page uses a 10-day signal. The default signal period follows the
 *   charting platforms instead.
 *
 * `outKst[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link kstLookback} is a success with empty outputs.
 *
 * @param real - Source price series (canonically the close)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link KstOptions}.
 * @returns `begIdx` and the values; see {@link KstResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type, two buffers sharing memory
 *   or a buffer sharing memory with a `Float64Array` input it is not. Checked before
 *   anything is written.
 *
 * @example
 * ```ts
 * import { kst } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outKst, outKstSignal } = kst(series, {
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
 * console.log(outKst.length + ' values from bar ' + begIdx + ':');
 * console.log('outKst = [' + outKst[0]?.toFixed(4) + ', ..., ' + outKst[outKst.length - 1]?.toFixed(4) + ']');
 * console.log('outKstSignal = [' + outKstSignal[0]?.toFixed(4) + ', ..., ' + outKstSignal[outKstSignal.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`kstext`](https://ta-lib.org/functions/kstext)
 * @see [`roc`](https://ta-lib.org/functions/roc)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`coppock`](https://ta-lib.org/functions/coppock)
 * @see [`macd`](https://ta-lib.org/functions/macd)
 */
export function kst(real: ArrayLike<number>, options?: KstOptions): KstResult {
  const o = kstOptionsOf('KST', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('KST', 'real', real);
    }
  }
  let optInROC1Period = orDefault(o.roc1Period, Core.INTEGER_DEFAULT);
  let optInROC2Period = orDefault(o.roc2Period, Core.INTEGER_DEFAULT);
  let optInROC3Period = orDefault(o.roc3Period, Core.INTEGER_DEFAULT);
  let optInROC4Period = orDefault(o.roc4Period, Core.INTEGER_DEFAULT);
  let optInSMA1Period = orDefault(o.sma1Period, Core.INTEGER_DEFAULT);
  let optInSMA2Period = orDefault(o.sma2Period, Core.INTEGER_DEFAULT);
  let optInSMA3Period = orDefault(o.sma3Period, Core.INTEGER_DEFAULT);
  let optInSMA4Period = orDefault(o.sma4Period, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('KST', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outKSTArg = o.outKst;
  const outKSTSignalArg = o.outKstSignal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KST', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KST', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInROC1Period !== 'number' || (optInROC1Period | 0) !== optInROC1Period) {
    optInROC1Period = requireInt32('KST', 'roc1Period', optInROC1Period);
  }
  if (optInROC1Period === 0) {
    optInROC1Period = 0;
  }
  if (typeof optInROC2Period !== 'number' || (optInROC2Period | 0) !== optInROC2Period) {
    optInROC2Period = requireInt32('KST', 'roc2Period', optInROC2Period);
  }
  if (optInROC2Period === 0) {
    optInROC2Period = 0;
  }
  if (typeof optInROC3Period !== 'number' || (optInROC3Period | 0) !== optInROC3Period) {
    optInROC3Period = requireInt32('KST', 'roc3Period', optInROC3Period);
  }
  if (optInROC3Period === 0) {
    optInROC3Period = 0;
  }
  if (typeof optInROC4Period !== 'number' || (optInROC4Period | 0) !== optInROC4Period) {
    optInROC4Period = requireInt32('KST', 'roc4Period', optInROC4Period);
  }
  if (optInROC4Period === 0) {
    optInROC4Period = 0;
  }
  if (typeof optInSMA1Period !== 'number' || (optInSMA1Period | 0) !== optInSMA1Period) {
    optInSMA1Period = requireInt32('KST', 'sma1Period', optInSMA1Period);
  }
  if (optInSMA1Period === 0) {
    optInSMA1Period = 0;
  }
  if (typeof optInSMA2Period !== 'number' || (optInSMA2Period | 0) !== optInSMA2Period) {
    optInSMA2Period = requireInt32('KST', 'sma2Period', optInSMA2Period);
  }
  if (optInSMA2Period === 0) {
    optInSMA2Period = 0;
  }
  if (typeof optInSMA3Period !== 'number' || (optInSMA3Period | 0) !== optInSMA3Period) {
    optInSMA3Period = requireInt32('KST', 'sma3Period', optInSMA3Period);
  }
  if (optInSMA3Period === 0) {
    optInSMA3Period = 0;
  }
  if (typeof optInSMA4Period !== 'number' || (optInSMA4Period | 0) !== optInSMA4Period) {
    optInSMA4Period = requireInt32('KST', 'sma4Period', optInSMA4Period);
  }
  if (optInSMA4Period === 0) {
    optInSMA4Period = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('KST', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KST', startIdx, endIdx);
  }
  const guardLookback = kstLookbackPositional(optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('KST', PARAM_RANGES, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('KST', 'real', inReal, guardInLen);
  }
  if (outKSTArg !== undefined && !(outKSTArg instanceof Float64Array && outKSTArg.length >= guardOutLen && outKSTArg.length > 0 && Number.isInteger(outKSTArg.length))) {
    requireOutput('KST', 'outKst', outKSTArg, guardOutLen, Float64Array);
  }
  if (outKSTSignalArg !== undefined && !(outKSTSignalArg instanceof Float64Array && outKSTSignalArg.length >= guardOutLen && outKSTSignalArg.length > 0 && Number.isInteger(outKSTSignalArg.length))) {
    requireOutput('KST', 'outKstSignal', outKSTSignalArg, guardOutLen, Float64Array);
  }
  const outKST = outKSTArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outKSTArg;
  const outKSTSignal = outKSTSignalArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outKSTSignalArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outKSTArg !== undefined && inRealF64 === inReal && outKST !== inRealF64 && overlaps(outKST, inRealF64)) {
    if (overlapsPartly(outKST, inRealF64)) {
      throw sharedMemory('KST', 'outKst', 'real');
    }
    inRealBody = outKST;
  }
  if (outKSTSignalArg !== undefined && inRealF64 === inReal && outKSTSignal !== inRealF64 && overlaps(outKSTSignal, inRealF64)) {
    if (overlapsPartly(outKSTSignal, inRealF64)) {
      throw sharedMemory('KST', 'outKstSignal', 'real');
    }
    inRealBody = outKSTSignal;
  }
  if (outKSTArg !== undefined && outKSTSignalArg !== undefined && overlaps(outKST, outKSTSignal)) {
    throw sharedMemory('KST', 'outKst', 'outKstSignal');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kstImpl(core, startIdx, endIdx, inRealBody, optInROC1Period, optInROC2Period, optInROC3Period, optInROC4Period, optInSMA1Period, optInSMA2Period, optInSMA3Period, optInSMA4Period, optInSignalPeriod, outBegIdx, outNBElement, outKST, outKSTSignal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KST', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outKst: count === outKST.length ? outKST : outKST.subarray(0, count), outKstSignal: count === outKSTSignal.length ? outKSTSignal : outKSTSignal.subarray(0, count) };
}
