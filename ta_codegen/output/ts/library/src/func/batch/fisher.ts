// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  KL       Kevin Lin (@kevinlincg)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  100626 KL,CC  Creation (#485).
 *  100626 MF,CC  Batch tier: block scan of the channel (#485).
 *  100626 MF,CC  Auto rule sized on the slope under the limit (#485).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, fisherLookbackPositional, fisherOptionsOf } from '../shared/fisher.ts';
import type { FisherOptions, FisherResult, fisherLookback } from '../shared/fisher.ts';

let fisher_sufHighest_slot: Float64Array | null = null;
let fisher_preHighest_slot: Float64Array | null = null;
let fisher_sufLowest_slot: Float64Array | null = null;
let fisher_preLowest_slot: Float64Array | null = null;

/** @internal */
export function fisherImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outFisher: Float64Array,
  outTrigger: Float64Array,
): RetCode {
  let sufHighest!: Float64Array;
  let preHighest!: Float64Array;
  let sufLowest!: Float64Array;
  let preLowest!: Float64Array;
  let price = 0;
  let highest = 0;
  let lowest = 0;
  let ratio = 0;
  let smoothed = 0;
  let fish = 0;
  let prevFish = 0;
  let tempReal = 0;
  let tempHigh = 0;
  let tempLow = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let unstablePeriod = 0;
  let nbInitialElementNeeded = 0;
  let today = 0;
  let i = 0;
  let m = 0;
  let blockStart = 0;
  let blockNext = 0;
  let nAvail = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outFisher === outTrigger)) {
    return RetCode.BAD_PARAM;
  }
  nbInitialElementNeeded = fisherLookbackPositional(optInTimePeriod, core);
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  lookbackTotal = optInTimePeriod - 1;
  unstablePeriod = nbInitialElementNeeded - lookbackTotal;
  /* Same values as fisher_ALT1 below, which carries the formula. Only the
   * channel differs: a Van Herk / Gil-Werman block scan (WILLR's, issue
   * #147) over the midpoints, so the cost per bar does not depend on the
   * period or on the shape of the input, where the cached extremum of
   * fisher_ALT1 rescans its whole window on every bar of a flat or
   * trending stretch. Every scratch array holds copies, so an output may
   * alias an input.
   */
  smoothed = 0.0;
  prevFish = 0.0;
  today = startIdx - unstablePeriod;
  blockStart = today - lookbackTotal;
  outIdx = 0;
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    sufHighest = fisher_sufHighest_slot ?? new Float64Array(256);
    fisher_sufHighest_slot = null;
  } else {
    sufHighest = new Float64Array(optInTimePeriod);
  }
  if (sufHighest.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    preHighest = fisher_preHighest_slot ?? new Float64Array(256);
    fisher_preHighest_slot = null;
  } else {
    preHighest = new Float64Array(optInTimePeriod);
  }
  if (preHighest.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    sufLowest = fisher_sufLowest_slot ?? new Float64Array(256);
    fisher_sufLowest_slot = null;
  } else {
    sufLowest = new Float64Array(optInTimePeriod);
  }
  if (sufLowest.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    preLowest = fisher_preLowest_slot ?? new Float64Array(256);
    fisher_preLowest_slot = null;
  } else {
    preLowest = new Float64Array(optInTimePeriod);
  }
  if (preLowest.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  while (today <= endIdx) {
    /* Suffix extrema of the block [blockStart, today]. */
    i = today;
    tempHigh = inHigh[i];
    tempLow = inLow[i];
    highest = (tempHigh + tempLow) / 2.0;
    lowest = highest;
    sufHighest[optInTimePeriod - 1] = highest;
    sufLowest[optInTimePeriod - 1] = lowest;
    while (i > blockStart) {
      i -= 1;
      tempHigh = inHigh[i];
      tempLow = inLow[i];
      tempReal = (tempHigh + tempLow) / 2.0;
      if (tempReal > highest) {
        highest = tempReal;
      }
      if (tempReal < lowest) {
        lowest = tempReal;
      }
      sufHighest[i - blockStart] = highest;
      sufLowest[i - blockStart] = lowest;
    }
    /* Prefix extrema of the next block, clamped to what remains, stored
     * one slot up: slot 0 repeats the suffix so that bar 'today', whose
     * window is the block itself, runs the same combine as the others.
     */
    blockNext = blockStart + optInTimePeriod;
    nAvail = endIdx + 1 - blockNext;
    if (nAvail > optInTimePeriod - 1) {
      nAvail = optInTimePeriod - 1;
    }
    preHighest[0] = sufHighest[0];
    preLowest[0] = sufLowest[0];
    if (nAvail > 0) {
      tempHigh = inHigh[blockNext];
      tempLow = inLow[blockNext];
      highest = (tempHigh + tempLow) / 2.0;
      lowest = highest;
      preHighest[1] = highest;
      preLowest[1] = lowest;
      i = 1;
      while (i < nAvail) {
        tempHigh = inHigh[blockNext + i];
        tempLow = inLow[blockNext + i];
        tempReal = (tempHigh + tempLow) / 2.0;
        if (tempReal > highest) {
          highest = tempReal;
        }
        if (tempReal < lowest) {
          lowest = tempReal;
        }
        preHighest[i + 1] = highest;
        preLowest[i + 1] = lowest;
        i += 1;
      }
    }
    m = 0;
    while (m <= nAvail) {
      highest = sufHighest[m];
      if (preHighest[m] > highest) {
        highest = preHighest[m];
      }
      lowest = sufLowest[m];
      if (preLowest[m] < lowest) {
        lowest = preLowest[m];
      }
      tempHigh = inHigh[today + m];
      tempLow = inLow[today + m];
      price = (tempHigh + tempLow) / 2.0;
      tempReal = highest - lowest;
      if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(highest) + Math.abs(lowest)))) {
        ratio = (price - lowest) / tempReal;
      } else {
        ratio = 0.5;
      }
      smoothed = fma(0.67, smoothed, 0.33 * 2.0 * (ratio - 0.5));
      if (smoothed > 0.99) {
        smoothed = 0.999;
      }
      if (smoothed < -0.99) {
        smoothed = -0.999;
      }
      fish = fma(0.5, Math.log((1.0 + smoothed) / (1.0 - smoothed)), 0.5 * prevFish);
      if (today + m >= startIdx) {
        outFisher[outIdx] = fish;
        outTrigger[outIdx] = prevFish;
        outIdx = outIdx + 1;
      }
      prevFish = fish;
      m += 1;
    }
    today = today + nAvail + 1;
    blockStart = blockNext;
  }
  if (sufHighest.length === 256) {
    fisher_sufHighest_slot = sufHighest;
  }
  if (preHighest.length === 256) {
    fisher_preHighest_slot = preHighest;
  }
  if (sufLowest.length === 256) {
    fisher_sufLowest_slot = sufLowest;
  }
  if (preLowest.length === 256) {
    fisher_preLowest_slot = preLowest;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function fisherPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  outFisher: Float64Array,
  outTrigger: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('FISHER', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('FISHER', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('FISHER', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('FISHER', startIdx, endIdx);
  }
  const guardLookback = fisherLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('FISHER', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('FISHER', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('FISHER', 'prices.low', inLow, guardInLen);
  }
  if (!(outFisher instanceof Float64Array && outFisher.length >= guardOutLen && outFisher.length > 0 && Number.isInteger(outFisher.length))) {
    requireOutput('FISHER', 'outFisher', outFisher, guardOutLen, Float64Array);
  }
  if (!(outTrigger instanceof Float64Array && outTrigger.length >= guardOutLen && outTrigger.length > 0 && Number.isInteger(outTrigger.length))) {
    requireOutput('FISHER', 'outTrigger', outTrigger, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outFisher !== inHighF64 && overlaps(outFisher, inHighF64)) {
    if (overlapsPartly(outFisher, inHighF64)) {
      throw sharedMemory('FISHER', 'outFisher', 'prices.high');
    }
    inHighBody = outFisher;
  }
  if (outFisher !== inLowF64 && overlaps(outFisher, inLowF64)) {
    if (overlapsPartly(outFisher, inLowF64)) {
      throw sharedMemory('FISHER', 'outFisher', 'prices.low');
    }
    inLowBody = outFisher;
  }
  if (outTrigger !== inHighF64 && overlaps(outTrigger, inHighF64)) {
    if (overlapsPartly(outTrigger, inHighF64)) {
      throw sharedMemory('FISHER', 'outTrigger', 'prices.high');
    }
    inHighBody = outTrigger;
  }
  if (outTrigger !== inLowF64 && overlaps(outTrigger, inLowF64)) {
    if (overlapsPartly(outTrigger, inLowF64)) {
      throw sharedMemory('FISHER', 'outTrigger', 'prices.low');
    }
    inLowBody = outTrigger;
  }
  if (overlaps(outFisher, outTrigger)) {
    throw sharedMemory('FISHER', 'outFisher', 'outTrigger');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = fisherImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outFisher, outTrigger);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('FISHER', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Ehlers' Fisher Transform: an oscillator that reshapes the midpoint's position in
 * its rolling channel into a near-normal distribution. Extreme values become rare
 * and turning points sharp, where a plain channel position spends much of its time
 * pinned near the edges. The output is centred on zero and stays within about
 * ±7.6: the smoothed position is limited to ±0.999 before the transform. A peak or
 * trough marks a likely turn, and the Fisher line crossing its Trigger, the same
 * line one bar later, is the author's entry signal.
 *
 * Formula and more info at
 * [ta-lib.org/functions/fisher](https://ta-lib.org/functions/fisher).
 *
 * **Notes**
 * - A window whose midpoints are all equal takes the neutral position, so a market
 *   that does not move decays toward 0. The original divides by the zero range
 *   there.
 *
 * `outFisher[k]` is the value at input bar `begIdx + k`; every output is exactly
 * as long as the number of values written, and nothing is padded. A range that
 * ends before {@link fisherLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link FisherOptions}.
 * @returns `begIdx` and the values; see {@link FisherResult}. Each output is a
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
 * import { fisher } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outFisher, outTrigger } = fisher({ high, low }, {
 *   timePeriod: 10,
 * });
 * console.log(outFisher.length + ' values from bar ' + begIdx + ':');
 * console.log('outFisher = [' + outFisher[0]?.toFixed(4) + ', ..., ' + outFisher[outFisher.length - 1]?.toFixed(4) + ']');
 * console.log('outTrigger = [' + outTrigger[0]?.toFixed(4) + ', ..., ' + outTrigger[outTrigger.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`stochf`](https://ta-lib.org/functions/stochf)
 * @see [`willr`](https://ta-lib.org/functions/willr)
 * @see [`midprice`](https://ta-lib.org/functions/midprice)
 * @see [`ibs`](https://ta-lib.org/functions/ibs)
 */
export function fisher(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: FisherOptions): FisherResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('FISHER', 'prices', prices);
  }
  const o = fisherOptionsOf('FISHER', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('FISHER', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('FISHER', 'prices.low', prices.low);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('FISHER', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outFisherArg = o.outFisher;
  const outTriggerArg = o.outTrigger;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('FISHER', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('FISHER', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('FISHER', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('FISHER', startIdx, endIdx);
  }
  const guardLookback = fisherLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('FISHER', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('FISHER', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('FISHER', 'prices.low', inLow, guardInLen);
  }
  if (outFisherArg !== undefined && !(outFisherArg instanceof Float64Array && outFisherArg.length >= guardOutLen && outFisherArg.length > 0 && Number.isInteger(outFisherArg.length))) {
    requireOutput('FISHER', 'outFisher', outFisherArg, guardOutLen, Float64Array);
  }
  if (outTriggerArg !== undefined && !(outTriggerArg instanceof Float64Array && outTriggerArg.length >= guardOutLen && outTriggerArg.length > 0 && Number.isInteger(outTriggerArg.length))) {
    requireOutput('FISHER', 'outTrigger', outTriggerArg, guardOutLen, Float64Array);
  }
  const outFisher = outFisherArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outFisherArg;
  const outTrigger = outTriggerArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outTriggerArg;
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
  if (outFisherArg !== undefined && inHighF64 === inHigh && outFisher !== inHighF64 && overlaps(outFisher, inHighF64)) {
    if (overlapsPartly(outFisher, inHighF64)) {
      throw sharedMemory('FISHER', 'outFisher', 'prices.high');
    }
    inHighBody = outFisher;
  }
  if (outFisherArg !== undefined && inLowF64 === inLow && outFisher !== inLowF64 && overlaps(outFisher, inLowF64)) {
    if (overlapsPartly(outFisher, inLowF64)) {
      throw sharedMemory('FISHER', 'outFisher', 'prices.low');
    }
    inLowBody = outFisher;
  }
  if (outTriggerArg !== undefined && inHighF64 === inHigh && outTrigger !== inHighF64 && overlaps(outTrigger, inHighF64)) {
    if (overlapsPartly(outTrigger, inHighF64)) {
      throw sharedMemory('FISHER', 'outTrigger', 'prices.high');
    }
    inHighBody = outTrigger;
  }
  if (outTriggerArg !== undefined && inLowF64 === inLow && outTrigger !== inLowF64 && overlaps(outTrigger, inLowF64)) {
    if (overlapsPartly(outTrigger, inLowF64)) {
      throw sharedMemory('FISHER', 'outTrigger', 'prices.low');
    }
    inLowBody = outTrigger;
  }
  if (outFisherArg !== undefined && outTriggerArg !== undefined && overlaps(outFisher, outTrigger)) {
    throw sharedMemory('FISHER', 'outFisher', 'outTrigger');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = fisherImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outFisher, outTrigger);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('FISHER', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outFisher: count === outFisher.length ? outFisher : outFisher.subarray(0, count), outTrigger: count === outTrigger.length ? outTrigger : outTrigger.subarray(0, count) };
}
