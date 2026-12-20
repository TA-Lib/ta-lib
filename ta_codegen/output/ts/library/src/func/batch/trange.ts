// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, overlapsPartly, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { trangeLookbackPositional, trangeOptionsOf } from '../shared/trange.ts';
import type { TrangeOptions, TrangeResult, trangeLookback } from '../shared/trange.ts';

/** @internal */
export function trangeImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let today = 0;
  let outIdx = 0;
  let val2 = 0;
  let val3 = 0;
  let greatest = 0;
  let tempCY = 0;
  let tempLT = 0;
  let tempHT = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  /* True Range is the greatest of the following:
   *
   *  val1 = distance from today's high to today's low.
   *  val2 = distance from yesterday's close to today's high.
   *  val3 = distance from yesterday's close to today's low.
   *
   * Some books and software makes the first TR value to be
   * the (high - low) of the first bar. This function instead
   * ignore the first price bar, and only output starting at the
   * second price bar are valid. This is done for avoiding
   * inconsistency.
   */
  /* Move up the start index if there is not
   * enough initial data.
   * Always one price bar gets consumed.
   */
  if (startIdx < 1) {
    startIdx = 1;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outIdx = 0;
  today = startIdx;
  while (today <= endIdx) {
    /* Find the greatest of the 3 values. */
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    outReal[outIdx++] = greatest;
    today += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function trangePositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('TRANGE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('TRANGE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('TRANGE', startIdx, endIdx);
  }
  const guardStart = clampedStart('TRANGE', startIdx, trangeLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('TRANGE', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('TRANGE', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('TRANGE', 'prices.close', inClose, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('TRANGE', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('TRANGE', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('TRANGE', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('TRANGE', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = trangeImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('TRANGE', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * True Range: the greatest of today's high-low span and the two gaps between
 * yesterday's close and today's high/low. Base volatility measure used to build
 * ATR/NATR. Larger values mean wider or gappier bars (higher volatility).
 *
 * Formula and more info at
 * [ta-lib.org/functions/trange](https://ta-lib.org/functions/trange).
 *
 * **Notes**
 * - The first bar produces no value because it has no prior close; unlike some
 *   definitions, it does not fall back to the high-low range for that bar.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link trangeLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link TrangeOptions}.
 * @returns `begIdx` and the values; see {@link TrangeResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an input too short for the
 *   range, a buffer that is empty, too short or of the wrong type or a buffer
 *   sharing memory with a `Float64Array` input it is not. Checked before anything is
 *   written.
 *
 * @example
 * ```ts
 * import { trange } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = trange({ high, low, close });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`natr`](https://ta-lib.org/functions/natr)
 */
export function trange(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: TrangeOptions): TrangeResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('TRANGE', 'prices', prices);
  }
  const o = trangeOptionsOf('TRANGE', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('TRANGE', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('TRANGE', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('TRANGE', 'prices.close', prices.close);
    }
  }
  const core = coreOf('TRANGE', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('TRANGE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('TRANGE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('TRANGE', startIdx, endIdx);
  }
  const guardStart = clampedStart('TRANGE', startIdx, trangeLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('TRANGE', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('TRANGE', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('TRANGE', 'prices.close', inClose, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('TRANGE', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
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
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(2, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('TRANGE', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('TRANGE', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('TRANGE', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = trangeImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('TRANGE', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
