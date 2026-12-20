// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  091526 KL     First version (proposal-drafts issue #72).
 *  092126 MF,CC  Rebuild against the peak moments (issue #433).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, kurtosisLookbackPositional, kurtosisOptionsOf } from '../shared/kurtosis.ts';
import type { KurtosisOptions, KurtosisResult, kurtosisLookback } from '../shared/kurtosis.ts';

/** @internal */
export function kurtosisImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let tempReal = 0;
  let shift = 0;
  let total1 = 0;
  let total2 = 0;
  let total3 = 0;
  let total4 = 0;
  let dev = 0;
  let dev2 = 0;
  let residue = 0;
  let residueSq = 0;
  let moment2 = 0;
  let moment4 = 0;
  let sampleVar = 0;
  let varSquared = 0;
  let dPeriod = 0;
  let coefA = 0;
  let coefB = 0;
  let invPeriod = 0;
  let kurt = 0;
  let peak2 = 0;
  let peak4 = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let windowStart = 0;
  let nbInitialElementNeeded = 0;
  let barsSinceReseed = 0;
  let reseedPeriod = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 4 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  nbInitialElementNeeded = optInTimePeriod - 1;
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* G2, the sample-adjusted Fisher excess kurtosis. The coefficients are
   * computed in double: at the top of the parameter range coefA's denominator
   * (n-1)(n-2)(n-3) is ~1e12, far past what an int holds.
   *
   * The (n-2)(n-3) denominators are why the range starts at 4 rather than 1.
   * The argument contract rejects anything below it, and the n-1 lookback
   * guarantees a full window at the first emitted bar, so the estimator is
   * never handed fewer than four points and needs no runtime branch for it.
   */
  dPeriod = optInTimePeriod;
  coefA = dPeriod * (dPeriod + 1.0) / ((dPeriod - 1.0) * (dPeriod - 2.0) * (dPeriod - 3.0));
  coefB = 3.0 * (dPeriod - 1.0) * (dPeriod - 1.0) / ((dPeriod - 2.0) * (dPeriod - 3.0));
  invPeriod = 1.0 / dPeriod;
  /* Deviations are measured against a shift near the window, so the running
   * sums stay at deviation scale instead of at price scale, and the central
   * moments are recovered from them by the binomial expansion below. The
   * period bounds the rounding the slide accumulates and is the only way out
   * of a NaN or Inf input, on which every trigger comparison is false; a stale
   * shift is caught by the triggers in the loop, not by this.
   */
  reseedPeriod = ((32 * optInTimePeriod) | 0);
  trailingIdx = startIdx - nbInitialElementNeeded;
  shift = inReal[trailingIdx];
  total1 = 0.0;
  total2 = 0.0;
  total3 = 0.0;
  total4 = 0.0;
  for (j = trailingIdx; j < startIdx; j += 1) {
    dev = inReal[j] - shift;
    dev2 = dev * dev;
    total1 += dev;
    total2 += dev2;
    total3 += dev2 * dev;
    total4 += dev2 * dev2;
  }
  i = startIdx;
  outIdx = 0;
  barsSinceReseed = reseedPeriod;
  peak2 = total2;
  peak4 = total4;
  do {
    dev = inReal[i] - shift;
    dev2 = dev * dev;
    total1 += dev;
    total2 += dev2;
    total3 += dev2 * dev;
    total4 += dev2 * dev2;
    if (total2 > peak2) {
      peak2 = total2;
    }
    if (total4 > peak4) {
      peak4 = total4;
    }
    residue = total1 * invPeriod;
    residueSq = residue * residue;
    moment2 = total2 - dPeriod * residueSq;
    let _fma0: number;
    {
      const _a: number = 6.0 * residueSq, _b: number = total2, _c: number = total4 - 4.0 * residue * total3;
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
    moment4 = _fma0 - 3.0 * dPeriod * residueSq * residueSq;
    /* Rebuild once either central moment falls below 1% of the largest
     * shifted sum of its power held since the last rebuild. That catches a
     * shift several sigma stale, where the expansion above cancels as
     * (u/sigma)^4, and a series decaying back onto the shift or an outlier
     * leaving the window, which leave current sums made mostly of rounding
     * that scales with the peaks.
     */
    barsSinceReseed -= 1;
    if (moment2 < 0.01 * peak2 || moment4 < 0.01 * peak4 || barsSinceReseed <= 0) {
      barsSinceReseed = reseedPeriod;
      windowStart = i - nbInitialElementNeeded;
      tempReal = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        tempReal += inReal[j];
      }
      shift = tempReal * invPeriod;
      total1 = 0.0;
      total2 = 0.0;
      total3 = 0.0;
      total4 = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        dev = inReal[j] - shift;
        dev2 = dev * dev;
        total1 += dev;
        total2 += dev2;
        total3 += dev2 * dev;
        total4 += dev2 * dev2;
      }
      residue = total1 * invPeriod;
      residueSq = residue * residue;
      moment2 = total2 - dPeriod * residueSq;
      let _fma1: number;
      {
        const _a: number = 6.0 * residueSq, _b: number = total2, _c: number = total4 - 4.0 * residue * total3;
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
      moment4 = _fma1 - 3.0 * dPeriod * residueSq * residueSq;
      /* The left-to-right sum misses the mean by many ulps at a long
       * period, and a window whose spread is under that miss would fire a
       * trigger again on every bar. The residue just measured is the
       * miss: adding it back lands within about an ulp of the mean, where
       * a flat window's deviations are exactly 0.
       */
      if (moment2 < 0.01 * total2 || moment4 < 0.01 * total4) {
        shift += residue;
        total1 = 0.0;
        total2 = 0.0;
        total3 = 0.0;
        total4 = 0.0;
        for (j = windowStart; j <= i; j += 1) {
          dev = inReal[j] - shift;
          dev2 = dev * dev;
          total1 += dev;
          total2 += dev2;
          total3 += dev2 * dev;
          total4 += dev2 * dev2;
        }
        residue = total1 * invPeriod;
        residueSq = residue * residue;
        moment2 = total2 - dPeriod * residueSq;
        let _fma2: number;
        {
          const _a: number = 6.0 * residueSq, _b: number = total2, _c: number = total4 - 4.0 * residue * total3;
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
        moment4 = _fma2 - 3.0 * dPeriod * residueSq * residueSq;
      }
      peak2 = total2;
      peak4 = total4;
    }
    /* No spread, no kurtosis: 0 would assert normality and -1.2 uniformity.
     * A flat window reaches here with every deviation exactly 0, so this is
     * 0/0 and IEEE answers NaN without a branch. A guard with an absolute
     * epsilon would be a cliff at a price level, not a noise floor (#243).
     */
    sampleVar = moment2 / (dPeriod - 1.0);
    varSquared = sampleVar * sampleVar;
    kurt = coefA * (moment4 / varSquared) - coefB;
    /* inReal and outReal may be the same buffer: read the trailing value
     * before the output write.
     */
    dev = inReal[trailingIdx] - shift;
    dev2 = dev * dev;
    total1 -= dev;
    total2 -= dev2;
    total3 -= dev2 * dev;
    total4 -= dev2 * dev2;
    trailingIdx += 1;
    outReal[outIdx++] = kurt;
    i += 1;
  } while (i <= endIdx);
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function kurtosisPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KURTOSIS', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KURTOSIS', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('KURTOSIS', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KURTOSIS', startIdx, endIdx);
  }
  const guardLookback = kurtosisLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('KURTOSIS', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('KURTOSIS', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('KURTOSIS', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('KURTOSIS', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kurtosisImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KURTOSIS', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * An estimate, from the trailing window, of the excess kurtosis of the
 * distribution its values come from: the fourth standardised moment minus 3, so a
 * normal distribution reads 0. A tail-weight measure: above 0 the distribution has
 * heavier tails than a normal one with the same variance, below 0 lighter ones.
 * The companion to the shipped [`VAR`](https://ta-lib.org/functions/var) and
 * [`STDDEV`](https://ta-lib.org/functions/stddev) in the same group.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kurtosis](https://ta-lib.org/functions/kurtosis).
 *
 * **Notes**
 * - This is `G2`, the form Excel `KURT` and `scipy.stats.kurtosis(bias=False)`
 *   compute. The other form in circulation is the biased `g2 = m₄/m₂² − 3` over
 *   population moments, a different estimator rather than a rounding convention:
 *   `G2 = (n−1)((n+1)·g2 + 6) / ((n−2)(n−3))`.
 * - A point mass has no defensible excess kurtosis, so the degenerate window is
 *   NaN rather than a number: `0` would assert normality and `−1.2` uniformity.
 *   This is deliberately unlike `VAR`, which floors to zero — a variance of zero
 *   says something true about the window.
 * - The result is at most `n`, the value of one reading apart from `n−1` equal
 *   ones, so a window dominated by one outlier is legitimately far above 0.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link kurtosisLookback} is a success with empty outputs.
 *
 * @param real - The series to measure.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link KurtosisOptions}.
 * @returns `begIdx` and the values; see {@link KurtosisResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { kurtosis } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = kurtosis(series, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`var_`](https://ta-lib.org/functions/var)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`bbands`](https://ta-lib.org/functions/bbands)
 */
export function kurtosis(real: ArrayLike<number>, options?: KurtosisOptions): KurtosisResult {
  const o = kurtosisOptionsOf('KURTOSIS', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('KURTOSIS', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('KURTOSIS', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KURTOSIS', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KURTOSIS', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('KURTOSIS', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KURTOSIS', startIdx, endIdx);
  }
  const guardLookback = kurtosisLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('KURTOSIS', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('KURTOSIS', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('KURTOSIS', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('KURTOSIS', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kurtosisImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KURTOSIS', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
