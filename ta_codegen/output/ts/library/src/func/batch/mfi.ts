// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  BT       BobTrader (TADoc.org forum user).
 *  MW       github @mw66
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  120802 MF    Template creation.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  062704 MF    Prevent divide by zero.
 *  121705 MF    Java port related changes.
 *  060907 MF,BT Fix #1727704. MFI logic bug when no price movement
 *  070726 MW,CC Fix #4. MFI has no unstable period; drop the unstable-period
 *               term (and the now-dead unstable-skip loop) so
 *               TA_SetUnstablePeriod is a no-op for it.
 *  071026 MF,CC Fix #107. Classify money-flow direction with a magnitude-scaled
 *               dead-zone (TA_IS_ZERO_SCALED), not an exact sign test, so an
 *               epsilon-flat typical price is "no movement", not a spurious move.
 *  082326 MF,CC Fix #244. Detect an empty window by counting bars, not by
 *               testing the money-flow sum against a literal 1.0; classify
 *               branchlessly; clamp the emitted ratio into [0,100].
 *  092526 MF,CC #442. Allocate the money-flow ring only when there is output.
 *  102326 MF,CC #554 rare reset.
 *  122426 MF,CC #760. An empty window answers the neutral 50, not 0.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, mfiLookbackPositional, mfiOptionsOf } from '../shared/mfi.ts';
import type { MfiOptions, MfiResult, mfiLookback } from '../shared/mfi.ts';

let mfi_mflow_positive_slot: Float64Array | null = null;
let mfi_mflow_negative_slot: Float64Array | null = null;

