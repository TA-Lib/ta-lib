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
 *  092926 MF,CC  Initial version (#469).
 *  123126 MF,CC  Batch takes each true range once for four bars.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, choptrLookbackPositional, choptrOptionsOf } from '../shared/choptr.ts';
import type { ChoptrOptions, ChoptrResult, choptrLookback } from '../shared/choptr.ts';

/* Using choptr_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

/** @internal */
export function choptrImpl(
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
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let b = 0;
  let highest = 0;
  let lowest = 0;
  let sumTR = 0;
  let logPeriod = 0;
  let tempHT = 0;
  let tempLT = 0;
  let prevClose = 0;
  let trueHigh = 0;
  let trueLow = 0;
  let tr0 = 0;
  let tr1 = 0;
  let tr2 = 0;
  let hi0 = 0;
  let hi1 = 0;
  let hi2 = 0;
  let lo0 = 0;
  let lo1 = 0;
  let lo2 = 0;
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
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = choptrLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  logPeriod = Math.log10(optInTimePeriod);
  outIdx = 0;
  today = startIdx;
  /* 4 bars a pass. Each bar their windows share gives one true range, added to
   * all 4 sums oldest first, as the base adds it: the same bits. From period 4
   * on, today is always a shared bar. A pass reads its windows before it writes
   * their outputs, and the next pass reads past them, so outReal may alias an
   * input.
   */
  if (optInTimePeriod >= 4) {
    while (today + 3 <= endIdx) {
      b = today - optInTimePeriod + 1;
      prevClose = inClose[b - 1];
      tempHT = inHigh[b];
      tempLT = inLow[b];
      trueHigh = tempHT;
      if (prevClose > trueHigh) {
        trueHigh = prevClose;
      }
      trueLow = tempLT;
      if (prevClose < trueLow) {
        trueLow = prevClose;
      }
      prevClose = inClose[b];
      tr0 = trueHigh - trueLow;
      hi0 = trueHigh;
      lo0 = trueLow;
      tempHT = inHigh[b + 1];
      tempLT = inLow[b + 1];
      trueHigh = tempHT;
      if (prevClose > trueHigh) {
        trueHigh = prevClose;
      }
      trueLow = tempLT;
      if (prevClose < trueLow) {
        trueLow = prevClose;
      }
      prevClose = inClose[b + 1];
      tr1 = trueHigh - trueLow;
      hi1 = trueHigh;
      lo1 = trueLow;
      tempHT = inHigh[b + 2];
      tempLT = inLow[b + 2];
      trueHigh = tempHT;
      if (prevClose > trueHigh) {
        trueHigh = prevClose;
      }
      trueLow = tempLT;
      if (prevClose < trueLow) {
        trueLow = prevClose;
      }
      prevClose = inClose[b + 2];
      tr2 = trueHigh - trueLow;
      hi2 = trueHigh;
      lo2 = trueLow;
      sum0 = tr0 + tr1 + tr2;
      sum1 = tr1 + tr2;
      sum2 = tr2;
      sum3 = 0.0;
      highest = inHigh[today];
      lowest = inLow[today];
      for (i = b + 3; i <= today; i += 1) {
        tempHT = inHigh[i];
        tempLT = inLow[i];
        trueHigh = tempHT;
        if (prevClose > trueHigh) {
          trueHigh = prevClose;
        }
        trueLow = tempLT;
        if (prevClose < trueLow) {
          trueLow = prevClose;
        }
        prevClose = inClose[i];
        tr0 = trueHigh - trueLow;
        sum0 += tr0;
        sum1 += tr0;
        sum2 += tr0;
        sum3 += tr0;
        if (trueHigh > highest) {
          highest = trueHigh;
        }
        if (trueLow < lowest) {
          lowest = trueLow;
        }
      }
      /* Window k drops the k oldest bars and gains the k newest. */
      high2 = (hi2 > highest) ? hi2 : highest;
      low2 = (lo2 < lowest) ? lo2 : lowest;
      high1 = (hi1 > high2) ? hi1 : high2;
      low1 = (lo1 < low2) ? lo1 : low2;
      high0 = (hi0 > high1) ? hi0 : high1;
      low0 = (lo0 < low1) ? lo0 : low1;
      tempHT = inHigh[today + 1];
      tempLT = inLow[today + 1];
      trueHigh = tempHT;
      if (prevClose > trueHigh) {
        trueHigh = prevClose;
      }
      trueLow = tempLT;
      if (prevClose < trueLow) {
        trueLow = prevClose;
      }
      prevClose = inClose[today + 1];
      tr0 = trueHigh - trueLow;
      sum1 += tr0;
      sum2 += tr0;
      sum3 += tr0;
      if (trueHigh > high1) {
        high1 = trueHigh;
      }
      if (trueLow < low1) {
        low1 = trueLow;
      }
      if (trueHigh > high2) {
        high2 = trueHigh;
      }
      if (trueLow < low2) {
        low2 = trueLow;
      }
      if (trueHigh > highest) {
        highest = trueHigh;
      }
      if (trueLow < lowest) {
        lowest = trueLow;
      }
      tempHT = inHigh[today + 2];
      tempLT = inLow[today + 2];
      trueHigh = tempHT;
      if (prevClose > trueHigh) {
        trueHigh = prevClose;
      }
      trueLow = tempLT;
      if (prevClose < trueLow) {
        trueLow = prevClose;
      }
      prevClose = inClose[today + 2];
      tr0 = trueHigh - trueLow;
      sum2 += tr0;
      sum3 += tr0;
      if (trueHigh > high2) {
        high2 = trueHigh;
      }
      if (trueLow < low2) {
        low2 = trueLow;
      }
      if (trueHigh > highest) {
        highest = trueHigh;
      }
      if (trueLow < lowest) {
        lowest = trueLow;
      }
      tempHT = inHigh[today + 3];
      tempLT = inLow[today + 3];
      trueHigh = tempHT;
      if (prevClose > trueHigh) {
        trueHigh = prevClose;
      }
      trueLow = tempLT;
      if (prevClose < trueLow) {
        trueLow = prevClose;
      }
      prevClose = inClose[today + 3];
      tr0 = trueHigh - trueLow;
      sum3 += tr0;
      if (trueHigh > highest) {
        highest = trueHigh;
      }
      if (trueLow < lowest) {
        lowest = trueLow;
      }
      if (sum0 <= 0.0) {
        outReal[outIdx] = 100.0;
      } else {
        outReal[outIdx] = 100.0 * (Math.log10(sum0 / (high0 - low0)) / logPeriod);
      }
      if (sum1 <= 0.0) {
        outReal[outIdx + 1] = 100.0;
      } else {
        outReal[outIdx + 1] = 100.0 * (Math.log10(sum1 / (high1 - low1)) / logPeriod);
      }
      if (sum2 <= 0.0) {
        outReal[outIdx + 2] = 100.0;
      } else {
        outReal[outIdx + 2] = 100.0 * (Math.log10(sum2 / (high2 - low2)) / logPeriod);
      }
      if (sum3 <= 0.0) {
        outReal[outIdx + 3] = 100.0;
      } else {
        outReal[outIdx + 3] = 100.0 * (Math.log10(sum3 / (highest - lowest)) / logPeriod);
      }
      outIdx += 4;
      today += 4;
    }
  }
  while (today <= endIdx) {
    /* Re-summed oldest to newest every bar, never a running total: a
     * running total leaves a residue on a window of zero true ranges, which
     * the exact guard below would then read as a trend.
     */
    highest = inHigh[today];
    lowest = inLow[today];
    sumTR = 0.0;
    prevClose = 0.0;
    for (i = optInTimePeriod; i >= 0; i -= 1) {
      if (i < optInTimePeriod) {
        tempHT = inHigh[today - i];
        tempLT = inLow[today - i];
        trueHigh = tempHT;
        if (prevClose > trueHigh) {
          trueHigh = prevClose;
        }
        trueLow = tempLT;
        if (prevClose < trueLow) {
          trueLow = prevClose;
        }
        sumTR += trueHigh - trueLow;
        if (trueHigh > highest) {
          highest = trueHigh;
        }
        if (trueLow < lowest) {
          lowest = trueLow;
        }
      }
      prevClose = inClose[today - i];
    }
    /* The seeds are the raw extrema of today's bar, which its own true
     * high and low always enclose, so they never outrun the true box.
     *
     * Exact test, never an epsilon band (issue #253). Every true range lies
     * inside the box, so a positive sum implies a positive box. Keep the
     * "<=" form: a NaN sum must fall through to the log, not read as 100.
     * Keep the parenthesised quotient: it returns exactly 100 whenever the
     * computed ratio is exactly the period.
     */
    if (sumTR <= 0.0) {
      outReal[outIdx] = 100.0;
    } else {
      outReal[outIdx] = 100.0 * (Math.log10(sumTR / (highest - lowest)) / logPeriod);
    }
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function choptrPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CHOPTR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CHOPTR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CHOPTR', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CHOPTR', startIdx, endIdx);
  }
  const guardLookback = choptrLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CHOPTR', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CHOPTR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CHOPTR', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CHOPTR', 'prices.close', inClose, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('CHOPTR', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('CHOPTR', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('CHOPTR', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('CHOPTR', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = choptrImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CHOPTR', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Choppiness Index with a true-range box: the true range travelled over a window
 * against the span from its highest true high to its lowest true low. Bill
 * Dreiss's form as published in 1993. Log-scaled so that a straight run reads 0
 * and bars that each fill the whole box read 100. Measures whether the market is
 * trending, not in which direction: low values mean a directional run, high values
 * sideways chop.
 *
 * Formula and more info at
 * [ta-lib.org/functions/choptr](https://ta-lib.org/functions/choptr).
 *
 * **Notes**
 * - The box reaches the close just before each bar. Most charting platforms
 *   instead use the window's highest high minus its lowest low; that form is CHOP.
 *   The two differ only on bars where the close before the window lies outside the
 *   window's high-low range: a gap into the window.
 * - With every close inside its own bar's high-low range, the value stays within 0
 *   to 100, up to rounding.
 * - A window with no true range reports 100.
 * - Dreiss's 3-bar smoothing of the index is not built in; apply a moving average
 *   to `outReal` to obtain it.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link choptrLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link ChoptrOptions}.
 * @returns `begIdx` and the values; see {@link ChoptrResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { choptr } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = choptr({ high, low, close }, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`chop`](https://ta-lib.org/functions/chop)
 * @see [`vhf`](https://ta-lib.org/functions/vhf)
 * @see [`adx`](https://ta-lib.org/functions/adx)
 * @see [`trange`](https://ta-lib.org/functions/trange)
 */
export function choptr(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: ChoptrOptions): ChoptrResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('CHOPTR', 'prices', prices);
  }
  const o = choptrOptionsOf('CHOPTR', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('CHOPTR', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('CHOPTR', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('CHOPTR', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CHOPTR', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CHOPTR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CHOPTR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CHOPTR', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CHOPTR', startIdx, endIdx);
  }
  const guardLookback = choptrLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CHOPTR', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CHOPTR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CHOPTR', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CHOPTR', 'prices.close', inClose, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('CHOPTR', 'outReal', outRealArg, guardOutLen, Float64Array);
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
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(2, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('CHOPTR', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('CHOPTR', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('CHOPTR', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = choptrImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CHOPTR', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
