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
 *  083126 MF,CC  First version (issue #273).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  122426 MF,CC  Fix #762. A price that has not moved is on all three bands.
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { atrPositional } from '../batch/atr.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { emaPositional } from '../batch/ema.ts';
import { typpricePositional } from '../batch/typprice.ts';
import { PARAM_RANGES, kcLookbackPositional, kcOptionsOf } from '../shared/kc.ts';
import type { KcOptions, KcResult, kcLookback } from '../shared/kc.ts';

let kc_tempATR_slot: Float64Array | null = null;
let kc_tempTP_slot: Float64Array | null = null;

/** @internal */
export function kcImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  optInATRPeriod: number,
  optInNbDev: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): RetCode {
  if (!(inHigh.length + inLow.length + inClose.length + outRealUpperBand.length + outRealMiddleBand.length + outRealLowerBand.length >= 0)) {
    return RetCode.BAD_PARAM;
  }
  let retCode: RetCode = RetCode.SUCCESS;
  let i = 0;
  let j = 0;
  let nbElement = 0;
  let rangeStep = 0;
  let lookbackTotal = 0;
  let emaLookback = 0;
  let tpStartIdx = 0;
  const tempBegIdx = new MInteger();
  const tempNbElement = new MInteger();
  const atrBegIdx = new MInteger();
  let tempReal = 0;
  let middle = 0;
  let nbDev = 0;
  let tempTP!: Float64Array;
  let tempMid!: Float64Array;
  let tempATR!: Float64Array;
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
  if (optInATRPeriod === Core.INTEGER_DEFAULT) {
    optInATRPeriod = 10;
  } else if (optInATRPeriod < 1 || optInATRPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDev === Core.REAL_DEFAULT) {
    optInNbDev = 2.0;
  } else if ((optInNbDev = +optInNbDev, !(optInNbDev >= Core.REAL_MIN && optInNbDev <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if ((outRealUpperBand === outRealMiddleBand) || (outRealUpperBand === outRealLowerBand) || (outRealMiddleBand === outRealLowerBand)) {
    return RetCode.BAD_PARAM;
  }
  emaLookback = emaLookbackPositional(optInTimePeriod, core);
  lookbackTotal = kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core);
  /* Nothing to produce: the range ends before the lookback. Return before
   * touching anything, so that a caller-supplied input which stops short of
   * endIdx is never read past its end.
   */
  if (lookbackTotal > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Each leg is the shipped function over this range, so nothing here
   * over-warms the shorter one: a caller who
   * wants the band converged sets TA_FUNC_UNST_ATR, exactly as they would when
   * calling TA_ATR directly. The typical price is a derived input, so it is
   * materialized only over the window the moving average reads.
   */
  /* The first-bar seed: the typical price starts on bar 0 so the moving
   * average seeds there, and is entered at startIdx itself.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    tpStartIdx = 0;
    emaLookback = startIdx;
  } else {
    tpStartIdx = startIdx - emaLookback;
  }
  tempTP = scratchF64(kc_tempTP_slot, endIdx - tpStartIdx + 1);
  kc_tempTP_slot = null;
  tempATR = scratchF64(kc_tempATR_slot, endIdx - startIdx + 1);
  kc_tempATR_slot = null;
  const _xr0 = typpricePositional(tpStartIdx, endIdx, inHigh, inLow, inClose, tempTP, core);
  tempBegIdx.value = _xr0.begIdx;
  tempNbElement.value = _xr0.count;
  retCode = RetCode.SUCCESS;
  const _xr1 = atrPositional(startIdx, endIdx, inHigh, inLow, inClose, optInATRPeriod, tempATR, core);
  atrBegIdx.value = _xr1.begIdx;
  tempNbElement.value = _xr1.count;
  retCode = RetCode.SUCCESS;
  /* The search below reads the close, so the average does not go into the output
   * that is it.
   */
  if ((inClose === outRealMiddleBand)) {
    tempMid = tempTP;
  } else {
    tempMid = outRealMiddleBand;
  }
  /* tempTP is bar-tpStartIdx relative, where startIdx is emaLookback under
   * either seed: the moving average's first output lands where the ATR's is.
   */
  const _xr2 = emaPositional(emaLookback, endIdx - tpStartIdx, tempTP, optInTimePeriod, tempMid, core);
  outBegIdx.value = _xr2.begIdx;
  outNBElement.value = _xr2.count;
  retCode = RetCode.SUCCESS;
  if (outNBElement.value === 0) {
    kc_tempTP_slot = keepScratch(kc_tempTP_slot, tempTP);
    kc_tempATR_slot = keepScratch(kc_tempATR_slot, tempATR);
    outNBElement.value = 0;
    return retCode;
  }
  outBegIdx.value = startIdx;
  /* Bands of no width, no range left and the average within rounding of the
   * close: the price has not moved, and the bands are on it (#762). An average
   * still catching up is not within rounding, and stays. The range fades by at
   * most half a bar from a period of 2 up, so one bar in 16 tells whether the
   * next 15 can be there.
   */
  rangeStep = (optInATRPeriod > 1) ? 16 : 1;
  i = 0;
  while (i < outNBElement.value) {
    if (tempATR[i] <= 1e-9 * Math.abs(tempMid[i])) {
      for (j = i; j < outNBElement.value && (j < i + rangeStep || tempATR[j] <= 1e-14 * Math.abs(tempMid[j])); j += 1) {
        if (tempATR[j] <= 1e-14 * Math.abs(tempMid[j])) {
          middle = tempMid[j];
          tempReal = tempATR[j] * optInNbDev;
          if (middle + tempReal === middle - tempReal && Math.abs(middle - inClose[atrBegIdx.value + j]) <= 4e-12 * Math.abs(inClose[atrBegIdx.value + j])) {
            tempMid[j] = inClose[atrBegIdx.value + j];
            tempATR[j] = 0.0;
          }
        }
      }
      i = j;
    } else {
      i += rangeStep;
    }
  }
  if (!(tempMid === outRealMiddleBand)) {
    outRealMiddleBand.set(tempMid.subarray(0, outNBElement.value), 0);
  }
  /* Read once: RyuJIT otherwise reloads both from the stack on every bar. */
  nbElement = outNBElement.value;
  nbDev = optInNbDev;
  for (i = 0; i < nbElement; i += 1) {
    middle = outRealMiddleBand[i];
    tempReal = tempATR[i] * nbDev;
    outRealUpperBand[i] = middle + tempReal;
    outRealLowerBand[i] = middle - tempReal;
  }
  kc_tempTP_slot = keepScratch(kc_tempTP_slot, tempTP);
  kc_tempATR_slot = keepScratch(kc_tempATR_slot, tempATR);
  return RetCode.SUCCESS;
}

/** @internal */
export function kcPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInATRPeriod: number,
  optInNbDev: number,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('KC', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInATRPeriod !== 'number' || (optInATRPeriod | 0) !== optInATRPeriod) {
    optInATRPeriod = requireInt32('KC', 'atrPeriod', optInATRPeriod);
  }
  if (optInATRPeriod === 0) {
    optInATRPeriod = 0;
  }
  if (typeof optInNbDev !== 'number') {
    optInNbDev = requireReal('KC', 'nbDev', optInNbDev);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KC', startIdx, endIdx);
  }
  const guardLookback = kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core);
  if (guardLookback < 0) {
    throw rejectedParams('KC', PARAM_RANGES, optInTimePeriod, optInATRPeriod, optInNbDev);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('KC', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('KC', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('KC', 'prices.close', inClose, guardInLen);
  }
  if (!(outRealUpperBand instanceof Float64Array && outRealUpperBand.length >= guardOutLen && outRealUpperBand.length > 0 && Number.isInteger(outRealUpperBand.length))) {
    requireOutput('KC', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  }
  if (!(outRealMiddleBand instanceof Float64Array && outRealMiddleBand.length >= guardOutLen && outRealMiddleBand.length > 0 && Number.isInteger(outRealMiddleBand.length))) {
    requireOutput('KC', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  }
  if (!(outRealLowerBand instanceof Float64Array && outRealLowerBand.length >= guardOutLen && outRealLowerBand.length > 0 && Number.isInteger(outRealLowerBand.length))) {
    requireOutput('KC', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outRealUpperBand !== inHighF64 && overlaps(outRealUpperBand, inHighF64)) {
    if (overlapsPartly(outRealUpperBand, inHighF64)) {
      throw sharedMemory('KC', 'outUpperBand', 'prices.high');
    }
    inHighBody = outRealUpperBand;
  }
  if (outRealUpperBand !== inLowF64 && overlaps(outRealUpperBand, inLowF64)) {
    if (overlapsPartly(outRealUpperBand, inLowF64)) {
      throw sharedMemory('KC', 'outUpperBand', 'prices.low');
    }
    inLowBody = outRealUpperBand;
  }
  if (outRealUpperBand !== inCloseF64 && overlaps(outRealUpperBand, inCloseF64)) {
    if (overlapsPartly(outRealUpperBand, inCloseF64)) {
      throw sharedMemory('KC', 'outUpperBand', 'prices.close');
    }
    inCloseBody = outRealUpperBand;
  }
  if (outRealMiddleBand !== inHighF64 && overlaps(outRealMiddleBand, inHighF64)) {
    if (overlapsPartly(outRealMiddleBand, inHighF64)) {
      throw sharedMemory('KC', 'outMiddleBand', 'prices.high');
    }
    inHighBody = outRealMiddleBand;
  }
  if (outRealMiddleBand !== inLowF64 && overlaps(outRealMiddleBand, inLowF64)) {
    if (overlapsPartly(outRealMiddleBand, inLowF64)) {
      throw sharedMemory('KC', 'outMiddleBand', 'prices.low');
    }
    inLowBody = outRealMiddleBand;
  }
  if (outRealMiddleBand !== inCloseF64 && overlaps(outRealMiddleBand, inCloseF64)) {
    if (overlapsPartly(outRealMiddleBand, inCloseF64)) {
      throw sharedMemory('KC', 'outMiddleBand', 'prices.close');
    }
    inCloseBody = outRealMiddleBand;
  }
  if (outRealLowerBand !== inHighF64 && overlaps(outRealLowerBand, inHighF64)) {
    if (overlapsPartly(outRealLowerBand, inHighF64)) {
      throw sharedMemory('KC', 'outLowerBand', 'prices.high');
    }
    inHighBody = outRealLowerBand;
  }
  if (outRealLowerBand !== inLowF64 && overlaps(outRealLowerBand, inLowF64)) {
    if (overlapsPartly(outRealLowerBand, inLowF64)) {
      throw sharedMemory('KC', 'outLowerBand', 'prices.low');
    }
    inLowBody = outRealLowerBand;
  }
  if (outRealLowerBand !== inCloseF64 && overlaps(outRealLowerBand, inCloseF64)) {
    if (overlapsPartly(outRealLowerBand, inCloseF64)) {
      throw sharedMemory('KC', 'outLowerBand', 'prices.close');
    }
    inCloseBody = outRealLowerBand;
  }
  if (overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('KC', 'outUpperBand', 'outMiddleBand');
  }
  if (overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('KC', 'outUpperBand', 'outLowerBand');
  }
  if (overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('KC', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kcImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInATRPeriod, optInNbDev, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KC', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Keltner Channels: three overlap lines around price. The centre line is an
 * exponential moving average of the typical price; the outer bands sit a multiple
 * of the Average True Range above and below it. The band width tracks volatility,
 * so the channel widens in fast markets and narrows in quiet ones.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kc](https://ta-lib.org/functions/kc).
 *
 * **Notes**
 * - Several incompatible indicators are published under the name "Keltner
 *   Channel", disagreeing by percent rather than by rounding. This is the
 *   typical-price centre line with a Wilder-smoothed Average True Range band, the
 *   form implemented by TTR and ta4j.
 * - Chester Keltner's 1960 original smooths the typical price with a simple moving
 *   average and takes the band from the plain daily range; the widely charted
 *   modern variant centres on the close instead. Expect a visible difference
 *   against a package plotting either.
 * - TTR ties the Average True Range period to the centre line's period. Here the
 *   two are independent, so the band width can be tuned separately.
 * - The centre line and the band are separate recursions, each with its own
 *   warm-up. They are entered at their own lookbacks, so a caller who wants either
 *   one converged sets that function's unstable period — `FuncUnstId.EMA` for the
 *   centre line, `FuncUnstId.ATR` for the band.
 *
 * `outUpperBand[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link kcLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link KcOptions}.
 * @returns `begIdx` and the values; see {@link KcResult}. Each output is a view of
 *   its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type, two buffers sharing memory or a buffer sharing memory with a
 *   `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { kc } from 'ta-lib';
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
 * } = kc({ high, low, close }, { timePeriod: 20, atrPeriod: 10, nbDev: 2 });
 * console.log(outUpperBand.length + ' values from bar ' + begIdx + ':');
 * console.log('outUpperBand = [' + outUpperBand[0]?.toFixed(4) + ', ..., ' + outUpperBand[outUpperBand.length - 1]?.toFixed(4) + ']');
 * console.log('outMiddleBand = [' + outMiddleBand[0]?.toFixed(4) + ', ..., ' + outMiddleBand[outMiddleBand.length - 1]?.toFixed(4) + ']');
 * console.log('outLowerBand = [' + outLowerBand[0]?.toFixed(4) + ', ..., ' + outLowerBand[outLowerBand.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`typprice`](https://ta-lib.org/functions/typprice)
 * @see [`bbands`](https://ta-lib.org/functions/bbands)
 * @see [`accbands`](https://ta-lib.org/functions/accbands)
 */
export function kc(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: KcOptions): KcResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('KC', 'prices', prices);
  }
  const o = kcOptionsOf('KC', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('KC', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('KC', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('KC', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInATRPeriod = orDefault(o.atrPeriod, Core.INTEGER_DEFAULT);
  let optInNbDev = orDefault(o.nbDev, Core.REAL_DEFAULT);
  const core = coreOf('KC', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealUpperBandArg = o.outUpperBand;
  const outRealMiddleBandArg = o.outMiddleBand;
  const outRealLowerBandArg = o.outLowerBand;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('KC', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInATRPeriod !== 'number' || (optInATRPeriod | 0) !== optInATRPeriod) {
    optInATRPeriod = requireInt32('KC', 'atrPeriod', optInATRPeriod);
  }
  if (optInATRPeriod === 0) {
    optInATRPeriod = 0;
  }
  if (typeof optInNbDev !== 'number') {
    optInNbDev = requireReal('KC', 'nbDev', optInNbDev);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KC', startIdx, endIdx);
  }
  const guardLookback = kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core);
  if (guardLookback < 0) {
    throw rejectedParams('KC', PARAM_RANGES, optInTimePeriod, optInATRPeriod, optInNbDev);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('KC', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('KC', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('KC', 'prices.close', inClose, guardInLen);
  }
  if (outRealUpperBandArg !== undefined && !(outRealUpperBandArg instanceof Float64Array && outRealUpperBandArg.length >= guardOutLen && outRealUpperBandArg.length > 0 && Number.isInteger(outRealUpperBandArg.length))) {
    requireOutput('KC', 'outUpperBand', outRealUpperBandArg, guardOutLen, Float64Array);
  }
  if (outRealMiddleBandArg !== undefined && !(outRealMiddleBandArg instanceof Float64Array && outRealMiddleBandArg.length >= guardOutLen && outRealMiddleBandArg.length > 0 && Number.isInteger(outRealMiddleBandArg.length))) {
    requireOutput('KC', 'outMiddleBand', outRealMiddleBandArg, guardOutLen, Float64Array);
  }
  if (outRealLowerBandArg !== undefined && !(outRealLowerBandArg instanceof Float64Array && outRealLowerBandArg.length >= guardOutLen && outRealLowerBandArg.length > 0 && Number.isInteger(outRealLowerBandArg.length))) {
    requireOutput('KC', 'outLowerBand', outRealLowerBandArg, guardOutLen, Float64Array);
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
      throw sharedMemory('KC', 'outUpperBand', 'prices.high');
    }
    inHighBody = outRealUpperBand;
  }
  if (outRealUpperBandArg !== undefined && inLowF64 === inLow && outRealUpperBand !== inLowF64 && overlaps(outRealUpperBand, inLowF64)) {
    if (overlapsPartly(outRealUpperBand, inLowF64)) {
      throw sharedMemory('KC', 'outUpperBand', 'prices.low');
    }
    inLowBody = outRealUpperBand;
  }
  if (outRealUpperBandArg !== undefined && inCloseF64 === inClose && outRealUpperBand !== inCloseF64 && overlaps(outRealUpperBand, inCloseF64)) {
    if (overlapsPartly(outRealUpperBand, inCloseF64)) {
      throw sharedMemory('KC', 'outUpperBand', 'prices.close');
    }
    inCloseBody = outRealUpperBand;
  }
  if (outRealMiddleBandArg !== undefined && inHighF64 === inHigh && outRealMiddleBand !== inHighF64 && overlaps(outRealMiddleBand, inHighF64)) {
    if (overlapsPartly(outRealMiddleBand, inHighF64)) {
      throw sharedMemory('KC', 'outMiddleBand', 'prices.high');
    }
    inHighBody = outRealMiddleBand;
  }
  if (outRealMiddleBandArg !== undefined && inLowF64 === inLow && outRealMiddleBand !== inLowF64 && overlaps(outRealMiddleBand, inLowF64)) {
    if (overlapsPartly(outRealMiddleBand, inLowF64)) {
      throw sharedMemory('KC', 'outMiddleBand', 'prices.low');
    }
    inLowBody = outRealMiddleBand;
  }
  if (outRealMiddleBandArg !== undefined && inCloseF64 === inClose && outRealMiddleBand !== inCloseF64 && overlaps(outRealMiddleBand, inCloseF64)) {
    if (overlapsPartly(outRealMiddleBand, inCloseF64)) {
      throw sharedMemory('KC', 'outMiddleBand', 'prices.close');
    }
    inCloseBody = outRealMiddleBand;
  }
  if (outRealLowerBandArg !== undefined && inHighF64 === inHigh && outRealLowerBand !== inHighF64 && overlaps(outRealLowerBand, inHighF64)) {
    if (overlapsPartly(outRealLowerBand, inHighF64)) {
      throw sharedMemory('KC', 'outLowerBand', 'prices.high');
    }
    inHighBody = outRealLowerBand;
  }
  if (outRealLowerBandArg !== undefined && inLowF64 === inLow && outRealLowerBand !== inLowF64 && overlaps(outRealLowerBand, inLowF64)) {
    if (overlapsPartly(outRealLowerBand, inLowF64)) {
      throw sharedMemory('KC', 'outLowerBand', 'prices.low');
    }
    inLowBody = outRealLowerBand;
  }
  if (outRealLowerBandArg !== undefined && inCloseF64 === inClose && outRealLowerBand !== inCloseF64 && overlaps(outRealLowerBand, inCloseF64)) {
    if (overlapsPartly(outRealLowerBand, inCloseF64)) {
      throw sharedMemory('KC', 'outLowerBand', 'prices.close');
    }
    inCloseBody = outRealLowerBand;
  }
  if (outRealUpperBandArg !== undefined && outRealMiddleBandArg !== undefined && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('KC', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('KC', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('KC', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kcImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInATRPeriod, optInNbDev, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KC', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outUpperBand: count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, count), outMiddleBand: count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, count), outLowerBand: count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, count) };
}
