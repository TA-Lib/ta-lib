// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KM       Kartik Maheshwari
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120226 KM     Initial Version (#627).
 *  120226 MF,CC  One division per new peak; 4 bars per batch pass (#627).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, ulcerLookbackPositional, ulcerOptionsOf } from '../shared/ulcer.ts';
import type { UlcerOptions, UlcerResult, ulcerLookback } from '../shared/ulcer.ts';

/* Using ulcer_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

/** @internal */
export function ulcerImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let peak = 0;
  let scale = 0;
  let value = 0;
  let drawdown = 0;
  let sumSq = 0;
  let p0 = 0;
  let p1 = 0;
  let p2 = 0;
  let p3 = 0;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  let lookback = 0;
  let today = 0;
  let outIdx = 0;
  let i = 0;
  let j = 0;
  let b = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  outIdx = 0;
  today = startIdx;
  /* 4 bars per pass, each lane with its own peak, scale and sum, scanned in
   * the base's order: the same bits, with 4 independent chains in flight.
   * Every window of a pass is read before any of its outputs is written, and
   * the next pass reads past them, so outReal may alias inReal.
   */
  while (today + 3 <= endIdx) {
    b = today - lookback;
    p0 = inReal[b];
    p1 = inReal[b + 1];
    p2 = inReal[b + 2];
    p3 = inReal[b + 3];
    c0 = 0.0;
    if (p0 !== 0.0) {
      c0 = 100.0 / p0;
    }
    c1 = 0.0;
    if (p1 !== 0.0) {
      c1 = 100.0 / p1;
    }
    c2 = 0.0;
    if (p2 !== 0.0) {
      c2 = 100.0 / p2;
    }
    c3 = 0.0;
    if (p3 !== 0.0) {
      c3 = 100.0 / p3;
    }
    s0 = 0.0;
    s1 = 0.0;
    s2 = 0.0;
    s3 = 0.0;
    for (j = 1; j < optInTimePeriod; j += 1) {
      value = inReal[b + j];
      if (value > p0) {
        p0 = value;
        c0 = 0.0;
        if (p0 !== 0.0) {
          c0 = 100.0 / p0;
        }
      }
      drawdown = (value - p0) * c0;
      s0 += drawdown * drawdown;
      value = inReal[b + j + 1];
      if (value > p1) {
        p1 = value;
        c1 = 0.0;
        if (p1 !== 0.0) {
          c1 = 100.0 / p1;
        }
      }
      drawdown = (value - p1) * c1;
      s1 += drawdown * drawdown;
      value = inReal[b + j + 2];
      if (value > p2) {
        p2 = value;
        c2 = 0.0;
        if (p2 !== 0.0) {
          c2 = 100.0 / p2;
        }
      }
      drawdown = (value - p2) * c2;
      s2 += drawdown * drawdown;
      value = inReal[b + j + 3];
      if (value > p3) {
        p3 = value;
        c3 = 0.0;
        if (p3 !== 0.0) {
          c3 = 100.0 / p3;
        }
      }
      drawdown = (value - p3) * c3;
      s3 += drawdown * drawdown;
    }
    outReal[outIdx] = Math.sqrt(s0 / optInTimePeriod);
    outReal[outIdx + 1] = Math.sqrt(s1 / optInTimePeriod);
    outReal[outIdx + 2] = Math.sqrt(s2 / optInTimePeriod);
    outReal[outIdx + 3] = Math.sqrt(s3 / optInTimePeriod);
    outIdx += 4;
    today += 4;
  }
  while (today <= endIdx) {
    peak = 0.0;
    scale = 0.0;
    sumSq = 0.0;
    for (i = optInTimePeriod; i-- !== 0; ) {
      value = inReal[today - i];
      if (i === optInTimePeriod - 1 || value > peak) {
        peak = value;
        scale = 0.0;
        if (peak !== 0.0) {
          scale = 100.0 / peak;
        }
      }
      drawdown = (value - peak) * scale;
      sumSq += drawdown * drawdown;
    }
    outReal[outIdx++] = Math.sqrt(sumSq / optInTimePeriod);
    today += 1;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function ulcerPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ULCER', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ULCER', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ULCER', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ULCER', startIdx, endIdx);
  }
  const guardLookback = ulcerLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ULCER', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('ULCER', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('ULCER', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ulcerImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULCER', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Peter Martin's Ulcer Index: the root mean square of the percent drawdowns from
 * the highest earlier value in each N-bar window. It reads downside volatility
 * only: 0 while the series keeps making new highs, rising with the depth and the
 * duration of declines; upside swings do not count. The Ulcer Index is the
 * denominator of the Martin ratio (Ulcer Performance Index).
 *
 * Formula and more info at
 * [ta-lib.org/functions/ulcer](https://ta-lib.org/functions/ulcer).
 *
 * **Notes**
 * - **The input is assumed positive.** The highest earlier value in the window is
 *   the divisor. Where it is exactly 0 the bar counts as no drawdown. A series
 *   that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here: a peak near zero is a small divisor and the output can
 *   be very large; no error is returned.
 * - The peak starts over at the first bar of each window, as in Martin's own
 *   computation, so the first value needs N bars. ULCER_ROLL measures each bar
 *   from the high of the N bars ending at it instead, the form StockCharts and
 *   TradingView publish.
 * - Every bar of the window counts in the mean, new highs included.
 * - The result is in percent, between 0 and 100 on positive input: 5 is a
 *   root-mean-square drawdown of 5% of the peak.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link ulcerLookback} is a success with empty outputs.
 *
 * @param real - Input price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link UlcerOptions}.
 * @returns `begIdx` and the values; see {@link UlcerResult}. Each output is a view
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
 * import { ulcer } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = ulcer(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ulcerRoll`](https://ta-lib.org/functions/ulcer_roll)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`sortino`](https://ta-lib.org/functions/sortino)
 */
export function ulcer(real: ArrayLike<number>, options?: UlcerOptions): UlcerResult {
  const o = ulcerOptionsOf('ULCER', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('ULCER', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ULCER', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ULCER', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ULCER', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ULCER', startIdx, endIdx);
  }
  const guardLookback = ulcerLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('ULCER', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('ULCER', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('ULCER', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ulcerImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULCER', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
