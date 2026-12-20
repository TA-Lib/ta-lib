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
 *  090526 MF,CC  First version (issue #373).
 *  100626 MF,CC  Auto rule sized on the pole at 1/2: ceil(13*K/9) (#492).
 *  121126 MF,CC  haClose opaque to the optimizer in the loops (#636).
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, overlapsPartly, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { haLookbackPositional, haOptionsOf } from '../shared/ha.ts';
import type { HaOptions, HaResult, haLookback } from '../shared/ha.ts';

/** @internal */
export function haImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outHAOpen: Float64Array,
  outHAHigh: Float64Array,
  outHALow: Float64Array,
  outHAClose: Float64Array,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let haOpen = 0;
  let haClose = 0;
  let haHigh = 0;
  let haLow = 0;
  let tempOpen = 0;
  let tempHigh = 0;
  let tempLow = 0;
  let tempClose = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if ((outHAOpen === outHAHigh) || (outHAOpen === outHALow) || (outHAOpen === outHAClose) || (outHAHigh === outHALow) || (outHAHigh === outHAClose) || (outHALow === outHAClose)) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = haLookbackPositional(core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  /* The summation order ((O+H)+L)+C is the bit-exactness contract with every
   * external implementation of this indicator. TA_AVGPRICE is documented as
   * the same quantity but sums ((H+L)+C)+O, which is a different double on
   * some bars; the two are deliberately not unified.
   */
  today = startIdx - lookbackTotal;
  haOpen = (inOpen[today] + inClose[today]) / 2.0;
  haClose = (inOpen[today] + inHigh[today] + inLow[today] + inClose[today]) / 4.0;
  today += 1;
  /* Skip the unstable period. */
  i = lookbackTotal;
  while (i !== 0) {
    /* haOpen consumes the PREVIOUS candle on both sides of the midpoint, so
     * it must advance before haClose is overwritten. Swapping these two
     * still yields a plausible smoothed series.
     */
    haOpen = (haOpen + haClose) / 2.0;
    haClose = (inOpen[today] + inHigh[today] + inLow[today] + inClose[today]) / 4.0;
    today += 1;
    i -= 1;
  }
  tempHigh = inHigh[startIdx];
  tempLow = inLow[startIdx];
  /* The three-way extremum is spelled with plain comparisons, never the
   * max/min builtins: C's macros return their SECOND operand on a tie and
   * Rust's and Java's builtins do not, so a bar of signed zeros
   * emits different bytes per backend and the cross-language gate compares
   * bytes. Measured on (O,H,L,C) = (-0.0, +0.0, -0.0, -0.0).
   */
  haHigh = tempHigh;
  if (haOpen > haHigh) {
    haHigh = haOpen;
  }
  if (haClose > haHigh) {
    haHigh = haClose;
  }
  haLow = tempLow;
  if (haOpen < haLow) {
    haLow = haOpen;
  }
  if (haClose < haLow) {
    haLow = haClose;
  }
  outHAOpen[0] = haOpen;
  outHAHigh[0] = haHigh;
  outHALow[0] = haLow;
  outHAClose[0] = haClose;
  outIdx = 1;
  while (today <= endIdx) {
    /* Every price of the bar is read into a local before any output is
     * written, which is what lets an output alias any input: at startIdx 0
     * the store lands on the very slot the high and low were just read from.
     */
    tempOpen = inOpen[today];
    tempHigh = inHigh[today];
    tempLow = inLow[today];
    tempClose = inClose[today];
    haOpen = (haOpen + haClose) / 2.0;
    haClose = (tempOpen + tempHigh + tempLow + tempClose) / 4.0;
    haHigh = tempHigh;
    if (haOpen > haHigh) {
      haHigh = haOpen;
    }
    if (haClose > haHigh) {
      haHigh = haClose;
    }
    haLow = tempLow;
    if (haOpen < haLow) {
      haLow = haOpen;
    }
    if (haClose < haLow) {
      haLow = haClose;
    }
    outHAOpen[outIdx] = haOpen;
    outHAHigh[outIdx] = haHigh;
    outHALow[outIdx] = haLow;
    outHAClose[outIdx] = haClose;
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function haPositional(
  startIdx: number,
  endIdx: number,
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outHAOpen: Float64Array,
  outHAHigh: Float64Array,
  outHALow: Float64Array,
  outHAClose: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('HA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('HA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('HA', startIdx, endIdx);
  }
  const guardStart = clampedStart('HA', startIdx, haLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('HA', 'prices.open', inOpen, guardInLen);
  }
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('HA', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('HA', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('HA', 'prices.close', inClose, guardInLen);
  }
  if (!(outHAOpen instanceof Float64Array && outHAOpen.length >= guardOutLen && outHAOpen.length > 0 && Number.isInteger(outHAOpen.length))) {
    requireOutput('HA', 'outHaOpen', outHAOpen, guardOutLen, Float64Array);
  }
  if (!(outHAHigh instanceof Float64Array && outHAHigh.length >= guardOutLen && outHAHigh.length > 0 && Number.isInteger(outHAHigh.length))) {
    requireOutput('HA', 'outHaHigh', outHAHigh, guardOutLen, Float64Array);
  }
  if (!(outHALow instanceof Float64Array && outHALow.length >= guardOutLen && outHALow.length > 0 && Number.isInteger(outHALow.length))) {
    requireOutput('HA', 'outHaLow', outHALow, guardOutLen, Float64Array);
  }
  if (!(outHAClose instanceof Float64Array && outHAClose.length >= guardOutLen && outHAClose.length > 0 && Number.isInteger(outHAClose.length))) {
    requireOutput('HA', 'outHaClose', outHAClose, guardOutLen, Float64Array);
  }
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inOpenBody = inOpenF64;
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outHAOpen !== inOpenF64 && overlaps(outHAOpen, inOpenF64)) {
    if (overlapsPartly(outHAOpen, inOpenF64)) {
      throw sharedMemory('HA', 'outHaOpen', 'prices.open');
    }
    inOpenBody = outHAOpen;
  }
  if (outHAOpen !== inHighF64 && overlaps(outHAOpen, inHighF64)) {
    if (overlapsPartly(outHAOpen, inHighF64)) {
      throw sharedMemory('HA', 'outHaOpen', 'prices.high');
    }
    inHighBody = outHAOpen;
  }
  if (outHAOpen !== inLowF64 && overlaps(outHAOpen, inLowF64)) {
    if (overlapsPartly(outHAOpen, inLowF64)) {
      throw sharedMemory('HA', 'outHaOpen', 'prices.low');
    }
    inLowBody = outHAOpen;
  }
  if (outHAOpen !== inCloseF64 && overlaps(outHAOpen, inCloseF64)) {
    if (overlapsPartly(outHAOpen, inCloseF64)) {
      throw sharedMemory('HA', 'outHaOpen', 'prices.close');
    }
    inCloseBody = outHAOpen;
  }
  if (outHAHigh !== inOpenF64 && overlaps(outHAHigh, inOpenF64)) {
    if (overlapsPartly(outHAHigh, inOpenF64)) {
      throw sharedMemory('HA', 'outHaHigh', 'prices.open');
    }
    inOpenBody = outHAHigh;
  }
  if (outHAHigh !== inHighF64 && overlaps(outHAHigh, inHighF64)) {
    if (overlapsPartly(outHAHigh, inHighF64)) {
      throw sharedMemory('HA', 'outHaHigh', 'prices.high');
    }
    inHighBody = outHAHigh;
  }
  if (outHAHigh !== inLowF64 && overlaps(outHAHigh, inLowF64)) {
    if (overlapsPartly(outHAHigh, inLowF64)) {
      throw sharedMemory('HA', 'outHaHigh', 'prices.low');
    }
    inLowBody = outHAHigh;
  }
  if (outHAHigh !== inCloseF64 && overlaps(outHAHigh, inCloseF64)) {
    if (overlapsPartly(outHAHigh, inCloseF64)) {
      throw sharedMemory('HA', 'outHaHigh', 'prices.close');
    }
    inCloseBody = outHAHigh;
  }
  if (outHALow !== inOpenF64 && overlaps(outHALow, inOpenF64)) {
    if (overlapsPartly(outHALow, inOpenF64)) {
      throw sharedMemory('HA', 'outHaLow', 'prices.open');
    }
    inOpenBody = outHALow;
  }
  if (outHALow !== inHighF64 && overlaps(outHALow, inHighF64)) {
    if (overlapsPartly(outHALow, inHighF64)) {
      throw sharedMemory('HA', 'outHaLow', 'prices.high');
    }
    inHighBody = outHALow;
  }
  if (outHALow !== inLowF64 && overlaps(outHALow, inLowF64)) {
    if (overlapsPartly(outHALow, inLowF64)) {
      throw sharedMemory('HA', 'outHaLow', 'prices.low');
    }
    inLowBody = outHALow;
  }
  if (outHALow !== inCloseF64 && overlaps(outHALow, inCloseF64)) {
    if (overlapsPartly(outHALow, inCloseF64)) {
      throw sharedMemory('HA', 'outHaLow', 'prices.close');
    }
    inCloseBody = outHALow;
  }
  if (outHAClose !== inOpenF64 && overlaps(outHAClose, inOpenF64)) {
    if (overlapsPartly(outHAClose, inOpenF64)) {
      throw sharedMemory('HA', 'outHaClose', 'prices.open');
    }
    inOpenBody = outHAClose;
  }
  if (outHAClose !== inHighF64 && overlaps(outHAClose, inHighF64)) {
    if (overlapsPartly(outHAClose, inHighF64)) {
      throw sharedMemory('HA', 'outHaClose', 'prices.high');
    }
    inHighBody = outHAClose;
  }
  if (outHAClose !== inLowF64 && overlaps(outHAClose, inLowF64)) {
    if (overlapsPartly(outHAClose, inLowF64)) {
      throw sharedMemory('HA', 'outHaClose', 'prices.low');
    }
    inLowBody = outHAClose;
  }
  if (outHAClose !== inCloseF64 && overlaps(outHAClose, inCloseF64)) {
    if (overlapsPartly(outHAClose, inCloseF64)) {
      throw sharedMemory('HA', 'outHaClose', 'prices.close');
    }
    inCloseBody = outHAClose;
  }
  if (overlaps(outHAOpen, outHAHigh)) {
    throw sharedMemory('HA', 'outHaOpen', 'outHaHigh');
  }
  if (overlaps(outHAOpen, outHALow)) {
    throw sharedMemory('HA', 'outHaOpen', 'outHaLow');
  }
  if (overlaps(outHAOpen, outHAClose)) {
    throw sharedMemory('HA', 'outHaOpen', 'outHaClose');
  }
  if (overlaps(outHAHigh, outHALow)) {
    throw sharedMemory('HA', 'outHaHigh', 'outHaLow');
  }
  if (overlaps(outHAHigh, outHAClose)) {
    throw sharedMemory('HA', 'outHaHigh', 'outHaClose');
  }
  if (overlaps(outHALow, outHAClose)) {
    throw sharedMemory('HA', 'outHaLow', 'outHaClose');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = haImpl(core, startIdx, endIdx, inOpenBody, inHighBody, inLowBody, inCloseBody, outBegIdx, outNBElement, outHAOpen, outHAHigh, outHALow, outHAClose);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Heikin-Ashi candles: an OHLC-to-OHLC transform that replaces each bar with a
 * smoothed synthetic candle. The synthetic close is the bar's four-price average,
 * the synthetic open is the midpoint of the previous synthetic candle's own open
 * and close, and the synthetic high and low extend the raw extremes far enough to
 * contain that pair. Read the result as a trend filter rather than as price:
 * consecutive candles of one colour run longer than on the raw chart, small
 * counter-trend bars are absorbed, and a candle with no shadow on the trend side
 * is the usual continuation cue. The cost is that the synthetic open and close are
 * not tradeable prices and gaps disappear entirely, so orders must still be placed
 * against the raw series. `HA` is recursive: every candle carries the previous
 * one, so the first candle of a request is seeded from its own bar and its
 * influence halves on each bar that follows.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ha](https://ta-lib.org/functions/ha).
 *
 * **Notes**
 * - The first candle has no predecessor, so its open is seeded with the midpoint
 *   of the raw open and close. Other conventions exist — ta4j emits the raw bar
 *   unchanged as its first candle — and they differ only while the seed still
 *   carries weight.
 * - Both divisors are exact powers of two, so implementations that scale by `0.5`
 *   and `0.25` produce the same doubles as those that divide by 2 and 4.
 * - The unstable period discards candles of warm-up before the first output,
 *   trading history for a smaller residual difference between two requests that
 *   start at different bars.
 * - Averaging four prices of one bar is also what
 *   [`AVGPRICE`](https://ta-lib.org/functions/avgprice) computes, but it sums them
 *   in a different order, so the two can differ in the last bits.
 *
 * `outHaOpen[k]` is the value at input bar `begIdx + k`; every output is exactly
 * as long as the number of values written, and nothing is padded. A range that
 * ends before {@link haLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `open`: Open price of
 *   each bar. `high`: High price of each bar. `low`: Low price of each bar. `close`:
 *   Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link HaOptions}.
 * @returns `begIdx` and the values; see {@link HaResult}. Each output is a view of
 *   its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an input too short for the
 *   range, a buffer that is empty, too short or of the wrong type, two buffers
 *   sharing memory or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { ha } from 'ta-lib';
 *
 * const open = new Float64Array(252); // your data, oldest first
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outHaOpen,
 *   outHaHigh,
 *   outHaLow,
 *   outHaClose,
 * } = ha({ open, high, low, close });
 * console.log(outHaOpen.length + ' values from bar ' + begIdx + ':');
 * console.log('outHaOpen = [' + outHaOpen[0]?.toFixed(4) + ', ..., ' + outHaOpen[outHaOpen.length - 1]?.toFixed(4) + ']');
 * console.log('outHaHigh = [' + outHaHigh[0]?.toFixed(4) + ', ..., ' + outHaHigh[outHaHigh.length - 1]?.toFixed(4) + ']');
 * console.log('outHaLow = [' + outHaLow[0]?.toFixed(4) + ', ..., ' + outHaLow[outHaLow.length - 1]?.toFixed(4) + ']');
 * console.log('outHaClose = [' + outHaClose[0]?.toFixed(4) + ', ..., ' + outHaClose[outHaClose.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`avgprice`](https://ta-lib.org/functions/avgprice)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`typprice`](https://ta-lib.org/functions/typprice)
 * @see [`wclprice`](https://ta-lib.org/functions/wclprice)
 */
export function ha(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: HaOptions): HaResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('HA', 'prices', prices);
  }
  const o = haOptionsOf('HA', options);
  if (o.endIdx === undefined) {
    if (prices.open == null || typeof prices.open !== 'object' || !(prices.open.length >= 1) || !Number.isInteger(prices.open.length)) {
      requireSeries('HA', 'prices.open', prices.open);
    }
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('HA', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('HA', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('HA', 'prices.close', prices.close);
    }
  }
  const core = coreOf('HA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.open.length - 1 : o.endIdx;
  const inOpen = prices.open;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outHAOpenArg = o.outHaOpen;
  const outHAHighArg = o.outHaHigh;
  const outHALowArg = o.outHaLow;
  const outHACloseArg = o.outHaClose;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('HA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('HA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('HA', startIdx, endIdx);
  }
  const guardStart = clampedStart('HA', startIdx, haLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('HA', 'prices.open', inOpen, guardInLen);
  }
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('HA', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('HA', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('HA', 'prices.close', inClose, guardInLen);
  }
  if (outHAOpenArg !== undefined && !(outHAOpenArg instanceof Float64Array && outHAOpenArg.length >= guardOutLen && outHAOpenArg.length > 0 && Number.isInteger(outHAOpenArg.length))) {
    requireOutput('HA', 'outHaOpen', outHAOpenArg, guardOutLen, Float64Array);
  }
  if (outHAHighArg !== undefined && !(outHAHighArg instanceof Float64Array && outHAHighArg.length >= guardOutLen && outHAHighArg.length > 0 && Number.isInteger(outHAHighArg.length))) {
    requireOutput('HA', 'outHaHigh', outHAHighArg, guardOutLen, Float64Array);
  }
  if (outHALowArg !== undefined && !(outHALowArg instanceof Float64Array && outHALowArg.length >= guardOutLen && outHALowArg.length > 0 && Number.isInteger(outHALowArg.length))) {
    requireOutput('HA', 'outHaLow', outHALowArg, guardOutLen, Float64Array);
  }
  if (outHACloseArg !== undefined && !(outHACloseArg instanceof Float64Array && outHACloseArg.length >= guardOutLen && outHACloseArg.length > 0 && Number.isInteger(outHACloseArg.length))) {
    requireOutput('HA', 'outHaClose', outHACloseArg, guardOutLen, Float64Array);
  }
  const outHAOpen = outHAOpenArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outHAOpenArg;
  const outHAHigh = outHAHighArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outHAHighArg;
  const outHALow = outHALowArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outHALowArg;
  const outHAClose = outHACloseArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outHACloseArg;
  const inOpenSlot = Array.isArray(inOpen) ? inputSlot(0, inOpen, endIdx + 1) : null;
  const inOpenF64 = inOpenSlot === null ? float64(inOpen) : inOpenSlot;
  if (inOpenSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inOpenSlot[i] = inOpen[i];
    }
  }
  const inHighSlot = Array.isArray(inHigh) ? inputSlot(1, inHigh, endIdx + 1) : null;
  const inHighF64 = inHighSlot === null ? float64(inHigh) : inHighSlot;
  if (inHighSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inHighSlot[i] = inHigh[i];
    }
  }
  const inLowSlot = Array.isArray(inLow) ? inputSlot(2, inLow, endIdx + 1) : null;
  const inLowF64 = inLowSlot === null ? float64(inLow) : inLowSlot;
  if (inLowSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inLowSlot[i] = inLow[i];
    }
  }
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(3, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  let inOpenBody = inOpenF64;
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outHAOpenArg !== undefined && inOpenF64 === inOpen && outHAOpen !== inOpenF64 && overlaps(outHAOpen, inOpenF64)) {
    if (overlapsPartly(outHAOpen, inOpenF64)) {
      throw sharedMemory('HA', 'outHaOpen', 'prices.open');
    }
    inOpenBody = outHAOpen;
  }
  if (outHAOpenArg !== undefined && inHighF64 === inHigh && outHAOpen !== inHighF64 && overlaps(outHAOpen, inHighF64)) {
    if (overlapsPartly(outHAOpen, inHighF64)) {
      throw sharedMemory('HA', 'outHaOpen', 'prices.high');
    }
    inHighBody = outHAOpen;
  }
  if (outHAOpenArg !== undefined && inLowF64 === inLow && outHAOpen !== inLowF64 && overlaps(outHAOpen, inLowF64)) {
    if (overlapsPartly(outHAOpen, inLowF64)) {
      throw sharedMemory('HA', 'outHaOpen', 'prices.low');
    }
    inLowBody = outHAOpen;
  }
  if (outHAOpenArg !== undefined && inCloseF64 === inClose && outHAOpen !== inCloseF64 && overlaps(outHAOpen, inCloseF64)) {
    if (overlapsPartly(outHAOpen, inCloseF64)) {
      throw sharedMemory('HA', 'outHaOpen', 'prices.close');
    }
    inCloseBody = outHAOpen;
  }
  if (outHAHighArg !== undefined && inOpenF64 === inOpen && outHAHigh !== inOpenF64 && overlaps(outHAHigh, inOpenF64)) {
    if (overlapsPartly(outHAHigh, inOpenF64)) {
      throw sharedMemory('HA', 'outHaHigh', 'prices.open');
    }
    inOpenBody = outHAHigh;
  }
  if (outHAHighArg !== undefined && inHighF64 === inHigh && outHAHigh !== inHighF64 && overlaps(outHAHigh, inHighF64)) {
    if (overlapsPartly(outHAHigh, inHighF64)) {
      throw sharedMemory('HA', 'outHaHigh', 'prices.high');
    }
    inHighBody = outHAHigh;
  }
  if (outHAHighArg !== undefined && inLowF64 === inLow && outHAHigh !== inLowF64 && overlaps(outHAHigh, inLowF64)) {
    if (overlapsPartly(outHAHigh, inLowF64)) {
      throw sharedMemory('HA', 'outHaHigh', 'prices.low');
    }
    inLowBody = outHAHigh;
  }
  if (outHAHighArg !== undefined && inCloseF64 === inClose && outHAHigh !== inCloseF64 && overlaps(outHAHigh, inCloseF64)) {
    if (overlapsPartly(outHAHigh, inCloseF64)) {
      throw sharedMemory('HA', 'outHaHigh', 'prices.close');
    }
    inCloseBody = outHAHigh;
  }
  if (outHALowArg !== undefined && inOpenF64 === inOpen && outHALow !== inOpenF64 && overlaps(outHALow, inOpenF64)) {
    if (overlapsPartly(outHALow, inOpenF64)) {
      throw sharedMemory('HA', 'outHaLow', 'prices.open');
    }
    inOpenBody = outHALow;
  }
  if (outHALowArg !== undefined && inHighF64 === inHigh && outHALow !== inHighF64 && overlaps(outHALow, inHighF64)) {
    if (overlapsPartly(outHALow, inHighF64)) {
      throw sharedMemory('HA', 'outHaLow', 'prices.high');
    }
    inHighBody = outHALow;
  }
  if (outHALowArg !== undefined && inLowF64 === inLow && outHALow !== inLowF64 && overlaps(outHALow, inLowF64)) {
    if (overlapsPartly(outHALow, inLowF64)) {
      throw sharedMemory('HA', 'outHaLow', 'prices.low');
    }
    inLowBody = outHALow;
  }
  if (outHALowArg !== undefined && inCloseF64 === inClose && outHALow !== inCloseF64 && overlaps(outHALow, inCloseF64)) {
    if (overlapsPartly(outHALow, inCloseF64)) {
      throw sharedMemory('HA', 'outHaLow', 'prices.close');
    }
    inCloseBody = outHALow;
  }
  if (outHACloseArg !== undefined && inOpenF64 === inOpen && outHAClose !== inOpenF64 && overlaps(outHAClose, inOpenF64)) {
    if (overlapsPartly(outHAClose, inOpenF64)) {
      throw sharedMemory('HA', 'outHaClose', 'prices.open');
    }
    inOpenBody = outHAClose;
  }
  if (outHACloseArg !== undefined && inHighF64 === inHigh && outHAClose !== inHighF64 && overlaps(outHAClose, inHighF64)) {
    if (overlapsPartly(outHAClose, inHighF64)) {
      throw sharedMemory('HA', 'outHaClose', 'prices.high');
    }
    inHighBody = outHAClose;
  }
  if (outHACloseArg !== undefined && inLowF64 === inLow && outHAClose !== inLowF64 && overlaps(outHAClose, inLowF64)) {
    if (overlapsPartly(outHAClose, inLowF64)) {
      throw sharedMemory('HA', 'outHaClose', 'prices.low');
    }
    inLowBody = outHAClose;
  }
  if (outHACloseArg !== undefined && inCloseF64 === inClose && outHAClose !== inCloseF64 && overlaps(outHAClose, inCloseF64)) {
    if (overlapsPartly(outHAClose, inCloseF64)) {
      throw sharedMemory('HA', 'outHaClose', 'prices.close');
    }
    inCloseBody = outHAClose;
  }
  if (outHAOpenArg !== undefined && outHAHighArg !== undefined && overlaps(outHAOpen, outHAHigh)) {
    throw sharedMemory('HA', 'outHaOpen', 'outHaHigh');
  }
  if (outHAOpenArg !== undefined && outHALowArg !== undefined && overlaps(outHAOpen, outHALow)) {
    throw sharedMemory('HA', 'outHaOpen', 'outHaLow');
  }
  if (outHAOpenArg !== undefined && outHACloseArg !== undefined && overlaps(outHAOpen, outHAClose)) {
    throw sharedMemory('HA', 'outHaOpen', 'outHaClose');
  }
  if (outHAHighArg !== undefined && outHALowArg !== undefined && overlaps(outHAHigh, outHALow)) {
    throw sharedMemory('HA', 'outHaHigh', 'outHaLow');
  }
  if (outHAHighArg !== undefined && outHACloseArg !== undefined && overlaps(outHAHigh, outHAClose)) {
    throw sharedMemory('HA', 'outHaHigh', 'outHaClose');
  }
  if (outHALowArg !== undefined && outHACloseArg !== undefined && overlaps(outHALow, outHAClose)) {
    throw sharedMemory('HA', 'outHaLow', 'outHaClose');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = haImpl(core, startIdx, endIdx, inOpenBody, inHighBody, inLowBody, inCloseBody, outBegIdx, outNBElement, outHAOpen, outHAHigh, outHALow, outHAClose);
  returnInput(0, inOpenSlot);
  returnInput(1, inHighSlot);
  returnInput(2, inLowSlot);
  returnInput(3, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outHaOpen: count === outHAOpen.length ? outHAOpen : outHAOpen.subarray(0, count), outHaHigh: count === outHAHigh.length ? outHAHigh : outHAHigh.subarray(0, count), outHaLow: count === outHALow.length ? outHALow : outHALow.subarray(0, count), outHaClose: count === outHAClose.length ? outHAClose : outHAClose.subarray(0, count) };
}
