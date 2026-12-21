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
 *  090426 MF,CC  Initial version (#370).
 *  092526 MF,CC  #446 exact zero total on a dead volume window.
 *  092626 MF,CC  #446 branch-free zero count.
 *  102326 MF,CC  #554 rare reset, zero run as a mask, output first.
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Single-mode stream alternate (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  121926 MF,CC  Stream divides by the period converted once (#690).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, rvolLookbackPositional, rvolOptionsOf } from '../shared/rvol.ts';
import type { RvolOptions, RvolResult, rvolLookback } from '../shared/rvol.ts';

/** @internal */
export function rvolImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inVolume: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let periodTotal = 0;
  let baseline = 0;
  let todayVolume = 0;
  let trailingVolume = 0;
  let i = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  let runEndIdx = 0;
  let resumInterval = 0;
  let nullRun = 0;
  let liveIn = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* One bar more than a moving average of the same period: today is excluded
   * from its own baseline.
   */
  lookbackTotal = optInTimePeriod;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  trailingIdx = startIdx - lookbackTotal;
  /* sma.c's copy at period 1. */
  if (optInTimePeriod === 1) {
    i = startIdx;
    outIdx = 0;
    if (i <= endIdx) {
      const _wn = endIdx - i + 1;
      const _w1_0 = trailingIdx;
      const _w0_0 = i;
      const _w2_0 = outIdx;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        trailingVolume = inVolume[(_w1_0 + _wk) | 0];
        baseline = trailingVolume;
        todayVolume = inVolume[(_w0_0 + _wk) | 0];
        outReal[(_w2_0 + _wk) | 0] = todayVolume / baseline;
        trailingVolume = inVolume[(_w1_0 + _wk + 1) | 0];
        baseline = trailingVolume;
        todayVolume = inVolume[(_w0_0 + _wk + 1) | 0];
        outReal[(_w2_0 + _wk + 1) | 0] = todayVolume / baseline;
        trailingVolume = inVolume[(_w1_0 + _wk + 2) | 0];
        baseline = trailingVolume;
        todayVolume = inVolume[(_w0_0 + _wk + 2) | 0];
        outReal[(_w2_0 + _wk + 2) | 0] = todayVolume / baseline;
        trailingVolume = inVolume[(_w1_0 + _wk + 3) | 0];
        baseline = trailingVolume;
        todayVolume = inVolume[(_w0_0 + _wk + 3) | 0];
        outReal[(_w2_0 + _wk + 3) | 0] = todayVolume / baseline;
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        trailingVolume = inVolume[(_w1_0 + _wk) | 0];
        baseline = trailingVolume;
        todayVolume = inVolume[(_w0_0 + _wk) | 0];
        outReal[(_w2_0 + _wk) | 0] = todayVolume / baseline;
      }
      i += _wn;
      outIdx += _wn;
      trailingIdx += _wn;
    }
  } else {
    periodTotal = 0.0;
    /* Consecutive zero-volume bars, ending at the last one added. Once they
     * fill a window the total is exactly zero, where add-then-subtract would
     * leave the rounding residue of the volumes that departed, of either sign.
     * The run advances through a mask: as a select or a product gcc compiles
     * it to a branch that mispredicts on scattered zero volumes. The test is
     * fabs(v) <= 0.0 rather than == 0.0: the same result, NaN included, from
     * one flag instead of two.
     */
    nullRun = 0;
    i = trailingIdx;
    while (i < startIdx) {
      periodTotal += inVolume[i];
      liveIn = +(!(Math.abs(inVolume[i]) <= 0.0));
      nullRun = (nullRun + 1) & (liveIn - 1);
      i = i + 1;
    }
    /* Up to the first dead window, sma.c's running sum and re-sum make each
     * baseline bit-identical to the moving average of the same period at the
     * previous bar; another order differs only in the last ulp, so no
     * tolerance can tell the two apart. Each bar steps the total by the bar
     * before it, so the re-sum lands where sma.c's does, one bar back.
     */
    resumInterval = 4096;
    while (resumInterval < ((32 * optInTimePeriod) | 0)) {
      resumInterval <<= 1;
    }
    trailingVolume = inVolume[trailingIdx];
    trailingIdx = trailingIdx + 1;
    todayVolume = inVolume[i];
    i = i + 1;
    outIdx = 0;
    outReal[outIdx] = todayVolume / (periodTotal / optInTimePeriod);
    outIdx = outIdx + 1;
    runEndIdx = startIdx + resumInterval - 1;
    while (i <= endIdx) {
      if (runEndIdx > endIdx) {
        runEndIdx = endIdx;
      }
      while (i <= runEndIdx) {
        periodTotal += todayVolume - trailingVolume;
        liveIn = +(!(Math.abs(todayVolume) <= 0.0));
        nullRun = (nullRun + 1) & (liveIn - 1);
        if (nullRun >= optInTimePeriod) {
          periodTotal = 0.0;
        }
        /* Both reads precede the store: input and output may be one buffer. */
        trailingVolume = inVolume[trailingIdx];
        trailingIdx = trailingIdx + 1;
        baseline = periodTotal / optInTimePeriod;
        todayVolume = inVolume[i];
        i = i + 1;
        outReal[outIdx] = todayVolume / baseline;
        outIdx = outIdx + 1;
      }
      if (i <= endIdx) {
        t0 = trailingVolume;
        t1 = 0.0;
        t2 = 0.0;
        t3 = 0.0;
        j = i - 1 - (optInTimePeriod - 1);
        while (j + 3 < i - 1) {
          t1 += inVolume[j];
          t2 += inVolume[j + 1];
          t3 += inVolume[j + 2];
          t0 += inVolume[j + 3];
          j += 4;
        }
        if (j < i - 1) {
          t1 += inVolume[j];
        }
        if (j + 1 < i - 1) {
          t2 += inVolume[j + 1];
        }
        if (j + 2 < i - 1) {
          t3 += inVolume[j + 2];
        }
        for (j = optInTimePeriod & 3; j > 0; j -= 1) {
          tempReal = t0;
          t0 = t1;
          t1 = t2;
          t2 = t3;
          t3 = tempReal;
        }
        periodTotal = t0 + t1 + (t2 + t3);
        runEndIdx = i + resumInterval - 1;
      }
    }
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function rvolPositional(
  startIdx: number,
  endIdx: number,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('RVOL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('RVOL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('RVOL', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('RVOL', startIdx, endIdx);
  }
  const guardLookback = rvolLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('RVOL', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('RVOL', 'prices.volume', inVolume, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('RVOL', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inVolumeF64 = float64(inVolume);
  let inVolumeBody = inVolumeF64;
  if (outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('RVOL', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = rvolImpl(core, startIdx, endIdx, inVolumeBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('RVOL', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Relative Volume: today's volume as a ratio to the average volume of the bars
 * that came before it. A value of 1 means the bar traded exactly its recent
 * average, above 1 means unusual participation, below 1 means the move is thin.
 * Because the current bar is excluded from its own baseline, a volume spike shows
 * up at full size instead of being diluted by the average it is compared against.
 * Read it as a confirmation filter rather than a direction signal: it says how
 * much conviction is behind a price move, not which way. Breakouts on a high ratio
 * are the ones that tend to follow through; the same breakout near 1 is the one to
 * distrust.
 *
 * Formula and more info at
 * [ta-lib.org/functions/rvol](https://ta-lib.org/functions/rvol).
 *
 * **Notes**
 * - The baseline is the mean of the N bars *preceding* the current one, so RVOL
 *   needs one bar more than a moving average of the same period before it emits a
 *   value.
 * - A window in which every bar traded nothing has a baseline of zero and no
 *   defined ratio: that element is ±Inf, or NaN when the current bar is also zero.
 *   Real volume is non-negative, so this only happens on a dead window — an
 *   instrument that did not trade at all, or a series carrying no volume, such as
 *   a cash-index feed.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link rvolLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `volume`: Volume of
 *   each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link RvolOptions}.
 * @returns `begIdx` and the values; see {@link RvolResult}. Each output is a view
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
 * import { rvol } from 'ta-lib';
 *
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = rvol({ volume }, { timePeriod: 20 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`obv`](https://ta-lib.org/functions/obv)
 * @see [`pvo`](https://ta-lib.org/functions/pvo)
 * @see [`vwma`](https://ta-lib.org/functions/vwma)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 */
export function rvol(prices: { open?: ArrayLike<number> | undefined; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: RvolOptions): RvolResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('RVOL', 'prices', prices);
  }
  const o = rvolOptionsOf('RVOL', options);
  if (o.endIdx === undefined) {
    if (prices.volume == null || typeof prices.volume !== 'object' || !(prices.volume.length >= 1) || !Number.isInteger(prices.volume.length)) {
      requireSeries('RVOL', 'prices.volume', prices.volume);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RVOL', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.volume.length - 1 : o.endIdx;
  const inVolume = prices.volume;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('RVOL', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('RVOL', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('RVOL', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('RVOL', startIdx, endIdx);
  }
  const guardLookback = rvolLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('RVOL', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('RVOL', 'prices.volume', inVolume, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('RVOL', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inVolumeSlot = Array.isArray(inVolume) ? inputSlot(0, inVolume, endIdx + 1) : null;
  const inVolumeF64 = inVolumeSlot === null ? float64(inVolume) : inVolumeSlot;
  if (inVolumeSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inVolumeSlot[i] = inVolume[i];
    }
  }
  let inVolumeBody = inVolumeF64;
  if (outRealArg !== undefined && inVolumeF64 === inVolume && outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('RVOL', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = rvolImpl(core, startIdx, endIdx, inVolumeBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inVolumeSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('RVOL', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
