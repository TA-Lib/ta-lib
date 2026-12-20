// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* Symmetrically Weighted Moving Average: the four-bar smoother with
 * weights 1, 2, 2, 1 that John F. Ehlers uses ahead of his oscillators
 * ("RSI Smoothing", MESA Software, 2001; "Relative Vigor Index",
 * Technical Analysis of Stocks & Commodities, January 2002).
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
 *  121926 MF,CC  First version (issue #740).
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, overlapsPartly, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { swmaLookbackPositional, swmaOptionsOf } from '../shared/swma.ts';
import type { SwmaOptions, SwmaResult, swmaLookback } from '../shared/swma.ts';

/** @internal */
export function swmaImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let inIdx = 0;
  let outIdx = 0;
  let anchor = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (startIdx < 3) {
    startIdx = 3;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Summing the differences from one bar of the window, rather than
   * the four weighted bars, returns a flat window exactly. Keep that form.
   */
  outIdx = 0;
  inIdx = startIdx;
  if (inIdx <= endIdx) {
    const _wn = endIdx - inIdx + 1;
    const _w0_2 = inIdx - 3 + 2;
    const _w1_0 = outIdx;
    const _w0_0 = inIdx - 3;
    const _w0_3 = inIdx - 3 + 3;
    const _w0_1 = inIdx - 3 + 1;
    for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
      anchor = inReal[(_w0_2 + _wk) | 0];
      outReal[(_w1_0 + _wk) | 0] = anchor + (inReal[(_w0_0 + _wk) | 0] - anchor + (inReal[(_w0_3 + _wk) | 0] - anchor) + 2.0 * (inReal[(_w0_1 + _wk) | 0] - anchor)) / 6.0;
      anchor = inReal[(_w0_2 + _wk + 1) | 0];
      outReal[(_w1_0 + _wk + 1) | 0] = anchor + (inReal[(_w0_0 + _wk + 1) | 0] - anchor + (inReal[(_w0_3 + _wk + 1) | 0] - anchor) + 2.0 * (inReal[(_w0_1 + _wk + 1) | 0] - anchor)) / 6.0;
      anchor = inReal[(_w0_2 + _wk + 2) | 0];
      outReal[(_w1_0 + _wk + 2) | 0] = anchor + (inReal[(_w0_0 + _wk + 2) | 0] - anchor + (inReal[(_w0_3 + _wk + 2) | 0] - anchor) + 2.0 * (inReal[(_w0_1 + _wk + 2) | 0] - anchor)) / 6.0;
      anchor = inReal[(_w0_2 + _wk + 3) | 0];
      outReal[(_w1_0 + _wk + 3) | 0] = anchor + (inReal[(_w0_0 + _wk + 3) | 0] - anchor + (inReal[(_w0_3 + _wk + 3) | 0] - anchor) + 2.0 * (inReal[(_w0_1 + _wk + 3) | 0] - anchor)) / 6.0;
    }
    for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
      anchor = inReal[(_w0_2 + _wk) | 0];
      outReal[(_w1_0 + _wk) | 0] = anchor + (inReal[(_w0_0 + _wk) | 0] - anchor + (inReal[(_w0_3 + _wk) | 0] - anchor) + 2.0 * (inReal[(_w0_1 + _wk) | 0] - anchor)) / 6.0;
    }
    inIdx += _wn;
    outIdx += _wn;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function swmaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SWMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SWMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SWMA', startIdx, endIdx);
  }
  const guardStart = clampedStart('SWMA', startIdx, swmaLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('SWMA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('SWMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('SWMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = swmaImpl(core, startIdx, endIdx, inRealBody, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SWMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Symmetrically Weighted Moving Average: a fixed four-bar smoother that weights
 * the two middle bars twice as much as the two outer ones. It has no period. John
 * Ehlers uses it as a pre-smoother inside his oscillators rather than as a trend
 * line of its own: it removes the two-bar and three-bar cycles completely, the
 * fastest noise in a series, for only one and a half bars of lag. Apply it to the
 * series an indicator is built from, or to the indicator's own output to draw a
 * signal line. Smoothing a numerator and a denominator with it delays both
 * equally, so their ratio stays aligned. His Relative Vigor Index smooths close
 * minus open and high minus low with it before summing each, then smooths the
 * index again for the signal line.
 *
 * Formula and more info at
 * [ta-lib.org/functions/swma](https://ta-lib.org/functions/swma).
 *
 * **Notes**
 * - The weights are those of `TRIMA` at a period of 4, so the two agree to
 *   rounding.
 * - This is TradingView's `ta.swma`.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link swmaLookback} is a success with empty outputs.
 *
 * @param real - Data to smooth.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link SwmaOptions}.
 * @returns `begIdx` and the values; see {@link SwmaResult}. Each output is a view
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
 * import { swma } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = swma(series);
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`trima`](https://ta-lib.org/functions/trima)
 * @see [`wma`](https://ta-lib.org/functions/wma)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 */
export function swma(real: ArrayLike<number>, options?: SwmaOptions): SwmaResult {
  const o = swmaOptionsOf('SWMA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('SWMA', 'real', real);
    }
  }
  const core = coreOf('SWMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SWMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SWMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SWMA', startIdx, endIdx);
  }
  const guardStart = clampedStart('SWMA', startIdx, swmaLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('SWMA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('SWMA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('SWMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = swmaImpl(core, startIdx, endIdx, inRealBody, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SWMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
