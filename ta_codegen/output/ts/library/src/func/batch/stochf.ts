// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  EKO      echo999@ifrance.com
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  010802 MF    Template creation.
 *  051103 EKO   Found bug and fix related to outFastD.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  071026 MF,CC Fix #107. Guard the Fast-K division with TA_IS_ZERO, not an
 *               exact `diff != 0.0`, so a machine-flat window yields 0 instead
 *               of dividing a sub-epsilon residue into [0,100] noise (STOCHRSI).
 *  072026 MF,CC Fix #130. Never elect outFastD as the K scratch buffer: %D's
 *               in-place ma() destroyed the raw K before the final copy.
 *  082326 MF,CC Fix #253. Scale that guard to the window's own extremes: the
 *               fixed band zeroed the whole output for any instrument quoted
 *               small enough to fall under it.
 *  082726 MF,CC Drop the dead retCode block after the copy: the rejection is
 *               already answered above it, and the shape reads like #269.
 *  090626 MF,CC Fix #390. Divide by the range, scale after: the hoisted
 *               `(highest-lowest)/100.0` underflowed to 0.0 on a denormal
 *               range that the guard still called "not flat".
 *  112726 MF,CC Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122426 MF,CC #763. A flat window answers the neutral 50, not 0.
 */

import { EMAVariation, MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { PARAM_RANGES, stochfLookbackPositional, stochfOptionsOf } from '../shared/stochf.ts';
import type { StochfOptions, StochfResult, stochfLookback } from '../shared/stochf.ts';

/** @internal */
export function stochfImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInFastK_Period: number,
  optInFastD_Period: number,
  optInFastD_MAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outFastK: Float64Array,
  outFastD: Float64Array,
): RetCode {
  if (!(inHigh.length + inLow.length + inClose.length + outFastK.length + outFastD.length >= 0)) {
    return RetCode.BAD_PARAM;
  }
  let retCode: RetCode = RetCode.SUCCESS;
  let lowest = 0;
  let highest = 0;
  let tmp = 0;
  let tempBuffer!: Float64Array;
  let outIdx = 0;
  let lowestIdx = 0;
  let highestIdx = 0;
  let lookbackTotal = 0;
  let lookbackK = 0;
  let lookbackFastD = 0;
  let trailingIdx = 0;
  let today = 0;
  let i = 0;
  let fastDIdx = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastK_Period === Core.INTEGER_DEFAULT) {
    optInFastK_Period = 5;
  } else if (optInFastK_Period < 1 || optInFastK_Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInFastD_Period === Core.INTEGER_DEFAULT) {
    optInFastD_Period = 3;
  } else if (optInFastD_Period < 1 || optInFastD_Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInFastD_MAType === Core.INTEGER_DEFAULT || optInFastD_MAType === MAType.DEFAULT) {
    optInFastD_MAType = MAType.SMA;
  } else if (optInFastD_MAType < MATypes.Min || optInFastD_MAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if ((outFastK === outFastD)) {
    return RetCode.BAD_PARAM;
  }
  i = 0;
  /* With stochastic, there is a total of 4 different lines that
   * are defined: FASTK, FASTD, SLOWK and SLOWD.
   *
   * The D is the signal line usually drawn over its
   * corresponding K function.
   *
   *                    (Today's Close - LowestLow)
   *  FASTK(Kperiod) =  --------------------------- * 100
   *                     (HighestHigh - LowestLow)
   *
   *  FASTD(FastDperiod, MA type) = MA Smoothed FASTK over FastDperiod
   *
   *  SLOWK(SlowKperiod, MA type) = MA Smoothed FASTK over SlowKperiod
   *
   *  SLOWD(SlowDperiod, MA Type) = MA Smoothed SLOWK over SlowDperiod
   *
   * The HighestHigh and LowestLow are the extreme values among the
   * last 'Kperiod'.
   *
   * SLOWK and FASTD are equivalent when using the same period.
   *
   * The following shows how these four lines are made available in TA-LIB:
   *
   *  TA_STOCH  : Returns the SLOWK and SLOWD
   *  TA_STOCHF : Returns the FASTK and FASTD
   *
   * The TA_STOCH function correspond to the more widely implemented version
   * found in many software/charting package. The TA_STOCHF is more rarely
   * used because its higher volatility cause often whipsaws.
   */
  /* Identify the lookback needed. */
  lookbackK = optInFastK_Period - 1;
  lookbackFastD = maLookbackPositional(optInFastD_Period, (optInFastD_MAType as MAType), core);
  lookbackTotal = lookbackK + lookbackFastD;
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    /* Succeed... but no data in the output. */
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Do the K calculation:
   *
   *    Kt = 100 x ((Ct-Lt)/(Ht-Lt))
   *
   * Kt is today stochastic
   * Ct is today closing price.
   * Lt is the lowest price of the last K Period (including today)
   * Ht is the highest price of the last K Period (including today)
   */
  /* Proceed with the calculation for the requested range.
   * Note that this algorithm allows the input and
   * output to be the same buffer.
   */
  outIdx = 0;
  /* Calculate just enough K for ending up with the caller
   * requested range. (The range of k must consider all
   * the lookback involve with the smoothing).
   */
  /* The first-bar seed: Fast-K starts on its first bar, so Fast-D seeds
   * there. A type with no stage reads only its own window, so its values do
   * not move. fastDIdx is startIdx's slot in tempBuffer.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    trailingIdx = 0;
    fastDIdx = startIdx - lookbackK;
  } else {
    trailingIdx = startIdx - lookbackTotal;
    fastDIdx = lookbackFastD;
  }
  today = trailingIdx + lookbackK;
  highestIdx = -1;
  lowestIdx = highestIdx;
  lowest = 0.0;
  highest = lowest;
  /* Allocate a temporary buffer large enough to
   * store the K.
   *
   * When outFastK aliases a price input the caller buffer doubles as the
   * scratch, saving one allocation: the K writes trail the min/max window
   * reads, and the final memmove is overlap-safe. outFastD must NOT be
   * elected: the %D ma() below would then run in place over the raw K
   * that the memmove into outFastK still needs (issue #130).
   */
  if ((outFastK === inHigh) || (outFastK === inLow) || (outFastK === inClose)) {
    tempBuffer = outFastK;
  } else {
    tempBuffer = new Float64Array(endIdx - today + 1);
  }
  /* Do the K calculation */
  while (today <= endIdx) {
    /* Set the lowest low */
    tmp = inLow[today];
    if (lowestIdx < trailingIdx) {
      lowestIdx = trailingIdx;
      lowest = inLow[lowestIdx];
      i = lowestIdx;
      while (++i <= today) {
        tmp = inLow[i];
        if (tmp < lowest) {
          lowestIdx = i;
          lowest = tmp;
        }
      }
    } else if (tmp <= lowest) {
      lowestIdx = today;
      lowest = tmp;
    }
    /* Set the highest high */
    tmp = inHigh[today];
    if (highestIdx < trailingIdx) {
      highestIdx = trailingIdx;
      highest = inHigh[highestIdx];
      i = highestIdx;
      while (++i <= today) {
        tmp = inHigh[i];
        if (tmp > highest) {
          highestIdx = i;
          highest = tmp;
        }
      }
    } else if (tmp >= highest) {
      highestIdx = today;
      highest = tmp;
    }
    /* Divide by the range itself and scale after: the guard has to test the
     * very expression the division uses, or a scaling step can carry a
     * guarded-non-zero into a zero divisor.
     *
     * The band is the range against ITS OWN two extremes, not a fixed
     * constant: the range carries the quote unit, so a constant answers
     * "flat" for every window of an instrument quoted below it (issue #253).
     * It absorbs the machine-flat window an exact test would divide into
     * [0,100] noise (issue #107 / STOCHRSI).
     */
    if (!(Math.abs(highest - lowest) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest)))) {
      tempBuffer[outIdx++] = (inClose[today] - lowest) / (highest - lowest) * 100.0;
    } else {
      tempBuffer[outIdx++] = 50.0;
    }
    trailingIdx += 1;
    today += 1;
  }
  /* Fast-K calculation completed. This K calculation is returned
   * to the caller. It is smoothed to become Fast-D.
   */
  const _xr0 = maPositional(fastDIdx, outIdx - 1, tempBuffer, optInFastD_Period, (optInFastD_MAType as MAType), outFastD, core);
  outBegIdx.value = _xr0.begIdx;
  outNBElement.value = _xr0.count;
  retCode = RetCode.SUCCESS;
  if (outNBElement.value === 0) {
    /* Something wrong happen? No further data? */
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return retCode;
  }
  /* Copy tempBuffer into the caller buffer.
   * (Calculation could not be done directly in the
   *  caller buffer because more input data then the
   *  requested range was needed for doing %D).
   */
  /* memmove, not memcpy: tempBuffer aliases outFastK when the caller buffer is
   * reused as scratch, so source and destination overlap (issue #94).
   */
  outFastK.set(tempBuffer.subarray(fastDIdx, fastDIdx + outNBElement.value), 0);
  /* Note: Keep the outBegIdx relative to the
   *       caller input before returning.
   */
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function stochfPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInFastK_Period: number,
  optInFastD_Period: number,
  optInFastD_MAType: MAType | typeof Core.INTEGER_DEFAULT,
  outFastK: Float64Array,
  outFastD: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STOCHF', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STOCHF', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('STOCHF', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInFastD_Period !== 'number' || (optInFastD_Period | 0) !== optInFastD_Period) {
    optInFastD_Period = requireInt32('STOCHF', 'fastDPeriod', optInFastD_Period);
  }
  if (optInFastD_Period === 0) {
    optInFastD_Period = 0;
  }
  if (typeof optInFastD_MAType !== 'number' || (optInFastD_MAType | 0) !== optInFastD_MAType) {
    optInFastD_MAType = requireInt32('STOCHF', 'fastDMaType', optInFastD_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInFastD_MAType === 0) {
    optInFastD_MAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STOCHF', startIdx, endIdx);
  }
  const guardLookback = stochfLookbackPositional(optInFastK_Period, optInFastD_Period, optInFastD_MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('STOCHF', PARAM_RANGES, optInFastK_Period, optInFastD_Period, optInFastD_MAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('STOCHF', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('STOCHF', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('STOCHF', 'prices.close', inClose, guardInLen);
  }
  if (!(outFastK instanceof Float64Array && outFastK.length >= guardOutLen && outFastK.length > 0 && Number.isInteger(outFastK.length))) {
    requireOutput('STOCHF', 'outFastK', outFastK, guardOutLen, Float64Array);
  }
  if (!(outFastD instanceof Float64Array && outFastD.length >= guardOutLen && outFastD.length > 0 && Number.isInteger(outFastD.length))) {
    requireOutput('STOCHF', 'outFastD', outFastD, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outFastK !== inHighF64 && overlaps(outFastK, inHighF64)) {
    if (overlapsPartly(outFastK, inHighF64)) {
      throw sharedMemory('STOCHF', 'outFastK', 'prices.high');
    }
    inHighBody = outFastK;
  }
  if (outFastK !== inLowF64 && overlaps(outFastK, inLowF64)) {
    if (overlapsPartly(outFastK, inLowF64)) {
      throw sharedMemory('STOCHF', 'outFastK', 'prices.low');
    }
    inLowBody = outFastK;
  }
  if (outFastK !== inCloseF64 && overlaps(outFastK, inCloseF64)) {
    if (overlapsPartly(outFastK, inCloseF64)) {
      throw sharedMemory('STOCHF', 'outFastK', 'prices.close');
    }
    inCloseBody = outFastK;
  }
  if (outFastD !== inHighF64 && overlaps(outFastD, inHighF64)) {
    if (overlapsPartly(outFastD, inHighF64)) {
      throw sharedMemory('STOCHF', 'outFastD', 'prices.high');
    }
    inHighBody = outFastD;
  }
  if (outFastD !== inLowF64 && overlaps(outFastD, inLowF64)) {
    if (overlapsPartly(outFastD, inLowF64)) {
      throw sharedMemory('STOCHF', 'outFastD', 'prices.low');
    }
    inLowBody = outFastD;
  }
  if (outFastD !== inCloseF64 && overlaps(outFastD, inCloseF64)) {
    if (overlapsPartly(outFastD, inCloseF64)) {
      throw sharedMemory('STOCHF', 'outFastD', 'prices.close');
    }
    inCloseBody = outFastD;
  }
  if (overlaps(outFastK, outFastD)) {
    throw sharedMemory('STOCHF', 'outFastK', 'outFastD');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stochfImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx, outNBElement, outFastK, outFastD);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STOCHF', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Fast Stochastic Oscillator: the raw %K line and its moving-average-smoothed %D
 * line. Unlike STOCH (which slows both lines), STOCHF returns the unsmoothed FastK
 * and FastD. Oscillates 0-100; >80 overbought, \<20 oversold.
 *
 * Formula and more info at
 * [ta-lib.org/functions/stochf](https://ta-lib.org/functions/stochf).
 *
 * **Notes**
 * - When the high-low range over the window is zero, %K is 0/0 and takes the
 *   neutral 50. Up to 0.8.4 it was 0, which was wrongly read as oversold.
 *
 * `outFastK[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link stochfLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link StochfOptions}.
 * @returns `begIdx` and the values; see {@link StochfResult}. Each output is a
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
 * import { MAType, stochf } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outFastK, outFastD } = stochf({ high, low, close }, {
 *   fastKPeriod: 5,
 *   fastDPeriod: 3,
 *   fastDMaType: MAType.SMA,
 * });
 * console.log(outFastK.length + ' values from bar ' + begIdx + ':');
 * console.log('outFastK = [' + outFastK[0]?.toFixed(4) + ', ..., ' + outFastK[outFastK.length - 1]?.toFixed(4) + ']');
 * console.log('outFastD = [' + outFastD[0]?.toFixed(4) + ', ..., ' + outFastD[outFastD.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`stoch`](https://ta-lib.org/functions/stoch)
 * @see [`stochrsi`](https://ta-lib.org/functions/stochrsi)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 */
export function stochf(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: StochfOptions): StochfResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('STOCHF', 'prices', prices);
  }
  const o = stochfOptionsOf('STOCHF', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('STOCHF', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('STOCHF', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('STOCHF', 'prices.close', prices.close);
    }
  }
  let optInFastK_Period = orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT);
  let optInFastD_Period = orDefault(o.fastDPeriod, Core.INTEGER_DEFAULT);
  let optInFastD_MAType = orDefault(o.fastDMaType, Core.INTEGER_DEFAULT);
  const core = coreOf('STOCHF', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outFastKArg = o.outFastK;
  const outFastDArg = o.outFastD;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STOCHF', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STOCHF', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('STOCHF', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInFastD_Period !== 'number' || (optInFastD_Period | 0) !== optInFastD_Period) {
    optInFastD_Period = requireInt32('STOCHF', 'fastDPeriod', optInFastD_Period);
  }
  if (optInFastD_Period === 0) {
    optInFastD_Period = 0;
  }
  if (typeof optInFastD_MAType !== 'number' || (optInFastD_MAType | 0) !== optInFastD_MAType) {
    optInFastD_MAType = requireInt32('STOCHF', 'fastDMaType', optInFastD_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInFastD_MAType === 0) {
    optInFastD_MAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STOCHF', startIdx, endIdx);
  }
  const guardLookback = stochfLookbackPositional(optInFastK_Period, optInFastD_Period, optInFastD_MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('STOCHF', PARAM_RANGES, optInFastK_Period, optInFastD_Period, optInFastD_MAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('STOCHF', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('STOCHF', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('STOCHF', 'prices.close', inClose, guardInLen);
  }
  if (outFastKArg !== undefined && !(outFastKArg instanceof Float64Array && outFastKArg.length >= guardOutLen && outFastKArg.length > 0 && Number.isInteger(outFastKArg.length))) {
    requireOutput('STOCHF', 'outFastK', outFastKArg, guardOutLen, Float64Array);
  }
  if (outFastDArg !== undefined && !(outFastDArg instanceof Float64Array && outFastDArg.length >= guardOutLen && outFastDArg.length > 0 && Number.isInteger(outFastDArg.length))) {
    requireOutput('STOCHF', 'outFastD', outFastDArg, guardOutLen, Float64Array);
  }
  const outFastK = outFastKArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outFastKArg;
  const outFastD = outFastDArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outFastDArg;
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
  if (outFastKArg !== undefined && inHighF64 === inHigh && outFastK !== inHighF64 && overlaps(outFastK, inHighF64)) {
    if (overlapsPartly(outFastK, inHighF64)) {
      throw sharedMemory('STOCHF', 'outFastK', 'prices.high');
    }
    inHighBody = outFastK;
  }
  if (outFastKArg !== undefined && inLowF64 === inLow && outFastK !== inLowF64 && overlaps(outFastK, inLowF64)) {
    if (overlapsPartly(outFastK, inLowF64)) {
      throw sharedMemory('STOCHF', 'outFastK', 'prices.low');
    }
    inLowBody = outFastK;
  }
  if (outFastKArg !== undefined && inCloseF64 === inClose && outFastK !== inCloseF64 && overlaps(outFastK, inCloseF64)) {
    if (overlapsPartly(outFastK, inCloseF64)) {
      throw sharedMemory('STOCHF', 'outFastK', 'prices.close');
    }
    inCloseBody = outFastK;
  }
  if (outFastDArg !== undefined && inHighF64 === inHigh && outFastD !== inHighF64 && overlaps(outFastD, inHighF64)) {
    if (overlapsPartly(outFastD, inHighF64)) {
      throw sharedMemory('STOCHF', 'outFastD', 'prices.high');
    }
    inHighBody = outFastD;
  }
  if (outFastDArg !== undefined && inLowF64 === inLow && outFastD !== inLowF64 && overlaps(outFastD, inLowF64)) {
    if (overlapsPartly(outFastD, inLowF64)) {
      throw sharedMemory('STOCHF', 'outFastD', 'prices.low');
    }
    inLowBody = outFastD;
  }
  if (outFastDArg !== undefined && inCloseF64 === inClose && outFastD !== inCloseF64 && overlaps(outFastD, inCloseF64)) {
    if (overlapsPartly(outFastD, inCloseF64)) {
      throw sharedMemory('STOCHF', 'outFastD', 'prices.close');
    }
    inCloseBody = outFastD;
  }
  if (outFastKArg !== undefined && outFastDArg !== undefined && overlaps(outFastK, outFastD)) {
    throw sharedMemory('STOCHF', 'outFastK', 'outFastD');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stochfImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx, outNBElement, outFastK, outFastD);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STOCHF', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outFastK: count === outFastK.length ? outFastK : outFastK.subarray(0, count), outFastD: count === outFastD.length ? outFastD : outFastD.subarray(0, count) };
}
