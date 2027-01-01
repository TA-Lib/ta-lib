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
 *  112826 MF,CC  Initial Version (#628).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, ulcerRollLookbackPositional, ulcerRollOptionsOf } from '../shared/ulcerRoll.ts';
import type { UlcerRollOptions, UlcerRollResult, ulcerRollLookback } from '../shared/ulcerRoll.ts';

let ulcerRoll_sqDrawdown_slot: Float64Array | null = null;

/** @internal */
export function ulcerRollImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let value = 0;
  let highest = 0;
  let tmp = 0;
  let drawdown = 0;
  let square = 0;
  let sumSq = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let today = 0;
  let highestAge = 0;
  let i = 0;
  let j = 0;
  let sqDrawdown!: Float64Array;
  let sqDrawdown_Idx = 0;
  let maxIdx_sqDrawdown = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = ((2 * (optInTimePeriod - 1)) | 0);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    sqDrawdown = ulcerRoll_sqDrawdown_slot ?? new Float64Array(256);
    ulcerRoll_sqDrawdown_slot = null;
  } else {
    sqDrawdown = new Float64Array(optInTimePeriod);
  }
  if (sqDrawdown.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_sqDrawdown = optInTimePeriod - 1;
  sqDrawdown_Idx = 0;
  /* Start on the oldest bar of the first output's window. highestAge counts
   * the bars since the cached high; the value here has the first bar rescan.
   */
  today = startIdx - (optInTimePeriod - 1);
  highestAge = optInTimePeriod - 1;
  highest = 0.0;
  outIdx = 0;
  while (today <= endIdx) {
    value = inReal[today];
    if (highestAge >= optInTimePeriod - 1) {
      highest = value;
      highestAge = 0;
      for (i = 0; i < optInTimePeriod; i += 1) {
        tmp = inReal[today - i];
        if (tmp > highest) {
          highest = tmp;
          highestAge = i;
        }
      }
    } else if (value >= highest) {
      highest = value;
      highestAge = 0;
    } else {
      highestAge += 1;
    }
    /* A zero high is a bar at its high: no drawdown. */
    square = 0.0;
    if (highest !== 0.0) {
      drawdown = 100.0 * (value - highest) / highest;
      square = drawdown * drawdown;
    }
    if (today >= startIdx) {
      /* Keep this a fresh sum, oldest bar first: a running sum, or a sum
       * in slot order, makes the last bit of a value depend on startIdx.
       * The slot about to be stored is outside the window, so the sum
       * goes around it and ends on the new square.
       */
      sumSq = 0.0;
      for (j = sqDrawdown_Idx + 1; j < optInTimePeriod; j += 1) {
        sumSq += sqDrawdown[j];
      }
      for (j = 0; j < sqDrawdown_Idx; j += 1) {
        sumSq += sqDrawdown[j];
      }
      sumSq += square;
      outReal[outIdx++] = Math.sqrt(sumSq / optInTimePeriod);
    }
    sqDrawdown[sqDrawdown_Idx] = square;
    sqDrawdown_Idx++;
    if (sqDrawdown_Idx > maxIdx_sqDrawdown) {
      sqDrawdown_Idx = 0;
    }
    today += 1;
  }
  if (sqDrawdown.length === 256) {
    ulcerRoll_sqDrawdown_slot = sqDrawdown;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function ulcerRollPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ULCER_ROLL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ULCER_ROLL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ULCER_ROLL', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ULCER_ROLL', startIdx, endIdx);
  }
  const guardLookback = ulcerRollLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER_ROLL', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ULCER_ROLL', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('ULCER_ROLL', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('ULCER_ROLL', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ulcerRollImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULCER_ROLL', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * The Ulcer Index over a rolling high: the root mean square of the last N percent
 * drawdowns, each taken from the highest value of the N bars ending there. It
 * reads downside volatility only: 0 while the series keeps making new highs,
 * rising with the depth and the duration of declines; upside swings do not count.
 * The Ulcer Index is the denominator of the Martin ratio (Ulcer Performance
 * Index).
 *
 * Formula and more info at
 * [ta-lib.org/functions/ulcer_roll](https://ta-lib.org/functions/ulcer_roll).
 *
 * **Notes**
 * - **The input is assumed positive.** The high of each bar's window is the
 *   divisor. Where it is exactly 0 the bar counts as no drawdown. A series that
 *   reaches or crosses zero, such as an oscillator or a spread, has no meaningful
 *   result here: a high near zero is a small divisor and the output can be very
 *   large; no error is returned.
 * - The high rolls with each bar, the form StockCharts and TradingView publish: a
 *   drawdown is measured from a high up to N-1 bars before its own bar. In Peter
 *   Martin's original the high starts over at the first bar of each N-bar window,
 *   so a drawdown there is measured only from a high inside the window.
 * - A drawdown reads the N-1 bars before its own and the mean spans N drawdowns,
 *   so the first value needs 2N-1 bars.
 * - The result is in percent, between 0 and 100 on positive input: 5 is a
 *   root-mean-square drawdown of 5% of the high.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link ulcerRollLookback} is a success with empty outputs.
 *
 * @param real - Input price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link UlcerRollOptions}.
 * @returns `begIdx` and the values; see {@link UlcerRollResult}. Each output is a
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
 * import { ulcerRoll } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = ulcerRoll(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ulcer`](https://ta-lib.org/functions/ulcer)
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`sortino`](https://ta-lib.org/functions/sortino)
 */
export function ulcerRoll(real: ArrayLike<number>, options?: UlcerRollOptions): UlcerRollResult {
  const o = ulcerRollOptionsOf('ULCER_ROLL', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('ULCER_ROLL', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER_ROLL', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ULCER_ROLL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ULCER_ROLL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ULCER_ROLL', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ULCER_ROLL', startIdx, endIdx);
  }
  const guardLookback = ulcerRollLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER_ROLL', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ULCER_ROLL', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('ULCER_ROLL', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('ULCER_ROLL', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ulcerRollImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULCER_ROLL', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
