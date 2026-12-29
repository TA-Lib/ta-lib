// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  AB       Anatoliy Belsky
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090812 AB     Initial Version
 *  111726 MF,CC  Bind the window mean once per bar, before the deviation loop.
 *  122926 MF,CC  #780 Batch sums four windows a pass. Bit-identical.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, avgdevLookbackPositional, avgdevOptionsOf } from '../shared/avgdev.ts';
import type { AvgdevOptions, AvgdevResult, avgdevLookback } from '../shared/avgdev.ts';

/* Using avgdev_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

/** @internal */
export function avgdevImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let today = 0;
  let outIdx = 0;
  let lookback = 0;
  let oldest = 0;
  let i = 0;
  let b = 0;
  let v = 0;
  let periodReal = 0;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let m0 = 0;
  let m1 = 0;
  let m2 = 0;
  let m3 = 0;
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
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  periodReal = optInTimePeriod;
  outIdx = 0;
  today = startIdx;
  /* 4 bars per pass, each with its own sums taken in the same order as the
   * base, newest bar first: the same bits. The 4 windows share all but 3 bars
   * at each end, and the shared bars are read once: indexed per window, gcc
   * carries the loads between iterations and loses the vectors.
   * Every window of a pass is read before any of its outputs is written, so
   * outReal may alias inReal.
   */
  while (optInTimePeriod >= 4 && today + 3 <= endIdx) {
    oldest = today - lookback + 3;
    s0 = 0.0;
    s1 = 0.0;
    s2 = 0.0;
    s3 = 0.0;
    s1 += inReal[today + 1];
    s2 += inReal[today + 2];
    s2 += inReal[today + 1];
    s3 += inReal[today + 3];
    s3 += inReal[today + 2];
    s3 += inReal[today + 1];
    for (b = today; b >= oldest; b -= 1) {
      v = inReal[b];
      s0 += v;
      s1 += v;
      s2 += v;
      s3 += v;
    }
    s0 += inReal[oldest - 1];
    s0 += inReal[oldest - 2];
    s0 += inReal[oldest - 3];
    s1 += inReal[oldest - 1];
    s1 += inReal[oldest - 2];
    s2 += inReal[oldest - 1];
    m0 = s0 / periodReal;
    m1 = s1 / periodReal;
    m2 = s2 / periodReal;
    m3 = s3 / periodReal;
    s0 = 0.0;
    s1 = 0.0;
    s2 = 0.0;
    s3 = 0.0;
    s1 += Math.abs(inReal[today + 1] - m1);
    s2 += Math.abs(inReal[today + 2] - m2);
    s2 += Math.abs(inReal[today + 1] - m2);
    s3 += Math.abs(inReal[today + 3] - m3);
    s3 += Math.abs(inReal[today + 2] - m3);
    s3 += Math.abs(inReal[today + 1] - m3);
    for (b = today; b >= oldest; b -= 1) {
      v = inReal[b];
      s0 += Math.abs(v - m0);
      s1 += Math.abs(v - m1);
      s2 += Math.abs(v - m2);
      s3 += Math.abs(v - m3);
    }
    s0 += Math.abs(inReal[oldest - 1] - m0);
    s0 += Math.abs(inReal[oldest - 2] - m0);
    s0 += Math.abs(inReal[oldest - 3] - m0);
    s1 += Math.abs(inReal[oldest - 1] - m1);
    s1 += Math.abs(inReal[oldest - 2] - m1);
    s2 += Math.abs(inReal[oldest - 1] - m2);
    outReal[outIdx] = s0 / periodReal;
    outReal[outIdx + 1] = s1 / periodReal;
    outReal[outIdx + 2] = s2 / periodReal;
    outReal[outIdx + 3] = s3 / periodReal;
    outIdx += 4;
    today += 4;
  }
  while (today <= endIdx) {
    s0 = 0.0;
    for (i = 0; i < optInTimePeriod; i += 1) {
      s0 += inReal[today - i];
    }
    m0 = s0 / periodReal;
    s0 = 0.0;
    for (i = 0; i < optInTimePeriod; i += 1) {
      s0 += Math.abs(inReal[today - i] - m0);
    }
    outReal[outIdx] = s0 / periodReal;
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function avgdevPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('AVGDEV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('AVGDEV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('AVGDEV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('AVGDEV', startIdx, endIdx);
  }
  const guardLookback = avgdevLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AVGDEV', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('AVGDEV', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('AVGDEV', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('AVGDEV', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = avgdevImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AVGDEV', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Rolling average absolute deviation of a series from its own simple moving
 * average over the last N periods. Measures dispersion around the window mean.
 * Higher values indicate greater spread.
 *
 * Formula and more info at
 * [ta-lib.org/functions/avgdev](https://ta-lib.org/functions/avgdev).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link avgdevLookback} is a success with empty outputs.
 *
 * @param real - source series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AvgdevOptions}.
 * @returns `begIdx` and the values; see {@link AvgdevResult}. Each output is a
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
 * import { avgdev } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = avgdev(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`var_`](https://ta-lib.org/functions/var)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 */
export function avgdev(real: ArrayLike<number>, options?: AvgdevOptions): AvgdevResult {
  const o = avgdevOptionsOf('AVGDEV', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('AVGDEV', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AVGDEV', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('AVGDEV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('AVGDEV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('AVGDEV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('AVGDEV', startIdx, endIdx);
  }
  const guardLookback = avgdevLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AVGDEV', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('AVGDEV', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('AVGDEV', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('AVGDEV', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = avgdevImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AVGDEV', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
