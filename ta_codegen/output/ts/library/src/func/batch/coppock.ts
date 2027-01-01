// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090526 KL     First version (issue #362).
 *  121226 MF,CC  TA_WMA's faster arithmetic (issue #692).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, coppockLookbackPositional, coppockOptionsOf } from '../shared/coppock.ts';
import type { CoppockOptions, CoppockResult, coppockLookback } from '../shared/coppock.ts';

let coppock_sRing_slot: Float64Array | null = null;

/** @internal */
export function coppockImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInWMAPeriod: number,
  optInROC1Period: number,
  optInROC2Period: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let outIdx = 0;
  let inIdx = 0;
  let lookbackTotal = 0;
  let runEndIdx = 0;
  let q = 0;
  let ringWalk = 0;
  let ringSize = 0;
  let runLength = 0;
  let roc1Idx = 0;
  let roc2Idx = 0;
  let periodSum = 0;
  let periodSub = 0;
  let tempReal = 0;
  let tempReal2 = 0;
  let trailingValue = 0;
  let rw = 0;
  let newestWeight = 0;
  let divider = 0;
  let base1 = 0;
  let base2 = 0;
  let roc1 = 0;
  let roc2 = 0;
  let sRing!: Float64Array;
  let sRing_Idx = 0;
  let maxIdx_sRing = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInWMAPeriod === Core.INTEGER_DEFAULT) {
    optInWMAPeriod = 10;
  } else if (optInWMAPeriod < 1 || optInWMAPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC1Period === Core.INTEGER_DEFAULT) {
    optInROC1Period = 11;
  } else if (optInROC1Period < 1 || optInROC1Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROC2Period === Core.INTEGER_DEFAULT) {
    optInROC2Period = 14;
  } else if (optInROC2Period < 1 || optInROC2Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Coppock Curve: a WMA(optInWMAPeriod) of the SUM of two rates of change,
   * ROC(optInROC1Period) + ROC(optInROC2Period). The sum, not the mean:
   * every published definition sums them; Tulip's beta/copp.c averages and
   * therefore reads at exactly half this amplitude. A clean 2.000000x ratio
   * against Tulip is Tulip's variant, not a defect here (issue #362).
   *
   * The smoothed series is the inline expression
   *    S(j) = R(j,p1) + R(j,p2)
   *    R(j,p) = (inReal[j-p] != 0.0) ? ((inReal[j]/inReal[j-p])-1.0)*100.0
   *                                  : 0.0
   * -- TA_ROC's own zero guard included, so a zero price yields 0.0 exactly
   * where TA_ROC yields 0.0, never an inf that pollutes the window. Each
   * lagged denominator goes through its own trailing cursor advanced in
   * lock-step (TA_ROC's own shape) -- a parameter-sized lag subscript is
   * outside the stream classifier's index grammar.
   *
   * The WMA stage reproduces TA_WMA's recurrence verbatim -- the triangle
   * divider computed in double (#142), one step per total and bar, and the
   * same re-anchor bars -- because anything short of verbatim breaks the
   * bit-exact composite differential against TA_ROC + TA_ROC + TA_WMA. S is
   * a DERIVED series that is never materialised, so, exactly as in TA_HMA's
   * outer stage, each S value is computed once and carried in a
   * (optInWMAPeriod-1)-slot ring: the trailing subtraction reads the
   * expiring slot and the re-anchor walks the ring, oldest first, weight
   * counting up from 1, then adds the current bar at weight w. Both steps stay
   * additions here: with TA_WMA's subtraction, same bits, Java on arm64 is 10%
   * slower.
   */
  lookbackTotal = coppockLookbackPositional(optInWMAPeriod, optInROC1Period, optInROC2Period, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Triangle divider in double: the int product w*(w+1) overflows int32 at
   * w >= 46341 (#142), exactly as in TA_WMA.
   */
  newestWeight = optInWMAPeriod;
  divider = optInWMAPeriod * (optInWMAPeriod + 1) / 2.0;
  outIdx = 0;
  /* The S value computed at bar t expires optInWMAPeriod-1 bars later, so a
   * single-cursor ring of optInWMAPeriod-1 slots is enough: read the
   * expiring value, overwrite the slot, advance. At w == 1 the recurrence's
   * state is never consumed (see the identity output below), but the ring
   * still needs one slot for the reads to stay in bounds.
   */
  ringSize = optInWMAPeriod - 1;
  if (ringSize < 1) {
    ringSize = 1;
  }
  if (ringSize < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (ringSize <= 256) {
    sRing = coppock_sRing_slot ?? new Float64Array(256);
    coppock_sRing_slot = null;
  } else {
    sRing = new Float64Array(ringSize);
  }
  if (sRing.length < ringSize) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_sRing = ringSize - 1;
  sRing_Idx = 0;
  /* At w == 1 the warm-up below never runs, so the first ring read would see
   * an undefined slot; at w > 1 the warm-up overwrites every slot.
   */
  sRing[0] = 0.0;
  /* One trailing cursor per ROC denominator, advanced in lock-step from the
   * warm-up onward.
   */
  inIdx = startIdx - (optInWMAPeriod - 1);
  roc1Idx = inIdx - optInROC1Period;
  roc2Idx = inIdx - optInROC2Period;
  /* Warm-up: the w-1 S values before the first output fill the ring, which
   * the first bar's re-anchor then reads.
   */
  while (inIdx < startIdx) {
    base1 = inReal[roc1Idx];
    roc1Idx += 1;
    base2 = inReal[roc2Idx];
    roc2Idx += 1;
    roc1 = (base1 !== 0.0) ? (inReal[inIdx] / base1 - 1.0) * 100.0 : 0.0;
    roc2 = (base2 !== 0.0) ? (inReal[inIdx] / base2 - 1.0) * 100.0 : 0.0;
    tempReal = roc1 + roc2;
    sRing[sRing_Idx] = tempReal;
    sRing_Idx++;
    if (sRing_Idx > maxIdx_sRing) {
      sRing_Idx = 0;
    }
    inIdx += 1;
  }
  /* Tight loop for the requested range. */
  while (inIdx <= endIdx) {
    base1 = inReal[roc1Idx];
    roc1Idx += 1;
    base2 = inReal[roc2Idx];
    roc2Idx += 1;
    roc1 = (base1 !== 0.0) ? (inReal[inIdx] / base1 - 1.0) * 100.0 : 0.0;
    roc2 = (base2 !== 0.0) ? (inReal[inIdx] / base2 - 1.0) * 100.0 : 0.0;
    tempReal = roc1 + roc2;
    /* Build both totals from the window on TA_WMA's bars: the first, then
     * every 6*w. The window lives in the ring (w-1 prior S values, sRing_Idx
     * the oldest) plus the current bar's tempReal at weight w.
     */
    periodSub = 0.0;
    periodSum = 0.0;
    rw = 1.0;
    ringWalk = sRing_Idx;
    for (q = 0; q < ringSize; q += 1) {
      tempReal2 = sRing[ringWalk];
      periodSub += tempReal2;
      periodSum += tempReal2 * rw;
      rw += 1;
      ringWalk += 1;
      if (ringWalk >= ringSize) {
        ringWalk = 0;
      }
    }
    periodSub += tempReal;
    periodSum += tempReal * newestWeight;
    /* Read the expiring S value BEFORE overwriting its slot with the
     * current one -- the ring is the aliasing-safe stand-in for TA_WMA's
     * "save the trailing value before the store" rule.
     */
    trailingValue = sRing[sRing_Idx];
    sRing[sRing_Idx] = tempReal;
    sRing_Idx++;
    if (sRing_Idx > maxIdx_sRing) {
      sRing_Idx = 0;
    }
    /* Keep the identity arm: at w == 1 ringSize clamps to 1, so the window
     * above holds one value too many.
     */
    if (optInWMAPeriod === 1) {
      outReal[outIdx] = tempReal;
    } else {
      outReal[outIdx] = periodSum / divider;
    }
    outIdx += 1;
    inIdx += 1;
    runLength = 0;
    if (optInWMAPeriod > 1) {
      runLength = ((6 * optInWMAPeriod) | 0) - 1;
    }
    if (runLength > endIdx + 1 - inIdx) {
      runLength = endIdx + 1 - inIdx;
    }
    runEndIdx = inIdx + runLength;
    while (inIdx < runEndIdx) {
      base1 = inReal[roc1Idx];
      roc1Idx += 1;
      base2 = inReal[roc2Idx];
      roc2Idx += 1;
      roc1 = (base1 !== 0.0) ? (inReal[inIdx] / base1 - 1.0) * 100.0 : 0.0;
      roc2 = (base2 !== 0.0) ? (inReal[inIdx] / base2 - 1.0) * 100.0 : 0.0;
      inIdx += 1;
      tempReal = roc1 + roc2;
      periodSum += tempReal * newestWeight - periodSub;
      periodSub += tempReal - trailingValue;
      trailingValue = sRing[sRing_Idx];
      sRing[sRing_Idx] = tempReal;
      sRing_Idx++;
      if (sRing_Idx > maxIdx_sRing) {
        sRing_Idx = 0;
      }
      outReal[outIdx++] = periodSum / divider;
    }
  }
  if (sRing.length === 256) {
    coppock_sRing_slot = sRing;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function coppockPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInWMAPeriod: number,
  optInROC1Period: number,
  optInROC2Period: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('COPPOCK', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('COPPOCK', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInWMAPeriod !== 'number' || (optInWMAPeriod | 0) !== optInWMAPeriod) {
    optInWMAPeriod = requireInt32('COPPOCK', 'wmaPeriod', optInWMAPeriod);
  }
  if (optInWMAPeriod === 0) {
    optInWMAPeriod = 0;
  }
  if (typeof optInROC1Period !== 'number' || (optInROC1Period | 0) !== optInROC1Period) {
    optInROC1Period = requireInt32('COPPOCK', 'roc1Period', optInROC1Period);
  }
  if (optInROC1Period === 0) {
    optInROC1Period = 0;
  }
  if (typeof optInROC2Period !== 'number' || (optInROC2Period | 0) !== optInROC2Period) {
    optInROC2Period = requireInt32('COPPOCK', 'roc2Period', optInROC2Period);
  }
  if (optInROC2Period === 0) {
    optInROC2Period = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('COPPOCK', startIdx, endIdx);
  }
  const guardLookback = coppockLookbackPositional(optInWMAPeriod, optInROC1Period, optInROC2Period, core);
  if (guardLookback < 0) {
    throw rejectedParams('COPPOCK', PARAM_RANGES, optInWMAPeriod, optInROC1Period, optInROC2Period);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('COPPOCK', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('COPPOCK', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('COPPOCK', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = coppockImpl(core, startIdx, endIdx, inRealBody, optInWMAPeriod, optInROC1Period, optInROC2Period, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('COPPOCK', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * The Coppock Curve is a long-term momentum oscillator: a weighted moving average
 * of the sum of two rates of change. Edwin S. "Sedge" Coppock originally published
 * it in *Barron's* as the "Trendex Model". Unbounded; positive turns from below
 * zero are the signal the indicator was designed for (long-term buying
 * opportunities on monthly index data).
 *
 * Formula and more info at
 * [ta-lib.org/functions/coppock](https://ta-lib.org/functions/coppock).
 *
 * **Notes**
 * - **The input is assumed positive.** The price each rate of change looks back to
 *   is its divisor. Near zero the divisor is small and the output very large; no
 *   error is returned. A series that reaches or crosses zero, such as an
 *   oscillator or a spread, has no meaningful result here.
 * - The single fused pass is bit-identical to running `ROC + ROC` into
 *   [`WMA`](https://ta-lib.org/functions/wma).
 * - First output at `max(roc1Period, roc2Period) + wmaPeriod - 1`. Not
 *   start-dependent: each output depends only on its finite trailing window.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link coppockLookback} is a success with empty outputs.
 *
 * @param real - Source price/value series (canonically a monthly close)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CoppockOptions}.
 * @returns `begIdx` and the values; see {@link CoppockResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type or a buffer sharing memory
 *   with a `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { coppock } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = coppock(series, {
 *   wmaPeriod: 10,
 *   roc1Period: 11,
 *   roc2Period: 14,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`roc`](https://ta-lib.org/functions/roc)
 * @see [`wma`](https://ta-lib.org/functions/wma)
 * @see [`kst`](https://ta-lib.org/functions/kst)
 */
export function coppock(real: ArrayLike<number>, options?: CoppockOptions): CoppockResult {
  const o = coppockOptionsOf('COPPOCK', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('COPPOCK', 'real', real);
    }
  }
  let optInWMAPeriod = orDefault(o.wmaPeriod, Core.INTEGER_DEFAULT);
  let optInROC1Period = orDefault(o.roc1Period, Core.INTEGER_DEFAULT);
  let optInROC2Period = orDefault(o.roc2Period, Core.INTEGER_DEFAULT);
  const core = coreOf('COPPOCK', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('COPPOCK', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('COPPOCK', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInWMAPeriod !== 'number' || (optInWMAPeriod | 0) !== optInWMAPeriod) {
    optInWMAPeriod = requireInt32('COPPOCK', 'wmaPeriod', optInWMAPeriod);
  }
  if (optInWMAPeriod === 0) {
    optInWMAPeriod = 0;
  }
  if (typeof optInROC1Period !== 'number' || (optInROC1Period | 0) !== optInROC1Period) {
    optInROC1Period = requireInt32('COPPOCK', 'roc1Period', optInROC1Period);
  }
  if (optInROC1Period === 0) {
    optInROC1Period = 0;
  }
  if (typeof optInROC2Period !== 'number' || (optInROC2Period | 0) !== optInROC2Period) {
    optInROC2Period = requireInt32('COPPOCK', 'roc2Period', optInROC2Period);
  }
  if (optInROC2Period === 0) {
    optInROC2Period = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('COPPOCK', startIdx, endIdx);
  }
  const guardLookback = coppockLookbackPositional(optInWMAPeriod, optInROC1Period, optInROC2Period, core);
  if (guardLookback < 0) {
    throw rejectedParams('COPPOCK', PARAM_RANGES, optInWMAPeriod, optInROC1Period, optInROC2Period);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('COPPOCK', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('COPPOCK', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outRealArg !== undefined && inRealF64 === inReal && outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('COPPOCK', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = coppockImpl(core, startIdx, endIdx, inRealBody, optInWMAPeriod, optInROC1Period, optInROC2Period, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('COPPOCK', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
