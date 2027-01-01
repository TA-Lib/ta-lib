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
 *  093026 KL,CC  Creation (#477).
 *  093026 MF,CC  Rolling extrema in a fixed number of comparisons per bar.
 *  100726 MF,CC  #492. Under an Auto level the stop window is counted again.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, ckspLookbackPositional, ckspOptionsOf } from '../shared/cksp.ts';
import type { CkspOptions, CkspResult, ckspLookback } from '../shared/cksp.ts';

let cksp_hhBuf_slot: Float64Array | null = null;
let cksp_llBuf_slot: Float64Array | null = null;
let cksp_hsBuf_slot: Float64Array | null = null;
let cksp_lsBuf_slot: Float64Array | null = null;

/** @internal */
export function ckspImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  optInMultiplier: number,
  optInStopPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outHighStop: Float64Array,
  outLowStop: Float64Array,
): RetCode {
  let hhBuf!: Float64Array;
  let hhBuf_Idx = 0;
  let maxIdx_hhBuf = 0;
  let llBuf!: Float64Array;
  let hsBuf!: Float64Array;
  let hsBuf_Idx = 0;
  let maxIdx_hsBuf = 0;
  let lsBuf!: Float64Array;
  let i = 0;
  let ip = 0;
  let iq = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let lastP = 0;
  let lastQ = 0;
  let prevATR = 0;
  let periodTotal = 0;
  let wAlpha = 0;
  let wBeta = 0;
  let val2 = 0;
  let val3 = 0;
  let greatest = 0;
  let tempCY = 0;
  let tempLT = 0;
  let tempHT = 0;
  let tempReal = 0;
  let hhPre = 0;
  let llPre = 0;
  let hsPre = 0;
  let lsPre = 0;
  let sufHi = 0;
  let sufLo = 0;
  let highest = 0;
  let lowest = 0;
  let band = 0;
  let highStop = 0;
  let lowStop = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMultiplier === Core.REAL_DEFAULT) {
    optInMultiplier = 1.0;
  } else if ((optInMultiplier = +optInMultiplier, !(optInMultiplier >= 0e0 && optInMultiplier <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInStopPeriod === Core.INTEGER_DEFAULT) {
    optInStopPeriod = 9;
  } else if (optInStopPeriod < 1 || optInStopPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outHighStop === outLowStop)) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = ckspLookbackPositional(optInTimePeriod, optInMultiplier, optInStopPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  /* Four rolling extrema, van Herk / Gil-Werman, one buffer each: the window
   * ending in slot j is the current block's prefix extremum joined with the
   * previous block's suffix extremum from slot j+1. A slot holds the raw value
   * while its block is filling and is turned into the suffix extremum, in
   * place, when the block completes; slot j+1 is always still the previous
   * block's when slot j is filled. The high and low sides share an index.
   *
   * The extrema are exact, so both outputs must stay bit-identical to
   * TA_MAX( TA_MAX(high) - x*TA_ATR ) and its mirror, whatever the block
   * phase; only the sign of a zero tied between +0.0 and -0.0 is free.
   */
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    hhBuf = cksp_hhBuf_slot ?? new Float64Array(256);
    cksp_hhBuf_slot = null;
  } else {
    hhBuf = new Float64Array(optInTimePeriod);
  }
  if (hhBuf.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_hhBuf = optInTimePeriod - 1;
  hhBuf_Idx = 0;
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    llBuf = cksp_llBuf_slot ?? new Float64Array(256);
    cksp_llBuf_slot = null;
  } else {
    llBuf = new Float64Array(optInTimePeriod);
  }
  if (llBuf.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInStopPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInStopPeriod <= 256) {
    hsBuf = cksp_hsBuf_slot ?? new Float64Array(256);
    cksp_hsBuf_slot = null;
  } else {
    hsBuf = new Float64Array(optInStopPeriod);
  }
  if (hsBuf.length < optInStopPeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_hsBuf = optInStopPeriod - 1;
  hsBuf_Idx = 0;
  if (optInStopPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInStopPeriod <= 256) {
    lsBuf = cksp_lsBuf_slot ?? new Float64Array(256);
    cksp_lsBuf_slot = null;
  } else {
    lsBuf = new Float64Array(optInStopPeriod);
  }
  if (lsBuf.length < optInStopPeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  lastP = optInTimePeriod - 1;
  lastQ = optInStopPeriod - 1;
  /* The Average True Range is carried inline rather than taken from a call,
   * because the two stages advance together one bar at a time and a
   * whole-range buffer between them would not stream.
   *
   * The arithmetic order below is the bit-exactness contract with TA_ATR (do
   * not reorder): True Range from high-low, then the two previous-close
   * distances in that order; the seed summed from 0.0 over the first 'period'
   * True Ranges and divided once; the same two Wilder coefficients, wBeta
   * rounded and wAlpha derived from it, in one fused statement.
   */
  wBeta = (optInTimePeriod - 1) / optInTimePeriod;
  wAlpha = 1.0 - wBeta;
  today = startIdx - lookbackTotal + 1;
  periodTotal = 0.0;
  i = optInTimePeriod;
  while (i-- > 0) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    periodTotal += greatest;
    today += 1;
  }
  prevATR = periodTotal / optInTimePeriod;
  /* Skip the bars the lookback adds for the unstable period. Taking the count
   * from the lookback rather than naming the setting keeps the two from
   * disagreeing.
   */
  i = lookbackTotal - lastQ - optInTimePeriod;
  while (i !== 0) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    {
      const _a: number = wBeta, _b: number = prevATR, _c: number = wAlpha * greatest;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevATR = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
    i -= 1;
  }
  /* prevATR is now the Average True Range of bar today-1, the first bar with
   * a first stop. Its extreme window is one whole block, taken straight from
   * the input.
   */
  highest = inHigh[today - 1];
  lowest = inLow[today - 1];
  hhBuf[lastP] = highest;
  llBuf[lastP] = lowest;
  ip = lastP;
  while (ip > 0) {
    ip -= 1;
    tempHT = inHigh[today - 1 - lastP + ip];
    tempLT = inLow[today - 1 - lastP + ip];
    if (tempHT > highest) {
      highest = tempHT;
    }
    if (tempLT < lowest) {
      lowest = tempLT;
    }
    hhBuf[ip] = highest;
    llBuf[ip] = lowest;
  }
  hhPre = highest;
  llPre = lowest;
  /* The multiple of the ATR is formed on its own, never fused into the
   * offset, so that each first stop is TA_MAX - x*TA_ATR (or its mirror) as a
   * caller composing the three functions would compute it.
   */
  band = optInMultiplier * prevATR;
  highStop = highest - band;
  lowStop = lowest + band;
  hsPre = highStop;
  lsPre = lowStop;
  hsBuf[hsBuf_Idx] = highStop;
  lsBuf[hsBuf_Idx] = lowStop;
  hsBuf_Idx++;
  if (hsBuf_Idx > maxIdx_hsBuf) {
    hsBuf_Idx = 0;
  }
  /* Fill the first stop window, through startIdx inclusive. */
  while (today <= startIdx) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    {
      const _a: number = wBeta, _b: number = prevATR, _c: number = wAlpha * greatest;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevATR = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    /* Keep this shape: the prefix extreme selected in a local, the
     * block-start override after it, one store. A store made only when the
     * bar sets a new extreme, or the override ahead of the select, compiles
     * to a data-dependent branch in the stream step, where the prefix lives
     * in the handle.
     */
    highest = hhPre;
    lowest = llPre;
    if (tempHT > highest) {
      highest = tempHT;
    }
    if (tempLT < lowest) {
      lowest = tempLT;
    }
    if (hhBuf_Idx === 0) {
      highest = tempHT;
      lowest = tempLT;
    }
    hhPre = highest;
    llPre = lowest;
    if (hhBuf_Idx < lastP) {
      tempReal = hhBuf[hhBuf_Idx + 1];
      if (tempReal > highest) {
        highest = tempReal;
      }
      tempReal = llBuf[hhBuf_Idx + 1];
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    hhBuf[hhBuf_Idx] = tempHT;
    llBuf[hhBuf_Idx] = tempLT;
    hhBuf_Idx++;
    if (hhBuf_Idx > maxIdx_hhBuf) {
      hhBuf_Idx = 0;
    }
    if (hhBuf_Idx === 0) {
      sufHi = hhBuf[lastP];
      sufLo = llBuf[lastP];
      ip = lastP;
      while (ip > 1) {
        ip -= 1;
        tempReal = hhBuf[ip];
        if (tempReal > sufHi) {
          sufHi = tempReal;
        }
        hhBuf[ip] = sufHi;
        tempReal = llBuf[ip];
        if (tempReal < sufLo) {
          sufLo = tempReal;
        }
        llBuf[ip] = sufLo;
      }
    }
    band = optInMultiplier * prevATR;
    highStop = highest - band;
    lowStop = lowest + band;
    if (highStop > hsPre) {
      hsPre = highStop;
    }
    if (lowStop < lsPre) {
      lsPre = lowStop;
    }
    hsBuf[hsBuf_Idx] = highStop;
    lsBuf[hsBuf_Idx] = lowStop;
    hsBuf_Idx++;
    if (hsBuf_Idx > maxIdx_hsBuf) {
      hsBuf_Idx = 0;
    }
    today += 1;
  }
  /* The first stop window is one whole block as well: its extremes are the
   * prefix extremes, and the block is complete.
   */
  sufHi = hsBuf[lastQ];
  sufLo = lsBuf[lastQ];
  iq = lastQ;
  while (iq > 1) {
    iq -= 1;
    tempReal = hsBuf[iq];
    if (tempReal > sufHi) {
      sufHi = tempReal;
    }
    hsBuf[iq] = sufHi;
    tempReal = lsBuf[iq];
    if (tempReal < sufLo) {
      sufLo = tempReal;
    }
    lsBuf[iq] = sufLo;
  }
  outHighStop[0] = hsPre;
  outLowStop[0] = lsPre;
  outIdx = 1;
  while (today <= endIdx) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    {
      const _a: number = wBeta, _b: number = prevATR, _c: number = wAlpha * greatest;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevATR = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    highest = hhPre;
    lowest = llPre;
    if (tempHT > highest) {
      highest = tempHT;
    }
    if (tempLT < lowest) {
      lowest = tempLT;
    }
    if (hhBuf_Idx === 0) {
      highest = tempHT;
      lowest = tempLT;
    }
    hhPre = highest;
    llPre = lowest;
    if (hhBuf_Idx < lastP) {
      tempReal = hhBuf[hhBuf_Idx + 1];
      if (tempReal > highest) {
        highest = tempReal;
      }
      tempReal = llBuf[hhBuf_Idx + 1];
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    hhBuf[hhBuf_Idx] = tempHT;
    llBuf[hhBuf_Idx] = tempLT;
    hhBuf_Idx++;
    if (hhBuf_Idx > maxIdx_hhBuf) {
      hhBuf_Idx = 0;
    }
    band = optInMultiplier * prevATR;
    highStop = highest - band;
    lowStop = lowest + band;
    highest = hsPre;
    lowest = lsPre;
    if (highStop > highest) {
      highest = highStop;
    }
    if (lowStop < lowest) {
      lowest = lowStop;
    }
    if (hsBuf_Idx === 0) {
      highest = highStop;
      lowest = lowStop;
    }
    hsPre = highest;
    lsPre = lowest;
    if (hsBuf_Idx < lastQ) {
      tempReal = hsBuf[hsBuf_Idx + 1];
      if (tempReal > highest) {
        highest = tempReal;
      }
      tempReal = lsBuf[hsBuf_Idx + 1];
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    hsBuf[hsBuf_Idx] = highStop;
    lsBuf[hsBuf_Idx] = lowStop;
    hsBuf_Idx++;
    if (hsBuf_Idx > maxIdx_hsBuf) {
      hsBuf_Idx = 0;
    }
    outHighStop[outIdx] = highest;
    outLowStop[outIdx] = lowest;
    /* A completed block becomes its suffix extrema. Nothing this bar reads
     * them, so both passes stay below the output stores, where the peek
     * frame never runs them.
     */
    if (hhBuf_Idx === 0) {
      sufHi = hhBuf[lastP];
      sufLo = llBuf[lastP];
      ip = lastP;
      while (ip > 1) {
        ip -= 1;
        tempReal = hhBuf[ip];
        if (tempReal > sufHi) {
          sufHi = tempReal;
        }
        hhBuf[ip] = sufHi;
        tempReal = llBuf[ip];
        if (tempReal < sufLo) {
          sufLo = tempReal;
        }
        llBuf[ip] = sufLo;
      }
    }
    if (hsBuf_Idx === 0) {
      sufHi = hsBuf[lastQ];
      sufLo = lsBuf[lastQ];
      iq = lastQ;
      while (iq > 1) {
        iq -= 1;
        tempReal = hsBuf[iq];
        if (tempReal > sufHi) {
          sufHi = tempReal;
        }
        hsBuf[iq] = sufHi;
        tempReal = lsBuf[iq];
        if (tempReal < sufLo) {
          sufLo = tempReal;
        }
        lsBuf[iq] = sufLo;
      }
    }
    outIdx += 1;
    today += 1;
  }
  if (hhBuf.length === 256) {
    cksp_hhBuf_slot = hhBuf;
  }
  if (llBuf.length === 256) {
    cksp_llBuf_slot = llBuf;
  }
  if (hsBuf.length === 256) {
    cksp_hsBuf_slot = hsBuf;
  }
  if (lsBuf.length === 256) {
    cksp_lsBuf_slot = lsBuf;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function ckspPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInMultiplier: number,
  optInStopPeriod: number,
  outHighStop: Float64Array,
  outLowStop: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CKSP', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CKSP', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CKSP', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMultiplier !== 'number') {
    optInMultiplier = requireReal('CKSP', 'multiplier', optInMultiplier);
  }
  if (typeof optInStopPeriod !== 'number' || (optInStopPeriod | 0) !== optInStopPeriod) {
    optInStopPeriod = requireInt32('CKSP', 'stopPeriod', optInStopPeriod);
  }
  if (optInStopPeriod === 0) {
    optInStopPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CKSP', startIdx, endIdx);
  }
  const guardLookback = ckspLookbackPositional(optInTimePeriod, optInMultiplier, optInStopPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CKSP', PARAM_RANGES, optInTimePeriod, optInMultiplier, optInStopPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CKSP', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CKSP', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CKSP', 'prices.close', inClose, guardInLen);
  }
  if (!(outHighStop instanceof Float64Array && outHighStop.length >= guardOutLen && outHighStop.length > 0 && Number.isInteger(outHighStop.length))) {
    requireOutput('CKSP', 'outHighStop', outHighStop, guardOutLen, Float64Array);
  }
  if (!(outLowStop instanceof Float64Array && outLowStop.length >= guardOutLen && outLowStop.length > 0 && Number.isInteger(outLowStop.length))) {
    requireOutput('CKSP', 'outLowStop', outLowStop, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outHighStop !== inHighF64 && overlaps(outHighStop, inHighF64)) {
    if (overlapsPartly(outHighStop, inHighF64)) {
      throw sharedMemory('CKSP', 'outHighStop', 'prices.high');
    }
    inHighBody = outHighStop;
  }
  if (outHighStop !== inLowF64 && overlaps(outHighStop, inLowF64)) {
    if (overlapsPartly(outHighStop, inLowF64)) {
      throw sharedMemory('CKSP', 'outHighStop', 'prices.low');
    }
    inLowBody = outHighStop;
  }
  if (outHighStop !== inCloseF64 && overlaps(outHighStop, inCloseF64)) {
    if (overlapsPartly(outHighStop, inCloseF64)) {
      throw sharedMemory('CKSP', 'outHighStop', 'prices.close');
    }
    inCloseBody = outHighStop;
  }
  if (outLowStop !== inHighF64 && overlaps(outLowStop, inHighF64)) {
    if (overlapsPartly(outLowStop, inHighF64)) {
      throw sharedMemory('CKSP', 'outLowStop', 'prices.high');
    }
    inHighBody = outLowStop;
  }
  if (outLowStop !== inLowF64 && overlaps(outLowStop, inLowF64)) {
    if (overlapsPartly(outLowStop, inLowF64)) {
      throw sharedMemory('CKSP', 'outLowStop', 'prices.low');
    }
    inLowBody = outLowStop;
  }
  if (outLowStop !== inCloseF64 && overlaps(outLowStop, inCloseF64)) {
    if (overlapsPartly(outLowStop, inCloseF64)) {
      throw sharedMemory('CKSP', 'outLowStop', 'prices.close');
    }
    inCloseBody = outLowStop;
  }
  if (overlaps(outHighStop, outLowStop)) {
    throw sharedMemory('CKSP', 'outHighStop', 'outLowStop');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ckspImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInMultiplier, optInStopPeriod, outBegIdx, outNBElement, outHighStop, outLowStop);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CKSP', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Chande and Kroll's two-line volatility stop. The highest high is offset down,
 * and the lowest low up, by a multiple of the Average True Range, and each line
 * then takes the extreme of its own recent values, so it moves only when a new
 * extreme enters the stop window or an old one leaves it. Price above both lines
 * reads as an uptrend and price below both as a downtrend.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cksp](https://ta-lib.org/functions/cksp).
 *
 * **Notes**
 * - The two lines are named for how they are built, not for the position they
 *   protect, because published implementations give "long stop" and "short stop"
 *   to opposite lines. `outHighStop` is the line most platforms plot as the short
 *   stop, `outLowStop` the one they plot as the long stop.
 * - Neither line is always above the other: a large multiplier pushes the high
 *   line below the low one.
 * - The Average True Range is this library's, whose first value is the average of
 *   the first full period of true ranges that have a previous close. Platforms
 *   that start the true range on the very first bar give slightly different values
 *   on early bars; the difference decays as the average warms up.
 * - The book's own settings are reported as a multiplier of 3 and a stop period of
 *   20; the defaults here are the ones charting platforms ship.
 * - A stop period of 1 leaves the first stops unchanged, which is the Chandelier
 *   Exit on both sides.
 * - Both lines inherit the Average True Range's warm-up, so a caller who wants
 *   them converged sets `FuncUnstId.ATR`, exactly as when calling that function
 *   directly.
 *
 * `outHighStop[k]` is the value at input bar `begIdx + k`; every output is exactly
 * as long as the number of values written, and nothing is padded. A range that
 * ends before {@link ckspLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CkspOptions}.
 * @returns `begIdx` and the values; see {@link CkspResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type, two buffers sharing memory or a buffer sharing memory with a
 *   `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { cksp } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outHighStop, outLowStop } = cksp({ high, low, close }, {
 *   timePeriod: 10,
 *   multiplier: 1,
 *   stopPeriod: 9,
 * });
 * console.log(outHighStop.length + ' values from bar ' + begIdx + ':');
 * console.log('outHighStop = [' + outHighStop[0]?.toFixed(4) + ', ..., ' + outHighStop[outHighStop.length - 1]?.toFixed(4) + ']');
 * console.log('outLowStop = [' + outLowStop[0]?.toFixed(4) + ', ..., ' + outLowStop[outLowStop.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`min`](https://ta-lib.org/functions/min)
 * @see [`supertrend`](https://ta-lib.org/functions/supertrend)
 * @see [`kc`](https://ta-lib.org/functions/kc)
 * @see [`donchian`](https://ta-lib.org/functions/donchian)
 */
export function cksp(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CkspOptions): CkspResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('CKSP', 'prices', prices);
  }
  const o = ckspOptionsOf('CKSP', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('CKSP', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('CKSP', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('CKSP', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInMultiplier = orDefault(o.multiplier, Core.REAL_DEFAULT);
  let optInStopPeriod = orDefault(o.stopPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CKSP', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outHighStopArg = o.outHighStop;
  const outLowStopArg = o.outLowStop;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CKSP', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CKSP', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CKSP', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMultiplier !== 'number') {
    optInMultiplier = requireReal('CKSP', 'multiplier', optInMultiplier);
  }
  if (typeof optInStopPeriod !== 'number' || (optInStopPeriod | 0) !== optInStopPeriod) {
    optInStopPeriod = requireInt32('CKSP', 'stopPeriod', optInStopPeriod);
  }
  if (optInStopPeriod === 0) {
    optInStopPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CKSP', startIdx, endIdx);
  }
  const guardLookback = ckspLookbackPositional(optInTimePeriod, optInMultiplier, optInStopPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CKSP', PARAM_RANGES, optInTimePeriod, optInMultiplier, optInStopPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CKSP', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CKSP', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CKSP', 'prices.close', inClose, guardInLen);
  }
  if (outHighStopArg !== undefined && !(outHighStopArg instanceof Float64Array && outHighStopArg.length >= guardOutLen && outHighStopArg.length > 0 && Number.isInteger(outHighStopArg.length))) {
    requireOutput('CKSP', 'outHighStop', outHighStopArg, guardOutLen, Float64Array);
  }
  if (outLowStopArg !== undefined && !(outLowStopArg instanceof Float64Array && outLowStopArg.length >= guardOutLen && outLowStopArg.length > 0 && Number.isInteger(outLowStopArg.length))) {
    requireOutput('CKSP', 'outLowStop', outLowStopArg, guardOutLen, Float64Array);
  }
  const outHighStop = outHighStopArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outHighStopArg;
  const outLowStop = outLowStopArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outLowStopArg;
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
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outHighStopArg !== undefined && inHighF64 === inHigh && outHighStop !== inHighF64 && overlaps(outHighStop, inHighF64)) {
    if (overlapsPartly(outHighStop, inHighF64)) {
      throw sharedMemory('CKSP', 'outHighStop', 'prices.high');
    }
    inHighBody = outHighStop;
  }
  if (outHighStopArg !== undefined && inLowF64 === inLow && outHighStop !== inLowF64 && overlaps(outHighStop, inLowF64)) {
    if (overlapsPartly(outHighStop, inLowF64)) {
      throw sharedMemory('CKSP', 'outHighStop', 'prices.low');
    }
    inLowBody = outHighStop;
  }
  if (outHighStopArg !== undefined && inCloseF64 === inClose && outHighStop !== inCloseF64 && overlaps(outHighStop, inCloseF64)) {
    if (overlapsPartly(outHighStop, inCloseF64)) {
      throw sharedMemory('CKSP', 'outHighStop', 'prices.close');
    }
    inCloseBody = outHighStop;
  }
  if (outLowStopArg !== undefined && inHighF64 === inHigh && outLowStop !== inHighF64 && overlaps(outLowStop, inHighF64)) {
    if (overlapsPartly(outLowStop, inHighF64)) {
      throw sharedMemory('CKSP', 'outLowStop', 'prices.high');
    }
    inHighBody = outLowStop;
  }
  if (outLowStopArg !== undefined && inLowF64 === inLow && outLowStop !== inLowF64 && overlaps(outLowStop, inLowF64)) {
    if (overlapsPartly(outLowStop, inLowF64)) {
      throw sharedMemory('CKSP', 'outLowStop', 'prices.low');
    }
    inLowBody = outLowStop;
  }
  if (outLowStopArg !== undefined && inCloseF64 === inClose && outLowStop !== inCloseF64 && overlaps(outLowStop, inCloseF64)) {
    if (overlapsPartly(outLowStop, inCloseF64)) {
      throw sharedMemory('CKSP', 'outLowStop', 'prices.close');
    }
    inCloseBody = outLowStop;
  }
  if (outHighStopArg !== undefined && outLowStopArg !== undefined && overlaps(outHighStop, outLowStop)) {
    throw sharedMemory('CKSP', 'outHighStop', 'outLowStop');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ckspImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInMultiplier, optInStopPeriod, outBegIdx, outNBElement, outHighStop, outLowStop);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CKSP', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outHighStop: count === outHighStop.length ? outHighStop : outHighStop.subarray(0, count), outLowStop: count === outLowStop.length ? outLowStop : outLowStop.subarray(0, count) };
}
