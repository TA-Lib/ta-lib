// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  JPP      JP Pienaar (j.pienaar@mci.co.za)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112400 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  080403 JPP    Fix #767653 for logic when swapping periods.
 *  070526 MF,CC  Speed optimization: compute the two price EMA, the
 *                signal line and the histogram in a single lockstep
 *                pass (bit-exact, no temporary buffers).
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
import { PARAM_RANGES, macdLookbackPositional, macdOptionsOf } from '../shared/macd.ts';
import type { MacdOptions, MacdResult, macdLookback } from '../shared/macd.ts';

/** @internal */
export function macdImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInFastPeriod: number,
  optInSlowPeriod: number,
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
  let tempInteger = 0;
  let lookbackTotal = 0;
  let lookbackSignal = 0;
  let lookbackSlow = 0;
  let fastToday = 0;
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
  if ((outMACD === outMACDSignal) || (outMACD === outMACDHist) || (outMACDSignal === outMACDHist)) {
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
  /* The fixed 26/12 MACD: k of 0.075 and 0.15, as near as a pair summing
   * to exactly 1.0 comes.
   */
  if (optInSlowPeriod === 0) {
    /* Fix 26 */
    optInSlowPeriod = 26;
    slowBeta = 1.0 - 0.075;
  } else {
    slowBeta = (optInSlowPeriod - 1) / (optInSlowPeriod + 1);
  }
  slowK = 1.0 - slowBeta;
  if (slowBeta < 0.5) {
    slowBeta = 1.0 - slowK;
  }
  if (optInFastPeriod === 0) {
    /* Fix 12 */
    optInFastPeriod = 12;
    fastBeta = 1.0 - 0.15;
  } else {
    fastBeta = (optInFastPeriod - 1) / (optInFastPeriod + 1);
  }
  fastK = 1.0 - fastBeta;
  if (fastBeta < 0.5) {
    fastBeta = 1.0 - fastK;
  }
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
  lookbackSlow = emaLookbackPositional(optInSlowPeriod, core);
  lookbackTotal = lookbackSignal + lookbackSlow;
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
   *    the period. The signal EMA's is formed the same way from the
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
     * 'period' price bars, each window placed by that EMA's own
     * lookback, so that the line is TA_EMA(fast) - TA_EMA(slow) to
     * rounding from its first bar. The slow EMA then runs alone to the
     * end of the fast window.
     *
     * ema_lookback(n) - n must never decrease as n grows: a fast
     * window ending before the slow one would skip bars of the fast
     * EMA, and one starting before it would read below the lookback.
     */
    today = startIdx - lookbackTotal;
    tempReal = 0.0;
    i = optInSlowPeriod;
    while (i-- > 0) {
      tempReal += inReal[today++];
    }
    prevSlow = tempReal / optInSlowPeriod;
    fastToday = startIdx - lookbackTotal + (lookbackSlow - emaLookbackPositional(optInFastPeriod, core));
    prevFast = 0.0;
    i = optInFastPeriod;
    while (i-- > 0) {
      prevFast += inReal[fastToday++];
    }
    prevFast = prevFast / optInFastPeriod;
    while (today < fastToday) {
      tempReal = inReal[today++];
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
export function macdPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outMACD: Float64Array,
  outMACDSignal: Float64Array,
  outMACDHist: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MACD', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MACD', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('MACD', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('MACD', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('MACD', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MACD', startIdx, endIdx);
  }
  const guardLookback = macdLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MACD', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MACD', 'real', inReal, guardInLen);
  }
  if (!(outMACD instanceof Float64Array && outMACD.length >= guardOutLen && outMACD.length > 0 && Number.isInteger(outMACD.length))) {
    requireOutput('MACD', 'outMacd', outMACD, guardOutLen, Float64Array);
  }
  if (!(outMACDSignal instanceof Float64Array && outMACDSignal.length >= guardOutLen && outMACDSignal.length > 0 && Number.isInteger(outMACDSignal.length))) {
    requireOutput('MACD', 'outMacdSignal', outMACDSignal, guardOutLen, Float64Array);
  }
  if (!(outMACDHist instanceof Float64Array && outMACDHist.length >= guardOutLen && outMACDHist.length > 0 && Number.isInteger(outMACDHist.length))) {
    requireOutput('MACD', 'outMacdHist', outMACDHist, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outMACD !== inRealF64 && overlaps(outMACD, inRealF64)) {
    if (overlapsPartly(outMACD, inRealF64)) {
      throw sharedMemory('MACD', 'outMacd', 'real');
    }
    inRealBody = outMACD;
  }
  if (outMACDSignal !== inRealF64 && overlaps(outMACDSignal, inRealF64)) {
    if (overlapsPartly(outMACDSignal, inRealF64)) {
      throw sharedMemory('MACD', 'outMacdSignal', 'real');
    }
    inRealBody = outMACDSignal;
  }
  if (outMACDHist !== inRealF64 && overlaps(outMACDHist, inRealF64)) {
    if (overlapsPartly(outMACDHist, inRealF64)) {
      throw sharedMemory('MACD', 'outMacdHist', 'real');
    }
    inRealBody = outMACDHist;
  }
  if (overlaps(outMACD, outMACDSignal)) {
    throw sharedMemory('MACD', 'outMacd', 'outMacdSignal');
  }
  if (overlaps(outMACD, outMACDHist)) {
    throw sharedMemory('MACD', 'outMacd', 'outMacdHist');
  }
  if (overlaps(outMACDSignal, outMACDHist)) {
    throw sharedMemory('MACD', 'outMacdSignal', 'outMacdHist');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = macdImpl(core, startIdx, endIdx, inRealBody, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MACD', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Moving Average Convergence/Divergence: the difference between a fast and a slow
 * EMA of the input, plus an EMA-smoothed signal line and their histogram. MACD
 * crossing its signal line and histogram sign changes flag momentum shifts.
 *
 * Formula and more info at
 * [ta-lib.org/functions/macd](https://ta-lib.org/functions/macd).
 *
 * **Notes**
 * - If the slow period is set smaller than the fast period, the two are swapped so
 *   the slow EMA is always the longer one.
 * - A signal period of 1 disables signal-line smoothing: the signal equals the
 *   MACD line and the histogram is zero. Before 0.6.5 this parameter value
 *   produced misaligned output (issues #48/#59).
 *
 * `outMacd[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link macdLookback} is a success with empty outputs.
 *
 * @param real - Input series (typically close)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MacdOptions}.
 * @returns `begIdx` and the values; see {@link MacdResult}. Each output is a view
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
 * import { macd } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outMacd,
 *   outMacdSignal,
 *   outMacdHist,
 * } = macd(series, { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 });
 * console.log(outMacd.length + ' values from bar ' + begIdx + ':');
 * console.log('outMacd = [' + outMacd[0]?.toFixed(4) + ', ..., ' + outMacd[outMacd.length - 1]?.toFixed(4) + ']');
 * console.log('outMacdSignal = [' + outMacdSignal[0]?.toFixed(4) + ', ..., ' + outMacdSignal[outMacdSignal.length - 1]?.toFixed(4) + ']');
 * console.log('outMacdHist = [' + outMacdHist[0]?.toFixed(4) + ', ..., ' + outMacdHist[outMacdHist.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`macdext`](https://ta-lib.org/functions/macdext)
 * @see [`macdfix`](https://ta-lib.org/functions/macdfix)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`apo`](https://ta-lib.org/functions/apo)
 */
export function macd(real: ArrayLike<number>, options?: MacdOptions): MacdResult {
  const o = macdOptionsOf('MACD', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MACD', 'real', real);
    }
  }
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MACD', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outMACDArg = o.outMacd;
  const outMACDSignalArg = o.outMacdSignal;
  const outMACDHistArg = o.outMacdHist;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MACD', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MACD', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('MACD', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('MACD', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('MACD', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MACD', startIdx, endIdx);
  }
  const guardLookback = macdLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MACD', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MACD', 'real', inReal, guardInLen);
  }
  if (outMACDArg !== undefined && !(outMACDArg instanceof Float64Array && outMACDArg.length >= guardOutLen && outMACDArg.length > 0 && Number.isInteger(outMACDArg.length))) {
    requireOutput('MACD', 'outMacd', outMACDArg, guardOutLen, Float64Array);
  }
  if (outMACDSignalArg !== undefined && !(outMACDSignalArg instanceof Float64Array && outMACDSignalArg.length >= guardOutLen && outMACDSignalArg.length > 0 && Number.isInteger(outMACDSignalArg.length))) {
    requireOutput('MACD', 'outMacdSignal', outMACDSignalArg, guardOutLen, Float64Array);
  }
  if (outMACDHistArg !== undefined && !(outMACDHistArg instanceof Float64Array && outMACDHistArg.length >= guardOutLen && outMACDHistArg.length > 0 && Number.isInteger(outMACDHistArg.length))) {
    requireOutput('MACD', 'outMacdHist', outMACDHistArg, guardOutLen, Float64Array);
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
      throw sharedMemory('MACD', 'outMacd', 'real');
    }
    inRealBody = outMACD;
  }
  if (outMACDSignalArg !== undefined && inRealF64 === inReal && outMACDSignal !== inRealF64 && overlaps(outMACDSignal, inRealF64)) {
    if (overlapsPartly(outMACDSignal, inRealF64)) {
      throw sharedMemory('MACD', 'outMacdSignal', 'real');
    }
    inRealBody = outMACDSignal;
  }
  if (outMACDHistArg !== undefined && inRealF64 === inReal && outMACDHist !== inRealF64 && overlaps(outMACDHist, inRealF64)) {
    if (overlapsPartly(outMACDHist, inRealF64)) {
      throw sharedMemory('MACD', 'outMacdHist', 'real');
    }
    inRealBody = outMACDHist;
  }
  if (outMACDArg !== undefined && outMACDSignalArg !== undefined && overlaps(outMACD, outMACDSignal)) {
    throw sharedMemory('MACD', 'outMacd', 'outMacdSignal');
  }
  if (outMACDArg !== undefined && outMACDHistArg !== undefined && overlaps(outMACD, outMACDHist)) {
    throw sharedMemory('MACD', 'outMacd', 'outMacdHist');
  }
  if (outMACDSignalArg !== undefined && outMACDHistArg !== undefined && overlaps(outMACDSignal, outMACDHist)) {
    throw sharedMemory('MACD', 'outMacdSignal', 'outMacdHist');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = macdImpl(core, startIdx, endIdx, inRealBody, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MACD', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outMacd: count === outMACD.length ? outMACD : outMACD.subarray(0, count), outMacdSignal: count === outMACDSignal.length ? outMACDSignal : outMACDSignal.subarray(0, count), outMacdHist: count === outMACDHist.length ? outMACDHist : outMACDHist.subarray(0, count) };
}
