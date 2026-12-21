// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  072026 MF,CC  First version (#131).
 *  080926 MF,CC  Allow period of 1. Just copy input into output.
 *  092526 MF,CC  #446 exact zero sums on a dead volume window.
 *  092626 MF,CC  #446 branch-free zero count.
 *  102326 MF,CC  #554 rare reset.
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
import { PARAM_RANGES, vwmaLookbackPositional, vwmaOptionsOf } from '../shared/vwma.ts';
import type { VwmaOptions, VwmaResult, vwmaLookback } from '../shared/vwma.ts';

/** @internal */
export function vwmaImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  inVolume: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sumPV = 0;
  let sumV = 0;
  let tempReal = 0;
  let trailingPV = 0;
  let trailingVolume = 0;
  let i = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let j = 0;
  let runEndIdx = 0;
  let resumInterval = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let u0 = 0;
  let u1 = 0;
  let u2 = 0;
  let u3 = 0;
  let zeroCount = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = (optInTimePeriod - 1);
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
  /* No smoothing at period of 1: the output is a copy of the input
   * (same convention as TA_MA for every MAType). Explicit because
   * (P*V)/V round-trips only ~97% of the time in IEEE double, and
   * because a lone zero volume must give the price, not NaN.
   */
  if (optInTimePeriod === 1) {
    outBegIdx.value = startIdx;
    outIdx = 0;
    i = startIdx;
    if (i <= endIdx) {
      const _wn = endIdx - i + 1;
      const _w1_0 = outIdx;
      const _w0_0 = i;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
        outReal[(_w1_0 + _wk + 1) | 0] = inReal[(_w0_0 + _wk + 1) | 0];
        outReal[(_w1_0 + _wk + 2) | 0] = inReal[(_w0_0 + _wk + 2) | 0];
        outReal[(_w1_0 + _wk + 3) | 0] = inReal[(_w0_0 + _wk + 3) | 0];
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
      }
      i += _wn;
      outIdx += _wn;
    }
    outNBElement.value = outIdx;
    return RetCode.SUCCESS;
  }
  /* Add-up the initial period, except for the last value.
   *
   * The price*volume product is kept in its own statement so no compiler may
   * contract it into an FMA: that would make this function disagree with the
   * Rust/Java backends under the cross-language bitwise gate, and with the
   * two-TA_SMA composite reference.
   */
  sumPV = 0.0;
  sumV = 0.0;
  trailingIdx = startIdx - lookbackTotal;
  /* Zero-volume bars in the window. Once they fill it both sums are exactly
   * zero, where add-then-subtract would leave the rounding residue of the bars
   * that departed, of either sign. The test is fabs(v) <= 0.0 rather than
   * == 0.0: the same result, NaN included, from one flag instead of two.
   */
  zeroCount = 0;
  i = trailingIdx;
  if (optInTimePeriod > 1) {
    while (i < startIdx) {
      tempReal = inReal[i] * inVolume[i];
      sumPV += tempReal;
      sumV += inVolume[i];
      zeroCount += +(Math.abs(inVolume[i]) <= 0.0);
      i = i + 1;
    }
  }
  /* Proceed with the calculation for the requested range.
   * Note that this algorithm allows the inReal and
   * outReal to be the same buffer.
   *
   * Up to the first dead window, sma.c's running-sum order is what makes
   * this bit-identical to SMA(inReal*inVolume)/SMA(inVolume). The leaving
   * values start at 0.0, so the first step is the exact add that ends
   * sma.c's seed.
   */
  trailingPV = 0.0;
  trailingVolume = 0.0;
  outIdx = 0;
  resumInterval = 4096;
  while (resumInterval < ((32 * optInTimePeriod) | 0)) {
    resumInterval <<= 1;
  }
  runEndIdx = startIdx + resumInterval - 1;
  while (i <= endIdx) {
    if (runEndIdx > endIdx) {
      runEndIdx = endIdx;
    }
    while (i <= runEndIdx) {
      tempReal = inReal[i] * inVolume[i];
      sumPV += tempReal - trailingPV;
      sumV += inVolume[i] - trailingVolume;
      zeroCount += +(Math.abs(inVolume[i]) <= 0.0);
      i = i + 1;
      /* Read the trailing values before writing the output, since the caller
       * may pass the same buffer for an input and the output.
       */
      trailingVolume = inVolume[trailingIdx];
      trailingPV = inReal[trailingIdx] * trailingVolume;
      /* Each branch writes its own output: a branch that only zeroes the sums
       * is if-converted into a mask on their dependency chain, hint or not.
       */
      if (zeroCount >= optInTimePeriod) {
        /* Zero only the sums: the departing bar still leaves through
         * trailingPV on the next step, and a non-finite price times its zero
         * volume is NaN, not zero.
         */
        sumPV = 0.0;
        sumV = 0.0;
        outReal[outIdx] = sumPV / optInTimePeriod / (sumV / optInTimePeriod);
      } else {
        outReal[outIdx] = sumPV / optInTimePeriod / (sumV / optInTimePeriod);
      }
      zeroCount -= +(Math.abs(trailingVolume) <= 0.0);
      trailingIdx = trailingIdx + 1;
      outIdx = outIdx + 1;
    }
    /* sma.c's re-sum of each sum's previous window, in its order. */
    if (i <= endIdx) {
      t0 = trailingPV;
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = i - lookbackTotal;
      while (j + 3 < i) {
        tempReal = inReal[j] * inVolume[j];
        t1 += tempReal;
        tempReal = inReal[j + 1] * inVolume[j + 1];
        t2 += tempReal;
        tempReal = inReal[j + 2] * inVolume[j + 2];
        t3 += tempReal;
        tempReal = inReal[j + 3] * inVolume[j + 3];
        t0 += tempReal;
        j += 4;
      }
      if (j < i) {
        tempReal = inReal[j] * inVolume[j];
        t1 += tempReal;
      }
      if (j + 1 < i) {
        tempReal = inReal[j + 1] * inVolume[j + 1];
        t2 += tempReal;
      }
      if (j + 2 < i) {
        tempReal = inReal[j + 2] * inVolume[j + 2];
        t3 += tempReal;
      }
      for (j = optInTimePeriod & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumPV = t0 + t1 + (t2 + t3);
      u0 = trailingVolume;
      u1 = 0.0;
      u2 = 0.0;
      u3 = 0.0;
      j = i - lookbackTotal;
      while (j + 3 < i) {
        u1 += inVolume[j];
        u2 += inVolume[j + 1];
        u3 += inVolume[j + 2];
        u0 += inVolume[j + 3];
        j += 4;
      }
      if (j < i) {
        u1 += inVolume[j];
      }
      if (j + 1 < i) {
        u2 += inVolume[j + 1];
      }
      if (j + 2 < i) {
        u3 += inVolume[j + 2];
      }
      for (j = optInTimePeriod & 3; j > 0; j -= 1) {
        tempReal = u0;
        u0 = u1;
        u1 = u2;
        u2 = u3;
        u3 = tempReal;
      }
      sumV = u0 + u1 + (u2 + u3);
      runEndIdx = i + resumInterval - 1;
    }
  }
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function vwmaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VWMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VWMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('VWMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VWMA', startIdx, endIdx);
  }
  const guardLookback = vwmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VWMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('VWMA', 'real', inReal, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('VWMA', 'prices.volume', inVolume, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('VWMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  const inVolumeF64 = float64(inVolume);
  let inRealBody = inRealF64;
  let inVolumeBody = inVolumeF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('VWMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  if (outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('VWMA', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vwmaImpl(core, startIdx, endIdx, inRealBody, inVolumeBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VWMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Volume Weighted Moving Average: the mean price over a trailing window of
 * `timePeriod` bars, each bar weighted by its own volume. Heavily traded bars pull
 * the average toward their price; quiet bars barely move it. Read like any moving
 * average — price above is strength, below is weakness. Against a plain
 * [`SMA`](https://ta-lib.org/functions/sma) of the same window it leads on
 * high-volume moves and lags on low-volume drift, so the gap between the two lines
 * measures how volume-confirmed a move is. It has no attributable inventor —
 * charting-package folklore — and every published definition agrees, so there is
 * no competing variant.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vwma](https://ta-lib.org/functions/vwma).
 *
 * **Notes**
 * - A period of 1 performs no smoothing: the output is a copy of the input,
 *   whatever the volume.
 * - Volume is expected to be non-negative. Individual zero-volume bars are fine: a
 *   bar that did not trade simply carries no weight, and the average stays well
 *   defined as long as some bar in the window has volume. At a period of 2 or
 *   more, a window in which *every* volume is zero has no weights at all; the
 *   weighted mean is then undefined and that element is NaN, as it is in every
 *   other implementation. Series carrying no volume on any bar, such as cash-index
 *   feeds, are outside what a volume-weighted average can describe — use SMA or
 *   WMA there.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link vwmaLookback} is a success with empty outputs.
 *
 * @param real - Source price series, close by convention.
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `volume`: Volume of
 *   each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link VwmaOptions}.
 * @returns `begIdx` and the values; see {@link VwmaResult}. Each output is a view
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
 * import { vwma } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = vwma(series, { volume }, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`wma`](https://ta-lib.org/functions/wma)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`obv`](https://ta-lib.org/functions/obv)
 */
export function vwma(real: ArrayLike<number>, prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: VwmaOptions): VwmaResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('VWMA', 'prices', prices);
  }
  const o = vwmaOptionsOf('VWMA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('VWMA', 'real', real);
    }
    if (prices.volume == null || typeof prices.volume !== 'object' || !(prices.volume.length >= 1) || !Number.isInteger(prices.volume.length)) {
      requireSeries('VWMA', 'prices.volume', prices.volume);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VWMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const inVolume = prices.volume;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VWMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VWMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('VWMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VWMA', startIdx, endIdx);
  }
  const guardLookback = vwmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VWMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('VWMA', 'real', inReal, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('VWMA', 'prices.volume', inVolume, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('VWMA', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  const inVolumeSlot = Array.isArray(inVolume) ? inputSlot(1, inVolume, endIdx + 1) : null;
  const inVolumeF64 = inVolumeSlot === null ? float64(inVolume) : inVolumeSlot;
  if (inVolumeSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inVolumeSlot[i] = inVolume[i];
    }
  }
  let inRealBody = inRealF64;
  let inVolumeBody = inVolumeF64;
  if (outRealArg !== undefined && inRealF64 === inReal && outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('VWMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  if (outRealArg !== undefined && inVolumeF64 === inVolume && outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('VWMA', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vwmaImpl(core, startIdx, endIdx, inRealBody, inVolumeBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  returnInput(1, inVolumeSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VWMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
