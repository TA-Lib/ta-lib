// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  BK       Bharat Kaurav
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  121126 BK,CC  First version (issue #698).
 *  121126 MF,CC  Only an in-place call allocates. C batch alternate: a dead
 *                window zeroes its average, and the quotient is stored, then
 *                overwritten, so gcc vectorizes. Rust stream alternate: the
 *                first version's allocation.
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { PARAM_RANGES, disparityLookbackPositional, disparityOptionsOf } from '../shared/disparity.ts';
import type { DisparityOptions, DisparityResult, disparityLookback } from '../shared/disparity.ts';

/** @internal */
export function disparityImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  if (!(inReal.length + outReal.length >= 0)) {
    return RetCode.BAD_PARAM;
  }
  let tempBuffer!: Float64Array;
  let x = 0;
  let average = 0;
  let lookback = 0;
  let windowed = 0;
  let zeroRun = 0;
  let beg = 0;
  let nb = 0;
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* In place, an average written to outReal would overwrite input the map
   * still reads; only then does it go to scratch.
   */
  if ((inReal === outReal)) {
    tempBuffer = new Float64Array(endIdx - startIdx + 1);
  } else {
    tempBuffer = outReal;
  }
  const _xr0 = maPositional(startIdx, endIdx, inReal, optInTimePeriod, (optInMAType as MAType), tempBuffer, core);
  outBegIdx.value = _xr0.begIdx;
  outNBElement.value = _xr0.count;
  lookback = maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core);
  beg = outBegIdx.value;
  nb = outNBElement.value;
  /* The windowed types leave a rounding residue, not 0, over a window of
   * zero bars; zeroRun answers those bars with 0 as the spec does.
   */
  windowed = +(optInMAType === MAType.SMA || optInMAType === MAType.WMA || optInMAType === MAType.TRIMA || optInMAType === MAType.HMA);
  zeroRun = 0;
  for (i = beg - lookback; i < beg; i += 1) {
    zeroRun = (Math.abs(inReal[i]) <= 0.0) ? zeroRun + 1 : 0;
  }
  for (i = 0; i < nb; i += 1) {
    x = inReal[beg + i];
    average = tempBuffer[i];
    zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
    if (windowed !== 0 && zeroRun > lookback) {
      zeroRun = lookback;
      outReal[i] = 0.0;
    } else if (average !== 0.0) {
      outReal[i] = (x - average) / average * 100.0;
    } else {
      outReal[i] = 0.0;
    }
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function disparityPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DISPARITY', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DISPARITY', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DISPARITY', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('DISPARITY', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DISPARITY', startIdx, endIdx);
  }
  const guardLookback = disparityLookbackPositional(optInTimePeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('DISPARITY', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('DISPARITY', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('DISPARITY', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('DISPARITY', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = disparityImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DISPARITY', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Disparity Index: how far the input stands from its moving average, in percent of
 * that average. 0 on the average, +12 when the input is 12% above it and -25 when
 * it is 25% below. A large reading marks a price stretched from its recent mean; a
 * cross of 0 is a cross of the average.
 *
 * Formula and more info at
 * [ta-lib.org/functions/disparity](https://ta-lib.org/functions/disparity).
 *
 * **Notes**
 * - **The input is assumed positive.** The moving average is the divisor. Near
 *   zero the divisor is small and the output very large; no error is returned. A
 *   series that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here.
 * - With SMA, WMA, TRIMA or HMA, 0 once the last lookback + 1 bars are all exactly
 *   zero (N bars for all but HMA). Any other type gives 0 only where its average
 *   is exactly 0; until then a zero input gives -100.
 * - An average that overshoots the input (DEMA, TEMA, T3, HMA, ZLEMA) can turn
 *   negative after a sharp drop in a positive series, which flips the sign of the
 *   output.
 * - `MAType.MAMA` ignores the period.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link disparityLookback} is a success with empty outputs.
 *
 * @param real - Input data series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link DisparityOptions}.
 * @returns `begIdx` and the values; see {@link DisparityResult}. Each output is a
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
 * import { MAType, disparity } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = disparity(series, {
 *   timePeriod: 20,
 *   maType: MAType.SMA,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ppo`](https://ta-lib.org/functions/ppo)
 * @see [`maenv`](https://ta-lib.org/functions/maenv)
 * @see [`rocp`](https://ta-lib.org/functions/rocp)
 */
export function disparity(real: ArrayLike<number>, options?: DisparityOptions): DisparityResult {
  const o = disparityOptionsOf('DISPARITY', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('DISPARITY', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('DISPARITY', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DISPARITY', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DISPARITY', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DISPARITY', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('DISPARITY', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DISPARITY', startIdx, endIdx);
  }
  const guardLookback = disparityLookbackPositional(optInTimePeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('DISPARITY', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('DISPARITY', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('DISPARITY', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('DISPARITY', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = disparityImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DISPARITY', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
