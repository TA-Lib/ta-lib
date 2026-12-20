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
 *  112826 MF,CC  First version (#626).
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, overlapsPartly, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { cprLookbackPositional, cprOptionsOf } from '../shared/cpr.ts';
import type { CprOptions, CprResult, cprLookback } from '../shared/cpr.ts';

/** @internal */
export function cprImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let h = 0;
  let l = 0;
  let c = 0;
  let p = 0;
  let bc = 0;
  let tc = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if ((outRealUpperBand === outRealMiddleBand) || (outRealUpperBand === outRealLowerBand) || (outRealMiddleBand === outRealLowerBand)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx < 1) {
    startIdx = 1;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outIdx = 0;
  i = startIdx;
  if (i <= endIdx) {
    const _wn = endIdx - i + 1;
    const _w1_0 = i - 1;
    const _w2_0 = i - 1;
    const _w0_0 = i - 1;
    const _w4_0 = outIdx;
    const _w5_0 = outIdx;
    const _w3_0 = outIdx;
    for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
      /* Read all three inputs before any store: an output may alias an input,
       * and at startIdx 1 the slot written is the slot read.
       */
      h = inHigh[(_w1_0 + _wk) | 0];
      l = inLow[(_w2_0 + _wk) | 0];
      c = inClose[(_w0_0 + _wk) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk) | 0] = (tc < bc) ? tc : bc;
      h = inHigh[(_w1_0 + _wk + 1) | 0];
      l = inLow[(_w2_0 + _wk + 1) | 0];
      c = inClose[(_w0_0 + _wk + 1) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk + 1) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk + 1) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk + 1) | 0] = (tc < bc) ? tc : bc;
      h = inHigh[(_w1_0 + _wk + 2) | 0];
      l = inLow[(_w2_0 + _wk + 2) | 0];
      c = inClose[(_w0_0 + _wk + 2) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk + 2) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk + 2) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk + 2) | 0] = (tc < bc) ? tc : bc;
      h = inHigh[(_w1_0 + _wk + 3) | 0];
      l = inLow[(_w2_0 + _wk + 3) | 0];
      c = inClose[(_w0_0 + _wk + 3) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk + 3) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk + 3) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk + 3) | 0] = (tc < bc) ? tc : bc;
    }
    for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
      /* Read all three inputs before any store: an output may alias an input,
       * and at startIdx 1 the slot written is the slot read.
       */
      h = inHigh[(_w1_0 + _wk) | 0];
      l = inLow[(_w2_0 + _wk) | 0];
      c = inClose[(_w0_0 + _wk) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk) | 0] = (tc < bc) ? tc : bc;
    }
    i += _wn;
    outIdx += _wn;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function cprPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CPR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CPR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CPR', startIdx, endIdx);
  }
  const guardStart = clampedStart('CPR', startIdx, cprLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CPR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CPR', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CPR', 'prices.close', inClose, guardInLen);
  }
  if (!(outRealUpperBand instanceof Float64Array && outRealUpperBand.length >= guardOutLen && outRealUpperBand.length > 0 && Number.isInteger(outRealUpperBand.length))) {
    requireOutput('CPR', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  }
  if (!(outRealMiddleBand instanceof Float64Array && outRealMiddleBand.length >= guardOutLen && outRealMiddleBand.length > 0 && Number.isInteger(outRealMiddleBand.length))) {
    requireOutput('CPR', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  }
  if (!(outRealLowerBand instanceof Float64Array && outRealLowerBand.length >= guardOutLen && outRealLowerBand.length > 0 && Number.isInteger(outRealLowerBand.length))) {
    requireOutput('CPR', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outRealUpperBand !== inHighF64 && overlaps(outRealUpperBand, inHighF64)) {
    if (overlapsPartly(outRealUpperBand, inHighF64)) {
      throw sharedMemory('CPR', 'outUpperBand', 'prices.high');
    }
    inHighBody = outRealUpperBand;
  }
  if (outRealUpperBand !== inLowF64 && overlaps(outRealUpperBand, inLowF64)) {
    if (overlapsPartly(outRealUpperBand, inLowF64)) {
      throw sharedMemory('CPR', 'outUpperBand', 'prices.low');
    }
    inLowBody = outRealUpperBand;
  }
  if (outRealUpperBand !== inCloseF64 && overlaps(outRealUpperBand, inCloseF64)) {
    if (overlapsPartly(outRealUpperBand, inCloseF64)) {
      throw sharedMemory('CPR', 'outUpperBand', 'prices.close');
    }
    inCloseBody = outRealUpperBand;
  }
  if (outRealMiddleBand !== inHighF64 && overlaps(outRealMiddleBand, inHighF64)) {
    if (overlapsPartly(outRealMiddleBand, inHighF64)) {
      throw sharedMemory('CPR', 'outMiddleBand', 'prices.high');
    }
    inHighBody = outRealMiddleBand;
  }
  if (outRealMiddleBand !== inLowF64 && overlaps(outRealMiddleBand, inLowF64)) {
    if (overlapsPartly(outRealMiddleBand, inLowF64)) {
      throw sharedMemory('CPR', 'outMiddleBand', 'prices.low');
    }
    inLowBody = outRealMiddleBand;
  }
  if (outRealMiddleBand !== inCloseF64 && overlaps(outRealMiddleBand, inCloseF64)) {
    if (overlapsPartly(outRealMiddleBand, inCloseF64)) {
      throw sharedMemory('CPR', 'outMiddleBand', 'prices.close');
    }
    inCloseBody = outRealMiddleBand;
  }
  if (outRealLowerBand !== inHighF64 && overlaps(outRealLowerBand, inHighF64)) {
    if (overlapsPartly(outRealLowerBand, inHighF64)) {
      throw sharedMemory('CPR', 'outLowerBand', 'prices.high');
    }
    inHighBody = outRealLowerBand;
  }
  if (outRealLowerBand !== inLowF64 && overlaps(outRealLowerBand, inLowF64)) {
    if (overlapsPartly(outRealLowerBand, inLowF64)) {
      throw sharedMemory('CPR', 'outLowerBand', 'prices.low');
    }
    inLowBody = outRealLowerBand;
  }
  if (outRealLowerBand !== inCloseF64 && overlaps(outRealLowerBand, inCloseF64)) {
    if (overlapsPartly(outRealLowerBand, inCloseF64)) {
      throw sharedMemory('CPR', 'outLowerBand', 'prices.close');
    }
    inCloseBody = outRealLowerBand;
  }
  if (overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('CPR', 'outUpperBand', 'outMiddleBand');
  }
  if (overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('CPR', 'outUpperBand', 'outLowerBand');
  }
  if (overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cprImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CPR', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Central Pivot Range: a central pivot and two lines straddling it, computed from
 * the previous bar's high, low and close and held for the current bar. The
 * distance between the outer lines is the reading: an unusually narrow range tends
 * to precede a trending bar, an unusually wide one a rangebound bar.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cpr](https://ta-lib.org/functions/cpr).
 *
 * **Notes**
 * - The levels come from the previous bar, so the bars fed in set the period of
 *   the range: daily bars give the daily range drawn over an intraday session,
 *   weekly bars the weekly one.
 * - The two outer lines are the midpoint of the previous bar's high and low, and
 *   that midpoint mirrored across the pivot. The mirrored line is the higher one
 *   when the previous close is above the midpoint and the lower one when it is
 *   below, so the outputs are ordered at every bar: the upper output is always the
 *   higher line. Ochoa labels the levels the same way.
 * - The first bar produces no value because it has no previous bar.
 *
 * `outUpperBand[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link cprLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CprOptions}.
 * @returns `begIdx` and the values; see {@link CprResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an input too short for the
 *   range, a buffer that is empty, too short or of the wrong type, two buffers
 *   sharing memory or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { cpr } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = cpr({ high, low, close });
 * console.log(outUpperBand.length + ' values from bar ' + begIdx + ':');
 * console.log('outUpperBand = [' + outUpperBand[0]?.toFixed(4) + ', ..., ' + outUpperBand[outUpperBand.length - 1]?.toFixed(4) + ']');
 * console.log('outMiddleBand = [' + outMiddleBand[0]?.toFixed(4) + ', ..., ' + outMiddleBand[outMiddleBand.length - 1]?.toFixed(4) + ']');
 * console.log('outLowerBand = [' + outLowerBand[0]?.toFixed(4) + ', ..., ' + outLowerBand[outLowerBand.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`typprice`](https://ta-lib.org/functions/typprice)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`donchian`](https://ta-lib.org/functions/donchian)
 */
export function cpr(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CprOptions): CprResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('CPR', 'prices', prices);
  }
  const o = cprOptionsOf('CPR', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('CPR', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('CPR', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('CPR', 'prices.close', prices.close);
    }
  }
  const core = coreOf('CPR', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealUpperBandArg = o.outUpperBand;
  const outRealMiddleBandArg = o.outMiddleBand;
  const outRealLowerBandArg = o.outLowerBand;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CPR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CPR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CPR', startIdx, endIdx);
  }
  const guardStart = clampedStart('CPR', startIdx, cprLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CPR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CPR', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CPR', 'prices.close', inClose, guardInLen);
  }
  if (outRealUpperBandArg !== undefined && !(outRealUpperBandArg instanceof Float64Array && outRealUpperBandArg.length >= guardOutLen && outRealUpperBandArg.length > 0 && Number.isInteger(outRealUpperBandArg.length))) {
    requireOutput('CPR', 'outUpperBand', outRealUpperBandArg, guardOutLen, Float64Array);
  }
  if (outRealMiddleBandArg !== undefined && !(outRealMiddleBandArg instanceof Float64Array && outRealMiddleBandArg.length >= guardOutLen && outRealMiddleBandArg.length > 0 && Number.isInteger(outRealMiddleBandArg.length))) {
    requireOutput('CPR', 'outMiddleBand', outRealMiddleBandArg, guardOutLen, Float64Array);
  }
  if (outRealLowerBandArg !== undefined && !(outRealLowerBandArg instanceof Float64Array && outRealLowerBandArg.length >= guardOutLen && outRealLowerBandArg.length > 0 && Number.isInteger(outRealLowerBandArg.length))) {
    requireOutput('CPR', 'outLowerBand', outRealLowerBandArg, guardOutLen, Float64Array);
  }
  const outRealUpperBand = outRealUpperBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealUpperBandArg;
  const outRealMiddleBand = outRealMiddleBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealMiddleBandArg;
  const outRealLowerBand = outRealLowerBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealLowerBandArg;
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
  if (outRealUpperBandArg !== undefined && inHighF64 === inHigh && outRealUpperBand !== inHighF64 && overlaps(outRealUpperBand, inHighF64)) {
    if (overlapsPartly(outRealUpperBand, inHighF64)) {
      throw sharedMemory('CPR', 'outUpperBand', 'prices.high');
    }
    inHighBody = outRealUpperBand;
  }
  if (outRealUpperBandArg !== undefined && inLowF64 === inLow && outRealUpperBand !== inLowF64 && overlaps(outRealUpperBand, inLowF64)) {
    if (overlapsPartly(outRealUpperBand, inLowF64)) {
      throw sharedMemory('CPR', 'outUpperBand', 'prices.low');
    }
    inLowBody = outRealUpperBand;
  }
  if (outRealUpperBandArg !== undefined && inCloseF64 === inClose && outRealUpperBand !== inCloseF64 && overlaps(outRealUpperBand, inCloseF64)) {
    if (overlapsPartly(outRealUpperBand, inCloseF64)) {
      throw sharedMemory('CPR', 'outUpperBand', 'prices.close');
    }
    inCloseBody = outRealUpperBand;
  }
  if (outRealMiddleBandArg !== undefined && inHighF64 === inHigh && outRealMiddleBand !== inHighF64 && overlaps(outRealMiddleBand, inHighF64)) {
    if (overlapsPartly(outRealMiddleBand, inHighF64)) {
      throw sharedMemory('CPR', 'outMiddleBand', 'prices.high');
    }
    inHighBody = outRealMiddleBand;
  }
  if (outRealMiddleBandArg !== undefined && inLowF64 === inLow && outRealMiddleBand !== inLowF64 && overlaps(outRealMiddleBand, inLowF64)) {
    if (overlapsPartly(outRealMiddleBand, inLowF64)) {
      throw sharedMemory('CPR', 'outMiddleBand', 'prices.low');
    }
    inLowBody = outRealMiddleBand;
  }
  if (outRealMiddleBandArg !== undefined && inCloseF64 === inClose && outRealMiddleBand !== inCloseF64 && overlaps(outRealMiddleBand, inCloseF64)) {
    if (overlapsPartly(outRealMiddleBand, inCloseF64)) {
      throw sharedMemory('CPR', 'outMiddleBand', 'prices.close');
    }
    inCloseBody = outRealMiddleBand;
  }
  if (outRealLowerBandArg !== undefined && inHighF64 === inHigh && outRealLowerBand !== inHighF64 && overlaps(outRealLowerBand, inHighF64)) {
    if (overlapsPartly(outRealLowerBand, inHighF64)) {
      throw sharedMemory('CPR', 'outLowerBand', 'prices.high');
    }
    inHighBody = outRealLowerBand;
  }
  if (outRealLowerBandArg !== undefined && inLowF64 === inLow && outRealLowerBand !== inLowF64 && overlaps(outRealLowerBand, inLowF64)) {
    if (overlapsPartly(outRealLowerBand, inLowF64)) {
      throw sharedMemory('CPR', 'outLowerBand', 'prices.low');
    }
    inLowBody = outRealLowerBand;
  }
  if (outRealLowerBandArg !== undefined && inCloseF64 === inClose && outRealLowerBand !== inCloseF64 && overlaps(outRealLowerBand, inCloseF64)) {
    if (overlapsPartly(outRealLowerBand, inCloseF64)) {
      throw sharedMemory('CPR', 'outLowerBand', 'prices.close');
    }
    inCloseBody = outRealLowerBand;
  }
  if (outRealUpperBandArg !== undefined && outRealMiddleBandArg !== undefined && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('CPR', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('CPR', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cprImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CPR', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outUpperBand: count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, count), outMiddleBand: count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, count), outLowerBand: count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, count) };
}
