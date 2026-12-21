// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  112400 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  121426 MF,CC Fix #690. Faster: one add per bar; batch takes the divide
 *               off the loop with an exactly rounded quotient.
 *  121526 MF,CC Stream alternate reads the leaving value at its step (#690).
 *  121526 MF,CC Re-sum the window every 4096 outputs, doubled while under
 *               32 periods: the running total kept the rounding of values
 *               long gone.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, smaLookbackPositional, smaOptionsOf } from '../shared/sma.ts';
import type { SmaOptions, SmaResult, smaLookback } from '../shared/sma.ts';

/** @internal */
export function smaImpl(
  _core: Core,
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
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let i = 0;
  let j = 0;
  let runEndIdx = 0;
  let resumInterval = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = (optInTimePeriod - 1);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* The running total below is not a bit copy of the input at period 1. */
  if (optInTimePeriod === 1) {
    outBegIdx.value = startIdx;
    outNBElement.value = endIdx - startIdx + 1;
    i = startIdx;
    outIdx = 0;
    if (outIdx < outNBElement.value) {
      const _wn = outNBElement.value - outIdx;
      const _w1_0 = outIdx;
      const _w0_0 = i;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
        outReal[(_w1_0 + _wk + 1) | 0] = inReal[(_w0_0 + _wk + 1) | 0];
        outReal[(_w1_0 + _wk + 2) | 0] = inReal[(_w0_0 + _wk + 2) | 0];
        outReal[(_w1_0 + _wk + 3) | 0] = inReal[(_w0_0 + _wk + 3) | 0];
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
      }
      i += _wn;
      outIdx += _wn;
    }
    return RetCode.SUCCESS;
  }
  resumInterval = 4096;
  while (resumInterval < ((32 * optInTimePeriod) | 0)) {
    resumInterval <<= 1;
  }
  periodTotal = 0.0;
  trailingIdx = startIdx - lookbackTotal;
  i = trailingIdx;
  while (i <= startIdx) {
    periodTotal += inReal[i];
    i += 1;
  }
  /* Read each leaving value before the store: at outReal == inReal it can
   * be the same slot.
   */
  trailingValue = inReal[trailingIdx];
  trailingIdx += 1;
  outIdx = 0;
  outReal[outIdx] = periodTotal / optInTimePeriod;
  outIdx += 1;
  runEndIdx = startIdx + resumInterval - 1;
  while (i <= endIdx) {
    if (runEndIdx > endIdx) {
      runEndIdx = endIdx;
    }
    trailingIdx = i - lookbackTotal;
    while (i <= runEndIdx) {
      /* One parenthesised step: an add then a subtract on the total would
       * be two dependent operations per bar.
       */
      periodTotal += inReal[i] - trailingValue;
      i += 1;
      trailingValue = inReal[trailingIdx];
      trailingIdx += 1;
      outReal[outIdx] = periodTotal / optInTimePeriod;
      outIdx += 1;
    }
    /* Every resumInterval outputs, re-sum the previous window and step
     * from it: the running total keeps the rounding of values long gone,
     * which grows the relative error when prices fall. The stream re-sums
     * on the same bars in the same order, so both give the same bits: keep
     * every body's re-sum identical. The oldest bar comes from
     * trailingValue, since at outReal == inReal its slot is overwritten.
     */
    if (i <= endIdx) {
      t0 = trailingValue;
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = i - lookbackTotal;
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
      for (j = (optInTimePeriod & 3); j > 0; j -= 1) {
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
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function smaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SMA', startIdx, endIdx);
  }
  const guardLookback = smaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('SMA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('SMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('SMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = smaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Simple Moving Average: the unweighted arithmetic mean of the last N input
 * values. Used to smooth a series.
 *
 * Formula and more info at
 * [ta-lib.org/functions/sma](https://ta-lib.org/functions/sma).
 *
 * **Notes**
 * - A period of 1 performs no smoothing: the output is a copy of the input.
 *   Allowed since 0.6.5 (issues #48/#59).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link smaLookback} is a success with empty outputs.
 *
 * @param real - Source series to average.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link SmaOptions}.
 * @returns `begIdx` and the values; see {@link SmaResult}. Each output is a view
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
 * import { sma } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = sma(series, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`wma`](https://ta-lib.org/functions/wma)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`dema`](https://ta-lib.org/functions/dema)
 * @see [`tema`](https://ta-lib.org/functions/tema)
 */
export function sma(real: ArrayLike<number>, options?: SmaOptions): SmaResult {
  const o = smaOptionsOf('SMA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('SMA', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SMA', startIdx, endIdx);
  }
  const guardLookback = smaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('SMA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('SMA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('SMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = smaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
