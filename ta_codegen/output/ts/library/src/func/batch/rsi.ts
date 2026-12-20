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
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  112400 MF    Template creation.
 *  052603 MF    Adapt code to compile with .NET Managed C++
 *  062804 MF    Resolve div by zero bug on limit case.
 *  082326 MF,CC Fix #253. Test the gain+loss total exactly instead of against
 *               the fixed TA_IS_ZERO band, which zeroed the index for any
 *               instrument quoted small enough to fall under it.
 *  090926 MF,CC #410 Scale the Wilder step by a hoisted 1/period and split the
 *               gain/loss without a branch; the loop-carried chain keeps
 *               neither a divide nor a 50/50 mispredict.
 *  092826 MF,CC #466 Drop the period-1 copy-through; the range starts at 2.
 *  093026 MF,CC #480 Answer the neutral 50 instead of 0 when neither a gain nor
 *               a loss has been seen; 0 read as extremely oversold.
 *  111726 MF,CC #573 Compute the gain select ahead of the stores to prevValue and
 *               the carried sums.
 *  120226 MF,CC 50 once the smoothed total decays below the smallest normal
 *               double (#633).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, rsiLookbackPositional, rsiOptionsOf } from '../shared/rsi.ts';
import type { RsiOptions, RsiResult, rsiLookback } from '../shared/rsi.ts';

/** @internal */
export function rsiImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let i = 0;
  let gainDelta = 0;
  let invPeriod = 0;
  let prevGain = 0;
  let prevLoss = 0;
  let prevValue = 0;
  let tempValue1 = 0;
  let tempValue2 = 0;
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
  /* The following algorithm is base on the original
   * work from Wilder's and shall represent the
   * original idea behind the classic RSI.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackTotal = rsiLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  outIdx = 0;
  /* Index into the output. */
  invPeriod = 1.0 / optInTimePeriod;
  /* Accumulate Wilder's "Average Gain" and "Average Loss"
   * among the initial period.
   */
  today = startIdx - lookbackTotal;
  prevValue = inReal[today];
  prevGain = 0.0;
  prevLoss = 0.0;
  today = today + 1;
  for (i = optInTimePeriod; i > 0; i -= 1) {
    tempValue1 = inReal[today];
    today = today + 1;
    tempValue2 = tempValue1 - prevValue;
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    prevValue = tempValue1;
    prevGain += gainDelta;
    prevLoss += gainDelta - tempValue2;
  }
  /* Subsequent prevLoss and prevGain are smoothed
   * using the previous values (Wilder's approach).
   *  1) Multiply the previous by 'period-1'.
   *  2) Add today's gain to one accumulator and today's loss to the other,
   *     both unconditionally: gainDelta - tempValue2 is the exact loss delta
   *     for every finite tempValue2, so no branch on a 50/50 predicate.
   *  3) Scale by 1/'period'.
   * Keep the gain select ahead of every store to the carried state: a stream
   * step that reads a sum back after the select pays a store-to-load round
   * trip per bar.
   */
  prevLoss *= invPeriod;
  prevGain *= invPeriod;
  /* Often documentation present the RSI calculation as follow:
   *    RSI = 100 - (100 / 1 + (prevGain/prevLoss))
   *
   * The following is equivalent:
   *    RSI = 100 * (prevGain/(prevGain+prevLoss))
   *
   * The second equation is used here for speed optimization.
   *
   * prevGain+prevLoss is tested against the smallest normal double, never a
   * fixed band: a gain carries the quote unit, so a constant put against it
   * zeroes a healthy oscillator for an instrument quoted below it (issue
   * #253). Not against 0 either: in a flat run both only decay, and on their
   * subnormal floor the quotient is rounding noise.
   *
   * A zero total is 0/0, no gain against no loss, so it answers the neutral
   * 50 (issue #480). Keep it apart from the one-sided cases, which are 0 and
   * 100 and reach the division.
   */
  if (today > startIdx) {
    tempValue1 = prevGain + prevLoss;
    if (tempValue1 >= 2.2250738585072014e-308) {
      outReal[outIdx] = 100.0 * (prevGain / tempValue1);
      outIdx = outIdx + 1;
    } else {
      outReal[outIdx] = 50.0;
      outIdx = outIdx + 1;
    }
  } else {
    /* Skip the unstable period. Do the processing
     * but do not write it in the output.
     */
    while (today < startIdx) {
      tempValue1 = inReal[today];
      tempValue2 = tempValue1 - prevValue;
      gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
      prevValue = tempValue1;
      prevLoss *= (optInTimePeriod - 1);
      prevGain *= (optInTimePeriod - 1);
      prevGain += gainDelta;
      prevLoss += gainDelta - tempValue2;
      prevLoss *= invPeriod;
      prevGain *= invPeriod;
      today = today + 1;
    }
  }
  /* Unstable period skipped... now continue
   * processing if needed.
   */
  while (today <= endIdx) {
    tempValue1 = inReal[today];
    today = today + 1;
    tempValue2 = tempValue1 - prevValue;
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    prevValue = tempValue1;
    prevLoss *= (optInTimePeriod - 1);
    prevGain *= (optInTimePeriod - 1);
    prevGain += gainDelta;
    prevLoss += gainDelta - tempValue2;
    prevLoss *= invPeriod;
    prevGain *= invPeriod;
    tempValue1 = prevGain + prevLoss;
    if (tempValue1 >= 2.2250738585072014e-308) {
      outReal[outIdx] = 100.0 * (prevGain / tempValue1);
      outIdx = outIdx + 1;
    } else {
      outReal[outIdx] = 50.0;
      outIdx = outIdx + 1;
    }
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function rsiPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('RSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('RSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('RSI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('RSI', startIdx, endIdx);
  }
  const guardLookback = rsiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('RSI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('RSI', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('RSI', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('RSI', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = rsiImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('RSI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Wilder's Relative Strength Index, a momentum oscillator bounded 0-100 from the
 * ratio of average gains to average losses over the period. Used to gauge
 * overbought/oversold conditions. >70 overbought, \<30 oversold.
 *
 * Formula and more info at
 * [ta-lib.org/functions/rsi](https://ta-lib.org/functions/rsi).
 *
 * **Notes**
 * - While the input has not changed since the first bar the call reads, there is
 *   neither a gain nor a loss and RSI is 0/0: the output is the neutral 50. Up to
 *   0.8.1 it was 0, which read as oversold. Input that has only risen gives 100
 *   and input that has only fallen gives 0.
 * - After a move, an unchanged input holds the last value until the two averages
 *   decay to rounding residue: about a thousand unchanged bars at period 2, about
 *   ten thousand at period 14. The output then drifts and settles on 50. Input
 *   that had only risen or only fallen stays at 100 or 0, except at period 2.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link rsiLookback} is a success with empty outputs.
 *
 * @param real - Price series (typically close)
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link RsiOptions}.
 * @returns `begIdx` and the values; see {@link RsiResult}. Each output is a view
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
 * import { rsi } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = rsi(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`cmo`](https://ta-lib.org/functions/cmo)
 * @see [`stochrsi`](https://ta-lib.org/functions/stochrsi)
 */
export function rsi(real: ArrayLike<number>, options?: RsiOptions): RsiResult {
  const o = rsiOptionsOf('RSI', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('RSI', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RSI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('RSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('RSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('RSI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('RSI', startIdx, endIdx);
  }
  const guardLookback = rsiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('RSI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('RSI', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('RSI', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('RSI', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = rsiImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('RSI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
