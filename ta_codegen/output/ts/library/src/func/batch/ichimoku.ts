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
 *  100726 KL,CC  Creation (#490).
 *  101126 MF,CC  Two scratch buffers; Senkou B is written in place (#490).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { medpricePositional } from '../batch/medprice.ts';
import { midpricePositional } from '../batch/midprice.ts';
import { PARAM_RANGES, ichimokuLookbackPositional, ichimokuOptionsOf } from '../shared/ichimoku.ts';
import type { IchimokuOptions, IchimokuResult, ichimokuLookback } from '../shared/ichimoku.ts';

let ichimoku_tempK_slot: Float64Array | null = null;
let ichimoku_tempT_slot: Float64Array | null = null;

/** @internal */
export function ichimokuImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInTenkanPeriod: number,
  optInKijunPeriod: number,
  optInSenkouBPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outTenkanSen: Float64Array,
  outKijunSen: Float64Array,
  outSenkouSpanA: Float64Array,
  outSenkouSpanB: Float64Array,
): RetCode {
  let lookbackTotal = 0;
  let n = 0;
  let i = 0;
  const tempBegIdx = new MInteger();
  const tempNbElement = new MInteger();
  let tempT!: Float64Array;
  let tempK!: Float64Array;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTenkanPeriod === Core.INTEGER_DEFAULT) {
    optInTenkanPeriod = 9;
  } else if (optInTenkanPeriod < 2 || optInTenkanPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInKijunPeriod === Core.INTEGER_DEFAULT) {
    optInKijunPeriod = 26;
  } else if (optInKijunPeriod < 2 || optInKijunPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSenkouBPeriod === Core.INTEGER_DEFAULT) {
    optInSenkouBPeriod = 52;
  } else if (optInSenkouBPeriod < 2 || optInSenkouBPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outTenkanSen === outKijunSen) || (outTenkanSen === outSenkouSpanA) || (outTenkanSen === outSenkouSpanB) || (outKijunSen === outSenkouSpanA) || (outKijunSen === outSenkouSpanB) || (outSenkouSpanA === outSenkouSpanB)) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  n = endIdx - startIdx + 1;
  tempT = scratchF64(ichimoku_tempT_slot, n);
  ichimoku_tempT_slot = null;
  tempK = scratchF64(ichimoku_tempK_slot, n);
  ichimoku_tempK_slot = null;
  /* An output may alias inHigh or inLow: no output is written before the
   * last midprice call, which is the last read of either input.
   */
  const _xr0 = midpricePositional(startIdx, endIdx, inHigh, inLow, optInTenkanPeriod, tempT, core);
  tempBegIdx.value = _xr0.begIdx;
  tempNbElement.value = _xr0.count;
  const _xr1 = midpricePositional(startIdx, endIdx, inHigh, inLow, optInKijunPeriod, tempK, core);
  tempBegIdx.value = _xr1.begIdx;
  tempNbElement.value = _xr1.count;
  const _xr2 = midpricePositional(startIdx, endIdx, inHigh, inLow, optInSenkouBPeriod, outSenkouSpanB, core);
  tempBegIdx.value = _xr2.begIdx;
  tempNbElement.value = _xr2.count;
  /* Span A halves the two rounded midpoints. (hh+ll+hh+ll)/4 is a different
   * double in the last bit.
   */
  const _xr3 = medpricePositional(0, n - 1, tempT, tempK, outSenkouSpanA, core);
  tempBegIdx.value = _xr3.begIdx;
  tempNbElement.value = _xr3.count;
  for (i = 0; i < n; i += 1) {
    outTenkanSen[i] = tempT[i];
    outKijunSen[i] = tempK[i];
  }
  ichimoku_tempT_slot = keepScratch(ichimoku_tempT_slot, tempT);
  ichimoku_tempK_slot = keepScratch(ichimoku_tempK_slot, tempK);
  outBegIdx.value = startIdx;
  outNBElement.value = n;
  return RetCode.SUCCESS;
}

