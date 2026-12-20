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
 *  110726 MF,CC  First version (issue #584).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { medpricePositional } from '../batch/medprice.ts';
import { rmaPositional } from '../batch/rma.ts';
import { PARAM_RANGES, alligatorLookbackPositional, alligatorOptionsOf } from '../shared/alligator.ts';
import type { AlligatorOptions, AlligatorResult, alligatorLookback } from '../shared/alligator.ts';

let alligator_tempMP_slot: Float64Array | null = null;

/** @internal */
export function alligatorImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outJaw: Float64Array,
  outTeeth: Float64Array,
  outLips: Float64Array,
): RetCode {
  let retCode: RetCode = RetCode.SUCCESS;
  let lookbackTotal = 0;
  let mpStartIdx = 0;
  const tempBegIdx = new MInteger();
  const tempNbElement = new MInteger();
  let tempMP!: Float64Array;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInJawPeriod === Core.INTEGER_DEFAULT) {
    optInJawPeriod = 13;
  } else if (optInJawPeriod < 1 || optInJawPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInJawShift === Core.INTEGER_DEFAULT) {
    optInJawShift = 8;
  } else if (optInJawShift < 0 || optInJawShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTeethPeriod === Core.INTEGER_DEFAULT) {
    optInTeethPeriod = 8;
  } else if (optInTeethPeriod < 1 || optInTeethPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTeethShift === Core.INTEGER_DEFAULT) {
    optInTeethShift = 5;
  } else if (optInTeethShift < 0 || optInTeethShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInLipsPeriod === Core.INTEGER_DEFAULT) {
    optInLipsPeriod = 5;
  } else if (optInLipsPeriod < 1 || optInLipsPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInLipsShift === Core.INTEGER_DEFAULT) {
    optInLipsShift = 3;
  } else if (optInLipsShift < 0 || optInLipsShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outJaw === outTeeth) || (outJaw === outLips) || (outTeeth === outLips)) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  /* Return before touching anything, so that an input which stops short of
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
  mpStartIdx = startIdx - lookbackTotal;
  tempMP = scratchF64(alligator_tempMP_slot, endIdx - mpStartIdx + 1);
  alligator_tempMP_slot = null;
  /* Every price is consumed here, before any output is written: an output
   * may be aliased onto inHigh or inLow.
   */
  const _xr0 = medpricePositional(mpStartIdx, endIdx, inHigh, inLow, tempMP, core);
  tempBegIdx.value = _xr0.begIdx;
  tempNbElement.value = _xr0.count;
  retCode = RetCode.SUCCESS;
  /* Each leg is entered at startIdx (local index lookbackTotal) and seeds at
   * its OWN lookback before it, so each is exactly TA_RMA over the bars it
   * reads and no leg moves when another leg's period changes. A caller who
   * wants the short legs converged sets TA_FUNC_UNST_RMA.
   */
  const _xr1 = rmaPositional(lookbackTotal, endIdx - mpStartIdx, tempMP, optInJawPeriod, outJaw, core);
  tempBegIdx.value = _xr1.begIdx;
  tempNbElement.value = _xr1.count;
  retCode = RetCode.SUCCESS;
  if (tempNbElement.value === 0) {
    alligator_tempMP_slot = keepScratch(alligator_tempMP_slot, tempMP);
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return retCode;
  }
  const _xr2 = rmaPositional(lookbackTotal, endIdx - mpStartIdx, tempMP, optInTeethPeriod, outTeeth, core);
  tempBegIdx.value = _xr2.begIdx;
  tempNbElement.value = _xr2.count;
  retCode = RetCode.SUCCESS;
  if (tempNbElement.value === 0) {
    alligator_tempMP_slot = keepScratch(alligator_tempMP_slot, tempMP);
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return retCode;
  }
  const _xr3 = rmaPositional(lookbackTotal, endIdx - mpStartIdx, tempMP, optInLipsPeriod, outLips, core);
  tempBegIdx.value = _xr3.begIdx;
  tempNbElement.value = _xr3.count;
  retCode = RetCode.SUCCESS;
  if (tempNbElement.value === 0) {
    alligator_tempMP_slot = keepScratch(alligator_tempMP_slot, tempMP);
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return retCode;
  }
  alligator_tempMP_slot = keepScratch(alligator_tempMP_slot, tempMP);
  outBegIdx.value = startIdx;
  outNBElement.value = tempNbElement.value;
  return RetCode.SUCCESS;
}

