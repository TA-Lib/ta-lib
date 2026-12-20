// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  KL       Kevin Lin (@kevinlincg)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  100826 KL,CC  Creation (#487).
 *  101126 MF,CC  The extension step is a select; the pivot index is derived (#546).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, zigzagLookbackPositional, zigzagOptionsOf } from '../shared/zigzag.ts';
import type { ZigzagOptions, ZigzagResult, zigzagLookback } from '../shared/zigzag.ts';

/** @internal */
export function zigzagImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInSensitivity: number,
  optInMinTrendLength: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outZigZag: Float64Array,
  outTrend: Int32Array,
  outPivotIdx: Int32Array,
): RetCode {
  let lookbackTotal = 0;
  let today = 0;
  let outIdx = 0;
  let trend = 0;
  let barsSincePivot = 0;
  let barIdx = 0;
  let isExt = 0;
  let s = 0;
  let up = 0;
  let dn = 0;
  let pivot = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInSensitivity === Core.REAL_DEFAULT) {
    optInSensitivity = 5.0;
  } else if ((optInSensitivity = +optInSensitivity, !(optInSensitivity >= 0e0 && optInSensitivity <= 1e2))) {
    return RetCode.BAD_PARAM;
  }
  if (optInMinTrendLength === Core.INTEGER_DEFAULT) {
    optInMinTrendLength = 1;
  } else if (optInMinTrendLength < 1 || optInMinTrendLength > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outTrend === outPivotIdx)) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Percent in, fraction inside. Each factor is rounded once, here, rather
   * than rebuilt per bar: the threshold is `pivot * up` in binary64, which is
   * the expression order the oracle uses.
   */
  s = optInSensitivity / 100.0;
  up = 1.0 + s;
  dn = 1.0 - s;
  /* The seed: a down leg whose extreme is the low of the bar
   * optInMinTrendLength before the first output. Because the gate counts the
   * seed bar like every other pivot, the first reversal can fire exactly at
   * the first output bar, not one later.
   */
  today = startIdx - lookbackTotal;
  trend = -1;
  pivot = inLow[today];
  barIdx = today;
  barsSincePivot = 0;
  today = today + 1;
  outIdx = 0;
  while (today <= endIdx) {
    /* The pivot's bar is barIdx - barsSincePivot. Both are carried: a stream
     * has no cursor to read a bar number from.
     */
    barsSincePivot = barsSincePivot + 1;
    barIdx = barIdx + 1;
    /* Reversal is tested BEFORE extension. On an outside bar that both makes
     * a new extreme and clears the threshold, the leg reverses and the old
     * pivot stays where it was; testing extension first would move the pivot
     * and lose the reversal, which is a whole leg of difference rather than a
     * rounding.
     */
    if (trend === -1) {
      if (inHigh[today] >= pivot * up && barsSincePivot >= optInMinTrendLength) {
        trend = 1;
        pivot = inHigh[today];
        barsSincePivot = 0;
      } else {
        /* Ties extend: at an equal price the pivot moves to the later bar,
         * which only outPivotIdx shows.
         *
         * A select, not a branch: on moving prices the extension is taken
         * on a share of the bars no predictor follows.
         */
        isExt = +(inLow[today] <= pivot);
        pivot = (pivot < inLow[today]) ? pivot : inLow[today];
        barsSincePivot = barsSincePivot - ((isExt * barsSincePivot) | 0);
      }
    } else if (inLow[today] <= pivot * dn && barsSincePivot >= optInMinTrendLength) {
      trend = -1;
      pivot = inLow[today];
      barsSincePivot = 0;
    } else {
      isExt = +(inHigh[today] >= pivot);
      pivot = (pivot > inHigh[today]) ? pivot : inHigh[today];
      barsSincePivot = barsSincePivot - ((isExt * barsSincePivot) | 0);
    }
    if (today >= startIdx) {
      outZigZag[outIdx] = pivot;
      outTrend[outIdx] = trend;
      outPivotIdx[outIdx] = barIdx - barsSincePivot;
      outIdx = outIdx + 1;
    }
    today = today + 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function zigzagPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInSensitivity: number,
  optInMinTrendLength: number,
  outZigZag: Float64Array,
  outTrend: Int32Array,
  outPivotIdx: Int32Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ZIGZAG', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ZIGZAG', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInSensitivity !== 'number') {
    optInSensitivity = requireReal('ZIGZAG', 'sensitivity', optInSensitivity);
  }
  if (typeof optInMinTrendLength !== 'number' || (optInMinTrendLength | 0) !== optInMinTrendLength) {
    optInMinTrendLength = requireInt32('ZIGZAG', 'minTrendLength', optInMinTrendLength);
  }
  if (optInMinTrendLength === 0) {
    optInMinTrendLength = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ZIGZAG', startIdx, endIdx);
  }
  const guardLookback = zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core);
  if (guardLookback < 0) {
    throw rejectedParams('ZIGZAG', PARAM_RANGES, optInSensitivity, optInMinTrendLength);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ZIGZAG', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ZIGZAG', 'prices.low', inLow, guardInLen);
  }
  if (!(outZigZag instanceof Float64Array && outZigZag.length >= guardOutLen && outZigZag.length > 0 && Number.isInteger(outZigZag.length))) {
    requireOutput('ZIGZAG', 'outZigZag', outZigZag, guardOutLen, Float64Array);
  }
  if (!(outTrend instanceof Int32Array && outTrend.length >= guardOutLen && outTrend.length > 0 && Number.isInteger(outTrend.length))) {
    requireOutput('ZIGZAG', 'outTrend', outTrend, guardOutLen, Int32Array);
  }
  if (!(outPivotIdx instanceof Int32Array && outPivotIdx.length >= guardOutLen && outPivotIdx.length > 0 && Number.isInteger(outPivotIdx.length))) {
    requireOutput('ZIGZAG', 'outPivotIdx', outPivotIdx, guardOutLen, Int32Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outZigZag !== inHighF64 && overlaps(outZigZag, inHighF64)) {
    if (overlapsPartly(outZigZag, inHighF64)) {
      throw sharedMemory('ZIGZAG', 'outZigZag', 'prices.high');
    }
    inHighBody = outZigZag;
  }
  if (outZigZag !== inLowF64 && overlaps(outZigZag, inLowF64)) {
    if (overlapsPartly(outZigZag, inLowF64)) {
      throw sharedMemory('ZIGZAG', 'outZigZag', 'prices.low');
    }
    inLowBody = outZigZag;
  }
  if (overlaps(outTrend, inHighF64)) {
    throw sharedMemory('ZIGZAG', 'outTrend', 'prices.high');
  }
  if (overlaps(outTrend, inLowF64)) {
    throw sharedMemory('ZIGZAG', 'outTrend', 'prices.low');
  }
  if (overlaps(outPivotIdx, inHighF64)) {
    throw sharedMemory('ZIGZAG', 'outPivotIdx', 'prices.high');
  }
  if (overlaps(outPivotIdx, inLowF64)) {
    throw sharedMemory('ZIGZAG', 'outPivotIdx', 'prices.low');
  }
  if (overlaps(outZigZag, outTrend)) {
    throw sharedMemory('ZIGZAG', 'outZigZag', 'outTrend');
  }
  if (overlaps(outZigZag, outPivotIdx)) {
    throw sharedMemory('ZIGZAG', 'outZigZag', 'outPivotIdx');
  }
  if (overlaps(outTrend, outPivotIdx)) {
    throw sharedMemory('ZIGZAG', 'outTrend', 'outPivotIdx');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = zigzagImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInSensitivity, optInMinTrendLength, outBegIdx, outNBElement, outZigZag, outTrend, outPivotIdx);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ZIGZAG', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * The percent-filter swing line. A leg runs from the last confirmed pivot to the
 * most extreme price since it, and it reverses only when price moves at least
 * `sensitivity` percent away from that extreme and at least `minTrendLength` bars
 * have passed since the pivot's own bar. Achelis describes the chart form and
 * warns that *"the last 'leg' displayed in a Zig Zag chart can change"*. This
 * function does not emit the chart line, which is drawn with hindsight. It emits
 * the causal state the line is drawn from, one row per bar and final once emitted:
 * the price of the swing extreme currently being tracked, the absolute bar index
 * of that extreme, and whether the current leg is up or down. The chart is rebuilt
 * exactly from the outputs and the seed. A pivot is confirmed at bar `i > begIdx`
 * whenever `outTrend[i]` differs from `outTrend[i-1]`, and that pivot is
 * `(outPivotIdx[i-1], outZigZag[i-1])`. When `outTrend[begIdx]` is +1 a reversal
 * fired on the first output bar, and the pivot it confirmed is the seed,
 * `(begIdx - minTrendLength, low[begIdx - minTrendLength])`, which no output row
 * carries. The last, still-open pivot is `(outPivotIdx[last], outZigZag[last])` —
 * the leg Achelis warns about.
 *
 * Formula and more info at
 * [ta-lib.org/functions/zigzag](https://ta-lib.org/functions/zigzag).
 *
 * **Notes**
 * - **Reversal is tested before extension.** On an outside bar that both makes a
 *   new extreme and clears the threshold, the leg reverses and the old pivot stays
 *   where it was. The other order moves the pivot to the new extreme and defers
 *   the reversal to the next bar, against a threshold that has just moved further
 *   away: on the 252-bar regtest corpus at 5 percent that costs one bar (R TTR,
 *   which takes that order, places the swing low at 148 where this places it at
 *   147), but a range narrower than the sensitivity after the outside bar keeps it
 *   from ever firing, and the leg is then lost rather than delayed.
 * - **Ties extend.** The comparisons are `<=` and `>=`, so at an equal price the
 *   pivot moves to the later bar: `outZigZag` does not change and `outPivotIdx`
 *   does. That movement is the only thing the index output carries and the price
 *   output cannot.
 * - **The gate counts from the pivot's own bar, the seed included.** No reversal
 *   can fire before the first output bar; the first one can fire exactly there.
 * - **The seed is a low.** The first reversal is therefore always upward. A down
 *   reversal compares a bar's low with the tracked high, so a rising series stays
 *   on its up leg only while no low falls `sensitivity` percent under that high on
 *   a bar the gate allows.
 * - **The input must be positive.** The threshold is a percent of the pivot: at a
 *   pivot of 0 it sits on the pivot and below 0 on the wrong side of it, so the
 *   leg reverses on nearly every bar the gate allows. The output is undefined for
 *   such input and no error is returned. A series that crosses zero, such as an
 *   oscillator or a spread, needs an absolute reversal amount, which this function
 *   does not have.
 * - The lookback is `minTrendLength` and does not depend on the sensitivity: the
 *   threshold decides whether a reversal fires, never how early it may.
 * - `sensitivity` is a percent, as Achelis, StockCharts, TTR, Skender and
 *   TradingView take it. 0 and 100 are degenerate but defined: at 0 a reversal
 *   fires on almost every bar the gate allows, and at 100 no downward reversal
 *   fires on positive prices.
 * - The value at a bar depends on where the caller started, through the seed; the
 *   function is `path_dependent` for that reason, as SAR and SUPERTREND are.
 *
 * `outZigZag[k]` is the value at input bar `begIdx + k`; every output is exactly
 * as long as the number of values written, and nothing is padded. A range that
 * ends before {@link zigzagLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link ZigzagOptions}.
 * @returns `begIdx` and the values; see {@link ZigzagResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type, two buffers sharing memory or a buffer sharing memory with a
 *   `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { zigzag } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outZigZag,
 *   outTrend,
 *   outPivotIdx,
 * } = zigzag({ high, low }, { sensitivity: 5, minTrendLength: 1 });
 * console.log(outZigZag.length + ' values from bar ' + begIdx + ':');
 * console.log('outZigZag = [' + outZigZag[0]?.toFixed(4) + ', ..., ' + outZigZag[outZigZag.length - 1]?.toFixed(4) + ']');
 * console.log('outTrend = [' + outTrend[0] + ', ..., ' + outTrend[outTrend.length - 1] + ']');
 * console.log('outPivotIdx = [' + outPivotIdx[0] + ', ..., ' + outPivotIdx[outPivotIdx.length - 1] + ']');
 * ```
 * @see [`sar`](https://ta-lib.org/functions/sar)
 * @see [`supertrend`](https://ta-lib.org/functions/supertrend)
 * @see [`minmaxindex`](https://ta-lib.org/functions/minmaxindex)
 * @see [`midprice`](https://ta-lib.org/functions/midprice)
 */
export function zigzag(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: ZigzagOptions): ZigzagResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('ZIGZAG', 'prices', prices);
  }
  const o = zigzagOptionsOf('ZIGZAG', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('ZIGZAG', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('ZIGZAG', 'prices.low', prices.low);
    }
  }
  let optInSensitivity = orDefault(o.sensitivity, Core.REAL_DEFAULT);
  let optInMinTrendLength = orDefault(o.minTrendLength, Core.INTEGER_DEFAULT);
  const core = coreOf('ZIGZAG', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outZigZagArg = o.outZigZag;
  const outTrendArg = o.outTrend;
  const outPivotIdxArg = o.outPivotIdx;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ZIGZAG', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ZIGZAG', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInSensitivity !== 'number') {
    optInSensitivity = requireReal('ZIGZAG', 'sensitivity', optInSensitivity);
  }
  if (typeof optInMinTrendLength !== 'number' || (optInMinTrendLength | 0) !== optInMinTrendLength) {
    optInMinTrendLength = requireInt32('ZIGZAG', 'minTrendLength', optInMinTrendLength);
  }
  if (optInMinTrendLength === 0) {
    optInMinTrendLength = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ZIGZAG', startIdx, endIdx);
  }
  const guardLookback = zigzagLookbackPositional(optInSensitivity, optInMinTrendLength, core);
  if (guardLookback < 0) {
    throw rejectedParams('ZIGZAG', PARAM_RANGES, optInSensitivity, optInMinTrendLength);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ZIGZAG', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ZIGZAG', 'prices.low', inLow, guardInLen);
  }
  if (outZigZagArg !== undefined && !(outZigZagArg instanceof Float64Array && outZigZagArg.length >= guardOutLen && outZigZagArg.length > 0 && Number.isInteger(outZigZagArg.length))) {
    requireOutput('ZIGZAG', 'outZigZag', outZigZagArg, guardOutLen, Float64Array);
  }
  if (outTrendArg !== undefined && !(outTrendArg instanceof Int32Array && outTrendArg.length >= guardOutLen && outTrendArg.length > 0 && Number.isInteger(outTrendArg.length))) {
    requireOutput('ZIGZAG', 'outTrend', outTrendArg, guardOutLen, Int32Array);
  }
  if (outPivotIdxArg !== undefined && !(outPivotIdxArg instanceof Int32Array && outPivotIdxArg.length >= guardOutLen && outPivotIdxArg.length > 0 && Number.isInteger(outPivotIdxArg.length))) {
    requireOutput('ZIGZAG', 'outPivotIdx', outPivotIdxArg, guardOutLen, Int32Array);
  }
  const outZigZag = outZigZagArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outZigZagArg;
  const outTrend = outTrendArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outTrendArg;
  const outPivotIdx = outPivotIdxArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outPivotIdxArg;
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
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outZigZagArg !== undefined && inHighF64 === inHigh && outZigZag !== inHighF64 && overlaps(outZigZag, inHighF64)) {
    if (overlapsPartly(outZigZag, inHighF64)) {
      throw sharedMemory('ZIGZAG', 'outZigZag', 'prices.high');
    }
    inHighBody = outZigZag;
  }
  if (outZigZagArg !== undefined && inLowF64 === inLow && outZigZag !== inLowF64 && overlaps(outZigZag, inLowF64)) {
    if (overlapsPartly(outZigZag, inLowF64)) {
      throw sharedMemory('ZIGZAG', 'outZigZag', 'prices.low');
    }
    inLowBody = outZigZag;
  }
  if (outTrendArg !== undefined && inHighF64 === inHigh && overlaps(outTrend, inHighF64)) {
    throw sharedMemory('ZIGZAG', 'outTrend', 'prices.high');
  }
  if (outTrendArg !== undefined && inLowF64 === inLow && overlaps(outTrend, inLowF64)) {
    throw sharedMemory('ZIGZAG', 'outTrend', 'prices.low');
  }
  if (outPivotIdxArg !== undefined && inHighF64 === inHigh && overlaps(outPivotIdx, inHighF64)) {
    throw sharedMemory('ZIGZAG', 'outPivotIdx', 'prices.high');
  }
  if (outPivotIdxArg !== undefined && inLowF64 === inLow && overlaps(outPivotIdx, inLowF64)) {
    throw sharedMemory('ZIGZAG', 'outPivotIdx', 'prices.low');
  }
  if (outZigZagArg !== undefined && outTrendArg !== undefined && overlaps(outZigZag, outTrend)) {
    throw sharedMemory('ZIGZAG', 'outZigZag', 'outTrend');
  }
  if (outZigZagArg !== undefined && outPivotIdxArg !== undefined && overlaps(outZigZag, outPivotIdx)) {
    throw sharedMemory('ZIGZAG', 'outZigZag', 'outPivotIdx');
  }
  if (outTrendArg !== undefined && outPivotIdxArg !== undefined && overlaps(outTrend, outPivotIdx)) {
    throw sharedMemory('ZIGZAG', 'outTrend', 'outPivotIdx');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = zigzagImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInSensitivity, optInMinTrendLength, outBegIdx, outNBElement, outZigZag, outTrend, outPivotIdx);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ZIGZAG', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outZigZag: count === outZigZag.length ? outZigZag : outZigZag.subarray(0, count), outTrend: count === outTrend.length ? outTrend : outTrend.subarray(0, count), outPivotIdx: count === outPivotIdx.length ? outPivotIdx : outPivotIdx.subarray(0, count) };
}
