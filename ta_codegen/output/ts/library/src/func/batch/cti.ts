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
 *  091526 KL     First version (proposal-drafts issue #74).
 *  092126 MF,CC  Rebuild against the peak sum of squares (issue #430).
 *  092226 MF,CC  #434 branch-free peak update.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, ctiLookbackPositional, ctiOptionsOf } from '../shared/cti.ts';
import type { CtiOptions, CtiResult, ctiLookback } from '../shared/cti.ts';

/** @internal */
export function ctiImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sumX = 0;
  let sumX2 = 0;
  let sumXY = 0;
  let x = 0;
  let trailingX = 0;
  let peakX2 = 0;
  let shift = 0;
  let ssX = 0;
  let spXY = 0;
  let tempReal = 0;
  let invPeriod = 0;
  let dPeriod = 0;
  let sumY = 0;
  let ssY = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let today = 0;
  let trailingIdx = 0;
  let windowStart = 0;
  let j = 0;
  let barsSinceReseed = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  trailingIdx = startIdx - lookbackTotal;
  dPeriod = optInTimePeriod;
  invPeriod = 1.0 / dPeriod;
  /* The ramp side is data-independent and collapses to two constants. With y
   * running 0..optInTimePeriod-1 as BARS AGO,
   *
   *    sumY = n(n-1)/2            ssY = sumY2 - sumY*sumY/n = n(n*n-1)/12
   *
   * Both are computed in double because their integer forms overflow: at the
   * top of the parameter range n*n*n is 1e15, far past what an int holds, and
   * the product would wrap silently rather than fail. ssY is strictly positive
   * for every n >= 2, which is why only the price side can make a window
   * degenerate.
   */
  sumY = dPeriod * (dPeriod - 1.0) * 0.5;
  ssY = dPeriod * (dPeriod * dPeriod - 1.0) / 12.0;
  /* Measure the price side against a shift near the window, as correl.c does
   * (#242): n*Sxx - Sx*Sx on raw price levels, as the author's listing writes
   * it, cancels catastrophically once the spread is small against the level.
   *
   * Anchor on the first window value here; a rebuild anchors on the window
   * mean instead (or on inReal[today] when the mean leaves the window
   * flat), which is better centred but costs a pass this one cannot afford
   * before the sums exist.
   */
  shift = inReal[trailingIdx];
  /* The initial window, less its last bar. This bar's y is startIdx-j, since
   * the first output is computed with `today` at startIdx.
   */
  sumXY = 0.0;
  sumX2 = sumXY;
  sumX = sumX2;
  for (j = trailingIdx; j < startIdx; j += 1) {
    x = inReal[j] - shift;
    sumX += x;
    sumX2 += x * x;
    sumXY += x * (startIdx - j);
  }
  today = startIdx;
  outIdx = 0;
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  peakX2 = sumX2;
  do {
    /* The incoming bar is zero bars ago, so it moves sumX and sumX2 and
     * leaves sumXY alone.
     */
    x = inReal[today] - shift;
    sumX += x;
    sumX2 += x * x;
    peakX2 = (sumX2 > peakX2) ? sumX2 : peakX2;
    ssX = sumX2 - sumX * sumX * invPeriod;
    spXY = sumXY - sumX * sumY * invPeriod;
    /* Re-anchor and rebuild when the shift has gone stale: the price sum of
     * squares has shrunk below 1e-6 of the LARGEST sumX2 held since the last
     * rebuild, OR at least every 32 windows. Measure against that peak, not
     * the current sumX2: the rounding the running sums carry scales with the
     * peak, and a series that decays back onto the shift leaves a current
     * sumX2 made of nothing but that rounding. Only the price side is
     * watched -- the ramp side is exact constants and cannot drift.
     *
     * A vanishing spXY is NOT a trigger. It is a legitimate answer, a window
     * with no linear trend, and reseeding on it would rebuild on every bar of
     * ordinary sideways data.
     */
    barsSinceReseed -= 1;
    if (ssX < 1e-6 * peakX2 || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      windowStart = today - lookbackTotal;
      tempReal = 0.0;
      for (j = windowStart; j <= today; j += 1) {
        tempReal += inReal[j];
      }
      shift = tempReal * invPeriod;
      sumXY = 0.0;
      sumX2 = sumXY;
      sumX = sumX2;
      for (j = windowStart; j <= today; j += 1) {
        x = inReal[j] - shift;
        sumX += x;
        sumX2 += x * x;
        sumXY += x * (today - j);
      }
      /* A window flat to within the rounding of its own mean leaves ssX at
       * that rounding, which would fire the trigger again on every bar.
       * Anchored on one of its own values instead, ssX is at least half the
       * squared range and sumX2 at most n times it, so it cannot, short of
       * squares that underflow.
       */
      if (sumX2 - sumX * sumX * invPeriod < 1e-6 * sumX2) {
        shift = inReal[today];
        sumXY = 0.0;
        sumX2 = sumXY;
        sumX = sumX2;
        for (j = windowStart; j <= today; j += 1) {
          x = inReal[j] - shift;
          sumX += x;
          sumX2 += x * x;
          sumXY += x * (today - j);
        }
      }
      peakX2 = sumX2;
      ssX = sumX2 - sumX * sumX * invPeriod;
      spXY = sumXY - sumX * sumY * invPeriod;
    }
    /* Save the trailing value before writing the output, since the input and
     * output might be the same array.
     */
    trailingX = inReal[trailingIdx] - shift;
    trailingIdx += 1;
    /* THE SIGN. y here is BARS AGO, so it runs backward in time and a rising
     * series correlates NEGATIVELY with it. Ehlers' listing counts the same
     * way and takes Y = -count, the positively-sloped line the indicator is
     * defined against; negating the coefficient once is the same thing, and
     * keeps the slide below in its bars-ago form. Without it every value is
     * reversed and every magnitude kept.
     *
     * ssY is a positive constant, so only ssX can make the window degenerate.
     * It is tested against its own scale because an absolute band would
     * reject a well-defined correlation on small-valued data. The product is
     * tested too, since at n = 2 the smallest subnormal ssX rounds it to
     * zero.
     *
     * An all-flat window therefore emits exactly 0.0 rather than NaN, which
     * is correl.c's precedent and what #112 requires of a successful call.
     */
    if (ssX > 1e-14 * sumX2 && ssX * ssY > 0.0) {
      tempReal = -spXY / Math.sqrt(ssX * ssY);
      /* A correlation coefficient cannot leave [-1,1]; rounding in the
       * three sums can still put it slightly outside.
       */
      if (tempReal > 1.0) {
        tempReal = 1.0;
      } else if (tempReal < -1.0) {
        tempReal = -1.0;
      }
      outReal[outIdx++] = tempReal;
    } else {
      outReal[outIdx++] = 0.0;
    }
    /* Slide the window one bar in O(1). Advancing it ages every retained
     * value by one bar, which raises each of their weights by 1 and so adds
     * the whole deviation sum; the departing value leaves at the full weight
     * optInTimePeriod-1 and also loses its place in that sum, which is the
     * remaining -1. The two together are exactly -optInTimePeriod*trailingX,
     * and sumX must still be the COMPLETE window's sum when it is read here
     * -- it is decremented on the line below, not above.
     */
    sumXY = sumXY + sumX - dPeriod * trailingX;
    sumX -= trailingX;
    sumX2 -= trailingX * trailingX;
    today += 1;
  } while (today <= endIdx);
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function ctiPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CTI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CTI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CTI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CTI', startIdx, endIdx);
  }
  const guardLookback = ctiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CTI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('CTI', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('CTI', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('CTI', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ctiImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CTI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * John F. Ehlers' Correlation Trend Indicator: the Pearson correlation of the last
 * `timePeriod` closes against a straight line of positive slope. Bounded in -1..+1
 * by construction — `+1` is a perfectly linear uptrend, `-1` a perfectly linear
 * downtrend, `0` no linear trend. Trend strength and direction in one bounded
 * number, with no smoothing, no recursion and no filter coefficients.
 * Arithmetically it is [`CORREL`](https://ta-lib.org/functions/correl) of the
 * series against a ramp, with the ramp side collapsed to closed-form constants.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cti](https://ta-lib.org/functions/cti).
 *
 * **Notes**
 * - A flat window returns exactly `0.0` rather than holding the previous value as
 *   the author's listing does; holding would make the function path-dependent.
 * - The result is clamped into -1..+1, as `CORREL` is: rounding in three sums can
 *   put a coefficient slightly outside its own range.
 * - `timePeriod` starts at 2, not 1: at `n = 1` the closed form `n²(n²−1)/12` is
 *   identically zero and every window is degenerate.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link ctiLookback} is a success with empty outputs.
 *
 * @param real - The series to measure the trend of.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CtiOptions}.
 * @returns `begIdx` and the values; see {@link CtiResult}. Each output is a view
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
 * import { cti } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = cti(series, { timePeriod: 20 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`correl`](https://ta-lib.org/functions/correl)
 * @see [`linearregSlope`](https://ta-lib.org/functions/linearreg_slope)
 * @see [`vhf`](https://ta-lib.org/functions/vhf)
 */
export function cti(real: ArrayLike<number>, options?: CtiOptions): CtiResult {
  const o = ctiOptionsOf('CTI', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('CTI', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CTI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CTI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CTI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CTI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CTI', startIdx, endIdx);
  }
  const guardLookback = ctiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CTI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('CTI', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('CTI', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('CTI', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ctiImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CTI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
