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
 *  010802 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  070526 MF,CC  Speed optimization: delegate to the single-pass MACD
 *                when all three MA types are EMA (bit-exact).
 *  100226 MF,CC  #497. The consistency exit leaves the range untouched.
 */

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { maPositional } from '../batch/ma.ts';
import { macdPositional } from '../batch/macd.ts';
import { PARAM_RANGES, macdextLookbackPositional, macdextOptionsOf } from '../shared/macdext.ts';
import type { MacdextOptions, MacdextResult, macdextLookback } from '../shared/macdext.ts';

let macdext_fastMABuffer_slot: Float64Array | null = null;
let macdext_slowMABuffer_slot: Float64Array | null = null;

/** @internal */
export function macdextImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInFastPeriod: number,
  optInFastMAType: number,
  optInSlowPeriod: number,
  optInSlowMAType: number,
  optInSignalPeriod: number,
  optInSignalMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMACD: Float64Array,
  outMACDSignal: Float64Array,
  outMACDHist: Float64Array,
): RetCode {
  let slowMABuffer!: Float64Array;
  let fastMABuffer!: Float64Array;
  let tempInteger = 0;
  const outBegIdx1 = new MInteger();
  const outNbElement1 = new MInteger();
  const outBegIdx2 = new MInteger();
  const outNbElement2 = new MInteger();
  let lookbackTotal = 0;
  let lookbackSignal = 0;
  let lookbackLargest = 0;
  let i = 0;
  let tempMAType = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 12;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInFastMAType === Core.INTEGER_DEFAULT || optInFastMAType === MAType.DEFAULT) {
    optInFastMAType = MAType.SMA;
  } else if (optInFastMAType < MATypes.Min || optInFastMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 26;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowMAType === Core.INTEGER_DEFAULT || optInSlowMAType === MAType.DEFAULT) {
    optInSlowMAType = MAType.SMA;
  } else if (optInSlowMAType < MATypes.Min || optInSlowMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalMAType === Core.INTEGER_DEFAULT || optInSignalMAType === MAType.DEFAULT) {
    optInSignalMAType = MAType.SMA;
  } else if (optInSignalMAType < MATypes.Min || optInSignalMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if ((outMACD === outMACDSignal) || (outMACD === outMACDHist) || (outMACDSignal === outMACDHist)) {
    return RetCode.BAD_PARAM;
  }
  if (optInFastMAType === MAType.EMA && optInSlowMAType === MAType.EMA && optInSignalMAType === MAType.EMA && optInFastPeriod >= 2 && optInSlowPeriod >= 2 && optInSignalPeriod >= 2) {
    /* An all-EMA MACDEXT computes exactly what MACD computes. Delegate
     * to its single-pass implementation. Period 1 stays on the generic
     * path: ma() copies the input for it instead of running an EMA
     * recursion.
     *
     * This block is a batch-only specialization: the generator strips it
     * from the streaming tier, which composes the general three-MA path for
     * every parameter value. The two agreeing bit for bit is not assumed --
     * stream_verify's multi-enum diagonal selects all-EMA and holds this
     * block to the composed path (issue #181). Keep the comment INSIDE the
     * block: above it, the stream inherits it and reads as if it delegated.
     */
    const _xr0 = macdPositional(startIdx, endIdx, inReal, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outMACD, outMACDSignal, outMACDHist, core);
    outBegIdx.value = _xr0.begIdx;
    outNBElement.value = _xr0.count;
    return RetCode.SUCCESS;
  }
  /* Make sure slow is really slower than
   * the fast period! if not, swap...
   */
  if (optInSlowPeriod < optInFastPeriod) {
    /* swap period */
    tempInteger = optInSlowPeriod;
    optInSlowPeriod = optInFastPeriod;
    optInFastPeriod = tempInteger;
    /* swap type */
    tempMAType = optInSlowMAType;
    optInSlowMAType = optInFastMAType;
    optInFastMAType = tempMAType;
  }
  /* Find the MA with the largest lookback */
  lookbackLargest = maLookbackPositional(optInFastPeriod, (optInFastMAType as MAType), core);
  tempInteger = maLookbackPositional(optInSlowPeriod, (optInSlowMAType as MAType), core);
  if (tempInteger > lookbackLargest) {
    lookbackLargest = tempInteger;
  }
  /* Add the lookback needed for the signal line */
  lookbackSignal = maLookbackPositional(optInSignalPeriod, (optInSignalMAType as MAType), core);
  lookbackTotal = lookbackSignal + lookbackLargest;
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
  /* Allocate intermediate buffer for fast/slow MA. */
  tempInteger = endIdx - startIdx + 1 + lookbackSignal;
  fastMABuffer = scratchF64(macdext_fastMABuffer_slot, tempInteger);
  macdext_fastMABuffer_slot = null;
  slowMABuffer = scratchF64(macdext_slowMABuffer_slot, tempInteger);
  macdext_slowMABuffer_slot = null;
  /* Calculate the slow MA.
   *
   * Move back the startIdx to get enough data
   * for the signal period. That way, once the
   * signal calculation is done, all the output
   * will start at the requested 'startIdx'.
   */
  tempInteger = startIdx - lookbackSignal;
  const _xr1 = maPositional(tempInteger, endIdx, inReal, optInSlowPeriod, (optInSlowMAType as MAType), slowMABuffer, core);
  outBegIdx1.value = _xr1.begIdx;
  outNbElement1.value = _xr1.count;
  /* Calculate the fast MA. */
  const _xr2 = maPositional(tempInteger, endIdx, inReal, optInFastPeriod, (optInFastMAType as MAType), fastMABuffer, core);
  outBegIdx2.value = _xr2.begIdx;
  outNbElement2.value = _xr2.count;
  /* Parano tests. Will be removed eventually. */
  if (outBegIdx1.value !== tempInteger || outBegIdx2.value !== tempInteger || outNbElement1.value !== outNbElement2.value || outNbElement1.value !== endIdx - startIdx + 1 + lookbackSignal) {
    macdext_fastMABuffer_slot = keepScratch(macdext_fastMABuffer_slot, fastMABuffer);
    macdext_slowMABuffer_slot = keepScratch(macdext_slowMABuffer_slot, slowMABuffer);
    return RetCode.BAD_PARAM;
  }
  /* Calculate (fast MA) - (slow MA). */
  for (i = 0; i < outNbElement1.value; i += 1) {
    fastMABuffer[i] = fastMABuffer[i] - slowMABuffer[i];
  }
  /* Copy the result into the output for the caller. */
  /* memmove, not memcpy: fastMABuffer aliases outMACD when the caller buffer is
   * reused as scratch, so source and destination overlap (issue #94).
   */
  outMACD.set(fastMABuffer.subarray(lookbackSignal, lookbackSignal + (endIdx - startIdx + 1)), 0);
  /* Calculate the signal/trigger line. */
  const _xr3 = maPositional(0, outNbElement1.value - 1, fastMABuffer, optInSignalPeriod, (optInSignalMAType as MAType), outMACDSignal, core);
  outBegIdx2.value = _xr3.begIdx;
  outNbElement2.value = _xr3.count;
  macdext_fastMABuffer_slot = keepScratch(macdext_fastMABuffer_slot, fastMABuffer);
  macdext_slowMABuffer_slot = keepScratch(macdext_slowMABuffer_slot, slowMABuffer);
  /* Calculate the histogram. */
  for (i = 0; i < outNbElement2.value; i += 1) {
    outMACDHist[i] = outMACD[i] - outMACDSignal[i];
  }
  /* All done! Indicate the output limits and return success. */
  outBegIdx.value = startIdx;
  outNBElement.value = outNbElement2.value;
  return RetCode.SUCCESS;
}

