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
 *  110726 MF,CC  Initial version (#572).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, sortinoLookbackPositional, sortinoOptionsOf } from '../shared/sortino.ts';
import type { SortinoOptions, SortinoResult, sortinoLookback } from '../shared/sortino.ts';

/** @internal */
export function sortinoImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInMAR: number,
  optInAnnualization: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let periodTotal = 0;
  let downTotal = 0;
  let absTotal = 0;
  let peakDown = 0;
  let peakAbs = 0;
  let windowTotal = 0;
  let windowDown = 0;
  let windowAbs = 0;
  let price = 0;
  let prevPrice = 0;
  let trailingPrevPrice = 0;
  let windowPrevPrice = 0;
  let ret = 0;
  let dev = 0;
  let invPeriod = 0;
  let sqrtAnnual = 0;
  let excess = 0;
  let ratio = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let windowStart = 0;
  let barsSinceReseed = 0;
  let nbBelow = 0;
  let nbAbove = 0;
  let windowBelow = 0;
  let windowAbove = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAR === Core.REAL_DEFAULT) {
    optInMAR = 0.0;
  } else if ((optInMAR = +optInMAR, !(optInMAR >= Core.REAL_MIN && optInMAR <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (optInAnnualization === Core.REAL_DEFAULT) {
    optInAnnualization = 252.0;
  } else if ((optInAnnualization = +optInAnnualization, !(optInAnnualization >= 0e0 && optInAnnualization <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx < optInTimePeriod) {
    startIdx = optInTimePeriod;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  invPeriod = 1.0 / optInTimePeriod;
  sqrtAnnual = Math.sqrt(optInAnnualization);
  /* The window holds the returns of the bars after trailingIdx up to i; a
   * bar's return reads the price before it. A return needs a non-zero base
   * price and nothing more: a zero base gives a zero return.
   *
   * The counts of returns below and above the MAR are exact, so they, not
   * the running sums, decide when the window has no downside.
   */
  trailingIdx = startIdx - optInTimePeriod;
  prevPrice = inReal[trailingIdx];
  periodTotal = 0.0;
  downTotal = 0.0;
  absTotal = 0.0;
  nbBelow = 0;
  nbAbove = 0;
  for (j = trailingIdx + 1; j < startIdx; j += 1) {
    price = inReal[j];
    ret = 0.0;
    if (prevPrice !== 0.0) {
      ret = (price - prevPrice) / prevPrice;
    }
    prevPrice = price;
    periodTotal += ret;
    absTotal += Math.abs(ret);
    dev = ret - optInMAR;
    if (dev < 0.0) {
      downTotal += dev * dev;
      nbBelow += 1;
    } else {
      nbAbove += +(dev > 0.0);
    }
  }
  i = startIdx;
  outIdx = 0;
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  peakDown = downTotal;
  peakAbs = absTotal;
  do {
    price = inReal[i];
    ret = 0.0;
    if (prevPrice !== 0.0) {
      ret = (price - prevPrice) / prevPrice;
    }
    prevPrice = price;
    periodTotal += ret;
    absTotal += Math.abs(ret);
    dev = ret - optInMAR;
    if (dev < 0.0) {
      downTotal += dev * dev;
      nbBelow += 1;
    } else {
      nbAbove += +(dev > 0.0);
    }
    peakDown = (downTotal > peakDown) ? downTotal : peakDown;
    peakAbs = (absTotal > peakAbs) ? absTotal : peakAbs;
    windowTotal = periodTotal;
    windowDown = downTotal;
    windowAbs = absTotal;
    windowBelow = nbBelow;
    windowAbove = nbAbove;
    /* inReal and outReal may be the same buffer, and the trailing prices
     * sit in slots the output reaches: every read of the window happens
     * before this bar's write.
     */
    trailingPrevPrice = inReal[trailingIdx];
    trailingIdx += 1;
    price = inReal[trailingIdx];
    ret = 0.0;
    if (trailingPrevPrice !== 0.0) {
      ret = (price - trailingPrevPrice) / trailingPrevPrice;
    }
    periodTotal -= ret;
    absTotal -= Math.abs(ret);
    dev = ret - optInMAR;
    if (dev < 0.0) {
      downTotal -= dev * dev;
      nbBelow -= 1;
    } else if (dev > 0.0) {
      nbAbove -= 1;
    }
    /* Rebuild when the downside sum, or the sum of absolute returns, has
     * shrunk below 1% of the largest one held since the last rebuild, or at
     * least every 32 windows. The rounding a running sum carries scales
     * with that peak, so once a large return leaves, the mean or the
     * divisor can be all rounding.
     */
    barsSinceReseed -= 1;
    if (windowDown < 0.01 * peakDown || windowAbs < 0.01 * peakAbs || barsSinceReseed <= 0) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      windowStart = i - optInTimePeriod + 1;
      windowPrevPrice = inReal[windowStart - 1];
      windowTotal = 0.0;
      windowDown = 0.0;
      windowAbs = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        price = inReal[j];
        ret = 0.0;
        if (windowPrevPrice !== 0.0) {
          ret = (price - windowPrevPrice) / windowPrevPrice;
        }
        windowPrevPrice = price;
        windowTotal += ret;
        windowAbs += Math.abs(ret);
        dev = ret - optInMAR;
        if (dev < 0.0) {
          windowDown += dev * dev;
        }
      }
      peakDown = windowDown;
      peakAbs = windowAbs;
      /* Re-remove the trailing return so the carried state matches the
       * path without a rebuild; the counts never drift.
       */
      price = inReal[windowStart];
      ret = 0.0;
      if (inReal[windowStart - 1] !== 0.0) {
        ret = (price - inReal[windowStart - 1]) / inReal[windowStart - 1];
      }
      periodTotal = windowTotal - ret;
      absTotal = windowAbs - Math.abs(ret);
      downTotal = windowDown;
      dev = ret - optInMAR;
      if (dev < 0.0) {
        downTotal -= dev * dev;
      }
    }
    /* No downside is the plain quotient (ruled on #572): the mean excess
     * is then positive exactly when some return beats the MAR, giving
     * +Inf, and zero when every return equals it, giving NaN. The count
     * stands in for the mean so rounding cannot flip either case.
     * Annualize the per-bar ratio last, so an annualization of 1 is that
     * ratio bit for bit.
     */
    excess = windowTotal * invPeriod - optInMAR;
    if (windowBelow === 0) {
      windowDown = 0.0;
      excess = windowAbove;
    }
    ratio = excess / Math.sqrt(windowDown * invPeriod);
    outReal[outIdx++] = sqrtAnnual * ratio;
    i += 1;
  } while (i <= endIdx);
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function sortinoPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAR: number,
  optInAnnualization: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SORTINO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SORTINO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SORTINO', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMAR !== 'number') {
    optInMAR = requireReal('SORTINO', 'mar', optInMAR);
  }
  if (typeof optInAnnualization !== 'number') {
    optInAnnualization = requireReal('SORTINO', 'annualization', optInAnnualization);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SORTINO', startIdx, endIdx);
  }
  const guardLookback = sortinoLookbackPositional(optInTimePeriod, optInMAR, optInAnnualization, core);
  if (guardLookback < 0) {
    throw rejectedParams('SORTINO', PARAM_RANGES, optInTimePeriod, optInMAR, optInAnnualization);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('SORTINO', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('SORTINO', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('SORTINO', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = sortinoImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInMAR, optInAnnualization, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SORTINO', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * The rolling Sortino ratio: the mean return in excess of a minimum acceptable
 * return (MAR), divided by the downside deviation, over a trailing window, scaled
 * to a year. It is the Sharpe ratio with upside volatility taken out of the
 * denominator: only returns below the MAR count as risk. Above 0 the window's
 * returns beat the MAR on average; the larger the value, the more return per unit
 * of downside.
 *
 * Formula and more info at
 * [ta-lib.org/functions/sortino](https://ta-lib.org/functions/sortino).
 *
 * **Notes**
 * - The downside deviation divides by the full window `n`: a return above the MAR
 *   counts in `n` and adds zero to the sum. This is the definition of Sortino and
 *   Price (1994) and the divisor of Bacon's worked example; dividing by `n−1`, or
 *   by the number of returns below the MAR, gives a different value.
 * - The mean is arithmetic, not compounded.
 * - A window with no return below the MAR has no downside: the result is +Inf, and
 *   NaN when every return equals the MAR. In a rising market this is common. With
 *   an annualization of 0 it is NaN there and 0 elsewhere.
 * - The MAR is per bar, in the same unit as the returns. For an annual rate `R`,
 *   pass `(1+R)^(1/A) − 1`, where `A` is the annualization; it is not
 *   de-annualized for you.
 * - An annualization of 1 gives the raw per-bar ratio.
 * - **The input is assumed positive.** The previous price is each return's
 *   divisor. Where it is exactly 0 the return counts as 0; no error is returned. A
 *   series that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link sortinoLookback} is a success with empty outputs.
 *
 * @param real - The price series; its returns are computed internally.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link SortinoOptions}.
 * @returns `begIdx` and the values; see {@link SortinoResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { sortino } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = sortino(series, {
 *   timePeriod: 20,
 *   mar: 0,
 *   annualization: 252,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`sharpe`](https://ta-lib.org/functions/sharpe)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 * @see [`var_`](https://ta-lib.org/functions/var)
 * @see [`rocp`](https://ta-lib.org/functions/rocp)
 */
export function sortino(real: ArrayLike<number>, options?: SortinoOptions): SortinoResult {
  const o = sortinoOptionsOf('SORTINO', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('SORTINO', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInMAR = orDefault(o.mar, Core.REAL_DEFAULT);
  let optInAnnualization = orDefault(o.annualization, Core.REAL_DEFAULT);
  const core = coreOf('SORTINO', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('SORTINO', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('SORTINO', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('SORTINO', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInMAR !== 'number') {
    optInMAR = requireReal('SORTINO', 'mar', optInMAR);
  }
  if (typeof optInAnnualization !== 'number') {
    optInAnnualization = requireReal('SORTINO', 'annualization', optInAnnualization);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('SORTINO', startIdx, endIdx);
  }
  const guardLookback = sortinoLookbackPositional(optInTimePeriod, optInMAR, optInAnnualization, core);
  if (guardLookback < 0) {
    throw rejectedParams('SORTINO', PARAM_RANGES, optInTimePeriod, optInMAR, optInAnnualization);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('SORTINO', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('SORTINO', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('SORTINO', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = sortinoImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, optInMAR, optInAnnualization, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('SORTINO', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
