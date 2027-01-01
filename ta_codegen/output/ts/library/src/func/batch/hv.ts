// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KM       Kartik Maheshwari
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120826 KM     Initial version (#687).
 *  122326 MF,CC  Keep the window's returns, one logarithm per bar.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, hvLookbackPositional, hvOptionsOf } from '../shared/hv.ts';
import type { HvOptions, HvResult, hvLookback } from '../shared/hv.ts';

/* Using hv_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

let hv_retRing_slot: Float64Array | null = null;

/** @internal */
export function hvImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInAnnualization: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let shift = 0;
  let periodTotal1 = 0;
  let periodTotal2 = 0;
  let peakTotal2 = 0;
  let price = 0;
  let prevPrice = 0;
  let windowPrevPrice = 0;
  let ret = 0;
  let dev = 0;
  let dPeriod = 0;
  let invPeriod = 0;
  let meanDev = 0;
  let moment2 = 0;
  let sqrtAnnual = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let windowStart = 0;
  let barsSinceReseed = 0;
  let nbKept = 0;
  let retRing!: Float64Array;
  let retRing_Idx = 0;
  let maxIdx_retRing = 0;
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
  if (optInAnnualization === Core.REAL_DEFAULT) {
    optInAnnualization = 252.0;
  } else if ((optInAnnualization = +optInAnnualization, !(optInAnnualization >= 0e0 && optInAnnualization <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  /* The returns the coming bars drop, oldest at retRing_Idx. */
  if (startIdx < optInTimePeriod) {
    startIdx = optInTimePeriod;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* A call of few bars drops few: it keeps no more, and allocates nothing. */
  nbKept = endIdx - startIdx + 1;
  if (nbKept > optInTimePeriod - 1) {
    nbKept = optInTimePeriod - 1;
  }
  if (nbKept < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (nbKept <= 256) {
    retRing = hv_retRing_slot ?? new Float64Array(256);
    hv_retRing_slot = null;
  } else {
    retRing = new Float64Array(nbKept);
  }
  if (retRing.length < nbKept) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_retRing = nbKept - 1;
  retRing_Idx = 0;
  dPeriod = optInTimePeriod;
  invPeriod = 1.0 / dPeriod;
  sqrtAnnual = Math.sqrt(optInAnnualization);
  trailingIdx = startIdx - optInTimePeriod;
  prevPrice = inReal[trailingIdx];
  price = inReal[trailingIdx + 1];
  ret = 0.0;
  if (price > 0.0 && prevPrice > 0.0) {
    ret = Math.log(price / prevPrice);
  }
  shift = ret;
  periodTotal1 = 0.0;
  periodTotal2 = 0.0;
  for (j = 0; j < optInTimePeriod - 1; j += 1) {
    price = inReal[trailingIdx + 1 + j];
    ret = 0.0;
    if (price > 0.0 && prevPrice > 0.0) {
      ret = Math.log(price / prevPrice);
    }
    prevPrice = price;
    if (j < nbKept) {
      retRing[j] = ret;
    }
    dev = ret - shift;
    periodTotal1 += dev;
    periodTotal2 += dev * dev;
  }
  i = startIdx;
  outIdx = 0;
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  peakTotal2 = periodTotal2;
  do {
    price = inReal[i];
    ret = 0.0;
    if (price > 0.0 && prevPrice > 0.0) {
      ret = Math.log(price / prevPrice);
    }
    prevPrice = price;
    dev = ret - shift;
    periodTotal1 += dev;
    periodTotal2 += dev * dev;
    peakTotal2 = (periodTotal2 > peakTotal2) ? periodTotal2 : peakTotal2;
    meanDev = periodTotal1 * invPeriod;
    moment2 = periodTotal2 - meanDev * periodTotal1;
    barsSinceReseed -= 1;
    if (moment2 < 0.01 * peakTotal2 || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      windowStart = i - optInTimePeriod + 1;
      windowPrevPrice = inReal[windowStart - 1];
      dev = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        price = inReal[j];
        ret = 0.0;
        if (price > 0.0 && windowPrevPrice > 0.0) {
          ret = Math.log(price / windowPrevPrice);
        }
        windowPrevPrice = price;
        dev += ret;
      }
      shift = dev * invPeriod;
      windowPrevPrice = inReal[windowStart - 1];
      periodTotal1 = 0.0;
      periodTotal2 = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        price = inReal[j];
        ret = 0.0;
        if (price > 0.0 && windowPrevPrice > 0.0) {
          ret = Math.log(price / windowPrevPrice);
        }
        windowPrevPrice = price;
        dev = ret - shift;
        periodTotal1 += dev;
        periodTotal2 += dev * dev;
      }
      meanDev = periodTotal1 * invPeriod;
      moment2 = periodTotal2 - meanDev * periodTotal1;
      if (moment2 < 1e-6 * periodTotal2) {
        shift = ret;
        windowPrevPrice = inReal[windowStart - 1];
        periodTotal1 = 0.0;
        periodTotal2 = 0.0;
        for (j = windowStart; j <= i; j += 1) {
          price = inReal[j];
          ret = 0.0;
          if (price > 0.0 && windowPrevPrice > 0.0) {
            ret = Math.log(price / windowPrevPrice);
          }
          windowPrevPrice = price;
          dev = ret - shift;
          periodTotal1 += dev;
          periodTotal2 += dev * dev;
        }
        meanDev = periodTotal1 * invPeriod;
        moment2 = periodTotal2 - meanDev * periodTotal1;
      }
      peakTotal2 = periodTotal2;
    }
    outReal[outIdx++] = (moment2 > 0.0) ? sqrtAnnual * Math.sqrt(moment2 / (dPeriod - 1.0)) : 0.0;
    dev = retRing[retRing_Idx] - shift;
    periodTotal1 -= dev;
    periodTotal2 -= dev * dev;
    retRing[retRing_Idx] = ret;
    retRing_Idx++;
    if (retRing_Idx > maxIdx_retRing) {
      retRing_Idx = 0;
    }
    i += 1;
  } while (i <= endIdx);
  if (retRing.length === 256) {
    hv_retRing_slot = retRing;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function hvPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInAnnualization: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('HV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('HV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('HV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInAnnualization !== 'number') {
    optInAnnualization = requireReal('HV', 'annualization', optInAnnualization);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('HV', startIdx, endIdx);
  }
  const guardLookback = hvLookbackPositional(optInTimePeriod, optInAnnualization, core);
  if (guardLookback < 0) {
    throw rejectedParams('HV', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('HV', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('HV', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('HV', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = hvImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HV', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Historical Volatility: the annualised sample standard deviation of guarded
 * one-bar log returns over a trailing window.
 *
 * Formula and more info at
 * [ta-lib.org/functions/hv](https://ta-lib.org/functions/hv).
 *
 * **Notes**
 * - The result is a fraction; multiply by 100 for a percentage.
 * - The divisor is the sample one (`n-1`); the population figure is this value
 *   multiplied by `sqrt((n-1)/n)`.
 * - A return touching a price that is not above 0 counts as 0 and the bar still
 *   counts in the window.
 * - Same value as STDDEV(LN(ROCR(x, 1)), n) scaled by sqrt(A·n/(n-1)) on positive
 *   prices, to rounding: the running sums are kept on the returns' own deviations
 *   and rebuilt on their own schedule, so the last digits differ.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link hvLookback} is a success with empty outputs.
 *
 * @param real - Input price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link HvOptions}.
 * @returns `begIdx` and the values; see {@link HvResult}. Each output is a view of
 *   its buffer, the caller's or a new one.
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
 * import { hv } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = hv(series, { timePeriod: 20, annualization: 252 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`rogerssatchell`](https://ta-lib.org/functions/rogerssatchell)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`sharpe`](https://ta-lib.org/functions/sharpe)
 */
export function hv(real: ArrayLike<number>, options?: HvOptions): HvResult {
  const o = hvOptionsOf('HV', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('HV', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInAnnualization = orDefault(o.annualization, Core.REAL_DEFAULT);
  const core = coreOf('HV', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('HV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('HV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('HV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInAnnualization !== 'number') {
    optInAnnualization = requireReal('HV', 'annualization', optInAnnualization);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('HV', startIdx, endIdx);
  }
  const guardLookback = hvLookbackPositional(optInTimePeriod, optInAnnualization, core);
  if (guardLookback < 0) {
    throw rejectedParams('HV', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('HV', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('HV', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('HV', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = hvImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HV', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
