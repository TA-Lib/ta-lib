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
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  112400 MF    Template creation.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  071026 MF,CC Fix #107. Guard the Fast-K division with TA_IS_ZERO, not an
 *               exact `diff != 0.0`, so a machine-flat window yields 0 instead
 *               of dividing a sub-epsilon residue into [0,100] noise (STOCHRSI).
 *  072026 MF,CC Fix #130. Never elect outSlowD as the K scratch buffer: %D's
 *               in-place ma() destroyed the smoothed K before the final copy.
 *  082326 MF,CC Fix #253. Scale that guard to the window's own extremes: the
 *               fixed band zeroed the whole output for any instrument quoted
 *               small enough to fall under it.
 *  082726 MF,CC Fix #269. Answer a rejected %D ma() before the copy, not after:
 *               the stale *outNBElement overran outSlowK by lookbackDSlow.
 *  090626 MF,CC Fix #390. Divide by the range, scale after: the hoisted
 *               `(highest-lowest)/100.0` underflowed to 0.0 on a denormal
 *               range that the guard still called "not flat".
 *  112726 MF,CC Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120926 MF,CC #691. Block-scan the batch Fast-K window extremes (Van Herk /
 *               Gil-Werman); the stream, and the Go and TS batch, keep the
 *               rescan as stoch_ALT1.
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
import { PARAM_RANGES, stochLookbackPositional, stochOptionsOf } from '../shared/stoch.ts';
import type { StochOptions, StochResult, stochLookback } from '../shared/stoch.ts';

/* Using stoch_ALT1 for TA_ALT={BATCH,TS} */

