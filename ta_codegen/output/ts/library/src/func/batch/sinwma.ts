// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* Sine Weighted Moving Average.
 *
 * List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  TJ       Tejaa11
 *  CX       OpenAI Codex (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  122526 TJ,CX  First version (issue #743).
 *  122626 MF,CC  Symmetric pairs, from the middle out (#743).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, sinwmaLookbackPositional, sinwmaOptionsOf } from '../shared/sinwma.ts';
import type { SinwmaOptions, SinwmaResult, sinwmaLookback } from '../shared/sinwma.ts';

/* Using sinwma_ALT3 for TA_ALT={BATCH,TS} */

let sinwma_weights_slot: Float64Array | null = null;

/** @internal */
export function sinwmaImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sum = 0;
  let norm = 0;
  let midWeight = 0;
  let wj = 0;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let a0 = 0;
  let a1 = 0;
  let a2 = 0;
  let a3 = 0;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let lookbackTotal = 0;
  let halfPeriod = 0;
  let midOffset = 0;
  let outIdx = 0;
  let i = 0;
  let j = 0;
  let oldIdx = 0;
  let newIdx = 0;
  let weights!: Float64Array;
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
  /* Half of the symmetric kernel, the weight nearest the middle first. */
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* A window of one bar has no pair. */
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
  halfPeriod = ((optInTimePeriod / 2) | 0);
  midOffset = lookbackTotal - ((lookbackTotal / 2) | 0);
  if (halfPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (halfPeriod <= 256) {
    weights = sinwma_weights_slot ?? new Float64Array(256);
    sinwma_weights_slot = null;
  } else {
    weights = new Float64Array(halfPeriod);
  }
  if (weights.length < halfPeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  norm = 0.0;
  for (j = 0; j < halfPeriod; j += 1) {
    weights[j] = Math.sin((halfPeriod - j) * 3.141592653589793 / (optInTimePeriod + 1));
    norm += weights[j];
  }
  norm = norm + norm;
  if (((optInTimePeriod % 2) | 0) === 1) {
    norm += 1.0;
  }
  for (j = 0; j < halfPeriod; j += 1) {
    weights[j] = weights[j] / norm;
  }
  midWeight = 0.0;
  if (((optInTimePeriod % 2) | 0) === 1) {
    midWeight = 1.0 / norm;
  }
  /* 4 bars per pass, each with its own accumulator summed in the same order
   * as the base: the same bits, with 4 independent add chains in flight
   * instead of one. Every window of a pass is read before any of its outputs
   * is written, and the next pass reads past them, so outReal may alias
   * inReal. A bar that starts and ends its window on one price goes alone.
   */
  outIdx = 0;
  i = startIdx;
  while (i <= endIdx) {
    oldIdx = i - lookbackTotal;
    if (i + 3 <= endIdx && inReal[oldIdx] !== inReal[i] && inReal[oldIdx + 1] !== inReal[i + 1] && inReal[oldIdx + 2] !== inReal[i + 2] && inReal[oldIdx + 3] !== inReal[i + 3]) {
      oldIdx += halfPeriod - 1;
      newIdx = i - halfPeriod + 1;
      s0 = midWeight * inReal[i - midOffset];
      s1 = midWeight * inReal[i - midOffset + 1];
      s2 = midWeight * inReal[i - midOffset + 2];
      s3 = midWeight * inReal[i - midOffset + 3];
      a1 = inReal[oldIdx + 1];
      a2 = inReal[oldIdx + 2];
      a3 = inReal[oldIdx + 3];
      b0 = inReal[newIdx];
      b1 = inReal[newIdx + 1];
      b2 = inReal[newIdx + 2];
      for (j = 0; j < halfPeriod; j += 1) {
        wj = weights[j];
        a0 = inReal[oldIdx - j];
        b3 = inReal[newIdx + 3 + j];
        s0 += wj * (a0 + b0);
        s1 += wj * (a1 + b1);
        s2 += wj * (a2 + b2);
        s3 += wj * (a3 + b3);
        a3 = a2;
        a2 = a1;
        a1 = a0;
        b0 = b1;
        b1 = b2;
        b2 = b3;
      }
      outReal[outIdx] = s0;
      outReal[outIdx + 1] = s1;
      outReal[outIdx + 2] = s2;
      outReal[outIdx + 3] = s3;
      outIdx += 4;
      i += 4;
    } else {
      sum = midWeight * inReal[i - midOffset];
      newIdx = i - halfPeriod + 1;
      for (j = 0; j < halfPeriod; j += 1) {
        sum += weights[j] * (inReal[oldIdx + halfPeriod - 1 - j] + inReal[newIdx + j]);
      }
      if (inReal[oldIdx] === inReal[i]) {
        j = oldIdx + 1;
        while (j < i && inReal[j] === inReal[i]) {
          j += 1;
        }
        if (j === i) {
          sum = inReal[i];
        }
      }
      outReal[outIdx] = sum;
      outIdx += 1;
      i += 1;
    }
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  if (weights.length === 256) {
    sinwma_weights_slot = weights;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function sinwmaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SINWMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SINWMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SINWMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SINWMA', startIdx, endIdx);
  }
  const guardLookback = sinwmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SINWMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('SINWMA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('SINWMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('SINWMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = sinwmaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SINWMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Sine Weighted Moving Average gives the middle of the last N bars more weight
 * than either end. The weights follow half a sine wave. Both endpoints have
 * positive weight, and the centre of the window lags the newest bar by (N-1)/2
 * bars.
 *
 * Formula and more info at
 * [ta-lib.org/functions/sinwma](https://ta-lib.org/functions/sinwma).
 *
 * **Notes**
 * - At period 1 the output copies the input. At period 2 it agrees with the
 *   two-bar simple moving average up to rounding.
 * - When every price in the window is the same, the output is that price exactly.
 * - Some charting tools call this average SWMA. In TA-Lib, SWMA uses the fixed
 *   four-bar weights 1, 2, 2, 1.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link sinwmaLookback} is a success with empty outputs.
 *
 * @param real - Data on which to compute the average.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link SinwmaOptions}.
 * @returns `begIdx` and the values; see {@link SinwmaResult}. Each output is a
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
 * import { sinwma } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = sinwma(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`swma`](https://ta-lib.org/functions/swma)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`trima`](https://ta-lib.org/functions/trima)
 * @see [`alma`](https://ta-lib.org/functions/alma)
 */
export function sinwma(real: ArrayLike<number>, options?: SinwmaOptions): SinwmaResult {
  const o = sinwmaOptionsOf('SINWMA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('SINWMA', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SINWMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SINWMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SINWMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SINWMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SINWMA', startIdx, endIdx);
  }
  const guardLookback = sinwmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SINWMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('SINWMA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('SINWMA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('SINWMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = sinwmaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SINWMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
