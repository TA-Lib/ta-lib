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
 *  090426 MF,CC  Initial version (#363).
 *  100126 MF,CC  Display shift (#489).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, dpoLookbackPositional, dpoOptionsOf } from '../shared/dpo.ts';
import type { DpoOptions, DpoResult, dpoLookback } from '../shared/dpo.ts';

/** @internal */
export function dpoImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let periodTotal = 0;
  let trailingValue = 0;
  let dispVal = 0;
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let dispIdx = 0;
  let lookbackTotal = 0;
  let smaLookback = 0;
  let runEndIdx = 0;
  let resumInterval = 0;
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
  /* The running sum, its re-sum and the divide follow
   * ta_codegen/input/sma/sma.c, so every output is bit-for-bit a TA_SMA
   * anchored at the same startIdx: the composite differential in test_dpo.c
   * is a memcmp. The leaving value starts at 0.0, so the first step is the
   * exact add that ends sma.c's seed.
   */
  lookbackTotal = dpoLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  smaLookback = optInTimePeriod - 1;
  resumInterval = 4096;
  while (resumInterval < ((32 * optInTimePeriod) | 0)) {
    resumInterval <<= 1;
  }
  periodTotal = 0.0;
  trailingIdx = startIdx - smaLookback;
  dispIdx = startIdx - (((optInTimePeriod / 2) | 0) + 1);
  i = trailingIdx;
  while (i < startIdx) {
    periodTotal += inReal[i];
    i = i + 1;
  }
  trailingValue = 0.0;
  outIdx = 0;
  runEndIdx = startIdx + resumInterval - 1;
  while (i <= endIdx) {
    if (runEndIdx > endIdx) {
      runEndIdx = endIdx;
    }
    trailingIdx = i - smaLookback;
    while (i <= runEndIdx) {
      periodTotal += inReal[i] - trailingValue;
      i = i + 1;
      trailingValue = inReal[trailingIdx];
      trailingIdx = trailingIdx + 1;
      /* Both reads precede the store. Either cursor can EQUAL outIdx -- the
       * displaced one whenever startIdx equals the displacement, the trailing
       * one whenever startIdx sits at the lookback -- so a store hoisted above
       * them would read back what it had just overwritten when the caller
       * aliases outReal over inReal.
       */
      dispVal = inReal[dispIdx];
      dispIdx = dispIdx + 1;
      outReal[outIdx] = dispVal - periodTotal / optInTimePeriod;
      outIdx = outIdx + 1;
    }
    /* sma.c's re-sum of the previous window, in its order. */
    if (i <= endIdx) {
      t0 = trailingValue;
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = i - smaLookback;
      while (j + 3 < i) {
        t1 += inReal[j];
        t2 += inReal[j + 1];
        t3 += inReal[j + 2];
        t0 += inReal[j + 3];
        j += 4;
      }
      if (j < i) {
        t1 += inReal[j];
      }
      if (j + 1 < i) {
        t2 += inReal[j + 1];
      }
      if (j + 2 < i) {
        t3 += inReal[j + 2];
      }
      for (j = optInTimePeriod & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      periodTotal = t0 + t1 + (t2 + t3);
      runEndIdx = i + resumInterval - 1;
    }
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function dpoPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DPO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DPO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DPO', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DPO', startIdx, endIdx);
  }
  const guardLookback = dpoLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DPO', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('DPO', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('DPO', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('DPO', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = dpoImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DPO', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Detrended Price Oscillator: the price a half-cycle back, less the moving average
 * that spans the cycle. Removing the average removes the trend, leaving the
 * shorter oscillation that the trend was hiding. It crosses zero as price crosses
 * its own average, so peaks and troughs mark the cycle rather than the direction
 * of the market. The distance between successive peaks estimates the cycle length,
 * and the amplitude is in price units, so it is comparable across time only for
 * one instrument.
 *
 * Formula and more info at
 * [ta-lib.org/functions/dpo](https://ta-lib.org/functions/dpo).
 *
 * **Notes**
 * - The value is emitted at the bar whose moving average produced it. Charting
 *   packages usually draw it `t` bars to the left instead, which is a plotting
 *   convention rather than a different series; a caller wanting that view shifts
 *   `outReal` itself, by the display shift the function reports, `-t`.
 * - A causal variant, `P[i] - SMA(P, timePeriod)[i - t]`, displaces the average
 *   instead of the price. It is a genuinely different series, not a re-indexing of
 *   this one, and is not implemented here.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link dpoLookback} is a success with empty outputs.
 *
 * @param real - Source price/value series, canonically the close.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link DpoOptions}.
 * @returns `begIdx` and the values; see {@link DpoResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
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
 * import { dpo } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = dpo(series, { timePeriod: 20 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`mom`](https://ta-lib.org/functions/mom)
 * @see [`apo`](https://ta-lib.org/functions/apo)
 */
export function dpo(real: ArrayLike<number>, options?: DpoOptions): DpoResult {
  const o = dpoOptionsOf('DPO', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('DPO', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DPO', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DPO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DPO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('DPO', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DPO', startIdx, endIdx);
  }
  const guardLookback = dpoLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DPO', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('DPO', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('DPO', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('DPO', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = dpoImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DPO', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
