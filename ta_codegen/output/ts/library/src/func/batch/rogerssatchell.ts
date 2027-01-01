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
 *  100526 KL,CC  Creation (#483).
 *  100526 MF,CC  Carry the window's terms in a ring (#483).
 *  100526 MF,CC  Rebuild trigger compares magnitudes (#483).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, rogerssatchellLookbackPositional, rogerssatchellOptionsOf } from '../shared/rogerssatchell.ts';
import type { RogerssatchellOptions, RogerssatchellResult, rogerssatchellLookback } from '../shared/rogerssatchell.ts';

let rogerssatchell_termRing_slot: Float64Array | null = null;

/** @internal */
export function rogerssatchellImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  optInAnnualization: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let o = 0;
  let h = 0;
  let l = 0;
  let c = 0;
  let p1 = 0;
  let p2 = 0;
  let term = 0;
  let periodTotal = 0;
  let windowTotal = 0;
  let windowMagnitude = 0;
  let peakTotal = 0;
  let sqrtA = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let barsSinceRebuild = 0;
  let termRing!: Float64Array;
  let termRing_Idx = 0;
  let maxIdx_termRing = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInAnnualization === Core.REAL_DEFAULT) {
    optInAnnualization = 252.0;
  } else if ((optInAnnualization = +optInAnnualization, !(optInAnnualization >= 0e0 && optInAnnualization <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  /* Each bar's term costs four logarithms, so it is computed once and kept
   * until it leaves the window. That also makes outReal safe to alias any
   * input: a bar is never read again once it has been consumed.
   */
  nbInitialElementNeeded = optInTimePeriod - 1;
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    termRing = rogerssatchell_termRing_slot ?? new Float64Array(256);
    rogerssatchell_termRing_slot = null;
  } else {
    termRing = new Float64Array(optInTimePeriod);
  }
  if (termRing.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_termRing = optInTimePeriod - 1;
  termRing_Idx = 0;
  /* Rogers and Satchell, The Annals of Applied Probability 1(4):504-512 (1991),
   * eq. (2): with the log price measured from the bar's open, S1 = ln(H/O),
   * I1 = ln(L/O) and X1 = ln(C/O), one bar's estimate of its variance is
   * S1(S1 - X1) + I1(I1 - X1) = ln(H/C)ln(H/O) + ln(L/C)ln(L/O), unbiased
   * whatever the drift. The window mean, the root and the annual scale are
   * convention, not the paper's.
   *
   * Keep sqrt(A) a separate factor applied last: A = 1.0 is then an exact
   * identity and the annualised output is exactly sqrt(A) times the per-bar
   * one. Folding A under the root moves both by an ulp.
   */
  sqrtA = Math.sqrt(optInAnnualization);
  periodTotal = 0.0;
  for (j = startIdx - nbInitialElementNeeded; j < startIdx; j += 1) {
    /* Keep the two products separate statements. As one expression the
     * first product is fused into the add, which changes the values and
     * breaks bit equality with the same estimator composed from LN, DIV,
     * MULT, ADD and SUM.
     *
     * A bar with any price at or below zero contributes a 0.0 term and
     * still counts toward the window. The test is exact, not a band, so a
     * small-unit quote is not zeroed.
     */
    o = inOpen[j];
    h = inHigh[j];
    l = inLow[j];
    c = inClose[j];
    if (o > 0.0 && h > 0.0 && l > 0.0 && c > 0.0) {
      p1 = Math.log(h / c) * Math.log(h / o);
      p2 = Math.log(l / c) * Math.log(l / o);
      term = p1 + p2;
    } else {
      term = 0.0;
    }
    termRing[termRing_Idx] = term;
    periodTotal += term;
    termRing_Idx++;
    if (termRing_Idx > maxIdx_termRing) {
      termRing_Idx = 0;
    }
  }
  i = startIdx;
  outIdx = 0;
  barsSinceRebuild = ((32 * optInTimePeriod) | 0);
  peakTotal = Math.abs(periodTotal);
  do {
    o = inOpen[i];
    h = inHigh[i];
    l = inLow[i];
    c = inClose[i];
    if (o > 0.0 && h > 0.0 && l > 0.0 && c > 0.0) {
      p1 = Math.log(h / c) * Math.log(h / o);
      p2 = Math.log(l / c) * Math.log(l / o);
      term = p1 + p2;
    } else {
      term = 0.0;
    }
    /* Add, publish, subtract: the slot written here was taken out of the
     * sum at the end of the previous bar, and the advance lands on the
     * oldest term, the one that leaves next.
     */
    termRing[termRing_Idx] = term;
    periodTotal += term;
    windowTotal = periodTotal;
    windowMagnitude = Math.abs(windowTotal);
    peakTotal = (windowMagnitude > peakTotal) ? windowMagnitude : peakTotal;
    termRing_Idx++;
    if (termRing_Idx > maxIdx_termRing) {
      termRing_Idx = 0;
    }
    periodTotal -= termRing[termRing_Idx];
    /* A running sum carries rounding at the scale of the largest window it
     * has held, so it is rebuilt as a fresh sum once it falls below 1e-6 of
     * that peak, and at least every 32 windows. Compare against the peak,
     * not the current sum: after a quiet stretch arrives the current sum
     * can be nothing but that rounding, of either sign, where a fresh sum
     * of an all-flat window is exactly 0.0.
     *
     * Compare magnitudes. A window holding a bar whose high or low sits
     * inside its open and close can sum below zero, and a signed test
     * would then rebuild on every bar for as long as it does.
     *
     * Sum oldest first, so the rebuilt value is the one a fresh pass over
     * the bars gives.
     */
    barsSinceRebuild -= 1;
    if (windowMagnitude < 1e-6 * peakTotal || barsSinceRebuild <= 0) {
      barsSinceRebuild = ((32 * optInTimePeriod) | 0);
      windowTotal = 0.0;
      for (j = termRing_Idx; j < optInTimePeriod; j += 1) {
        windowTotal += termRing[j];
      }
      for (j = 0; j < termRing_Idx; j += 1) {
        windowTotal += termRing[j];
      }
      peakTotal = Math.abs(windowTotal);
      periodTotal = windowTotal;
      periodTotal -= termRing[termRing_Idx];
    }
    /* Divide, then root, then scale. A sum at or below zero answers 0.0
     * instead of reaching the root: only a bar whose high or low sits
     * strictly inside its open and close can make a fresh sum negative,
     * and the estimator is not defined on such a bar.
     */
    if (windowTotal > 0.0) {
      outReal[outIdx] = sqrtA * Math.sqrt(windowTotal / optInTimePeriod);
    } else {
      outReal[outIdx] = 0.0;
    }
    outIdx = outIdx + 1;
    i += 1;
  } while (i <= endIdx);
  if (termRing.length === 256) {
    rogerssatchell_termRing_slot = termRing;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function rogerssatchellPositional(
  startIdx: number,
  endIdx: number,
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInAnnualization: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ROGERSSATCHELL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ROGERSSATCHELL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ROGERSSATCHELL', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInAnnualization !== 'number') {
    optInAnnualization = requireReal('ROGERSSATCHELL', 'annualization', optInAnnualization);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ROGERSSATCHELL', startIdx, endIdx);
  }
  const guardLookback = rogerssatchellLookbackPositional(optInTimePeriod, optInAnnualization, core);
  if (guardLookback < 0) {
    throw rejectedParams('ROGERSSATCHELL', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('ROGERSSATCHELL', 'prices.open', inOpen, guardInLen);
  }
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ROGERSSATCHELL', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ROGERSSATCHELL', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('ROGERSSATCHELL', 'prices.close', inClose, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('ROGERSSATCHELL', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inOpenBody = inOpenF64;
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outReal !== inOpenF64 && overlaps(outReal, inOpenF64)) {
    if (overlapsPartly(outReal, inOpenF64)) {
      throw sharedMemory('ROGERSSATCHELL', 'outReal', 'prices.open');
    }
    inOpenBody = outReal;
  }
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('ROGERSSATCHELL', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('ROGERSSATCHELL', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('ROGERSSATCHELL', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = rogerssatchellImpl(core, startIdx, endIdx, inOpenBody, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ROGERSSATCHELL', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Rogers-Satchell volatility: a range-based estimator that reads one bar's open,
 * high, low and close as a single unbiased estimate of that bar's variance, then
 * reports the root of the mean over the last `n` bars, scaled to periods per year.
 * What separates it from the other range estimators is that it is unbiased
 * **whatever the drift**. A bar that opens at its low and closes at its high has
 * travelled in one direction and dispersed nothing around that path, and this
 * estimator reads it as exactly zero, where Parkinson and Garman-Klass read a wide
 * range as volatility. The price of that is a blind spot of its own: the estimator
 * has no close-to-open term, so overnight gaps are invisible to it. Read the
 * output as a fraction in log-return units, not price units and not percent. At an
 * `annualization` of 252 it is an annualised figure for daily bars; pass 1 to
 * leave the per-bar figure, 52 for weekly bars, 12 for monthly.
 *
 * Formula and more info at
 * [ta-lib.org/functions/rogerssatchell](https://ta-lib.org/functions/rogerssatchell).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link rogerssatchellLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `open`: Open price of
 *   each bar. `high`: High price of each bar. `low`: Low price of each bar. `close`:
 *   Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link RogerssatchellOptions}.
 * @returns `begIdx` and the values; see {@link RogerssatchellResult}. Each output
 *   is a view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { rogerssatchell } from 'ta-lib';
 *
 * const open = new Float64Array(252); // your data, oldest first
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = rogerssatchell({ open, high, low, close }, {
 *   timePeriod: 10,
 *   annualization: 252,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`natr`](https://ta-lib.org/functions/natr)
 * @see [`var_`](https://ta-lib.org/functions/var)
 */
export function rogerssatchell(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: RogerssatchellOptions): RogerssatchellResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('ROGERSSATCHELL', 'prices', prices);
  }
  const o = rogerssatchellOptionsOf('ROGERSSATCHELL', options);
  if (o.endIdx === undefined) {
    if (prices.open == null || typeof prices.open !== 'object' || !(prices.open.length >= 1) || !Number.isInteger(prices.open.length)) {
      requireSeries('ROGERSSATCHELL', 'prices.open', prices.open);
    }
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('ROGERSSATCHELL', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('ROGERSSATCHELL', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('ROGERSSATCHELL', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInAnnualization = orDefault(o.annualization, Core.REAL_DEFAULT);
  const core = coreOf('ROGERSSATCHELL', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.open.length - 1 : o.endIdx;
  const inOpen = prices.open;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ROGERSSATCHELL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ROGERSSATCHELL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ROGERSSATCHELL', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInAnnualization !== 'number') {
    optInAnnualization = requireReal('ROGERSSATCHELL', 'annualization', optInAnnualization);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ROGERSSATCHELL', startIdx, endIdx);
  }
  const guardLookback = rogerssatchellLookbackPositional(optInTimePeriod, optInAnnualization, core);
  if (guardLookback < 0) {
    throw rejectedParams('ROGERSSATCHELL', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('ROGERSSATCHELL', 'prices.open', inOpen, guardInLen);
  }
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ROGERSSATCHELL', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ROGERSSATCHELL', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('ROGERSSATCHELL', 'prices.close', inClose, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('ROGERSSATCHELL', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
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
  if (outRealArg !== undefined && inOpenF64 === inOpen && outReal !== inOpenF64 && overlaps(outReal, inOpenF64)) {
    if (overlapsPartly(outReal, inOpenF64)) {
      throw sharedMemory('ROGERSSATCHELL', 'outReal', 'prices.open');
    }
    inOpenBody = outReal;
  }
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('ROGERSSATCHELL', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('ROGERSSATCHELL', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('ROGERSSATCHELL', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = rogerssatchellImpl(core, startIdx, endIdx, inOpenBody, inHighBody, inLowBody, inCloseBody, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal);
  returnInput(0, inOpenSlot);
  returnInput(1, inHighSlot);
  returnInput(2, inLowSlot);
  returnInput(3, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ROGERSSATCHELL', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
