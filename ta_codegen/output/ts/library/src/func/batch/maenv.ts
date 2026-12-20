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
 *  112126 MF,CC  First version (issue #610).
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { PARAM_RANGES, maenvLookbackPositional, maenvOptionsOf } from '../shared/maenv.ts';
import type { MaenvOptions, MaenvResult, maenvLookback } from '../shared/maenv.ts';

/** @internal */
export function maenvImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInPercentUp: number,
  optInPercentDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): RetCode {
  let i = 0;
  let upFactor = 0;
  let dnFactor = 0;
  let middle = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInPercentUp === Core.REAL_DEFAULT) {
    optInPercentUp = 10.0;
  } else if ((optInPercentUp = +optInPercentUp, !(optInPercentUp >= Core.REAL_MIN && optInPercentUp <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInPercentDn === Core.REAL_DEFAULT) {
    optInPercentDn = 10.0;
  } else if ((optInPercentDn = +optInPercentDn, !(optInPercentDn >= Core.REAL_MIN && optInPercentDn <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if ((outRealUpperBand === outRealMiddleBand) || (outRealUpperBand === outRealLowerBand) || (outRealMiddleBand === outRealLowerBand)) {
    return RetCode.BAD_PARAM;
  }
  if (maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  const _xr0 = maPositional(startIdx, endIdx, inReal, optInTimePeriod, (optInMAType as MAType), outRealMiddleBand, core);
  outBegIdx.value = _xr0.begIdx;
  outNBElement.value = _xr0.count;
  upFactor = 1.0 + optInPercentUp / 100.0;
  dnFactor = 1.0 - optInPercentDn / 100.0;
  for (i = 0; i < outNBElement.value; i += 1) {
    middle = outRealMiddleBand[i];
    outRealUpperBand[i] = middle * upFactor;
    outRealLowerBand[i] = middle * dnFactor;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function maenvPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInPercentUp: number,
  optInPercentDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MAENV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MAENV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MAENV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInPercentUp !== 'number') {
    optInPercentUp = requireReal('MAENV', 'percentUp', optInPercentUp);
  }
  if (typeof optInPercentDn !== 'number') {
    optInPercentDn = requireReal('MAENV', 'percentDn', optInPercentDn);
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('MAENV', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MAENV', startIdx, endIdx);
  }
  const guardLookback = maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAENV', PARAM_RANGES, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MAENV', 'real', inReal, guardInLen);
  }
  if (!(outRealUpperBand instanceof Float64Array && outRealUpperBand.length >= guardOutLen && outRealUpperBand.length > 0 && Number.isInteger(outRealUpperBand.length))) {
    requireOutput('MAENV', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  }
  if (!(outRealMiddleBand instanceof Float64Array && outRealMiddleBand.length >= guardOutLen && outRealMiddleBand.length > 0 && Number.isInteger(outRealMiddleBand.length))) {
    requireOutput('MAENV', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  }
  if (!(outRealLowerBand instanceof Float64Array && outRealLowerBand.length >= guardOutLen && outRealLowerBand.length > 0 && Number.isInteger(outRealLowerBand.length))) {
    requireOutput('MAENV', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outRealUpperBand !== inRealF64 && overlaps(outRealUpperBand, inRealF64)) {
    if (overlapsPartly(outRealUpperBand, inRealF64)) {
      throw sharedMemory('MAENV', 'outUpperBand', 'real');
    }
    inRealBody = outRealUpperBand;
  }
  if (outRealMiddleBand !== inRealF64 && overlaps(outRealMiddleBand, inRealF64)) {
    if (overlapsPartly(outRealMiddleBand, inRealF64)) {
      throw sharedMemory('MAENV', 'outMiddleBand', 'real');
    }
    inRealBody = outRealMiddleBand;
  }
  if (outRealLowerBand !== inRealF64 && overlaps(outRealLowerBand, inRealF64)) {
    if (overlapsPartly(outRealLowerBand, inRealF64)) {
      throw sharedMemory('MAENV', 'outLowerBand', 'real');
    }
    inRealBody = outRealLowerBand;
  }
  if (overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('MAENV', 'outUpperBand', 'outMiddleBand');
  }
  if (overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('MAENV', 'outUpperBand', 'outLowerBand');
  }
  if (overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('MAENV', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = maenvImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MAENV', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Moving Average Envelope: a moving average with one band a fixed percentage above
 * it and one a fixed percentage below. The bands keep a constant proportional
 * distance from the average, so price reaching a band reads as stretched relative
 * to its recent mean, and a move beyond one as unusual strength or weakness.
 *
 * Formula and more info at
 * [ta-lib.org/functions/maenv](https://ta-lib.org/functions/maenv).
 *
 * **Notes**
 * - The percentages are in percent: 10, not 0.1, places a band 10% from the moving
 *   average.
 * - Each band has its own percentage; the usual single-percentage envelope is the
 *   case where both are equal. A negative percentage puts its band on the other
 *   side of the average.
 * - Each band sits a percent of the moving average's own value away from it: where
 *   the average is 0 both bands equal it, and where it is negative the two bands
 *   trade places.
 * - A displaced envelope is a shift of the plot by a number of bars. The outputs
 *   are not displaced.
 *
 * `outUpperBand[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link maenvLookback} is a success with empty outputs.
 *
 * @param real - Input data series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MaenvOptions}.
 * @returns `begIdx` and the values; see {@link MaenvResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type, two buffers sharing memory or a buffer sharing memory with a
 *   `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { MAType, maenv } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = maenv(series, {
 *   timePeriod: 20,
 *   percentUp: 10,
 *   percentDn: 10,
 *   maType: MAType.SMA,
 * });
 * console.log(outUpperBand.length + ' values from bar ' + begIdx + ':');
 * console.log('outUpperBand = [' + outUpperBand[0]?.toFixed(4) + ', ..., ' + outUpperBand[outUpperBand.length - 1]?.toFixed(4) + ']');
 * console.log('outMiddleBand = [' + outMiddleBand[0]?.toFixed(4) + ', ..., ' + outMiddleBand[outMiddleBand.length - 1]?.toFixed(4) + ']');
 * console.log('outLowerBand = [' + outLowerBand[0]?.toFixed(4) + ', ..., ' + outLowerBand[outLowerBand.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`bbands`](https://ta-lib.org/functions/bbands)
 * @see [`kc`](https://ta-lib.org/functions/kc)
 * @see [`accbands`](https://ta-lib.org/functions/accbands)
 */
export function maenv(real: ArrayLike<number>, options?: MaenvOptions): MaenvResult {
  const o = maenvOptionsOf('MAENV', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MAENV', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInPercentUp = orDefault(o.percentUp, Core.REAL_DEFAULT);
  let optInPercentDn = orDefault(o.percentDn, Core.REAL_DEFAULT);
  let optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('MAENV', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealUpperBandArg = o.outUpperBand;
  const outRealMiddleBandArg = o.outMiddleBand;
  const outRealLowerBandArg = o.outLowerBand;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MAENV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MAENV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MAENV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInPercentUp !== 'number') {
    optInPercentUp = requireReal('MAENV', 'percentUp', optInPercentUp);
  }
  if (typeof optInPercentDn !== 'number') {
    optInPercentDn = requireReal('MAENV', 'percentDn', optInPercentDn);
  }
  if (typeof optInMAType !== 'number' || (optInMAType | 0) !== optInMAType) {
    optInMAType = requireInt32('MAENV', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInMAType === 0) {
    optInMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MAENV', startIdx, endIdx);
  }
  const guardLookback = maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAENV', PARAM_RANGES, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MAENV', 'real', inReal, guardInLen);
  }
  if (outRealUpperBandArg !== undefined && !(outRealUpperBandArg instanceof Float64Array && outRealUpperBandArg.length >= guardOutLen && outRealUpperBandArg.length > 0 && Number.isInteger(outRealUpperBandArg.length))) {
    requireOutput('MAENV', 'outUpperBand', outRealUpperBandArg, guardOutLen, Float64Array);
  }
  if (outRealMiddleBandArg !== undefined && !(outRealMiddleBandArg instanceof Float64Array && outRealMiddleBandArg.length >= guardOutLen && outRealMiddleBandArg.length > 0 && Number.isInteger(outRealMiddleBandArg.length))) {
    requireOutput('MAENV', 'outMiddleBand', outRealMiddleBandArg, guardOutLen, Float64Array);
  }
  if (outRealLowerBandArg !== undefined && !(outRealLowerBandArg instanceof Float64Array && outRealLowerBandArg.length >= guardOutLen && outRealLowerBandArg.length > 0 && Number.isInteger(outRealLowerBandArg.length))) {
    requireOutput('MAENV', 'outLowerBand', outRealLowerBandArg, guardOutLen, Float64Array);
  }
  const outRealUpperBand = outRealUpperBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealUpperBandArg;
  const outRealMiddleBand = outRealMiddleBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealMiddleBandArg;
  const outRealLowerBand = outRealLowerBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealLowerBandArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outRealUpperBandArg !== undefined && inRealF64 === inReal && outRealUpperBand !== inRealF64 && overlaps(outRealUpperBand, inRealF64)) {
    if (overlapsPartly(outRealUpperBand, inRealF64)) {
      throw sharedMemory('MAENV', 'outUpperBand', 'real');
    }
    inRealBody = outRealUpperBand;
  }
  if (outRealMiddleBandArg !== undefined && inRealF64 === inReal && outRealMiddleBand !== inRealF64 && overlaps(outRealMiddleBand, inRealF64)) {
    if (overlapsPartly(outRealMiddleBand, inRealF64)) {
      throw sharedMemory('MAENV', 'outMiddleBand', 'real');
    }
    inRealBody = outRealMiddleBand;
  }
  if (outRealLowerBandArg !== undefined && inRealF64 === inReal && outRealLowerBand !== inRealF64 && overlaps(outRealLowerBand, inRealF64)) {
    if (overlapsPartly(outRealLowerBand, inRealF64)) {
      throw sharedMemory('MAENV', 'outLowerBand', 'real');
    }
    inRealBody = outRealLowerBand;
  }
  if (outRealUpperBandArg !== undefined && outRealMiddleBandArg !== undefined && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('MAENV', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('MAENV', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('MAENV', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = maenvImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MAENV', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outUpperBand: count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, count), outMiddleBand: count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, count), outLowerBand: count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, count) };
}
