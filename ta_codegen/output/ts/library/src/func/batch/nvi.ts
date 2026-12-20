// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  MF,CC    Mario Fortier, Claude Code
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120802 MF   Template creation.
 *  071726 MF,CC Implement Negative Volume Index (#126).
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, overlapsPartly, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { nviLookbackPositional, nviOptionsOf } from '../shared/nvi.ts';
import type { NviOptions, NviResult, nviLookback } from '../shared/nvi.ts';

/** @internal */
export function nviImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inClose: Float64Array,
  inVolume: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let prevNVI = 0;
  let prevClose = 0;
  let prevVolume = 0;
  let tempClose = 0;
  let tempVolume = 0;
  let tempNVI = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  /* The index is a running cumulative value seeded at 1000, updated only on
   * bars whose volume decreased versus the prior bar (Negative Volume).
   */
  prevNVI = 1000.0;
  prevClose = inClose[startIdx];
  prevVolume = inVolume[startIdx];
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    tempClose = inClose[i];
    tempVolume = inVolume[i];
    /* prevClose != 0 guards the percentage-change division: a zero previous
     * close is a degenerate input that would otherwise emit NaN/Inf; carry
     * the index forward unchanged instead. Never triggers on real prices.
     */
    if (tempVolume < prevVolume && prevClose !== 0.0) {
      /* The index is a running product, so it has no upper bound: enough
       * compounding gains push it past the largest double. Keep the last
       * representable value instead of writing +/-Inf, which no caller can
       * chart and which poisons every arithmetic downstream of it. Real
       * price series never come close.
       *
       * Written as a compound assignment on the copy, exactly as the update
       * was before the guard: spelling it `a + r*a` would match the FMA
       * fusion detector and silently re-round every bar, not just the
       * overflowing one.
       */
      tempNVI = prevNVI;
      tempNVI += (tempClose - prevClose) / prevClose * tempNVI;
      if ((Number.isFinite(tempNVI))) {
        prevNVI = tempNVI;
      }
    }
    outReal[outIdx++] = prevNVI;
    prevClose = tempClose;
    prevVolume = tempVolume;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function nviPositional(
  startIdx: number,
  endIdx: number,
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('NVI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('NVI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('NVI', startIdx, endIdx);
  }
  const guardStart = clampedStart('NVI', startIdx, nviLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('NVI', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('NVI', 'prices.volume', inVolume, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('NVI', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  let inCloseBody = inCloseF64;
  let inVolumeBody = inVolumeF64;
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('NVI', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  if (outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('NVI', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = nviImpl(core, startIdx, endIdx, inCloseBody, inVolumeBody, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('NVI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Negative Volume Index: a running cumulative index that changes only on days when
 * volume falls versus the prior day, compounding that day's percentage price
 * change. The premise is that quiet, low-volume days reflect the actions of
 * well-informed "smart money", so NVI is read as a proxy for that cohort's
 * positioning.
 *
 * Formula and more info at
 * [ta-lib.org/functions/nvi](https://ta-lib.org/functions/nvi).
 *
 * **Notes**
 * - **The input is assumed positive.** The previous close is the divisor. Near
 *   zero the divisor is small and the output very large; no error is returned. A
 *   series that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here.
 * - The index compounds, so it has no upper bound. If a run of large rises ever
 *   pushes it past the largest representable number, the last representable value
 *   is carried forward instead of returning infinity. Real price series stay far
 *   away from that.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link nviLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `close`: Close price of
 *   each bar. `volume`: Volume of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link NviOptions}.
 * @returns `begIdx` and the values; see {@link NviResult}. Each output is a view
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
 * import { nvi } from 'ta-lib';
 *
 * const close = new Float64Array(252); // your data, oldest first
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = nvi({ close, volume });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`pvi`](https://ta-lib.org/functions/pvi)
 * @see [`obv`](https://ta-lib.org/functions/obv)
 * @see [`ad`](https://ta-lib.org/functions/ad)
 */
export function nvi(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: NviOptions): NviResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('NVI', 'prices', prices);
  }
  const o = nviOptionsOf('NVI', options);
  if (o.endIdx === undefined) {
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('NVI', 'prices.close', prices.close);
    }
    if (prices.volume == null || typeof prices.volume !== 'object' || !(prices.volume.length >= 1) || !Number.isInteger(prices.volume.length)) {
      requireSeries('NVI', 'prices.volume', prices.volume);
    }
  }
  const core = coreOf('NVI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.close.length - 1 : o.endIdx;
  const inClose = prices.close;
  const inVolume = prices.volume;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('NVI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('NVI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('NVI', startIdx, endIdx);
  }
  const guardStart = clampedStart('NVI', startIdx, nviLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('NVI', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('NVI', 'prices.volume', inVolume, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('NVI', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(0, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  const inVolumeSlot = Array.isArray(inVolume) ? inputSlot(1, inVolume, endIdx + 1) : null;
  const inVolumeF64 = inVolumeSlot === null ? float64(inVolume) : inVolumeSlot;
  if (inVolumeSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inVolumeSlot[i] = inVolume[i];
    }
  }
  let inCloseBody = inCloseF64;
  let inVolumeBody = inVolumeF64;
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('NVI', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  if (outRealArg !== undefined && inVolumeF64 === inVolume && outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('NVI', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = nviImpl(core, startIdx, endIdx, inCloseBody, inVolumeBody, outBegIdx, outNBElement, outReal);
  returnInput(0, inCloseSlot);
  returnInput(1, inVolumeSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('NVI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
