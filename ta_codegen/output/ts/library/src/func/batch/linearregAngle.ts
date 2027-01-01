// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  JP       John Price <jp_talib@gcfl.net>
 *  MF       Mario Fortier
 *  AM       Adrian Michel <http://amichel.com>
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY      Description
 *  -------------------------------------------------------------------
 *  070203 JP      Initial.
 *  072106 MF,AM   Fix #1526632. Add missing atan().
 *  071326 MF,CC   O(period) per-bar rescan -> O(1) sliding-sum recurrence
 *                 (numerics-changing). See issue #103.
 *  072026 MF,CC   Read the departing value before the output write so in-place
 *                 (outReal==inReal) calls stay correct. See issue #130.
 *  082426 MF,CC  Fix #254. Re-anchor the running sums: every 32*period bars,
 *                and on the bar a large value leaves the window.
 *  122926 MF,CC  #780 C, Rust and TS batch take the divides and atan 64 bars at a
 *                time, apart from the running sums. Bit-identical.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, linearregAngleLookbackPositional, linearregAngleOptionsOf } from '../shared/linearregAngle.ts';
import type { LinearregAngleOptions, LinearregAngleResult, linearregAngleLookback } from '../shared/linearregAngle.ts';

/* Using linearreg_angle_ALT1 for TA_ALT={BATCH,TS} */

let linearregAngle_work_slot: Float64Array | null = null;

/** @internal */
export function linearregAngleImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let trailingIdx = 0;
  let SumX = 0;
  let SumXY = 0;
  let SumY = 0;
  let SumXSqr = 0;
  let Divisor = 0;
  let m = 0;
  let k = 0;
  let nbBar = 0;
  let nbBlock = 0;
  let i = 0;
  let j = 0;
  let windowStart = 0;
  let barsSinceReseed = 0;
  let tempValue1 = 0;
  let tempValue2 = 0;
  let trailingValue = 0;
  let weightedTrailing = 0;
  let sumAbs = 0;
  let work!: Float64Array;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = linearregAngleLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - lookbackTotal;
  SumX = optInTimePeriod * (optInTimePeriod - 1) * 0.5;
  SumXSqr = optInTimePeriod * (optInTimePeriod - 1) * (((2 * optInTimePeriod) | 0) - 1) / 6.0;
  Divisor = SumX * SumX - optInTimePeriod * SumXSqr;
  SumXY = 0;
  SumY = 0;
  sumAbs = 0;
  for (i = optInTimePeriod; i-- !== 0; ) {
    tempValue1 = inReal[today - i];
    SumY += tempValue1;
    SumXY += i * tempValue1;
    sumAbs += Math.abs(tempValue1);
  }
  m = (optInTimePeriod * SumXY - SumX * SumY) / Divisor;
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  trailingValue = inReal[trailingIdx];
  trailingIdx += 1;
  outReal[outIdx++] = Math.atan(m) * (180.0 / 3.141592653589793);
  today += 1;
  if (64 < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (64 <= 256) {
    work = linearregAngle_work_slot ?? new Float64Array(256);
    linearregAngle_work_slot = null;
  } else {
    work = new Float64Array(64);
  }
  if (work.length < 64) {
    return RetCode.INTERNAL_ERROR;
  }
  nbBar = endIdx - startIdx;
  while (nbBar > 0) {
    nbBlock = (nbBar < 64) ? nbBar : 64;
    for (k = 0; k < nbBlock; k += 1) {
      weightedTrailing = optInTimePeriod * trailingValue;
      SumXY = SumXY + SumY - weightedTrailing;
      SumY = SumY - trailingValue + inReal[today];
      sumAbs = sumAbs - Math.abs(trailingValue) + Math.abs(inReal[today]);
      barsSinceReseed -= 1;
      if (barsSinceReseed <= 0 || Math.abs(weightedTrailing) > 100.0 * sumAbs) {
        barsSinceReseed = ((32 * optInTimePeriod) | 0);
        windowStart = today - lookbackTotal;
        SumY = 0;
        SumXY = 0;
        sumAbs = 0;
        tempValue2 = lookbackTotal;
        for (j = windowStart; j <= today; j += 1) {
          tempValue1 = inReal[j];
          SumY += tempValue1;
          SumXY += tempValue2 * tempValue1;
          sumAbs += Math.abs(tempValue1);
          tempValue2 -= 1.0;
        }
      }
      trailingValue = inReal[trailingIdx];
      trailingIdx += 1;
      work[k] = (optInTimePeriod * SumXY - SumX * SumY) / Divisor;
      today += 1;
    }
    for (k = 0; k < nbBlock; k += 1) {
      outReal[outIdx + k] = Math.atan(work[k]) * (180.0 / 3.141592653589793);
    }
    outIdx += nbBlock;
    nbBar -= nbBlock;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  if (work.length === 256) {
    linearregAngle_work_slot = work;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function linearregAnglePositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('LINEARREG_ANGLE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('LINEARREG_ANGLE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('LINEARREG_ANGLE', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('LINEARREG_ANGLE', startIdx, endIdx);
  }
  const guardLookback = linearregAngleLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('LINEARREG_ANGLE', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('LINEARREG_ANGLE', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('LINEARREG_ANGLE', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('LINEARREG_ANGLE', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = linearregAngleImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('LINEARREG_ANGLE', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * The angle, in degrees, of the least-squares best-fit line over the last N
 * points. It is the LINEARREG_SLOPE value passed through atan and converted to
 * degrees. Positive angle = rising fit line, negative = falling; magnitude
 * reflects steepness.
 *
 * Formula and more info at
 * [ta-lib.org/functions/linearreg_angle](https://ta-lib.org/functions/linearreg_angle).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link linearregAngleLookback} is a success with empty outputs.
 *
 * @param real - Input series to regress.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link LinearregAngleOptions}.
 * @returns `begIdx` and the values; see {@link LinearregAngleResult}. Each output
 *   is a view of its buffer, the caller's or a new one.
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
 * import { linearregAngle } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = linearregAngle(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`linearreg`](https://ta-lib.org/functions/linearreg)
 * @see [`linearregSlope`](https://ta-lib.org/functions/linearreg_slope)
 * @see [`linearregIntercept`](https://ta-lib.org/functions/linearreg_intercept)
 * @see [`tsf`](https://ta-lib.org/functions/tsf)
 */
export function linearregAngle(real: ArrayLike<number>, options?: LinearregAngleOptions): LinearregAngleResult {
  const o = linearregAngleOptionsOf('LINEARREG_ANGLE', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('LINEARREG_ANGLE', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('LINEARREG_ANGLE', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('LINEARREG_ANGLE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('LINEARREG_ANGLE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('LINEARREG_ANGLE', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('LINEARREG_ANGLE', startIdx, endIdx);
  }
  const guardLookback = linearregAngleLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('LINEARREG_ANGLE', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('LINEARREG_ANGLE', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('LINEARREG_ANGLE', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('LINEARREG_ANGLE', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = linearregAngleImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('LINEARREG_ANGLE', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
