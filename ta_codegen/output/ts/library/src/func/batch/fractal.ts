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
 *  090526 MF,CC  Initial version (#371).
 *  100426 MF,CC  Display shift (#500).
 *  123126 MF,CC  Batch splits the window at the pivot bar.
 */

import { coreOf, failure, float64, orDefault, overlaps, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, fractalLookbackPositional, fractalOptionsOf } from '../shared/fractal.ts';
import type { FractalOptions, FractalResult, fractalLookback } from '../shared/fractal.ts';

/* Using fractal_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

/** @internal */
export function fractalImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInLeftBars: number,
  optInRightBars: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outSwingHigh: Int32Array,
  outSwingLow: Int32Array,
): RetCode {
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let pivotHigh = 0;
  let pivotLow = 0;
  let otherHigh = 0;
  let otherLow = 0;
  let tempHigh = 0;
  let tempLow = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInLeftBars === Core.INTEGER_DEFAULT) {
    optInLeftBars = 2;
  } else if (optInLeftBars < 1 || optInLeftBars > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInRightBars === Core.INTEGER_DEFAULT) {
    optInRightBars = 2;
  } else if (optInRightBars < 1 || optInRightBars > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outSwingHigh === outSwingLow)) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = fractalLookbackPositional(optInLeftBars, optInRightBars, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  outIdx = 0;
  today = startIdx;
  while (today <= endIdx) {
    /* optInLeftBars is at least 1, so the oldest bar of the window is never
     * the pivot.
     */
    otherHigh = inHigh[today - lookbackTotal];
    otherLow = inLow[today - lookbackTotal];
    for (i = lookbackTotal - 1; i > optInRightBars; i -= 1) {
      tempHigh = inHigh[today - i];
      tempLow = inLow[today - i];
      if (tempHigh > otherHigh) {
        otherHigh = tempHigh;
      }
      if (tempLow < otherLow) {
        otherLow = tempLow;
      }
    }
    for (i = optInRightBars - 1; i >= 0; i -= 1) {
      tempHigh = inHigh[today - i];
      tempLow = inLow[today - i];
      if (tempHigh > otherHigh) {
        otherHigh = tempHigh;
      }
      if (tempLow < otherLow) {
        otherLow = tempLow;
      }
    }
    pivotHigh = inHigh[today - optInRightBars];
    pivotLow = inLow[today - optInRightBars];
    if (pivotHigh > otherHigh) {
      outSwingHigh[outIdx] = 100;
    } else {
      outSwingHigh[outIdx] = 0;
    }
    if (pivotLow < otherLow) {
      outSwingLow[outIdx] = 100;
    } else {
      outSwingLow[outIdx] = 0;
    }
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function fractalPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInLeftBars: number,
  optInRightBars: number,
  outSwingHigh: Int32Array,
  outSwingLow: Int32Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('FRACTAL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('FRACTAL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInLeftBars !== 'number' || (optInLeftBars | 0) !== optInLeftBars) {
    optInLeftBars = requireInt32('FRACTAL', 'leftBars', optInLeftBars);
  }
  if (optInLeftBars === 0) {
    optInLeftBars = 0;
  }
  if (typeof optInRightBars !== 'number' || (optInRightBars | 0) !== optInRightBars) {
    optInRightBars = requireInt32('FRACTAL', 'rightBars', optInRightBars);
  }
  if (optInRightBars === 0) {
    optInRightBars = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('FRACTAL', startIdx, endIdx);
  }
  const guardLookback = fractalLookbackPositional(optInLeftBars, optInRightBars, core);
  if (guardLookback < 0) {
    throw rejectedParams('FRACTAL', PARAM_RANGES, optInLeftBars, optInRightBars);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('FRACTAL', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('FRACTAL', 'prices.low', inLow, guardInLen);
  }
  if (!(outSwingHigh instanceof Int32Array && outSwingHigh.length >= guardOutLen && outSwingHigh.length > 0 && Number.isInteger(outSwingHigh.length))) {
    requireOutput('FRACTAL', 'outSwingHigh', outSwingHigh, guardOutLen, Int32Array);
  }
  if (!(outSwingLow instanceof Int32Array && outSwingLow.length >= guardOutLen && outSwingLow.length > 0 && Number.isInteger(outSwingLow.length))) {
    requireOutput('FRACTAL', 'outSwingLow', outSwingLow, guardOutLen, Int32Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (overlaps(outSwingHigh, inHighF64)) {
    throw sharedMemory('FRACTAL', 'outSwingHigh', 'prices.high');
  }
  if (overlaps(outSwingHigh, inLowF64)) {
    throw sharedMemory('FRACTAL', 'outSwingHigh', 'prices.low');
  }
  if (overlaps(outSwingLow, inHighF64)) {
    throw sharedMemory('FRACTAL', 'outSwingLow', 'prices.high');
  }
  if (overlaps(outSwingLow, inLowF64)) {
    throw sharedMemory('FRACTAL', 'outSwingLow', 'prices.low');
  }
  if (overlaps(outSwingHigh, outSwingLow)) {
    throw sharedMemory('FRACTAL', 'outSwingHigh', 'outSwingLow');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = fractalImpl(core, startIdx, endIdx, inHighF64, inLowF64, optInLeftBars, optInRightBars, outBegIdx, outNBElement, outSwingHigh, outSwingLow);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('FRACTAL', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Williams Fractal: a causal swing-pivot detector. A bar is a swing high when its
 * high strictly exceeds the highs of the `leftBars` bars before it and the
 * `rightBars` bars after it; a swing low is the mirror on the lows. Bill Williams'
 * original is the symmetric five-candle case; independent left and right arms
 * generalise it. The right arm cannot be known until it has closed, so the value
 * is written on the bar that completes the pivot, `rightBars` bars after the pivot
 * itself. Each output value therefore describes the bar `rightBars` back, not the
 * bar it is written at: a flag at output index `k` names input bar
 * `begIdx + k - rightBars`, whose price is `high[...]` / `low[...]` at that index.
 * The display shift both outputs report, `-rightBars`, is that offset: a chart
 * draws each flag that many bars to the left. The two outputs are independent
 * flags rather than one signed value, because an outside bar can be a swing high
 * and a swing low at once.
 *
 * Formula and more info at
 * [ta-lib.org/functions/fractal](https://ta-lib.org/functions/fractal).
 *
 * **Notes**
 * - Strict on both sides: a bar tied with any other bar of its window is not a
 *   pivot. TradingView's Pine runtime differs: its `ta.pivothigh` / `ta.pivotlow`
 *   let a tie with an older bar stand and let a tie with a newer bar cancel, i.e.
 *   non-strict left and strict right — so a plateau Pine reports as a pivot is not
 *   one here.
 * - Each output is decided on its own side: a high tied with any other high in the
 *   window forces `outSwingHigh` to 0 while leaving `outSwingLow` free to fire
 *   100, and the mirror holds. Only a window flat in both series emits 0 on both.
 *
 * `outSwingHigh[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link fractalLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price
 *   series. `low`: Low price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link FractalOptions}.
 * @returns `begIdx` and the values; see {@link FractalResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type, two buffers sharing memory
 *   or a buffer sharing memory with a `Float64Array` input it is not. Checked before
 *   anything is written.
 *
 * @example
 * ```ts
 * import { fractal } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outSwingHigh, outSwingLow } = fractal({ high, low }, {
 *   leftBars: 2,
 *   rightBars: 2,
 * });
 * console.log(outSwingHigh.length + ' values from bar ' + begIdx + ':');
 * console.log('outSwingHigh = [' + outSwingHigh[0] + ', ..., ' + outSwingHigh[outSwingHigh.length - 1] + ']');
 * console.log('outSwingLow = [' + outSwingLow[0] + ', ..., ' + outSwingLow[outSwingLow.length - 1] + ']');
 * ```
 * @see [`aroon`](https://ta-lib.org/functions/aroon)
 * @see [`maxindex`](https://ta-lib.org/functions/maxindex)
 * @see [`minindex`](https://ta-lib.org/functions/minindex)
 * @see [`minmaxindex`](https://ta-lib.org/functions/minmaxindex)
 */
export function fractal(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: FractalOptions): FractalResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('FRACTAL', 'prices', prices);
  }
  const o = fractalOptionsOf('FRACTAL', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('FRACTAL', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('FRACTAL', 'prices.low', prices.low);
    }
  }
  let optInLeftBars = orDefault(o.leftBars, Core.INTEGER_DEFAULT);
  let optInRightBars = orDefault(o.rightBars, Core.INTEGER_DEFAULT);
  const core = coreOf('FRACTAL', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outSwingHighArg = o.outSwingHigh;
  const outSwingLowArg = o.outSwingLow;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('FRACTAL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('FRACTAL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInLeftBars !== 'number' || (optInLeftBars | 0) !== optInLeftBars) {
    optInLeftBars = requireInt32('FRACTAL', 'leftBars', optInLeftBars);
  }
  if (optInLeftBars === 0) {
    optInLeftBars = 0;
  }
  if (typeof optInRightBars !== 'number' || (optInRightBars | 0) !== optInRightBars) {
    optInRightBars = requireInt32('FRACTAL', 'rightBars', optInRightBars);
  }
  if (optInRightBars === 0) {
    optInRightBars = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('FRACTAL', startIdx, endIdx);
  }
  const guardLookback = fractalLookbackPositional(optInLeftBars, optInRightBars, core);
  if (guardLookback < 0) {
    throw rejectedParams('FRACTAL', PARAM_RANGES, optInLeftBars, optInRightBars);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('FRACTAL', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('FRACTAL', 'prices.low', inLow, guardInLen);
  }
  if (outSwingHighArg !== undefined && !(outSwingHighArg instanceof Int32Array && outSwingHighArg.length >= guardOutLen && outSwingHighArg.length > 0 && Number.isInteger(outSwingHighArg.length))) {
    requireOutput('FRACTAL', 'outSwingHigh', outSwingHighArg, guardOutLen, Int32Array);
  }
  if (outSwingLowArg !== undefined && !(outSwingLowArg instanceof Int32Array && outSwingLowArg.length >= guardOutLen && outSwingLowArg.length > 0 && Number.isInteger(outSwingLowArg.length))) {
    requireOutput('FRACTAL', 'outSwingLow', outSwingLowArg, guardOutLen, Int32Array);
  }
  const outSwingHigh = outSwingHighArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outSwingHighArg;
  const outSwingLow = outSwingLowArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outSwingLowArg;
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
  if (outSwingHighArg !== undefined && inHighF64 === inHigh && overlaps(outSwingHigh, inHighF64)) {
    throw sharedMemory('FRACTAL', 'outSwingHigh', 'prices.high');
  }
  if (outSwingHighArg !== undefined && inLowF64 === inLow && overlaps(outSwingHigh, inLowF64)) {
    throw sharedMemory('FRACTAL', 'outSwingHigh', 'prices.low');
  }
  if (outSwingLowArg !== undefined && inHighF64 === inHigh && overlaps(outSwingLow, inHighF64)) {
    throw sharedMemory('FRACTAL', 'outSwingLow', 'prices.high');
  }
  if (outSwingLowArg !== undefined && inLowF64 === inLow && overlaps(outSwingLow, inLowF64)) {
    throw sharedMemory('FRACTAL', 'outSwingLow', 'prices.low');
  }
  if (outSwingHighArg !== undefined && outSwingLowArg !== undefined && overlaps(outSwingHigh, outSwingLow)) {
    throw sharedMemory('FRACTAL', 'outSwingHigh', 'outSwingLow');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = fractalImpl(core, startIdx, endIdx, inHighF64, inLowF64, optInLeftBars, optInRightBars, outBegIdx, outNBElement, outSwingHigh, outSwingLow);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('FRACTAL', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outSwingHigh: count === outSwingHigh.length ? outSwingHigh : outSwingHigh.subarray(0, count), outSwingLow: count === outSwingLow.length ? outSwingLow : outSwingLow.subarray(0, count) };
}
