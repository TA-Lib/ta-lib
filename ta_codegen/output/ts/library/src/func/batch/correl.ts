// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  120802 MF    Template creation.
 *  101003 MF    Initial Coding
 *  062804 MF    Resolve div by zero bug on limit case.
 *  082326 MF    Fix #242. Cancellation-free sums (shifted data + reseed, as
 *               TA_VAR does since #118), per-factor degeneracy test and a
 *               range clamp.
 *  090626 MF,CC Fix #395. Test the product too: it underflows to 0.0 while ssX
 *               and ssY are still ordinary normals, and the divide then
 *               returned NaN under TA_SUCCESS -- which the range clamp cannot
 *               catch -- or a perfect correlation from a degenerate window.
 *  092226 MF,CC #434 rebuild against each side's peak sum of squares.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, correlLookbackPositional, correlOptionsOf } from '../shared/correl.ts';
import type { CorrelOptions, CorrelResult, correlLookback } from '../shared/correl.ts';

/** @internal */
export function correlImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal0: Float64Array,
  inReal1: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sumXY = 0;
  let sumX = 0;
  let sumY = 0;
  let sumX2 = 0;
  let sumY2 = 0;
  let x = 0;
  let y = 0;
  let trailingX = 0;
  let trailingY = 0;
  let shiftX = 0;
  let shiftY = 0;
  let ssX = 0;
  let ssY = 0;
  let spXY = 0;
  let peakX2 = 0;
  let peakY2 = 0;
  let tempReal = 0;
  let invPeriod = 0;
  let lookbackTotal = 0;
  let today = 0;
  let trailingIdx = 0;
  let outIdx = 0;
  let j = 0;
  let windowStart = 0;
  let barsSinceReseed = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Move up the start index if there is not
   * enough initial data.
   */
  /* One reciprocal instead of three divisions per bar, as TA_VAR does. The
   * extra rounding it costs is invisible next to what the shift recovers, and
   * it is what keeps this form cheaper than the one it replaces.
   */
  invPeriod = 1.0 / optInTimePeriod;
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  trailingIdx = startIdx - lookbackTotal;
  /* Measure both series against a shift near the window, exactly as TA_VAR
   * does (#118). The running sums then hold deviations rather than raw levels,
   * so ssX = sumX2-(sumX*sumX)*invPeriod is no longer a difference of two
   * ~period*mean^2 quantities. Without this the extracted sum of squares keeps
   * only the digits that survive that subtraction: at a $100 price level with a
   * 1e-5 spread that is three of them, and the correlation of two perfectly
   * correlated series came back as 0, as -1, or as -1.73 (#242).
   *
   * Anchor on the first window value here; a rebuild anchors on the window
   * mean instead (or on a window value when the mean leaves the window
   * flat), which is better centred but costs a pass this one cannot afford
   * before the sums exist.
   */
  shiftX = inReal0[trailingIdx];
  shiftY = inReal1[trailingIdx];
  /* Calculate the initial values (the window less its last bar). */
  sumY2 = 0.0;
  sumX2 = sumY2;
  sumY = sumX2;
  sumX = sumY;
  sumXY = sumX;
  for (j = trailingIdx; j < startIdx; j += 1) {
    x = inReal0[j] - shiftX;
    sumX += x;
    sumX2 += x * x;
    y = inReal1[j] - shiftY;
    sumXY += x * y;
    sumY += y;
    sumY2 += y * y;
  }
  today = startIdx;
  outIdx = 0;
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  peakX2 = sumX2;
  peakY2 = sumY2;
  do {
    /* Add the incoming value, measured against the shift. */
    x = inReal0[today] - shiftX;
    sumX += x;
    sumX2 += x * x;
    y = inReal1[today] - shiftY;
    sumXY += x * y;
    sumY += y;
    sumY2 += y * y;
    peakX2 = (sumX2 > peakX2) ? sumX2 : peakX2;
    peakY2 = (sumY2 > peakY2) ? sumY2 : peakY2;
    ssX = sumX2 - sumX * sumX * invPeriod;
    ssY = sumY2 - sumY * sumY * invPeriod;
    spXY = sumXY - sumX * sumY * invPeriod;
    /* Rebuild with a fresh two-pass when either sum of squares has shrunk
     * below 1e-6 of the LARGEST one held since the last rebuild, or at least
     * every 32 windows. Measure against that peak, not the current sum: the
     * rounding the running sums carry scales with the peak, so once a series
     * settles back near its shift, or an outlier leaves the window, the
     * current sum holds nothing but that rounding. Each side keeps its own
     * peak: one peak shared by two series of different scale fires on every
     * bar. The collapse is seen on the first bar whose sums carry it, and the
     * rebuild recomputes that bar's output before it is written.
     *
     * The triggers watch ssX and ssY only, never spXY. A vanishing spXY is a
     * legitimate answer - two uncorrelated series - not a loss of digits, and
     * reseeding on it would rebuild the window on every bar of ordinary data.
     * This is where the analogy with TA_VAR stops: variance has one extracted
     * quantity and all of it is signal.
     *
     * Reading the window here is safe when outReal aliases an input: the
     * outputs written so far occupy [0, outIdx-1] while windowStart is
     * startIdx-lookbackTotal+outIdx, which is >= outIdx.
     */
    barsSinceReseed -= 1;
    if (ssX < 1e-6 * peakX2 || ssY < 1e-6 * peakY2 || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      windowStart = today - lookbackTotal;
      /* Both means in one pass over the window: the rebuild below is the
       * only O(period) work on this function's hot path, so it is walked
       * twice, not three times.
       */
      tempReal = 0.0;
      shiftY = 0.0;
      for (j = windowStart; j <= today; j += 1) {
        tempReal += inReal0[j];
        shiftY += inReal1[j];
      }
      shiftX = tempReal * invPeriod;
      shiftY = shiftY * invPeriod;
      sumY2 = 0.0;
      sumX2 = sumY2;
      sumY = sumX2;
      sumX = sumY;
      sumXY = sumX;
      for (j = windowStart; j <= today; j += 1) {
        x = inReal0[j] - shiftX;
        sumX += x;
        sumX2 += x * x;
        y = inReal1[j] - shiftY;
        sumXY += x * y;
        sumY += y;
        sumY2 += y * y;
      }
      ssX = sumX2 - sumX * sumX * invPeriod;
      ssY = sumY2 - sumY * sumY * invPeriod;
      spXY = sumXY - sumX * sumY * invPeriod;
      /* A side flat to within the rounding of its own mean leaves its sum of
       * squares at that rounding, which would fire the trigger again on every
       * bar. Anchored on one of its own values it cannot, short of squares
       * that underflow. sumXY depends on both shifts, so all five sums are
       * redone.
       */
      if (ssX < 1e-6 * sumX2 || ssY < 1e-6 * sumY2) {
        if (ssX < 1e-6 * sumX2) {
          shiftX = inReal0[today];
        }
        if (ssY < 1e-6 * sumY2) {
          shiftY = inReal1[today];
        }
        sumY2 = 0.0;
        sumX2 = sumY2;
        sumY = sumX2;
        sumX = sumY;
        sumXY = sumX;
        for (j = windowStart; j <= today; j += 1) {
          x = inReal0[j] - shiftX;
          sumX += x;
          sumX2 += x * x;
          y = inReal1[j] - shiftY;
          sumXY += x * y;
          sumY += y;
          sumY2 += y * y;
        }
        ssX = sumX2 - sumX * sumX * invPeriod;
        ssY = sumY2 - sumY * sumY * invPeriod;
        spXY = sumXY - sumX * sumY * invPeriod;
      }
      peakX2 = sumX2;
      peakY2 = sumY2;
      /* A sum of squares is non-negative by definition, but this one is
       * extracted as a difference, so its SIGN is not guaranteed on a window
       * sitting inside a flat stretch. Enforce the invariant HERE and not at
       * the divide: a negative ssX always reseeds on the same bar, because
       * the peak it is compared with is never negative, so the divide below
       * can rely on both being >= 0 and needs no sign test of its own.
       * CHANGING THE TRIGGERS MEANS RE-CHECKING THIS.
       */
      if (ssX < 0.0) {
        ssX = 0.0;
      }
      if (ssY < 0.0) {
        ssY = 0.0;
      }
    }
    /* Save the trailing values before writing the output, since the input
     * and output might be the same array.
     */
    trailingX = inReal0[trailingIdx] - shiftX;
    trailingY = inReal1[trailingIdx] - shiftY;
    trailingIdx += 1;
    /* Output the new coefficient.
     *
     * Each sum of squares is tested against its OWN scale, not the pair
     * against a fixed band. The product ssX*ssY carries the fourth power of
     * the window's spread, so an absolute threshold on it rejects a perfectly
     * well-defined correlation as soon as the data is small - and, worse,
     * lets a pair of NEGATIVE sums through, their signs cancelling into a
     * plausible-looking result of the wrong sign. Testing each factor
     * separately is what forecloses both.
     *
     * The literal is TA_EPSILON. This is deliberately NOT TA_IS_ZERO_SCALED,
     * whose fabs() would admit a LARGE NEGATIVE ssX -- exactly the operand
     * that must never reach the square root. A plain `>` rejects it, and it
     * is also the cheaper test: the two fabs() cost ~7% of this function's
     * runtime, and buy a wrong answer.
     *
     * sqrt(ssX*ssY) rather than sqrt(ssX)*sqrt(ssY): the guard has already
     * established both are positive, so the product needs no protection from
     * a negative operand, and the second square root is worth ~14% of this
     * function's runtime (measured, #395).
     *
     * The product is then tested on its own, because neither factor's test
     * implies it: at that fourth power it underflows to exactly 0.0 while ssX
     * and ssY are still ordinary normals (#395). A zero divisor there gives
     * NaN, which the clamp below does NOT catch -- NaN fails both comparisons
     * -- or an infinity the clamp rewrites into a perfect correlation. Exact,
     * not a band: an absolute band on the product is the #253 defect at a new
     * address. At the other end the product overflows to +Inf and the quotient
     * is 0.0, the degenerate answer anyway.
     */
    if (ssX > 1e-14 * sumX2 && ssY > 1e-14 * sumY2 && ssX * ssY > 0.0) {
      tempReal = spXY / Math.sqrt(ssX * ssY);
      /* A correlation coefficient cannot leave [-1,1]; rounding in the
       * three sums can still put it a few ulp outside.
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
    /* Remove the trailing values (prepares the next window). */
    sumX -= trailingX;
    sumX2 -= trailingX * trailingX;
    sumXY -= trailingX * trailingY;
    sumY -= trailingY;
    sumY2 -= trailingY * trailingY;
    today += 1;
  } while (today <= endIdx);
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function correlPositional(
  startIdx: number,
  endIdx: number,
  inReal0: ArrayLike<number>,
  inReal1: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CORREL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CORREL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CORREL', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CORREL', startIdx, endIdx);
  }
  const guardLookback = correlLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CORREL', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal0 == null || typeof inReal0 !== 'object' || !(inReal0.length >= guardInLen) || !Number.isInteger(inReal0.length)) {
    requireLength('CORREL', 'real0', inReal0, guardInLen);
  }
  if (inReal1 == null || typeof inReal1 !== 'object' || !(inReal1.length >= guardInLen) || !Number.isInteger(inReal1.length)) {
    requireLength('CORREL', 'real1', inReal1, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('CORREL', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inReal0F64 = float64(inReal0);
  const inReal1F64 = float64(inReal1);
  let inReal0Body = inReal0F64;
  let inReal1Body = inReal1F64;
  if (outReal !== inReal0F64 && overlaps(outReal, inReal0F64)) {
    if (overlapsPartly(outReal, inReal0F64)) {
      throw sharedMemory('CORREL', 'outReal', 'real0');
    }
    inReal0Body = outReal;
  }
  if (outReal !== inReal1F64 && overlaps(outReal, inReal1F64)) {
    if (overlapsPartly(outReal, inReal1F64)) {
      throw sharedMemory('CORREL', 'outReal', 'real1');
    }
    inReal1Body = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = correlImpl(core, startIdx, endIdx, inReal0Body, inReal1Body, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CORREL', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Pearson's correlation coefficient (r) between two input series over a rolling
 * window of timePeriod bars. Measures how linearly the two series move together. r
 * near +1: strong positive co-movement; near -1: strong inverse; near 0: no linear
 * relationship.
 *
 * Formula and more info at
 * [ta-lib.org/functions/correl](https://ta-lib.org/functions/correl).
 *
 * **Notes**
 * - When the correlation is undefined for a window (for example a constant
 *   series), the output is 0 rather than an error or NaN.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link correlLookback} is a success with empty outputs.
 *
 * @param real0 - First data series (X)
 * @param real1 - Second data series (Y)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CorrelOptions}.
 * @returns `begIdx` and the values; see {@link CorrelResult}. Each output is a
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
 * import { correl } from 'ta-lib';
 *
 * const series0 = new Float64Array(252); // your data, oldest first
 * const series1 = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = correl(series0, series1, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`beta`](https://ta-lib.org/functions/beta)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`var_`](https://ta-lib.org/functions/var)
 */
export function correl(real0: ArrayLike<number>, real1: ArrayLike<number>, options?: CorrelOptions): CorrelResult {
  const o = correlOptionsOf('CORREL', options);
  if (o.endIdx === undefined) {
    if (real0 == null || typeof real0 !== 'object' || !(real0.length >= 1) || !Number.isInteger(real0.length)) {
      requireSeries('CORREL', 'real0', real0);
    }
    if (real1 == null || typeof real1 !== 'object' || !(real1.length >= 1) || !Number.isInteger(real1.length)) {
      requireSeries('CORREL', 'real1', real1);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CORREL', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real0.length - 1 : o.endIdx;
  const inReal0 = real0;
  const inReal1 = real1;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CORREL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CORREL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CORREL', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CORREL', startIdx, endIdx);
  }
  const guardLookback = correlLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CORREL', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal0 == null || typeof inReal0 !== 'object' || !(inReal0.length >= guardInLen) || !Number.isInteger(inReal0.length)) {
    requireLength('CORREL', 'real0', inReal0, guardInLen);
  }
  if (inReal1 == null || typeof inReal1 !== 'object' || !(inReal1.length >= guardInLen) || !Number.isInteger(inReal1.length)) {
    requireLength('CORREL', 'real1', inReal1, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('CORREL', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inReal0Slot = Array.isArray(inReal0) ? inputSlot(0, inReal0, endIdx + 1) : null;
  const inReal0F64 = inReal0Slot === null ? float64(inReal0) : inReal0Slot;
  if (inReal0Slot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inReal0Slot[i] = inReal0[i];
    }
  }
  const inReal1Slot = Array.isArray(inReal1) ? inputSlot(1, inReal1, endIdx + 1) : null;
  const inReal1F64 = inReal1Slot === null ? float64(inReal1) : inReal1Slot;
  if (inReal1Slot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inReal1Slot[i] = inReal1[i];
    }
  }
  let inReal0Body = inReal0F64;
  let inReal1Body = inReal1F64;
  if (outRealArg !== undefined && inReal0F64 === inReal0 && outReal !== inReal0F64 && overlaps(outReal, inReal0F64)) {
    if (overlapsPartly(outReal, inReal0F64)) {
      throw sharedMemory('CORREL', 'outReal', 'real0');
    }
    inReal0Body = outReal;
  }
  if (outRealArg !== undefined && inReal1F64 === inReal1 && outReal !== inReal1F64 && overlaps(outReal, inReal1F64)) {
    if (overlapsPartly(outReal, inReal1F64)) {
      throw sharedMemory('CORREL', 'outReal', 'real1');
    }
    inReal1Body = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = correlImpl(core, startIdx, endIdx, inReal0Body, inReal1Body, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inReal0Slot);
  returnInput(1, inReal1Slot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CORREL', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
