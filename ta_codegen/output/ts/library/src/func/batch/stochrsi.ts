// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  PP       Peter Pudaite
 *  AA       Andrew Atkinson
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120802 MF   Template creation.
 *  101103 PP   Initial creation of code.
 *  112603 MF   Add independent control to the RSI period.
 *  020605 AA   Fix #1117656. NULL pointer assignement.
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { rsiLookbackPositional } from '../shared/rsi.ts';
import { rsiPositional } from '../batch/rsi.ts';
import { stochfLookbackPositional } from '../shared/stochf.ts';
import { stochfPositional } from '../batch/stochf.ts';
import { PARAM_RANGES, stochrsiLookbackPositional, stochrsiOptionsOf } from '../shared/stochrsi.ts';
import type { StochrsiOptions, StochrsiResult, stochrsiLookback } from '../shared/stochrsi.ts';

let stochrsi_tempRSIBuffer_slot: Float64Array | null = null;

/** @internal */
export function stochrsiImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInFastK_Period: number,
  optInFastD_Period: number,
  optInFastD_MAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outFastK: Float64Array,
  outFastD: Float64Array,
): RetCode {
  let tempRSIBuffer!: Float64Array;
  let retCode: RetCode = RetCode.SUCCESS;
  let lookbackTotal = 0;
  let lookbackSTOCHF = 0;
  let tempArraySize = 0;
  const outBegIdx1 = new MInteger();
  const outBegIdx2 = new MInteger();
  const outNbElement1 = new MInteger();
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
  /* Stochastic RSI
   *
   * Reference: "Stochastic RSI and Dynamic Momentum Index"
   *            by Tushar Chande and Stanley Kroll
   *            Stock&Commodities V.11:5 (189-199)
   *
   * The TA-Lib version offer flexibility beyond what is explain
   * in the Stock&Commodities article.
   *
   * To calculate the "Unsmoothed stochastic RSI" with symetry like
   * explain in the article, keep the optInTimePeriod and optInFastK_Period
   * equal. Example:
   *
   *    unsmoothed stoch RSI 14 : optInTimePeriod   = 14
   *                              optInFastK_Period = 14
   *                              optInFastD_Period = 'x'
   *
   * The outFastK is the unsmoothed RSI discuss in the article.
   *
   * You can set the optInFastD_Period to smooth the RSI. The smooth
   * version will be found in outFastD. The outFastK will still contain
   * the unsmoothed stoch RSI. If you do not care about the smoothing of
   * the StochRSI, just leave optInFastD_Period to 1 and ignore outFastD.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackSTOCHF = stochfLookbackPositional(optInFastK_Period, optInFastD_Period, (optInFastD_MAType as MAType), core);
  lookbackTotal = rsiLookbackPositional(optInTimePeriod, core) + lookbackSTOCHF;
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
  tempArraySize = endIdx - startIdx + 1 + lookbackSTOCHF;
  tempRSIBuffer = scratchF64(stochrsi_tempRSIBuffer_slot, tempArraySize);
  stochrsi_tempRSIBuffer_slot = null;
  const _xr0 = rsiPositional(startIdx - lookbackSTOCHF, endIdx, inReal, optInTimePeriod, tempRSIBuffer, core);
  outBegIdx1.value = _xr0.begIdx;
  outNbElement1.value = _xr0.count;
  retCode = RetCode.SUCCESS;
  if (outNbElement1.value === 0) {
    stochrsi_tempRSIBuffer_slot = keepScratch(stochrsi_tempRSIBuffer_slot, tempRSIBuffer);
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return retCode;
  }
  const _xr1 = stochfPositional(0, tempArraySize - 1, tempRSIBuffer, tempRSIBuffer, tempRSIBuffer, optInFastK_Period, optInFastD_Period, (optInFastD_MAType as MAType), outFastK, outFastD, core);
  outBegIdx2.value = _xr1.begIdx;
  outNBElement.value = _xr1.count;
  retCode = RetCode.SUCCESS;
  stochrsi_tempRSIBuffer_slot = keepScratch(stochrsi_tempRSIBuffer_slot, tempRSIBuffer);
  if (outNBElement.value === 0) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return retCode;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function stochrsiPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInFastK_Period: number,
  optInFastD_Period: number,
  optInFastD_MAType: MAType | typeof Core.INTEGER_DEFAULT,
  outFastK: Float64Array,
  outFastD: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STOCHRSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STOCHRSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('STOCHRSI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('STOCHRSI', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInFastD_Period !== 'number' || (optInFastD_Period | 0) !== optInFastD_Period) {
    optInFastD_Period = requireInt32('STOCHRSI', 'fastDPeriod', optInFastD_Period);
  }
  if (optInFastD_Period === 0) {
    optInFastD_Period = 0;
  }
  if (typeof optInFastD_MAType !== 'number' || (optInFastD_MAType | 0) !== optInFastD_MAType) {
    optInFastD_MAType = requireInt32('STOCHRSI', 'fastDMaType', optInFastD_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInFastD_MAType === 0) {
    optInFastD_MAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STOCHRSI', startIdx, endIdx);
  }
  const guardLookback = stochrsiLookbackPositional(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('STOCHRSI', PARAM_RANGES, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('STOCHRSI', 'real', inReal, guardInLen);
  }
  if (!(outFastK instanceof Float64Array && outFastK.length >= guardOutLen && outFastK.length > 0 && Number.isInteger(outFastK.length))) {
    requireOutput('STOCHRSI', 'outFastK', outFastK, guardOutLen, Float64Array);
  }
  if (!(outFastD instanceof Float64Array && outFastD.length >= guardOutLen && outFastD.length > 0 && Number.isInteger(outFastD.length))) {
    requireOutput('STOCHRSI', 'outFastD', outFastD, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outFastK !== inRealF64 && overlaps(outFastK, inRealF64)) {
    if (overlapsPartly(outFastK, inRealF64)) {
      throw sharedMemory('STOCHRSI', 'outFastK', 'real');
    }
    inRealBody = outFastK;
  }
  if (outFastD !== inRealF64 && overlaps(outFastD, inRealF64)) {
    if (overlapsPartly(outFastD, inRealF64)) {
      throw sharedMemory('STOCHRSI', 'outFastD', 'real');
    }
    inRealBody = outFastD;
  }
  if (overlaps(outFastK, outFastD)) {
    throw sharedMemory('STOCHRSI', 'outFastK', 'outFastD');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stochrsiImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx, outNBElement, outFastK, outFastD);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STOCHRSI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Applies the Fast Stochastic (STOCHF) oscillator to an RSI series instead of
 * price, measuring where RSI sits within its recent min/max range. Oscillates
 * 0-100; high = RSI near its recent top, low = near its recent bottom.
 *
 * Formula and more info at
 * [ta-lib.org/functions/stochrsi](https://ta-lib.org/functions/stochrsi).
 *
 * **Notes**
 * - To reproduce the original article's unsmoothed Stochastic RSI, set the RSI
 *   period equal to the %K period and read the raw %K output.
 * - When the RSI's recent range is zero, %K is 0/0 and takes the neutral 50,
 *   whatever the level of the RSI: a price that rises on every bar holds the RSI
 *   at 100 and %K at 50. Up to 0.8.4 it was 0, which was wrongly read as oversold.
 *
 * `outFastK[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link stochrsiLookback} is a success with empty outputs.
 *
 * @param real - Source series fed into the RSI calculation.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link StochrsiOptions}.
 * @returns `begIdx` and the values; see {@link StochrsiResult}. Each output is a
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
 * import { MAType, stochrsi } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outFastK, outFastD } = stochrsi(series, {
 *   timePeriod: 14,
 *   fastKPeriod: 5,
 *   fastDPeriod: 3,
 *   fastDMaType: MAType.SMA,
 * });
 * console.log(outFastK.length + ' values from bar ' + begIdx + ':');
 * console.log('outFastK = [' + outFastK[0]?.toFixed(4) + ', ..., ' + outFastK[outFastK.length - 1]?.toFixed(4) + ']');
 * console.log('outFastD = [' + outFastD[0]?.toFixed(4) + ', ..., ' + outFastD[outFastD.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`rsi`](https://ta-lib.org/functions/rsi)
 * @see [`stochf`](https://ta-lib.org/functions/stochf)
 * @see [`stoch`](https://ta-lib.org/functions/stoch)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 */
export function stochrsi(real: ArrayLike<number>, options?: StochrsiOptions): StochrsiResult {
  const o = stochrsiOptionsOf('STOCHRSI', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('STOCHRSI', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInFastK_Period = orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT);
  let optInFastD_Period = orDefault(o.fastDPeriod, Core.INTEGER_DEFAULT);
  let optInFastD_MAType = orDefault(o.fastDMaType, Core.INTEGER_DEFAULT);
  const core = coreOf('STOCHRSI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outFastKArg = o.outFastK;
  const outFastDArg = o.outFastD;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('STOCHRSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('STOCHRSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('STOCHRSI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('STOCHRSI', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInFastD_Period !== 'number' || (optInFastD_Period | 0) !== optInFastD_Period) {
    optInFastD_Period = requireInt32('STOCHRSI', 'fastDPeriod', optInFastD_Period);
  }
  if (optInFastD_Period === 0) {
    optInFastD_Period = 0;
  }
  if (typeof optInFastD_MAType !== 'number' || (optInFastD_MAType | 0) !== optInFastD_MAType) {
    optInFastD_MAType = requireInt32('STOCHRSI', 'fastDMaType', optInFastD_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInFastD_MAType === 0) {
    optInFastD_MAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('STOCHRSI', startIdx, endIdx);
  }
  const guardLookback = stochrsiLookbackPositional(optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('STOCHRSI', PARAM_RANGES, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('STOCHRSI', 'real', inReal, guardInLen);
  }
  if (outFastKArg !== undefined && !(outFastKArg instanceof Float64Array && outFastKArg.length >= guardOutLen && outFastKArg.length > 0 && Number.isInteger(outFastKArg.length))) {
    requireOutput('STOCHRSI', 'outFastK', outFastKArg, guardOutLen, Float64Array);
  }
  if (outFastDArg !== undefined && !(outFastDArg instanceof Float64Array && outFastDArg.length >= guardOutLen && outFastDArg.length > 0 && Number.isInteger(outFastDArg.length))) {
    requireOutput('STOCHRSI', 'outFastD', outFastDArg, guardOutLen, Float64Array);
  }
  const outFastK = outFastKArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outFastKArg;
  const outFastD = outFastDArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outFastDArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outFastKArg !== undefined && inRealF64 === inReal && outFastK !== inRealF64 && overlaps(outFastK, inRealF64)) {
    if (overlapsPartly(outFastK, inRealF64)) {
      throw sharedMemory('STOCHRSI', 'outFastK', 'real');
    }
    inRealBody = outFastK;
  }
  if (outFastDArg !== undefined && inRealF64 === inReal && outFastD !== inRealF64 && overlaps(outFastD, inRealF64)) {
    if (overlapsPartly(outFastD, inRealF64)) {
      throw sharedMemory('STOCHRSI', 'outFastD', 'real');
    }
    inRealBody = outFastD;
  }
  if (outFastKArg !== undefined && outFastDArg !== undefined && overlaps(outFastK, outFastD)) {
    throw sharedMemory('STOCHRSI', 'outFastK', 'outFastD');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = stochrsiImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInFastK_Period, optInFastD_Period, optInFastD_MAType, outBegIdx, outNBElement, outFastK, outFastD);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('STOCHRSI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outFastK: count === outFastK.length ? outFastK : outFastK.subarray(0, count), outFastD: count === outFastD.length ? outFastD : outFastD.subarray(0, count) };
}
