// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  AC       Angelo Ciceri
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120906 AC   Creation
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, minmaxLookbackPositional, minmaxOptionsOf } from '../shared/minmax.ts';
import type { MinmaxOptions, MinmaxResult, minmaxLookback } from '../shared/minmax.ts';

let minmax_sufHighest_slot: Float64Array | null = null;
let minmax_preHighest_slot: Float64Array | null = null;
let minmax_sufLowest_slot: Float64Array | null = null;
let minmax_preLowest_slot: Float64Array | null = null;

/** @internal */
export function minmaxImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMin: Float64Array,
  outMax: Float64Array,
): RetCode {
  let sufHighest!: Float64Array;
  let preHighest!: Float64Array;
  let sufLowest!: Float64Array;
  let preLowest!: Float64Array;
  let highest = 0;
  let lowest = 0;
  let tmpHigh = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let trailingIdx = 0;
  let today = 0;
  let i = 0;
  let blockStart = 0;
  let nAvail = 0;
  let m = 0;
  let blockNext = 0;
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
  if ((outMin === outMax)) {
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
   * Note that this algorithm allows the input and
   * output to be the same buffer.
   *
   * Van Herk / Gil-Werman block scan, block-batched form. The p outputs
   * belonging to one block boundary are produced together: one backward
   * pass builds the older block's suffix extrema, one forward pass builds
   * the newer block's prefix extrema, and a third pass combines them.
   * Both extrema travel in the same passes.
   * All the loops are straight-line with no data-dependent branching,
   * which is what lets a compiler vectorize them, and the work per bar is
   * a fixed number of comparisons regardless of period. Every scratch
   * array holds COPIES, so input and output may alias.
   *
   * Producing a whole block at a time is also why this cannot be turned
   * into a per-bar automaton, so the streaming tier runs minmax_ALT1
   * below. See issue #147.
   */
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - nbInitialElementNeeded;
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    sufHighest = minmax_sufHighest_slot ?? new Float64Array(256);
    minmax_sufHighest_slot = null;
  } else {
    sufHighest = new Float64Array(optInTimePeriod);
  }
  if (sufHighest.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    preHighest = minmax_preHighest_slot ?? new Float64Array(256);
    minmax_preHighest_slot = null;
  } else {
    preHighest = new Float64Array(optInTimePeriod);
  }
  if (preHighest.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    sufLowest = minmax_sufLowest_slot ?? new Float64Array(256);
    minmax_sufLowest_slot = null;
  } else {
    sufLowest = new Float64Array(optInTimePeriod);
  }
  if (sufLowest.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    preLowest = minmax_preLowest_slot ?? new Float64Array(256);
    minmax_preLowest_slot = null;
  } else {
    preLowest = new Float64Array(optInTimePeriod);
  }
  if (preLowest.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  blockStart = trailingIdx;
  while (today <= endIdx) {
    /* Suffix extrema of the block [blockStart, blockStart+p-1], which
     * is fully available here: today == blockStart+p-1 <= endIdx.
     * Scanning backward while keeping the incumbent on a tie
     * leaves the later element holding a tie, which is what lets this
     * compile to a single min/max instruction.
     */
    i = blockStart + optInTimePeriod - 1;
    highest = inReal[i];
    lowest = highest;
    sufHighest[optInTimePeriod - 1] = highest;
    sufLowest[optInTimePeriod - 1] = lowest;
    while (i > blockStart) {
      i -= 1;
      tmpHigh = inReal[i];
      if (tmpHigh > highest) {
        highest = tmpHigh;
      }
      if (tmpHigh < lowest) {
        lowest = tmpHigh;
      }
      sufHighest[i - blockStart] = highest;
      sufLowest[i - blockStart] = lowest;
    }
    outMax[outIdx] = sufHighest[0];
    outMin[outIdx] = sufLowest[0];
    outIdx += 1;
    trailingIdx += 1;
    today += 1;
    if (today > endIdx) {
      blockStart = blockStart + optInTimePeriod;
    } else {
      /* Prefix extrema of the next block, clamped to what remains.
       * Forward, keeping the incumbent on a tie: earliest wins again.
       */
      blockNext = blockStart + optInTimePeriod;
      nAvail = endIdx - blockNext + 1;
      if (nAvail > optInTimePeriod - 1) {
        nAvail = optInTimePeriod - 1;
      }
      highest = inReal[blockNext];
      lowest = highest;
      preHighest[0] = highest;
      preLowest[0] = lowest;
      i = 1;
      while (i < nAvail) {
        tmpHigh = inReal[blockNext + i];
        if (tmpHigh > highest) {
          highest = tmpHigh;
        }
        if (tmpHigh < lowest) {
          lowest = tmpHigh;
        }
        preHighest[i] = highest;
        preLowest[i] = lowest;
        i += 1;
      }
      /* Combine. The suffix half is the older one, so preferring it
       * on a tie keeps the earliest-wins rule.
       */
      m = 1;
      while (m <= nAvail) {
        highest = sufHighest[m];
        if (preHighest[m - 1] > highest) {
          highest = preHighest[m - 1];
        }
        lowest = sufLowest[m];
        if (preLowest[m - 1] < lowest) {
          lowest = preLowest[m - 1];
        }
        outMax[outIdx] = highest;
        outMin[outIdx] = lowest;
        outIdx += 1;
        m += 1;
      }
      trailingIdx = trailingIdx + nAvail;
      today = today + nAvail;
      blockStart = blockStart + optInTimePeriod;
    }
  }
  if (sufHighest.length === 256) {
    minmax_sufHighest_slot = sufHighest;
  }
  if (preHighest.length === 256) {
    minmax_preHighest_slot = preHighest;
  }
  if (sufLowest.length === 256) {
    minmax_sufLowest_slot = sufLowest;
  }
  if (preLowest.length === 256) {
    minmax_preLowest_slot = preLowest;
  }
  /* Keep the outBegIdx relative to the
   * caller input before returning.
   */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function minmaxPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outMin: Float64Array,
  outMax: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MINMAX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MINMAX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MINMAX', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MINMAX', startIdx, endIdx);
  }
  const guardLookback = minmaxLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MINMAX', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MINMAX', 'real', inReal, guardInLen);
  }
  if (!(outMin instanceof Float64Array && outMin.length >= guardOutLen && outMin.length > 0 && Number.isInteger(outMin.length))) {
    requireOutput('MINMAX', 'outMin', outMin, guardOutLen, Float64Array);
  }
  if (!(outMax instanceof Float64Array && outMax.length >= guardOutLen && outMax.length > 0 && Number.isInteger(outMax.length))) {
    requireOutput('MINMAX', 'outMax', outMax, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outMin !== inRealF64 && overlaps(outMin, inRealF64)) {
    if (overlapsPartly(outMin, inRealF64)) {
      throw sharedMemory('MINMAX', 'outMin', 'real');
    }
    inRealBody = outMin;
  }
  if (outMax !== inRealF64 && overlaps(outMax, inRealF64)) {
    if (overlapsPartly(outMax, inRealF64)) {
      throw sharedMemory('MINMAX', 'outMax', 'real');
    }
    inRealBody = outMax;
  }
  if (overlaps(outMin, outMax)) {
    throw sharedMemory('MINMAX', 'outMin', 'outMax');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = minmaxImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outMin, outMax);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MINMAX', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Returns both the lowest and highest values of the input over a rolling window of
 * the last timePeriod bars. An overlap-study companion to MIN and MAX that
 * computes both extrema in one pass.
 *
 * Formula and more info at
 * [ta-lib.org/functions/minmax](https://ta-lib.org/functions/minmax).
 *
 * `outMin[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link minmaxLookback} is a success with empty outputs.
 *
 * @param real - Values scanned for the window min and max.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MinmaxOptions}.
 * @returns `begIdx` and the values; see {@link MinmaxResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { minmax } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outMin, outMax } = minmax(series, { timePeriod: 30 });
 * console.log(outMin.length + ' values from bar ' + begIdx + ':');
 * console.log('outMin = [' + outMin[0]?.toFixed(4) + ', ..., ' + outMin[outMin.length - 1]?.toFixed(4) + ']');
 * console.log('outMax = [' + outMax[0]?.toFixed(4) + ', ..., ' + outMax[outMax.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`min`](https://ta-lib.org/functions/min)
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`minmaxindex`](https://ta-lib.org/functions/minmaxindex)
 * @see [`minindex`](https://ta-lib.org/functions/minindex)
 * @see [`maxindex`](https://ta-lib.org/functions/maxindex)
 */
export function minmax(real: ArrayLike<number>, options?: MinmaxOptions): MinmaxResult {
  const o = minmaxOptionsOf('MINMAX', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MINMAX', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINMAX', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outMinArg = o.outMin;
  const outMaxArg = o.outMax;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MINMAX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MINMAX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MINMAX', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MINMAX', startIdx, endIdx);
  }
  const guardLookback = minmaxLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MINMAX', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MINMAX', 'real', inReal, guardInLen);
  }
  if (outMinArg !== undefined && !(outMinArg instanceof Float64Array && outMinArg.length >= guardOutLen && outMinArg.length > 0 && Number.isInteger(outMinArg.length))) {
    requireOutput('MINMAX', 'outMin', outMinArg, guardOutLen, Float64Array);
  }
  if (outMaxArg !== undefined && !(outMaxArg instanceof Float64Array && outMaxArg.length >= guardOutLen && outMaxArg.length > 0 && Number.isInteger(outMaxArg.length))) {
    requireOutput('MINMAX', 'outMax', outMaxArg, guardOutLen, Float64Array);
  }
  const outMin = outMinArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMinArg;
  const outMax = outMaxArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMaxArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outMinArg !== undefined && inRealF64 === inReal && outMin !== inRealF64 && overlaps(outMin, inRealF64)) {
    if (overlapsPartly(outMin, inRealF64)) {
      throw sharedMemory('MINMAX', 'outMin', 'real');
    }
    inRealBody = outMin;
  }
  if (outMaxArg !== undefined && inRealF64 === inReal && outMax !== inRealF64 && overlaps(outMax, inRealF64)) {
    if (overlapsPartly(outMax, inRealF64)) {
      throw sharedMemory('MINMAX', 'outMax', 'real');
    }
    inRealBody = outMax;
  }
  if (outMinArg !== undefined && outMaxArg !== undefined && overlaps(outMin, outMax)) {
    throw sharedMemory('MINMAX', 'outMin', 'outMax');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = minmaxImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outMin, outMax);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MINMAX', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outMin: count === outMin.length ? outMin : outMin.subarray(0, count), outMax: count === outMax.length ? outMax : outMax.subarray(0, count) };
}