/** @internal */
export function mfiImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let posSumMF = 0;
  let negSumMF = 0;
  let prevValue = 0;
  let tempValue1 = 0;
  let tempValue2 = 0;
  let tempValue3 = 0;
  let moneyFlow = 0;
  let posFlow = 0;
  let negFlow = 0;
  let posClamped = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let i = 0;
  let today = 0;
  let nullRun = 0;
  let mflow_positive!: Float64Array;
  let mflow_negative!: Float64Array;
  let mflow_Idx = 0;
  let maxIdx_mflow = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Id, Type, Static Size */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackTotal = optInTimePeriod;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    mflow_positive = mfi_mflow_positive_slot ?? new Float64Array(256);
    mfi_mflow_positive_slot = null;
  } else {
    mflow_positive = new Float64Array(optInTimePeriod);
  }
  if (mflow_positive.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    mflow_negative = mfi_mflow_negative_slot ?? new Float64Array(256);
    mfi_mflow_negative_slot = null;
  } else {
    mflow_negative = new Float64Array(optInTimePeriod);
  }
  if (mflow_negative.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_mflow = optInTimePeriod - 1;
  mflow_Idx = 0;
  outIdx = 0;
  /* Index into the output. */
  /* Accumulate the positive and negative money flow
   * among the initial period.
   */
  today = startIdx - lookbackTotal;
  prevValue = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
  posSumMF = 0.0;
  negSumMF = 0.0;
  /* Consecutive bars that put nothing into the window, counted so that an
   * empty window can be recognized exactly (issue #244).  The running sums
   * cannot answer that question themselves: they are maintained by
   * add-then-subtract, so when the window empties they hold rounding
   * residue of arbitrary sign, not zero.
   */
  nullRun = 0;
  today += 1;
  for (i = optInTimePeriod; i > 0; i -= 1) {
    tempValue1 = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
    tempValue2 = tempValue1 - prevValue;
    /* Dead-zone scaled to the two typical prices being compared (issue #107).
     * Captured before prevValue/tempValue1 are repurposed below.
     */
    tempValue3 = Math.abs(tempValue1) + Math.abs(prevValue);
    prevValue = tempValue1;
    tempValue1 *= inVolume[today++];
    /* This bar's money flow, and its split into the positive and negative
     * sums.  Selects rather than a three-arm branch: the direction of a
     * price move is a coin flip, so that branch mispredicted on roughly
     * every other bar and dominated the cost of the function.  Adding the
     * unused side's 0.0 to a sum is an exact no-op, so this reproduces the
     * branching form bit for bit.
     */
    moneyFlow = (Math.abs(tempValue2) <= 0.00000000000001 * (tempValue3)) ? 0.0 : tempValue1;
    posFlow = (tempValue2 < 0.0) ? 0.0 : moneyFlow;
    negFlow = (tempValue2 < 0.0) ? moneyFlow : 0.0;
    mflow_positive[mflow_Idx] = posFlow;
    mflow_negative[mflow_Idx] = negFlow;
    posSumMF += posFlow;
    negSumMF += negFlow;
    /* A bar contributes nothing when the typical price did not move, or
     * when it moved but carried no volume.  Once a whole period of those
     * has gone by, every slot of the ring is 0.0, so the sums are known to
     * be exactly zero and the residue can be dropped.
     */
    nullRun = (moneyFlow === 0.0) ? nullRun + 1 : 0;
    if (nullRun >= optInTimePeriod) {
      nullRun = optInTimePeriod;
      posSumMF = 0.0;
      negSumMF = 0.0;
    }
    mflow_Idx++;
    if (mflow_Idx > maxIdx_mflow) {
      mflow_Idx = 0;
    }
  }
  /* The following two equations are equivalent:
   *    MFI = 100 - (100 / 1 + (posSumMF/negSumMF))
   *    MFI = 100 * (posSumMF/(posSumMF+negSumMF))
   * The second equation is used here for speed optimization.
   *
   * An empty window is recognized by the zero-flow count, not by the sums,
   * and answers the neutral 50.  Any other total <= 0 answers 0.  The test is
   * on the total itself, not on a fixed threshold: money flow is a price times
   * a volume, so any constant compared against it is a constant in some
   * arbitrary unit, and would zero a healthy index for any instrument
   * quoted small enough to fall under it (issue #244).
   *
   * Clamping the numerator into [0,total] keeps the result inside the
   * documented 0-100 range: the sums drift by a few ulp as the window
   * slides, and a sum whose true value is near zero can drift negative.
   */
  /* The first full window is complete: emit its output for startIdx here,
   * then slide the window over the remaining bars below.
   */
  tempValue1 = posSumMF + negSumMF;
  posClamped = (posSumMF < 0.0) ? 0.0 : ((posSumMF > tempValue1) ? tempValue1 : posSumMF);
  if (tempValue1 <= 0.0) {
    outReal[outIdx++] = (nullRun >= optInTimePeriod) ? 50.0 : 0.0;
  } else {
    outReal[outIdx++] = 100.0 * (posClamped / tempValue1);
  }
  /* Now continue processing the remaining bars. */
  while (today <= endIdx) {
    posSumMF -= mflow_positive[mflow_Idx];
    negSumMF -= mflow_negative[mflow_Idx];
    tempValue1 = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
    tempValue2 = tempValue1 - prevValue;
    /* Dead-zone scaled to the two typical prices being compared (issue #107).
     * Captured before prevValue/tempValue1 are repurposed below.
     */
    tempValue3 = Math.abs(tempValue1) + Math.abs(prevValue);
    prevValue = tempValue1;
    tempValue1 *= inVolume[today++];
    moneyFlow = (Math.abs(tempValue2) <= 0.00000000000001 * (tempValue3)) ? 0.0 : tempValue1;
    posFlow = (tempValue2 < 0.0) ? 0.0 : moneyFlow;
    negFlow = (tempValue2 < 0.0) ? moneyFlow : 0.0;
    mflow_positive[mflow_Idx] = posFlow;
    mflow_negative[mflow_Idx] = negFlow;
    posSumMF += posFlow;
    negSumMF += negFlow;
    nullRun = (moneyFlow === 0.0) ? nullRun + 1 : 0;
    if (nullRun >= optInTimePeriod) {
      nullRun = optInTimePeriod;
      posSumMF = 0.0;
      negSumMF = 0.0;
    }
    tempValue1 = posSumMF + negSumMF;
    posClamped = (posSumMF < 0.0) ? 0.0 : ((posSumMF > tempValue1) ? tempValue1 : posSumMF);
    if (tempValue1 <= 0.0) {
      outReal[outIdx++] = (nullRun >= optInTimePeriod) ? 50.0 : 0.0;
    } else {
      outReal[outIdx++] = 100.0 * (posClamped / tempValue1);
    }
    mflow_Idx++;
    if (mflow_Idx > maxIdx_mflow) {
      mflow_Idx = 0;
    }
  }
  if (mflow_positive.length === 256) {
    mfi_mflow_positive_slot = mflow_positive;
    mfi_mflow_negative_slot = mflow_negative;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function mfiPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MFI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MFI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MFI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MFI', startIdx, endIdx);
  }
  const guardLookback = mfiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MFI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('MFI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('MFI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('MFI', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('MFI', 'prices.volume', inVolume, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('MFI', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  let inVolumeBody = inVolumeF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('MFI', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('MFI', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('MFI', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  if (outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('MFI', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = mfiImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, inVolumeBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MFI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Money Flow Index: a volume-weighted momentum oscillator (0-100) comparing
 * positive vs negative money flow over a period. A volume-based analog of RSI. >80
 * overbought, \<20 oversold.
 *
 * Formula and more info at
 * [ta-lib.org/functions/mfi](https://ta-lib.org/functions/mfi).
 *
 * **Notes**
 * - **The prices are assumed positive or zero.** A negative typical price makes
 *   its bar's money flow negative, which can drive the window's total money flow
 *   to zero or below; the index is then written as 0, and no error is returned.
 * - When the typical price is unchanged from the prior bar, that bar's money flow
 *   is counted as neither positive nor negative.
 * - When no bar of the window contributed any money flow (every typical price
 *   unchanged, or no volume traded), the index is 0/0: the output is the neutral 50.
 *   Up to 0.8.4 it was 0, which was wrongly read as oversold. The result does not
 *   otherwise depend on the size of the money flow: scaling every volume, or
 *   quoting the instrument in a different unit, leaves the index unchanged.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link mfiLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 *   `volume`: Volume of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MfiOptions}.
 * @returns `begIdx` and the values; see {@link MfiResult}. Each output is a view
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
 * import { mfi } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = mfi({ high, low, close, volume }, {
 *   timePeriod: 14,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`rsi`](https://ta-lib.org/functions/rsi)
 * @see [`ad`](https://ta-lib.org/functions/ad)
 * @see [`adosc`](https://ta-lib.org/functions/adosc)
 */
export function mfi(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: MfiOptions): MfiResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('MFI', 'prices', prices);
  }
  const o = mfiOptionsOf('MFI', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('MFI', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('MFI', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('MFI', 'prices.close', prices.close);
    }
    if (prices.volume == null || typeof prices.volume !== 'object' || !(prices.volume.length >= 1) || !Number.isInteger(prices.volume.length)) {
      requireSeries('MFI', 'prices.volume', prices.volume);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MFI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const inVolume = prices.volume;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MFI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MFI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MFI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MFI', startIdx, endIdx);
  }
  const guardLookback = mfiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MFI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('MFI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('MFI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('MFI', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('MFI', 'prices.volume', inVolume, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('MFI', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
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
  const inVolumeSlot = Array.isArray(inVolume) ? inputSlot(3, inVolume, endIdx + 1) : null;
  const inVolumeF64 = inVolumeSlot === null ? float64(inVolume) : inVolumeSlot;
  if (inVolumeSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inVolumeSlot[i] = inVolume[i];
    }
  }
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  let inVolumeBody = inVolumeF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('MFI', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('MFI', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('MFI', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  if (outRealArg !== undefined && inVolumeF64 === inVolume && outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('MFI', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = mfiImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, inVolumeBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  returnInput(3, inVolumeSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MFI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
