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
 *  092926 MF,CC  First version (issue #474).
 *  102326 MF,CC  #554 TA_CMOU's branch-free split and zero run, rare reset.
 *  122326 MF,CC  Cap the smoothing factor at alpha: past it the recursion
 *                diverges.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, vidyaLookbackPositional, vidyaOptionsOf } from '../shared/vidya.ts';
import type { VidyaOptions, VidyaResult, vidyaLookback } from '../shared/vidya.ts';

/** @internal */
export function vidyaImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInCMOPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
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
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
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
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* No smoothing at period 1: the output is a copy of the input, as MA gives
   * for every MAType. The unstable period still delays the first output.
   */
  if (optInTimePeriod === 1) {
    lookbackTotal = vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core);
    if (startIdx < lookbackTotal) {
      startIdx = lookbackTotal;
    }
    if (startIdx > endIdx) {
      return RetCode.SUCCESS;
    }
    outBegIdx.value = startIdx;
    outIdx = 0;
    today = startIdx;
    if (today <= endIdx) {
      const _wn = endIdx - today + 1;
      const _w1_0 = outIdx;
      const _w0_0 = today;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
        outReal[(_w1_0 + _wk + 1) | 0] = inReal[(_w0_0 + _wk + 1) | 0];
        outReal[(_w1_0 + _wk + 2) | 0] = inReal[(_w0_0 + _wk + 2) | 0];
        outReal[(_w1_0 + _wk + 3) | 0] = inReal[(_w0_0 + _wk + 3) | 0];
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
      }
      outIdx += _wn;
      today += _wn;
    }
    outNBElement.value = outIdx;
    return RetCode.SUCCESS;
  }
  lookbackTotal = vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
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
  outReal[0] = prevVIDYA;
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
    outReal[outIdx++] = prevVIDYA;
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
  return RetCode.SUCCESS;
}

/** @internal */
export function vidyaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInCMOPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VIDYA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VIDYA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('VIDYA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInCMOPeriod !== 'number' || (optInCMOPeriod | 0) !== optInCMOPeriod) {
    optInCMOPeriod = requireInt32('VIDYA', 'cmoPeriod', optInCMOPeriod);
  }
  if (optInCMOPeriod === 0) {
    optInCMOPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VIDYA', startIdx, endIdx);
  }
  const guardLookback = vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VIDYA', PARAM_RANGES, optInTimePeriod, optInCMOPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('VIDYA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('VIDYA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('VIDYA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vidyaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInCMOPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VIDYA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Variable Index Dynamic Average (Tushar Chande): an EMA whose smoothing factor is
 * scaled every bar by the absolute value of the Chande Momentum Oscillator. It
 * follows the price like an EMA in a one-way move and stops moving when up and
 * down moves balance, so it flattens out in consolidations.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vidya](https://ta-lib.org/functions/vidya).
 *
 * **Notes**
 * - A period of 1 performs no smoothing: the output is a copy of the input,
 *   consistent with `MA(period=1)` for every MAType.
 * - Chande's 1992 article drives the same step with a ratio of standard
 *   deviations; this is his 1995 form, driven by the CMO.
 * - The CMO is Chande's unsmoothed one. An implementation driven by a
 *   Wilder-smoothed CMO (`CMO`) computes a different line that does not converge
 *   to this one.
 * - Being recursive, an output depends on how much history precedes it, and the
 *   seed's influence decays more slowly the closer the CMO stays to 0.
 *   Implementations that seed differently agree with this one only once that
 *   influence has decayed.
 * - As an `MA` type, the one period is n and the CMO period is (3n + 2) / 4 in
 *   integer division, Chande's 12:9 ratio.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link vidyaLookback} is a success with empty outputs.
 *
 * @param real - Data on which to compute the average.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link VidyaOptions}.
 * @returns `begIdx` and the values; see {@link VidyaResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type or a buffer sharing memory
 *   with a `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { vidya } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = vidya(series, { timePeriod: 12, cmoPeriod: 9 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`cmou`](https://ta-lib.org/functions/cmou)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`kama`](https://ta-lib.org/functions/kama)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 */
export function vidya(real: ArrayLike<number>, options?: VidyaOptions): VidyaResult {
  const o = vidyaOptionsOf('VIDYA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('VIDYA', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInCMOPeriod = orDefault(o.cmoPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VIDYA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VIDYA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VIDYA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('VIDYA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInCMOPeriod !== 'number' || (optInCMOPeriod | 0) !== optInCMOPeriod) {
    optInCMOPeriod = requireInt32('VIDYA', 'cmoPeriod', optInCMOPeriod);
  }
  if (optInCMOPeriod === 0) {
    optInCMOPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VIDYA', startIdx, endIdx);
  }
  const guardLookback = vidyaLookbackPositional(optInTimePeriod, optInCMOPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VIDYA', PARAM_RANGES, optInTimePeriod, optInCMOPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('VIDYA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('VIDYA', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outRealArg !== undefined && inRealF64 === inReal && outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('VIDYA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vidyaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInCMOPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VIDYA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
