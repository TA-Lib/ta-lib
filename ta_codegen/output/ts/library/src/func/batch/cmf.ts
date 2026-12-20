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
 *  072126 MF,CC  First version (issue #134).
 *  092526 MF,CC  #446 exact zero sums on a dead volume window.
 *  092626 MF,CC  #446 branch-free zero run.
 *  102326 MF,CC  #554 rare reset, zero run as a mask.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, cmfLookbackPositional, cmfOptionsOf } from '../shared/cmf.ts';
import type { CmfOptions, CmfResult, cmfLookback } from '../shared/cmf.ts';

let cmf_mfv_flow_slot: Float64Array | null = null;
let cmf_mfv_volume_slot: Float64Array | null = null;

/** @internal */
export function cmfImpl(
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
  let sumMFV = 0;
  let sumVol = 0;
  let high = 0;
  let low = 0;
  let close = 0;
  let tmp = 0;
  let mfv = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let i = 0;
  let today = 0;
  let nullRun = 0;
  let liveVol = 0;
  let mfv_flow!: Float64Array;
  let mfv_volume!: Float64Array;
  let mfv_Idx = 0;
  let maxIdx_mfv = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Both the per-bar money flow volume and the volume that produced it are
   * carried in the circular buffer. Keeping the volume here rather than
   * re-reading inVolume[] at the trailing index is what makes outReal safe to
   * alias any input: once a bar has been consumed it is never read again.
   */
  /* Id, Type, Static Size */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = optInTimePeriod - 1;
  /* Move up the start index if there is not
   * enough initial data.
   */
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
  if (optInTimePeriod <= 50) {
    mfv_flow = cmf_mfv_flow_slot ?? new Float64Array(50);
    cmf_mfv_flow_slot = null;
  } else {
    mfv_flow = new Float64Array(optInTimePeriod);
  }
  if (mfv_flow.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 50) {
    mfv_volume = cmf_mfv_volume_slot ?? new Float64Array(50);
    cmf_mfv_volume_slot = null;
  } else {
    mfv_volume = new Float64Array(optInTimePeriod);
  }
  if (mfv_volume.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_mfv = optInTimePeriod - 1;
  mfv_Idx = 0;
  outIdx = 0;
  /* Accumulate the money flow volume and the volume over the first
   * complete window, filling the circular buffer as we go.
   *
   * The per-bar multiplier is written exactly as in ta_AD.c so that the
   * Chaikin money flow volume has one definition in the library.
   */
  today = startIdx - lookbackTotal;
  sumMFV = 0.0;
  sumVol = 0.0;
  /* Consecutive zero-volume bars. Once they fill a window both sums are
   * exactly zero, where add-then-subtract would leave the rounding residue of
   * the bars that departed, of either sign. The run advances through a mask:
   * as a select or a product gcc compiles it to a branch that mispredicts on
   * scattered zero volumes. The test is fabs(v) <= 0.0 rather than == 0.0:
   * the same result, NaN included, from one flag instead of two.
   */
  nullRun = 0;
  for (i = optInTimePeriod; i > 0; i -= 1) {
    high = inHigh[today];
    low = inLow[today];
    close = inClose[today];
    tmp = high - low;
    if (tmp > 0.0) {
      mfv = (close - low - (high - close)) / tmp * inVolume[today];
    } else {
      mfv = 0.0;
    }
    mfv_flow[mfv_Idx] = mfv;
    mfv_volume[mfv_Idx] = inVolume[today];
    sumMFV += mfv;
    sumVol += inVolume[today];
    liveVol = +(!(Math.abs(inVolume[today]) <= 0.0));
    nullRun = (nullRun + 1) & (liveVol - 1);
    today += 1;
    mfv_Idx++;
    if (mfv_Idx > maxIdx_mfv) {
      mfv_Idx = 0;
    }
  }
  /* The first full window is complete: emit its output for startIdx here,
   * then slide the window over the remaining bars below.
   *
   * A window whose volume is entirely zero has no money flow to distribute;
   * report 0.0 rather than propagating a division by zero (issue #112).
   */
  if (sumVol > 0.0) {
    outReal[outIdx++] = sumMFV / sumVol;
  } else {
    outReal[outIdx++] = 0.0;
  }
  /* Now continue processing the remaining bars. */
  while (today <= endIdx) {
    sumMFV -= mfv_flow[mfv_Idx];
    sumVol -= mfv_volume[mfv_Idx];
    high = inHigh[today];
    low = inLow[today];
    close = inClose[today];
    tmp = high - low;
    if (tmp > 0.0) {
      mfv = (close - low - (high - close)) / tmp * inVolume[today];
    } else {
      mfv = 0.0;
    }
    mfv_flow[mfv_Idx] = mfv;
    mfv_volume[mfv_Idx] = inVolume[today];
    sumMFV += mfv;
    sumVol += inVolume[today];
    liveVol = +(!(Math.abs(inVolume[today]) <= 0.0));
    nullRun = (nullRun + 1) & (liveVol - 1);
    today += 1;
    if (nullRun >= optInTimePeriod) {
      nullRun = optInTimePeriod;
      sumMFV = 0.0;
      sumVol = 0.0;
      outReal[outIdx++] = 0.0;
    } else if (sumVol > 0.0) {
      outReal[outIdx++] = sumMFV / sumVol;
    } else {
      outReal[outIdx++] = 0.0;
    }
    mfv_Idx++;
    if (mfv_Idx > maxIdx_mfv) {
      mfv_Idx = 0;
    }
  }
  if (mfv_flow.length === 50) {
    cmf_mfv_flow_slot = mfv_flow;
    cmf_mfv_volume_slot = mfv_volume;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function cmfPositional(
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
    startIdx = requireInt32('CMF', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CMF', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CMF', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CMF', startIdx, endIdx);
  }
  const guardLookback = cmfLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CMF', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CMF', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CMF', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CMF', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('CMF', 'prices.volume', inVolume, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('CMF', 'outReal', outReal, guardOutLen, Float64Array);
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
      throw sharedMemory('CMF', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('CMF', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('CMF', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  if (outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('CMF', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cmfImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, inVolumeBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CMF', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Chaikin Money Flow: over a trailing window of `timePeriod` bars, the sum of each
 * bar's money flow volume divided by the sum of its volume. The result is a ratio
 * in `[-1, +1]`. A bar's money flow volume is its volume scaled by where the close
 * sat inside the bar's range: a close at the high contributes the full volume, a
 * close at the low contributes minus the full volume, and a close at the midpoint
 * contributes nothing. Summing that over a window and dividing by the window's
 * volume answers "over these N bars, what share of the traded volume closed near
 * the top of its range?" Above zero is accumulation, below zero is distribution,
 * and the distance from zero measures conviction. Because the divisor is the
 * window's own volume, the output is comparable across instruments and across time
 * in a way a raw accumulation total is not. Created by Marc Chaikin, who also
 * authored the [`AD`](https://ta-lib.org/functions/ad) line this shares its
 * per-bar multiplier with. CMF is that same multiplier summed over a fixed window
 * and normalised, where AD accumulates it from the start of the series without
 * bound.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cmf](https://ta-lib.org/functions/cmf).
 *
 * **Notes**
 * - The output is the raw ratio in `[-1, +1]`, matching every published
 *   definition. Some retail platforms display it multiplied by 100; that is a
 *   presentation choice, not a different indicator.
 * - Each bar's close is expected to lie within its own `[low, high]`, and its
 *   volume to be finite and non-negative. A close outside its bar makes the
 *   multiplier exceed ±1 and is passed through unclamped, exactly as
 *   [`AD`](https://ta-lib.org/functions/ad) does.
 * - A bar whose high equals its low has no range for the close to sit inside, so
 *   it contributes exactly zero money flow volume rather than dividing by zero.
 *   Its volume still counts toward the divisor.
 * - A window whose volume is entirely zero has no money flow to distribute and
 *   reports 0.0. Published references are silent here and other implementations
 *   divide by zero; TA-Lib does not return NaN from a successful call.
 * - Bars where the low exceeds the high are malformed rather than degenerate, and
 *   also contribute zero.
 * - The default period of 20 follows the original write-up, which describes 20 or
 *   21 bars.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link cmfLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 *   `volume`: Volume of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CmfOptions}.
 * @returns `begIdx` and the values; see {@link CmfResult}. Each output is a view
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
 * import { cmf } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = cmf({ high, low, close, volume }, {
 *   timePeriod: 20,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ad`](https://ta-lib.org/functions/ad)
 * @see [`adosc`](https://ta-lib.org/functions/adosc)
 * @see [`mfi`](https://ta-lib.org/functions/mfi)
 * @see [`obv`](https://ta-lib.org/functions/obv)
 */
export function cmf(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: CmfOptions): CmfResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('CMF', 'prices', prices);
  }
  const o = cmfOptionsOf('CMF', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('CMF', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('CMF', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('CMF', 'prices.close', prices.close);
    }
    if (prices.volume == null || typeof prices.volume !== 'object' || !(prices.volume.length >= 1) || !Number.isInteger(prices.volume.length)) {
      requireSeries('CMF', 'prices.volume', prices.volume);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CMF', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const inVolume = prices.volume;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CMF', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CMF', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CMF', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CMF', startIdx, endIdx);
  }
  const guardLookback = cmfLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CMF', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CMF', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CMF', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CMF', 'prices.close', inClose, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('CMF', 'prices.volume', inVolume, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('CMF', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('CMF', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('CMF', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('CMF', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  if (outRealArg !== undefined && inVolumeF64 === inVolume && outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('CMF', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cmfImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, inVolumeBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  returnInput(3, inVolumeSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CMF', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
