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
 *  090426 MF,CC  Initial version (#346).
 *  123126 MF,CC  Batch takes each change once for four bars.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, vhfLookbackPositional, vhfOptionsOf } from '../shared/vhf.ts';
import type { VhfOptions, VhfResult, vhfLookback } from '../shared/vhf.ts';

/* Using vhf_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

/** @internal */
export function vhfImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let b = 0;
  let highest = 0;
  let lowest = 0;
  let sumChange = 0;
  let prev = 0;
  let tempReal = 0;
  let x0 = 0;
  let x1 = 0;
  let x2 = 0;
  let d0 = 0;
  let d1 = 0;
  let d2 = 0;
  let sum0 = 0;
  let sum1 = 0;
  let sum2 = 0;
  let sum3 = 0;
  let high0 = 0;
  let high1 = 0;
  let high2 = 0;
  let low0 = 0;
  let low1 = 0;
  let low2 = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 28;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = vhfLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  outIdx = 0;
  today = startIdx;
  /* 4 bars a pass. Each change their windows share is taken once and added to
   * all 4 sums oldest first, as the base adds it: the same bits. From period 4
   * on, today is always a shared bar. A pass reads its windows before it writes
   * their outputs, and the next pass reads past them, so outReal may alias
   * inReal.
   */
  if (optInTimePeriod >= 4) {
    while (today + 3 <= endIdx) {
      b = today - optInTimePeriod + 1;
      x0 = inReal[b];
      x1 = inReal[b + 1];
      x2 = inReal[b + 2];
      d0 = Math.abs(x0 - inReal[b - 1]);
      d1 = Math.abs(x1 - x0);
      d2 = Math.abs(x2 - x1);
      sum0 = d0 + d1 + d2;
      sum1 = d1 + d2;
      sum2 = d2;
      sum3 = 0.0;
      prev = x2;
      highest = inReal[today];
      lowest = highest;
      for (i = b + 3; i <= today; i += 1) {
        tempReal = inReal[i];
        d0 = Math.abs(tempReal - prev);
        prev = tempReal;
        sum0 += d0;
        sum1 += d0;
        sum2 += d0;
        sum3 += d0;
        if (tempReal > highest) {
          highest = tempReal;
        }
        if (tempReal < lowest) {
          lowest = tempReal;
        }
      }
      /* Window k drops the k oldest bars and gains the k newest. */
      high2 = (x2 > highest) ? x2 : highest;
      low2 = (x2 < lowest) ? x2 : lowest;
      high1 = (x1 > high2) ? x1 : high2;
      low1 = (x1 < low2) ? x1 : low2;
      high0 = (x0 > high1) ? x0 : high1;
      low0 = (x0 < low1) ? x0 : low1;
      tempReal = inReal[today + 1];
      d0 = Math.abs(tempReal - prev);
      prev = tempReal;
      sum1 += d0;
      sum2 += d0;
      sum3 += d0;
      if (tempReal > high1) {
        high1 = tempReal;
      }
      if (tempReal < low1) {
        low1 = tempReal;
      }
      if (tempReal > high2) {
        high2 = tempReal;
      }
      if (tempReal < low2) {
        low2 = tempReal;
      }
      if (tempReal > highest) {
        highest = tempReal;
      }
      if (tempReal < lowest) {
        lowest = tempReal;
      }
      tempReal = inReal[today + 2];
      d0 = Math.abs(tempReal - prev);
      prev = tempReal;
      sum2 += d0;
      sum3 += d0;
      if (tempReal > high2) {
        high2 = tempReal;
      }
      if (tempReal < low2) {
        low2 = tempReal;
      }
      if (tempReal > highest) {
        highest = tempReal;
      }
      if (tempReal < lowest) {
        lowest = tempReal;
      }
      tempReal = inReal[today + 3];
      d0 = Math.abs(tempReal - prev);
      prev = tempReal;
      sum3 += d0;
      if (tempReal > highest) {
        highest = tempReal;
      }
      if (tempReal < lowest) {
        lowest = tempReal;
      }
      if (sum0 > 0.0) {
        outReal[outIdx] = (high0 - low0) / sum0;
      } else {
        outReal[outIdx] = 0.0;
      }
      if (sum1 > 0.0) {
        outReal[outIdx + 1] = (high1 - low1) / sum1;
      } else {
        outReal[outIdx + 1] = 0.0;
      }
      if (sum2 > 0.0) {
        outReal[outIdx + 2] = (high2 - low2) / sum2;
      } else {
        outReal[outIdx + 2] = 0.0;
      }
      if (sum3 > 0.0) {
        outReal[outIdx + 3] = (highest - lowest) / sum3;
      } else {
        outReal[outIdx + 3] = 0.0;
      }
      outIdx += 4;
      today += 4;
    }
  }
  while (today <= endIdx) {
    /* The two windows are NOT co-terminal: the extrema span the
     * optInTimePeriod newest closes, while the optInTimePeriod changes reach
     * one bar further back. That is what makes the lookback optInTimePeriod
     * rather than optInTimePeriod-1.
     */
    highest = inReal[today];
    lowest = highest;
    prev = highest;
    sumChange = 0.0;
    for (i = optInTimePeriod; i >= 0; i -= 1) {
      tempReal = inReal[today - i];
      if (i < optInTimePeriod) {
        sumChange += Math.abs(tempReal - prev);
        if (tempReal > highest) {
          highest = tempReal;
        }
        if (tempReal < lowest) {
          lowest = tempReal;
        }
      }
      prev = tempReal;
    }
    /* A fresh sum of non-negative magnitudes is exactly zero only on an
     * exactly flat window, which forces highest-lowest to zero too. Guard on
     * exact zero, never an epsilon band: a band carries the quote unit and
     * zeroes the filter for anything priced under it (issue #253).
     */
    if (sumChange > 0.0) {
      outReal[outIdx] = (highest - lowest) / sumChange;
    } else {
      outReal[outIdx] = 0.0;
    }
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function vhfPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VHF', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VHF', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('VHF', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VHF', startIdx, endIdx);
  }
  const guardLookback = vhfLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VHF', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('VHF', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('VHF', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('VHF', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vhfImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VHF', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Vertical Horizontal Filter: Adam White's trend-versus-range filter, the range a
 * window covered divided by the path it actually travelled. Bounded in \[0,1].
 * Values near 1 mean the market covered most of its path in one direction
 * (trending); values near 0 mean it retraced repeatedly and went nowhere (choppy).
 * Like ADX it measures trend *strength*, not direction, but it uses no smoothing
 * and carries no recursion. A common use is regime selection: run trend-following
 * logic while VHF is high, oscillator logic while it is low.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vhf](https://ta-lib.org/functions/vhf).
 *
 * **Notes**
 * - A window whose closes are all identical has no vertical movement and no
 *   horizontal movement. VHF reports 0 there. Other libraries differ: Tulip
 *   Indicators leaves the division unguarded and emits NaN, pandas-ta-classic
 *   perturbs the numerator and emits +Inf.
 * - Adam White later described an 18-bar VHF smoothed by a 6-bar moving average.
 *   That variant is not implemented here; apply a moving average to `outReal` to
 *   obtain it.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link vhfLookback} is a success with empty outputs.
 *
 * @param real - Source price/value series, canonically the close.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link VhfOptions}.
 * @returns `begIdx` and the values; see {@link VhfResult}. Each output is a view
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
 * import { vhf } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = vhf(series, { timePeriod: 28 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`adx`](https://ta-lib.org/functions/adx)
 * @see [`cmo`](https://ta-lib.org/functions/cmo)
 * @see [`cmou`](https://ta-lib.org/functions/cmou)
 */
export function vhf(real: ArrayLike<number>, options?: VhfOptions): VhfResult {
  const o = vhfOptionsOf('VHF', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('VHF', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VHF', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('VHF', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('VHF', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('VHF', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('VHF', startIdx, endIdx);
  }
  const guardLookback = vhfLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VHF', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('VHF', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('VHF', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('VHF', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = vhfImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('VHF', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
