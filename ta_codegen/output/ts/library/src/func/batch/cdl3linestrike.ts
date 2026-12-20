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
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  121104 AC     Creation
 *  100426 MF,CC  Remove the outInteger comment, which misstated the values
 *  103126 MF,CC  Nest the cheap, selective pre-check conjuncts in an outer if
 *  110526 MF,CC  Carry the ranges of the previous bars instead of recomputing them
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { CandleSettingType, Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { cdl3linestrikeLookbackPositional, cdl3linestrikeOptionsOf } from '../shared/cdl3linestrike.ts';
import type { Cdl3linestrikeOptions, Cdl3linestrikeResult, cdl3linestrikeLookback } from '../shared/cdl3linestrike.ts';

/** @internal */
export function cdl3linestrikeImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): RetCode {
  const NearPeriodTotal = new Float64Array(4);
  let NearPeriodTotalRange2 = 0;
  let NearPeriodTotalTrailRange2 = 0;
  let NearPeriodTotalRange3 = 0;
  let NearPeriodTotalTrailRange3 = 0;
  let i = 0;
  let outIdx = 0;
  let NearTrailingIdx = 0;
  let lookbackTotal = 0;
  const Near_rangeType: number = core.candleSettings[CandleSettingType.NEAR].rangeType;
  const Near_avgPeriod = core.candleSettings[CandleSettingType.NEAR].avgPeriod;
  const Near_factor = core.candleSettings[CandleSettingType.NEAR].factor;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = cdl3linestrikeLookbackPositional(core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Do the calculation using tight loops. */
  /* Add-up the initial period, except for the last value. */
  NearPeriodTotal[3] = 0;
  NearPeriodTotal[2] = 0;
  NearTrailingIdx = startIdx - Near_avgPeriod;
  i = NearTrailingIdx;
  while (i < startIdx) {
    NearPeriodTotal[3] = NearPeriodTotal[3] + ((Near_rangeType === 0) ? (Math.abs(inClose[i - 3] - inOpen[i - 3])) : ((Near_rangeType === 1) ? (inHigh[i - 3] - inLow[i - 3]) : ((Near_rangeType === 2) ? ((inHigh[i - 3] - (((inClose[i - 3]) >= (inOpen[i - 3])) ? (inClose[i - 3]) : (inOpen[i - 3]))) + ((((inClose[i - 3]) >= (inOpen[i - 3])) ? (inOpen[i - 3]) : (inClose[i - 3])) - inLow[i - 3])) : 0.0)));
    NearPeriodTotal[2] = NearPeriodTotal[2] + ((Near_rangeType === 0) ? (Math.abs(inClose[i - 2] - inOpen[i - 2])) : ((Near_rangeType === 1) ? (inHigh[i - 2] - inLow[i - 2]) : ((Near_rangeType === 2) ? ((inHigh[i - 2] - (((inClose[i - 2]) >= (inOpen[i - 2])) ? (inClose[i - 2]) : (inOpen[i - 2]))) + ((((inClose[i - 2]) >= (inOpen[i - 2])) ? (inOpen[i - 2]) : (inClose[i - 2])) - inLow[i - 2])) : 0.0)));
    i += 1;
  }
  i = startIdx;
  /* Proceed with the calculation for the requested range.
   * Must have:
   * - three white soldiers (three black crows): three white (black) candlesticks with consecutively higher (lower) closes,
   * each opening within or near the previous real body
   * - fourth candle: black (white) candle that opens above (below) prior candle's close and closes below (above)
   * the first candle's open
   * The meaning of "near" is specified with TA_SetCandleSettings
   */
  outIdx = 0;
  NearPeriodTotalRange3 = ((Near_rangeType === 0) ? (Math.abs(inClose[i - 3] - inOpen[i - 3])) : ((Near_rangeType === 1) ? (inHigh[i - 3] - inLow[i - 3]) : ((Near_rangeType === 2) ? ((inHigh[i - 3] - (((inClose[i - 3]) >= (inOpen[i - 3])) ? (inClose[i - 3]) : (inOpen[i - 3]))) + ((((inClose[i - 3]) >= (inOpen[i - 3])) ? (inOpen[i - 3]) : (inClose[i - 3])) - inLow[i - 3])) : 0.0)));
  NearPeriodTotalTrailRange3 = ((Near_rangeType === 0) ? (Math.abs(inClose[NearTrailingIdx - 3] - inOpen[NearTrailingIdx - 3])) : ((Near_rangeType === 1) ? (inHigh[NearTrailingIdx - 3] - inLow[NearTrailingIdx - 3]) : ((Near_rangeType === 2) ? ((inHigh[NearTrailingIdx - 3] - (((inClose[NearTrailingIdx - 3]) >= (inOpen[NearTrailingIdx - 3])) ? (inClose[NearTrailingIdx - 3]) : (inOpen[NearTrailingIdx - 3]))) + ((((inClose[NearTrailingIdx - 3]) >= (inOpen[NearTrailingIdx - 3])) ? (inOpen[NearTrailingIdx - 3]) : (inClose[NearTrailingIdx - 3])) - inLow[NearTrailingIdx - 3])) : 0.0)));
  do {
    if (((inClose[i - 3] >= inOpen[i - 3]) ? 1 : -1) === ((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) && /* three with same color */
        ((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) &&
        ((inClose[i] >= inOpen[i]) ? 1 : -1) === (-((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) | 0) && /* 4th opposite color */
        inOpen[i - 2] >= (inOpen[i - 3] < inClose[i - 3] ? inOpen[i - 3] : inClose[i - 3]) - ((Near_factor * (((Near_avgPeriod !== 0) ? (NearPeriodTotal[3] / Near_avgPeriod) : ((Near_rangeType === 0) ? (Math.abs(inClose[i - 3] - inOpen[i - 3])) : ((Near_rangeType === 1) ? (inHigh[i - 3] - inLow[i - 3]) : ((Near_rangeType === 2) ? ((inHigh[i - 3] - (((inClose[i - 3]) >= (inOpen[i - 3])) ? (inClose[i - 3]) : (inOpen[i - 3]))) + ((((inClose[i - 3]) >= (inOpen[i - 3])) ? (inOpen[i - 3]) : (inClose[i - 3])) - inLow[i - 3])) : 0.0)))) / ((Near_rangeType === 2) ? 2.0 : 1.0)))) && /* 2nd opens within/near 1st rb */
        inOpen[i - 2] <= (inOpen[i - 3] > inClose[i - 3] ? inOpen[i - 3] : inClose[i - 3]) + ((Near_factor * (((Near_avgPeriod !== 0) ? (NearPeriodTotal[3] / Near_avgPeriod) : ((Near_rangeType === 0) ? (Math.abs(inClose[i - 3] - inOpen[i - 3])) : ((Near_rangeType === 1) ? (inHigh[i - 3] - inLow[i - 3]) : ((Near_rangeType === 2) ? ((inHigh[i - 3] - (((inClose[i - 3]) >= (inOpen[i - 3])) ? (inClose[i - 3]) : (inOpen[i - 3]))) + ((((inClose[i - 3]) >= (inOpen[i - 3])) ? (inOpen[i - 3]) : (inClose[i - 3])) - inLow[i - 3])) : 0.0)))) / ((Near_rangeType === 2) ? 2.0 : 1.0)))) &&
        inOpen[i - 1] >= (inOpen[i - 2] < inClose[i - 2] ? inOpen[i - 2] : inClose[i - 2]) - ((Near_factor * (((Near_avgPeriod !== 0) ? (NearPeriodTotal[2] / Near_avgPeriod) : ((Near_rangeType === 0) ? (Math.abs(inClose[i - 2] - inOpen[i - 2])) : ((Near_rangeType === 1) ? (inHigh[i - 2] - inLow[i - 2]) : ((Near_rangeType === 2) ? ((inHigh[i - 2] - (((inClose[i - 2]) >= (inOpen[i - 2])) ? (inClose[i - 2]) : (inOpen[i - 2]))) + ((((inClose[i - 2]) >= (inOpen[i - 2])) ? (inOpen[i - 2]) : (inClose[i - 2])) - inLow[i - 2])) : 0.0)))) / ((Near_rangeType === 2) ? 2.0 : 1.0)))) && /* 3rd opens within/near 2nd rb */
        inOpen[i - 1] <= (inOpen[i - 2] > inClose[i - 2] ? inOpen[i - 2] : inClose[i - 2]) + ((Near_factor * (((Near_avgPeriod !== 0) ? (NearPeriodTotal[2] / Near_avgPeriod) : ((Near_rangeType === 0) ? (Math.abs(inClose[i - 2] - inOpen[i - 2])) : ((Near_rangeType === 1) ? (inHigh[i - 2] - inLow[i - 2]) : ((Near_rangeType === 2) ? ((inHigh[i - 2] - (((inClose[i - 2]) >= (inOpen[i - 2])) ? (inClose[i - 2]) : (inOpen[i - 2]))) + ((((inClose[i - 2]) >= (inOpen[i - 2])) ? (inOpen[i - 2]) : (inClose[i - 2])) - inLow[i - 2])) : 0.0)))) / ((Near_rangeType === 2) ? 2.0 : 1.0)))) &&
        (((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === 1 &&  /* if three white */
          inClose[i - 1] > inClose[i - 2] &&
          inClose[i - 2] > inClose[i - 3] &&                    /* consecutive higher closes */
          inOpen[i] > inClose[i - 1] &&                         /* 4th opens above prior close */
          inClose[i] < inOpen[i - 3] ||                         /* 4th closes below 1st open */
         ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === -1 && /* if three black */
          inClose[i - 1] < inClose[i - 2] &&
          inClose[i - 2] < inClose[i - 3] &&                    /* consecutive lower closes */
          inOpen[i] < inClose[i - 1] &&                         /* 4th opens below prior close */
          inClose[i] > inOpen[i - 3]))                          /* 4th closes above 1st open */
    {
      outInteger[outIdx++] = ((((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) * 100) | 0);
    } else {
      outInteger[outIdx++] = 0;
    }
    /* add the current range and subtract the first range: this is done after the pattern recognition
     * when avgPeriod is not 0, that means "compare with the previous candles" (it excludes the current candle)
     */
    NearPeriodTotalRange2 = ((Near_rangeType === 0) ? (Math.abs(inClose[i - 2] - inOpen[i - 2])) : ((Near_rangeType === 1) ? (inHigh[i - 2] - inLow[i - 2]) : ((Near_rangeType === 2) ? ((inHigh[i - 2] - (((inClose[i - 2]) >= (inOpen[i - 2])) ? (inClose[i - 2]) : (inOpen[i - 2]))) + ((((inClose[i - 2]) >= (inOpen[i - 2])) ? (inOpen[i - 2]) : (inClose[i - 2])) - inLow[i - 2])) : 0.0)));
    NearPeriodTotalTrailRange2 = ((Near_rangeType === 0) ? (Math.abs(inClose[NearTrailingIdx - 2] - inOpen[NearTrailingIdx - 2])) : ((Near_rangeType === 1) ? (inHigh[NearTrailingIdx - 2] - inLow[NearTrailingIdx - 2]) : ((Near_rangeType === 2) ? ((inHigh[NearTrailingIdx - 2] - (((inClose[NearTrailingIdx - 2]) >= (inOpen[NearTrailingIdx - 2])) ? (inClose[NearTrailingIdx - 2]) : (inOpen[NearTrailingIdx - 2]))) + ((((inClose[NearTrailingIdx - 2]) >= (inOpen[NearTrailingIdx - 2])) ? (inOpen[NearTrailingIdx - 2]) : (inClose[NearTrailingIdx - 2])) - inLow[NearTrailingIdx - 2])) : 0.0)));
    NearPeriodTotal[3] = NearPeriodTotal[3] + (NearPeriodTotalRange3 - NearPeriodTotalTrailRange3);
    NearPeriodTotal[2] = NearPeriodTotal[2] + (NearPeriodTotalRange2 - NearPeriodTotalTrailRange2);
    NearPeriodTotalRange3 = NearPeriodTotalRange2;
    NearPeriodTotalTrailRange3 = NearPeriodTotalTrailRange2;
    i += 1;
    NearTrailingIdx += 1;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function cdl3linestrikePositional(
  startIdx: number,
  endIdx: number,
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CDL3LINESTRIKE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CDL3LINESTRIKE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CDL3LINESTRIKE', startIdx, endIdx);
  }
  const guardStart = clampedStart('CDL3LINESTRIKE', startIdx, cdl3linestrikeLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('CDL3LINESTRIKE', 'prices.open', inOpen, guardInLen);
  }
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CDL3LINESTRIKE', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CDL3LINESTRIKE', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CDL3LINESTRIKE', 'prices.close', inClose, guardInLen);
  }
  if (!(outInteger instanceof Int32Array && outInteger.length >= guardOutLen && outInteger.length > 0 && Number.isInteger(outInteger.length))) {
    requireOutput('CDL3LINESTRIKE', 'outInteger', outInteger, guardOutLen, Int32Array);
  }
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDL3LINESTRIKE', 'outInteger', 'prices.open');
  }
  if (overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDL3LINESTRIKE', 'outInteger', 'prices.high');
  }
  if (overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDL3LINESTRIKE', 'outInteger', 'prices.low');
  }
  if (overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDL3LINESTRIKE', 'outInteger', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cdl3linestrikeImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outInteger);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CDL3LINESTRIKE', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * A four-candle pattern: three same-color candles with consecutively higher (or
 * lower) closes, each opening within or near the prior real body, then a fourth
 * opposite-color candle that opens beyond the third close and closes past the
 * first candle's open. TA-Lib emits a signed continuation-style signal keyed to
 * the color of the first three candles, traditionally read as significant only
 * inside a trend matching those three candles.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cdl3linestrike](https://ta-lib.org/functions/cdl3linestrike).
 *
 * **Notes**
 * - Does not verify the surrounding trend the pattern classically assumes for
 *   significance.
 * - TA-Lib's sign follows the classic continuation reading. Thomas Bulkowski's
 *   statistical study of the pattern (*Encyclopedia of Candlestick Charts*) found
 *   the opposite in practice — it acted as a reversal far more often than a
 *   continuation — so traders who follow his research read this pattern's signal
 *   in the opposite direction from what its sign here suggests.
 * - Rare in Bulkowski's tests: he ranks the bullish form 95th and the bearish 94th
 *   of 103 patterns by how often they occur
 *   ([bullish](https://thepatternsite.com/ThreeLineStrikeBull.html),
 *   [bearish](https://thepatternsite.com/ThreeLineStrikeBear.html)). It fires more
 *   often in crypto: 67 times in [about 16,000 daily
 *   bars](https://ta-lib.org/api/candlestick-outputs/#how-often-patterns-fire).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link cdl3linestrikeLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `open`: Open price of
 *   each bar. `high`: High price of each bar. `low`: Low price of each bar. `close`:
 *   Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link Cdl3linestrikeOptions}.
 * @returns `begIdx` and the values; see {@link Cdl3linestrikeResult}. Each output
 *   is a view of its buffer, the caller's or a new one.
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
 * import { cdl3linestrike } from 'ta-lib';
 *
 * const open = new Float64Array(252); // your data, oldest first
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = cdl3linestrike({ open, high, low, close });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0] + ', ..., ' + values[values.length - 1] + ']');
 * ```
 * @see [`cdl3whitesoldiers`](https://ta-lib.org/functions/cdl3whitesoldiers)
 * @see [`cdl3blackcrows`](https://ta-lib.org/functions/cdl3blackcrows)
 */
export function cdl3linestrike(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: Cdl3linestrikeOptions): Cdl3linestrikeResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('CDL3LINESTRIKE', 'prices', prices);
  }
  const o = cdl3linestrikeOptionsOf('CDL3LINESTRIKE', options);
  if (o.endIdx === undefined) {
    if (prices.open == null || typeof prices.open !== 'object' || !(prices.open.length >= 1) || !Number.isInteger(prices.open.length)) {
      requireSeries('CDL3LINESTRIKE', 'prices.open', prices.open);
    }
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('CDL3LINESTRIKE', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('CDL3LINESTRIKE', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('CDL3LINESTRIKE', 'prices.close', prices.close);
    }
  }
  const core = coreOf('CDL3LINESTRIKE', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.open.length - 1 : o.endIdx;
  const inOpen = prices.open;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outIntegerArg = o.outInteger;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CDL3LINESTRIKE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CDL3LINESTRIKE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CDL3LINESTRIKE', startIdx, endIdx);
  }
  const guardStart = clampedStart('CDL3LINESTRIKE', startIdx, cdl3linestrikeLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('CDL3LINESTRIKE', 'prices.open', inOpen, guardInLen);
  }
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CDL3LINESTRIKE', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CDL3LINESTRIKE', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CDL3LINESTRIKE', 'prices.close', inClose, guardInLen);
  }
  if (outIntegerArg !== undefined && !(outIntegerArg instanceof Int32Array && outIntegerArg.length >= guardOutLen && outIntegerArg.length > 0 && Number.isInteger(outIntegerArg.length))) {
    requireOutput('CDL3LINESTRIKE', 'outInteger', outIntegerArg, guardOutLen, Int32Array);
  }
  const outInteger = outIntegerArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outIntegerArg;
  const inOpenSlot = Array.isArray(inOpen) ? inputSlot(0, inOpen, endIdx + 1) : null;
  const inOpenF64 = inOpenSlot === null ? float64(inOpen) : inOpenSlot;
  if (inOpenSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inOpenSlot[i] = inOpen[i];
    }
  }
  const inHighSlot = Array.isArray(inHigh) ? inputSlot(1, inHigh, endIdx + 1) : null;
  const inHighF64 = inHighSlot === null ? float64(inHigh) : inHighSlot;
  if (inHighSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inHighSlot[i] = inHigh[i];
    }
  }
  const inLowSlot = Array.isArray(inLow) ? inputSlot(2, inLow, endIdx + 1) : null;
  const inLowF64 = inLowSlot === null ? float64(inLow) : inLowSlot;
  if (inLowSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inLowSlot[i] = inLow[i];
    }
  }
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(3, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  if (outIntegerArg !== undefined && inOpenF64 === inOpen && overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDL3LINESTRIKE', 'outInteger', 'prices.open');
  }
  if (outIntegerArg !== undefined && inHighF64 === inHigh && overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDL3LINESTRIKE', 'outInteger', 'prices.high');
  }
  if (outIntegerArg !== undefined && inLowF64 === inLow && overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDL3LINESTRIKE', 'outInteger', 'prices.low');
  }
  if (outIntegerArg !== undefined && inCloseF64 === inClose && overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDL3LINESTRIKE', 'outInteger', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cdl3linestrikeImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outInteger);
  returnInput(0, inOpenSlot);
  returnInput(1, inHighSlot);
  returnInput(2, inLowSlot);
  returnInput(3, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CDL3LINESTRIKE', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outInteger.length ? outInteger : outInteger.subarray(0, count) };
}
