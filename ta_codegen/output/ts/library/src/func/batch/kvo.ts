// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  KL       Kevin Lin (@kevinlincg)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  100726 KL,CC  Initial version (#484).
 *  101426 MF,CC  The EMA step is TA_EMA's.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, kvoLookbackPositional, kvoOptionsOf } from '../shared/kvo.ts';
import type { KvoOptions, KvoResult, kvoLookback } from '../shared/kvo.ts';

/** @internal */
export function kvoImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outKVO: Float64Array,
  outKVOSignal: Float64Array,
): RetCode {
  let kFast = 0;
  let kSlow = 0;
  let kSignal = 0;
  let betaFast = 0;
  let betaSlow = 0;
  let betaSignal = 0;
  let hlc = 0;
  let prevHlc = 0;
  let dmToday = 0;
  let prevDm = 0;
  let emaFast = 0;
  let emaSlow = 0;
  let cm = 0;
  let vf = 0;
  let trend = 0;
  let prevTrend = 0;
  let kvoValue = 0;
  let signalValue = 0;
  let lookbackTotal = 0;
  let today = 0;
  let outIdx = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 34;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 55;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 13;
  } else if (optInSignalPeriod < 2 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outKVO === outKVOSignal)) {
    return RetCode.BAD_PARAM;
  }
  /* The C stream struct follows this order, and a bad one can stall every
   * streamed update without changing a value. prevHlc/prevDm and
   * emaFast/emaSlow are each stored as one 16-byte pair and must sit 16-byte
   * aligned in the struct; prevTrend keeps cm and signalValue apart so no
   * load spans two stores.
   */
  /* Stephen J. Klinger, "Identifying Trends With Volume Analysis", Technical
   * Analysis of Stocks & Commodities V15:12 (December 1997), with the 1997
   * factor |2*(dm/cm) - 1| (#484, form A).
   *
   *    trend = +1 if H+L+C rose, -1 if it fell, unchanged on a tie
   *    cm    = previous + current range on a trend change, else cm + range
   *    vf    = volume * |2*(dm/cm) - 1| * 100 * trend
   *
   * The committed corpus holds a single tie in H+L+C, and reading it any other
   * way moves KVO by up to 1e7 from the next bar on: the tie rule is gated by
   * a built series in test_kvo.c, not by the corpus.
   *
   * All three EMAs seed raw on the first volume force, not on an SMA as
   * TA_EMA does. Each k + beta pair must sum to exactly 1.0, as in ema.c.
   */
  lookbackTotal = kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  betaFast = (optInFastPeriod - 1) / (optInFastPeriod + 1);
  kFast = 1.0 - betaFast;
  if (betaFast < 0.5) {
    betaFast = 1.0 - kFast;
  }
  betaSlow = (optInSlowPeriod - 1) / (optInSlowPeriod + 1);
  kSlow = 1.0 - betaSlow;
  if (betaSlow < 0.5) {
    betaSlow = 1.0 - kSlow;
  }
  betaSignal = (optInSignalPeriod - 1) / (optInSignalPeriod + 1);
  kSignal = 1.0 - betaSignal;
  if (betaSignal < 0.5) {
    betaSignal = 1.0 - kSignal;
  }
  /* The anchor: only its H+L+C and range are read, and the trend starts at +1. */
  today = startIdx - lookbackTotal;
  prevHlc = inHigh[today] + inLow[today] + inClose[today];
  prevDm = inHigh[today] - inLow[today];
  prevTrend = 1.0;
  today = today + 1;
  /* The seed bar: cm opens on both ranges whatever the trend, and both
   * averages start at this volume force, so KVO and the trigger are exactly 0.
   */
  hlc = inHigh[today] + inLow[today] + inClose[today];
  dmToday = inHigh[today] - inLow[today];
  if (hlc > prevHlc) {
    trend = 1.0;
  } else if (hlc < prevHlc) {
    trend = -1.0;
  } else {
    trend = prevTrend;
  }
  cm = prevDm + dmToday;
  if (cm === 0.0) {
    vf = 0.0;
  } else {
    vf = inVolume[today] * Math.abs(2.0 * (dmToday / cm) - 1.0) * 100.0 * trend;
  }
  emaFast = vf;
  emaSlow = vf;
  kvoValue = emaFast - emaSlow;
  signalValue = kvoValue;
  prevHlc = hlc;
  prevDm = dmToday;
  prevTrend = trend;
  today = today + 1;
  while (today < startIdx) {
    hlc = inHigh[today] + inLow[today] + inClose[today];
    dmToday = inHigh[today] - inLow[today];
    if (hlc > prevHlc) {
      trend = 1.0;
    } else if (hlc < prevHlc) {
      trend = -1.0;
    } else {
      trend = prevTrend;
    }
    /* A branch, not a select: LLVM turns a select between the two stored
     * ranges into a select of their address, which serializes each streamed
     * update behind the previous one on ARM64.
     */
    if (trend !== prevTrend) {
      cm = prevDm + dmToday;
    } else {
      cm = cm + dmToday;
    }
    if (cm === 0.0) {
      vf = 0.0;
    } else {
      vf = inVolume[today] * Math.abs(2.0 * (dmToday / cm) - 1.0) * 100.0 * trend;
    }
    {
      const _a: number = betaFast, _b: number = emaFast, _c: number = kFast * vf;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaFast = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaSlow, _b: number = emaSlow, _c: number = kSlow * vf;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaSlow = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    kvoValue = emaFast - emaSlow;
    {
      const _a: number = betaSignal, _b: number = signalValue, _c: number = kSignal * kvoValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      signalValue = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    prevHlc = hlc;
    prevDm = dmToday;
    prevTrend = trend;
    today = today + 1;
  }
  outIdx = 0;
  while (today <= endIdx) {
    hlc = inHigh[today] + inLow[today] + inClose[today];
    dmToday = inHigh[today] - inLow[today];
    if (hlc > prevHlc) {
      trend = 1.0;
    } else if (hlc < prevHlc) {
      trend = -1.0;
    } else {
      trend = prevTrend;
    }
    if (trend !== prevTrend) {
      cm = prevDm + dmToday;
    } else {
      cm = cm + dmToday;
    }
    if (cm === 0.0) {
      vf = 0.0;
    } else {
      vf = inVolume[today] * Math.abs(2.0 * (dmToday / cm) - 1.0) * 100.0 * trend;
    }
    {
      const _a: number = betaFast, _b: number = emaFast, _c: number = kFast * vf;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaFast = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaSlow, _b: number = emaSlow, _c: number = kSlow * vf;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      emaSlow = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    kvoValue = emaFast - emaSlow;
    {
      const _a: number = betaSignal, _b: number = signalValue, _c: number = kSignal * kvoValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      signalValue = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    outKVO[outIdx] = kvoValue;
    outKVOSignal[outIdx] = signalValue;
    outIdx = outIdx + 1;
    prevHlc = hlc;
    prevDm = dmToday;
    prevTrend = trend;
    today = today + 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function kvoPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outKVO: Float64Array,
  outKVOSignal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KVO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KVO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('KVO', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('KVO', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('KVO', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KVO', startIdx, endIdx);
  }
  const guardLookback = kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('KVO', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('KVO', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('KVO', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('KVO', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('KVO', 'prices.volume', inVolume, guardInLen);
  }
  if (!(outKVO instanceof Float64Array && outKVO.length >= guardOutLen && outKVO.length > 0 && Number.isInteger(outKVO.length))) {
    requireOutput('KVO', 'outKvo', outKVO, guardOutLen, Float64Array);
  }
  if (!(outKVOSignal instanceof Float64Array && outKVOSignal.length >= guardOutLen && outKVOSignal.length > 0 && Number.isInteger(outKVOSignal.length))) {
    requireOutput('KVO', 'outKvoSignal', outKVOSignal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  let inVolumeBody = inVolumeF64;
  if (outKVO !== inHighF64 && overlaps(outKVO, inHighF64)) {
    if (overlapsPartly(outKVO, inHighF64)) {
      throw sharedMemory('KVO', 'outKvo', 'prices.high');
    }
    inHighBody = outKVO;
  }
  if (outKVO !== inLowF64 && overlaps(outKVO, inLowF64)) {
    if (overlapsPartly(outKVO, inLowF64)) {
      throw sharedMemory('KVO', 'outKvo', 'prices.low');
    }
    inLowBody = outKVO;
  }
  if (outKVO !== inCloseF64 && overlaps(outKVO, inCloseF64)) {
    if (overlapsPartly(outKVO, inCloseF64)) {
      throw sharedMemory('KVO', 'outKvo', 'prices.close');
    }
    inCloseBody = outKVO;
  }
  if (outKVO !== inVolumeF64 && overlaps(outKVO, inVolumeF64)) {
    if (overlapsPartly(outKVO, inVolumeF64)) {
      throw sharedMemory('KVO', 'outKvo', 'prices.volume');
    }
    inVolumeBody = outKVO;
  }
  if (outKVOSignal !== inHighF64 && overlaps(outKVOSignal, inHighF64)) {
    if (overlapsPartly(outKVOSignal, inHighF64)) {
      throw sharedMemory('KVO', 'outKvoSignal', 'prices.high');
    }
    inHighBody = outKVOSignal;
  }
  if (outKVOSignal !== inLowF64 && overlaps(outKVOSignal, inLowF64)) {
    if (overlapsPartly(outKVOSignal, inLowF64)) {
      throw sharedMemory('KVO', 'outKvoSignal', 'prices.low');
    }
    inLowBody = outKVOSignal;
  }
  if (outKVOSignal !== inCloseF64 && overlaps(outKVOSignal, inCloseF64)) {
    if (overlapsPartly(outKVOSignal, inCloseF64)) {
      throw sharedMemory('KVO', 'outKvoSignal', 'prices.close');
    }
    inCloseBody = outKVOSignal;
  }
  if (outKVOSignal !== inVolumeF64 && overlaps(outKVOSignal, inVolumeF64)) {
    if (overlapsPartly(outKVOSignal, inVolumeF64)) {
      throw sharedMemory('KVO', 'outKvoSignal', 'prices.volume');
    }
    inVolumeBody = outKVOSignal;
  }
  if (overlaps(outKVO, outKVOSignal)) {
    throw sharedMemory('KVO', 'outKvo', 'outKvoSignal');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kvoImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, inVolumeBody, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outKVO, outKVOSignal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KVO', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Klinger Volume Oscillator: each bar's volume is signed by the direction of its
 * high-low-close sum and weighted by where the bar's own range sits inside the
 * cumulative range of the current trend run, then the resulting volume force is
 * smoothed twice and differenced. Klinger's reading is that volume alone says how
 * much trading happened but not what it accomplished, so he scales it by the share
 * of the trend's accumulated range that this bar actually covered. The oscillator
 * crosses zero as the balance of that force changes hands, and crosses its own
 * trigger line earlier.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kvo](https://ta-lib.org/functions/kvo).
 *
 * **Notes**
 * - The trend is **held** when the high-low-close sum repeats, which is the
 *   article's own tenet: the existing trend is maintained on equality. A reading
 *   that breaks the tie in either direction changes every later bar, because the
 *   cumulative range is reset by a trend change.
 * - The cumulative range is reset by every trend change, so two calls starting at
 *   different bars carry different range state only until the first trend change
 *   after both; what remains between them is the seed error of the three averages,
 *   which fades at the rate of the longest period. KVO converges, but as a small
 *   difference of two large averages it needs more bars than one of them would.
 * - All three exponential averages are seeded from the volume force of the same
 *   anchor bar rather than from a simple average of their own first inputs, so one
 *   warm-up covers all three. KVO is exactly zero on that seed bar, which falls
 *   inside the warm-up and is never output.
 *   `CoreBuilder.unstablePeriod(FuncUnstId.EMA, ...)` discards more of that
 *   warm-up.
 * - The weight is the 1997 form, `|2*(dm/cm) - 1|`, which is what the December
 *   1997 Traders' Tips print. Some later implementations use `|2*(dm/cm - 1)|`,
 *   which is a different series.
 * - A cumulative range of exactly zero leaves the volume force at zero rather than
 *   dividing.
 *
 * `outKvo[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link kvoLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price
 *   series. `low`: Low price series. `close`: Close price series. `volume`: Volume
 *   series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link KvoOptions}.
 * @returns `begIdx` and the values; see {@link KvoResult}. Each output is a view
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
 * import { kvo } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outKvo, outKvoSignal } = kvo({ high, low, close, volume }, {
 *   fastPeriod: 34,
 *   slowPeriod: 55,
 *   signalPeriod: 13,
 * });
 * console.log(outKvo.length + ' values from bar ' + begIdx + ':');
 * console.log('outKvo = [' + outKvo[0]?.toFixed(4) + ', ..., ' + outKvo[outKvo.length - 1]?.toFixed(4) + ']');
 * console.log('outKvoSignal = [' + outKvoSignal[0]?.toFixed(4) + ', ..., ' + outKvoSignal[outKvoSignal.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`adosc`](https://ta-lib.org/functions/adosc)
 * @see [`obv`](https://ta-lib.org/functions/obv)
 * @see [`mfi`](https://ta-lib.org/functions/mfi)
 * @see [`ad`](https://ta-lib.org/functions/ad)
 */
export function kvo(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: KvoOptions): KvoResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('KVO', 'prices', prices);
  }
  const o = kvoOptionsOf('KVO', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('KVO', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('KVO', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('KVO', 'prices.close', prices.close);
    }
    if (prices.volume == null || typeof prices.volume !== 'object' || !(prices.volume.length >= 1) || !Number.isInteger(prices.volume.length)) {
      requireSeries('KVO', 'prices.volume', prices.volume);
    }
  }
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('KVO', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const inVolume = prices.volume;
  const outKVOArg = o.outKvo;
  const outKVOSignalArg = o.outKvoSignal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KVO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KVO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('KVO', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('KVO', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('KVO', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KVO', startIdx, endIdx);
  }
  const guardLookback = kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('KVO', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('KVO', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('KVO', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('KVO', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('KVO', 'prices.volume', inVolume, guardInLen);
  }
  if (outKVOArg !== undefined && !(outKVOArg instanceof Float64Array && outKVOArg.length >= guardOutLen && outKVOArg.length > 0 && Number.isInteger(outKVOArg.length))) {
    requireOutput('KVO', 'outKvo', outKVOArg, guardOutLen, Float64Array);
  }
  if (outKVOSignalArg !== undefined && !(outKVOSignalArg instanceof Float64Array && outKVOSignalArg.length >= guardOutLen && outKVOSignalArg.length > 0 && Number.isInteger(outKVOSignalArg.length))) {
    requireOutput('KVO', 'outKvoSignal', outKVOSignalArg, guardOutLen, Float64Array);
  }
  const outKVO = outKVOArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outKVOArg;
  const outKVOSignal = outKVOSignalArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outKVOSignalArg;
  const inHighSlot = Array.isArray(inHigh) ? inputSlot(0, inHigh, endIdx + 1) : null;
  const inHighF64 = inHighSlot === null ? float64(inHigh) : inHighSlot;
  if (inHighSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inHighSlot[i] = inHigh[i];
    }
  }
  const inLowSlot = Array.isArray(inLow) ? inputSlot(1, inLow, endIdx + 1) : null;
  const inLowF64 = inLowSlot === null ? float64(inLow) : inLowSlot;
  if (inLowSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inLowSlot[i] = inLow[i];
    }
  }
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(2, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  const inVolumeSlot = Array.isArray(inVolume) ? inputSlot(3, inVolume, endIdx + 1) : null;
  const inVolumeF64 = inVolumeSlot === null ? float64(inVolume) : inVolumeSlot;
  if (inVolumeSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inVolumeSlot[i] = inVolume[i];
    }
  }
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  let inVolumeBody = inVolumeF64;
  if (outKVOArg !== undefined && inHighF64 === inHigh && outKVO !== inHighF64 && overlaps(outKVO, inHighF64)) {
    if (overlapsPartly(outKVO, inHighF64)) {
      throw sharedMemory('KVO', 'outKvo', 'prices.high');
    }
    inHighBody = outKVO;
  }
  if (outKVOArg !== undefined && inLowF64 === inLow && outKVO !== inLowF64 && overlaps(outKVO, inLowF64)) {
    if (overlapsPartly(outKVO, inLowF64)) {
      throw sharedMemory('KVO', 'outKvo', 'prices.low');
    }
    inLowBody = outKVO;
  }
  if (outKVOArg !== undefined && inCloseF64 === inClose && outKVO !== inCloseF64 && overlaps(outKVO, inCloseF64)) {
    if (overlapsPartly(outKVO, inCloseF64)) {
      throw sharedMemory('KVO', 'outKvo', 'prices.close');
    }
    inCloseBody = outKVO;
  }
  if (outKVOArg !== undefined && inVolumeF64 === inVolume && outKVO !== inVolumeF64 && overlaps(outKVO, inVolumeF64)) {
    if (overlapsPartly(outKVO, inVolumeF64)) {
      throw sharedMemory('KVO', 'outKvo', 'prices.volume');
    }
    inVolumeBody = outKVO;
  }
  if (outKVOSignalArg !== undefined && inHighF64 === inHigh && outKVOSignal !== inHighF64 && overlaps(outKVOSignal, inHighF64)) {
    if (overlapsPartly(outKVOSignal, inHighF64)) {
      throw sharedMemory('KVO', 'outKvoSignal', 'prices.high');
    }
    inHighBody = outKVOSignal;
  }
  if (outKVOSignalArg !== undefined && inLowF64 === inLow && outKVOSignal !== inLowF64 && overlaps(outKVOSignal, inLowF64)) {
    if (overlapsPartly(outKVOSignal, inLowF64)) {
      throw sharedMemory('KVO', 'outKvoSignal', 'prices.low');
    }
    inLowBody = outKVOSignal;
  }
  if (outKVOSignalArg !== undefined && inCloseF64 === inClose && outKVOSignal !== inCloseF64 && overlaps(outKVOSignal, inCloseF64)) {
    if (overlapsPartly(outKVOSignal, inCloseF64)) {
      throw sharedMemory('KVO', 'outKvoSignal', 'prices.close');
    }
    inCloseBody = outKVOSignal;
  }
  if (outKVOSignalArg !== undefined && inVolumeF64 === inVolume && outKVOSignal !== inVolumeF64 && overlaps(outKVOSignal, inVolumeF64)) {
    if (overlapsPartly(outKVOSignal, inVolumeF64)) {
      throw sharedMemory('KVO', 'outKvoSignal', 'prices.volume');
    }
    inVolumeBody = outKVOSignal;
  }
  if (outKVOArg !== undefined && outKVOSignalArg !== undefined && overlaps(outKVO, outKVOSignal)) {
    throw sharedMemory('KVO', 'outKvo', 'outKvoSignal');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kvoImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, inVolumeBody, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outKVO, outKVOSignal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  returnInput(3, inVolumeSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KVO', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outKvo: count === outKVO.length ? outKVO : outKVO.subarray(0, count), outKvoSignal: count === outKVOSignal.length ? outKVOSignal : outKVOSignal.subarray(0, count) };
}
