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
 *  122226 MF,CC  First version (issue #750).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, roofingLookbackPositional, roofingOptionsOf } from '../shared/roofing.ts';
import type { RoofingOptions, RoofingResult, roofingLookback } from '../shared/roofing.ts';

/** @internal */
export function roofingImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInLPPeriod: number,
  optInHPPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let h = 0;
  let sh = 0;
  let ch = 0;
  let alpha1 = 0;
  let om = 0;
  let radius = 0;
  let s = 0;
  let c0 = 0;
  let x0 = 0;
  let x1 = 0;
  let x2 = 0;
  let hp = 0;
  let y = 0;
  let hp1 = 0;
  let a1 = 0;
  let y1 = 0;
  let c2 = 0;
  let hp2 = 0;
  let a2 = 0;
  let y2 = 0;
  let c3 = 0;
  let c1h = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInLPPeriod === Core.INTEGER_DEFAULT) {
    optInLPPeriod = 10;
  } else if (optInLPPeriod < 2 || optInLPPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInHPPeriod === Core.INTEGER_DEFAULT) {
    optInHPPeriod = 48;
  } else if (optInHPPeriod < 3 || optInHPPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  /* hp1, hp2, y1 and y2 are declared between constants for the C stream
   * handle: side by side, gcc stores them as one vector, and the next bar's
   * loads wait for it.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  /* Ehlers' high-pass alpha, (cos t + sin t - 1) / cos t at t = .707*360/HP
   * degrees, so a full-precision pi in the angle.
   *
   * Keep it in the half angle h = t/2: cos t + sin t - 1 cancels more digits
   * the longer the period, and the cutoff drifts with them.
   */
  h = 0.707 * 3.141592653589793 / optInHPPeriod;
  sh = Math.sin(h);
  ch = Math.cos(h);
  alpha1 = 2.0 * sh * (ch - sh) / (1.0 - 2.0 * sh * sh);
  om = 1.0 - alpha1;
  c0 = (1.0 - alpha1 / 2.0) * (1.0 - alpha1 / 2.0);
  a1 = 2.0 * om;
  a2 = -(om * om);
  /* The SuperSmoother of SSF, with Ehlers' constants as he prints them: 1.414
   * and 3.14159 in the radius, a full-precision pi in the angle. Keep the
   * cosine as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where
   * a last-bit libm difference in it moves the filter.
   */
  radius = Math.exp(-1.414 * 3.14159 / optInLPPeriod);
  s = Math.sin(1.414 * 3.141592653589793 / (2.0 * optInLPPeriod));
  c2 = 2.0 * radius * (1.0 - 2.0 * s * s);
  c3 = -(radius * radius);
  c1h = 0.5 * (1.0 - c2 - c3);
  /* Start in the steady state of a constant input equal to the first bar: the
   * high-pass answers 0 for a constant, so both stages start at 0.
   */
  today = startIdx - lookbackTotal;
  x1 = inReal[today];
  x2 = x1;
  hp1 = 0.0;
  hp2 = 0.0;
  y1 = 0.0;
  y2 = 0.0;
  /* Skip the lookback: run the recurrence, publish nothing. */
  i = lookbackTotal;
  while (i !== 0) {
    x0 = inReal[today];
    let _fma0: number;
    {
      const _a: number = a2, _b: number = hp2, _c: number = c0 * (x0 - 2.0 * x1 + x2);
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
    {
      const _a: number = a1, _b: number = hp1, _c: number = _fma0;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      hp = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    let _fma2: number;
    {
      const _a: number = c3, _b: number = y2, _c: number = c1h * (hp + hp1);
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
    {
      const _a: number = c2, _b: number = y1, _c: number = _fma2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      y = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    x2 = x1;
    x1 = x0;
    hp2 = hp1;
    hp1 = hp;
    y2 = y1;
    y1 = y;
    today += 1;
    i -= 1;
  }
  outIdx = 0;
  while (today <= endIdx) {
    /* a1*hp1 and c2*y1 stay the outermost terms: each is the newest value of
     * its stage, so that keeps the bar rate at one fused step.
     */
    x0 = inReal[today];
    let _fma4: number;
    {
      const _a: number = a2, _b: number = hp2, _c: number = c0 * (x0 - 2.0 * x1 + x2);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma4 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = a1, _b: number = hp1, _c: number = _fma4;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      hp = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    let _fma6: number;
    {
      const _a: number = c3, _b: number = y2, _c: number = c1h * (hp + hp1);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma6 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = c2, _b: number = y1, _c: number = _fma6;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      y = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    x2 = x1;
    x1 = x0;
    hp2 = hp1;
    hp1 = hp;
    y2 = y1;
    y1 = y;
    outReal[outIdx] = y;
    outIdx = outIdx + 1;
    today += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function roofingPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInLPPeriod: number,
  optInHPPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ROOFING', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ROOFING', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInLPPeriod !== 'number' || (optInLPPeriod | 0) !== optInLPPeriod) {
    optInLPPeriod = requireInt32('ROOFING', 'lpPeriod', optInLPPeriod);
  }
  if (optInLPPeriod === 0) {
    optInLPPeriod = 0;
  }
  if (typeof optInHPPeriod !== 'number' || (optInHPPeriod | 0) !== optInHPPeriod) {
    optInHPPeriod = requireInt32('ROOFING', 'hpPeriod', optInHPPeriod);
  }
  if (optInHPPeriod === 0) {
    optInHPPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ROOFING', startIdx, endIdx);
  }
  const guardLookback = roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ROOFING', PARAM_RANGES, optInLPPeriod, optInHPPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ROOFING', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('ROOFING', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('ROOFING', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = roofingImpl(core, startIdx, endIdx, inRealBody, optInLPPeriod, optInHPPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ROOFING', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * John Ehlers' Roofing Filter: a two-pole high-pass followed by a SuperSmoother,
 * which keeps the cycles between two periods. The trend and the bar-to-bar noise
 * are both removed. Read it as an oscillator around zero, not as price. A flat
 * market answers 0 and a steady trend settles at 0, so what is left is the swing.
 * Ehlers uses it as the first stage of his later oscillators. Keep the high-pass
 * period above the low-pass one: at equal periods at most half of a cycle's
 * amplitude comes through, and less as the high-pass period falls further.
 *
 * Formula and more info at
 * [ta-lib.org/functions/roofing](https://ta-lib.org/functions/roofing).
 *
 * **Notes**
 * - This is the filter of 2013. Ehlers' later listings replace the high-pass with
 *   a two-pole Butterworth one of the same period, a different curve.
 * - The one-pole roofing filter is `ssf` over `swakHp`, apart from the first bars.
 * - Implementations with an exact `sqrt(2)` and `pi` in place of Ehlers' constants
 *   differ from this function in about the fourth significant digit.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link roofingLookback} is a success with empty outputs.
 *
 * @param real - The series to filter; Ehlers uses the close.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link RoofingOptions}.
 * @returns `begIdx` and the values; see {@link RoofingResult}. Each output is a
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
 * import { roofing } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = roofing(series, { lpPeriod: 10, hpPeriod: 48 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ssf`](https://ta-lib.org/functions/ssf)
 * @see [`swak2php`](https://ta-lib.org/functions/swak_2php)
 * @see [`swakHp`](https://ta-lib.org/functions/swak_hp)
 * @see [`swakBp`](https://ta-lib.org/functions/swak_bp)
 */
export function roofing(real: ArrayLike<number>, options?: RoofingOptions): RoofingResult {
  const o = roofingOptionsOf('ROOFING', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('ROOFING', 'real', real);
    }
  }
  let optInLPPeriod = orDefault(o.lpPeriod, Core.INTEGER_DEFAULT);
  let optInHPPeriod = orDefault(o.hpPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ROOFING', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ROOFING', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ROOFING', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInLPPeriod !== 'number' || (optInLPPeriod | 0) !== optInLPPeriod) {
    optInLPPeriod = requireInt32('ROOFING', 'lpPeriod', optInLPPeriod);
  }
  if (optInLPPeriod === 0) {
    optInLPPeriod = 0;
  }
  if (typeof optInHPPeriod !== 'number' || (optInHPPeriod | 0) !== optInHPPeriod) {
    optInHPPeriod = requireInt32('ROOFING', 'hpPeriod', optInHPPeriod);
  }
  if (optInHPPeriod === 0) {
    optInHPPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ROOFING', startIdx, endIdx);
  }
  const guardLookback = roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ROOFING', PARAM_RANGES, optInLPPeriod, optInHPPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ROOFING', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('ROOFING', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('ROOFING', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = roofingImpl(core, startIdx, endIdx, inRealBody, optInLPPeriod, optInHPPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ROOFING', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