/** @internal */
export function macdextPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInFastPeriod: number,
  optInFastMAType: MAType | typeof Core.INTEGER_DEFAULT,
  optInSlowPeriod: number,
  optInSlowMAType: MAType | typeof Core.INTEGER_DEFAULT,
  optInSignalPeriod: number,
  optInSignalMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outMACD: Float64Array,
  outMACDSignal: Float64Array,
  outMACDHist: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MACDEXT', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MACDEXT', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('MACDEXT', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInFastMAType !== 'number' || (optInFastMAType | 0) !== optInFastMAType) {
    optInFastMAType = requireInt32('MACDEXT', 'fastMaType', optInFastMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInFastMAType === 0) {
    optInFastMAType = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('MACDEXT', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSlowMAType !== 'number' || (optInSlowMAType | 0) !== optInSlowMAType) {
    optInSlowMAType = requireInt32('MACDEXT', 'slowMaType', optInSlowMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowMAType === 0) {
    optInSlowMAType = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('MACDEXT', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (typeof optInSignalMAType !== 'number' || (optInSignalMAType | 0) !== optInSignalMAType) {
    optInSignalMAType = requireInt32('MACDEXT', 'signalMaType', optInSignalMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSignalMAType === 0) {
    optInSignalMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MACDEXT', startIdx, endIdx);
  }
  const guardLookback = macdextLookbackPositional(optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MACDEXT', PARAM_RANGES, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MACDEXT', 'real', inReal, guardInLen);
  }
  if (!(outMACD instanceof Float64Array && outMACD.length >= guardOutLen && outMACD.length > 0 && Number.isInteger(outMACD.length))) {
    requireOutput('MACDEXT', 'outMacd', outMACD, guardOutLen, Float64Array);
  }
  if (!(outMACDSignal instanceof Float64Array && outMACDSignal.length >= guardOutLen && outMACDSignal.length > 0 && Number.isInteger(outMACDSignal.length))) {
    requireOutput('MACDEXT', 'outMacdSignal', outMACDSignal, guardOutLen, Float64Array);
  }
  if (!(outMACDHist instanceof Float64Array && outMACDHist.length >= guardOutLen && outMACDHist.length > 0 && Number.isInteger(outMACDHist.length))) {
    requireOutput('MACDEXT', 'outMacdHist', outMACDHist, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outMACD !== inRealF64 && overlaps(outMACD, inRealF64)) {
    if (overlapsPartly(outMACD, inRealF64)) {
      throw sharedMemory('MACDEXT', 'outMacd', 'real');
    }
    inRealBody = outMACD;
  }
  if (outMACDSignal !== inRealF64 && overlaps(outMACDSignal, inRealF64)) {
    if (overlapsPartly(outMACDSignal, inRealF64)) {
      throw sharedMemory('MACDEXT', 'outMacdSignal', 'real');
    }
    inRealBody = outMACDSignal;
  }
  if (outMACDHist !== inRealF64 && overlaps(outMACDHist, inRealF64)) {
    if (overlapsPartly(outMACDHist, inRealF64)) {
      throw sharedMemory('MACDEXT', 'outMacdHist', 'real');
    }
    inRealBody = outMACDHist;
  }
  if (overlaps(outMACD, outMACDSignal)) {
    throw sharedMemory('MACDEXT', 'outMacd', 'outMacdSignal');
  }
  if (overlaps(outMACD, outMACDHist)) {
    throw sharedMemory('MACDEXT', 'outMacd', 'outMacdHist');
  }
  if (overlaps(outMACDSignal, outMACDHist)) {
    throw sharedMemory('MACDEXT', 'outMacdSignal', 'outMacdHist');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = macdextImpl(core, startIdx, endIdx, inRealBody, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MACDEXT', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * MACD variant where the fast, slow, and signal moving averages each use a
 * user-selectable MA type. Outputs the MACD line, its signal line, and their
 * difference (histogram). Hist sign change (MACD crossing its signal line) flags
 * momentum shifts.
 *
 * Formula and more info at
 * [ta-lib.org/functions/macdext](https://ta-lib.org/functions/macdext).
 *
 * **Notes**
 * - If the slow period is set smaller than the fast period, the fast and slow
 *   periods and their MA types are swapped so the slow moving average is always
 *   the longer one.
 * - A signal period of 1 disables signal-line smoothing for every signal MAType:
 *   the signal equals the MACD line and the histogram is zero.
 * - `MAType.MAMA` ignores its period argument, so it always produces the same
 *   series regardless of the period requested. If both `fastMaType` and
 *   `slowMaType` are set to MAMA, the fast and slow lines are therefore identical
 *   and MACD, Signal, and Hist are all zero at every bar. Select MAMA for only one
 *   side to get a meaningful spread.
 *
 * `outMacd[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link macdextLookback} is a success with empty outputs.
 *
 * @param real - Source series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MacdextOptions}.
 * @returns `begIdx` and the values; see {@link MacdextResult}. Each output is a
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
 * import { MAType, macdext } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outMacd,
 *   outMacdSignal,
 *   outMacdHist,
 * } = macdext(series, {
 *   fastPeriod: 12,
 *   fastMaType: MAType.SMA,
 *   slowPeriod: 26,
 *   slowMaType: MAType.SMA,
 *   signalPeriod: 9,
 *   signalMaType: MAType.SMA,
 * });
 * console.log(outMacd.length + ' values from bar ' + begIdx + ':');
 * console.log('outMacd = [' + outMacd[0]?.toFixed(4) + ', ..., ' + outMacd[outMacd.length - 1]?.toFixed(4) + ']');
 * console.log('outMacdSignal = [' + outMacdSignal[0]?.toFixed(4) + ', ..., ' + outMacdSignal[outMacdSignal.length - 1]?.toFixed(4) + ']');
 * console.log('outMacdHist = [' + outMacdHist[0]?.toFixed(4) + ', ..., ' + outMacdHist[outMacdHist.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`macd`](https://ta-lib.org/functions/macd)
 * @see [`macdfix`](https://ta-lib.org/functions/macdfix)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`apo`](https://ta-lib.org/functions/apo)
 * @see [`ppo`](https://ta-lib.org/functions/ppo)
 */
export function macdext(real: ArrayLike<number>, options?: MacdextOptions): MacdextResult {
  const o = macdextOptionsOf('MACDEXT', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MACDEXT', 'real', real);
    }
  }
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInFastMAType = orDefault(o.fastMaType, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  let optInSlowMAType = orDefault(o.slowMaType, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  let optInSignalMAType = orDefault(o.signalMaType, Core.INTEGER_DEFAULT);
  const core = coreOf('MACDEXT', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outMACDArg = o.outMacd;
  const outMACDSignalArg = o.outMacdSignal;
  const outMACDHistArg = o.outMacdHist;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MACDEXT', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MACDEXT', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('MACDEXT', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInFastMAType !== 'number' || (optInFastMAType | 0) !== optInFastMAType) {
    optInFastMAType = requireInt32('MACDEXT', 'fastMaType', optInFastMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInFastMAType === 0) {
    optInFastMAType = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('MACDEXT', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSlowMAType !== 'number' || (optInSlowMAType | 0) !== optInSlowMAType) {
    optInSlowMAType = requireInt32('MACDEXT', 'slowMaType', optInSlowMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSlowMAType === 0) {
    optInSlowMAType = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('MACDEXT', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (typeof optInSignalMAType !== 'number' || (optInSignalMAType | 0) !== optInSignalMAType) {
    optInSignalMAType = requireInt32('MACDEXT', 'signalMaType', optInSignalMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  }
  if (optInSignalMAType === 0) {
    optInSignalMAType = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MACDEXT', startIdx, endIdx);
  }
  const guardLookback = macdextLookbackPositional(optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MACDEXT', PARAM_RANGES, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MACDEXT', 'real', inReal, guardInLen);
  }
  if (outMACDArg !== undefined && !(outMACDArg instanceof Float64Array && outMACDArg.length >= guardOutLen && outMACDArg.length > 0 && Number.isInteger(outMACDArg.length))) {
    requireOutput('MACDEXT', 'outMacd', outMACDArg, guardOutLen, Float64Array);
  }
  if (outMACDSignalArg !== undefined && !(outMACDSignalArg instanceof Float64Array && outMACDSignalArg.length >= guardOutLen && outMACDSignalArg.length > 0 && Number.isInteger(outMACDSignalArg.length))) {
    requireOutput('MACDEXT', 'outMacdSignal', outMACDSignalArg, guardOutLen, Float64Array);
  }
  if (outMACDHistArg !== undefined && !(outMACDHistArg instanceof Float64Array && outMACDHistArg.length >= guardOutLen && outMACDHistArg.length > 0 && Number.isInteger(outMACDHistArg.length))) {
    requireOutput('MACDEXT', 'outMacdHist', outMACDHistArg, guardOutLen, Float64Array);
  }
  const outMACD = outMACDArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMACDArg;
  const outMACDSignal = outMACDSignalArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMACDSignalArg;
  const outMACDHist = outMACDHistArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outMACDHistArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outMACDArg !== undefined && inRealF64 === inReal && outMACD !== inRealF64 && overlaps(outMACD, inRealF64)) {
    if (overlapsPartly(outMACD, inRealF64)) {
      throw sharedMemory('MACDEXT', 'outMacd', 'real');
    }
    inRealBody = outMACD;
  }
  if (outMACDSignalArg !== undefined && inRealF64 === inReal && outMACDSignal !== inRealF64 && overlaps(outMACDSignal, inRealF64)) {
    if (overlapsPartly(outMACDSignal, inRealF64)) {
      throw sharedMemory('MACDEXT', 'outMacdSignal', 'real');
    }
    inRealBody = outMACDSignal;
  }
  if (outMACDHistArg !== undefined && inRealF64 === inReal && outMACDHist !== inRealF64 && overlaps(outMACDHist, inRealF64)) {
    if (overlapsPartly(outMACDHist, inRealF64)) {
      throw sharedMemory('MACDEXT', 'outMacdHist', 'real');
    }
    inRealBody = outMACDHist;
  }
  if (outMACDArg !== undefined && outMACDSignalArg !== undefined && overlaps(outMACD, outMACDSignal)) {
    throw sharedMemory('MACDEXT', 'outMacd', 'outMacdSignal');
  }
  if (outMACDArg !== undefined && outMACDHistArg !== undefined && overlaps(outMACD, outMACDHist)) {
    throw sharedMemory('MACDEXT', 'outMacd', 'outMacdHist');
  }
  if (outMACDSignalArg !== undefined && outMACDHistArg !== undefined && overlaps(outMACDSignal, outMACDHist)) {
    throw sharedMemory('MACDEXT', 'outMacdSignal', 'outMacdHist');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = macdextImpl(core, startIdx, endIdx, inRealBody, optInFastPeriod, optInFastMAType, optInSlowPeriod, optInSlowMAType, optInSignalPeriod, optInSignalMAType, outBegIdx, outNBElement, outMACD, outMACDSignal, outMACDHist);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MACDEXT', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outMacd: count === outMACD.length ? outMACD : outMACD.subarray(0, count), outMacdSignal: count === outMACDSignal.length ? outMACDSignal : outMACDSignal.subarray(0, count), outMacdHist: count === outMACDHist.length ? outMACDHist : outMACDHist.subarray(0, count) };
}
