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
 *  103126 MF,CC  Creation (#568).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, ceLookbackPositional, ceOptionsOf } from '../shared/ce.ts';
import type { CeOptions, CeResult, ceLookback } from '../shared/ce.ts';

let ce_hhBuf_slot: Float64Array | null = null;
let ce_llBuf_slot: Float64Array | null = null;

/** @internal */
export function ceImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  optInMultiplier: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealLong: Float64Array,
  outRealShort: Float64Array,
): RetCode {
  let hhBuf!: Float64Array;
  let hhBuf_Idx = 0;
  let maxIdx_hhBuf = 0;
  let llBuf!: Float64Array;
  let i = 0;
  let ip = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let lastP = 0;
  let prevATR = 0;
  let periodTotal = 0;
  let wAlpha = 0;
  let wBeta = 0;
  let val2 = 0;
  let val3 = 0;
  let greatest = 0;
  let tempCY = 0;
  let tempLT = 0;
  let tempHT = 0;
  let tempReal = 0;
  let hhPre = 0;
  let llPre = 0;
  let sufHi = 0;
  let sufLo = 0;
  let highest = 0;
  let lowest = 0;
  let band = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 22;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMultiplier === Core.REAL_DEFAULT) {
    optInMultiplier = 3.0;
  } else if ((optInMultiplier = +optInMultiplier, !(optInMultiplier >= 0e0 && optInMultiplier <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if ((outRealLong === outRealShort)) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = ceLookbackPositional(optInTimePeriod, optInMultiplier, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  /* Two rolling extrema, van Herk / Gil-Werman, one buffer each: the window
   * ending in slot j is the current block's prefix extremum joined with the
   * previous block's suffix extremum from slot j+1. A slot holds the raw value
   * while its block is filling and is turned into the suffix extremum, in
   * place, when the block completes; slot j+1 is always still the previous
   * block's when slot j is filled. The high and low sides share an index.
   *
   * The extrema are exact, so both outputs must stay bit-identical to
   * TA_MAX(high) - x*TA_ATR and its mirror, whatever the block phase; only
   * the sign of a zero tied between +0.0 and -0.0 is free.
   */
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    hhBuf = ce_hhBuf_slot ?? new Float64Array(256);
    ce_hhBuf_slot = null;
  } else {
    hhBuf = new Float64Array(optInTimePeriod);
  }
  if (hhBuf.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_hhBuf = optInTimePeriod - 1;
  hhBuf_Idx = 0;
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    llBuf = ce_llBuf_slot ?? new Float64Array(256);
    ce_llBuf_slot = null;
  } else {
    llBuf = new Float64Array(optInTimePeriod);
  }
  if (llBuf.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  lastP = optInTimePeriod - 1;
  /* The Average True Range is carried inline rather than taken from a call,
   * so that the extreme window and the average advance together one bar at
   * a time and the body streams.
   *
   * The arithmetic order below is the bit-exactness contract with TA_ATR (do
   * not reorder): True Range from high-low, then the two previous-close
   * distances in that order; the seed summed from 0.0 over the first 'period'
   * True Ranges and divided once; the same two Wilder coefficients, wBeta
   * rounded and wAlpha derived from it, in one fused statement.
   */
  wBeta = (optInTimePeriod - 1) / optInTimePeriod;
  wAlpha = 1.0 - wBeta;
  today = startIdx - lookbackTotal + 1;
  periodTotal = 0.0;
  i = optInTimePeriod;
  while (i-- > 0) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    periodTotal += greatest;
    today += 1;
  }
  prevATR = periodTotal / optInTimePeriod;
  /* Skip the bars the lookback adds for the unstable period. Taking the count
   * from the lookback rather than naming the setting keeps the two from
   * disagreeing.
   */
  i = lookbackTotal - optInTimePeriod;
  while (i !== 0) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    prevATR = fma(wBeta, prevATR, wAlpha * greatest);
    today += 1;
    i -= 1;
  }
  /* prevATR is now the Average True Range of bar today-1, the first output
   * bar. Its extreme window is one whole block, taken straight from the
   * input.
   */
  highest = inHigh[today - 1];
  lowest = inLow[today - 1];
  hhBuf[lastP] = highest;
  llBuf[lastP] = lowest;
  ip = lastP;
  while (ip > 0) {
    ip -= 1;
    tempHT = inHigh[today - 1 - lastP + ip];
    tempLT = inLow[today - 1 - lastP + ip];
    if (tempHT > highest) {
      highest = tempHT;
    }
    if (tempLT < lowest) {
      lowest = tempLT;
    }
    hhBuf[ip] = highest;
    llBuf[ip] = lowest;
  }
  hhPre = highest;
  llPre = lowest;
  /* The multiple of the ATR is formed on its own, never fused into the
   * offset, so that each line is TA_MAX - x*TA_ATR (or its mirror) as a
   * caller composing the three functions would compute it.
   */
  band = optInMultiplier * prevATR;
  outRealLong[0] = highest - band;
  outRealShort[0] = lowest + band;
  outIdx = 1;
  while (today <= endIdx) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    prevATR = fma(wBeta, prevATR, wAlpha * greatest);
    /* Keep this shape: the prefix extreme selected in a local, the
     * block-start override after it, one store. A store made only when the
     * bar sets a new extreme, or the override ahead of the select, compiles
     * to a data-dependent branch in the stream step, where the prefix lives
     * in the handle.
     */
    highest = hhPre;
    lowest = llPre;
    if (tempHT > highest) {
      highest = tempHT;
    }
    if (tempLT < lowest) {
      lowest = tempLT;
    }
    if (hhBuf_Idx === 0) {
      highest = tempHT;
      lowest = tempLT;
    }
    hhPre = highest;
    llPre = lowest;
    if (hhBuf_Idx < lastP) {
      tempReal = hhBuf[hhBuf_Idx + 1];
      if (tempReal > highest) {
        highest = tempReal;
      }
      tempReal = llBuf[hhBuf_Idx + 1];
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    hhBuf[hhBuf_Idx] = tempHT;
    llBuf[hhBuf_Idx] = tempLT;
    hhBuf_Idx++;
    if (hhBuf_Idx > maxIdx_hhBuf) {
      hhBuf_Idx = 0;
    }
    band = optInMultiplier * prevATR;
    outRealLong[outIdx] = highest - band;
    outRealShort[outIdx] = lowest + band;
    /* A completed block becomes its suffix extrema. Nothing this bar reads
     * them, so the pass stays below the output stores, where the peek
     * frame never runs it.
     */
    if (hhBuf_Idx === 0) {
      sufHi = hhBuf[lastP];
      sufLo = llBuf[lastP];
      ip = lastP;
      while (ip > 1) {
        ip -= 1;
        tempReal = hhBuf[ip];
        if (tempReal > sufHi) {
          sufHi = tempReal;
        }
        hhBuf[ip] = sufHi;
        tempReal = llBuf[ip];
        if (tempReal < sufLo) {
          sufLo = tempReal;
        }
        llBuf[ip] = sufLo;
      }
    }
    outIdx += 1;
    today += 1;
  }
  if (hhBuf.length === 256) {
    ce_hhBuf_slot = hhBuf;
  }
  if (llBuf.length === 256) {
    ce_llBuf_slot = llBuf;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function cePositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInMultiplier: number,
  outRealLong: Float64Array,
  outRealShort: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CE', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMultiplier !== 'number') {
    optInMultiplier = requireReal('CE', 'multiplier', optInMultiplier);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CE', startIdx, endIdx);
  }
  const guardLookback = ceLookbackPositional(optInTimePeriod, optInMultiplier, core);
  if (guardLookback < 0) {
    throw rejectedParams('CE', PARAM_RANGES, optInTimePeriod, optInMultiplier);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CE', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CE', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CE', 'prices.close', inClose, guardInLen);
  }
  if (!(outRealLong instanceof Float64Array && outRealLong.length >= guardOutLen && outRealLong.length > 0 && Number.isInteger(outRealLong.length))) {
    requireOutput('CE', 'outLong', outRealLong, guardOutLen, Float64Array);
  }
  if (!(outRealShort instanceof Float64Array && outRealShort.length >= guardOutLen && outRealShort.length > 0 && Number.isInteger(outRealShort.length))) {
    requireOutput('CE', 'outShort', outRealShort, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outRealLong !== inHighF64 && overlaps(outRealLong, inHighF64)) {
    if (overlapsPartly(outRealLong, inHighF64)) {
      throw sharedMemory('CE', 'outLong', 'prices.high');
    }
    inHighBody = outRealLong;
  }
  if (outRealLong !== inLowF64 && overlaps(outRealLong, inLowF64)) {
    if (overlapsPartly(outRealLong, inLowF64)) {
      throw sharedMemory('CE', 'outLong', 'prices.low');
    }
    inLowBody = outRealLong;
  }
  if (outRealLong !== inCloseF64 && overlaps(outRealLong, inCloseF64)) {
    if (overlapsPartly(outRealLong, inCloseF64)) {
      throw sharedMemory('CE', 'outLong', 'prices.close');
    }
    inCloseBody = outRealLong;
  }
  if (outRealShort !== inHighF64 && overlaps(outRealShort, inHighF64)) {
    if (overlapsPartly(outRealShort, inHighF64)) {
      throw sharedMemory('CE', 'outShort', 'prices.high');
    }
    inHighBody = outRealShort;
  }
  if (outRealShort !== inLowF64 && overlaps(outRealShort, inLowF64)) {
    if (overlapsPartly(outRealShort, inLowF64)) {
      throw sharedMemory('CE', 'outShort', 'prices.low');
    }
    inLowBody = outRealShort;
  }
  if (outRealShort !== inCloseF64 && overlaps(outRealShort, inCloseF64)) {
    if (overlapsPartly(outRealShort, inCloseF64)) {
      throw sharedMemory('CE', 'outShort', 'prices.close');
    }
    inCloseBody = outRealShort;
  }
  if (overlaps(outRealLong, outRealShort)) {
    throw sharedMemory('CE', 'outLong', 'outShort');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ceImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInMultiplier, outBegIdx, outNBElement, outRealLong, outRealShort);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CE', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Le Beau's Chandelier Exit, a two-line volatility stop. The highest high of the
 * window is offset down, and the lowest low up, by a multiple of the Average True
 * Range, so each line hangs from the recent extreme at a distance that widens as
 * the true range grows. The long line is the exit for a long position and hangs
 * below the recent highs; the short line is the mirror for a short position, above
 * the recent lows.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ce](https://ta-lib.org/functions/ce).
 *
 * **Notes**
 * - The extremes are taken over the last TimePeriod bars. Le Beau anchors the
 *   highest high at the entry of the trade, which a function over a price series
 *   cannot know; the rolling window is what charting platforms plot under this
 *   name.
 * - The Average True Range is this library's, whose first value is the average of
 *   the first full period of true ranges that have a previous close. Platforms
 *   that start the true range on the very first bar give slightly different values
 *   on early bars; the difference decays as the average warms up.
 * - Both lines are emitted on every bar, each from the highs or the lows. A
 *   popular variant takes the extremes of the closes and keeps a single stop that
 *   only moves toward price until the trend flips; that variant is not this
 *   function.
 * - Neither line is always on its side of the other: with a small multiplier the
 *   long line sits above the short one.
 * - Both lines inherit the Average True Range's warm-up, so a caller who wants
 *   them converged sets `FuncUnstId.ATR`, exactly as when calling that function
 *   directly.
 * - The two lines are the Chande Kroll Stop with a stop period of 1, `outLong`
 *   being CKSP's `outHighStop`.
 *
 * `outLong[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link ceLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CeOptions}.
 * @returns `begIdx` and the values; see {@link CeResult}. Each output is a view of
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
 * import { ce } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outLong, outShort } = ce({ high, low, close }, {
 *   timePeriod: 22,
 *   multiplier: 3,
 * });
 * console.log(outLong.length + ' values from bar ' + begIdx + ':');
 * console.log('outLong = [' + outLong[0]?.toFixed(4) + ', ..., ' + outLong[outLong.length - 1]?.toFixed(4) + ']');
 * console.log('outShort = [' + outShort[0]?.toFixed(4) + ', ..., ' + outShort[outShort.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`min`](https://ta-lib.org/functions/min)
 * @see [`cksp`](https://ta-lib.org/functions/cksp)
 * @see [`supertrend`](https://ta-lib.org/functions/supertrend)
 * @see [`kc`](https://ta-lib.org/functions/kc)
 * @see [`sar`](https://ta-lib.org/functions/sar)
 */
export function ce(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CeOptions): CeResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('CE', 'prices', prices);
  }
  const o = ceOptionsOf('CE', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('CE', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('CE', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('CE', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInMultiplier = orDefault(o.multiplier, Core.REAL_DEFAULT);
  const core = coreOf('CE', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealLongArg = o.outLong;
  const outRealShortArg = o.outShort;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CE', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMultiplier !== 'number') {
    optInMultiplier = requireReal('CE', 'multiplier', optInMultiplier);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CE', startIdx, endIdx);
  }
  const guardLookback = ceLookbackPositional(optInTimePeriod, optInMultiplier, core);
  if (guardLookback < 0) {
    throw rejectedParams('CE', PARAM_RANGES, optInTimePeriod, optInMultiplier);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CE', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CE', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CE', 'prices.close', inClose, guardInLen);
  }
  if (outRealLongArg !== undefined && !(outRealLongArg instanceof Float64Array && outRealLongArg.length >= guardOutLen && outRealLongArg.length > 0 && Number.isInteger(outRealLongArg.length))) {
    requireOutput('CE', 'outLong', outRealLongArg, guardOutLen, Float64Array);
  }
  if (outRealShortArg !== undefined && !(outRealShortArg instanceof Float64Array && outRealShortArg.length >= guardOutLen && outRealShortArg.length > 0 && Number.isInteger(outRealShortArg.length))) {
    requireOutput('CE', 'outShort', outRealShortArg, guardOutLen, Float64Array);
  }
  const outRealLong = outRealLongArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealLongArg;
  const outRealShort = outRealShortArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealShortArg;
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
  if (outRealLongArg !== undefined && inHighF64 === inHigh && outRealLong !== inHighF64 && overlaps(outRealLong, inHighF64)) {
    if (overlapsPartly(outRealLong, inHighF64)) {
      throw sharedMemory('CE', 'outLong', 'prices.high');
    }
    inHighBody = outRealLong;
  }
  if (outRealLongArg !== undefined && inLowF64 === inLow && outRealLong !== inLowF64 && overlaps(outRealLong, inLowF64)) {
    if (overlapsPartly(outRealLong, inLowF64)) {
      throw sharedMemory('CE', 'outLong', 'prices.low');
    }
    inLowBody = outRealLong;
  }
  if (outRealLongArg !== undefined && inCloseF64 === inClose && outRealLong !== inCloseF64 && overlaps(outRealLong, inCloseF64)) {
    if (overlapsPartly(outRealLong, inCloseF64)) {
      throw sharedMemory('CE', 'outLong', 'prices.close');
    }
    inCloseBody = outRealLong;
  }
  if (outRealShortArg !== undefined && inHighF64 === inHigh && outRealShort !== inHighF64 && overlaps(outRealShort, inHighF64)) {
    if (overlapsPartly(outRealShort, inHighF64)) {
      throw sharedMemory('CE', 'outShort', 'prices.high');
    }
    inHighBody = outRealShort;
  }
  if (outRealShortArg !== undefined && inLowF64 === inLow && outRealShort !== inLowF64 && overlaps(outRealShort, inLowF64)) {
    if (overlapsPartly(outRealShort, inLowF64)) {
      throw sharedMemory('CE', 'outShort', 'prices.low');
    }
    inLowBody = outRealShort;
  }
  if (outRealShortArg !== undefined && inCloseF64 === inClose && outRealShort !== inCloseF64 && overlaps(outRealShort, inCloseF64)) {
    if (overlapsPartly(outRealShort, inCloseF64)) {
      throw sharedMemory('CE', 'outShort', 'prices.close');
    }
    inCloseBody = outRealShort;
  }
  if (outRealLongArg !== undefined && outRealShortArg !== undefined && overlaps(outRealLong, outRealShort)) {
    throw sharedMemory('CE', 'outLong', 'outShort');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ceImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInMultiplier, outBegIdx, outNBElement, outRealLong, outRealShort);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CE', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outLong: count === outRealLong.length ? outRealLong : outRealLong.subarray(0, count), outShort: count === outRealShort.length ? outRealShort : outRealShort.subarray(0, count) };
}
