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
 *  120906 AC   Creation (equal to MINMAX but outputs index)
 *  100526 MF,CC A tie names the newest bar from any start (#503)
 *  122326 MF,CC C and Rust batch run a block scan that carries the index
 */

import { coreOf, failure, float64, orDefault, overlaps, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, minmaxindexLookbackPositional, minmaxindexOptionsOf } from '../shared/minmaxindex.ts';
import type { MinmaxindexOptions, MinmaxindexResult, minmaxindexLookback } from '../shared/minmaxindex.ts';

/** @internal */
export function minmaxindexImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMinIdx: Int32Array,
  outMaxIdx: Int32Array,
): RetCode {
  let highest = 0;
  let lowest = 0;
  let tmpHigh = 0;
  let tmpLow = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let trailingIdx = 0;
  let today = 0;
  let i = 0;
  let highestIdx = 0;
  let lowestIdx = 0;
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
  if ((outMinIdx === outMaxIdx)) {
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
   * (The integer outputs can never share the real input's buffer —
   * different element type; issue #130.)
   */
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - nbInitialElementNeeded;
  highestIdx = -1;
  highest = 0.0;
  lowestIdx = -1;
  lowest = 0.0;
  while (today <= endIdx) {
    tmpHigh = inReal[today];
    tmpLow = tmpHigh;
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      highest = inReal[highestIdx];
      i = highestIdx;
      while (++i <= today) {
        tmpHigh = inReal[i];
        if (tmpHigh >= highest) {
          highestIdx = i;
          highest = tmpHigh;
        }
      }
    } else if (tmpHigh >= highest) {
      highestIdx = today;
      highest = tmpHigh;
    }
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      lowest = inReal[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmpLow = inReal[i];
        if (tmpLow <= lowest) {
          lowestIdx = i;
          lowest = tmpLow;
        }
      }
    } else if (tmpLow <= lowest) {
      lowestIdx = today;
      lowest = tmpLow;
    }
    outMaxIdx[outIdx] = highestIdx;
    outMinIdx[outIdx] = lowestIdx;
    outIdx += 1;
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
export function minmaxindexPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outMinIdx: Int32Array,
  outMaxIdx: Int32Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MINMAXINDEX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MINMAXINDEX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MINMAXINDEX', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MINMAXINDEX', startIdx, endIdx);
  }
  const guardLookback = minmaxindexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MINMAXINDEX', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MINMAXINDEX', 'real', inReal, guardInLen);
  }
  if (!(outMinIdx instanceof Int32Array && outMinIdx.length >= guardOutLen && outMinIdx.length > 0 && Number.isInteger(outMinIdx.length))) {
    requireOutput('MINMAXINDEX', 'outMinIdx', outMinIdx, guardOutLen, Int32Array);
  }
  if (!(outMaxIdx instanceof Int32Array && outMaxIdx.length >= guardOutLen && outMaxIdx.length > 0 && Number.isInteger(outMaxIdx.length))) {
    requireOutput('MINMAXINDEX', 'outMaxIdx', outMaxIdx, guardOutLen, Int32Array);
  }
  const inRealF64 = float64(inReal);
  if (overlaps(outMinIdx, inRealF64)) {
    throw sharedMemory('MINMAXINDEX', 'outMinIdx', 'real');
  }
  if (overlaps(outMaxIdx, inRealF64)) {
    throw sharedMemory('MINMAXINDEX', 'outMaxIdx', 'real');
  }
  if (overlaps(outMinIdx, outMaxIdx)) {
    throw sharedMemory('MINMAXINDEX', 'outMinIdx', 'outMaxIdx');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = minmaxindexImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outMinIdx, outMaxIdx);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MINMAXINDEX', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Returns the absolute input indices of the lowest and highest values within each
 * rolling window of timePeriod bars. Index variant of MINMAX.
 *
 * Formula and more info at
 * [ta-lib.org/functions/minmaxindex](https://ta-lib.org/functions/minmaxindex).
 *
 * **Notes**
 * - When several bars in a window share the extreme value, the index of the most
 *   recent of them is returned.
 *
 * `outMinIdx[k]` is the value at input bar `begIdx + k`; every output is exactly
 * as long as the number of values written, and nothing is padded. A range that
 * ends before {@link minmaxindexLookback} is a success with empty outputs.
 *
 * @param real - Input series scanned for extremes.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MinmaxindexOptions}.
 * @returns `begIdx` and the values; see {@link MinmaxindexResult}. Each output is
 *   a view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type, two buffers sharing memory
 *   or a buffer sharing memory with a `Float64Array` input it is not. Checked before
 *   anything is written.
 *
 * @example
 * ```ts
 * import { minmaxindex } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outMinIdx, outMaxIdx } = minmaxindex(series, {
 *   timePeriod: 30,
 * });
 * console.log(outMinIdx.length + ' values from bar ' + begIdx + ':');
 * console.log('outMinIdx = [' + outMinIdx[0] + ', ..., ' + outMinIdx[outMinIdx.length - 1] + ']');
 * console.log('outMaxIdx = [' + outMaxIdx[0] + ', ..., ' + outMaxIdx[outMaxIdx.length - 1] + ']');
 * ```
 * @see [`minmax`](https://ta-lib.org/functions/minmax)
 * @see [`min`](https://ta-lib.org/functions/min)
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`minindex`](https://ta-lib.org/functions/minindex)
 * @see [`maxindex`](https://ta-lib.org/functions/maxindex)
 */
export function minmaxindex(real: ArrayLike<number>, options?: MinmaxindexOptions): MinmaxindexResult {
  const o = minmaxindexOptionsOf('MINMAXINDEX', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MINMAXINDEX', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINMAXINDEX', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outMinIdxArg = o.outMinIdx;
  const outMaxIdxArg = o.outMaxIdx;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MINMAXINDEX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MINMAXINDEX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MINMAXINDEX', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MINMAXINDEX', startIdx, endIdx);
  }
  const guardLookback = minmaxindexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MINMAXINDEX', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MINMAXINDEX', 'real', inReal, guardInLen);
  }
  if (outMinIdxArg !== undefined && !(outMinIdxArg instanceof Int32Array && outMinIdxArg.length >= guardOutLen && outMinIdxArg.length > 0 && Number.isInteger(outMinIdxArg.length))) {
    requireOutput('MINMAXINDEX', 'outMinIdx', outMinIdxArg, guardOutLen, Int32Array);
  }
  if (outMaxIdxArg !== undefined && !(outMaxIdxArg instanceof Int32Array && outMaxIdxArg.length >= guardOutLen && outMaxIdxArg.length > 0 && Number.isInteger(outMaxIdxArg.length))) {
    requireOutput('MINMAXINDEX', 'outMaxIdx', outMaxIdxArg, guardOutLen, Int32Array);
  }
  const outMinIdx = outMinIdxArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outMinIdxArg;
  const outMaxIdx = outMaxIdxArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outMaxIdxArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  if (outMinIdxArg !== undefined && inRealF64 === inReal && overlaps(outMinIdx, inRealF64)) {
    throw sharedMemory('MINMAXINDEX', 'outMinIdx', 'real');
  }
  if (outMaxIdxArg !== undefined && inRealF64 === inReal && overlaps(outMaxIdx, inRealF64)) {
    throw sharedMemory('MINMAXINDEX', 'outMaxIdx', 'real');
  }
  if (outMinIdxArg !== undefined && outMaxIdxArg !== undefined && overlaps(outMinIdx, outMaxIdx)) {
    throw sharedMemory('MINMAXINDEX', 'outMinIdx', 'outMaxIdx');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = minmaxindexImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outMinIdx, outMaxIdx);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MINMAXINDEX', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outMinIdx: count === outMinIdx.length ? outMinIdx : outMinIdx.subarray(0, count), outMaxIdx: count === outMaxIdx.length ? outMaxIdx : outMaxIdx.subarray(0, count) };
}
