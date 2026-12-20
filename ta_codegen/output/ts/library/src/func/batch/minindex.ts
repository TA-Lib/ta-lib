// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  AC       Angelo Ciceri
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120806 AC   Creation (equal to MIN but outputs index)
 *  100526 MF,CC A tie names the newest bar from any start (#503)
 */

import { coreOf, failure, float64, orDefault, overlaps, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, minindexLookbackPositional, minindexOptionsOf } from '../shared/minindex.ts';
import type { MinindexOptions, MinindexResult, minindexLookback } from '../shared/minindex.ts';

/** @internal */
export function minindexImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): RetCode {
  let lowest = 0;
  let tmp = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let trailingIdx = 0;
  let lowestIdx = 0;
  let today = 0;
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Identify the minimum number of price bar needed
   * to identify at least one output over the specified
   * period.
   */
  nbInitialElementNeeded = optInTimePeriod - 1;
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Proceed with the calculation for the requested range.
   * (The integer output can never share the real input's buffer —
   * different element type; issue #130.)
   */
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - nbInitialElementNeeded;
  lowestIdx = -1;
  lowest = 0.0;
  while (today <= endIdx) {
    tmp = inReal[today];
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      lowest = inReal[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmp = inReal[i];
        if (tmp <= lowest) {
          lowestIdx = i;
          lowest = tmp;
        }
      }
    } else if (tmp <= lowest) {
      lowestIdx = today;
      lowest = tmp;
    }
    outInteger[outIdx++] = lowestIdx;
    trailingIdx += 1;
    today += 1;
  }
  /* Keep the outBegIdx relative to the
   * caller input before returning.
   */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function minindexPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MININDEX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MININDEX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MININDEX', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MININDEX', startIdx, endIdx);
  }
  const guardLookback = minindexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MININDEX', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MININDEX', 'real', inReal, guardInLen);
  }
  if (!(outInteger instanceof Int32Array && outInteger.length >= guardOutLen && outInteger.length > 0 && Number.isInteger(outInteger.length))) {
    requireOutput('MININDEX', 'outInteger', outInteger, guardOutLen, Int32Array);
  }
  const inRealF64 = float64(inReal);
  if (overlaps(outInteger, inRealF64)) {
    throw sharedMemory('MININDEX', 'outInteger', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = minindexImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outInteger);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MININDEX', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Returns the absolute index of the lowest value within a rolling window of the
 * given period. Same scan as MIN but outputs the position of the minimum rather
 * than its value.
 *
 * Formula and more info at
 * [ta-lib.org/functions/minindex](https://ta-lib.org/functions/minindex).
 *
 * **Notes**
 * - When several bars in a window share the lowest value, the index of the most
 *   recent of them is returned.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link minindexLookback} is a success with empty outputs.
 *
 * @param real - Series to scan for its minimum.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MinindexOptions}.
 * @returns `begIdx` and the values; see {@link MinindexResult}. Each output is a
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
 * import { minindex } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = minindex(series, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0] + ', ..., ' + values[values.length - 1] + ']');
 * ```
 * @see [`min`](https://ta-lib.org/functions/min)
 * @see [`maxindex`](https://ta-lib.org/functions/maxindex)
 * @see [`minmaxindex`](https://ta-lib.org/functions/minmaxindex)
 * @see [`minmax`](https://ta-lib.org/functions/minmax)
 */
export function minindex(real: ArrayLike<number>, options?: MinindexOptions): MinindexResult {
  const o = minindexOptionsOf('MININDEX', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MININDEX', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MININDEX', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outIntegerArg = o.outInteger;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MININDEX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MININDEX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MININDEX', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MININDEX', startIdx, endIdx);
  }
  const guardLookback = minindexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MININDEX', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MININDEX', 'real', inReal, guardInLen);
  }
  if (outIntegerArg !== undefined && !(outIntegerArg instanceof Int32Array && outIntegerArg.length >= guardOutLen && outIntegerArg.length > 0 && Number.isInteger(outIntegerArg.length))) {
    requireOutput('MININDEX', 'outInteger', outIntegerArg, guardOutLen, Int32Array);
  }
  const outInteger = outIntegerArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outIntegerArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  if (outIntegerArg !== undefined && inRealF64 === inReal && overlaps(outInteger, inRealF64)) {
    throw sharedMemory('MININDEX', 'outInteger', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = minindexImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outInteger);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MININDEX', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outInteger.length ? outInteger : outInteger.subarray(0, count) };
}
