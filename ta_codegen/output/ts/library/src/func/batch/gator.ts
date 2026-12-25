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
 *  110726 MF,CC  First version (issue #583).
 *  122326 MF,CC  The four RMA advance in one pass, without scratch arrays.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { rmaLookbackPositional } from '../shared/rma.ts';
import { PARAM_RANGES, gatorLookbackPositional, gatorOptionsOf } from '../shared/gator.ts';
import type { GatorOptions, GatorResult, gatorLookback } from '../shared/gator.ts';

/** @internal */
export function gatorImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outUpper: Float64Array,
  outLower: Float64Array,
): RetCode {
  let today = 0;
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let backUpper = 0;
  let backLower = 0;
  let lateUpperIdx = 0;
  let lateLowerIdx = 0;
  let lateUpperPeriod = 0;
  let nowUpperPeriod = 0;
  let lateLowerPeriod = 0;
  let nowLowerPeriod = 0;
  let medianPrice = 0;
  let periodTotal = 0;
  let lateUpper = 0;
  let lateUpperAlpha = 0;
  let lateUpperBeta = 0;
  let nowUpper = 0;
  let nowUpperAlpha = 0;
  let nowUpperBeta = 0;
  let lateLower = 0;
  let lateLowerAlpha = 0;
  let lateLowerBeta = 0;
  let nowLower = 0;
  let nowLowerAlpha = 0;
  let nowLowerBeta = 0;
  let spread = 0;
  let negSpread = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInJawPeriod === Core.INTEGER_DEFAULT) {
    optInJawPeriod = 13;
  } else if (optInJawPeriod < 1 || optInJawPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInJawShift === Core.INTEGER_DEFAULT) {
    optInJawShift = 8;
  } else if (optInJawShift < 0 || optInJawShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTeethPeriod === Core.INTEGER_DEFAULT) {
    optInTeethPeriod = 8;
  } else if (optInTeethPeriod < 1 || optInTeethPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTeethShift === Core.INTEGER_DEFAULT) {
    optInTeethShift = 5;
  } else if (optInTeethShift < 0 || optInTeethShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInLipsPeriod === Core.INTEGER_DEFAULT) {
    optInLipsPeriod = 5;
  } else if (optInLipsPeriod < 1 || optInLipsPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInLipsShift === Core.INTEGER_DEFAULT) {
    optInLipsShift = 3;
  } else if (optInLipsShift < 0 || optInLipsShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outUpper === outLower)) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Return before touching anything, so that an input which stops short of
   * endIdx is never read past its end.
   */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* In each histogram one line is read back (late) and the other is read at
   * the output's own bar (now). Both outputs are symmetric in the two.
   */
  if (optInJawShift > optInTeethShift) {
    backUpper = optInJawShift - optInTeethShift;
    lateUpperPeriod = optInJawPeriod;
    nowUpperPeriod = optInTeethPeriod;
  } else {
    backUpper = optInTeethShift - optInJawShift;
    lateUpperPeriod = optInTeethPeriod;
    nowUpperPeriod = optInJawPeriod;
  }
  if (optInTeethShift > optInLipsShift) {
    backLower = optInTeethShift - optInLipsShift;
    lateLowerPeriod = optInTeethPeriod;
    nowLowerPeriod = optInLipsPeriod;
  } else {
    backLower = optInLipsShift - optInTeethShift;
    lateLowerPeriod = optInLipsPeriod;
    nowLowerPeriod = optInTeethPeriod;
  }
  /* Each line is exactly TA_RMA over the median price, bit for bit: keep
   * rma.c's weights, seed order and one-statement step. Each seeds at its own
   * lookback before the first bar it is read at, so from a given first output
   * bar neither histogram depends on the line it does not read; the teeth is
   * therefore advanced once per histogram.
   */
  lateUpperBeta = (lateUpperPeriod - 1) / lateUpperPeriod;
  lateUpperAlpha = 1.0 - lateUpperBeta;
  nowUpperBeta = (nowUpperPeriod - 1) / nowUpperPeriod;
  nowUpperAlpha = 1.0 - nowUpperBeta;
  lateLowerBeta = (lateLowerPeriod - 1) / lateLowerPeriod;
  lateLowerAlpha = 1.0 - lateLowerBeta;
  nowLowerBeta = (nowLowerPeriod - 1) / nowLowerPeriod;
  nowLowerAlpha = 1.0 - nowLowerBeta;
  lateUpperIdx = startIdx - backUpper;
  lateLowerIdx = startIdx - backLower;
  today = rmaLookbackPositional(lateUpperPeriod, core);
  today = lateUpperIdx - today;
  periodTotal = 0.0;
  for (i = 0; i < lateUpperPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  lateUpper = periodTotal / lateUpperPeriod;
  while (today <= lateUpperIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = lateUpperBeta, _b: number = lateUpper, _c: number = lateUpperAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      lateUpper = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  today = rmaLookbackPositional(nowUpperPeriod, core);
  today = startIdx - today;
  periodTotal = 0.0;
  for (i = 0; i < nowUpperPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  nowUpper = periodTotal / nowUpperPeriod;
  while (today <= startIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = nowUpperBeta, _b: number = nowUpper, _c: number = nowUpperAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      nowUpper = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  today = rmaLookbackPositional(lateLowerPeriod, core);
  today = lateLowerIdx - today;
  periodTotal = 0.0;
  for (i = 0; i < lateLowerPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  lateLower = periodTotal / lateLowerPeriod;
  while (today <= lateLowerIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = lateLowerBeta, _b: number = lateLower, _c: number = lateLowerAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      lateLower = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  today = rmaLookbackPositional(nowLowerPeriod, core);
  today = startIdx - today;
  periodTotal = 0.0;
  for (i = 0; i < nowLowerPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  nowLower = periodTotal / nowLowerPeriod;
  while (today <= startIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = nowLowerBeta, _b: number = nowLower, _c: number = nowLowerAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      nowLower = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  /* An output may be aliased onto inHigh or inLow: no store lands on a bar
   * still to be read. A zero spread must come out +0.0. Keep the select: gcc
   * folds the literal 0.0 - fabs(x) into -fabs(x), which is -0.0 there. The
   * smaller of the two differences is a single min; choosing which one to
   * compute is a branch.
   */
  outUpper[0] = Math.abs(lateUpper - nowUpper);
  spread = lateLower - nowLower;
  negSpread = nowLower - lateLower;
  outLower[0] = (spread < negSpread) ? spread : negSpread;
  outIdx = 1;
  lateUpperIdx += 1;
  lateLowerIdx += 1;
  while (today <= endIdx) {
    medianPrice = (inHigh[lateUpperIdx] + inLow[lateUpperIdx]) / 2.0;
    {
      const _a: number = lateUpperBeta, _b: number = lateUpper, _c: number = lateUpperAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      lateUpper = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    lateUpperIdx += 1;
    medianPrice = (inHigh[lateLowerIdx] + inLow[lateLowerIdx]) / 2.0;
    {
      const _a: number = lateLowerBeta, _b: number = lateLower, _c: number = lateLowerAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      lateLower = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    lateLowerIdx += 1;
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = nowUpperBeta, _b: number = nowUpper, _c: number = nowUpperAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      nowUpper = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = nowLowerBeta, _b: number = nowLower, _c: number = nowLowerAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      nowLower = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
    outUpper[outIdx] = Math.abs(lateUpper - nowUpper);
    spread = lateLower - nowLower;
    negSpread = nowLower - lateLower;
    outLower[outIdx] = (spread < negSpread) ? spread : negSpread;
    outIdx += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function gatorPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outUpper: Float64Array,
  outLower: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('GATOR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('GATOR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInJawPeriod !== 'number' || (optInJawPeriod | 0) !== optInJawPeriod) {
    optInJawPeriod = requireInt32('GATOR', 'jawPeriod', optInJawPeriod);
  }
  if (optInJawPeriod === 0) {
    optInJawPeriod = 0;
  }
  if (typeof optInJawShift !== 'number' || (optInJawShift | 0) !== optInJawShift) {
    optInJawShift = requireInt32('GATOR', 'jawShift', optInJawShift);
  }
  if (optInJawShift === 0) {
    optInJawShift = 0;
  }
  if (typeof optInTeethPeriod !== 'number' || (optInTeethPeriod | 0) !== optInTeethPeriod) {
    optInTeethPeriod = requireInt32('GATOR', 'teethPeriod', optInTeethPeriod);
  }
  if (optInTeethPeriod === 0) {
    optInTeethPeriod = 0;
  }
  if (typeof optInTeethShift !== 'number' || (optInTeethShift | 0) !== optInTeethShift) {
    optInTeethShift = requireInt32('GATOR', 'teethShift', optInTeethShift);
  }
  if (optInTeethShift === 0) {
    optInTeethShift = 0;
  }
  if (typeof optInLipsPeriod !== 'number' || (optInLipsPeriod | 0) !== optInLipsPeriod) {
    optInLipsPeriod = requireInt32('GATOR', 'lipsPeriod', optInLipsPeriod);
  }
  if (optInLipsPeriod === 0) {
    optInLipsPeriod = 0;
  }
  if (typeof optInLipsShift !== 'number' || (optInLipsShift | 0) !== optInLipsShift) {
    optInLipsShift = requireInt32('GATOR', 'lipsShift', optInLipsShift);
  }
  if (optInLipsShift === 0) {
    optInLipsShift = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('GATOR', startIdx, endIdx);
  }
  const guardLookback = gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  if (guardLookback < 0) {
    throw rejectedParams('GATOR', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('GATOR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('GATOR', 'prices.low', inLow, guardInLen);
  }
  if (!(outUpper instanceof Float64Array && outUpper.length >= guardOutLen && outUpper.length > 0 && Number.isInteger(outUpper.length))) {
    requireOutput('GATOR', 'outUpper', outUpper, guardOutLen, Float64Array);
  }
  if (!(outLower instanceof Float64Array && outLower.length >= guardOutLen && outLower.length > 0 && Number.isInteger(outLower.length))) {
    requireOutput('GATOR', 'outLower', outLower, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outUpper !== inHighF64 && overlaps(outUpper, inHighF64)) {
    if (overlapsPartly(outUpper, inHighF64)) {
      throw sharedMemory('GATOR', 'outUpper', 'prices.high');
    }
    inHighBody = outUpper;
  }
  if (outUpper !== inLowF64 && overlaps(outUpper, inLowF64)) {
    if (overlapsPartly(outUpper, inLowF64)) {
      throw sharedMemory('GATOR', 'outUpper', 'prices.low');
    }
    inLowBody = outUpper;
  }
  if (outLower !== inHighF64 && overlaps(outLower, inHighF64)) {
    if (overlapsPartly(outLower, inHighF64)) {
      throw sharedMemory('GATOR', 'outLower', 'prices.high');
    }
    inHighBody = outLower;
  }
  if (outLower !== inLowF64 && overlaps(outLower, inLowF64)) {
    if (overlapsPartly(outLower, inLowF64)) {
      throw sharedMemory('GATOR', 'outLower', 'prices.low');
    }
    inLowBody = outLower;
  }
  if (overlaps(outUpper, outLower)) {
    throw sharedMemory('GATOR', 'outUpper', 'outLower');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = gatorImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outUpper, outLower);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('GATOR', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Bill Williams' Gator Oscillator: how far apart the three Alligator lines are, as
 * two histograms. The upper bars are the gap between Jaw and Teeth, the lower bars
 * the gap between Teeth and Lips drawn below zero. Both growing is the alligator
 * eating, a trend under way; both shrinking toward zero is it falling asleep, the
 * lines converging in a range. One side growing while the other shrinks is it
 * waking or sated, the turn from one state into the other. It is read under the
 * Alligator ([`ALLIGATOR`](https://ta-lib.org/functions/alligator)), the
 * Profitunity leg it measures.
 *
 * Formula and more info at
 * [ta-lib.org/functions/gator](https://ta-lib.org/functions/gator).
 *
 * **Notes**
 * - Each line is drawn ahead by its own shift, so the line drawn further ahead is
 *   read back by the difference of the two shifts. `gatorDisplayShift` reports
 *   where a chart draws each histogram, the smaller of its two lines' shifts; it
 *   changes nothing about the values or the returned range.
 * - Each histogram computes its own lines, each seeded over the bars its own
 *   lookback reaches back, so the Teeth an output reads can differ from the
 *   `alligator` Teeth by the seed until it has decayed; setting the `RMA` unstable
 *   period closes the gap.
 * - A zero Lower is `+0.0`.
 *
 * `outUpper[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link gatorLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link GatorOptions}.
 * @returns `begIdx` and the values; see {@link GatorResult}. Each output is a view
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
 * import { gator } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outUpper, outLower } = gator({ high, low }, {
 *   jawPeriod: 13,
 *   jawShift: 8,
 *   teethPeriod: 8,
 *   teethShift: 5,
 *   lipsPeriod: 5,
 *   lipsShift: 3,
 * });
 * console.log(outUpper.length + ' values from bar ' + begIdx + ':');
 * console.log('outUpper = [' + outUpper[0]?.toFixed(4) + ', ..., ' + outUpper[outUpper.length - 1]?.toFixed(4) + ']');
 * console.log('outLower = [' + outLower[0]?.toFixed(4) + ', ..., ' + outLower[outLower.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`alligator`](https://ta-lib.org/functions/alligator)
 * @see [`ao`](https://ta-lib.org/functions/ao)
 * @see [`ac`](https://ta-lib.org/functions/ac)
 * @see [`rma`](https://ta-lib.org/functions/rma)
 */
export function gator(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: GatorOptions): GatorResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('GATOR', 'prices', prices);
  }
  const o = gatorOptionsOf('GATOR', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('GATOR', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('GATOR', 'prices.low', prices.low);
    }
  }
  let optInJawPeriod = orDefault(o.jawPeriod, Core.INTEGER_DEFAULT);
  let optInJawShift = orDefault(o.jawShift, Core.INTEGER_DEFAULT);
  let optInTeethPeriod = orDefault(o.teethPeriod, Core.INTEGER_DEFAULT);
  let optInTeethShift = orDefault(o.teethShift, Core.INTEGER_DEFAULT);
  let optInLipsPeriod = orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT);
  let optInLipsShift = orDefault(o.lipsShift, Core.INTEGER_DEFAULT);
  const core = coreOf('GATOR', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outUpperArg = o.outUpper;
  const outLowerArg = o.outLower;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('GATOR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('GATOR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInJawPeriod !== 'number' || (optInJawPeriod | 0) !== optInJawPeriod) {
    optInJawPeriod = requireInt32('GATOR', 'jawPeriod', optInJawPeriod);
  }
  if (optInJawPeriod === 0) {
    optInJawPeriod = 0;
  }
  if (typeof optInJawShift !== 'number' || (optInJawShift | 0) !== optInJawShift) {
    optInJawShift = requireInt32('GATOR', 'jawShift', optInJawShift);
  }
  if (optInJawShift === 0) {
    optInJawShift = 0;
  }
  if (typeof optInTeethPeriod !== 'number' || (optInTeethPeriod | 0) !== optInTeethPeriod) {
    optInTeethPeriod = requireInt32('GATOR', 'teethPeriod', optInTeethPeriod);
  }
  if (optInTeethPeriod === 0) {
    optInTeethPeriod = 0;
  }
  if (typeof optInTeethShift !== 'number' || (optInTeethShift | 0) !== optInTeethShift) {
    optInTeethShift = requireInt32('GATOR', 'teethShift', optInTeethShift);
  }
  if (optInTeethShift === 0) {
    optInTeethShift = 0;
  }
  if (typeof optInLipsPeriod !== 'number' || (optInLipsPeriod | 0) !== optInLipsPeriod) {
    optInLipsPeriod = requireInt32('GATOR', 'lipsPeriod', optInLipsPeriod);
  }
  if (optInLipsPeriod === 0) {
    optInLipsPeriod = 0;
  }
  if (typeof optInLipsShift !== 'number' || (optInLipsShift | 0) !== optInLipsShift) {
    optInLipsShift = requireInt32('GATOR', 'lipsShift', optInLipsShift);
  }
  if (optInLipsShift === 0) {
    optInLipsShift = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('GATOR', startIdx, endIdx);
  }
  const guardLookback = gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  if (guardLookback < 0) {
    throw rejectedParams('GATOR', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('GATOR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('GATOR', 'prices.low', inLow, guardInLen);
  }
  if (outUpperArg !== undefined && !(outUpperArg instanceof Float64Array && outUpperArg.length >= guardOutLen && outUpperArg.length > 0 && Number.isInteger(outUpperArg.length))) {
    requireOutput('GATOR', 'outUpper', outUpperArg, guardOutLen, Float64Array);
  }
  if (outLowerArg !== undefined && !(outLowerArg instanceof Float64Array && outLowerArg.length >= guardOutLen && outLowerArg.length > 0 && Number.isInteger(outLowerArg.length))) {
    requireOutput('GATOR', 'outLower', outLowerArg, guardOutLen, Float64Array);
  }
  const outUpper = outUpperArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outUpperArg;
  const outLower = outLowerArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outLowerArg;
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
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outUpperArg !== undefined && inHighF64 === inHigh && outUpper !== inHighF64 && overlaps(outUpper, inHighF64)) {
    if (overlapsPartly(outUpper, inHighF64)) {
      throw sharedMemory('GATOR', 'outUpper', 'prices.high');
    }
    inHighBody = outUpper;
  }
  if (outUpperArg !== undefined && inLowF64 === inLow && outUpper !== inLowF64 && overlaps(outUpper, inLowF64)) {
    if (overlapsPartly(outUpper, inLowF64)) {
      throw sharedMemory('GATOR', 'outUpper', 'prices.low');
    }
    inLowBody = outUpper;
  }
  if (outLowerArg !== undefined && inHighF64 === inHigh && outLower !== inHighF64 && overlaps(outLower, inHighF64)) {
    if (overlapsPartly(outLower, inHighF64)) {
      throw sharedMemory('GATOR', 'outLower', 'prices.high');
    }
    inHighBody = outLower;
  }
  if (outLowerArg !== undefined && inLowF64 === inLow && outLower !== inLowF64 && overlaps(outLower, inLowF64)) {
    if (overlapsPartly(outLower, inLowF64)) {
      throw sharedMemory('GATOR', 'outLower', 'prices.low');
    }
    inLowBody = outLower;
  }
  if (outUpperArg !== undefined && outLowerArg !== undefined && overlaps(outUpper, outLower)) {
    throw sharedMemory('GATOR', 'outUpper', 'outLower');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = gatorImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outUpper, outLower);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('GATOR', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outUpper: count === outUpper.length ? outUpper : outUpper.subarray(0, count), outLower: count === outLower.length ? outLower : outLower.subarray(0, count) };
}
