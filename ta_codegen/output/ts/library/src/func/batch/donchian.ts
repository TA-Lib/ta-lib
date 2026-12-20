// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *  MF       Mario Fortier
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090526 KL     First version (issue #342).
 *  090326 MF     Drop optInLag; the window ends at the current bar.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, donchianLookbackPositional, donchianOptionsOf } from '../shared/donchian.ts';
import type { DonchianOptions, DonchianResult, donchianLookback } from '../shared/donchian.ts';

/** @internal */
export function donchianImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): RetCode {
  let lowest = 0;
  let highest = 0;
  let tmpLow = 0;
  let tmpHigh = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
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
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outRealUpperBand === outRealMiddleBand) || (outRealUpperBand === outRealLowerBand) || (outRealMiddleBand === outRealLowerBand)) {
    return RetCode.BAD_PARAM;
  }
  /* Donchian Channels over the optInTimePeriod bars ending at the current
   * bar:
   *
   *    Upper  = Highest High of the window
   *    Lower  = Lowest  Low  of the window
   *    Middle = (Upper + Lower) / 2
   *
   * The window includes the current bar, matching every other library and
   * charting platform. A breakout rule compares the current bar against the
   * PREVIOUS bar's band, which is where the one-bar offset belongs.
   *
   * Upper/Middle/Lower are bit-identical to MAX(high,N)/MIDPRICE(N)/MIN(low,N).
   */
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
   * output to be the same buffer: every position written (outIdx) sits
   * at or below trailingIdx, the oldest position any later bar reads.
   *
   * The highest high and lowest low of the window are cached with their
   * indices; the window is rescanned only when a cached extremum drops
   * out of it (same approach as MIN/MAX/WILLR and MIDPRICE).
   */
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - nbInitialElementNeeded;
  highestIdx = -1;
  highest = 0.0;
  lowestIdx = -1;
  lowest = 0.0;
  while (today <= endIdx) {
    tmpHigh = inHigh[today];
    tmpLow = inLow[today];
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      highest = inHigh[highestIdx];
      i = highestIdx;
      while (++i <= today) {
        tmpHigh = inHigh[i];
        if (tmpHigh > highest) {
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
      lowest = inLow[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmpLow = inLow[i];
        if (tmpLow < lowest) {
          lowestIdx = i;
          lowest = tmpLow;
        }
      }
    } else if (tmpLow <= lowest) {
      lowestIdx = today;
      lowest = tmpLow;
    }
    outRealUpperBand[outIdx] = highest;
    outRealLowerBand[outIdx] = lowest;
    outRealMiddleBand[outIdx] = (highest + lowest) / 2.0;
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
export function donchianPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DONCHIAN', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DONCHIAN', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DONCHIAN', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DONCHIAN', startIdx, endIdx);
  }
  const guardLookback = donchianLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DONCHIAN', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('DONCHIAN', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('DONCHIAN', 'prices.low', inLow, guardInLen);
  }
  if (!(outRealUpperBand instanceof Float64Array && outRealUpperBand.length >= guardOutLen && outRealUpperBand.length > 0 && Number.isInteger(outRealUpperBand.length))) {
    requireOutput('DONCHIAN', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  }
  if (!(outRealMiddleBand instanceof Float64Array && outRealMiddleBand.length >= guardOutLen && outRealMiddleBand.length > 0 && Number.isInteger(outRealMiddleBand.length))) {
    requireOutput('DONCHIAN', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  }
  if (!(outRealLowerBand instanceof Float64Array && outRealLowerBand.length >= guardOutLen && outRealLowerBand.length > 0 && Number.isInteger(outRealLowerBand.length))) {
    requireOutput('DONCHIAN', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outRealUpperBand !== inHighF64 && overlaps(outRealUpperBand, inHighF64)) {
    if (overlapsPartly(outRealUpperBand, inHighF64)) {
      throw sharedMemory('DONCHIAN', 'outUpperBand', 'prices.high');
    }
    inHighBody = outRealUpperBand;
  }
  if (outRealUpperBand !== inLowF64 && overlaps(outRealUpperBand, inLowF64)) {
    if (overlapsPartly(outRealUpperBand, inLowF64)) {
      throw sharedMemory('DONCHIAN', 'outUpperBand', 'prices.low');
    }
    inLowBody = outRealUpperBand;
  }
  if (outRealMiddleBand !== inHighF64 && overlaps(outRealMiddleBand, inHighF64)) {
    if (overlapsPartly(outRealMiddleBand, inHighF64)) {
      throw sharedMemory('DONCHIAN', 'outMiddleBand', 'prices.high');
    }
    inHighBody = outRealMiddleBand;
  }
  if (outRealMiddleBand !== inLowF64 && overlaps(outRealMiddleBand, inLowF64)) {
    if (overlapsPartly(outRealMiddleBand, inLowF64)) {
      throw sharedMemory('DONCHIAN', 'outMiddleBand', 'prices.low');
    }
    inLowBody = outRealMiddleBand;
  }
  if (outRealLowerBand !== inHighF64 && overlaps(outRealLowerBand, inHighF64)) {
    if (overlapsPartly(outRealLowerBand, inHighF64)) {
      throw sharedMemory('DONCHIAN', 'outLowerBand', 'prices.high');
    }
    inHighBody = outRealLowerBand;
  }
  if (outRealLowerBand !== inLowF64 && overlaps(outRealLowerBand, inLowF64)) {
    if (overlapsPartly(outRealLowerBand, inLowF64)) {
      throw sharedMemory('DONCHIAN', 'outLowerBand', 'prices.low');
    }
    inLowBody = outRealLowerBand;
  }
  if (overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('DONCHIAN', 'outUpperBand', 'outMiddleBand');
  }
  if (overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('DONCHIAN', 'outUpperBand', 'outLowerBand');
  }
  if (overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('DONCHIAN', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = donchianImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DONCHIAN', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Donchian Channels: three overlap lines built from rolling price extrema. The
 * upper band is the highest high and the lower band the lowest low over the
 * period; the middle line is their midpoint. Richard Donchian's original four-week
 * rule — generally credited as the first published systematic trend-following
 * system — buys a break above the high of the preceding weeks and sells a break
 * below their low.
 *
 * Formula and more info at
 * [ta-lib.org/functions/donchian](https://ta-lib.org/functions/donchian).
 *
 * **Notes**
 * - The window includes the current bar, matching TradingView
 *   (`ta.highest`/`ta.lowest`), NinjaTrader, ta4j, pandas-ta and every other
 *   library that ships Donchian Channels.
 * - A breakout rule compares the current bar against the **previous** bar's band —
 *   `High[t] > Upper[t-1]` — which is where the one-bar offset belongs. Reading
 *   `Upper[t]` against `High[t]` can never signal, because `High[t]` is inside the
 *   window that produced it.
 * - Upper, Middle and Lower are bit-identical to `MAX(high, N)`, `MIDPRICE(N)` and
 *   `MIN(low, N)`. DONCHIAN computes all three in one pass under the name users
 *   look for.
 * - The middle line is the channel midpoint, not a moving average of price.
 * - No smoothing or recursion is involved, so there is no unstable period: outputs
 *   are exact from the first bar.
 *
 * `outUpperBand[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link donchianLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link DonchianOptions}.
 * @returns `begIdx` and the values; see {@link DonchianResult}. Each output is a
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
 * import { donchian } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = donchian({ high, low }, { timePeriod: 20 });
 * console.log(outUpperBand.length + ' values from bar ' + begIdx + ':');
 * console.log('outUpperBand = [' + outUpperBand[0]?.toFixed(4) + ', ..., ' + outUpperBand[outUpperBand.length - 1]?.toFixed(4) + ']');
 * console.log('outMiddleBand = [' + outMiddleBand[0]?.toFixed(4) + ', ..., ' + outMiddleBand[outMiddleBand.length - 1]?.toFixed(4) + ']');
 * console.log('outLowerBand = [' + outLowerBand[0]?.toFixed(4) + ', ..., ' + outLowerBand[outLowerBand.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`min`](https://ta-lib.org/functions/min)
 * @see [`midprice`](https://ta-lib.org/functions/midprice)
 * @see [`kc`](https://ta-lib.org/functions/kc)
 */
export function donchian(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: DonchianOptions): DonchianResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('DONCHIAN', 'prices', prices);
  }
  const o = donchianOptionsOf('DONCHIAN', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('DONCHIAN', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('DONCHIAN', 'prices.low', prices.low);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DONCHIAN', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outRealUpperBandArg = o.outUpperBand;
  const outRealMiddleBandArg = o.outMiddleBand;
  const outRealLowerBandArg = o.outLowerBand;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DONCHIAN', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DONCHIAN', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DONCHIAN', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DONCHIAN', startIdx, endIdx);
  }
  const guardLookback = donchianLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DONCHIAN', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('DONCHIAN', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('DONCHIAN', 'prices.low', inLow, guardInLen);
  }
  if (outRealUpperBandArg !== undefined && !(outRealUpperBandArg instanceof Float64Array && outRealUpperBandArg.length >= guardOutLen && outRealUpperBandArg.length > 0 && Number.isInteger(outRealUpperBandArg.length))) {
    requireOutput('DONCHIAN', 'outUpperBand', outRealUpperBandArg, guardOutLen, Float64Array);
  }
  if (outRealMiddleBandArg !== undefined && !(outRealMiddleBandArg instanceof Float64Array && outRealMiddleBandArg.length >= guardOutLen && outRealMiddleBandArg.length > 0 && Number.isInteger(outRealMiddleBandArg.length))) {
    requireOutput('DONCHIAN', 'outMiddleBand', outRealMiddleBandArg, guardOutLen, Float64Array);
  }
  if (outRealLowerBandArg !== undefined && !(outRealLowerBandArg instanceof Float64Array && outRealLowerBandArg.length >= guardOutLen && outRealLowerBandArg.length > 0 && Number.isInteger(outRealLowerBandArg.length))) {
    requireOutput('DONCHIAN', 'outLowerBand', outRealLowerBandArg, guardOutLen, Float64Array);
  }
  const outRealUpperBand = outRealUpperBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealUpperBandArg;
  const outRealMiddleBand = outRealMiddleBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealMiddleBandArg;
  const outRealLowerBand = outRealLowerBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealLowerBandArg;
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
  if (outRealUpperBandArg !== undefined && inHighF64 === inHigh && outRealUpperBand !== inHighF64 && overlaps(outRealUpperBand, inHighF64)) {
    if (overlapsPartly(outRealUpperBand, inHighF64)) {
      throw sharedMemory('DONCHIAN', 'outUpperBand', 'prices.high');
    }
    inHighBody = outRealUpperBand;
  }
  if (outRealUpperBandArg !== undefined && inLowF64 === inLow && outRealUpperBand !== inLowF64 && overlaps(outRealUpperBand, inLowF64)) {
    if (overlapsPartly(outRealUpperBand, inLowF64)) {
      throw sharedMemory('DONCHIAN', 'outUpperBand', 'prices.low');
    }
    inLowBody = outRealUpperBand;
  }
  if (outRealMiddleBandArg !== undefined && inHighF64 === inHigh && outRealMiddleBand !== inHighF64 && overlaps(outRealMiddleBand, inHighF64)) {
    if (overlapsPartly(outRealMiddleBand, inHighF64)) {
      throw sharedMemory('DONCHIAN', 'outMiddleBand', 'prices.high');
    }
    inHighBody = outRealMiddleBand;
  }
  if (outRealMiddleBandArg !== undefined && inLowF64 === inLow && outRealMiddleBand !== inLowF64 && overlaps(outRealMiddleBand, inLowF64)) {
    if (overlapsPartly(outRealMiddleBand, inLowF64)) {
      throw sharedMemory('DONCHIAN', 'outMiddleBand', 'prices.low');
    }
    inLowBody = outRealMiddleBand;
  }
  if (outRealLowerBandArg !== undefined && inHighF64 === inHigh && outRealLowerBand !== inHighF64 && overlaps(outRealLowerBand, inHighF64)) {
    if (overlapsPartly(outRealLowerBand, inHighF64)) {
      throw sharedMemory('DONCHIAN', 'outLowerBand', 'prices.high');
    }
    inHighBody = outRealLowerBand;
  }
  if (outRealLowerBandArg !== undefined && inLowF64 === inLow && outRealLowerBand !== inLowF64 && overlaps(outRealLowerBand, inLowF64)) {
    if (overlapsPartly(outRealLowerBand, inLowF64)) {
      throw sharedMemory('DONCHIAN', 'outLowerBand', 'prices.low');
    }
    inLowBody = outRealLowerBand;
  }
  if (outRealUpperBandArg !== undefined && outRealMiddleBandArg !== undefined && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('DONCHIAN', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('DONCHIAN', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('DONCHIAN', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = donchianImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DONCHIAN', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outUpperBand: count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, count), outMiddleBand: count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, count), outLowerBand: count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, count) };
}
