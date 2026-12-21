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
 *  081626 MF,CC  Initial version (#227).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of each total (#690).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, aoLookbackPositional, aoOptionsOf } from '../shared/ao.ts';
import type { AoOptions, AoResult, aoLookback } from '../shared/ao.ts';

/** @internal */
export function aoImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sumFast = 0;
  let sumSlow = 0;
  let medianPrice = 0;
  let trailingFast = 0;
  let trailingSlow = 0;
  let tempReal = 0;
  let i = 0;
  let outIdx = 0;
  let trailingFastIdx = 0;
  let trailingSlowIdx = 0;
  let lookbackTotal = 0;
  let j = 0;
  let runEndIdx = 0;
  let fastInterval = 0;
  let slowInterval = 0;
  let fastNext = 0;
  let slowNext = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 5;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 34;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Bill Williams' Awesome Oscillator (New Trading Dimensions, 1998): the
   * spread between a short and a long simple moving average of the median
   * price, drawn as a zero-centred histogram.
   *
   *    median_t = (high_t + low_t) / 2
   *    AO_t     = SMA(median, fast)_t - SMA(median, slow)_t
   *
   * Both legs are plain SMAs, so there is no seeding convention to get wrong
   * and no cross-library divergence of the kind an EMA brings.
   *
   * This is two copies of ta_codegen/input/sma/sma.c walking one derived
   * series, sharing a single pass: the same running-sum order and the same
   * divide by the period. Each leaving value starts at 0.0, so the first
   * step is the exact add that ends sma.c's seed. Keeping the arithmetic
   * identical is what makes the composed reference in test_composite.c --
   * TA_MEDPRICE, two TA_SMA calls and a TA_SUB -- bit-exact rather than
   * merely close, so any future drift in either path is a hard failure
   * instead of a tolerance argument.
   *
   * In particular each total is DIVIDED by its period; it is not multiplied
   * by a precomputed 1/period. Tulip's ao.c multiplies by per5/per34, which
   * costs it up to one ULP against TA_SMA. Dividing buys the memcmp
   * differential, which is the stronger of the two gates (#117, #118).
   *
   * An inverted pair (fast > slow) is NOT swapped, unlike MACD and APO. The
   * lookback is well defined either way and the result is simply -AO, so the
   * swap would buy nothing and would have to be duplicated in ao_lookback.
   */
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core);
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
  sumFast = 0.0;
  sumSlow = 0.0;
  trailingFastIdx = startIdx - (optInFastPeriod - 1);
  trailingSlowIdx = startIdx - (optInSlowPeriod - 1);
  /* Add-up both initial periods, except for the last value.
   *
   * One pass over the longer warm-up window replaces two overlapping passes.
   * A bar inside the shorter window is added to that total as it is reached,
   * so each total still accumulates exactly the same bars in exactly the same
   * ascending order two separate loops would have given it -- which is what
   * keeps each leg bit-identical to the TA_SMA called with this same startIdx.
   */
  i = startIdx - lookbackTotal;
  while (i < startIdx) {
    medianPrice = (inHigh[i] + inLow[i]) / 2.0;
    if (i >= trailingFastIdx) {
      sumFast += medianPrice;
    }
    if (i >= trailingSlowIdx) {
      sumSlow += medianPrice;
    }
    i = i + 1;
  }
  /* Proceed with the calculation for the requested range.
   * Note that this algorithm allows outReal to be the same
   * buffer as either input.
   */
  trailingFast = 0.0;
  trailingSlow = 0.0;
  outIdx = 0;
  fastInterval = 4096;
  while (fastInterval < ((32 * optInFastPeriod) | 0)) {
    fastInterval <<= 1;
  }
  slowInterval = 4096;
  while (slowInterval < ((32 * optInSlowPeriod) | 0)) {
    slowInterval <<= 1;
  }
  fastNext = startIdx + fastInterval;
  slowNext = startIdx + slowInterval;
  while (i <= endIdx) {
    runEndIdx = endIdx;
    if (fastNext <= runEndIdx) {
      runEndIdx = fastNext - 1;
    }
    if (slowNext <= runEndIdx) {
      runEndIdx = slowNext - 1;
    }
    while (i <= runEndIdx) {
      medianPrice = (inHigh[i] + inLow[i]) / 2.0;
      sumFast += medianPrice - trailingFast;
      sumSlow += medianPrice - trailingSlow;
      i = i + 1;
      tempReal = sumFast / optInFastPeriod - sumSlow / optInSlowPeriod;
      /* Read both trailing bars before writing the output. When startIdx is
       * clamped to the lookback the longer window's trailing index equals
       * outIdx exactly, so a store hoisted above this would read back the
       * value it had just overwritten whenever the caller aliases outReal
       * over inHigh or inLow.
       */
      trailingFast = (inHigh[i - optInFastPeriod] + inLow[i - optInFastPeriod]) / 2.0;
      trailingSlow = (inHigh[i - optInSlowPeriod] + inLow[i - optInSlowPeriod]) / 2.0;
      outReal[outIdx] = tempReal;
      outIdx = outIdx + 1;
    }
    /* sma.c's re-sum of the previous window, in its order, on each
     * total's own bars.
     */
    if (i <= endIdx && i === fastNext) {
      t0 = trailingFast;
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = i - (optInFastPeriod - 1);
      while (j + 3 < i) {
        t1 += (inHigh[j] + inLow[j]) / 2.0;
        t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
        t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
        t0 += (inHigh[j + 3] + inLow[j + 3]) / 2.0;
        j += 4;
      }
      if (j < i) {
        t1 += (inHigh[j] + inLow[j]) / 2.0;
      }
      if (j + 1 < i) {
        t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
      }
      if (j + 2 < i) {
        t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
      }
      for (j = optInFastPeriod & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumFast = t0 + t1 + (t2 + t3);
      fastNext += fastInterval;
    }
    if (i <= endIdx && i === slowNext) {
      t0 = trailingSlow;
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = i - (optInSlowPeriod - 1);
      while (j + 3 < i) {
        t1 += (inHigh[j] + inLow[j]) / 2.0;
        t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
        t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
        t0 += (inHigh[j + 3] + inLow[j + 3]) / 2.0;
        j += 4;
      }
      if (j < i) {
        t1 += (inHigh[j] + inLow[j]) / 2.0;
      }
      if (j + 1 < i) {
        t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
      }
      if (j + 2 < i) {
        t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
      }
      for (j = optInSlowPeriod & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumSlow = t0 + t1 + (t2 + t3);
      slowNext += slowInterval;
    }
  }
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function aoPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('AO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('AO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('AO', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('AO', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('AO', startIdx, endIdx);
  }
  const guardLookback = aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AO', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('AO', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('AO', 'prices.low', inLow, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('AO', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('AO', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('AO', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = aoImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AO', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * AO measures market momentum as the spread between short and long simple moving
 * averages of the median price. Bill Williams introduced the Awesome Oscillator in
 * *New Trading Dimensions* (1998). It contrasts what the recent bars have done
 * against a longer stretch of the same market, using the bar midpoint rather than
 * the close so that intrabar range, not the settle, drives the reading. Above zero
 * the short window sits higher than the long one and momentum is with the bulls;
 * below zero it is with the bears. It is drawn as a zero-centred histogram, and
 * the readings that get traded are the zero-line crossings, the twin-peaks
 * divergence, and the run of consecutive same-side bars — which is why the sign
 * and the bar-to-bar change matter more than the level. The oscillator is the
 * first leg of Williams' Profitunity system, alongside the Alligator and the
 * Accelerator/Decelerator ([`AC`](https://ta-lib.org/functions/ac)).
 *
 * Formula and more info at
 * [ta-lib.org/functions/ao](https://ta-lib.org/functions/ao).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link aoLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AoOptions}.
 * @returns `begIdx` and the values; see {@link AoResult}. Each output is a view of
 *   its buffer, the caller's or a new one.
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
 * import { ao } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = ao({ high, low }, { fastPeriod: 5, slowPeriod: 34 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`apo`](https://ta-lib.org/functions/apo)
 * @see [`macd`](https://ta-lib.org/functions/macd)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`ppo`](https://ta-lib.org/functions/ppo)
 * @see [`ultosc`](https://ta-lib.org/functions/ultosc)
 */
export function ao(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AoOptions): AoResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('AO', 'prices', prices);
  }
  const o = aoOptionsOf('AO', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('AO', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('AO', 'prices.low', prices.low);
    }
  }
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AO', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('AO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('AO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('AO', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('AO', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('AO', startIdx, endIdx);
  }
  const guardLookback = aoLookbackPositional(optInFastPeriod, optInSlowPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AO', PARAM_RANGES, optInFastPeriod, optInSlowPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('AO', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('AO', 'prices.low', inLow, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('AO', 'outReal', outRealArg, guardOutLen, Float64Array);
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
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('AO', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('AO', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = aoImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInFastPeriod, optInSlowPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AO', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