/** @internal */
export function alligatorPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outJaw: Float64Array,
  outTeeth: Float64Array,
  outLips: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ALLIGATOR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ALLIGATOR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInJawPeriod !== 'number' || (optInJawPeriod | 0) !== optInJawPeriod) {
    optInJawPeriod = requireInt32('ALLIGATOR', 'jawPeriod', optInJawPeriod);
  }
  if (optInJawPeriod === 0) {
    optInJawPeriod = 0;
  }
  if (typeof optInJawShift !== 'number' || (optInJawShift | 0) !== optInJawShift) {
    optInJawShift = requireInt32('ALLIGATOR', 'jawShift', optInJawShift);
  }
  if (optInJawShift === 0) {
    optInJawShift = 0;
  }
  if (typeof optInTeethPeriod !== 'number' || (optInTeethPeriod | 0) !== optInTeethPeriod) {
    optInTeethPeriod = requireInt32('ALLIGATOR', 'teethPeriod', optInTeethPeriod);
  }
  if (optInTeethPeriod === 0) {
    optInTeethPeriod = 0;
  }
  if (typeof optInTeethShift !== 'number' || (optInTeethShift | 0) !== optInTeethShift) {
    optInTeethShift = requireInt32('ALLIGATOR', 'teethShift', optInTeethShift);
  }
  if (optInTeethShift === 0) {
    optInTeethShift = 0;
  }
  if (typeof optInLipsPeriod !== 'number' || (optInLipsPeriod | 0) !== optInLipsPeriod) {
    optInLipsPeriod = requireInt32('ALLIGATOR', 'lipsPeriod', optInLipsPeriod);
  }
  if (optInLipsPeriod === 0) {
    optInLipsPeriod = 0;
  }
  if (typeof optInLipsShift !== 'number' || (optInLipsShift | 0) !== optInLipsShift) {
    optInLipsShift = requireInt32('ALLIGATOR', 'lipsShift', optInLipsShift);
  }
  if (optInLipsShift === 0) {
    optInLipsShift = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ALLIGATOR', startIdx, endIdx);
  }
  const guardLookback = alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  if (guardLookback < 0) {
    throw rejectedParams('ALLIGATOR', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ALLIGATOR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ALLIGATOR', 'prices.low', inLow, guardInLen);
  }
  if (!(outJaw instanceof Float64Array && outJaw.length >= guardOutLen && outJaw.length > 0 && Number.isInteger(outJaw.length))) {
    requireOutput('ALLIGATOR', 'outJaw', outJaw, guardOutLen, Float64Array);
  }
  if (!(outTeeth instanceof Float64Array && outTeeth.length >= guardOutLen && outTeeth.length > 0 && Number.isInteger(outTeeth.length))) {
    requireOutput('ALLIGATOR', 'outTeeth', outTeeth, guardOutLen, Float64Array);
  }
  if (!(outLips instanceof Float64Array && outLips.length >= guardOutLen && outLips.length > 0 && Number.isInteger(outLips.length))) {
    requireOutput('ALLIGATOR', 'outLips', outLips, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outJaw !== inHighF64 && overlaps(outJaw, inHighF64)) {
    if (overlapsPartly(outJaw, inHighF64)) {
      throw sharedMemory('ALLIGATOR', 'outJaw', 'prices.high');
    }
    inHighBody = outJaw;
  }
  if (outJaw !== inLowF64 && overlaps(outJaw, inLowF64)) {
    if (overlapsPartly(outJaw, inLowF64)) {
      throw sharedMemory('ALLIGATOR', 'outJaw', 'prices.low');
    }
    inLowBody = outJaw;
  }
  if (outTeeth !== inHighF64 && overlaps(outTeeth, inHighF64)) {
    if (overlapsPartly(outTeeth, inHighF64)) {
      throw sharedMemory('ALLIGATOR', 'outTeeth', 'prices.high');
    }
    inHighBody = outTeeth;
  }
  if (outTeeth !== inLowF64 && overlaps(outTeeth, inLowF64)) {
    if (overlapsPartly(outTeeth, inLowF64)) {
      throw sharedMemory('ALLIGATOR', 'outTeeth', 'prices.low');
    }
    inLowBody = outTeeth;
  }
  if (outLips !== inHighF64 && overlaps(outLips, inHighF64)) {
    if (overlapsPartly(outLips, inHighF64)) {
      throw sharedMemory('ALLIGATOR', 'outLips', 'prices.high');
    }
    inHighBody = outLips;
  }
  if (outLips !== inLowF64 && overlaps(outLips, inLowF64)) {
    if (overlapsPartly(outLips, inLowF64)) {
      throw sharedMemory('ALLIGATOR', 'outLips', 'prices.low');
    }
    inLowBody = outLips;
  }
  if (overlaps(outJaw, outTeeth)) {
    throw sharedMemory('ALLIGATOR', 'outJaw', 'outTeeth');
  }
  if (overlaps(outJaw, outLips)) {
    throw sharedMemory('ALLIGATOR', 'outJaw', 'outLips');
  }
  if (overlaps(outTeeth, outLips)) {
    throw sharedMemory('ALLIGATOR', 'outTeeth', 'outLips');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = alligatorImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outJaw, outTeeth, outLips);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ALLIGATOR', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Bill Williams' Alligator (*Trading Chaos*, 1995): three smoothed moving averages
 * of the median price. The Jaw, Teeth and Lips are each drawn a few bars ahead of
 * the bar that computed it. When the three lines are intertwined the alligator
 * sleeps and the market has no trend; when they fan out in order, Lips above Teeth
 * above Jaw or the reverse, it is feeding and a trend is under way. Price crossing
 * back into the lines is read as the trend tiring. The Alligator is a leg of
 * Williams' Profitunity system, alongside the Awesome Oscillator
 * ([`AO`](https://ta-lib.org/functions/ao)) and the Accelerator/Decelerator
 * ([`AC`](https://ta-lib.org/functions/ac)).
 *
 * Formula and more info at
 * [ta-lib.org/functions/alligator](https://ta-lib.org/functions/alligator).
 *
 * **Notes**
 * - Each line is `rma` of `medprice` over its own period. Williams draws the lines
 *   ahead of price; that is a display shift: `alligatorDisplayShift` reports each
 *   line's shift, and it changes nothing about the values, the lookback or the
 *   returned range. Every output is written at the bar that computed it, so the
 *   last `shift` values of a line are the part a chart draws past the last bar.
 * - All three lines start at the bar of the longest period, and each shorter line
 *   seeds over the bars its own lookback reaches back from there, not at the first
 *   bar of the series. A chart that seeds every line at the first bar draws
 *   different short lines until the seed has decayed; setting the `RMA` unstable
 *   period closes the gap.
 *
 * `outJaw[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link alligatorLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AlligatorOptions}.
 * @returns `begIdx` and the values; see {@link AlligatorResult}. Each output is a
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
 * import { alligator } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outJaw, outTeeth, outLips } = alligator({ high, low }, {
 *   jawPeriod: 13,
 *   jawShift: 8,
 *   teethPeriod: 8,
 *   teethShift: 5,
 *   lipsPeriod: 5,
 *   lipsShift: 3,
 * });
 * console.log(outJaw.length + ' values from bar ' + begIdx + ':');
 * console.log('outJaw = [' + outJaw[0]?.toFixed(4) + ', ..., ' + outJaw[outJaw.length - 1]?.toFixed(4) + ']');
 * console.log('outTeeth = [' + outTeeth[0]?.toFixed(4) + ', ..., ' + outTeeth[outTeeth.length - 1]?.toFixed(4) + ']');
 * console.log('outLips = [' + outLips[0]?.toFixed(4) + ', ..., ' + outLips[outLips.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`rma`](https://ta-lib.org/functions/rma)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`ao`](https://ta-lib.org/functions/ao)
 * @see [`ac`](https://ta-lib.org/functions/ac)
 * @see [`ichimoku`](https://ta-lib.org/functions/ichimoku)
 */
export function alligator(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AlligatorOptions): AlligatorResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('ALLIGATOR', 'prices', prices);
  }
  const o = alligatorOptionsOf('ALLIGATOR', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('ALLIGATOR', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('ALLIGATOR', 'prices.low', prices.low);
    }
  }
  let optInJawPeriod = orDefault(o.jawPeriod, Core.INTEGER_DEFAULT);
  let optInJawShift = orDefault(o.jawShift, Core.INTEGER_DEFAULT);
  let optInTeethPeriod = orDefault(o.teethPeriod, Core.INTEGER_DEFAULT);
  let optInTeethShift = orDefault(o.teethShift, Core.INTEGER_DEFAULT);
  let optInLipsPeriod = orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT);
  let optInLipsShift = orDefault(o.lipsShift, Core.INTEGER_DEFAULT);
  const core = coreOf('ALLIGATOR', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outJawArg = o.outJaw;
  const outTeethArg = o.outTeeth;
  const outLipsArg = o.outLips;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ALLIGATOR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ALLIGATOR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInJawPeriod !== 'number' || (optInJawPeriod | 0) !== optInJawPeriod) {
    optInJawPeriod = requireInt32('ALLIGATOR', 'jawPeriod', optInJawPeriod);
  }
  if (optInJawPeriod === 0) {
    optInJawPeriod = 0;
  }
  if (typeof optInJawShift !== 'number' || (optInJawShift | 0) !== optInJawShift) {
    optInJawShift = requireInt32('ALLIGATOR', 'jawShift', optInJawShift);
  }
  if (optInJawShift === 0) {
    optInJawShift = 0;
  }
  if (typeof optInTeethPeriod !== 'number' || (optInTeethPeriod | 0) !== optInTeethPeriod) {
    optInTeethPeriod = requireInt32('ALLIGATOR', 'teethPeriod', optInTeethPeriod);
  }
  if (optInTeethPeriod === 0) {
    optInTeethPeriod = 0;
  }
  if (typeof optInTeethShift !== 'number' || (optInTeethShift | 0) !== optInTeethShift) {
    optInTeethShift = requireInt32('ALLIGATOR', 'teethShift', optInTeethShift);
  }
  if (optInTeethShift === 0) {
    optInTeethShift = 0;
  }
  if (typeof optInLipsPeriod !== 'number' || (optInLipsPeriod | 0) !== optInLipsPeriod) {
    optInLipsPeriod = requireInt32('ALLIGATOR', 'lipsPeriod', optInLipsPeriod);
  }
  if (optInLipsPeriod === 0) {
    optInLipsPeriod = 0;
  }
  if (typeof optInLipsShift !== 'number' || (optInLipsShift | 0) !== optInLipsShift) {
    optInLipsShift = requireInt32('ALLIGATOR', 'lipsShift', optInLipsShift);
  }
  if (optInLipsShift === 0) {
    optInLipsShift = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ALLIGATOR', startIdx, endIdx);
  }
  const guardLookback = alligatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  if (guardLookback < 0) {
    throw rejectedParams('ALLIGATOR', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ALLIGATOR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ALLIGATOR', 'prices.low', inLow, guardInLen);
  }
  if (outJawArg !== undefined && !(outJawArg instanceof Float64Array && outJawArg.length >= guardOutLen && outJawArg.length > 0 && Number.isInteger(outJawArg.length))) {
    requireOutput('ALLIGATOR', 'outJaw', outJawArg, guardOutLen, Float64Array);
  }
  if (outTeethArg !== undefined && !(outTeethArg instanceof Float64Array && outTeethArg.length >= guardOutLen && outTeethArg.length > 0 && Number.isInteger(outTeethArg.length))) {
    requireOutput('ALLIGATOR', 'outTeeth', outTeethArg, guardOutLen, Float64Array);
  }
  if (outLipsArg !== undefined && !(outLipsArg instanceof Float64Array && outLipsArg.length >= guardOutLen && outLipsArg.length > 0 && Number.isInteger(outLipsArg.length))) {
    requireOutput('ALLIGATOR', 'outLips', outLipsArg, guardOutLen, Float64Array);
  }
  const outJaw = outJawArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outJawArg;
  const outTeeth = outTeethArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outTeethArg;
  const outLips = outLipsArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outLipsArg;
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
  if (outJawArg !== undefined && inHighF64 === inHigh && outJaw !== inHighF64 && overlaps(outJaw, inHighF64)) {
    if (overlapsPartly(outJaw, inHighF64)) {
      throw sharedMemory('ALLIGATOR', 'outJaw', 'prices.high');
    }
    inHighBody = outJaw;
  }
  if (outJawArg !== undefined && inLowF64 === inLow && outJaw !== inLowF64 && overlaps(outJaw, inLowF64)) {
    if (overlapsPartly(outJaw, inLowF64)) {
      throw sharedMemory('ALLIGATOR', 'outJaw', 'prices.low');
    }
    inLowBody = outJaw;
  }
  if (outTeethArg !== undefined && inHighF64 === inHigh && outTeeth !== inHighF64 && overlaps(outTeeth, inHighF64)) {
    if (overlapsPartly(outTeeth, inHighF64)) {
      throw sharedMemory('ALLIGATOR', 'outTeeth', 'prices.high');
    }
    inHighBody = outTeeth;
  }
  if (outTeethArg !== undefined && inLowF64 === inLow && outTeeth !== inLowF64 && overlaps(outTeeth, inLowF64)) {
    if (overlapsPartly(outTeeth, inLowF64)) {
      throw sharedMemory('ALLIGATOR', 'outTeeth', 'prices.low');
    }
    inLowBody = outTeeth;
  }
  if (outLipsArg !== undefined && inHighF64 === inHigh && outLips !== inHighF64 && overlaps(outLips, inHighF64)) {
    if (overlapsPartly(outLips, inHighF64)) {
      throw sharedMemory('ALLIGATOR', 'outLips', 'prices.high');
    }
    inHighBody = outLips;
  }
  if (outLipsArg !== undefined && inLowF64 === inLow && outLips !== inLowF64 && overlaps(outLips, inLowF64)) {
    if (overlapsPartly(outLips, inLowF64)) {
      throw sharedMemory('ALLIGATOR', 'outLips', 'prices.low');
    }
    inLowBody = outLips;
  }
  if (outJawArg !== undefined && outTeethArg !== undefined && overlaps(outJaw, outTeeth)) {
    throw sharedMemory('ALLIGATOR', 'outJaw', 'outTeeth');
  }
  if (outJawArg !== undefined && outLipsArg !== undefined && overlaps(outJaw, outLips)) {
    throw sharedMemory('ALLIGATOR', 'outJaw', 'outLips');
  }
  if (outTeethArg !== undefined && outLipsArg !== undefined && overlaps(outTeeth, outLips)) {
    throw sharedMemory('ALLIGATOR', 'outTeeth', 'outLips');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = alligatorImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outJaw, outTeeth, outLips);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ALLIGATOR', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outJaw: count === outJaw.length ? outJaw : outJaw.subarray(0, count), outTeeth: count === outTeeth.length ? outTeeth : outTeeth.subarray(0, count), outLips: count === outLips.length ? outLips : outLips.subarray(0, count) };
}