/** @internal */
export function ichimokuPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTenkanPeriod: number,
  optInKijunPeriod: number,
  optInSenkouBPeriod: number,
  outTenkanSen: Float64Array,
  outKijunSen: Float64Array,
  outSenkouSpanA: Float64Array,
  outSenkouSpanB: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ICHIMOKU', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ICHIMOKU', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTenkanPeriod !== 'number' || (optInTenkanPeriod | 0) !== optInTenkanPeriod) {
    optInTenkanPeriod = requireInt32('ICHIMOKU', 'tenkanPeriod', optInTenkanPeriod);
  }
  if (optInTenkanPeriod === 0) {
    optInTenkanPeriod = 0;
  }
  if (typeof optInKijunPeriod !== 'number' || (optInKijunPeriod | 0) !== optInKijunPeriod) {
    optInKijunPeriod = requireInt32('ICHIMOKU', 'kijunPeriod', optInKijunPeriod);
  }
  if (optInKijunPeriod === 0) {
    optInKijunPeriod = 0;
  }
  if (typeof optInSenkouBPeriod !== 'number' || (optInSenkouBPeriod | 0) !== optInSenkouBPeriod) {
    optInSenkouBPeriod = requireInt32('ICHIMOKU', 'senkouBPeriod', optInSenkouBPeriod);
  }
  if (optInSenkouBPeriod === 0) {
    optInSenkouBPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ICHIMOKU', startIdx, endIdx);
  }
  const guardLookback = ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ICHIMOKU', PARAM_RANGES, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ICHIMOKU', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ICHIMOKU', 'prices.low', inLow, guardInLen);
  }
  if (!(outTenkanSen instanceof Float64Array && outTenkanSen.length >= guardOutLen && outTenkanSen.length > 0 && Number.isInteger(outTenkanSen.length))) {
    requireOutput('ICHIMOKU', 'outTenkanSen', outTenkanSen, guardOutLen, Float64Array);
  }
  if (!(outKijunSen instanceof Float64Array && outKijunSen.length >= guardOutLen && outKijunSen.length > 0 && Number.isInteger(outKijunSen.length))) {
    requireOutput('ICHIMOKU', 'outKijunSen', outKijunSen, guardOutLen, Float64Array);
  }
  if (!(outSenkouSpanA instanceof Float64Array && outSenkouSpanA.length >= guardOutLen && outSenkouSpanA.length > 0 && Number.isInteger(outSenkouSpanA.length))) {
    requireOutput('ICHIMOKU', 'outSenkouSpanA', outSenkouSpanA, guardOutLen, Float64Array);
  }
  if (!(outSenkouSpanB instanceof Float64Array && outSenkouSpanB.length >= guardOutLen && outSenkouSpanB.length > 0 && Number.isInteger(outSenkouSpanB.length))) {
    requireOutput('ICHIMOKU', 'outSenkouSpanB', outSenkouSpanB, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outTenkanSen !== inHighF64 && overlaps(outTenkanSen, inHighF64)) {
    if (overlapsPartly(outTenkanSen, inHighF64)) {
      throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'prices.high');
    }
    inHighBody = outTenkanSen;
  }
  if (outTenkanSen !== inLowF64 && overlaps(outTenkanSen, inLowF64)) {
    if (overlapsPartly(outTenkanSen, inLowF64)) {
      throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'prices.low');
    }
    inLowBody = outTenkanSen;
  }
  if (outKijunSen !== inHighF64 && overlaps(outKijunSen, inHighF64)) {
    if (overlapsPartly(outKijunSen, inHighF64)) {
      throw sharedMemory('ICHIMOKU', 'outKijunSen', 'prices.high');
    }
    inHighBody = outKijunSen;
  }
  if (outKijunSen !== inLowF64 && overlaps(outKijunSen, inLowF64)) {
    if (overlapsPartly(outKijunSen, inLowF64)) {
      throw sharedMemory('ICHIMOKU', 'outKijunSen', 'prices.low');
    }
    inLowBody = outKijunSen;
  }
  if (outSenkouSpanA !== inHighF64 && overlaps(outSenkouSpanA, inHighF64)) {
    if (overlapsPartly(outSenkouSpanA, inHighF64)) {
      throw sharedMemory('ICHIMOKU', 'outSenkouSpanA', 'prices.high');
    }
    inHighBody = outSenkouSpanA;
  }
  if (outSenkouSpanA !== inLowF64 && overlaps(outSenkouSpanA, inLowF64)) {
    if (overlapsPartly(outSenkouSpanA, inLowF64)) {
      throw sharedMemory('ICHIMOKU', 'outSenkouSpanA', 'prices.low');
    }
    inLowBody = outSenkouSpanA;
  }
  if (outSenkouSpanB !== inHighF64 && overlaps(outSenkouSpanB, inHighF64)) {
    if (overlapsPartly(outSenkouSpanB, inHighF64)) {
      throw sharedMemory('ICHIMOKU', 'outSenkouSpanB', 'prices.high');
    }
    inHighBody = outSenkouSpanB;
  }
  if (outSenkouSpanB !== inLowF64 && overlaps(outSenkouSpanB, inLowF64)) {
    if (overlapsPartly(outSenkouSpanB, inLowF64)) {
      throw sharedMemory('ICHIMOKU', 'outSenkouSpanB', 'prices.low');
    }
    inLowBody = outSenkouSpanB;
  }
  if (overlaps(outTenkanSen, outKijunSen)) {
    throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'outKijunSen');
  }
  if (overlaps(outTenkanSen, outSenkouSpanA)) {
    throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'outSenkouSpanA');
  }
  if (overlaps(outTenkanSen, outSenkouSpanB)) {
    throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'outSenkouSpanB');
  }
  if (overlaps(outKijunSen, outSenkouSpanA)) {
    throw sharedMemory('ICHIMOKU', 'outKijunSen', 'outSenkouSpanA');
  }
  if (overlaps(outKijunSen, outSenkouSpanB)) {
    throw sharedMemory('ICHIMOKU', 'outKijunSen', 'outSenkouSpanB');
  }
  if (overlaps(outSenkouSpanA, outSenkouSpanB)) {
    throw sharedMemory('ICHIMOKU', 'outSenkouSpanA', 'outSenkouSpanB');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ichimokuImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, outBegIdx, outNBElement, outTenkanSen, outKijunSen, outSenkouSpanA, outSenkouSpanB);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ICHIMOKU', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Ichimoku Kinko Hyo, "one glance equilibrium chart": four lines built from highs
 * and lows alone. Goichi Hosoda's reading is that a market's balance is visible
 * without any smoothing — each line is the midpoint of a window, the mean of its
 * highest high and its lowest low, so it marks the level at which that stretch of
 * trading was evenly divided. The conversion line turns fastest, the base line is
 * the reference, and the two leading spans are drawn ahead of price, where the
 * band between them is read as support or resistance before it is reached.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ichimoku](https://ta-lib.org/functions/ichimoku).
 *
 * **Notes**
 * - Each line is `midprice` over its own period, and Span A is `medprice` of the
 *   Tenkan and Kijun lines: it halves two midpoints that are already rounded.
 *   Averaging the four extremes in one step is the same number in real arithmetic
 *   and can differ in the last bit.
 * - The two spans are drawn `kijunPeriod` bars ahead of the bar that computed
 *   them. That is a display shift: `ichimokuDisplayShift` reports it, and it
 *   changes nothing about the values, the lookback or the returned range. Every
 *   output is written at the bar that computed it, so the last `kijunPeriod` span
 *   values are the cloud a chart draws past the last bar.
 * - Hosoda's 26 counts the current bar, which is a chart offset of 25.
 *   QuantConnect LEAN, pandas-ta and MetaTrader offset by 26, and that is what the
 *   display shift reports at the default periods; a caller who wants Hosoda's
 *   count draws the spans one bar earlier.
 * - The lookback is the longest of the three periods less one. Nothing orders the
 *   three, so any of them can be the longest.
 * - The Chikou span is the close drawn `kijunPeriod` bars back. It carries no
 *   computation and is not an output. Its usual signal, the close above the close
 *   `n` bars earlier, is `mom(close, n) > 0`.
 *
 * `outTenkanSen[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link ichimokuLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price
 *   series. `low`: Low price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link IchimokuOptions}.
 * @returns `begIdx` and the values; see {@link IchimokuResult}. Each output is a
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
 * import { ichimoku } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outTenkanSen,
 *   outKijunSen,
 *   outSenkouSpanA,
 *   outSenkouSpanB,
 * } = ichimoku({ high, low }, {
 *   tenkanPeriod: 9,
 *   kijunPeriod: 26,
 *   senkouBPeriod: 52,
 * });
 * console.log(outTenkanSen.length + ' values from bar ' + begIdx + ':');
 * console.log('outTenkanSen = [' + outTenkanSen[0]?.toFixed(4) + ', ..., ' + outTenkanSen[outTenkanSen.length - 1]?.toFixed(4) + ']');
 * console.log('outKijunSen = [' + outKijunSen[0]?.toFixed(4) + ', ..., ' + outKijunSen[outKijunSen.length - 1]?.toFixed(4) + ']');
 * console.log('outSenkouSpanA = [' + outSenkouSpanA[0]?.toFixed(4) + ', ..., ' + outSenkouSpanA[outSenkouSpanA.length - 1]?.toFixed(4) + ']');
 * console.log('outSenkouSpanB = [' + outSenkouSpanB[0]?.toFixed(4) + ', ..., ' + outSenkouSpanB[outSenkouSpanB.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`midprice`](https://ta-lib.org/functions/midprice)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`sar`](https://ta-lib.org/functions/sar)
 * @see [`bbands`](https://ta-lib.org/functions/bbands)
 */
export function ichimoku(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: IchimokuOptions): IchimokuResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('ICHIMOKU', 'prices', prices);
  }
  const o = ichimokuOptionsOf('ICHIMOKU', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('ICHIMOKU', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('ICHIMOKU', 'prices.low', prices.low);
    }
  }
  let optInTenkanPeriod = orDefault(o.tenkanPeriod, Core.INTEGER_DEFAULT);
  let optInKijunPeriod = orDefault(o.kijunPeriod, Core.INTEGER_DEFAULT);
  let optInSenkouBPeriod = orDefault(o.senkouBPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ICHIMOKU', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outTenkanSenArg = o.outTenkanSen;
  const outKijunSenArg = o.outKijunSen;
  const outSenkouSpanAArg = o.outSenkouSpanA;
  const outSenkouSpanBArg = o.outSenkouSpanB;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ICHIMOKU', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ICHIMOKU', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTenkanPeriod !== 'number' || (optInTenkanPeriod | 0) !== optInTenkanPeriod) {
    optInTenkanPeriod = requireInt32('ICHIMOKU', 'tenkanPeriod', optInTenkanPeriod);
  }
  if (optInTenkanPeriod === 0) {
    optInTenkanPeriod = 0;
  }
  if (typeof optInKijunPeriod !== 'number' || (optInKijunPeriod | 0) !== optInKijunPeriod) {
    optInKijunPeriod = requireInt32('ICHIMOKU', 'kijunPeriod', optInKijunPeriod);
  }
  if (optInKijunPeriod === 0) {
    optInKijunPeriod = 0;
  }
  if (typeof optInSenkouBPeriod !== 'number' || (optInSenkouBPeriod | 0) !== optInSenkouBPeriod) {
    optInSenkouBPeriod = requireInt32('ICHIMOKU', 'senkouBPeriod', optInSenkouBPeriod);
  }
  if (optInSenkouBPeriod === 0) {
    optInSenkouBPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ICHIMOKU', startIdx, endIdx);
  }
  const guardLookback = ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ICHIMOKU', PARAM_RANGES, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ICHIMOKU', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ICHIMOKU', 'prices.low', inLow, guardInLen);
  }
  if (outTenkanSenArg !== undefined && !(outTenkanSenArg instanceof Float64Array && outTenkanSenArg.length >= guardOutLen && outTenkanSenArg.length > 0 && Number.isInteger(outTenkanSenArg.length))) {
    requireOutput('ICHIMOKU', 'outTenkanSen', outTenkanSenArg, guardOutLen, Float64Array);
  }
  if (outKijunSenArg !== undefined && !(outKijunSenArg instanceof Float64Array && outKijunSenArg.length >= guardOutLen && outKijunSenArg.length > 0 && Number.isInteger(outKijunSenArg.length))) {
    requireOutput('ICHIMOKU', 'outKijunSen', outKijunSenArg, guardOutLen, Float64Array);
  }
  if (outSenkouSpanAArg !== undefined && !(outSenkouSpanAArg instanceof Float64Array && outSenkouSpanAArg.length >= guardOutLen && outSenkouSpanAArg.length > 0 && Number.isInteger(outSenkouSpanAArg.length))) {
    requireOutput('ICHIMOKU', 'outSenkouSpanA', outSenkouSpanAArg, guardOutLen, Float64Array);
  }
  if (outSenkouSpanBArg !== undefined && !(outSenkouSpanBArg instanceof Float64Array && outSenkouSpanBArg.length >= guardOutLen && outSenkouSpanBArg.length > 0 && Number.isInteger(outSenkouSpanBArg.length))) {
    requireOutput('ICHIMOKU', 'outSenkouSpanB', outSenkouSpanBArg, guardOutLen, Float64Array);
  }
  const outTenkanSen = outTenkanSenArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outTenkanSenArg;
  const outKijunSen = outKijunSenArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outKijunSenArg;
  const outSenkouSpanA = outSenkouSpanAArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outSenkouSpanAArg;
  const outSenkouSpanB = outSenkouSpanBArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outSenkouSpanBArg;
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
  if (outTenkanSenArg !== undefined && inHighF64 === inHigh && outTenkanSen !== inHighF64 && overlaps(outTenkanSen, inHighF64)) {
    if (overlapsPartly(outTenkanSen, inHighF64)) {
      throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'prices.high');
    }
    inHighBody = outTenkanSen;
  }
  if (outTenkanSenArg !== undefined && inLowF64 === inLow && outTenkanSen !== inLowF64 && overlaps(outTenkanSen, inLowF64)) {
    if (overlapsPartly(outTenkanSen, inLowF64)) {
      throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'prices.low');
    }
    inLowBody = outTenkanSen;
  }
  if (outKijunSenArg !== undefined && inHighF64 === inHigh && outKijunSen !== inHighF64 && overlaps(outKijunSen, inHighF64)) {
    if (overlapsPartly(outKijunSen, inHighF64)) {
      throw sharedMemory('ICHIMOKU', 'outKijunSen', 'prices.high');
    }
    inHighBody = outKijunSen;
  }
  if (outKijunSenArg !== undefined && inLowF64 === inLow && outKijunSen !== inLowF64 && overlaps(outKijunSen, inLowF64)) {
    if (overlapsPartly(outKijunSen, inLowF64)) {
      throw sharedMemory('ICHIMOKU', 'outKijunSen', 'prices.low');
    }
    inLowBody = outKijunSen;
  }
  if (outSenkouSpanAArg !== undefined && inHighF64 === inHigh && outSenkouSpanA !== inHighF64 && overlaps(outSenkouSpanA, inHighF64)) {
    if (overlapsPartly(outSenkouSpanA, inHighF64)) {
      throw sharedMemory('ICHIMOKU', 'outSenkouSpanA', 'prices.high');
    }
    inHighBody = outSenkouSpanA;
  }
  if (outSenkouSpanAArg !== undefined && inLowF64 === inLow && outSenkouSpanA !== inLowF64 && overlaps(outSenkouSpanA, inLowF64)) {
    if (overlapsPartly(outSenkouSpanA, inLowF64)) {
      throw sharedMemory('ICHIMOKU', 'outSenkouSpanA', 'prices.low');
    }
    inLowBody = outSenkouSpanA;
  }
  if (outSenkouSpanBArg !== undefined && inHighF64 === inHigh && outSenkouSpanB !== inHighF64 && overlaps(outSenkouSpanB, inHighF64)) {
    if (overlapsPartly(outSenkouSpanB, inHighF64)) {
      throw sharedMemory('ICHIMOKU', 'outSenkouSpanB', 'prices.high');
    }
    inHighBody = outSenkouSpanB;
  }
  if (outSenkouSpanBArg !== undefined && inLowF64 === inLow && outSenkouSpanB !== inLowF64 && overlaps(outSenkouSpanB, inLowF64)) {
    if (overlapsPartly(outSenkouSpanB, inLowF64)) {
      throw sharedMemory('ICHIMOKU', 'outSenkouSpanB', 'prices.low');
    }
    inLowBody = outSenkouSpanB;
  }
  if (outTenkanSenArg !== undefined && outKijunSenArg !== undefined && overlaps(outTenkanSen, outKijunSen)) {
    throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'outKijunSen');
  }
  if (outTenkanSenArg !== undefined && outSenkouSpanAArg !== undefined && overlaps(outTenkanSen, outSenkouSpanA)) {
    throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'outSenkouSpanA');
  }
  if (outTenkanSenArg !== undefined && outSenkouSpanBArg !== undefined && overlaps(outTenkanSen, outSenkouSpanB)) {
    throw sharedMemory('ICHIMOKU', 'outTenkanSen', 'outSenkouSpanB');
  }
  if (outKijunSenArg !== undefined && outSenkouSpanAArg !== undefined && overlaps(outKijunSen, outSenkouSpanA)) {
    throw sharedMemory('ICHIMOKU', 'outKijunSen', 'outSenkouSpanA');
  }
  if (outKijunSenArg !== undefined && outSenkouSpanBArg !== undefined && overlaps(outKijunSen, outSenkouSpanB)) {
    throw sharedMemory('ICHIMOKU', 'outKijunSen', 'outSenkouSpanB');
  }
  if (outSenkouSpanAArg !== undefined && outSenkouSpanBArg !== undefined && overlaps(outSenkouSpanA, outSenkouSpanB)) {
    throw sharedMemory('ICHIMOKU', 'outSenkouSpanA', 'outSenkouSpanB');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ichimokuImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, outBegIdx, outNBElement, outTenkanSen, outKijunSen, outSenkouSpanA, outSenkouSpanB);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ICHIMOKU', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outTenkanSen: count === outTenkanSen.length ? outTenkanSen : outTenkanSen.subarray(0, count), outKijunSen: count === outKijunSen.length ? outKijunSen : outKijunSen.subarray(0, count), outSenkouSpanA: count === outSenkouSpanA.length ? outSenkouSpanA : outSenkouSpanA.subarray(0, count), outSenkouSpanB: count === outSenkouSpanB.length ? outSenkouSpanB : outSenkouSpanB.subarray(0, count) };
}
