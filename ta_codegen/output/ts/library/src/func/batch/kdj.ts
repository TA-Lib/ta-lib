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
 *  090426 MF,CC  First version (issue #365).
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { stochPositional } from '../batch/stoch.ts';
import { PARAM_RANGES, kdjLookbackPositional, kdjOptionsOf } from '../shared/kdj.ts';
import type { KdjOptions, KdjResult, kdjLookback } from '../shared/kdj.ts';

/** @internal */
export function kdjImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInFastK_Period: number,
  optInSlowK_Period: number,
  optInSlowK_MAType: number,
  optInSlowD_Period: number,
  optInSlowD_MAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outK: Float64Array,
  outD: Float64Array,
  outJ: Float64Array,
): RetCode {
  let retCode: RetCode = RetCode.SUCCESS;
  let i = 0;
  let lookbackTotal = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastK_Period === Core.INTEGER_DEFAULT) {
    optInFastK_Period = 9;
  } else if (optInFastK_Period < 1 || optInFastK_Period > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowK_Period === Core.INTEGER_DEFAULT) {
    optInSlowK_Period = 3;
  } else if (optInSlowK_Period < 1 || optInSlowK_Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowK_MAType === Core.INTEGER_DEFAULT || optInSlowK_MAType === MAType.DEFAULT) {
    optInSlowK_MAType = MAType.RMA;
  } else if (optInSlowK_MAType < MATypes.Min || optInSlowK_MAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowD_Period === Core.INTEGER_DEFAULT) {
    optInSlowD_Period = 3;
  } else if (optInSlowD_Period < 1 || optInSlowD_Period > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowD_MAType === Core.INTEGER_DEFAULT || optInSlowD_MAType === MAType.DEFAULT) {
    optInSlowD_MAType = MAType.RMA;
  } else if (optInSlowD_MAType < MATypes.Min || optInSlowD_MAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if ((outK === outD) || (outK === outJ) || (outD === outJ)) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = kdjLookbackPositional(optInFastK_Period, optInSlowK_Period, (optInSlowK_MAType as MAType), optInSlowD_Period, (optInSlowD_MAType as MAType), core);
  /* Nothing to produce: the range ends before the lookback. Answering here
   * keeps the sub-call out of the phantom-I/O sweep's zero-length range, where
   * its own argument check would reject before any array is touched.
   */
  if (lookbackTotal > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  const _xr0 = stochPositional(startIdx, endIdx, inHigh, inLow, inClose, optInFastK_Period, optInSlowK_Period, (optInSlowK_MAType as MAType), optInSlowD_Period, (optInSlowD_MAType as MAType), outK, outD, core);
  outBegIdx.value = _xr0.begIdx;
  outNBElement.value = _xr0.count;
  retCode = RetCode.SUCCESS;
  if (outNBElement.value === 0) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return retCode;
  }
  /* Keep this one Sub expression: spelling it as an Add of a negated term
   * would arm the multiply-add fusion and move the last bits of J.
   */
  for (i = 0; i < outNBElement.value; i += 1) {
    outJ[i] = 3.0 * outK[i] - 2.0 * outD[i];
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function kdjPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInFastK_Period: number,
  optInSlowK_Period: number,
  optInSlowK_MAType: MAType | typeof Core.INTEGER_DEFAULT,
  optInSlowD_Period: number,
  optInSlowD_MAType: MAType | typeof Core.INTEGER_DEFAULT,
  outK: Float64Array,
  outD: Float64Array,
  outJ: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KDJ', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KDJ', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('KDJ', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInSlowK_Period !== 'number' || (optInSlowK_Period | 0) !== optInSlowK_Period) {
    optInSlowK_Period = requireInt32('KDJ', 'slowKPeriod', optInSlowK_Period);
  }
  if (optInSlowK_Period === 0) {
    optInSlowK_Period = 0;
  }
  if (typeof optInSlowK_MAType !== 'number' || (optInSlowK_MAType | 0) !== optInSlowK_MAType) {
    optInSlowK_MAType = requireInt32('KDJ', 'slowKMaType', optInSlowK_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowK_MAType === 0) {
    optInSlowK_MAType = 0;
  }
  if (typeof optInSlowD_Period !== 'number' || (optInSlowD_Period | 0) !== optInSlowD_Period) {
    optInSlowD_Period = requireInt32('KDJ', 'slowDPeriod', optInSlowD_Period);
  }
  if (optInSlowD_Period === 0) {
    optInSlowD_Period = 0;
  }
  if (typeof optInSlowD_MAType !== 'number' || (optInSlowD_MAType | 0) !== optInSlowD_MAType) {
    optInSlowD_MAType = requireInt32('KDJ', 'slowDMaType', optInSlowD_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowD_MAType === 0) {
    optInSlowD_MAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KDJ', startIdx, endIdx);
  }
  const guardLookback = kdjLookbackPositional(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('KDJ', PARAM_RANGES, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('KDJ', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('KDJ', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('KDJ', 'prices.close', inClose, guardInLen);
  }
  if (!(outK instanceof Float64Array && outK.length >= guardOutLen && outK.length > 0 && Number.isInteger(outK.length))) {
    requireOutput('KDJ', 'outK', outK, guardOutLen, Float64Array);
  }
  if (!(outD instanceof Float64Array && outD.length >= guardOutLen && outD.length > 0 && Number.isInteger(outD.length))) {
    requireOutput('KDJ', 'outD', outD, guardOutLen, Float64Array);
  }
  if (!(outJ instanceof Float64Array && outJ.length >= guardOutLen && outJ.length > 0 && Number.isInteger(outJ.length))) {
    requireOutput('KDJ', 'outJ', outJ, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outK !== inHighF64 && overlaps(outK, inHighF64)) {
    if (overlapsPartly(outK, inHighF64)) {
      throw sharedMemory('KDJ', 'outK', 'prices.high');
    }
    inHighBody = outK;
  }
  if (outK !== inLowF64 && overlaps(outK, inLowF64)) {
    if (overlapsPartly(outK, inLowF64)) {
      throw sharedMemory('KDJ', 'outK', 'prices.low');
    }
    inLowBody = outK;
  }
  if (outK !== inCloseF64 && overlaps(outK, inCloseF64)) {
    if (overlapsPartly(outK, inCloseF64)) {
      throw sharedMemory('KDJ', 'outK', 'prices.close');
    }
    inCloseBody = outK;
  }
  if (outD !== inHighF64 && overlaps(outD, inHighF64)) {
    if (overlapsPartly(outD, inHighF64)) {
      throw sharedMemory('KDJ', 'outD', 'prices.high');
    }
    inHighBody = outD;
  }
  if (outD !== inLowF64 && overlaps(outD, inLowF64)) {
    if (overlapsPartly(outD, inLowF64)) {
      throw sharedMemory('KDJ', 'outD', 'prices.low');
    }
    inLowBody = outD;
  }
  if (outD !== inCloseF64 && overlaps(outD, inCloseF64)) {
    if (overlapsPartly(outD, inCloseF64)) {
      throw sharedMemory('KDJ', 'outD', 'prices.close');
    }
    inCloseBody = outD;
  }
  if (outJ !== inHighF64 && overlaps(outJ, inHighF64)) {
    if (overlapsPartly(outJ, inHighF64)) {
      throw sharedMemory('KDJ', 'outJ', 'prices.high');
    }
    inHighBody = outJ;
  }
  if (outJ !== inLowF64 && overlaps(outJ, inLowF64)) {
    if (overlapsPartly(outJ, inLowF64)) {
      throw sharedMemory('KDJ', 'outJ', 'prices.low');
    }
    inLowBody = outJ;
  }
  if (outJ !== inCloseF64 && overlaps(outJ, inCloseF64)) {
    if (overlapsPartly(outJ, inCloseF64)) {
      throw sharedMemory('KDJ', 'outJ', 'prices.close');
    }
    inCloseBody = outJ;
  }
  if (overlaps(outK, outD)) {
    throw sharedMemory('KDJ', 'outK', 'outD');
  }
  if (overlaps(outK, outJ)) {
    throw sharedMemory('KDJ', 'outK', 'outJ');
  }
  if (overlaps(outD, outJ)) {
    throw sharedMemory('KDJ', 'outD', 'outJ');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kdjImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outK, outD, outJ);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KDJ', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * The stochastic oscillator as it is drawn on Chinese-market platforms: the
 * Slow-%K and Slow-%D lines plus a third line J that amplifies the gap between
 * them. K and D are read like any stochastic — above 80 overbought, below 20
 * oversold, a K/D crossing signalling a momentum shift — while J is a divergence
 * gauge whose excursions outside the 0-100 band mark the strongest moves. Both
 * smoothing stages default to Wilder's moving average, which is the smoother the
 * original formula language specifies; selecting a simple moving average for both
 * reproduces the classic Slow Stochastic with a J line attached.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kdj](https://ta-lib.org/functions/kdj).
 *
 * **Notes**
 * - The default smoothing is Wilder's moving average. The originating 通达信
 *   (Tongdaxin) formula language writes each stage as `SMA(X, N, 1)`, a recurrence
 *   with weight 1/N on the new value, which is Wilder's smoothing under another
 *   name — not a simple average.
 * - How that recurrence is started is a TA-Lib house convention, not something the
 *   originating specification settles: like every other Wilder-smoothed function
 *   here, the first value is the simple average of the first N inputs, and callers
 *   who want the transient gone set the unstable period. Platforms that seed the
 *   recurrence at 50, or at the first raw value, differ for the first several
 *   dozen bars.
 * - J is deliberately unbounded. It leaves the 0-100 band routinely and is never
 *   clamped.
 * - When the high-low range over the window is zero, the raw stochastic is 0/0 and
 *   takes the neutral 50. Up to 0.8.4 it was 0, which was wrongly read as
 *   oversold. After a move, the Wilder smoothing brings the three lines to 50
 *   gradually.
 *
 * `outK[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link kdjLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link KdjOptions}.
 * @returns `begIdx` and the values; see {@link KdjResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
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
 * import { MAType, kdj } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outK, outD, outJ } = kdj({ high, low, close }, {
 *   fastKPeriod: 9,
 *   slowKPeriod: 3,
 *   slowKMaType: MAType.RMA,
 *   slowDPeriod: 3,
 *   slowDMaType: MAType.RMA,
 * });
 * console.log(outK.length + ' values from bar ' + begIdx + ':');
 * console.log('outK = [' + outK[0]?.toFixed(4) + ', ..., ' + outK[outK.length - 1]?.toFixed(4) + ']');
 * console.log('outD = [' + outD[0]?.toFixed(4) + ', ..., ' + outD[outD.length - 1]?.toFixed(4) + ']');
 * console.log('outJ = [' + outJ[0]?.toFixed(4) + ', ..., ' + outJ[outJ.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`stoch`](https://ta-lib.org/functions/stoch)
 * @see [`stochf`](https://ta-lib.org/functions/stochf)
 * @see [`rma`](https://ta-lib.org/functions/rma)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 */
export function kdj(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: KdjOptions): KdjResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('KDJ', 'prices', prices);
  }
  const o = kdjOptionsOf('KDJ', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('KDJ', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('KDJ', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('KDJ', 'prices.close', prices.close);
    }
  }
  let optInFastK_Period = orDefault(o.fastKPeriod, Core.INTEGER_DEFAULT);
  let optInSlowK_Period = orDefault(o.slowKPeriod, Core.INTEGER_DEFAULT);
  let optInSlowK_MAType = orDefault(o.slowKMaType, Core.INTEGER_DEFAULT);
  let optInSlowD_Period = orDefault(o.slowDPeriod, Core.INTEGER_DEFAULT);
  let optInSlowD_MAType = orDefault(o.slowDMaType, Core.INTEGER_DEFAULT);
  const core = coreOf('KDJ', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outKArg = o.outK;
  const outDArg = o.outD;
  const outJArg = o.outJ;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('KDJ', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('KDJ', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastK_Period !== 'number' || (optInFastK_Period | 0) !== optInFastK_Period) {
    optInFastK_Period = requireInt32('KDJ', 'fastKPeriod', optInFastK_Period);
  }
  if (optInFastK_Period === 0) {
    optInFastK_Period = 0;
  }
  if (typeof optInSlowK_Period !== 'number' || (optInSlowK_Period | 0) !== optInSlowK_Period) {
    optInSlowK_Period = requireInt32('KDJ', 'slowKPeriod', optInSlowK_Period);
  }
  if (optInSlowK_Period === 0) {
    optInSlowK_Period = 0;
  }
  if (typeof optInSlowK_MAType !== 'number' || (optInSlowK_MAType | 0) !== optInSlowK_MAType) {
    optInSlowK_MAType = requireInt32('KDJ', 'slowKMaType', optInSlowK_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowK_MAType === 0) {
    optInSlowK_MAType = 0;
  }
  if (typeof optInSlowD_Period !== 'number' || (optInSlowD_Period | 0) !== optInSlowD_Period) {
    optInSlowD_Period = requireInt32('KDJ', 'slowDPeriod', optInSlowD_Period);
  }
  if (optInSlowD_Period === 0) {
    optInSlowD_Period = 0;
  }
  if (typeof optInSlowD_MAType !== 'number' || (optInSlowD_MAType | 0) !== optInSlowD_MAType) {
    optInSlowD_MAType = requireInt32('KDJ', 'slowDMaType', optInSlowD_MAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowD_MAType === 0) {
    optInSlowD_MAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('KDJ', startIdx, endIdx);
  }
  const guardLookback = kdjLookbackPositional(optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('KDJ', PARAM_RANGES, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('KDJ', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('KDJ', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('KDJ', 'prices.close', inClose, guardInLen);
  }
  if (outKArg !== undefined && !(outKArg instanceof Float64Array && outKArg.length >= guardOutLen && outKArg.length > 0 && Number.isInteger(outKArg.length))) {
    requireOutput('KDJ', 'outK', outKArg, guardOutLen, Float64Array);
  }
  if (outDArg !== undefined && !(outDArg instanceof Float64Array && outDArg.length >= guardOutLen && outDArg.length > 0 && Number.isInteger(outDArg.length))) {
    requireOutput('KDJ', 'outD', outDArg, guardOutLen, Float64Array);
  }
  if (outJArg !== undefined && !(outJArg instanceof Float64Array && outJArg.length >= guardOutLen && outJArg.length > 0 && Number.isInteger(outJArg.length))) {
    requireOutput('KDJ', 'outJ', outJArg, guardOutLen, Float64Array);
  }
  const outK = outKArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outKArg;
  const outD = outDArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outDArg;
  const outJ = outJArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outJArg;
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
  if (outKArg !== undefined && inHighF64 === inHigh && outK !== inHighF64 && overlaps(outK, inHighF64)) {
    if (overlapsPartly(outK, inHighF64)) {
      throw sharedMemory('KDJ', 'outK', 'prices.high');
    }
    inHighBody = outK;
  }
  if (outKArg !== undefined && inLowF64 === inLow && outK !== inLowF64 && overlaps(outK, inLowF64)) {
    if (overlapsPartly(outK, inLowF64)) {
      throw sharedMemory('KDJ', 'outK', 'prices.low');
    }
    inLowBody = outK;
  }
  if (outKArg !== undefined && inCloseF64 === inClose && outK !== inCloseF64 && overlaps(outK, inCloseF64)) {
    if (overlapsPartly(outK, inCloseF64)) {
      throw sharedMemory('KDJ', 'outK', 'prices.close');
    }
    inCloseBody = outK;
  }
  if (outDArg !== undefined && inHighF64 === inHigh && outD !== inHighF64 && overlaps(outD, inHighF64)) {
    if (overlapsPartly(outD, inHighF64)) {
      throw sharedMemory('KDJ', 'outD', 'prices.high');
    }
    inHighBody = outD;
  }
  if (outDArg !== undefined && inLowF64 === inLow && outD !== inLowF64 && overlaps(outD, inLowF64)) {
    if (overlapsPartly(outD, inLowF64)) {
      throw sharedMemory('KDJ', 'outD', 'prices.low');
    }
    inLowBody = outD;
  }
  if (outDArg !== undefined && inCloseF64 === inClose && outD !== inCloseF64 && overlaps(outD, inCloseF64)) {
    if (overlapsPartly(outD, inCloseF64)) {
      throw sharedMemory('KDJ', 'outD', 'prices.close');
    }
    inCloseBody = outD;
  }
  if (outJArg !== undefined && inHighF64 === inHigh && outJ !== inHighF64 && overlaps(outJ, inHighF64)) {
    if (overlapsPartly(outJ, inHighF64)) {
      throw sharedMemory('KDJ', 'outJ', 'prices.high');
    }
    inHighBody = outJ;
  }
  if (outJArg !== undefined && inLowF64 === inLow && outJ !== inLowF64 && overlaps(outJ, inLowF64)) {
    if (overlapsPartly(outJ, inLowF64)) {
      throw sharedMemory('KDJ', 'outJ', 'prices.low');
    }
    inLowBody = outJ;
  }
  if (outJArg !== undefined && inCloseF64 === inClose && outJ !== inCloseF64 && overlaps(outJ, inCloseF64)) {
    if (overlapsPartly(outJ, inCloseF64)) {
      throw sharedMemory('KDJ', 'outJ', 'prices.close');
    }
    inCloseBody = outJ;
  }
  if (outKArg !== undefined && outDArg !== undefined && overlaps(outK, outD)) {
    throw sharedMemory('KDJ', 'outK', 'outD');
  }
  if (outKArg !== undefined && outJArg !== undefined && overlaps(outK, outJ)) {
    throw sharedMemory('KDJ', 'outK', 'outJ');
  }
  if (outDArg !== undefined && outJArg !== undefined && overlaps(outD, outJ)) {
    throw sharedMemory('KDJ', 'outD', 'outJ');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = kdjImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInFastK_Period, optInSlowK_Period, optInSlowK_MAType, optInSlowD_Period, optInSlowD_MAType, outBegIdx, outNBElement, outK, outD, outJ);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('KDJ', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outK: count === outK.length ? outK : outK.subarray(0, count), outD: count === outD.length ? outD : outD.subarray(0, count), outJ: count === outJ.length ? outJ : outJ.subarray(0, count) };
}
