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
 *  092226 MF,CC  Initial version (#431).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, keepScratch, returnInput, scratchF64 } from '../../runtime/scratch.ts';
import { percentrankPositional } from '../batch/percentrank.ts';
import { rocpPositional } from '../batch/rocp.ts';
import { rsiLookbackPositional } from '../shared/rsi.ts';
import { rsiPositional } from '../batch/rsi.ts';
import { PARAM_RANGES, crsiLookbackPositional, crsiOptionsOf } from '../shared/crsi.ts';
import type { CrsiOptions, CrsiResult, crsiLookback } from '../shared/crsi.ts';

let crsi_tempRSI_slot: Float64Array | null = null;
let crsi_tempStreak_slot: Float64Array | null = null;
let crsi_tempStreakRSI_slot: Float64Array | null = null;

/** @internal */
export function crsiImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInStreakPeriod: number,
  optInRankPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let tempRSI!: Float64Array;
  let tempStreak!: Float64Array;
  let tempStreakRSI!: Float64Array;
  let lookbackTotal = 0;
  let anchorIdx = 0;
  let today = 0;
  let outIdx = 0;
  let i = 0;
  let offsetRSI = 0;
  let offsetStreak = 0;
  const tempBegIdx = new MInteger();
  const rsiNb = new MInteger();
  const streakNb = new MInteger();
  const rocNb = new MInteger();
  let prevClose = 0;
  let close = 0;
  let streak = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 3;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInStreakPeriod === Core.INTEGER_DEFAULT) {
    optInStreakPeriod = 2;
  } else if (optInStreakPeriod < 2 || optInStreakPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInRankPeriod === Core.INTEGER_DEFAULT) {
    optInRankPeriod = 100;
  } else if (optInRankPeriod < 2 || optInRankPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = crsiLookbackPositional(optInTimePeriod, optInStreakPeriod, optInRankPeriod, core);
  if (lookbackTotal > endIdx) {
    return RetCode.SUCCESS;
  }
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Both RSI legs start on the bar lookbackTotal before startIdx (the streak,
   * a difference, one bar later), so the leg with the shorter lookback warms
   * up over the spare bars instead of starting cold at its own lookback.
   */
  anchorIdx = startIdx - lookbackTotal;
  tempStreak = scratchF64(crsi_tempStreak_slot, endIdx - anchorIdx);
  crsi_tempStreak_slot = null;
  tempRSI = scratchF64(crsi_tempRSI_slot, endIdx - anchorIdx - rsiLookbackPositional(optInTimePeriod, core) + 1);
  crsi_tempRSI_slot = null;
  tempStreakRSI = scratchF64(crsi_tempStreakRSI_slot, endIdx - anchorIdx - rsiLookbackPositional(optInStreakPeriod, core));
  crsi_tempStreakRSI_slot = null;
  streak = 0.0;
  prevClose = inReal[anchorIdx];
  outIdx = 0;
  today = anchorIdx + 1;
  while (today <= endIdx) {
    close = inReal[today];
    if (close > prevClose) {
      streak = (streak > 0.0) ? streak + 1.0 : 1.0;
    } else if (close < prevClose) {
      streak = (streak < 0.0) ? streak - 1.0 : -1.0;
    } else {
      streak = 0.0;
    }
    tempStreak[outIdx++] = streak;
    prevClose = close;
    today += 1;
  }
  const _xr0 = rsiPositional(0, outIdx - 1, tempStreak, optInStreakPeriod, tempStreakRSI, core);
  tempBegIdx.value = _xr0.begIdx;
  streakNb.value = _xr0.count;
  const _xr1 = rsiPositional(anchorIdx + rsiLookbackPositional(optInTimePeriod, core), endIdx, inReal, optInTimePeriod, tempRSI, core);
  tempBegIdx.value = _xr1.begIdx;
  rsiNb.value = _xr1.count;
  /* The streak is consumed: its buffer holds the returns. */
  const _xr2 = rocpPositional(startIdx - optInRankPeriod, endIdx, inReal, 1, tempStreak, core);
  tempBegIdx.value = _xr2.begIdx;
  rocNb.value = _xr2.count;
  const _xr3 = percentrankPositional(0, rocNb.value - 1, tempStreak, optInRankPeriod, outReal, core);
  outBegIdx.value = _xr3.begIdx;
  outNBElement.value = _xr3.count;
  offsetRSI = rsiNb.value - outNBElement.value;
  offsetStreak = streakNb.value - outNBElement.value;
  for (i = 0; i < outNBElement.value; i += 1) {
    outReal[i] = (tempRSI[i + offsetRSI] + tempStreakRSI[i + offsetStreak] + outReal[i]) / 3.0;
  }
  crsi_tempStreak_slot = keepScratch(crsi_tempStreak_slot, tempStreak);
  crsi_tempRSI_slot = keepScratch(crsi_tempRSI_slot, tempRSI);
  crsi_tempStreakRSI_slot = keepScratch(crsi_tempStreakRSI_slot, tempStreakRSI);
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function crsiPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInStreakPeriod: number,
  optInRankPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CRSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CRSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CRSI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInStreakPeriod !== 'number' || (optInStreakPeriod | 0) !== optInStreakPeriod) {
    optInStreakPeriod = requireInt32('CRSI', 'streakPeriod', optInStreakPeriod);
  }
  if (optInStreakPeriod === 0) {
    optInStreakPeriod = 0;
  }
  if (typeof optInRankPeriod !== 'number' || (optInRankPeriod | 0) !== optInRankPeriod) {
    optInRankPeriod = requireInt32('CRSI', 'rankPeriod', optInRankPeriod);
  }
  if (optInRankPeriod === 0) {
    optInRankPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CRSI', startIdx, endIdx);
  }
  const guardLookback = crsiLookbackPositional(optInTimePeriod, optInStreakPeriod, optInRankPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CRSI', PARAM_RANGES, optInTimePeriod, optInStreakPeriod, optInRankPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('CRSI', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('CRSI', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('CRSI', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = crsiImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInStreakPeriod, optInRankPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CRSI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Connors RSI: a 0 to 100 oscillator, the plain average of three short-term
 * momentum readings on that same scale. The first is Wilder's RSI of the closes
 * over `timePeriod` bars. The second is an RSI over `streakPeriod` bars of the
 * up/down streak, the signed length of the current run of higher or lower closes
 * (+3 after three higher closes in a row, -2 after two lower ones); an unchanged
 * close resets the streak to 0. The third is the percent rank of the bar's one-bar
 * return, (close - previous close) / previous close, among the `rankPeriod`
 * returns before it: the percentage of them strictly below it. High readings mark
 * a short-term overbought market and low readings an oversold one.
 *
 * Formula and more info at
 * [ta-lib.org/functions/crsi](https://ta-lib.org/functions/crsi).
 *
 * **Notes**
 * - CRSI has no unstable period of its own: both RSI legs take `FuncUnstId.RSI`.
 *   They start warming up on the first bar the call reads (the streak's RSI one
 *   bar later, the streak being a change), so a leg that needs fewer bars than the
 *   lookback warms up over the spare ones.
 * - **The input is assumed positive.** A close of 0 makes the next bar's one-bar
 *   return, which the percent-rank leg ranks, 0 in place of a division by zero,
 *   and a negative close reverses the sign of that return; no error is returned.
 * - Finite input is a precondition. A NaN close does not propagate: the output
 *   stays finite and no error is reported, but the values that follow it are
 *   wrong.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link crsiLookback} is a success with empty outputs.
 *
 * @param real - Close price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CrsiOptions}.
 * @returns `begIdx` and the values; see {@link CrsiResult}. Each output is a view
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
 * import { crsi } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = crsi(series, {
 *   timePeriod: 3,
 *   streakPeriod: 2,
 *   rankPeriod: 100,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`rsi`](https://ta-lib.org/functions/rsi)
 * @see [`percentrank`](https://ta-lib.org/functions/percentrank)
 * @see [`stochrsi`](https://ta-lib.org/functions/stochrsi)
 */
export function crsi(real: ArrayLike<number>, options?: CrsiOptions): CrsiResult {
  const o = crsiOptionsOf('CRSI', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('CRSI', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInStreakPeriod = orDefault(o.streakPeriod, Core.INTEGER_DEFAULT);
  let optInRankPeriod = orDefault(o.rankPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CRSI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CRSI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CRSI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CRSI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInStreakPeriod !== 'number' || (optInStreakPeriod | 0) !== optInStreakPeriod) {
    optInStreakPeriod = requireInt32('CRSI', 'streakPeriod', optInStreakPeriod);
  }
  if (optInStreakPeriod === 0) {
    optInStreakPeriod = 0;
  }
  if (typeof optInRankPeriod !== 'number' || (optInRankPeriod | 0) !== optInRankPeriod) {
    optInRankPeriod = requireInt32('CRSI', 'rankPeriod', optInRankPeriod);
  }
  if (optInRankPeriod === 0) {
    optInRankPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CRSI', startIdx, endIdx);
  }
  const guardLookback = crsiLookbackPositional(optInTimePeriod, optInStreakPeriod, optInRankPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CRSI', PARAM_RANGES, optInTimePeriod, optInStreakPeriod, optInRankPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('CRSI', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('CRSI', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('CRSI', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = crsiImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInStreakPeriod, optInRankPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CRSI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
