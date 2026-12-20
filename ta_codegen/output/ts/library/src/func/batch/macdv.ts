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
 *  103126 MF,CC  Creation (#570).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { atrLookbackPositional } from '../shared/atr.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, macdvLookbackPositional, macdvOptionsOf } from '../shared/macdv.ts';
import type { MacdvOptions, MacdvResult, macdvLookback } from '../shared/macdv.ts';

/** @internal */
export function macdvImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMACDV: Float64Array,
  outMACDVSignal: Float64Array,
  outMACDVHist: Float64Array,
): RetCode {
  let prevFast = 0;
  let prevSlow = 0;
  let prevATR = 0;
  let prevSignal = 0;
  let lineValue = 0;
  let tempReal = 0;
  let slowK = 0;
  let fastK = 0;
  let signalK = 0;
  let slowBeta = 0;
  let fastBeta = 0;
  let signalBeta = 0;
  let wAlpha = 0;
  let wBeta = 0;
  let periodTotal = 0;
  let val2 = 0;
  let val3 = 0;
  let greatest = 0;
  let spread = 0;
  let bandScale = 0;
  let periodScale = 0;
  let tempCY = 0;
  let tempLT = 0;
  let tempHT = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let tempInteger = 0;
  let lookbackTotal = 0;
  let lookbackSignal = 0;
  let lookbackSlow = 0;
  let lookbackFast = 0;
  let lookbackATR = 0;
  let lineIdx = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 12;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 26;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outMACDV === outMACDVSignal) || (outMACDV === outMACDVHist) || (outMACDVSignal === outMACDVHist)) {
    return RetCode.BAD_PARAM;
  }
  /* Make sure slow is really slower than
   * the fast period! if not, swap...
   */
  if (optInSlowPeriod < optInFastPeriod) {
    /* swap */
    tempInteger = optInSlowPeriod;
    optInSlowPeriod = optInFastPeriod;
    optInFastPeriod = tempInteger;
  }
  /* ema.c's k and beta for the three EMA, macd.c's spelling. */
  slowBeta = (optInSlowPeriod - 1) / (optInSlowPeriod + 1);
  slowK = 1.0 - slowBeta;
  if (slowBeta < 0.5) {
    slowBeta = 1.0 - slowK;
  }
  fastBeta = (optInFastPeriod - 1) / (optInFastPeriod + 1);
  fastK = 1.0 - fastBeta;
  if (fastBeta < 0.5) {
    fastBeta = 1.0 - fastK;
  }
  /* A signal period of 1 disables signal-line smoothing: the signal IS the
   * MACD-V line and the histogram is exactly zero. The recursion below, at a
   * k of 1.0 and a beta of 0.0, does not keep the sign of a -0.0 line value;
   * hence the explicit arm at each step.
   */
  signalBeta = (optInSignalPeriod - 1) / (optInSignalPeriod + 1);
  signalK = 1.0 - signalBeta;
  if (signalBeta < 0.5) {
    signalBeta = 1.0 - signalK;
  }
  /* atr.c's Wilder coefficients: wAlpha derived FROM wBeta, never the
   * reverse, so that the pair is the one TA_ATR runs.
   */
  wBeta = (optInSlowPeriod - 1) / optInSlowPeriod;
  wAlpha = 1.0 - wBeta;
  /* An EMA of a constant can settle short of it by a number of ulps that
   * grows in proportion to the period.
   */
  periodScale = (optInSlowPeriod + 1);
  lookbackSignal = emaLookbackPositional(optInSignalPeriod, core);
  lookbackSlow = emaLookbackPositional(optInSlowPeriod, core);
  lookbackFast = emaLookbackPositional(optInFastPeriod, core);
  lookbackATR = atrLookbackPositional(optInSlowPeriod, core);
  lookbackTotal = macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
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
  /* Everything is computed in a single lockstep pass: each bar advances the
   * fast EMA, the slow EMA and the Average True Range, the scaled quotient
   * is the MACD-V line, and each line value is immediately fed into the
   * signal EMA. No temporary buffers.
   *
   * The arithmetic order below is the bit-exactness contract with TA_EMA,
   * TA_MACD and TA_ATR (do not reorder or fuse operations):
   *  - EMA recursion: k*x + beta*prev, with ema.c's k and beta.
   *  - True Range: start from high-low, then compare/replace with the two
   *    previous-close distances, in that order; Wilder smoothing in ONE
   *    statement.
   *  - Each recursion's default seed is the sum of its first 'period' inputs,
   *    accumulated from 0.0 in input order, divided by the period. The
   *    signal EMA's is formed the same way from the first 'signal period'
   *    line values.
   *  - The line is the spread divided by the Average True Range, then
   *    scaled: what a caller dividing TA_MACD by TA_ATR computes.
   *
   * In-place (an output == an input) is supported: outputs at [outIdx] are
   * written only after every input at or before bar startIdx+outIdx was
   * read, and the previous close is re-read from the input one bar back,
   * which no output store has reached.
   */
  /* Each leg is seeded where the shipped function seeds it and warmed up to
   * lineIdx, the first MACD-V line bar, so each is the shipped function
   * entered at that bar and nothing here over-warms the shorter one: a caller
   * who wants a leg converged sets that function's unstable period, exactly
   * as when calling it directly.
   */
  lineIdx = startIdx - lookbackSignal;
  /* The first-bar seed does not move with startIdx: both EMA start on
   * inClose[0], the signal EMA on the first line value of the call.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevSlow = inClose[0];
    prevFast = inClose[0];
    today = 1;
    while (today <= lineIdx) {
      tempReal = inClose[today++];
      {
        const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        prevFast = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        prevSlow = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
  } else {
    /* Slow EMA. */
    today = lineIdx - lookbackSlow;
    tempReal = 0.0;
    i = optInSlowPeriod;
    while (i-- > 0) {
      tempReal += inClose[today++];
    }
    prevSlow = tempReal / optInSlowPeriod;
    while (today <= lineIdx) {
      tempReal = inClose[today++];
      {
        const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        prevSlow = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
    /* Fast EMA. */
    today = lineIdx - lookbackFast;
    tempReal = 0.0;
    i = optInFastPeriod;
    while (i-- > 0) {
      tempReal += inClose[today++];
    }
    prevFast = tempReal / optInFastPeriod;
    while (today <= lineIdx) {
      tempReal = inClose[today++];
      {
        const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        prevFast = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
  }
  /* Average True Range: the first True Range consumes a previous close. */
  today = lineIdx - lookbackATR + 1;
  periodTotal = 0.0;
  i = optInSlowPeriod;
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
  prevATR = periodTotal / optInSlowPeriod;
  while (today <= lineIdx) {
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
  }
  /* Without price movement the line answers its neutral point, 0.0 (#570).
   * In a flat run the Wilder average only decays, to a subnormal floor,
   * while the spread stalls at the EMAs' rounding residue, so an exact test
   * lets their quotient grow until it overflows. Both are therefore tested
   * against the EMAs' own magnitude times the residue's period factor: that
   * also bounds |line| for any finite input, which a scale taken from the
   * close cannot, since a close may lie outside its bar and be zero.
   */
  spread = prevFast - prevSlow;
  bandScale = Math.abs(prevFast);
  if (Math.abs(prevSlow) > bandScale) {
    bandScale = Math.abs(prevSlow);
  }
  bandScale = bandScale * periodScale;
  lineValue = 0.0;
  if (!(Math.abs(spread) <= 0.00000000000001 * (bandScale)) && !(Math.abs(prevATR) <= 0.00000000000001 * (bandScale)) && prevATR >= 2.2250738585072014e-308) {
    lineValue = spread / prevATR * 100.0;
  }
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevSignal = lineValue;
  } else {
    /* Seed the signal EMA with a simple average of the first 'signal period'
     * line values, accumulated as they are produced.
     */
    prevSignal = 0.0;
    prevSignal += lineValue;
    i = optInSignalPeriod - 1;
    while (i-- > 0) {
      tempLT = inLow[today];
      tempHT = inHigh[today];
      tempCY = inClose[today - 1];
      tempReal = inClose[today];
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
      {
        const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        prevFast = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        prevSlow = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      spread = prevFast - prevSlow;
      bandScale = Math.abs(prevFast);
      if (Math.abs(prevSlow) > bandScale) {
        bandScale = Math.abs(prevSlow);
      }
      bandScale = bandScale * periodScale;
      lineValue = 0.0;
      if (!(Math.abs(spread) <= 0.00000000000001 * (bandScale)) && !(Math.abs(prevATR) <= 0.00000000000001 * (bandScale)) && prevATR >= 2.2250738585072014e-308) {
        lineValue = spread / prevATR * 100.0;
      }
      prevSignal += lineValue;
      today += 1;
    }
    prevSignal = prevSignal / optInSignalPeriod;
  }
  /* Advance everything in lockstep through the unstable period of the
   * signal EMA, up to the first output bar.
   */
  while (today <= startIdx) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    tempReal = inClose[today];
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
    {
      const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevFast = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevSlow = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    spread = prevFast - prevSlow;
    bandScale = Math.abs(prevFast);
    if (Math.abs(prevSlow) > bandScale) {
      bandScale = Math.abs(prevSlow);
    }
    bandScale = bandScale * periodScale;
    lineValue = 0.0;
    if (!(Math.abs(spread) <= 0.00000000000001 * (bandScale)) && !(Math.abs(prevATR) <= 0.00000000000001 * (bandScale)) && prevATR >= 2.2250738585072014e-308) {
      lineValue = spread / prevATR * 100.0;
    }
    if (optInSignalPeriod === 1) {
      prevSignal = lineValue;
    } else {
      {
        const _a: number = signalBeta, _b: number = prevSignal, _c: number = signalK * lineValue;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        prevSignal = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
    today += 1;
  }
  /* Stable zone: keep advancing in lockstep and write the three outputs. */
  outMACDV[0] = lineValue;
  outMACDVSignal[0] = prevSignal;
  outMACDVHist[0] = lineValue - prevSignal;
  outIdx = 1;
  while (today <= endIdx) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    tempReal = inClose[today];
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
    {
      const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevFast = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      prevSlow = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    spread = prevFast - prevSlow;
    bandScale = Math.abs(prevFast);
    if (Math.abs(prevSlow) > bandScale) {
      bandScale = Math.abs(prevSlow);
    }
    bandScale = bandScale * periodScale;
    lineValue = 0.0;
    if (!(Math.abs(spread) <= 0.00000000000001 * (bandScale)) && !(Math.abs(prevATR) <= 0.00000000000001 * (bandScale)) && prevATR >= 2.2250738585072014e-308) {
      lineValue = spread / prevATR * 100.0;
    }
    if (optInSignalPeriod === 1) {
      prevSignal = lineValue;
    } else {
      {
        const _a: number = signalBeta, _b: number = prevSignal, _c: number = signalK * lineValue;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
        prevSignal = _w && (_pl === 0 || _v === 0) ? _th
          : _w && _v2 !== (_th + _v2) - _th ? _th + _v
          : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
    outMACDV[outIdx] = lineValue;
    outMACDVSignal[outIdx] = prevSignal;
    outMACDVHist[outIdx] = lineValue - prevSignal;
    outIdx += 1;
    today += 1;
  }
  /* All done! Indicate the output limits and return success. */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function macdvPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outMACDV: Float64Array,
  outMACDVSignal: Float64Array,
  outMACDVHist: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MACDV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MACDV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('MACDV', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('MACDV', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('MACDV', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MACDV', startIdx, endIdx);
  }
  const guardLookback = macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MACDV', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('MACDV', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('MACDV', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('MACDV', 'prices.close', inClose, guardInLen);
  }
  if (!(outMACDV instanceof Float64Array && outMACDV.length >= guardOutLen && outMACDV.length > 0 && Number.isInteger(outMACDV.length))) {
    requireOutput('MACDV', 'outMacdv', outMACDV, guardOutLen, Float64Array);
  }
  if (!(outMACDVSignal instanceof Float64Array && outMACDVSignal.length >= guardOutLen && outMACDVSignal.length > 0 && Number.isInteger(outMACDVSignal.length))) {
    requireOutput('MACDV', 'outMacdvSignal', outMACDVSignal, guardOutLen, Float64Array);
  }
  if (!(outMACDVHist instanceof Float64Array && outMACDVHist.length >= guardOutLen && outMACDVHist.length > 0 && Number.isInteger(outMACDVHist.length))) {
    requireOutput('MACDV', 'outMacdvHist', outMACDVHist, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outMACDV !== inHighF64 && overlaps(outMACDV, inHighF64)) {
    if (overlapsPartly(outMACDV, inHighF64)) {
      throw sharedMemory('MACDV', 'outMacdv', 'prices.high');
    }
    inHighBody = outMACDV;
  }
  if (outMACDV !== inLowF64 && overlaps(outMACDV, inLowF64)) {
    if (overlapsPartly(outMACDV, inLowF64)) {
      throw sharedMemory('MACDV', 'outMacdv', 'prices.low');
    }
    inLowBody = outMACDV;
  }
  if (outMACDV !== inCloseF64 && overlaps(outMACDV, inCloseF64)) {
    if (overlapsPartly(outMACDV, inCloseF64)) {
      throw sharedMemory('MACDV', 'outMacdv', 'prices.close');
    }
    inCloseBody = outMACDV;
  }
  if (outMACDVSignal !== inHighF64 && overlaps(outMACDVSignal, inHighF64)) {
    if (overlapsPartly(outMACDVSignal, inHighF64)) {
      throw sharedMemory('MACDV', 'outMacdvSignal', 'prices.high');
    }
    inHighBody = outMACDVSignal;
  }
  if (outMACDVSignal !== inLowF64 && overlaps(outMACDVSignal, inLowF64)) {
    if (overlapsPartly(outMACDVSignal, inLowF64)) {
      throw sharedMemory('MACDV', 'outMacdvSignal', 'prices.low');
    }
    inLowBody = outMACDVSignal;
  }
  if (outMACDVSignal !== inCloseF64 && overlaps(outMACDVSignal, inCloseF64)) {
    if (overlapsPartly(outMACDVSignal, inCloseF64)) {
      throw sharedMemory('MACDV', 'outMacdvSignal', 'prices.close');
    }
    inCloseBody = outMACDVSignal;
  }
  if (outMACDVHist !== inHighF64 && overlaps(outMACDVHist, inHighF64)) {
    if (overlapsPartly(outMACDVHist, inHighF64)) {
      throw sharedMemory('MACDV', 'outMacdvHist', 'prices.high');
    }
    inHighBody = outMACDVHist;
  }
  if (outMACDVHist !== inLowF64 && overlaps(outMACDVHist, inLowF64)) {
    if (overlapsPartly(outMACDVHist, inLowF64)) {
      throw sharedMemory('MACDV', 'outMacdvHist', 'prices.low');
    }
    inLowBody = outMACDVHist;
  }
  if (outMACDVHist !== inCloseF64 && overlaps(outMACDVHist, inCloseF64)) {
    if (overlapsPartly(outMACDVHist, inCloseF64)) {
      throw sharedMemory('MACDV', 'outMacdvHist', 'prices.close');
    }
    inCloseBody = outMACDVHist;
  }
  if (overlaps(outMACDV, outMACDVSignal)) {
    throw sharedMemory('MACDV', 'outMacdv', 'outMacdvSignal');
  }
  if (overlaps(outMACDV, outMACDVHist)) {
    throw sharedMemory('MACDV', 'outMacdv', 'outMacdvHist');
  }
  if (overlaps(outMACDVSignal, outMACDVHist)) {
    throw sharedMemory('MACDV', 'outMacdvSignal', 'outMacdvHist');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = macdvImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACDV, outMACDVSignal, outMACDVHist);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MACDV', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * MACD-V, Alex Spiroglou's volatility-normalised MACD: the spread of a fast and a
 * slow EMA of the close over the Average True Range, times 100. Like MACD it comes
 * with an EMA-smoothed signal line and their histogram. Dividing by the ATR
 * expresses momentum in units of the instrument's own volatility, so one reading
 * means the same thing across instruments, timeframes and volatility regimes,
 * where the raw MACD spread does not. Spiroglou reads the line in ranges: beyond
 * 150 or -150 is an overextended move, between -50 and 50 a ranging market, and
 * the bands in between a trend.
 *
 * Formula and more info at
 * [ta-lib.org/functions/macdv](https://ta-lib.org/functions/macdv).
 *
 * **Notes**
 * - The Average True Range is Wilder's, over the slow period: the publication's
 *   `ATR(26)` beside the 26-bar slow EMA, so one parameter sets both. Without
 *   price movement the line falls to 0, its neutral point.
 * - The two price EMAs and the Average True Range each warm up as when calling
 *   `EMA` and `ATR` directly, so a caller who wants the line converged sets
 *   `FuncUnstId.EMA` and `FuncUnstId.ATR`, as for those functions.
 * - If the slow period is set smaller than the fast period, the two are swapped so
 *   the slow EMA is always the longer one, as `MACD` does; the ATR period follows
 *   the slow period after the swap.
 * - A signal period of 1 disables signal-line smoothing: the signal equals the
 *   MACD-V line and the histogram is zero.
 * - The publication's MACD section writes the histogram as the signal line minus
 *   the MACD line; its reading of the histogram ("above 40" is stretched to the
 *   upside) holds only for MACD-V minus the signal, which is what is emitted here,
 *   as for `MACD`.
 *
 * `outMacdv[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link macdvLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MacdvOptions}.
 * @returns `begIdx` and the values; see {@link MacdvResult}. Each output is a view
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
 * import { macdv } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outMacdv,
 *   outMacdvSignal,
 *   outMacdvHist,
 * } = macdv({ high, low, close }, {
 *   fastPeriod: 12,
 *   slowPeriod: 26,
 *   signalPeriod: 9,
 * });
 * console.log(outMacdv.length + ' values from bar ' + begIdx + ':');
 * console.log('outMacdv = [' + outMacdv[0]?.toFixed(4) + ', ..., ' + outMacdv[outMacdv.length - 1]?.toFixed(4) + ']');
 * console.log('outMacdvSignal = [' + outMacdvSignal[0]?.toFixed(4) + ', ..., ' + outMacdvSignal[outMacdvSignal.length - 1]?.toFixed(4) + ']');
 * console.log('outMacdvHist = [' + outMacdvHist[0]?.toFixed(4) + ', ..., ' + outMacdvHist[outMacdvHist.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`macd`](https://ta-lib.org/functions/macd)
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`apo`](https://ta-lib.org/functions/apo)
 * @see [`ppo`](https://ta-lib.org/functions/ppo)
 */
export function macdv(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MacdvOptions): MacdvResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('MACDV', 'prices', prices);
  }
  const o = macdvOptionsOf('MACDV', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('MACDV', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('MACDV', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('MACDV', 'prices.close', prices.close);
    }
  }
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MACDV', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outMACDVArg = o.outMacdv;
  const outMACDVSignalArg = o.outMacdvSignal;
  const outMACDVHistArg = o.outMacdvHist;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MACDV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MACDV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('MACDV', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('MACDV', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('MACDV', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MACDV', startIdx, endIdx);
  }
  const guardLookback = macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MACDV', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('MACDV', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('MACDV', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('MACDV', 'prices.close', inClose, guardInLen);
  }
  if (outMACDVArg !== undefined && !(outMACDVArg instanceof Float64Array && outMACDVArg.length >= guardOutLen && outMACDVArg.length > 0 && Number.isInteger(outMACDVArg.length))) {
    requireOutput('MACDV', 'outMacdv', outMACDVArg, guardOutLen, Float64Array);
  }
  if (outMACDVSignalArg !== undefined && !(outMACDVSignalArg instanceof Float64Array && outMACDVSignalArg.length >= guardOutLen && outMACDVSignalArg.length > 0 && Number.isInteger(outMACDVSignalArg.length))) {
    requireOutput('MACDV', 'outMacdvSignal', outMACDVSignalArg, guardOutLen, Float64Array);
  }
  if (outMACDVHistArg !== undefined && !(outMACDVHistArg instanceof Float64Array && outMACDVHistArg.length >= guardOutLen && outMACDVHistArg.length > 0 && Number.isInteger(outMACDVHistArg.length))) {
    requireOutput('MACDV', 'outMacdvHist', outMACDVHistArg, guardOutLen, Float64Array);
  }
  const outMACDV = outMACDVArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMACDVArg;
  const outMACDVSignal = outMACDVSignalArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMACDVSignalArg;
  const outMACDVHist = outMACDVHistArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMACDVHistArg;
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
  if (outMACDVArg !== undefined && inHighF64 === inHigh && outMACDV !== inHighF64 && overlaps(outMACDV, inHighF64)) {
    if (overlapsPartly(outMACDV, inHighF64)) {
      throw sharedMemory('MACDV', 'outMacdv', 'prices.high');
    }
    inHighBody = outMACDV;
  }
  if (outMACDVArg !== undefined && inLowF64 === inLow && outMACDV !== inLowF64 && overlaps(outMACDV, inLowF64)) {
    if (overlapsPartly(outMACDV, inLowF64)) {
      throw sharedMemory('MACDV', 'outMacdv', 'prices.low');
    }
    inLowBody = outMACDV;
  }
  if (outMACDVArg !== undefined && inCloseF64 === inClose && outMACDV !== inCloseF64 && overlaps(outMACDV, inCloseF64)) {
    if (overlapsPartly(outMACDV, inCloseF64)) {
      throw sharedMemory('MACDV', 'outMacdv', 'prices.close');
    }
    inCloseBody = outMACDV;
  }
  if (outMACDVSignalArg !== undefined && inHighF64 === inHigh && outMACDVSignal !== inHighF64 && overlaps(outMACDVSignal, inHighF64)) {
    if (overlapsPartly(outMACDVSignal, inHighF64)) {
      throw sharedMemory('MACDV', 'outMacdvSignal', 'prices.high');
    }
    inHighBody = outMACDVSignal;
  }
  if (outMACDVSignalArg !== undefined && inLowF64 === inLow && outMACDVSignal !== inLowF64 && overlaps(outMACDVSignal, inLowF64)) {
    if (overlapsPartly(outMACDVSignal, inLowF64)) {
      throw sharedMemory('MACDV', 'outMacdvSignal', 'prices.low');
    }
    inLowBody = outMACDVSignal;
  }
  if (outMACDVSignalArg !== undefined && inCloseF64 === inClose && outMACDVSignal !== inCloseF64 && overlaps(outMACDVSignal, inCloseF64)) {
    if (overlapsPartly(outMACDVSignal, inCloseF64)) {
      throw sharedMemory('MACDV', 'outMacdvSignal', 'prices.close');
    }
    inCloseBody = outMACDVSignal;
  }
  if (outMACDVHistArg !== undefined && inHighF64 === inHigh && outMACDVHist !== inHighF64 && overlaps(outMACDVHist, inHighF64)) {
    if (overlapsPartly(outMACDVHist, inHighF64)) {
      throw sharedMemory('MACDV', 'outMacdvHist', 'prices.high');
    }
    inHighBody = outMACDVHist;
  }
  if (outMACDVHistArg !== undefined && inLowF64 === inLow && outMACDVHist !== inLowF64 && overlaps(outMACDVHist, inLowF64)) {
    if (overlapsPartly(outMACDVHist, inLowF64)) {
      throw sharedMemory('MACDV', 'outMacdvHist', 'prices.low');
    }
    inLowBody = outMACDVHist;
  }
  if (outMACDVHistArg !== undefined && inCloseF64 === inClose && outMACDVHist !== inCloseF64 && overlaps(outMACDVHist, inCloseF64)) {
    if (overlapsPartly(outMACDVHist, inCloseF64)) {
      throw sharedMemory('MACDV', 'outMacdvHist', 'prices.close');
    }
    inCloseBody = outMACDVHist;
  }
  if (outMACDVArg !== undefined && outMACDVSignalArg !== undefined && overlaps(outMACDV, outMACDVSignal)) {
    throw sharedMemory('MACDV', 'outMacdv', 'outMacdvSignal');
  }
  if (outMACDVArg !== undefined && outMACDVHistArg !== undefined && overlaps(outMACDV, outMACDVHist)) {
    throw sharedMemory('MACDV', 'outMacdv', 'outMacdvHist');
  }
  if (outMACDVSignalArg !== undefined && outMACDVHistArg !== undefined && overlaps(outMACDVSignal, outMACDVHist)) {
    throw sharedMemory('MACDV', 'outMacdvSignal', 'outMacdvHist');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = macdvImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACDV, outMACDVSignal, outMACDVHist);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MACDV', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outMacdv: count === outMACDV.length ? outMACDV : outMACDV.subarray(0, count), outMacdvSignal: count === outMACDVSignal.length ? outMACDVSignal : outMACDVSignal.subarray(0, count), outMacdvHist: count === outMACDVHist.length ? outMACDVHist : outMACDVHist.subarray(0, count) };
}
