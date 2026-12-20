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
 *  090126 MF,CC  First version (issue #272).
 *  090326 MF,CC  #338 Two-coefficient Wilder step, in lockstep with TA_ATR.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, supertrendLookbackPositional, supertrendOptionsOf } from '../shared/supertrend.ts';
import type { SupertrendOptions, SupertrendResult, supertrendLookback } from '../shared/supertrend.ts';

/** @internal */
export function supertrendImpl(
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
  outSupertrend: Float64Array,
  outTrend: Int32Array,
): RetCode {
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let isUptrend = 0;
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
  let medianPrice = 0;
  let band = 0;
  let basicUpper = 0;
  let basicLower = 0;
  let finalUpper = 0;
  let finalLower = 0;
  let closeToday = 0;
  let prevClose = 0;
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
  if (optInMultiplier === Core.REAL_DEFAULT) {
    optInMultiplier = 3.0;
  } else if ((optInMultiplier = +optInMultiplier, !(optInMultiplier >= 0e0 && optInMultiplier <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = supertrendLookbackPositional(optInTimePeriod, optInMultiplier, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  /* The Average True Range is carried inline rather than taken from a call,
   * because the band and the ratchet advance together one bar at a time and a
   * whole-range buffer between them would not stream.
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
  /* Skip the Average True Range's unstable period. Taking the count from the
   * lookback rather than naming the setting keeps the two from disagreeing.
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
  /* The first bar has no band to ratchet against and no trend to carry, so
   * both bands take their unclamped value and the trend is seeded long, as
   * ta4j's SuperTrendIndicator does. The formula does not settle this and the
   * published implementations are split on it, so the choice is a convention:
   * it stays visible for as long as the first trend lasts, and on a series
   * whose close never leaves the band it never washes out at all.
   */
  medianPrice = (inHigh[startIdx] + inLow[startIdx]) / 2.0;
  band = optInMultiplier * prevATR;
  finalUpper = medianPrice + band;
  finalLower = medianPrice - band;
  isUptrend = 1;
  prevClose = inClose[startIdx];
  outSupertrend[0] = finalLower;
  outTrend[0] = 1;
  outIdx = 1;
  today = startIdx + 1;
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
    medianPrice = (tempHT + tempLT) / 2.0;
    band = optInMultiplier * prevATR;
    basicUpper = medianPrice + band;
    basicLower = medianPrice - band;
    /* Each band ratchets toward price and is released only by a close on its
     * far side. Nothing keeps the two ordered -- each is released by its own
     * condition, so the lower one can end up above the upper one -- and where
     * that happens a flip puts the emitted band on the far side of the close.
     * The line is therefore NOT monotone within a trend, and the flag does not
     * always say which side of the line price is on; both read as invariants
     * and neither is one.
     */
    if (basicUpper < finalUpper || prevClose > finalUpper) {
      finalUpper = basicUpper;
    }
    if (basicLower > finalLower || prevClose < finalLower) {
      finalLower = basicLower;
    }
    closeToday = inClose[today];
    /* The trend is carried in its own variable rather than recovered by
     * comparing the previous output against the previous bands. The two
     * carried bands do coincide on some bars -- always on a bar with no true
     * range, and on some of them at a multiplier of zero -- and there that
     * comparison cannot tell them apart, so it would silently lose the
     * hysteresis on exactly the flat input a corpus of real prices lacks.
     */
    if (isUptrend !== 0) {
      if (closeToday < finalLower) {
        isUptrend = 0;
      }
    } else if (closeToday > finalUpper) {
      isUptrend = 1;
    }
    if (isUptrend !== 0) {
      outSupertrend[outIdx] = finalLower;
      outTrend[outIdx] = 1;
    } else {
      outSupertrend[outIdx] = finalUpper;
      outTrend[outIdx] = -1;
    }
    prevClose = closeToday;
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function supertrendPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInMultiplier: number,
  outSupertrend: Float64Array,
  outTrend: Int32Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SUPERTREND', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SUPERTREND', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SUPERTREND', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMultiplier !== 'number') {
    optInMultiplier = requireReal('SUPERTREND', 'multiplier', optInMultiplier);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SUPERTREND', startIdx, endIdx);
  }
  const guardLookback = supertrendLookbackPositional(optInTimePeriod, optInMultiplier, core);
  if (guardLookback < 0) {
    throw rejectedParams('SUPERTREND', PARAM_RANGES, optInTimePeriod, optInMultiplier);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('SUPERTREND', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('SUPERTREND', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('SUPERTREND', 'prices.close', inClose, guardInLen);
  }
  if (!(outSupertrend instanceof Float64Array && outSupertrend.length >= guardOutLen && outSupertrend.length > 0 && Number.isInteger(outSupertrend.length))) {
    requireOutput('SUPERTREND', 'outSupertrend', outSupertrend, guardOutLen, Float64Array);
  }
  if (!(outTrend instanceof Int32Array && outTrend.length >= guardOutLen && outTrend.length > 0 && Number.isInteger(outTrend.length))) {
    requireOutput('SUPERTREND', 'outTrend', outTrend, guardOutLen, Int32Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outSupertrend !== inHighF64 && overlaps(outSupertrend, inHighF64)) {
    if (overlapsPartly(outSupertrend, inHighF64)) {
      throw sharedMemory('SUPERTREND', 'outSupertrend', 'prices.high');
    }
    inHighBody = outSupertrend;
  }
  if (outSupertrend !== inLowF64 && overlaps(outSupertrend, inLowF64)) {
    if (overlapsPartly(outSupertrend, inLowF64)) {
      throw sharedMemory('SUPERTREND', 'outSupertrend', 'prices.low');
    }
    inLowBody = outSupertrend;
  }
  if (outSupertrend !== inCloseF64 && overlaps(outSupertrend, inCloseF64)) {
    if (overlapsPartly(outSupertrend, inCloseF64)) {
      throw sharedMemory('SUPERTREND', 'outSupertrend', 'prices.close');
    }
    inCloseBody = outSupertrend;
  }
  if (overlaps(outTrend, inHighF64)) {
    throw sharedMemory('SUPERTREND', 'outTrend', 'prices.high');
  }
  if (overlaps(outTrend, inLowF64)) {
    throw sharedMemory('SUPERTREND', 'outTrend', 'prices.low');
  }
  if (overlaps(outTrend, inCloseF64)) {
    throw sharedMemory('SUPERTREND', 'outTrend', 'prices.close');
  }
  if (overlaps(outSupertrend, outTrend)) {
    throw sharedMemory('SUPERTREND', 'outSupertrend', 'outTrend');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = supertrendImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInMultiplier, outBegIdx, outNBElement, outSupertrend, outTrend);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SUPERTREND', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * An ATR-scaled trailing band that follows price on one side at a time and flips
 * to the other side when the close breaks through it. The trend rides the lower
 * band while it is up and the upper band while it is down, so the line is usually
 * below price in an uptrend and above it in a downtrend, and the flip is the
 * signal. Attributed to Olivier Seban.
 *
 * Formula and more info at
 * [ta-lib.org/functions/supertrend](https://ta-lib.org/functions/supertrend).
 *
 * **Notes**
 * - Both bands are carried forward on every bar, and the trend is decided against
 *   the current bar's band. This is the form Investopedia, TradingView and ta4j
 *   all describe. A second published form, from the AmiBroker script attributed to
 *   Seban, carries only the band the trend is riding and lets the other float
 *   free; the two agree on almost every bar and part company at a flip, where this
 *   form hands back a band it has been carrying all along and that one hands back
 *   a fresh value.
 * - The recurrence has no value before the first bar it can be computed on, so the
 *   trend is seeded up there and both bands take their unclamped value. Published
 *   implementations are split on that seed; this is ta4j's. The choice stays
 *   visible for as long as the first trend lasts, it never washes out on a series
 *   whose close never leaves the band, and it is why the same bar computed from a
 *   later start index can differ.
 * - The direction is reported as +1 for an uptrend and -1 for a downtrend, the
 *   sign every other signed output in this library uses for bullish. TradingView's
 *   built-in `ta.supertrend` returns the opposite signs for the same two states,
 *   and seeds the other way; a strategy ported from Pine has to swap them.
 * - The two carried bands are released by different conditions, so nothing keeps
 *   the lower one below the upper one. Where they cross, a flip leaves the line on
 *   the far side of the close, and within a single trend the line can widen away
 *   from price instead of tightening toward it. Both are ordinary consequences of
 *   the published formula, not a variation on it; they are simply not the
 *   guarantees the indicator is usually described as giving.
 * - A multiplier of zero is degenerate but defined: the two basic bands collapse
 *   onto the median price exactly. The carried bands do not collapse with them —
 *   each is still released by its own condition — so they coincide on some bars
 *   and differ on others, and the trend flips on most bars rather than on every
 *   one.
 * - The band inherits the Average True Range's warm-up, so a caller who wants it
 *   converged sets `FuncUnstId.ATR`, exactly as when calling that function
 *   directly.
 *
 * `outSupertrend[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link supertrendLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link SupertrendOptions}.
 * @returns `begIdx` and the values; see {@link SupertrendResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { supertrend } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outSupertrend, outTrend } = supertrend({ high, low, close }, {
 *   timePeriod: 10,
 *   multiplier: 3,
 * });
 * console.log(outSupertrend.length + ' values from bar ' + begIdx + ':');
 * console.log('outSupertrend = [' + outSupertrend[0]?.toFixed(4) + ', ..., ' + outSupertrend[outSupertrend.length - 1]?.toFixed(4) + ']');
 * console.log('outTrend = [' + outTrend[0] + ', ..., ' + outTrend[outTrend.length - 1] + ']');
 * ```
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`sar`](https://ta-lib.org/functions/sar)
 * @see [`sarext`](https://ta-lib.org/functions/sarext)
 * @see [`kc`](https://ta-lib.org/functions/kc)
 */
export function supertrend(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: SupertrendOptions): SupertrendResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('SUPERTREND', 'prices', prices);
  }
  const o = supertrendOptionsOf('SUPERTREND', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('SUPERTREND', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('SUPERTREND', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('SUPERTREND', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInMultiplier = orDefault(o.multiplier, Core.REAL_DEFAULT);
  const core = coreOf('SUPERTREND', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outSupertrendArg = o.outSupertrend;
  const outTrendArg = o.outTrend;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SUPERTREND', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SUPERTREND', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SUPERTREND', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMultiplier !== 'number') {
    optInMultiplier = requireReal('SUPERTREND', 'multiplier', optInMultiplier);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SUPERTREND', startIdx, endIdx);
  }
  const guardLookback = supertrendLookbackPositional(optInTimePeriod, optInMultiplier, core);
  if (guardLookback < 0) {
    throw rejectedParams('SUPERTREND', PARAM_RANGES, optInTimePeriod, optInMultiplier);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('SUPERTREND', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('SUPERTREND', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('SUPERTREND', 'prices.close', inClose, guardInLen);
  }
  if (outSupertrendArg !== undefined && !(outSupertrendArg instanceof Float64Array && outSupertrendArg.length >= guardOutLen && outSupertrendArg.length > 0 && Number.isInteger(outSupertrendArg.length))) {
    requireOutput('SUPERTREND', 'outSupertrend', outSupertrendArg, guardOutLen, Float64Array);
  }
  if (outTrendArg !== undefined && !(outTrendArg instanceof Int32Array && outTrendArg.length >= guardOutLen && outTrendArg.length > 0 && Number.isInteger(outTrendArg.length))) {
    requireOutput('SUPERTREND', 'outTrend', outTrendArg, guardOutLen, Int32Array);
  }
  const outSupertrend = outSupertrendArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outSupertrendArg;
  const outTrend = outTrendArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outTrendArg;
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
  if (outSupertrendArg !== undefined && inHighF64 === inHigh && outSupertrend !== inHighF64 && overlaps(outSupertrend, inHighF64)) {
    if (overlapsPartly(outSupertrend, inHighF64)) {
      throw sharedMemory('SUPERTREND', 'outSupertrend', 'prices.high');
    }
    inHighBody = outSupertrend;
  }
  if (outSupertrendArg !== undefined && inLowF64 === inLow && outSupertrend !== inLowF64 && overlaps(outSupertrend, inLowF64)) {
    if (overlapsPartly(outSupertrend, inLowF64)) {
      throw sharedMemory('SUPERTREND', 'outSupertrend', 'prices.low');
    }
    inLowBody = outSupertrend;
  }
  if (outSupertrendArg !== undefined && inCloseF64 === inClose && outSupertrend !== inCloseF64 && overlaps(outSupertrend, inCloseF64)) {
    if (overlapsPartly(outSupertrend, inCloseF64)) {
      throw sharedMemory('SUPERTREND', 'outSupertrend', 'prices.close');
    }
    inCloseBody = outSupertrend;
  }
  if (outTrendArg !== undefined && inHighF64 === inHigh && overlaps(outTrend, inHighF64)) {
    throw sharedMemory('SUPERTREND', 'outTrend', 'prices.high');
  }
  if (outTrendArg !== undefined && inLowF64 === inLow && overlaps(outTrend, inLowF64)) {
    throw sharedMemory('SUPERTREND', 'outTrend', 'prices.low');
  }
  if (outTrendArg !== undefined && inCloseF64 === inClose && overlaps(outTrend, inCloseF64)) {
    throw sharedMemory('SUPERTREND', 'outTrend', 'prices.close');
  }
  if (outSupertrendArg !== undefined && outTrendArg !== undefined && overlaps(outSupertrend, outTrend)) {
    throw sharedMemory('SUPERTREND', 'outSupertrend', 'outTrend');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = supertrendImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInMultiplier, outBegIdx, outNBElement, outSupertrend, outTrend);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SUPERTREND', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outSupertrend: count === outSupertrend.length ? outSupertrend : outSupertrend.subarray(0, count), outTrend: count === outTrend.length ? outTrend : outTrend.subarray(0, count) };
}
