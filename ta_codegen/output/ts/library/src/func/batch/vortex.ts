// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090626 KL     First version (issue #349).
 *  102326 MF,CC  #554 branch-free zero run, rare reset.
 *  102426 MF,CC  #554 zero-run test on the true range itself.
 *  110926 KL     #588 rebuild a sum that comes out negative.
 *  111026 MF,CC  #588 only a negative vortex sum can turn an output negative.
 *  111126 MF,CC  #588 test after the outputs; rebuild from the trailing bars.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, vortexLookbackPositional, vortexOptionsOf } from '../shared/vortex.ts';
import type { VortexOptions, VortexResult, vortexLookback } from '../shared/vortex.ts';

/** @internal */
export function vortexImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outPlusVI: Float64Array,
  outMinusVI: Float64Array,
): RetCode {
  let outIdx = 0;
  let today = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let nullRun = 0;
  let live = 0;
  let seeded = 0;
  let prevHigh = 0;
  let prevLow = 0;
  let prevClose = 0;
  let sTR = 0;
  let sVMM = 0;
  let sVMP = 0;
  let curTR = 0;
  let curVMP = 0;
  let curVMM = 0;
  let trueRange = 0;
  let tempDouble = 0;
  let tempLT = 0;
  let tempHT = 0;
  let tempCY = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outPlusVI === outMinusVI)) {
    return RetCode.BAD_PARAM;
  }
  /* Keep sVMM declared before sVMP: the stream state takes this order, and
   * the reverse lets gcc pair the previous bar's low and high in one load
   * that straddles two stores, a store-forwarding stall on every update.
   */
  /* Vortex Indicator (Botes & Siepman, TASC 28:1, Jan 2010): two lines,
   * each a rolling sum of "vortex movement" normalized by the rolling sum
   * of true range over the same optInTimePeriod bars.
   *
   *   TR[i]  = max( H[i]-L[i], |C[i-1]-H[i]|, |C[i-1]-L[i]| )   == TA_TRANGE
   *   VMP[i] = |H[i] - L[i-1]|
   *   VMM[i] = |L[i] - H[i-1]|
   *   +VI = SUM(VMP, n) / SUM(TR, n),  -VI = SUM(VMM, n) / SUM(TR, n)
   *
   * No smoothing, no recursion, nothing to seed. The TR expansion below is
   * TA_TRANGE's own operation order, bit for bit -- the differential test
   * composes TA_TRANGE + TA_SUM and asserts equality with memcmp.
   *
   * The trailing terms are recomputed from the inputs rather than carried
   * in a ring; the subtraction re-reads bars trailingIdx and trailingIdx-1,
   * both of which sit at or ahead of the output slot, which is why the
   * outputs are written LAST (see the loop comment).
   */
  lookbackTotal = vortexLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Prime the three window sums over the optInTimePeriod-1 terms before the
   * first output bar: [startIdx-optInTimePeriod+1, startIdx). Each term at
   * bar i reads bar i-1, so the earliest read is bar startIdx-optInTimePeriod
   * >= 0.
   */
  sTR = 0.0;
  sVMP = 0.0;
  sVMM = 0.0;
  nullRun = 0;
  for (i = startIdx - optInTimePeriod + 1; i < startIdx; i += 1) {
    tempLT = inLow[i];
    tempHT = inHigh[i];
    tempCY = inClose[i - 1];
    trueRange = tempHT - tempLT;
    tempDouble = Math.abs(tempCY - tempHT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    tempDouble = Math.abs(tempCY - tempLT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    sTR += trueRange;
    sVMP += Math.abs(inHigh[i] - inLow[i - 1]);
    sVMM += Math.abs(inLow[i] - inHigh[i - 1]);
    live = +(!(trueRange <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
  }
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - optInTimePeriod + 1;
  while (today <= endIdx) {
    /* Add on today's terms. */
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    trueRange = tempHT - tempLT;
    tempDouble = Math.abs(tempCY - tempHT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    tempDouble = Math.abs(tempCY - tempLT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    sTR += trueRange;
    sVMP += Math.abs(inHigh[today] - inLow[today - 1]);
    sVMM += Math.abs(inLow[today] - inHigh[today - 1]);
    live = +(!(trueRange <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    /* Once the whole window is flat, every TRUE-RANGE term in it is
     * provably zero (nullRun counts exactly that), so sTR's only content
     * is the running add/subtract's rounding residue -- purge it, and the
     * exact division gate below recognizes the case with no absolute
     * band. ONLY sTR: a zero true range (H == L == prevClose) does NOT
     * zero that bar's vortex terms, which read the PREVIOUS bar's
     * extremes -- a spread bar followed by a halt leaves |H - prevL| and
     * |L - prevH| alive inside the window, and zeroing the numerator sums
     * would poison both lines permanently (an unreachable negative -VI).
     * ULTOSC can reseed all its totals because its predicate covers both
     * of its per-bar terms; VORTEX's covers only the denominator's.
     */
    if (nullRun >= optInTimePeriod) {
      nullRun = optInTimePeriod;
      sTR = 0.0;
    }
    /* Record the current window sums, then retire the trailing bar's
     * terms so the sums are ready for the next iteration.
     */
    curTR = sTR;
    curVMP = sVMP;
    curVMM = sVMM;
    tempLT = inLow[trailingIdx];
    tempHT = inHigh[trailingIdx];
    tempCY = inClose[trailingIdx - 1];
    trueRange = tempHT - tempLT;
    tempDouble = Math.abs(tempCY - tempHT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    tempDouble = Math.abs(tempCY - tempLT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    sTR -= trueRange;
    sVMP -= Math.abs(inHigh[trailingIdx] - inLow[trailingIdx - 1]);
    sVMM -= Math.abs(inLow[trailingIdx] - inHigh[trailingIdx - 1]);
    trailingIdx += 1;
    /* Last operation is to write the outputs. Must be done after the
     * trailing bar has been fully consumed: the caller is allowed to pass
     * an output buffer aliasing any input, and the trailing reads above
     * touch bars trailingIdx-1 == outIdx and trailingIdx == outIdx+1 --
     * an emit-first order would have clobbered them (ULTOSC's own rule;
     * ACCBANDS' multi-output form).
     *
     * Zero-denominator gate, on the DENOMINATOR itself and exact: the
     * flat-run reseed above removes the running sums' residue, so
     * `curTR > 0.0` is a precise test -- ULTOSC gates its divisions the
     * same way after the same reseed. The flat-bar count alone is only a
     * proxy for sTR == 0 in exact arithmetic: floating-point absorption
     * can zero the running sum while the window still holds a live term
     * (a large spread swallows a 1-ULP one; the later subtract leaves
     * exactly 0.0 with nullRun far below n), and an ungated division
     * then emits NaN/Inf, which VORTEX does not declare. An absolute
     * TA_IS_ZERO band is no better: it zeroes legitimate ratios on any
     * instrument quoted below 1e-14, and the QUOTE-UNIT/SCALE gate
     * rejects it (VORTEX is homogeneous of degree 0).
     */
    if (curTR > 0.0) {
      outPlusVI[outIdx] = curVMP / curTR;
      outMinusVI[outIdx] = curVMM / curTR;
    } else {
      outPlusVI[outIdx] = 0.0;
      outMinusVI[outIdx] = 0.0;
    }
    /* Every term is non-negative, so a sum below zero is the residue a
     * term far larger than the rest of the window left when it retired.
     * Tested on the sums the next bar adds to, not on the ones it outputs:
     * a non-negative sum plus a non-negative term stays non-negative, and
     * nothing a peek returns depends on it. The rebuild sums the retained
     * terms oldest first, the state a call starting at the next bar primes.
     * The first bar it reads only seeds the second, so an aliased output
     * slot holding it changes nothing. Only the vortex sums are tested: a
     * negative sTR fails the division gate and writes 0.0. Keep
     * two compares rather than a min: the two sums have no order, and gcc
     * may emit that select as a branch that mispredicts whenever they swap
     * order.
     */
    if (sVMP < 0.0 || sVMM < 0.0) {
      sTR = 0.0;
      sVMP = 0.0;
      sVMM = 0.0;
      seeded = 0;
      for (i = today - optInTimePeriod; i <= today; i += 1) {
        if (seeded > 1) {
          tempLT = inLow[i];
          tempHT = inHigh[i];
          trueRange = tempHT - tempLT;
          tempDouble = Math.abs(prevClose - tempHT);
          if (tempDouble > trueRange) {
            trueRange = tempDouble;
          }
          tempDouble = Math.abs(prevClose - tempLT);
          if (tempDouble > trueRange) {
            trueRange = tempDouble;
          }
          sTR += trueRange;
          sVMP += Math.abs(tempHT - prevLow);
          sVMM += Math.abs(tempLT - prevHigh);
        }
        prevHigh = inHigh[i];
        prevLow = inLow[i];
        prevClose = inClose[i];
        seeded += 1;
      }
    }
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function vortexPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outPlusVI: Float64Array,
  outMinusVI: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VORTEX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VORTEX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('VORTEX', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VORTEX', startIdx, endIdx);
  }
  const guardLookback = vortexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VORTEX', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('VORTEX', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('VORTEX', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('VORTEX', 'prices.close', inClose, guardInLen);
  }
  if (!(outPlusVI instanceof Float64Array && outPlusVI.length >= guardOutLen && outPlusVI.length > 0 && Number.isInteger(outPlusVI.length))) {
    requireOutput('VORTEX', 'outPlusVi', outPlusVI, guardOutLen, Float64Array);
  }
  if (!(outMinusVI instanceof Float64Array && outMinusVI.length >= guardOutLen && outMinusVI.length > 0 && Number.isInteger(outMinusVI.length))) {
    requireOutput('VORTEX', 'outMinusVi', outMinusVI, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outPlusVI !== inHighF64 && overlaps(outPlusVI, inHighF64)) {
    if (overlapsPartly(outPlusVI, inHighF64)) {
      throw sharedMemory('VORTEX', 'outPlusVi', 'prices.high');
    }
    inHighBody = outPlusVI;
  }
  if (outPlusVI !== inLowF64 && overlaps(outPlusVI, inLowF64)) {
    if (overlapsPartly(outPlusVI, inLowF64)) {
      throw sharedMemory('VORTEX', 'outPlusVi', 'prices.low');
    }
    inLowBody = outPlusVI;
  }
  if (outPlusVI !== inCloseF64 && overlaps(outPlusVI, inCloseF64)) {
    if (overlapsPartly(outPlusVI, inCloseF64)) {
      throw sharedMemory('VORTEX', 'outPlusVi', 'prices.close');
    }
    inCloseBody = outPlusVI;
  }
  if (outMinusVI !== inHighF64 && overlaps(outMinusVI, inHighF64)) {
    if (overlapsPartly(outMinusVI, inHighF64)) {
      throw sharedMemory('VORTEX', 'outMinusVi', 'prices.high');
    }
    inHighBody = outMinusVI;
  }
  if (outMinusVI !== inLowF64 && overlaps(outMinusVI, inLowF64)) {
    if (overlapsPartly(outMinusVI, inLowF64)) {
      throw sharedMemory('VORTEX', 'outMinusVi', 'prices.low');
    }
    inLowBody = outMinusVI;
  }
  if (outMinusVI !== inCloseF64 && overlaps(outMinusVI, inCloseF64)) {
    if (overlapsPartly(outMinusVI, inCloseF64)) {
      throw sharedMemory('VORTEX', 'outMinusVi', 'prices.close');
    }
    inCloseBody = outMinusVI;
  }
  if (overlaps(outPlusVI, outMinusVI)) {
    throw sharedMemory('VORTEX', 'outPlusVi', 'outMinusVi');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vortexImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outPlusVI, outMinusVI);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VORTEX', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Vortex Indicator: Etienne Botes and Douglas Siepman's two-line trend indicator
 * (*Technical Analysis of Stocks & Commodities* 28:1, January 2010). Positive and
 * negative "vortex movement" — the reach from today's high to yesterday's low and
 * from today's low to yesterday's high — each summed over the period and
 * normalized by the summed true range. A +VI line crossing above −VI is the
 * bullish signal the authors describe; the two lines are conventionally plotted
 * together.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vortex](https://ta-lib.org/functions/vortex).
 *
 * **Notes**
 * - Bar 0 has no term (all three need a prior bar) and is consumed exactly as
 *   [`TRANGE`](https://ta-lib.org/functions/trange) consumes it, so the first
 *   output sits at index `timePeriod`, not `timePeriod − 1`.
 * - Not start-dependent: each output depends only on the finite trailing window.
 *   No unstable period.
 *
 * `outPlusVi[k]` is the value at input bar `begIdx + k`; every output is exactly
 * as long as the number of values written, and nothing is padded. A range that
 * ends before {@link vortexLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price
 *   series. `low`: Low price series. `close`: Close price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link VortexOptions}.
 * @returns `begIdx` and the values; see {@link VortexResult}. Each output is a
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
 * import { vortex } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outPlusVi, outMinusVi } = vortex({ high, low, close }, {
 *   timePeriod: 14,
 * });
 * console.log(outPlusVi.length + ' values from bar ' + begIdx + ':');
 * console.log('outPlusVi = [' + outPlusVi[0]?.toFixed(4) + ', ..., ' + outPlusVi[outPlusVi.length - 1]?.toFixed(4) + ']');
 * console.log('outMinusVi = [' + outMinusVi[0]?.toFixed(4) + ', ..., ' + outMinusVi[outMinusVi.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`trange`](https://ta-lib.org/functions/trange)
 * @see [`plusDi`](https://ta-lib.org/functions/plus_di)
 * @see [`minusDi`](https://ta-lib.org/functions/minus_di)
 * @see [`adx`](https://ta-lib.org/functions/adx)
 */
export function vortex(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: VortexOptions): VortexResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('VORTEX', 'prices', prices);
  }
  const o = vortexOptionsOf('VORTEX', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('VORTEX', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('VORTEX', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('VORTEX', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VORTEX', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outPlusVIArg = o.outPlusVi;
  const outMinusVIArg = o.outMinusVi;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VORTEX', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VORTEX', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('VORTEX', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VORTEX', startIdx, endIdx);
  }
  const guardLookback = vortexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VORTEX', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('VORTEX', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('VORTEX', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('VORTEX', 'prices.close', inClose, guardInLen);
  }
  if (outPlusVIArg !== undefined && !(outPlusVIArg instanceof Float64Array && outPlusVIArg.length >= guardOutLen && outPlusVIArg.length > 0 && Number.isInteger(outPlusVIArg.length))) {
    requireOutput('VORTEX', 'outPlusVi', outPlusVIArg, guardOutLen, Float64Array);
  }
  if (outMinusVIArg !== undefined && !(outMinusVIArg instanceof Float64Array && outMinusVIArg.length >= guardOutLen && outMinusVIArg.length > 0 && Number.isInteger(outMinusVIArg.length))) {
    requireOutput('VORTEX', 'outMinusVi', outMinusVIArg, guardOutLen, Float64Array);
  }
  const outPlusVI = outPlusVIArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outPlusVIArg;
  const outMinusVI = outMinusVIArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMinusVIArg;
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
  if (outPlusVIArg !== undefined && inHighF64 === inHigh && outPlusVI !== inHighF64 && overlaps(outPlusVI, inHighF64)) {
    if (overlapsPartly(outPlusVI, inHighF64)) {
      throw sharedMemory('VORTEX', 'outPlusVi', 'prices.high');
    }
    inHighBody = outPlusVI;
  }
  if (outPlusVIArg !== undefined && inLowF64 === inLow && outPlusVI !== inLowF64 && overlaps(outPlusVI, inLowF64)) {
    if (overlapsPartly(outPlusVI, inLowF64)) {
      throw sharedMemory('VORTEX', 'outPlusVi', 'prices.low');
    }
    inLowBody = outPlusVI;
  }
  if (outPlusVIArg !== undefined && inCloseF64 === inClose && outPlusVI !== inCloseF64 && overlaps(outPlusVI, inCloseF64)) {
    if (overlapsPartly(outPlusVI, inCloseF64)) {
      throw sharedMemory('VORTEX', 'outPlusVi', 'prices.close');
    }
    inCloseBody = outPlusVI;
  }
  if (outMinusVIArg !== undefined && inHighF64 === inHigh && outMinusVI !== inHighF64 && overlaps(outMinusVI, inHighF64)) {
    if (overlapsPartly(outMinusVI, inHighF64)) {
      throw sharedMemory('VORTEX', 'outMinusVi', 'prices.high');
    }
    inHighBody = outMinusVI;
  }
  if (outMinusVIArg !== undefined && inLowF64 === inLow && outMinusVI !== inLowF64 && overlaps(outMinusVI, inLowF64)) {
    if (overlapsPartly(outMinusVI, inLowF64)) {
      throw sharedMemory('VORTEX', 'outMinusVi', 'prices.low');
    }
    inLowBody = outMinusVI;
  }
  if (outMinusVIArg !== undefined && inCloseF64 === inClose && outMinusVI !== inCloseF64 && overlaps(outMinusVI, inCloseF64)) {
    if (overlapsPartly(outMinusVI, inCloseF64)) {
      throw sharedMemory('VORTEX', 'outMinusVi', 'prices.close');
    }
    inCloseBody = outMinusVI;
  }
  if (outPlusVIArg !== undefined && outMinusVIArg !== undefined && overlaps(outPlusVI, outMinusVI)) {
    throw sharedMemory('VORTEX', 'outPlusVi', 'outMinusVi');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vortexImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outPlusVI, outMinusVI);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VORTEX', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outPlusVi: count === outPlusVI.length ? outPlusVI : outPlusVI.subarray(0, count), outMinusVi: count === outMinusVI.length ? outMinusVI : outMinusVI.subarray(0, count) };
}
