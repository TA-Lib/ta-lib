// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  AM       Adrian Michel
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  010802 MF     Template creation.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  082303 MF     Fix #792298. Remove rounding. Bug reported by AM.
 *  071126 MF,CC  Rewrite the ADX combine as a single cursor: outReal[k] =
 *                (adx[k+(period-1)] + adx[k])/2 (current ADX + ADX lagged by
 *                period-1). Bit-identical to the two-cursor form, and the
 *                streamable-source form (a sub-output lag ring).
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { batchInput, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { adxPositional } from '../batch/adx.ts';
import { PARAM_RANGES, adxrLookbackPositional, adxrOptionsOf } from '../shared/adxr.ts';
import type { AdxrOptions, AdxrResult, adxrLookback } from '../shared/adxr.ts';

let adxr_adx_slot: Float64Array | null = null;

/** @internal */
export function adxrImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let adx!: Float64Array;
  let adxrLookback = 0;
  let outIdx = 0;
  let nbElement = 0;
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
  /* Original implementation from Wilder's book was doing some integer
   * rounding in its calculations.
   *
   * This was understandable in the context that at the time the book
   * was written, most user were doing the calculation by hand.
   *
   * For a computer, rounding is unnecessary (and even problematic when inputs
   * are close to 1).
   *
   * TA-Lib does not do the rounding. Still, if you want to reproduce Wilder's examples,
   * you can comment out the following #undef/#define and rebuild the library.
   */
  /* Move up the start index if there is not
   * enough initial data.
   * Always one price bar gets consumed.
   */
  adxrLookback = adxrLookbackPositional(optInTimePeriod, core);
  if (startIdx < adxrLookback) {
    startIdx = adxrLookback;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  adx = scratchF64(adxr_adx_slot, endIdx - startIdx + optInTimePeriod);
  adxr_adx_slot = null;
  /* Compute ADX over a range that starts (period-1) bars earlier, so each
   * ADXR bar can pair the current ADX with the ADX from (period-1) bars ago.
   */
  const _xr0 = adxPositional(startIdx - (optInTimePeriod - 1), endIdx, inHigh, inLow, inClose, optInTimePeriod, adx, core);
  outBegIdx.value = _xr0.begIdx;
  outNBElement.value = _xr0.count;
  /* ADXR[k] = (ADX[k] + ADX[k-(period-1)]) / 2. Walking a single cursor over
   * the ADXR output, the current ADX is adx[k+(period-1)] and the lagged one
   * is adx[k]; the ADX range holds (period-1) more elements than the output.
   */
  nbElement = outNBElement.value - (optInTimePeriod - 1);
  for (outIdx = 0; outIdx < nbElement; outIdx += 1) {
    outReal[outIdx] = ((adx[outIdx + (optInTimePeriod - 1)] + adx[outIdx]) / 2.0);
  }
  adxr_adx_slot = keepScratch(adxr_adx_slot, adx);
  outBegIdx.value = startIdx;
  outNBElement.value = nbElement;
  return RetCode.SUCCESS;
}

/** @internal */
export function adxrPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('ADXR', 'startIdx', startIdx);
  endIdx = requireInt32('ADXR', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('ADXR', 'timePeriod', optInTimePeriod);
  requireIndexRange('ADXR', startIdx, endIdx);
  const guardLookback = adxrLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ADXR', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('ADXR', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('ADXR', 'prices.high', inHigh, guardInLen);
  requireLength('ADXR', 'prices.low', inLow, guardInLen);
  requireLength('ADXR', 'prices.close', inClose, guardInLen);
  requireOutput('ADXR', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('ADXR', 'outReal', 'prices.high');
  }
  if (overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('ADXR', 'outReal', 'prices.low');
  }
  if (overlapsPartly(outReal, inCloseF64)) {
    throw sharedMemory('ADXR', 'outReal', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = adxrImpl(core, startIdx, endIdx, inHighF64, inLowF64, inCloseF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ADXR', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Smoothed variant of ADX: the average of the current ADX value and the ADX value
 * from (period-1) bars earlier. Further damps ADX to gauge trend strength. Higher
 * values mean a stronger trend; smoother and more lagging than ADX.
 *
 * Formula and more info at
 * [ta-lib.org/functions/adxr](https://ta-lib.org/functions/adxr).
 *
 * **Notes**
 * - Wilder's original integer rounding is not applied (unreliable when values are
 *   near 1).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link adxrLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AdxrOptions}.
 * @returns `begIdx` and the values; see {@link AdxrResult}. Each output is a view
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
 * import { adxr } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = adxr({ high, low, close }, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`adx`](https://ta-lib.org/functions/adx)
 * @see [`dx`](https://ta-lib.org/functions/dx)
 * @see [`plusDi`](https://ta-lib.org/functions/plus_di)
 * @see [`minusDi`](https://ta-lib.org/functions/minus_di)
 */
export function adxr(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AdxrOptions): AdxrResult {
  requireArgument('ADXR', 'prices', prices);
  const o = adxrOptionsOf('ADXR', options);
  if (o.endIdx === undefined) {
    requireSeries('ADXR', 'prices.high', prices.high);
    requireSeries('ADXR', 'prices.low', prices.low);
    requireSeries('ADXR', 'prices.close', prices.close);
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ADXR', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  startIdx = requireInt32('ADXR', 'startIdx', startIdx);
  endIdx = requireInt32('ADXR', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('ADXR', 'timePeriod', optInTimePeriod);
  requireIndexRange('ADXR', startIdx, endIdx);
  const guardLookback = adxrLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ADXR', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('ADXR', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('ADXR', 'prices.high', inHigh, guardInLen);
  requireLength('ADXR', 'prices.low', inLow, guardInLen);
  requireLength('ADXR', 'prices.close', inClose, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('ADXR', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inHighF64 = batchInput(0, inHigh);
  const inLowF64 = batchInput(1, inLow);
  const inCloseF64 = batchInput(2, inClose);
  if (outRealArg !== undefined && inHighF64 === inHigh && overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('ADXR', 'outReal', 'prices.high');
  }
  if (outRealArg !== undefined && inLowF64 === inLow && overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('ADXR', 'outReal', 'prices.low');
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && overlapsPartly(outReal, inCloseF64)) {
    throw sharedMemory('ADXR', 'outReal', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = adxrImpl(core, startIdx, endIdx, inHighF64, inLowF64, inCloseF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighF64, inHigh);
  returnInput(1, inLowF64, inLow);
  returnInput(2, inCloseF64, inClose);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ADXR', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
