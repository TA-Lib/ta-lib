// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  JV       Jesus Viver <324122@cienz.unizar.es>
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  100502 JV   Speed optimization of the algorithm
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  090404 MF   Fix #978056. Trap sqrt with negative zero values.
 *  082326 MF,CC #243 the sqrt trap moves to var's scale-relative floor.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { varPositional } from '../batch/var.ts';
import { PARAM_RANGES, stddevLookbackPositional, stddevOptionsOf } from '../shared/stddev.ts';
import type { StddevOptions, StddevResult, stddevLookback } from '../shared/stddev.ts';

/** @internal */
export function stddevImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInNbDev: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 5;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDev === Core.REAL_DEFAULT) {
    optInNbDev = 1.0;
  } else if ((optInNbDev = +optInNbDev, !(optInNbDev >= Core.REAL_MIN && optInNbDev <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  /* Nothing to produce: the range ends before the lookback. Return before
   * touching anything.
   *
   * Same shape as the guard in apo and bbands: the variance below runs on the
   * same range and its lookback IS stddev's, so it declines and yields 0,0
   * without reading. Observably identical, but it makes "a range that ends before
   * the lookback reads nothing" true of stddev itself rather than only of var.
   * Pinned by the zero-length no-I/O probe over every guarded core.
   */
  if (stddevLookbackPositional(optInTimePeriod, optInNbDev, core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Calculate the variance. */
  const _xr0 = varPositional(startIdx, endIdx, inReal, optInTimePeriod, 1.0, outReal, core);
  outBegIdx.value = _xr0.begIdx;
  outNBElement.value = _xr0.count;
  /* Calculate the square root of each variance, this
   * is the standard deviation.
   *
   * Multiply also by the ratio specified.
   *
   * Unconditional. var owns the sign: it returns a non-negative variance,
   * exactly 0 on a window of identical values (var.c). What used to
   * stand here instead - zero the output wherever the variance fell under
   * TA_EPSILON - compared a SQUARED quantity to a fixed 1e-14, which is a cliff
   * at a price level rather than a noise floor: a $100.00 instrument quoted in
   * 1e-8 ticks has a variance around 1e-16 and came back as exactly 0 on every
   * bar, with TA_SUCCESS and nothing to say it had been suppressed (#243).
   * Dropping it also leaves a pure map, which the branch had kept sqrt out of.
   */
  if (optInNbDev !== 1.0) {
    for (i = 0; i < outNBElement.value; i += 1) {
      outReal[i] = Math.sqrt(outReal[i]) * optInNbDev;
    }
  } else {
    for (i = 0; i < outNBElement.value; i += 1) {
      outReal[i] = Math.sqrt(outReal[i]);
    }
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function stddevPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDev: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STDDEV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STDDEV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('STDDEV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInNbDev !== 'number') {
    optInNbDev = requireReal('STDDEV', 'nbDev', optInNbDev);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STDDEV', startIdx, endIdx);
  }
  const guardLookback = stddevLookbackPositional(optInTimePeriod, optInNbDev, core);
  if (guardLookback < 0) {
    throw rejectedParams('STDDEV', PARAM_RANGES, optInTimePeriod, optInNbDev);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('STDDEV', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('STDDEV', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('STDDEV', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stddevImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInNbDev, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STDDEV', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Rolling standard deviation of a series over a window, scaled by a deviations
 * multiplier. Delegates to VAR, then takes the square root.
 *
 * Formula and more info at
 * [ta-lib.org/functions/stddev](https://ta-lib.org/functions/stddev).
 *
 * **Notes**
 * - Uses population variance (divides by the period, not period minus one), so
 *   results differ slightly from the sample standard deviation used by some tools.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link stddevLookback} is a success with empty outputs.
 *
 * @param real - Series to measure dispersion of.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link StddevOptions}.
 * @returns `begIdx` and the values; see {@link StddevResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { stddev } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = stddev(series, { timePeriod: 5, nbDev: 1 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`var_`](https://ta-lib.org/functions/var)
 * @see [`bbands`](https://ta-lib.org/functions/bbands)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 */
export function stddev(real: ArrayLike<number>, options?: StddevOptions): StddevResult {
  const o = stddevOptionsOf('STDDEV', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('STDDEV', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInNbDev = orDefault(o.nbDev, Core.REAL_DEFAULT);
  const core = coreOf('STDDEV', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STDDEV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STDDEV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('STDDEV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInNbDev !== 'number') {
    optInNbDev = requireReal('STDDEV', 'nbDev', optInNbDev);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STDDEV', startIdx, endIdx);
  }
  const guardLookback = stddevLookbackPositional(optInTimePeriod, optInNbDev, core);
  if (guardLookback < 0) {
    throw rejectedParams('STDDEV', PARAM_RANGES, optInTimePeriod, optInNbDev);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('STDDEV', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('STDDEV', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('STDDEV', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stddevImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInNbDev, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STDDEV', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
