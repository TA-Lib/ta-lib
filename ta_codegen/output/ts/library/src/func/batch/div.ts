// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090807 MF     Initial Version
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, overlapsPartly, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { divLookbackPositional, divOptionsOf } from '../shared/div.ts';
import type { DivOptions, DivResult, divLookback } from '../shared/div.ts';

/** @internal */
export function divImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal0: Float64Array,
  inReal1: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let outIdx = 0;
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  i = startIdx;
  outIdx = 0;
  if (i <= endIdx) {
    const _wn = endIdx - i + 1;
    const _w2_0 = outIdx;
    const _w0_0 = i;
    const _w1_0 = i;
    for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
      outReal[(_w2_0 + _wk) | 0] = inReal0[(_w0_0 + _wk) | 0] / inReal1[(_w1_0 + _wk) | 0];
      outReal[(_w2_0 + _wk + 1) | 0] = inReal0[(_w0_0 + _wk + 1) | 0] / inReal1[(_w1_0 + _wk + 1) | 0];
      outReal[(_w2_0 + _wk + 2) | 0] = inReal0[(_w0_0 + _wk + 2) | 0] / inReal1[(_w1_0 + _wk + 2) | 0];
      outReal[(_w2_0 + _wk + 3) | 0] = inReal0[(_w0_0 + _wk + 3) | 0] / inReal1[(_w1_0 + _wk + 3) | 0];
    }
    for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
      outReal[(_w2_0 + _wk) | 0] = inReal0[(_w0_0 + _wk) | 0] / inReal1[(_w1_0 + _wk) | 0];
    }
    i += _wn;
    outIdx += _wn;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function divPositional(
  startIdx: number,
  endIdx: number,
  inReal0: ArrayLike<number>,
  inReal1: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DIV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DIV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DIV', startIdx, endIdx);
  }
  const guardStart = clampedStart('DIV', startIdx, divLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal0 == null || typeof inReal0 !== 'object' || !(inReal0.length >= guardInLen) || !Number.isInteger(inReal0.length)) {
    requireLength('DIV', 'real0', inReal0, guardInLen);
  }
  if (inReal1 == null || typeof inReal1 !== 'object' || !(inReal1.length >= guardInLen) || !Number.isInteger(inReal1.length)) {
    requireLength('DIV', 'real1', inReal1, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('DIV', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inReal0F64 = float64(inReal0);
  const inReal1F64 = float64(inReal1);
  let inReal0Body = inReal0F64;
  let inReal1Body = inReal1F64;
  if (outReal !== inReal0F64 && overlaps(outReal, inReal0F64)) {
    if (overlapsPartly(outReal, inReal0F64)) {
      throw sharedMemory('DIV', 'outReal', 'real0');
    }
    inReal0Body = outReal;
  }
  if (outReal !== inReal1F64 && overlaps(outReal, inReal1F64)) {
    if (overlapsPartly(outReal, inReal1F64)) {
      throw sharedMemory('DIV', 'outReal', 'real1');
    }
    inReal1Body = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = divImpl(core, startIdx, endIdx, inReal0Body, inReal1Body, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DIV', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Element-wise division of two input series.
 *
 * Formula and more info at
 * [ta-lib.org/functions/div](https://ta-lib.org/functions/div).
 *
 * **Notes**
 * - Zero divided by zero gives NaN; anything else divided by zero gives positive
 *   or negative infinity. Neither is reported as an error.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link divLookback} is a success with empty outputs.
 *
 * @param real0 - Dividend (numerator) series.
 * @param real1 - Divisor (denominator) series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link DivOptions}.
 * @returns `begIdx` and the values; see {@link DivResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an input too short for the
 *   range, a buffer that is empty, too short or of the wrong type or a buffer
 *   sharing memory with a `Float64Array` input it is not. Checked before anything is
 *   written.
 *
 * @example
 * ```ts
 * import { div } from 'ta-lib';
 *
 * const series0 = new Float64Array(252); // your data, oldest first
 * const series1 = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = div(series0, series1);
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`mult`](https://ta-lib.org/functions/mult)
 * @see [`add`](https://ta-lib.org/functions/add)
 * @see [`sub`](https://ta-lib.org/functions/sub)
 */
export function div(real0: ArrayLike<number>, real1: ArrayLike<number>, options?: DivOptions): DivResult {
  const o = divOptionsOf('DIV', options);
  if (o.endIdx === undefined) {
    if (real0 == null || typeof real0 !== 'object' || !(real0.length >= 1) || !Number.isInteger(real0.length)) {
      requireSeries('DIV', 'real0', real0);
    }
    if (real1 == null || typeof real1 !== 'object' || !(real1.length >= 1) || !Number.isInteger(real1.length)) {
      requireSeries('DIV', 'real1', real1);
    }
  }
  const core = coreOf('DIV', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real0.length - 1 : o.endIdx;
  const inReal0 = real0;
  const inReal1 = real1;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('DIV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('DIV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('DIV', startIdx, endIdx);
  }
  const guardStart = clampedStart('DIV', startIdx, divLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal0 == null || typeof inReal0 !== 'object' || !(inReal0.length >= guardInLen) || !Number.isInteger(inReal0.length)) {
    requireLength('DIV', 'real0', inReal0, guardInLen);
  }
  if (inReal1 == null || typeof inReal1 !== 'object' || !(inReal1.length >= guardInLen) || !Number.isInteger(inReal1.length)) {
    requireLength('DIV', 'real1', inReal1, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('DIV', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inReal0Slot = Array.isArray(inReal0) ? inputSlot(0, inReal0, endIdx + 1) : null;
  const inReal0F64 = inReal0Slot === null ? float64(inReal0) : inReal0Slot;
  if (inReal0Slot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inReal0Slot[i] = inReal0[i];
    }
  }
  const inReal1Slot = Array.isArray(inReal1) ? inputSlot(1, inReal1, endIdx + 1) : null;
  const inReal1F64 = inReal1Slot === null ? float64(inReal1) : inReal1Slot;
  if (inReal1Slot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inReal1Slot[i] = inReal1[i];
    }
  }
  let inReal0Body = inReal0F64;
  let inReal1Body = inReal1F64;
  if (outRealArg !== undefined && inReal0F64 === inReal0 && outReal !== inReal0F64 && overlaps(outReal, inReal0F64)) {
    if (overlapsPartly(outReal, inReal0F64)) {
      throw sharedMemory('DIV', 'outReal', 'real0');
    }
    inReal0Body = outReal;
  }
  if (outRealArg !== undefined && inReal1F64 === inReal1 && outReal !== inReal1F64 && overlaps(outReal, inReal1F64)) {
    if (overlapsPartly(outReal, inReal1F64)) {
      throw sharedMemory('DIV', 'outReal', 'real1');
    }
    inReal1Body = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = divImpl(core, startIdx, endIdx, inReal0Body, inReal1Body, outBegIdx, outNBElement, outReal);
  returnInput(0, inReal0Slot);
  returnInput(1, inReal1Slot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DIV', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
