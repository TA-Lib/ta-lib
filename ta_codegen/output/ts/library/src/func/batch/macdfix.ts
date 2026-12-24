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
 *  112400 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  071126 MF,CC  Inline the fixed-26/12 MACD lockstep pass (was a
 *                delegation to macd(...,0,0,...)); bit-exact, streamable.
 *  080926 MF,CC  Explicit no-smoothing signal at a signal period of 1.
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, macdfixLookbackPositional, macdfixOptionsOf } from '../shared/macdfix.ts';
import type { MacdfixOptions, MacdfixResult, macdfixLookback } from '../shared/macdfix.ts';

/** @internal */
export function macdfixImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMACD: Float64Array,
  outMACDSignal: Float64Array,
  outMACDHist: Float64Array,
): RetCode {
  let prevFast = 0;
  let prevSlow = 0;
  let prevSignal = 0;
  let signalValue = 0;
  let macdValue = 0;
  let tempReal = 0;
  let slowK = 0;
  let fastK = 0;
  let signalK = 0;
  let slowBeta = 0;
  let fastBeta = 0;
  let signalBeta = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let lookbackSignal = 0;
  let optInFastPeriod = 0;
  let optInSlowPeriod = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outMACD === outMACDSignal) || (outMACD === outMACDHist) || (outMACDSignal === outMACDHist)) {
    return RetCode.BAD_PARAM;
  }
  optInFastPeriod = 12;
  optInSlowPeriod = 26;
  /* MACDFIX is the fixed 26/12 MACD: the fast/slow periods and their
   * smoothing factors are hardcoded (the general MACD selects these
   * exact values when its fast/slow period arguments are 0). Only the
   * signal period is caller-provided.
   *    Fix 12 -> fastK = 0.15
   *    Fix 26 -> slowK = 0.075
   */
  fastK = 0.15;
  fastBeta = 1.0 - fastK;
  fastK = 1.0 - fastBeta;
  slowK = 0.075;
  slowBeta = 1.0 - slowK;
  slowK = 1.0 - slowBeta;
  /* A signal period of 1 disables signal-line smoothing: the signal IS the
   * MACD line and the histogram is exactly zero. The recursion, at a beta
   * of 0.0 and a k of 1.0, loses the sign of a -0.0 line value; the arm sits
   * on what is written, not on prevSignal, whose next step waits on it.
   */
  signalBeta = (optInSignalPeriod - 1) / (optInSignalPeriod + 1);
  signalK = 1.0 - signalBeta;
  if (signalBeta < 0.5) {
    signalBeta = 1.0 - signalK;
  }
  lookbackSignal = emaLookbackPositional(optInSignalPeriod, core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  lookbackTotal = lookbackSignal;
  lookbackTotal += emaLookbackPositional(26, core);
  /* fixed slow period */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Everything is computed in a single lockstep pass: each bar
   * advances the fast and slow EMA (two independent recursions),
   * their difference is the MACD line, and each MACD-line value
   * is immediately fed into the signal EMA. No temporary buffers.
   *
   * The arithmetic order below is the bit-exactness contract
   * (do not reorder or fuse operations):
   *  - EMA recursion: k*x + beta*prev. Each pair must sum to
   *    exactly 1.0, or a flat input drifts off its level.
   *  - Each EMA's default seed is the sum of its first 'period'
   *    inputs, accumulated from 0.0 in input order, divided by
   *    the period. The fast and slow seed windows end on the
   *    same bar. The signal EMA's is formed the same way from the
   *    first 'signal period' MACD-line values.
   *
   * In-place (an output == inReal) is supported: outputs at
   * [outIdx] are written only after inReal[startIdx+outIdx] was
   * read.
   */
  /* The first-bar seed does not move with startIdx: both price EMA
   * start on inReal[0], the signal EMA on the first MACD-line value of
   * the call.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevFast = inReal[0];
    prevSlow = inReal[0];
    today = 1;
    while (today <= startIdx - lookbackSignal) {
      tempReal = inReal[today++];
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
    macdValue = prevFast - prevSlow;
    prevSignal = macdValue;
  } else {
    /* Seed each price EMA with a simple average of its first
     * 'period' price bars. The fast window is the tail of the
     * slow window: consume the leading slow-only bars first,
     * then accumulate both over the shared bars.
     */
    today = startIdx - lookbackTotal;
    tempReal = 0.0;
    i = optInSlowPeriod - optInFastPeriod;
    while (i-- > 0) {
      tempReal += inReal[today++];
    }
    prevFast = 0.0;
    i = optInFastPeriod;
    while (i-- > 0) {
      prevFast += inReal[today];
      tempReal += inReal[today++];
    }
    prevSlow = tempReal / optInSlowPeriod;
    prevFast = prevFast / optInFastPeriod;
    /* Advance both EMA through their unstable period, up to the
     * first MACD-line bar.
     */
    while (today <= startIdx - lookbackSignal) {
      tempReal = inReal[today++];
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
    macdValue = prevFast - prevSlow;
    /* Seed the signal EMA with a simple average of the first
     * 'signal period' MACD-line values, accumulated as they are
     * produced.
     */
    prevSignal = 0.0;
    prevSignal += macdValue;
    i = optInSignalPeriod - 1;
    while (i-- > 0) {
      tempReal = inReal[today++];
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
      macdValue = prevFast - prevSlow;
      prevSignal += macdValue;
    }
    prevSignal = prevSignal / optInSignalPeriod;
  }
  /* Advance everything in lockstep through the unstable period
   * of the signal EMA, up to the first output bar.
   */
  while (today <= startIdx) {
    tempReal = inReal[today++];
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
    macdValue = prevFast - prevSlow;
    {
      const _a: number = signalBeta, _b: number = prevSignal, _c: number = signalK * macdValue;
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
  /* Stable zone: keep advancing in lockstep and write the three
   * outputs.
   */
  signalValue = prevSignal;
  if (optInSignalPeriod === 1) {
    signalValue = macdValue;
  }
  outMACD[0] = macdValue;
  outMACDSignal[0] = signalValue;
  outMACDHist[0] = macdValue - signalValue;
  outIdx = 1;
  while (today <= endIdx) {
    tempReal = inReal[today++];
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
    macdValue = prevFast - prevSlow;
    {
      const _a: number = signalBeta, _b: number = prevSignal, _c: number = signalK * macdValue;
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
    signalValue = prevSignal;
    if (optInSignalPeriod === 1) {
      signalValue = macdValue;
    }
    outMACD[outIdx] = macdValue;
    outMACDSignal[outIdx] = signalValue;
    outMACDHist[outIdx] = macdValue - signalValue;
    outIdx += 1;
  }
  /* All done! Indicate the output limits and return success. */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function macdfixPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInSignalPeriod: number,
  outMACD: Float64Array,
  outMACDSignal: Float64Array,
  outMACDHist: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MACDFIX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MACDFIX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('MACDFIX', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MACDFIX', startIdx, endIdx);
  }
  const guardLookback = macdfixLookbackPositional(optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MACDFIX', PARAM_RANGES, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MACDFIX', 'real', inReal, guardInLen);
  }
  if (!(outMACD instanceof Float64Array && outMACD.length >= guardOutLen && outMACD.length > 0 && Number.isInteger(outMACD.length))) {
    requireOutput('MACDFIX', 'outMacd', outMACD, guardOutLen, Float64Array);
  }
  if (!(outMACDSignal instanceof Float64Array && outMACDSignal.length >= guardOutLen && outMACDSignal.length > 0 && Number.isInteger(outMACDSignal.length))) {
    requireOutput('MACDFIX', 'outMacdSignal', outMACDSignal, guardOutLen, Float64Array);
  }
  if (!(outMACDHist instanceof Float64Array && outMACDHist.length >= guardOutLen && outMACDHist.length > 0 && Number.isInteger(outMACDHist.length))) {
    requireOutput('MACDFIX', 'outMacdHist', outMACDHist, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outMACD !== inRealF64 && overlaps(outMACD, inRealF64)) {
    if (overlapsPartly(outMACD, inRealF64)) {
      throw sharedMemory('MACDFIX', 'outMacd', 'real');
    }
    inRealBody = outMACD;
  }
  if (outMACDSignal !== inRealF64 && overlaps(outMACDSignal, inRealF64)) {
    if (overlapsPartly(outMACDSignal, inRealF64)) {
      throw sharedMemory('MACDFIX', 'outMacdSignal', 'real');
    }
    inRealBody = outMACDSignal;
  }
  if (outMACDHist !== inRealF64 && overlaps(outMACDHist, inRealF64)) {
    if (overlapsPartly(outMACDHist, inRealF64)) {
      throw sharedMemory('MACDFIX', 'outMacdHist', 'real');
    }
    inRealBody = outMACDHist;
  }
  if (overlaps(outMACD, outMACDSignal)) {
    throw sharedMemory('MACDFIX', 'outMacd', 'outMacdSignal');
  }
  if (overlaps(outMACD, outMACDHist)) {
    throw sharedMemory('MACDFIX', 'outMacd', 'outMacdHist');
  }
  if (overlaps(outMACDSignal, outMACDHist)) {
    throw sharedMemory('MACDFIX', 'outMacdSignal', 'outMacdHist');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = macdfixImpl(core, startIdx, endIdx, inRealBody, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MACDFIX', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * MACD with the fast/slow EMAs fixed to the classic 12/26 periods (with the
 * classic fixed smoothing factors 0.15 and 0.075), exposing only the signal
 * period. Signal-line crossovers and histogram sign flag momentum shifts.
 *
 * Formula and more info at
 * [ta-lib.org/functions/macdfix](https://ta-lib.org/functions/macdfix).
 *
 * **Notes**
 * - A signal period of 1 disables signal-line smoothing: the signal equals the
 *   MACD line and the histogram is zero. Before 0.6.5 this parameter value
 *   produced misaligned output (issues #48/#59).
 *
 * `outMacd[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link macdfixLookback} is a success with empty outputs.
 *
 * @param real - Source series (typically close)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MacdfixOptions}.
 * @returns `begIdx` and the values; see {@link MacdfixResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { macdfix } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outMacd,
 *   outMacdSignal,
 *   outMacdHist,
 * } = macdfix(series, { signalPeriod: 9 });
 * console.log(outMacd.length + ' values from bar ' + begIdx + ':');
 * console.log('outMacd = [' + outMacd[0]?.toFixed(4) + ', ..., ' + outMacd[outMacd.length - 1]?.toFixed(4) + ']');
 * console.log('outMacdSignal = [' + outMacdSignal[0]?.toFixed(4) + ', ..., ' + outMacdSignal[outMacdSignal.length - 1]?.toFixed(4) + ']');
 * console.log('outMacdHist = [' + outMacdHist[0]?.toFixed(4) + ', ..., ' + outMacdHist[outMacdHist.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`macd`](https://ta-lib.org/functions/macd)
 * @see [`macdext`](https://ta-lib.org/functions/macdext)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`apo`](https://ta-lib.org/functions/apo)
 */
export function macdfix(real: ArrayLike<number>, options?: MacdfixOptions): MacdfixResult {
  const o = macdfixOptionsOf('MACDFIX', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MACDFIX', 'real', real);
    }
  }
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MACDFIX', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outMACDArg = o.outMacd;
  const outMACDSignalArg = o.outMacdSignal;
  const outMACDHistArg = o.outMacdHist;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MACDFIX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MACDFIX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('MACDFIX', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MACDFIX', startIdx, endIdx);
  }
  const guardLookback = macdfixLookbackPositional(optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MACDFIX', PARAM_RANGES, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MACDFIX', 'real', inReal, guardInLen);
  }
  if (outMACDArg !== undefined && !(outMACDArg instanceof Float64Array && outMACDArg.length >= guardOutLen && outMACDArg.length > 0 && Number.isInteger(outMACDArg.length))) {
    requireOutput('MACDFIX', 'outMacd', outMACDArg, guardOutLen, Float64Array);
  }
  if (outMACDSignalArg !== undefined && !(outMACDSignalArg instanceof Float64Array && outMACDSignalArg.length >= guardOutLen && outMACDSignalArg.length > 0 && Number.isInteger(outMACDSignalArg.length))) {
    requireOutput('MACDFIX', 'outMacdSignal', outMACDSignalArg, guardOutLen, Float64Array);
  }
  if (outMACDHistArg !== undefined && !(outMACDHistArg instanceof Float64Array && outMACDHistArg.length >= guardOutLen && outMACDHistArg.length > 0 && Number.isInteger(outMACDHistArg.length))) {
    requireOutput('MACDFIX', 'outMacdHist', outMACDHistArg, guardOutLen, Float64Array);
  }
  const outMACD = outMACDArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMACDArg;
  const outMACDSignal = outMACDSignalArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMACDSignalArg;
  const outMACDHist = outMACDHistArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMACDHistArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outMACDArg !== undefined && inRealF64 === inReal && outMACD !== inRealF64 && overlaps(outMACD, inRealF64)) {
    if (overlapsPartly(outMACD, inRealF64)) {
      throw sharedMemory('MACDFIX', 'outMacd', 'real');
    }
    inRealBody = outMACD;
  }
  if (outMACDSignalArg !== undefined && inRealF64 === inReal && outMACDSignal !== inRealF64 && overlaps(outMACDSignal, inRealF64)) {
    if (overlapsPartly(outMACDSignal, inRealF64)) {
      throw sharedMemory('MACDFIX', 'outMacdSignal', 'real');
    }
    inRealBody = outMACDSignal;
  }
  if (outMACDHistArg !== undefined && inRealF64 === inReal && outMACDHist !== inRealF64 && overlaps(outMACDHist, inRealF64)) {
    if (overlapsPartly(outMACDHist, inRealF64)) {
      throw sharedMemory('MACDFIX', 'outMacdHist', 'real');
    }
    inRealBody = outMACDHist;
  }
  if (outMACDArg !== undefined && outMACDSignalArg !== undefined && overlaps(outMACD, outMACDSignal)) {
    throw sharedMemory('MACDFIX', 'outMacd', 'outMacdSignal');
  }
  if (outMACDArg !== undefined && outMACDHistArg !== undefined && overlaps(outMACD, outMACDHist)) {
    throw sharedMemory('MACDFIX', 'outMacd', 'outMacdHist');
  }
  if (outMACDSignalArg !== undefined && outMACDHistArg !== undefined && overlaps(outMACDSignal, outMACDHist)) {
    throw sharedMemory('MACDFIX', 'outMacdSignal', 'outMacdHist');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = macdfixImpl(core, startIdx, endIdx, inRealBody, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MACDFIX', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outMacd: count === outMACD.length ? outMACD : outMACD.subarray(0, count), outMacdSignal: count === outMACDSignal.length ? outMACDSignal : outMACDSignal.subarray(0, count), outMacdHist: count === outMACDHist.length ? outMACDHist : outMACDHist.subarray(0, count) };
}
