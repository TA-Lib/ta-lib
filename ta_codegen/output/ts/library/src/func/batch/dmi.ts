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
 *  010127 MF,CC Initial Version (#789).
 */

/* Starts where the last of PLUS_DI, MINUS_DI and ADX does, each with its own
 * unstable period. ADX takes one period, so its count is the longer one's.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, dmiLookbackPositional, dmiOptionsOf } from '../shared/dmi.ts';
import type { DmiOptions, DmiResult, dmiLookback } from '../shared/dmi.ts';

/** @internal */
export function dmiImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  optInADXPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outPlusDI: Float64Array,
  outMinusDI: Float64Array,
  outADX: Float64Array,
): RetCode {
  let today = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let prevHigh = 0;
  let kept = 0;
  let prevLow = 0;
  let prevClose = 0;
  let invADXPeriod = 0;
  let prevMinusDM = 0;
  let prevPlusDM = 0;
  let prevTR = 0;
  let price = 0;
  let tempReal = 0;
  let diffP = 0;
  let diffM = 0;
  let minusSel = 0;
  let plusSel = 0;
  let minusDM1 = 0;
  let plusDM1 = 0;
  let sumDX = 0;
  let prevADX = 0;
  let plusDI = 0;
  let minusDI = 0;
  let heldMinusDM = 0;
  let heldPlusDM = 0;
  let heldTR = 0;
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
  if (optInADXPeriod === Core.INTEGER_DEFAULT) {
    optInADXPeriod = 14;
  } else if (optInADXPeriod < 2 || optInADXPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outPlusDI === outMinusDI) || (outPlusDI === outADX) || (outMinusDI === outADX)) {
    return RetCode.BAD_PARAM;
  }
  /* Every operation is the one ADX, PLUS_DI and MINUS_DI do, in their order: with
   * equal periods and sums started on the same bar, each output has their bits.
   */
  lookbackTotal = dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core);
  /* Adjust startIdx to account for the lookback period. */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  prevMinusDM = 0.0;
  prevPlusDM = 0.0;
  prevTR = 0.0;
  invADXPeriod = 1.0 / optInADXPeriod;
  kept = (optInTimePeriod - 1) / optInTimePeriod;
  today = startIdx - lookbackTotal;
  prevHigh = inHigh[today];
  prevLow = inLow[today];
  prevClose = inClose[today];
  i = optInTimePeriod - 1;
  while (i-- > 0) {
    today += 1;
    price = inHigh[today];
    diffP = price - prevHigh;
    /* Plus Delta */
    prevHigh = price;
    price = inLow[today];
    diffM = prevLow - price;
    /* Minus Delta */
    prevLow = price;
    /* Gate on the leg subtraction first, then on the sign: comparing diffM > diffP
     * directly, or testing the sign first, lets gcc thread the selects back into
     * branches. a-b > 0.0 is exactly a > b for any in-domain difference.
     */
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    prevMinusDM += minusDM1;
    prevPlusDM += plusDM1;
    let _true_range_0 = 0;
    let range_0 = prevHigh - prevLow;
    let tmp_0 = Math.abs(prevHigh - prevClose);
    if (tmp_0 > range_0) {
      range_0 = tmp_0;
    }
    tmp_0 = Math.abs(prevLow - prevClose);
    if (tmp_0 > range_0) {
      range_0 = tmp_0;
    }
    _true_range_0 = range_0;
    tempReal = _true_range_0;
    prevTR += tempReal;
    prevClose = inClose[today];
  }
  /* Add up the DX of the first ADX. */
  sumDX = 0.0;
  i = optInADXPeriod;
  while (i-- > 0) {
    today += 1;
    price = inHigh[today];
    diffP = price - prevHigh;
    /* Plus Delta */
    prevHigh = price;
    price = inLow[today];
    diffM = prevLow - price;
    /* Minus Delta */
    prevLow = price;
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * kept;
    prevPlusDM = heldPlusDM + plusDM1;
    let _true_range_1 = 0;
    let range_1 = prevHigh - prevLow;
    let tmp_1 = Math.abs(prevHigh - prevClose);
    if (tmp_1 > range_1) {
      range_1 = tmp_1;
    }
    tmp_1 = Math.abs(prevLow - prevClose);
    if (tmp_1 > range_1) {
      range_1 = tmp_1;
    }
    _true_range_1 = range_1;
    tempReal = _true_range_1;
    heldTR = prevTR * kept;
    prevTR = heldTR + tempReal;
    prevClose = inClose[today];
    /* The true range cancels in the DX. The DM total carries the quote unit, so it
     * is tested against the smallest normal double: a fixed band would zero an
     * instrument quoted below it, and under that double the ratio is rounding noise.
     */
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      sumDX += (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
    }
  }
  /* Calculate the first ADX */
  prevADX = (sumDX / optInADXPeriod);
  /* Skip the unstable period */
  i = lookbackTotal - (optInTimePeriod + optInADXPeriod - 1);
  while (i-- > 0) {
    today += 1;
    price = inHigh[today];
    diffP = price - prevHigh;
    /* Plus Delta */
    prevHigh = price;
    price = inLow[today];
    diffM = prevLow - price;
    /* Minus Delta */
    prevLow = price;
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * kept;
    prevPlusDM = heldPlusDM + plusDM1;
    let _true_range_2 = 0;
    let range_2 = prevHigh - prevLow;
    let tmp_2 = Math.abs(prevHigh - prevClose);
    if (tmp_2 > range_2) {
      range_2 = tmp_2;
    }
    tmp_2 = Math.abs(prevLow - prevClose);
    if (tmp_2 > range_2) {
      range_2 = tmp_2;
    }
    _true_range_2 = range_2;
    tempReal = _true_range_2;
    heldTR = prevTR * kept;
    prevTR = heldTR + tempReal;
    prevClose = inClose[today];
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
      prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
    }
  }
  /* The true-range sum and the DM total go under the smallest normal double on
   * different bars of a flat run: the DI lines answer 0 there, ADX holds.
   */
  plusDI = 0.0;
  minusDI = 0.0;
  if (prevTR >= 2.2250738585072014e-308) {
    plusDI = (100.0 * (prevPlusDM / prevTR));
    minusDI = (100.0 * (prevMinusDM / prevTR));
  }
  outPlusDI[0] = plusDI;
  outMinusDI[0] = minusDI;
  outADX[0] = prevADX;
  outIdx = 1;
  while (today < endIdx) {
    today += 1;
    price = inHigh[today];
    diffP = price - prevHigh;
    /* Plus Delta */
    prevHigh = price;
    price = inLow[today];
    diffM = prevLow - price;
    /* Minus Delta */
    prevLow = price;
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * kept;
    prevPlusDM = heldPlusDM + plusDM1;
    let _true_range_3 = 0;
    let range_3 = prevHigh - prevLow;
    let tmp_3 = Math.abs(prevHigh - prevClose);
    if (tmp_3 > range_3) {
      range_3 = tmp_3;
    }
    tmp_3 = Math.abs(prevLow - prevClose);
    if (tmp_3 > range_3) {
      range_3 = tmp_3;
    }
    _true_range_3 = range_3;
    tempReal = _true_range_3;
    heldTR = prevTR * kept;
    prevTR = heldTR + tempReal;
    prevClose = inClose[today];
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
      prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
    }
    plusDI = 0.0;
    minusDI = 0.0;
    if (prevTR >= 2.2250738585072014e-308) {
      plusDI = (100.0 * (prevPlusDM / prevTR));
      minusDI = (100.0 * (prevMinusDM / prevTR));
    }
    outPlusDI[outIdx] = plusDI;
    outMinusDI[outIdx] = minusDI;
    outADX[outIdx] = prevADX;
    outIdx += 1;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function dmiPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInADXPeriod: number,
  outPlusDI: Float64Array,
  outMinusDI: Float64Array,
  outADX: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DMI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DMI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DMI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInADXPeriod !== 'number' || (optInADXPeriod | 0) !== optInADXPeriod) {
    optInADXPeriod = requireInt32('DMI', 'adxPeriod', optInADXPeriod);
  }
  if (optInADXPeriod === 0) {
    optInADXPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DMI', startIdx, endIdx);
  }
  const guardLookback = dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DMI', PARAM_RANGES, optInTimePeriod, optInADXPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('DMI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('DMI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('DMI', 'prices.close', inClose, guardInLen);
  }
  if (!(outPlusDI instanceof Float64Array && outPlusDI.length >= guardOutLen && outPlusDI.length > 0 && Number.isInteger(outPlusDI.length))) {
    requireOutput('DMI', 'outPlusDi', outPlusDI, guardOutLen, Float64Array);
  }
  if (!(outMinusDI instanceof Float64Array && outMinusDI.length >= guardOutLen && outMinusDI.length > 0 && Number.isInteger(outMinusDI.length))) {
    requireOutput('DMI', 'outMinusDi', outMinusDI, guardOutLen, Float64Array);
  }
  if (!(outADX instanceof Float64Array && outADX.length >= guardOutLen && outADX.length > 0 && Number.isInteger(outADX.length))) {
    requireOutput('DMI', 'outAdx', outADX, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outPlusDI !== inHighF64 && overlaps(outPlusDI, inHighF64)) {
    if (overlapsPartly(outPlusDI, inHighF64)) {
      throw sharedMemory('DMI', 'outPlusDi', 'prices.high');
    }
    inHighBody = outPlusDI;
  }
  if (outPlusDI !== inLowF64 && overlaps(outPlusDI, inLowF64)) {
    if (overlapsPartly(outPlusDI, inLowF64)) {
      throw sharedMemory('DMI', 'outPlusDi', 'prices.low');
    }
    inLowBody = outPlusDI;
  }
  if (outPlusDI !== inCloseF64 && overlaps(outPlusDI, inCloseF64)) {
    if (overlapsPartly(outPlusDI, inCloseF64)) {
      throw sharedMemory('DMI', 'outPlusDi', 'prices.close');
    }
    inCloseBody = outPlusDI;
  }
  if (outMinusDI !== inHighF64 && overlaps(outMinusDI, inHighF64)) {
    if (overlapsPartly(outMinusDI, inHighF64)) {
      throw sharedMemory('DMI', 'outMinusDi', 'prices.high');
    }
    inHighBody = outMinusDI;
  }
  if (outMinusDI !== inLowF64 && overlaps(outMinusDI, inLowF64)) {
    if (overlapsPartly(outMinusDI, inLowF64)) {
      throw sharedMemory('DMI', 'outMinusDi', 'prices.low');
    }
    inLowBody = outMinusDI;
  }
  if (outMinusDI !== inCloseF64 && overlaps(outMinusDI, inCloseF64)) {
    if (overlapsPartly(outMinusDI, inCloseF64)) {
      throw sharedMemory('DMI', 'outMinusDi', 'prices.close');
    }
    inCloseBody = outMinusDI;
  }
  if (outADX !== inHighF64 && overlaps(outADX, inHighF64)) {
    if (overlapsPartly(outADX, inHighF64)) {
      throw sharedMemory('DMI', 'outAdx', 'prices.high');
    }
    inHighBody = outADX;
  }
  if (outADX !== inLowF64 && overlaps(outADX, inLowF64)) {
    if (overlapsPartly(outADX, inLowF64)) {
      throw sharedMemory('DMI', 'outAdx', 'prices.low');
    }
    inLowBody = outADX;
  }
  if (outADX !== inCloseF64 && overlaps(outADX, inCloseF64)) {
    if (overlapsPartly(outADX, inCloseF64)) {
      throw sharedMemory('DMI', 'outAdx', 'prices.close');
    }
    inCloseBody = outADX;
  }
  if (overlaps(outPlusDI, outMinusDI)) {
    throw sharedMemory('DMI', 'outPlusDi', 'outMinusDi');
  }
  if (overlaps(outPlusDI, outADX)) {
    throw sharedMemory('DMI', 'outPlusDi', 'outAdx');
  }
  if (overlaps(outMinusDI, outADX)) {
    throw sharedMemory('DMI', 'outMinusDi', 'outAdx');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = dmiImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInADXPeriod, outBegIdx, outNBElement, outPlusDI, outMinusDI, outADX);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DMI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Wilder's Directional Movement System in one call: +DI and -DI say which way the
 * market moves, ADX says how strong the trend is. +DI above -DI means upward
 * movement dominates, and the reverse for downward movement. A crossing of the two
 * lines is read as a change of direction. ADX rises with the strength of a trend
 * in either direction, and readings above 25 are commonly taken as trending.
 *
 * Formula and more info at
 * [ta-lib.org/functions/dmi](https://ta-lib.org/functions/dmi).
 *
 * **Notes**
 * - Wilder's original integer rounding is not applied.
 * - The outputs are in the order +DI, -DI, ADX. Some platforms return ADX first.
 * - With equal periods, and from the first bar of the series, the three lines are
 *   the values of `PLUS_DI`, `MINUS_DI` and `ADX`. They share one start, so the
 *   earlier bars `PLUS_DI` and `MINUS_DI` can answer are not returned.
 * - When `startIdx` is further into the series, +DI and -DI start their sums
 *   earlier than `PLUS_DI` and `MINUS_DI` do, because ADX needs those bars. The
 *   difference fades as the smoothing advances.
 * - The unstable periods are those of `PLUS_DI`, `MINUS_DI` and `ADX`, and the
 *   output starts where the last of the three would.
 * - While both smoothed directional movements are 0, DX is undefined and ADX keeps
 *   its previous value.
 *
 * `outPlusDi[k]` is the value at input bar `begIdx + k`; every output is exactly
 * as long as the number of values written, and nothing is padded. A range that
 * ends before {@link dmiLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link DmiOptions}.
 * @returns `begIdx` and the values; see {@link DmiResult}. Each output is a view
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
 * import { dmi } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outPlusDi,
 *   outMinusDi,
 *   outAdx,
 * } = dmi({ high, low, close }, { timePeriod: 14, adxPeriod: 14 });
 * console.log(outPlusDi.length + ' values from bar ' + begIdx + ':');
 * console.log('outPlusDi = [' + outPlusDi[0]?.toFixed(4) + ', ..., ' + outPlusDi[outPlusDi.length - 1]?.toFixed(4) + ']');
 * console.log('outMinusDi = [' + outMinusDi[0]?.toFixed(4) + ', ..., ' + outMinusDi[outMinusDi.length - 1]?.toFixed(4) + ']');
 * console.log('outAdx = [' + outAdx[0]?.toFixed(4) + ', ..., ' + outAdx[outAdx.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`adx`](https://ta-lib.org/functions/adx)
 * @see [`plusDi`](https://ta-lib.org/functions/plus_di)
 * @see [`minusDi`](https://ta-lib.org/functions/minus_di)
 * @see [`dx`](https://ta-lib.org/functions/dx)
 * @see [`adxr`](https://ta-lib.org/functions/adxr)
 * @see [`plusDm`](https://ta-lib.org/functions/plus_dm)
 * @see [`minusDm`](https://ta-lib.org/functions/minus_dm)
 * @see [`trange`](https://ta-lib.org/functions/trange)
 */
export function dmi(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: DmiOptions): DmiResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('DMI', 'prices', prices);
  }
  const o = dmiOptionsOf('DMI', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('DMI', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('DMI', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('DMI', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInADXPeriod = orDefault(o.adxPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DMI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outPlusDIArg = o.outPlusDi;
  const outMinusDIArg = o.outMinusDi;
  const outADXArg = o.outAdx;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DMI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DMI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DMI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInADXPeriod !== 'number' || (optInADXPeriod | 0) !== optInADXPeriod) {
    optInADXPeriod = requireInt32('DMI', 'adxPeriod', optInADXPeriod);
  }
  if (optInADXPeriod === 0) {
    optInADXPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DMI', startIdx, endIdx);
  }
  const guardLookback = dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DMI', PARAM_RANGES, optInTimePeriod, optInADXPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('DMI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('DMI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('DMI', 'prices.close', inClose, guardInLen);
  }
  if (outPlusDIArg !== undefined && !(outPlusDIArg instanceof Float64Array && outPlusDIArg.length >= guardOutLen && outPlusDIArg.length > 0 && Number.isInteger(outPlusDIArg.length))) {
    requireOutput('DMI', 'outPlusDi', outPlusDIArg, guardOutLen, Float64Array);
  }
  if (outMinusDIArg !== undefined && !(outMinusDIArg instanceof Float64Array && outMinusDIArg.length >= guardOutLen && outMinusDIArg.length > 0 && Number.isInteger(outMinusDIArg.length))) {
    requireOutput('DMI', 'outMinusDi', outMinusDIArg, guardOutLen, Float64Array);
  }
  if (outADXArg !== undefined && !(outADXArg instanceof Float64Array && outADXArg.length >= guardOutLen && outADXArg.length > 0 && Number.isInteger(outADXArg.length))) {
    requireOutput('DMI', 'outAdx', outADXArg, guardOutLen, Float64Array);
  }
  const outPlusDI = outPlusDIArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outPlusDIArg;
  const outMinusDI = outMinusDIArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMinusDIArg;
  const outADX = outADXArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outADXArg;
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
  if (outPlusDIArg !== undefined && inHighF64 === inHigh && outPlusDI !== inHighF64 && overlaps(outPlusDI, inHighF64)) {
    if (overlapsPartly(outPlusDI, inHighF64)) {
      throw sharedMemory('DMI', 'outPlusDi', 'prices.high');
    }
    inHighBody = outPlusDI;
  }
  if (outPlusDIArg !== undefined && inLowF64 === inLow && outPlusDI !== inLowF64 && overlaps(outPlusDI, inLowF64)) {
    if (overlapsPartly(outPlusDI, inLowF64)) {
      throw sharedMemory('DMI', 'outPlusDi', 'prices.low');
    }
    inLowBody = outPlusDI;
  }
  if (outPlusDIArg !== undefined && inCloseF64 === inClose && outPlusDI !== inCloseF64 && overlaps(outPlusDI, inCloseF64)) {
    if (overlapsPartly(outPlusDI, inCloseF64)) {
      throw sharedMemory('DMI', 'outPlusDi', 'prices.close');
    }
    inCloseBody = outPlusDI;
  }
  if (outMinusDIArg !== undefined && inHighF64 === inHigh && outMinusDI !== inHighF64 && overlaps(outMinusDI, inHighF64)) {
    if (overlapsPartly(outMinusDI, inHighF64)) {
      throw sharedMemory('DMI', 'outMinusDi', 'prices.high');
    }
    inHighBody = outMinusDI;
  }
  if (outMinusDIArg !== undefined && inLowF64 === inLow && outMinusDI !== inLowF64 && overlaps(outMinusDI, inLowF64)) {
    if (overlapsPartly(outMinusDI, inLowF64)) {
      throw sharedMemory('DMI', 'outMinusDi', 'prices.low');
    }
    inLowBody = outMinusDI;
  }
  if (outMinusDIArg !== undefined && inCloseF64 === inClose && outMinusDI !== inCloseF64 && overlaps(outMinusDI, inCloseF64)) {
    if (overlapsPartly(outMinusDI, inCloseF64)) {
      throw sharedMemory('DMI', 'outMinusDi', 'prices.close');
    }
    inCloseBody = outMinusDI;
  }
  if (outADXArg !== undefined && inHighF64 === inHigh && outADX !== inHighF64 && overlaps(outADX, inHighF64)) {
    if (overlapsPartly(outADX, inHighF64)) {
      throw sharedMemory('DMI', 'outAdx', 'prices.high');
    }
    inHighBody = outADX;
  }
  if (outADXArg !== undefined && inLowF64 === inLow && outADX !== inLowF64 && overlaps(outADX, inLowF64)) {
    if (overlapsPartly(outADX, inLowF64)) {
      throw sharedMemory('DMI', 'outAdx', 'prices.low');
    }
    inLowBody = outADX;
  }
  if (outADXArg !== undefined && inCloseF64 === inClose && outADX !== inCloseF64 && overlaps(outADX, inCloseF64)) {
    if (overlapsPartly(outADX, inCloseF64)) {
      throw sharedMemory('DMI', 'outAdx', 'prices.close');
    }
    inCloseBody = outADX;
  }
  if (outPlusDIArg !== undefined && outMinusDIArg !== undefined && overlaps(outPlusDI, outMinusDI)) {
    throw sharedMemory('DMI', 'outPlusDi', 'outMinusDi');
  }
  if (outPlusDIArg !== undefined && outADXArg !== undefined && overlaps(outPlusDI, outADX)) {
    throw sharedMemory('DMI', 'outPlusDi', 'outAdx');
  }
  if (outMinusDIArg !== undefined && outADXArg !== undefined && overlaps(outMinusDI, outADX)) {
    throw sharedMemory('DMI', 'outMinusDi', 'outAdx');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = dmiImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInADXPeriod, outBegIdx, outNBElement, outPlusDI, outMinusDI, outADX);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DMI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outPlusDi: count === outPlusDI.length ? outPlusDI : outPlusDI.subarray(0, count), outMinusDi: count === outMinusDI.length ? outMinusDI : outMinusDI.subarray(0, count), outAdx: count === outADX.length ? outADX : outADX.subarray(0, count) };
}
