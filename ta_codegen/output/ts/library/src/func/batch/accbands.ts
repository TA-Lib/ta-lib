// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  RM       Robert Meier
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120307 RM     Initial Version
 *  120907 MF     Handling of a few limit cases
 *  071226 MF,CC  Fused single-loop rewrite: maintain the three band running
 *                sums (close for the middle band; the pointwise High/Low map for
 *                the upper/lower bands) over one shared trailing window, instead
 *                of two scratch buffers + three sma() calls. Enables streaming
 *                and is bit-identical to the prior three-SMA form (verified vs
 *                v0.6.4).
 *  082326 MF,CC  Fix #253. Scale the High+Low cancellation test to its own
 *                operands instead of the fixed TA_IS_ZERO band, which widened
 *                the bands of any instrument quoted small enough to fall
 *                under it.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  122026 MF,CC  TA_SMA's periodic re-sum, in batch and stream (#690).
 *  122426 MF,CC  Fix #762. A window of one price has all three bands on it.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { smaLookbackPositional } from '../shared/sma.ts';
import { PARAM_RANGES, accbandsLookbackPositional, accbandsOptionsOf } from '../shared/accbands.ts';
import type { AccbandsOptions, AccbandsResult, accbandsLookback } from '../shared/accbands.ts';

/** @internal */
export function accbandsImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): RetCode {
  let periodTotalUpper = 0;
  let periodTotalMiddle = 0;
  let periodTotalLower = 0;
  let tempUpper = 0;
  let tempLower = 0;
  let trailingUpper = 0;
  let trailingMiddle = 0;
  let trailingLower = 0;
  let tempReal = 0;
  let flatTotal = 0;
  let u0 = 0;
  let u1 = 0;
  let u2 = 0;
  let u3 = 0;
  let m0 = 0;
  let m1 = 0;
  let m2 = 0;
  let m3 = 0;
  let l0 = 0;
  let l1 = 0;
  let l2 = 0;
  let l3 = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let runEndIdx = 0;
  let blockEndIdx = 0;
  let resumInterval = 0;
  let nbFlat = 0;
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
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = smaLookbackPositional(optInTimePeriod, core);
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
  /* Each band is a simple moving average maintained as a running sum over a
   * shared trailing window (all three share optInTimePeriod, so one trailing
   * index walks all three windows in lockstep):
   *    middle = SMA( close )
   *    upper  = SMA( high * (1 + 4*(high-low)/(high+low)) )
   *    lower  = SMA( low  * (1 - 4*(high-low)/(high+low)) )
   * When high+low is zero the upper/lower map degenerates to high/low.
   * Each accumulator keeps sma.c's running-sum order and its periodic
   * re-sum, so a band is TA_SMA over its mapped series bit for bit. The
   * High/Low map is a pure function recomputed from the raw bar. The leaving
   * values start at 0.0, so the first step is the exact add that ends sma.c's
   * seed.
   */
  periodTotalUpper = 0.0;
  periodTotalMiddle = 0.0;
  periodTotalLower = 0.0;
  trailingIdx = startIdx - lookbackTotal;
  /* Warm up the running sums with the initial period,
   * except for the last value.
   */
  i = trailingIdx;
  while (i < startIdx) {
    /* The band factor 4*(H-L)/(H+L) is a ratio of two prices, so it is
     * scale-free -- but H+L is a sum that CANCELS when the two prices have
     * opposite signs, and the factor then blows up on what is left of the
     * operands' last bits. Test the sum against ITS OWN operands, not against
     * a fixed band: an absolute threshold answers "cancelled" for every bar
     * of an instrument quoted small enough to fall under it, and widened
     * every band it touched (issue #253). Same test on all three sites, so
     * the bar that enters a running sum is the one that later leaves it.
     */
    tempReal = inHigh[i] + inLow[i];
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[i]) + Math.abs(inLow[i])))) {
      tempReal = 4 * (inHigh[i] - inLow[i]) / tempReal;
      periodTotalUpper += inHigh[i] * (1 + tempReal);
      periodTotalLower += inLow[i] * (1 - tempReal);
    } else {
      periodTotalUpper += inHigh[i];
      periodTotalLower += inLow[i];
    }
    periodTotalMiddle += inClose[i];
    i = i + 1;
  }
  /* Proceed with the calculation for the requested range.
   * Note that this algorithm allows the input and output to be the
   * same buffer: every trailing bar is read before any output is written.
   */
  trailingUpper = 0.0;
  trailingMiddle = 0.0;
  trailingLower = 0.0;
  outIdx = 0;
  resumInterval = 4096;
  while (resumInterval < ((32 * optInTimePeriod) | 0)) {
    resumInterval <<= 1;
  }
  runEndIdx = startIdx + resumInterval - 1;
  while (i <= endIdx) {
    if (runEndIdx > endIdx) {
      runEndIdx = endIdx;
    }
    while (i <= runEndIdx) {
      /* A window the test below corrects has next to no range on any of its
       * bars: one bar per window finds it, and a moving price skips the test.
       * By short blocks, so the bars are still in the cache when the loop
       * reads them.
       */
      blockEndIdx = i + 511;
      if (blockEndIdx > runEndIdx) {
        blockEndIdx = runEndIdx;
      }
      nbFlat = 0;
      for (j = i - lookbackTotal; j <= blockEndIdx; j += optInTimePeriod) {
        nbFlat += +(inHigh[j] - inLow[j] <= 1e-6 * Math.abs(inHigh[j]));
      }
      while (i <= blockEndIdx) {
        tempReal = inHigh[i] + inLow[i];
        if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[i]) + Math.abs(inLow[i])))) {
          tempReal = 4 * (inHigh[i] - inLow[i]) / tempReal;
          tempUpper = inHigh[i] * (1 + tempReal);
          tempLower = inLow[i] * (1 - tempReal);
        } else {
          tempUpper = inHigh[i];
          tempLower = inLow[i];
        }
        periodTotalUpper += tempUpper - trailingUpper;
        periodTotalMiddle += inClose[i] - trailingMiddle;
        periodTotalLower += tempLower - trailingLower;
        i = i + 1;
        /* The bar that leaves the window on the next step. */
        tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
        if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[trailingIdx]) + Math.abs(inLow[trailingIdx])))) {
          tempReal = 4 * (inHigh[trailingIdx] - inLow[trailingIdx]) / tempReal;
          trailingUpper = inHigh[trailingIdx] * (1 + tempReal);
          trailingLower = inLow[trailingIdx] * (1 - tempReal);
        } else {
          trailingUpper = inHigh[trailingIdx];
          trailingLower = inLow[trailingIdx];
        }
        trailingMiddle = inClose[trailingIdx];
        trailingIdx = trailingIdx + 1;
        outRealUpperBand[outIdx] = periodTotalUpper / optInTimePeriod;
        outRealMiddleBand[outIdx] = periodTotalMiddle / optInTimePeriod;
        outRealLowerBand[outIdx] = periodTotalLower / optInTimePeriod;
        /* A window of one price has all three bands on it (#762): the means of the
         * running sums are a rounding away, which would leave the price outside.
         */
        if (nbFlat > 0) {
          if (tempUpper <= tempLower) {
            flatTotal = tempUpper * optInTimePeriod;
            if (Math.abs(periodTotalUpper - flatTotal) + Math.abs(periodTotalMiddle - flatTotal) + Math.abs(periodTotalLower - flatTotal) <= 4e-12 * Math.abs(flatTotal)) {
              outRealUpperBand[outIdx] = tempUpper;
              outRealMiddleBand[outIdx] = tempUpper;
              outRealLowerBand[outIdx] = tempUpper;
            }
          }
        }
        outIdx = outIdx + 1;
      }
    }
    /* sma.c's re-sum of the window each total covers, in the stream's
     * order. The oldest bar comes from the trailing values: at an output
     * aliasing an input its slot is overwritten.
     */
    if (i <= endIdx) {
      u0 = 0.0;
      u1 = 0.0;
      u2 = 0.0;
      u3 = trailingUpper;
      m0 = 0.0;
      m1 = 0.0;
      m2 = 0.0;
      m3 = trailingMiddle;
      l0 = 0.0;
      l1 = 0.0;
      l2 = 0.0;
      l3 = trailingLower;
      for (j = i - lookbackTotal; j < i; j += 1) {
        tempReal = inHigh[j] + inLow[j];
        if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[j]) + Math.abs(inLow[j])))) {
          tempReal = 4 * (inHigh[j] - inLow[j]) / tempReal;
          tempUpper = inHigh[j] * (1 + tempReal);
          tempLower = inLow[j] * (1 - tempReal);
        } else {
          tempUpper = inHigh[j];
          tempLower = inLow[j];
        }
        tempReal = u0 + tempUpper;
        u0 = u1;
        u1 = u2;
        u2 = u3;
        u3 = tempReal;
        tempReal = m0 + inClose[j];
        m0 = m1;
        m1 = m2;
        m2 = m3;
        m3 = tempReal;
        tempReal = l0 + tempLower;
        l0 = l1;
        l1 = l2;
        l2 = l3;
        l3 = tempReal;
      }
      periodTotalUpper = u0 + u1 + (u2 + u3);
      periodTotalMiddle = m0 + m1 + (m2 + m3);
      periodTotalLower = l0 + l1 + (l2 + l3);
      runEndIdx = i + resumInterval - 1;
    }
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function accbandsPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ACCBANDS', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ACCBANDS', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ACCBANDS', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ACCBANDS', startIdx, endIdx);
  }
  const guardLookback = accbandsLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ACCBANDS', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ACCBANDS', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ACCBANDS', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('ACCBANDS', 'prices.close', inClose, guardInLen);
  }
  if (!(outRealUpperBand instanceof Float64Array && outRealUpperBand.length >= guardOutLen && outRealUpperBand.length > 0 && Number.isInteger(outRealUpperBand.length))) {
    requireOutput('ACCBANDS', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  }
  if (!(outRealMiddleBand instanceof Float64Array && outRealMiddleBand.length >= guardOutLen && outRealMiddleBand.length > 0 && Number.isInteger(outRealMiddleBand.length))) {
    requireOutput('ACCBANDS', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  }
  if (!(outRealLowerBand instanceof Float64Array && outRealLowerBand.length >= guardOutLen && outRealLowerBand.length > 0 && Number.isInteger(outRealLowerBand.length))) {
    requireOutput('ACCBANDS', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outRealUpperBand !== inHighF64 && overlaps(outRealUpperBand, inHighF64)) {
    if (overlapsPartly(outRealUpperBand, inHighF64)) {
      throw sharedMemory('ACCBANDS', 'outUpperBand', 'prices.high');
    }
    inHighBody = outRealUpperBand;
  }
  if (outRealUpperBand !== inLowF64 && overlaps(outRealUpperBand, inLowF64)) {
    if (overlapsPartly(outRealUpperBand, inLowF64)) {
      throw sharedMemory('ACCBANDS', 'outUpperBand', 'prices.low');
    }
    inLowBody = outRealUpperBand;
  }
  if (outRealUpperBand !== inCloseF64 && overlaps(outRealUpperBand, inCloseF64)) {
    if (overlapsPartly(outRealUpperBand, inCloseF64)) {
      throw sharedMemory('ACCBANDS', 'outUpperBand', 'prices.close');
    }
    inCloseBody = outRealUpperBand;
  }
  if (outRealMiddleBand !== inHighF64 && overlaps(outRealMiddleBand, inHighF64)) {
    if (overlapsPartly(outRealMiddleBand, inHighF64)) {
      throw sharedMemory('ACCBANDS', 'outMiddleBand', 'prices.high');
    }
    inHighBody = outRealMiddleBand;
  }
  if (outRealMiddleBand !== inLowF64 && overlaps(outRealMiddleBand, inLowF64)) {
    if (overlapsPartly(outRealMiddleBand, inLowF64)) {
      throw sharedMemory('ACCBANDS', 'outMiddleBand', 'prices.low');
    }
    inLowBody = outRealMiddleBand;
  }
  if (outRealMiddleBand !== inCloseF64 && overlaps(outRealMiddleBand, inCloseF64)) {
    if (overlapsPartly(outRealMiddleBand, inCloseF64)) {
      throw sharedMemory('ACCBANDS', 'outMiddleBand', 'prices.close');
    }
    inCloseBody = outRealMiddleBand;
  }
  if (outRealLowerBand !== inHighF64 && overlaps(outRealLowerBand, inHighF64)) {
    if (overlapsPartly(outRealLowerBand, inHighF64)) {
      throw sharedMemory('ACCBANDS', 'outLowerBand', 'prices.high');
    }
    inHighBody = outRealLowerBand;
  }
  if (outRealLowerBand !== inLowF64 && overlaps(outRealLowerBand, inLowF64)) {
    if (overlapsPartly(outRealLowerBand, inLowF64)) {
      throw sharedMemory('ACCBANDS', 'outLowerBand', 'prices.low');
    }
    inLowBody = outRealLowerBand;
  }
  if (outRealLowerBand !== inCloseF64 && overlaps(outRealLowerBand, inCloseF64)) {
    if (overlapsPartly(outRealLowerBand, inCloseF64)) {
      throw sharedMemory('ACCBANDS', 'outLowerBand', 'prices.close');
    }
    inCloseBody = outRealLowerBand;
  }
  if (overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('ACCBANDS', 'outUpperBand', 'outMiddleBand');
  }
  if (overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('ACCBANDS', 'outUpperBand', 'outLowerBand');
  }
  if (overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('ACCBANDS', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = accbandsImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ACCBANDS', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Acceleration Bands: three overlap lines around price. The middle band is an SMA
 * of the close; the upper/lower bands are SMAs of the high/low scaled by an
 * intraday-range factor.
 *
 * Formula and more info at
 * [ta-lib.org/functions/accbands](https://ta-lib.org/functions/accbands).
 *
 * **Notes**
 * - **The input is assumed positive or zero.** A bar whose high and low cancel,
 *   with the low below zero and the high above, adds its raw high and low to the
 *   bands in place of the scaled terms, and one that nearly cancels sends the
 *   bands far out. No error is returned.
 *
 * `outUpperBand[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link accbandsLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AccbandsOptions}.
 * @returns `begIdx` and the values; see {@link AccbandsResult}. Each output is a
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
 * import { accbands } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = accbands({ high, low, close }, { timePeriod: 20 });
 * console.log(outUpperBand.length + ' values from bar ' + begIdx + ':');
 * console.log('outUpperBand = [' + outUpperBand[0]?.toFixed(4) + ', ..., ' + outUpperBand[outUpperBand.length - 1]?.toFixed(4) + ']');
 * console.log('outMiddleBand = [' + outMiddleBand[0]?.toFixed(4) + ', ..., ' + outMiddleBand[outMiddleBand.length - 1]?.toFixed(4) + ']');
 * console.log('outLowerBand = [' + outLowerBand[0]?.toFixed(4) + ', ..., ' + outLowerBand[outLowerBand.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`bbands`](https://ta-lib.org/functions/bbands)
 */
export function accbands(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AccbandsOptions): AccbandsResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('ACCBANDS', 'prices', prices);
  }
  const o = accbandsOptionsOf('ACCBANDS', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('ACCBANDS', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('ACCBANDS', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('ACCBANDS', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ACCBANDS', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealUpperBandArg = o.outUpperBand;
  const outRealMiddleBandArg = o.outMiddleBand;
  const outRealLowerBandArg = o.outLowerBand;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ACCBANDS', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ACCBANDS', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ACCBANDS', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ACCBANDS', startIdx, endIdx);
  }
  const guardLookback = accbandsLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ACCBANDS', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ACCBANDS', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ACCBANDS', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('ACCBANDS', 'prices.close', inClose, guardInLen);
  }
  if (outRealUpperBandArg !== undefined && !(outRealUpperBandArg instanceof Float64Array && outRealUpperBandArg.length >= guardOutLen && outRealUpperBandArg.length > 0 && Number.isInteger(outRealUpperBandArg.length))) {
    requireOutput('ACCBANDS', 'outUpperBand', outRealUpperBandArg, guardOutLen, Float64Array);
  }
  if (outRealMiddleBandArg !== undefined && !(outRealMiddleBandArg instanceof Float64Array && outRealMiddleBandArg.length >= guardOutLen && outRealMiddleBandArg.length > 0 && Number.isInteger(outRealMiddleBandArg.length))) {
    requireOutput('ACCBANDS', 'outMiddleBand', outRealMiddleBandArg, guardOutLen, Float64Array);
  }
  if (outRealLowerBandArg !== undefined && !(outRealLowerBandArg instanceof Float64Array && outRealLowerBandArg.length >= guardOutLen && outRealLowerBandArg.length > 0 && Number.isInteger(outRealLowerBandArg.length))) {
    requireOutput('ACCBANDS', 'outLowerBand', outRealLowerBandArg, guardOutLen, Float64Array);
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
  if (outRealUpperBandArg !== undefined && inHighF64 === inHigh && outRealUpperBand !== inHighF64 && overlaps(outRealUpperBand, inHighF64)) {
    if (overlapsPartly(outRealUpperBand, inHighF64)) {
      throw sharedMemory('ACCBANDS', 'outUpperBand', 'prices.high');
    }
    inHighBody = outRealUpperBand;
  }
  if (outRealUpperBandArg !== undefined && inLowF64 === inLow && outRealUpperBand !== inLowF64 && overlaps(outRealUpperBand, inLowF64)) {
    if (overlapsPartly(outRealUpperBand, inLowF64)) {
      throw sharedMemory('ACCBANDS', 'outUpperBand', 'prices.low');
    }
    inLowBody = outRealUpperBand;
  }
  if (outRealUpperBandArg !== undefined && inCloseF64 === inClose && outRealUpperBand !== inCloseF64 && overlaps(outRealUpperBand, inCloseF64)) {
    if (overlapsPartly(outRealUpperBand, inCloseF64)) {
      throw sharedMemory('ACCBANDS', 'outUpperBand', 'prices.close');
    }
    inCloseBody = outRealUpperBand;
  }
  if (outRealMiddleBandArg !== undefined && inHighF64 === inHigh && outRealMiddleBand !== inHighF64 && overlaps(outRealMiddleBand, inHighF64)) {
    if (overlapsPartly(outRealMiddleBand, inHighF64)) {
      throw sharedMemory('ACCBANDS', 'outMiddleBand', 'prices.high');
    }
    inHighBody = outRealMiddleBand;
  }
  if (outRealMiddleBandArg !== undefined && inLowF64 === inLow && outRealMiddleBand !== inLowF64 && overlaps(outRealMiddleBand, inLowF64)) {
    if (overlapsPartly(outRealMiddleBand, inLowF64)) {
      throw sharedMemory('ACCBANDS', 'outMiddleBand', 'prices.low');
    }
    inLowBody = outRealMiddleBand;
  }
  if (outRealMiddleBandArg !== undefined && inCloseF64 === inClose && outRealMiddleBand !== inCloseF64 && overlaps(outRealMiddleBand, inCloseF64)) {
    if (overlapsPartly(outRealMiddleBand, inCloseF64)) {
      throw sharedMemory('ACCBANDS', 'outMiddleBand', 'prices.close');
    }
    inCloseBody = outRealMiddleBand;
  }
  if (outRealLowerBandArg !== undefined && inHighF64 === inHigh && outRealLowerBand !== inHighF64 && overlaps(outRealLowerBand, inHighF64)) {
    if (overlapsPartly(outRealLowerBand, inHighF64)) {
      throw sharedMemory('ACCBANDS', 'outLowerBand', 'prices.high');
    }
    inHighBody = outRealLowerBand;
  }
  if (outRealLowerBandArg !== undefined && inLowF64 === inLow && outRealLowerBand !== inLowF64 && overlaps(outRealLowerBand, inLowF64)) {
    if (overlapsPartly(outRealLowerBand, inLowF64)) {
      throw sharedMemory('ACCBANDS', 'outLowerBand', 'prices.low');
    }
    inLowBody = outRealLowerBand;
  }
  if (outRealLowerBandArg !== undefined && inCloseF64 === inClose && outRealLowerBand !== inCloseF64 && overlaps(outRealLowerBand, inCloseF64)) {
    if (overlapsPartly(outRealLowerBand, inCloseF64)) {
      throw sharedMemory('ACCBANDS', 'outLowerBand', 'prices.close');
    }
    inCloseBody = outRealLowerBand;
  }
  if (outRealUpperBandArg !== undefined && outRealMiddleBandArg !== undefined && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('ACCBANDS', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('ACCBANDS', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('ACCBANDS', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = accbandsImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ACCBANDS', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outUpperBand: count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, count), outMiddleBand: count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, count), outLowerBand: count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, count) };
}
