// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  AM       Adrian Michel <michel@pacbell.net>
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120802 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  050703 MF   Fix algorithm base on Adrian Michel bug report #748163
 *  122326 MF,CC C and Rust batch run a block scan that carries the index
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, aroonLookbackPositional, aroonOptionsOf } from '../shared/aroon.ts';
import type { AroonOptions, AroonResult, aroonLookback } from '../shared/aroon.ts';

/** @internal */
export function aroonImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outAroonDown: Float64Array,
  outAroonUp: Float64Array,
): RetCode {
  let lowest = 0;
  let highest = 0;
  let tmp = 0;
  let factor = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lowestIdx = 0;
  let highestIdx = 0;
  let today = 0;
  let i = 0;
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
  if ((outAroonDown === outAroonUp)) {
    return RetCode.BAD_PARAM;
  }
  /* This function is using a speed optimized algorithm
   * for the min/max logic.
   *
   * You might want to first look at how TA_MIN/TA_MAX works
   * and this function will become easier to understand.
   */
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < optInTimePeriod) {
    startIdx = optInTimePeriod;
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
   */
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - optInTimePeriod;
  lowestIdx = -1;
  highestIdx = -1;
  lowest = 0.0;
  highest = 0.0;
  factor = 100.0 / optInTimePeriod;
  while (today <= endIdx) {
    /* Keep track of the lowestIdx */
    tmp = inLow[today];
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      lowest = inLow[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmp = inLow[i];
        if (tmp <= lowest) {
          lowestIdx = i;
          lowest = tmp;
        }
      }
    } else if (tmp <= lowest) {
      lowestIdx = today;
      lowest = tmp;
    }
    /* Keep track of the highestIdx */
    tmp = inHigh[today];
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      highest = inHigh[highestIdx];
      i = highestIdx;
      while (++i <= today) {
        tmp = inHigh[i];
        if (tmp >= highest) {
          highestIdx = i;
          highest = tmp;
        }
      }
    } else if (tmp >= highest) {
      highestIdx = today;
      highest = tmp;
    }
    /* Note: Do not forget that input and output buffer can be the same,
     *       so writing to the output is the last thing being done here.
     */
    outAroonUp[outIdx] = factor * (optInTimePeriod - (today - highestIdx));
    outAroonDown[outIdx] = factor * (optInTimePeriod - (today - lowestIdx));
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
export function aroonPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  outAroonDown: Float64Array,
  outAroonUp: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('AROON', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('AROON', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('AROON', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('AROON', startIdx, endIdx);
  }
  const guardLookback = aroonLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AROON', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('AROON', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('AROON', 'prices.low', inLow, guardInLen);
  }
  if (!(outAroonDown instanceof Float64Array && outAroonDown.length >= guardOutLen && outAroonDown.length > 0 && Number.isInteger(outAroonDown.length))) {
    requireOutput('AROON', 'outAroonDown', outAroonDown, guardOutLen, Float64Array);
  }
  if (!(outAroonUp instanceof Float64Array && outAroonUp.length >= guardOutLen && outAroonUp.length > 0 && Number.isInteger(outAroonUp.length))) {
    requireOutput('AROON', 'outAroonUp', outAroonUp, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outAroonDown !== inHighF64 && overlaps(outAroonDown, inHighF64)) {
    if (overlapsPartly(outAroonDown, inHighF64)) {
      throw sharedMemory('AROON', 'outAroonDown', 'prices.high');
    }
    inHighBody = outAroonDown;
  }
  if (outAroonDown !== inLowF64 && overlaps(outAroonDown, inLowF64)) {
    if (overlapsPartly(outAroonDown, inLowF64)) {
      throw sharedMemory('AROON', 'outAroonDown', 'prices.low');
    }
    inLowBody = outAroonDown;
  }
  if (outAroonUp !== inHighF64 && overlaps(outAroonUp, inHighF64)) {
    if (overlapsPartly(outAroonUp, inHighF64)) {
      throw sharedMemory('AROON', 'outAroonUp', 'prices.high');
    }
    inHighBody = outAroonUp;
  }
  if (outAroonUp !== inLowF64 && overlaps(outAroonUp, inLowF64)) {
    if (overlapsPartly(outAroonUp, inLowF64)) {
      throw sharedMemory('AROON', 'outAroonUp', 'prices.low');
    }
    inLowBody = outAroonUp;
  }
  if (overlaps(outAroonDown, outAroonUp)) {
    throw sharedMemory('AROON', 'outAroonDown', 'outAroonUp');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = aroonImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outAroonDown, outAroonUp);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AROON', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Aroon reports how recently the highest high and lowest low occurred within a
 * rolling window of length timePeriod, as two 0-100 oscillators. Indicates trend
 * strength and direction. Up near 100 = a very recent new high (strong uptrend);
 * Down near 100 = a very recent new low. Up/Down crossovers signal trend shifts.
 *
 * Formula and more info at
 * [ta-lib.org/functions/aroon](https://ta-lib.org/functions/aroon).
 *
 * `outAroonDown[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link aroonLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AroonOptions}.
 * @returns `begIdx` and the values; see {@link AroonResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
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
 * import { aroon } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outAroonDown, outAroonUp } = aroon({ high, low }, {
 *   timePeriod: 14,
 * });
 * console.log(outAroonDown.length + ' values from bar ' + begIdx + ':');
 * console.log('outAroonDown = [' + outAroonDown[0]?.toFixed(4) + ', ..., ' + outAroonDown[outAroonDown.length - 1]?.toFixed(4) + ']');
 * console.log('outAroonUp = [' + outAroonUp[0]?.toFixed(4) + ', ..., ' + outAroonUp[outAroonUp.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`aroonosc`](https://ta-lib.org/functions/aroonosc)
 * @see [`minmaxindex`](https://ta-lib.org/functions/minmaxindex)
 * @see [`min`](https://ta-lib.org/functions/min)
 * @see [`max`](https://ta-lib.org/functions/max)
 */
export function aroon(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AroonOptions): AroonResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('AROON', 'prices', prices);
  }
  const o = aroonOptionsOf('AROON', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('AROON', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('AROON', 'prices.low', prices.low);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AROON', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outAroonDownArg = o.outAroonDown;
  const outAroonUpArg = o.outAroonUp;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('AROON', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('AROON', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('AROON', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('AROON', startIdx, endIdx);
  }
  const guardLookback = aroonLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AROON', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('AROON', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('AROON', 'prices.low', inLow, guardInLen);
  }
  if (outAroonDownArg !== undefined && !(outAroonDownArg instanceof Float64Array && outAroonDownArg.length >= guardOutLen && outAroonDownArg.length > 0 && Number.isInteger(outAroonDownArg.length))) {
    requireOutput('AROON', 'outAroonDown', outAroonDownArg, guardOutLen, Float64Array);
  }
  if (outAroonUpArg !== undefined && !(outAroonUpArg instanceof Float64Array && outAroonUpArg.length >= guardOutLen && outAroonUpArg.length > 0 && Number.isInteger(outAroonUpArg.length))) {
    requireOutput('AROON', 'outAroonUp', outAroonUpArg, guardOutLen, Float64Array);
  }
  const outAroonDown = outAroonDownArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outAroonDownArg;
  const outAroonUp = outAroonUpArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outAroonUpArg;
  const inHighSlot = Array.isArray(inHigh) ? inputSlot(0, inHigh, endIdx + 1) : null;
  const inHighF64 = inHighSlot === null ? float64(inHigh) : inHighSlot;
  if (inHighSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inHighSlot[i] = inHigh[i];
    }
  }
  const inLowSlot = Array.isArray(inLow) ? inputSlot(1, inLow, endIdx + 1) : null;
  const inLowF64 = inLowSlot === null ? float64(inLow) : inLowSlot;
  if (inLowSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inLowSlot[i] = inLow[i];
    }
  }
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outAroonDownArg !== undefined && inHighF64 === inHigh && outAroonDown !== inHighF64 && overlaps(outAroonDown, inHighF64)) {
    if (overlapsPartly(outAroonDown, inHighF64)) {
      throw sharedMemory('AROON', 'outAroonDown', 'prices.high');
    }
    inHighBody = outAroonDown;
  }
  if (outAroonDownArg !== undefined && inLowF64 === inLow && outAroonDown !== inLowF64 && overlaps(outAroonDown, inLowF64)) {
    if (overlapsPartly(outAroonDown, inLowF64)) {
      throw sharedMemory('AROON', 'outAroonDown', 'prices.low');
    }
    inLowBody = outAroonDown;
  }
  if (outAroonUpArg !== undefined && inHighF64 === inHigh && outAroonUp !== inHighF64 && overlaps(outAroonUp, inHighF64)) {
    if (overlapsPartly(outAroonUp, inHighF64)) {
      throw sharedMemory('AROON', 'outAroonUp', 'prices.high');
    }
    inHighBody = outAroonUp;
  }
  if (outAroonUpArg !== undefined && inLowF64 === inLow && outAroonUp !== inLowF64 && overlaps(outAroonUp, inLowF64)) {
    if (overlapsPartly(outAroonUp, inLowF64)) {
      throw sharedMemory('AROON', 'outAroonUp', 'prices.low');
    }
    inLowBody = outAroonUp;
  }
  if (outAroonDownArg !== undefined && outAroonUpArg !== undefined && overlaps(outAroonDown, outAroonUp)) {
    throw sharedMemory('AROON', 'outAroonDown', 'outAroonUp');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = aroonImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outAroonDown, outAroonUp);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AROON', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outAroonDown: count === outAroonDown.length ? outAroonDown : outAroonDown.subarray(0, count), outAroonUp: count === outAroonUp.length ? outAroonUp : outAroonUp.subarray(0, count) };
}
