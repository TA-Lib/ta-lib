// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* Arnaud Legoux Moving Average, created by Arnaud Legoux and Dimitris
 * Kouzis-Loukas: "ALMA; In search for the perfect Moving Average", 2009,
 * https://web.archive.org/web/20110904091012/www.arnaudlegoux.com/wp-content/uploads/2011/03/ALMA-Arnaud-Legoux-Moving-Average.pdf
 *
 * List of contributors:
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
 *  092926 MF,CC  First version (issue #475).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, almaLookbackPositional, almaOptionsOf } from '../shared/alma.ts';
import type { AlmaOptions, AlmaResult, almaLookback } from '../shared/alma.ts';

/* Using alma_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

let alma_weights_slot: Float64Array | null = null;

/** @internal */
export function almaImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInSigma: number,
  optInOffset: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sum = 0;
  let s = 0;
  let twoSSq = 0;
  let d = 0;
  let norm = 0;
  let wj = 0;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let i = 0;
  let j = 0;
  let w = 0;
  let m = 0;
  let b = 0;
  let weights!: Float64Array;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 9;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSigma === Core.REAL_DEFAULT) {
    optInSigma = 6.0;
  } else if ((optInSigma = +optInSigma, !(optInSigma >= 1e-2 && optInSigma <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInOffset === Core.REAL_DEFAULT) {
    optInOffset = 0.85;
  } else if ((optInOffset = +optInOffset, !(optInOffset >= 0e0 && optInOffset <= 1e0))) {
    return RetCode.BAD_PARAM;
  }
  /* Filled once and read as a plain array. */
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* A dot product seeded with 0.0 would turn a -0.0 input into +0.0. */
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
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    weights = alma_weights_slot ?? new Float64Array(256);
    alma_weights_slot = null;
  } else {
    weights = new Float64Array(optInTimePeriod);
  }
  if (weights.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  /* The expression order is the spec: it is what makes the output bitwise
   * equal to Tulip's beta/alma.c. Keep the floor in binary64 and (j-m) squared
   * in double (an int square overflows at large periods).
   */
  m = (Math.floor(optInOffset * lookbackTotal) | 0);
  s = optInTimePeriod / optInSigma;
  twoSSq = 2.0 * s * s;
  norm = 0.0;
  for (j = 0; j < optInTimePeriod; j += 1) {
    d = (j - m);
    weights[j] = Math.exp(-(d * d) / twoSSq);
    norm += weights[j];
  }
  for (j = 0; j < optInTimePeriod; j += 1) {
    weights[j] = weights[j] / norm;
  }
  /* 4 bars per pass, each with its own accumulator summed in the same
   * order as the base: the same bits, with 4 independent add chains in
   * flight instead of one. Every window of a pass is read before any of its
   * outputs is written, and the next pass reads past them, so outReal may
   * alias inReal.
   */
  outIdx = 0;
  i = startIdx;
  while (i + 3 <= endIdx) {
    s0 = 0.0;
    s1 = 0.0;
    s2 = 0.0;
    s3 = 0.0;
    b = i - lookbackTotal;
    for (j = 0; j < optInTimePeriod; j += 1) {
      wj = weights[j];
      s0 += wj * inReal[b];
      s1 += wj * inReal[b + 1];
      s2 += wj * inReal[b + 2];
      s3 += wj * inReal[b + 3];
      b += 1;
    }
    outReal[outIdx] = s0;
    outReal[outIdx + 1] = s1;
    outReal[outIdx + 2] = s2;
    outReal[outIdx + 3] = s3;
    outIdx += 4;
    i += 4;
  }
  while (i <= endIdx) {
    sum = 0.0;
    w = 0;
    for (j = i - lookbackTotal; j <= i; j += 1) {
      sum += weights[w] * inReal[j];
      w += 1;
    }
    outReal[outIdx] = sum;
    outIdx += 1;
    i += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  if (weights.length === 256) {
    alma_weights_slot = weights;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function almaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInSigma: number,
  optInOffset: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ALMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ALMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ALMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInSigma !== 'number') {
    optInSigma = requireReal('ALMA', 'sigma', optInSigma);
  }
  if (typeof optInOffset !== 'number') {
    optInOffset = requireReal('ALMA', 'offset', optInOffset);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ALMA', startIdx, endIdx);
  }
  const guardLookback = almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core);
  if (guardLookback < 0) {
    throw rejectedParams('ALMA', PARAM_RANGES, optInTimePeriod, optInSigma, optInOffset);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ALMA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('ALMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('ALMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = almaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInSigma, optInOffset, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ALMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Arnaud Legoux Moving Average: the last N inputs weighted by a Gaussian whose
 * peak sits a fraction `offset` of the way from the oldest to the newest bar.
 * Moving the offset toward 1 puts the peak on recent bars and cuts the lag; moving
 * it toward 0 puts the peak on old bars and lags most. Smoothing is greatest with
 * the peak mid-window, near 0.5. Sigma sets the width: the Gaussian's standard
 * deviation is `N / sigma` bars, so a larger sigma concentrates the weight around
 * the peak and smooths less. The weights are non-negative and sum to one, so the
 * line stays within the range of its window, up to rounding. At the default shape
 * and a period of 5 or more, it lags about half as much as an `SMA` of the same
 * period and passes about twice its noise.
 *
 * Formula and more info at
 * [ta-lib.org/functions/alma](https://ta-lib.org/functions/alma).
 *
 * **Notes**
 * - The peak is floored to a whole bar, as in the authors' code. At periods below
 *   about 5 this puts it on an older bar: at period 2 the line is almost entirely
 *   the previous bar.
 * - `MAType.ALMA` runs this function at the default sigma and offset, so the line
 *   in `MA` and every function taking an MAType has the lag and noise stated
 *   above.
 * - The published paper's summary formula uses a different parameterisation; this
 *   is the form of the authors' own implementation.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link almaLookback} is a success with empty outputs.
 *
 * @param real - Data on which to compute the average.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AlmaOptions}.
 * @returns `begIdx` and the values; see {@link AlmaResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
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
 * import { alma } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = alma(series, {
 *   timePeriod: 9,
 *   sigma: 6,
 *   offset: 0.85,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`wma`](https://ta-lib.org/functions/wma)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`trima`](https://ta-lib.org/functions/trima)
 * @see [`hma`](https://ta-lib.org/functions/hma)
 */
export function alma(real: ArrayLike<number>, options?: AlmaOptions): AlmaResult {
  const o = almaOptionsOf('ALMA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('ALMA', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInSigma = orDefault(o.sigma, Core.REAL_DEFAULT);
  let optInOffset = orDefault(o.offset, Core.REAL_DEFAULT);
  const core = coreOf('ALMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ALMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ALMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ALMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInSigma !== 'number') {
    optInSigma = requireReal('ALMA', 'sigma', optInSigma);
  }
  if (typeof optInOffset !== 'number') {
    optInOffset = requireReal('ALMA', 'offset', optInOffset);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ALMA', startIdx, endIdx);
  }
  const guardLookback = almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core);
  if (guardLookback < 0) {
    throw rejectedParams('ALMA', PARAM_RANGES, optInTimePeriod, optInSigma, optInOffset);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ALMA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('ALMA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('ALMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = almaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInSigma, optInOffset, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ALMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