/** @internal */
export function stochImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInFastK_Period: number,
  optInSlowK_Period: number,
  optInSlowK_MAType: number,
  optInSlowD_Period: number,
  optInSlowD_MAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outSlowK: Float64Array,
  outSlowD: Float64Array,
): RetCode {
  if (!(inHigh.length + inLow.length + inClose.length + outSlowK.length + outSlowD.length >= 0)) {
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
  let lookbackKSlow = 0;
  let lookbackDSlow = 0;
  let trailingIdx = 0;
  let today = 0;
  let i = 0;
  let slowKIdx = 0;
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
  if (optInSlowK_Period === Core.INTEGER_DEFAULT) {
    optInSlowK_Period = 3;
  } else if (optInSlowK_Period < 1 || optInSlowK_Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowK_MAType === Core.INTEGER_DEFAULT || optInSlowK_MAType === MAType.DEFAULT) {
    optInSlowK_MAType = MAType.SMA;
  } else if (optInSlowK_MAType < MATypes.Min || optInSlowK_MAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowD_Period === Core.INTEGER_DEFAULT) {
    optInSlowD_Period = 3;
  } else if (optInSlowD_Period < 1 || optInSlowD_Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowD_MAType === Core.INTEGER_DEFAULT || optInSlowD_MAType === MAType.DEFAULT) {
    optInSlowD_MAType = MAType.SMA;
  } else if (optInSlowD_MAType < MATypes.Min || optInSlowD_MAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if ((outSlowK === outSlowD)) {
    return RetCode.BAD_PARAM;
  }
  i = 0;
  /* Identify the lookback needed. */
  lookbackK = optInFastK_Period - 1;
  lookbackKSlow = maLookbackPositional(optInSlowK_Period, (optInSlowK_MAType as MAType), core);
  lookbackDSlow = maLookbackPositional(optInSlowD_Period, (optInSlowD_MAType as MAType), core);
  lookbackTotal = lookbackK + lookbackDSlow + lookbackKSlow;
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
  /* The first-bar seed: Fast-K starts on its first bar, so Slow-K seeds
   * there; %D seeds on the first Slow-K the call uses, as by default. A type
   * with no stage reads only its own window, so its values do not move.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    trailingIdx = 0;
    slowKIdx = startIdx - lookbackDSlow - lookbackK;
  } else {
    trailingIdx = startIdx - lookbackTotal;
    slowKIdx = 0;
  }
  today = trailingIdx + lookbackK;
  highestIdx = -1;
  lowestIdx = highestIdx;
  lowest = 0.0;
  highest = lowest;
  /* Allocate a temporary buffer large enough to
   * store the K.
   *
   * When outSlowK aliases a price input the caller buffer doubles as the
   * scratch, saving one allocation: the K writes trail the min/max window
   * reads, and the final memmove is overlap-safe. outSlowD must NOT be
   * elected: the %D ma() below would then run in place over the smoothed K
   * that the memmove into outSlowK still needs (issue #130).
   */
  if ((outSlowK === inHigh) || (outSlowK === inLow) || (outSlowK === inClose)) {
    tempBuffer = outSlowK;
  } else {
    tempBuffer = new Float64Array(endIdx - today + 1);
  }
  /* Do the K calculation. The window is rescanned only when a cached
   * extremum drops out of it.
   */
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
  /* Un-smoothed K calculation completed. This K calculation is not returned
   * to the caller. It is always smoothed and then return.
   * Some documentation will refer to the smoothed version as being
   * "K-Slow", but often this end up to be shorten to "K".
   */
  const _xr0 = maPositional(slowKIdx, outIdx - 1, tempBuffer, optInSlowK_Period, (optInSlowK_MAType as MAType), tempBuffer, core);
  outBegIdx.value = _xr0.begIdx;
  outNBElement.value = _xr0.count;
  retCode = RetCode.SUCCESS;
  if (outNBElement.value === 0) {
    /* Something wrong happen? No further data? */
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return retCode;
  }
  /* Calculate the %D which is simply a moving average of
   * the already smoothed %K.
   */
  const _xr1 = maPositional(0, outNBElement.value - 1, tempBuffer, optInSlowD_Period, (optInSlowD_MAType as MAType), outSlowD, core);
  outBegIdx.value = _xr1.begIdx;
  outNBElement.value = _xr1.count;
  retCode = RetCode.SUCCESS;
  /* Copy tempBuffer into the caller buffer.
   * (Calculation could not be done directly in the
   *  caller buffer because more input data then the
   *  requested range was needed for doing %D).
   */
  /* memmove, not memcpy: tempBuffer aliases outSlowK when the caller buffer is
   * reused as scratch, so source and destination overlap (issue #94).
   */
  outSlowK.set(tempBuffer.subarray(lookbackDSlow, lookbackDSlow + outNBElement.value), 0);
  /* Note: Keep the outBegIdx relative to the
   *       caller input before returning.
   */
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function stochPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInFastK_Period: number,
  optInSlowK_Period: number,
  optInSlowK_MAType: MAType | typeof Core.INTEGER_DEFAULT,
  optInSlowD_Period: number,
  optInSlowD_MAType: MAType | typeof Core.INTEGER_DEFAULT,
  outSlowK: Float64Array,
  outSlowD: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STOCH', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STOCH', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('STOCH', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInSlowK_Period !== 'number' || (optInSlowK_Period | 0) !== optInSlowK_Period) {
    optInSlowK_Period = requireInt32('STOCH', 'slowKPeriod', optInSlowK_Period);
  }
  if (optInSlowK_Period === 0) {
    optInSlowK_Period = 0;
  }
  if (typeof optInSlowK_MAType !== 'number' || (optInSlowK_MAType | 0) !== optInSlowK_MAType) {
    optInSlowK_MAType = requireInt32('STOCH', 'slowKMaType', optInSlowK_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowK_MAType === 0) {
    optInSlowK_MAType = 0;
  }
  if (typeof optInSlowD_Period !== 'number' || (optInSlowD_Period | 0) !== optInSlowD_Period) {
    optInSlowD_Period = requireInt32('STOCH', 'slowDPeriod', optInSlowD_Period);
  }
  if (optInSlowD_Period === 0) {
    optInSlowD_Period = 0;
  }
  if (typeof optInSlowD_MAType !== 'number' || (optInSlowD_MAType | 0) !== optInSlowD_MAType) {
    optInSlowD_MAType = requireInt32('STOCH', 'slowDMaType', optInSlowD_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowD_MAType === 0) {
    optInSlowD_MAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STOCH', startIdx, endIdx);
  }
  const guardLookback = stochLookbackPositional(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('STOCH', PARAM_RANGES, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('STOCH', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('STOCH', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('STOCH', 'prices.close', inClose, guardInLen);
  }
  if (!(outSlowK instanceof Float64Array && outSlowK.length >= guardOutLen && outSlowK.length > 0 && Number.isInteger(outSlowK.length))) {
    requireOutput('STOCH', 'outSlowK', outSlowK, guardOutLen, Float64Array);
  }
  if (!(outSlowD instanceof Float64Array && outSlowD.length >= guardOutLen && outSlowD.length > 0 && Number.isInteger(outSlowD.length))) {
    requireOutput('STOCH', 'outSlowD', outSlowD, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outSlowK !== inHighF64 && overlaps(outSlowK, inHighF64)) {
    if (overlapsPartly(outSlowK, inHighF64)) {
      throw sharedMemory('STOCH', 'outSlowK', 'prices.high');
    }
    inHighBody = outSlowK;
  }
  if (outSlowK !== inLowF64 && overlaps(outSlowK, inLowF64)) {
    if (overlapsPartly(outSlowK, inLowF64)) {
      throw sharedMemory('STOCH', 'outSlowK', 'prices.low');
    }
    inLowBody = outSlowK;
  }
  if (outSlowK !== inCloseF64 && overlaps(outSlowK, inCloseF64)) {
    if (overlapsPartly(outSlowK, inCloseF64)) {
      throw sharedMemory('STOCH', 'outSlowK', 'prices.close');
    }
    inCloseBody = outSlowK;
  }
  if (outSlowD !== inHighF64 && overlaps(outSlowD, inHighF64)) {
    if (overlapsPartly(outSlowD, inHighF64)) {
      throw sharedMemory('STOCH', 'outSlowD', 'prices.high');
    }
    inHighBody = outSlowD;
  }
  if (outSlowD !== inLowF64 && overlaps(outSlowD, inLowF64)) {
    if (overlapsPartly(outSlowD, inLowF64)) {
      throw sharedMemory('STOCH', 'outSlowD', 'prices.low');
    }
    inLowBody = outSlowD;
  }
  if (outSlowD !== inCloseF64 && overlaps(outSlowD, inCloseF64)) {
    if (overlapsPartly(outSlowD, inCloseF64)) {
      throw sharedMemory('STOCH', 'outSlowD', 'prices.close');
    }
    inCloseBody = outSlowD;
  }
  if (overlaps(outSlowK, outSlowD)) {
    throw sharedMemory('STOCH', 'outSlowK', 'outSlowD');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stochImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outSlowK, outSlowD);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STOCH', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Slow Stochastic oscillator: locates the close within the high-low range over a
 * lookback period, then double-smooths it. Returns the Slow-%K and Slow-%D lines.
 * SlowK/SlowD > 80 overbought, \< 20 oversold; %K crossing %D signals momentum
 * shifts.
 *
 * Formula and more info at
 * [ta-lib.org/functions/stoch](https://ta-lib.org/functions/stoch).
 *
 * **Notes**
 * - When the high-low range over the window is zero, the raw stochastic is 0/0 and
 *   takes the neutral 50. Up to 0.8.4 it was 0, which was wrongly read as
 *   oversold.
 *
 * `outSlowK[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link stochLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link StochOptions}.
 * @returns `begIdx` and the values; see {@link StochResult}. Each output is a view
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
 * import { MAType, stoch } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outSlowK, outSlowD } = stoch({ high, low, close }, {
 *   fastKPeriod: 5,
 *   slowKPeriod: 3,
 *   slowKMaType: MAType.SMA,
 *   slowDPeriod: 3,
 *   slowDMaType: MAType.SMA,
 * });
 * console.log(outSlowK.length + ' values from bar ' + begIdx + ':');
 * console.log('outSlowK = [' + outSlowK[0]?.toFixed(4) + ', ..., ' + outSlowK[outSlowK.length - 1]?.toFixed(4) + ']');
 * console.log('outSlowD = [' + outSlowD[0]?.toFixed(4) + ', ..., ' + outSlowD[outSlowD.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`stochf`](https://ta-lib.org/functions/stochf)
 * @see [`stochrsi`](https://ta-lib.org/functions/stochrsi)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 */
export function stoch(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: StochOptions): StochResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('STOCH', 'prices', prices);
  }
  const o = stochOptionsOf('STOCH', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('STOCH', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('STOCH', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('STOCH', 'prices.close', prices.close);
    }
  }
  let optInFastK_Period = orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT);
  let optInSlowK_Period = orDefault(o.slowKPeriod, Core.INTEGER_DEFAULT);
  let optInSlowK_MAType = orDefault(o.slowKMaType, Core.INTEGER_DEFAULT);
  let optInSlowD_Period = orDefault(o.slowDPeriod, Core.INTEGER_DEFAULT);
  let optInSlowD_MAType = orDefault(o.slowDMaType, Core.INTEGER_DEFAULT);
  const core = coreOf('STOCH', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outSlowKArg = o.outSlowK;
  const outSlowDArg = o.outSlowD;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STOCH', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STOCH', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('STOCH', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInSlowK_Period !== 'number' || (optInSlowK_Period | 0) !== optInSlowK_Period) {
    optInSlowK_Period = requireInt32('STOCH', 'slowKPeriod', optInSlowK_Period);
  }
  if (optInSlowK_Period === 0) {
    optInSlowK_Period = 0;
  }
  if (typeof optInSlowK_MAType !== 'number' || (optInSlowK_MAType | 0) !== optInSlowK_MAType) {
    optInSlowK_MAType = requireInt32('STOCH', 'slowKMaType', optInSlowK_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowK_MAType === 0) {
    optInSlowK_MAType = 0;
  }
  if (typeof optInSlowD_Period !== 'number' || (optInSlowD_Period | 0) !== optInSlowD_Period) {
    optInSlowD_Period = requireInt32('STOCH', 'slowDPeriod', optInSlowD_Period);
  }
  if (optInSlowD_Period === 0) {
    optInSlowD_Period = 0;
  }
  if (typeof optInSlowD_MAType !== 'number' || (optInSlowD_MAType | 0) !== optInSlowD_MAType) {
    optInSlowD_MAType = requireInt32('STOCH', 'slowDMaType', optInSlowD_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowD_MAType === 0) {
    optInSlowD_MAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STOCH', startIdx, endIdx);
  }
  const guardLookback = stochLookbackPositional(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('STOCH', PARAM_RANGES, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('STOCH', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('STOCH', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('STOCH', 'prices.close', inClose, guardInLen);
  }
  if (outSlowKArg !== undefined && !(outSlowKArg instanceof Float64Array && outSlowKArg.length >= guardOutLen && outSlowKArg.length > 0 && Number.isInteger(outSlowKArg.length))) {
    requireOutput('STOCH', 'outSlowK', outSlowKArg, guardOutLen, Float64Array);
  }
  if (outSlowDArg !== undefined && !(outSlowDArg instanceof Float64Array && outSlowDArg.length >= guardOutLen && outSlowDArg.length > 0 && Number.isInteger(outSlowDArg.length))) {
    requireOutput('STOCH', 'outSlowD', outSlowDArg, guardOutLen, Float64Array);
  }
  const outSlowK = outSlowKArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outSlowKArg;
  const outSlowD = outSlowDArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outSlowDArg;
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
  if (outSlowKArg !== undefined && inHighF64 === inHigh && outSlowK !== inHighF64 && overlaps(outSlowK, inHighF64)) {
    if (overlapsPartly(outSlowK, inHighF64)) {
      throw sharedMemory('STOCH', 'outSlowK', 'prices.high');
    }
    inHighBody = outSlowK;
  }
  if (outSlowKArg !== undefined && inLowF64 === inLow && outSlowK !== inLowF64 && overlaps(outSlowK, inLowF64)) {
    if (overlapsPartly(outSlowK, inLowF64)) {
      throw sharedMemory('STOCH', 'outSlowK', 'prices.low');
    }
    inLowBody = outSlowK;
  }
  if (outSlowKArg !== undefined && inCloseF64 === inClose && outSlowK !== inCloseF64 && overlaps(outSlowK, inCloseF64)) {
    if (overlapsPartly(outSlowK, inCloseF64)) {
      throw sharedMemory('STOCH', 'outSlowK', 'prices.close');
    }
    inCloseBody = outSlowK;
  }
  if (outSlowDArg !== undefined && inHighF64 === inHigh && outSlowD !== inHighF64 && overlaps(outSlowD, inHighF64)) {
    if (overlapsPartly(outSlowD, inHighF64)) {
      throw sharedMemory('STOCH', 'outSlowD', 'prices.high');
    }
    inHighBody = outSlowD;
  }
  if (outSlowDArg !== undefined && inLowF64 === inLow && outSlowD !== inLowF64 && overlaps(outSlowD, inLowF64)) {
    if (overlapsPartly(outSlowD, inLowF64)) {
      throw sharedMemory('STOCH', 'outSlowD', 'prices.low');
    }
    inLowBody = outSlowD;
  }
  if (outSlowDArg !== undefined && inCloseF64 === inClose && outSlowD !== inCloseF64 && overlaps(outSlowD, inCloseF64)) {
    if (overlapsPartly(outSlowD, inCloseF64)) {
      throw sharedMemory('STOCH', 'outSlowD', 'prices.close');
    }
    inCloseBody = outSlowD;
  }
  if (outSlowKArg !== undefined && outSlowDArg !== undefined && overlaps(outSlowK, outSlowD)) {
    throw sharedMemory('STOCH', 'outSlowK', 'outSlowD');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stochImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outSlowK, outSlowD);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STOCH', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outSlowK: count === outSlowK.length ? outSlowK : outSlowK.subarray(0, count), outSlowD: count === outSlowD.length ? outSlowD : outSlowD.subarray(0, count) };
}
