// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  AC       Angelo Ciceri
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120305 AC     Creation
 *  071226 MF,CC  Streaming-friendly rewrite: carry the confirmation state
 *                (countdown + cached 2nd-candle high/low) instead of the absolute
 *                bar index, so the per-bar logic reads no cursor. Bit-identical
 *                batch results (verified vs v0.6.4).
 *  100426 MF,CC  Remove the outInteger comment, which misstated the values
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlaps, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { cdlhikkakeLookbackPositional, cdlhikkakeOptionsOf } from '../shared/cdlhikkake.ts';
import type { CdlhikkakeOptions, CdlhikkakeResult, cdlhikkakeLookback } from '../shared/cdlhikkake.ts';

/** @internal */
export function cdlhikkakeImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  _inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let patternResult = 0;
  let cd = 0;
  let savedHigh = 0;
  let savedLow = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  savedHigh = 0.0;
  savedLow = 0.0;
  /* Confirmation-window countdown + cached 2nd-candle high/low: the pattern
   * state carried without an absolute bar index.
   */
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = cdlhikkakeLookbackPositional(core);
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
  /* Do the calculation using tight loops. */
  /* Add-up the initial period, except for the last value. */
  cd = 0;
  patternResult = 0;
  i = startIdx - 3;
  while (i < startIdx) {
    /* copy here the pattern recognition code below */
    if (inHigh[i - 1] < inHigh[i - 2] &&
        inLow[i - 1] > inLow[i - 2] &&   /* 1st + 2nd: lower high and higher low */
        (inHigh[i] < inHigh[i - 1] &&
          inLow[i] < inLow[i - 1] ||     /* (bull) 3rd: lower high and lower low */
         inHigh[i] > inHigh[i - 1] &&
          inLow[i] > inLow[i - 1]))      /* (bear) 3rd: higher high and higher low */
    {
      patternResult = ((100 * ((inHigh[i] < inHigh[i - 1]) ? 1 : -1)) | 0);
      savedHigh = inHigh[i - 1];
      savedLow = inLow[i - 1];
      cd = 4;
    } else if (cd > 0 &&
        (patternResult > 0 &&       /* search for confirmation if hikkake was no more than 3 bars ago */
          inClose[i] > savedHigh || /* close higher than the high of 2nd */
         patternResult < 0 &&
          inClose[i] < savedLow))   /* close lower than the low of 2nd */
    {
      cd = 0;
    }
    if (cd > 0) {
      cd -= 1;
    }
    i += 1;
  }
  i = startIdx;
  /* Proceed with the calculation for the requested range.
   * Must have:
   * - first and second candle: inside bar (2nd has lower high and higher low than 1st)
   * - third candle: lower high and lower low than 2nd (higher high and higher low than 2nd)
   * Confirmation could come in the next 3 days with:
   * - a day that closes higher than the high (lower than the low) of the 2nd candle
   */
  outIdx = 0;
  do {
    if (inHigh[i - 1] < inHigh[i - 2] &&
        inLow[i - 1] > inLow[i - 2] &&   /* 1st + 2nd: lower high and higher low */
        (inHigh[i] < inHigh[i - 1] &&
          inLow[i] < inLow[i - 1] ||     /* (bull) 3rd: lower high and lower low */
         inHigh[i] > inHigh[i - 1] &&
          inLow[i] > inLow[i - 1]))      /* (bear) 3rd: higher high and higher low */
    {
      patternResult = ((100 * ((inHigh[i] < inHigh[i - 1]) ? 1 : -1)) | 0);
      savedHigh = inHigh[i - 1];
      savedLow = inLow[i - 1];
      cd = 4;
      outInteger[outIdx++] = patternResult;
    } else if (cd > 0 &&
        (patternResult > 0 &&       /* search for confirmation if hikkake was no more than 3 bars ago */
          inClose[i] > savedHigh || /* close higher than the high of 2nd */
         patternResult < 0 &&
          inClose[i] < savedLow))   /* close lower than the low of 2nd */
    {
      outInteger[outIdx++] = patternResult + ((100 * ((patternResult > 0) ? 1 : -1)) | 0);
      cd = 0;
    } else {
      outInteger[outIdx++] = 0;
    }
    if (cd > 0) {
      cd -= 1;
    }
    i += 1;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function cdlhikkakePositional(
  startIdx: number,
  endIdx: number,
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CDLHIKKAKE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CDLHIKKAKE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CDLHIKKAKE', startIdx, endIdx);
  }
  const guardStart = clampedStart('CDLHIKKAKE', startIdx, cdlhikkakeLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('CDLHIKKAKE', 'prices.open', inOpen, guardInLen);
  }
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CDLHIKKAKE', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CDLHIKKAKE', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CDLHIKKAKE', 'prices.close', inClose, guardInLen);
  }
  if (!(outInteger instanceof Int32Array && outInteger.length >= guardOutLen && outInteger.length > 0 && Number.isInteger(outInteger.length))) {
    requireOutput('CDLHIKKAKE', 'outInteger', outInteger, guardOutLen, Int32Array);
  }
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDLHIKKAKE', 'outInteger', 'prices.open');
  }
  if (overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDLHIKKAKE', 'outInteger', 'prices.high');
  }
  if (overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDLHIKKAKE', 'outInteger', 'prices.low');
  }
  if (overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDLHIKKAKE', 'outInteger', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cdlhikkakeImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outInteger);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CDLHIKKAKE', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * A 3-bar pattern: an inside bar followed by a false breakout, optionally later
 * confirmed by a follow-through bar. Signals a bullish or bearish
 * reversal/continuation depending on the breakout direction. A false-breakout
 * setup: positive = bullish, negative = bearish; magnitude 200 flags the
 * confirming bar.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cdlhikkake](https://ta-lib.org/functions/cdlhikkake).
 *
 * **Notes**
 * - The name comes from the Japanese word for a deceptive move or "trap" —
 *   fitting, since the pattern exists to catch traders acting on a false breakout.
 *   Bulkowski's testing of the confirmed pattern found the trap itself barely
 *   beats a coin flip: the bullish variant continues as expected only 52% of the
 *   time and the bearish variant exactly 50% ("random"), both ranking in the
 *   bottom fifth (83rd-84th of 105) for post-breakout performance.
 *   ([thepatternsite.com](https://thepatternsite.com/HikkakeBull.html))
 * - A bar that is both a new setup and the confirmation of an earlier one reports
 *   the new setup; the earlier one ends unconfirmed.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link cdlhikkakeLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `open`: Open price of
 *   each bar. `high`: High price of each bar. `low`: Low price of each bar. `close`:
 *   Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CdlhikkakeOptions}.
 * @returns `begIdx` and the values; see {@link CdlhikkakeResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { cdlhikkake } from 'ta-lib';
 *
 * const open = new Float64Array(252); // your data, oldest first
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = cdlhikkake({ open, high, low, close });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0] + ', ..., ' + values[values.length - 1] + ']');
 * ```
 * @see [`cdlhikkakemod`](https://ta-lib.org/functions/cdlhikkakemod)
 * @see [`cdlharami`](https://ta-lib.org/functions/cdlharami)
 */
export function cdlhikkake(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CdlhikkakeOptions): CdlhikkakeResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('CDLHIKKAKE', 'prices', prices);
  }
  const o = cdlhikkakeOptionsOf('CDLHIKKAKE', options);
  if (o.endIdx === undefined) {
    if (prices.open == null || typeof prices.open !== 'object' || !(prices.open.length >= 1) || !Number.isInteger(prices.open.length)) {
      requireSeries('CDLHIKKAKE', 'prices.open', prices.open);
    }
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('CDLHIKKAKE', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('CDLHIKKAKE', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('CDLHIKKAKE', 'prices.close', prices.close);
    }
  }
  const core = coreOf('CDLHIKKAKE', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.open.length - 1 : o.endIdx;
  const inOpen = prices.open;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outIntegerArg = o.outInteger;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CDLHIKKAKE', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CDLHIKKAKE', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CDLHIKKAKE', startIdx, endIdx);
  }
  const guardStart = clampedStart('CDLHIKKAKE', startIdx, cdlhikkakeLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('CDLHIKKAKE', 'prices.open', inOpen, guardInLen);
  }
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CDLHIKKAKE', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CDLHIKKAKE', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CDLHIKKAKE', 'prices.close', inClose, guardInLen);
  }
  if (outIntegerArg !== undefined && !(outIntegerArg instanceof Int32Array && outIntegerArg.length >= guardOutLen && outIntegerArg.length > 0 && Number.isInteger(outIntegerArg.length))) {
    requireOutput('CDLHIKKAKE', 'outInteger', outIntegerArg, guardOutLen, Int32Array);
  }
  const outInteger = outIntegerArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outIntegerArg;
  const inOpenSlot = Array.isArray(inOpen) ? inputSlot(0, inOpen, endIdx + 1) : null;
  const inOpenF64 = inOpenSlot === null ? float64(inOpen) : inOpenSlot;
  if (inOpenSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inOpenSlot[i] = inOpen[i];
    }
  }
  const inHighSlot = Array.isArray(inHigh) ? inputSlot(1, inHigh, endIdx + 1) : null;
  const inHighF64 = inHighSlot === null ? float64(inHigh) : inHighSlot;
  if (inHighSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inHighSlot[i] = inHigh[i];
    }
  }
  const inLowSlot = Array.isArray(inLow) ? inputSlot(2, inLow, endIdx + 1) : null;
  const inLowF64 = inLowSlot === null ? float64(inLow) : inLowSlot;
  if (inLowSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inLowSlot[i] = inLow[i];
    }
  }
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(3, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  if (outIntegerArg !== undefined && inOpenF64 === inOpen && overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDLHIKKAKE', 'outInteger', 'prices.open');
  }
  if (outIntegerArg !== undefined && inHighF64 === inHigh && overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDLHIKKAKE', 'outInteger', 'prices.high');
  }
  if (outIntegerArg !== undefined && inLowF64 === inLow && overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDLHIKKAKE', 'outInteger', 'prices.low');
  }
  if (outIntegerArg !== undefined && inCloseF64 === inClose && overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDLHIKKAKE', 'outInteger', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cdlhikkakeImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outInteger);
  returnInput(0, inOpenSlot);
  returnInput(1, inHighSlot);
  returnInput(2, inLowSlot);
  returnInput(3, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CDLHIKKAKE', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outInteger.length ? outInteger : outInteger.subarray(0, count) };
}
