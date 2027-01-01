// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  DM       Drew McCormack (http://www.trade-strategist.com)
 *  MF       Mario Fortier
 *  DX       Dex Hunter (https://github.com/dexhunter)
 *  KL       Kevin Lin
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY    Description
 *  -------------------------------------------------------------------
 *  281206 DM    Initial Implementation
 *  010606 MF    Abstract local arrays. Detect divide by zero.
 *  073126 DX    Evaluate each bar's terms once via a CIRCBUF ring (PR #154).
 *  082326 MF,CC Fix #253. Recognize an empty window by counting bars, so the
 *               divides are guarded exactly instead of against the fixed
 *               TA_IS_ZERO band -- which zeroed the oscillator for any
 *               instrument quoted small enough to fall under it.
 *  102326 MF,CC #554 branch-free zero run, rare reset.
 *  102426 MF,CC #554 zero-run test on the true range itself.
 *  110926 KL    #588 rebuild a total that comes out negative.
 *  111026 MF,CC #588 only a negative a-total can turn the output negative;
 *               skip the rebuild while a close below its low keeps it so.
 *  111126 MF,CC #588 test after the retiring subtraction, past the output;
 *               skip all work on a fully flat window.
 *  122426 MF,CC #763. An empty window counts as the neutral 0.5, not 0.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, ultoscLookbackPositional, ultoscOptionsOf } from '../shared/ultosc.ts';
import type { UltoscOptions, UltoscResult, ultoscLookback } from '../shared/ultosc.ts';

let ultosc_term_closeMinusTrueLow_slot: Float64Array | null = null;
let ultosc_term_trueRange_slot: Float64Array | null = null;

/** @internal */
export function ultoscImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod1: number,
  optInTimePeriod2: number,
  optInTimePeriod3: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let a1Total = 0;
  let b1Total = 0;
  let a2Total = 0;
  let b2Total = 0;
  let a3Total = 0;
  let b3Total = 0;
  let trueLow = 0;
  let trueRange = 0;
  let closeMinusTrueLow = 0;
  let tempDouble = 0;
  let output = 0;
  let tempHT = 0;
  let tempLT = 0;
  let tempCY = 0;
  let lowest = 0;
  let lookbackTotal = 0;
  let longestPeriod = 0;
  let longestIndex = 0;
  let i = 0;
  let j = 0;
  let today = 0;
  let outIdx = 0;
  let negSlot = 0;
  let trailingPos1 = 0;
  let trailingPos2 = 0;
  let trailingPos3 = 0;
  let nullRun = 0;
  let live = 0;
  const usedFlag = new Int32Array(3);
  const periods = new Int32Array(3);
  const sortedPeriods = new Int32Array(3);
  let term_closeMinusTrueLow!: Float64Array;
  let term_trueRange!: Float64Array;
  let term_Idx = 0;
  let maxIdx_term = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod1 === Core.INTEGER_DEFAULT) {
    optInTimePeriod1 = 7;
  } else if (optInTimePeriod1 < 1 || optInTimePeriod1 > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod2 === Core.INTEGER_DEFAULT) {
    optInTimePeriod2 = 14;
  } else if (optInTimePeriod2 < 1 || optInTimePeriod2 > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod3 === Core.INTEGER_DEFAULT) {
    optInTimePeriod3 = 28;
  } else if (optInTimePeriod3 < 1 || optInTimePeriod3 > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* The two per-bar terms the three moving sums are built from. Both are a
   * pure function of the bar, so each bar is evaluated once on entry and read
   * back when it leaves each of the three windows.
   */
  /* Keep each a-total declared beside its b-total, not beside the next
   * a-total: the stream state takes this order, and a1 beside a2 lets gcc
   * load the pair in one read that straddles the two stores the previous
   * update made, a store-forwarding stall on every update.
   */
  /* One entry per bar of the longest window. Stays on the stack for every
   * period up to 32, which covers the 7/14/28 default.
   */
  /* Id, Type, Static Size */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* Ensure that the time periods are ordered from shortest to longest.
   * Sort.
   */
  periods[0] = optInTimePeriod1;
  periods[1] = optInTimePeriod2;
  periods[2] = optInTimePeriod3;
  usedFlag[0] = 0;
  usedFlag[1] = 0;
  usedFlag[2] = 0;
  for (i = 0; i < 3; i += 1) {
    longestPeriod = 0;
    longestIndex = 0;
    for (j = 0; j < 3; j += 1) {
      if (usedFlag[j] === 0 && periods[j] > longestPeriod) {
        longestPeriod = periods[j];
        longestIndex = j;
      }
    }
    usedFlag[longestIndex] = 1;
    sortedPeriods[i] = longestPeriod;
  }
  optInTimePeriod1 = sortedPeriods[2];
  optInTimePeriod2 = sortedPeriods[1];
  optInTimePeriod3 = sortedPeriods[0];
  /* Adjust startIdx for lookback period. */
  lookbackTotal = ultoscLookbackPositional(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod3 < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod3 <= 256) {
    term_closeMinusTrueLow = ultosc_term_closeMinusTrueLow_slot ?? new Float64Array(256);
    ultosc_term_closeMinusTrueLow_slot = null;
  } else {
    term_closeMinusTrueLow = new Float64Array(optInTimePeriod3);
  }
  if (term_closeMinusTrueLow.length < optInTimePeriod3) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod3 <= 256) {
    term_trueRange = ultosc_term_trueRange_slot ?? new Float64Array(256);
    ultosc_term_trueRange_slot = null;
  } else {
    term_trueRange = new Float64Array(optInTimePeriod3);
  }
  if (term_trueRange.length < optInTimePeriod3) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_term = optInTimePeriod3 - 1;
  term_Idx = 0;
  /* Prime running totals used in moving averages.
   *
   * One pass over the longest warm-up window replaces three overlapping
   * passes. A bar inside the shorter windows is added to those totals as it
   * is reached, so every total still accumulates exactly the same bars in
   * exactly the same ascending order as three separate loops did.
   */
  a1Total = 0;
  b1Total = 0;
  a2Total = 0;
  b2Total = 0;
  a3Total = 0;
  b3Total = 0;
  /* Consecutive bars that put nothing into the windows, counted so that an
   * empty window can be recognized exactly (the shape #244 needed for MFI).
   * The running totals cannot answer that question themselves: they are
   * maintained by add-then-subtract, so once a window empties they hold
   * rounding residue of arbitrary sign rather than zero, and v0.6.4 divides
   * one residue by another there -- it returns -92.9 for an oscillator
   * documented to run 0..100. Both of a bar's terms have to be zero for it to
   * count, which for valid bars is one condition (a zero true range means
   * H == L == the previous close, which leaves the close on the true low).
   * Reseeding on the count is what lets the divides below be guarded exactly
   * rather than against a fixed band -- a true range carries the quote unit,
   * so the band they used to carry zeroed the oscillator for any instrument
   * quoted below it (issue #253).
   */
  nullRun = 0;
  for (i = startIdx - optInTimePeriod3 + 1; i < startIdx; i += 1) {
    tempLT = inLow[i];
    tempHT = inHigh[i];
    tempCY = inClose[i - 1];
    trueLow = (tempLT < tempCY ? tempLT : tempCY);
    closeMinusTrueLow = inClose[i] - trueLow;
    trueRange = tempHT - tempLT;
    tempDouble = Math.abs(tempCY - tempHT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    tempDouble = Math.abs(tempCY - tempLT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    term_closeMinusTrueLow[term_Idx] = closeMinusTrueLow;
    term_trueRange[term_Idx] = trueRange;
    term_Idx++;
    if (term_Idx > maxIdx_term) {
      term_Idx = 0;
    }
    live = +(!(trueRange + Math.abs(closeMinusTrueLow) <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    if (i >= startIdx - optInTimePeriod1 + 1) {
      a1Total += closeMinusTrueLow;
      b1Total += trueRange;
    }
    if (i >= startIdx - optInTimePeriod2 + 1) {
      a2Total += closeMinusTrueLow;
      b2Total += trueRange;
    }
    a3Total += closeMinusTrueLow;
    b3Total += trueRange;
  }
  /* Calculate oscillator */
  today = startIdx;
  outIdx = 0;
  /* The warm-up wrote optInTimePeriod3-1 bars, so term_Idx is the slot for
   * `today` and, once advanced past it, the slot of the bar leaving the
   * longest window. The two shorter windows trail it by a fixed offset.
   */
  trailingPos1 = term_Idx + optInTimePeriod3 - optInTimePeriod1 + 1;
  if (trailingPos1 >= optInTimePeriod3) {
    trailingPos1 -= optInTimePeriod3;
  }
  trailingPos2 = term_Idx + optInTimePeriod3 - optInTimePeriod2 + 1;
  if (trailingPos2 >= optInTimePeriod3) {
    trailingPos2 -= optInTimePeriod3;
  }
  trailingPos3 = term_Idx + 1;
  if (trailingPos3 >= optInTimePeriod3) {
    trailingPos3 = 0;
  }
  negSlot = 0;
  while (today <= endIdx) {
    /* Add on today's terms */
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    trueLow = (tempLT < tempCY ? tempLT : tempCY);
    closeMinusTrueLow = inClose[today] - trueLow;
    trueRange = tempHT - tempLT;
    tempDouble = Math.abs(tempCY - tempHT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    tempDouble = Math.abs(tempCY - tempLT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    term_closeMinusTrueLow[term_Idx] = closeMinusTrueLow;
    term_trueRange[term_Idx] = trueRange;
    live = +(!(trueRange + Math.abs(closeMinusTrueLow) <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    /* Once a whole window of no-contribution bars has gone by, every slot it
     * spans is 0.0, so its totals are known to be exactly zero and the
     * residue can be dropped. The periods are sorted shortest-first, so a
     * run long enough for a longer window is long enough for every shorter
     * one. A run as long as the longest window skips the adds, the output
     * and the retire, which would only add and remove zeros: held prices
     * take this path on most bars.
     */
    if (nullRun >= optInTimePeriod3) {
      nullRun = optInTimePeriod3;
      a1Total = 0.0;
      b1Total = 0.0;
      a2Total = 0.0;
      b2Total = 0.0;
      a3Total = 0.0;
      b3Total = 0.0;
      output = 3.5;
    } else {
      a1Total += closeMinusTrueLow;
      a2Total += closeMinusTrueLow;
      a3Total += closeMinusTrueLow;
      b1Total += trueRange;
      b2Total += trueRange;
      b3Total += trueRange;
      if (nullRun >= optInTimePeriod1) {
        a1Total = 0.0;
        b1Total = 0.0;
        if (nullRun >= optInTimePeriod2) {
          a2Total = 0.0;
          b2Total = 0.0;
        }
      }
      /* Calculate the oscillator value for today. A window with no true range
       * is 0/0 and counts as the neutral 0.5; the reseed above makes its total
       * exactly zero.
       */
      output = 0.0;
      if (b1Total <= 0.0) {
        output += 2.0;
      } else {
        output += 4.0 * (a1Total / b1Total);
      }
      if (b2Total <= 0.0) {
        output += 1.0;
      } else {
        output += 2.0 * (a2Total / b2Total);
      }
      if (b3Total <= 0.0) {
        output += 0.5;
      } else {
        output += a3Total / b3Total;
      }
      a1Total -= term_closeMinusTrueLow[trailingPos1];
      b1Total -= term_trueRange[trailingPos1];
      a2Total -= term_closeMinusTrueLow[trailingPos2];
      b2Total -= term_trueRange[trailingPos2];
      a3Total -= term_closeMinusTrueLow[trailingPos3];
      b3Total -= term_trueRange[trailingPos3];
    }
    trailingPos1 += 1;
    if (trailingPos1 >= optInTimePeriod3) {
      trailingPos1 = 0;
    }
    trailingPos2 += 1;
    if (trailingPos2 >= optInTimePeriod3) {
      trailingPos2 = 0;
    }
    term_Idx = trailingPos3;
    trailingPos3 += 1;
    if (trailingPos3 >= optInTimePeriod3) {
      trailingPos3 = 0;
    }
    /* Store only after this bar's last input read: the output array may be
     * one of the input arrays.
     */
    outReal[outIdx] = 100.0 * (output / 7.0);
    /* On well-formed bars every term is non-negative, so a total below zero
     * is the residue a term far larger than the rest of its window left
     * when it retired. Tested here, on the totals the next bar adds to, and
     * not before the output: a non-negative total plus a non-negative term
     * stays non-negative, and after the output nothing a peek returns
     * depends on it. The rebuild sums each window's retained terms oldest
     * first, the state a call starting at the next bar primes.
     * Only the a-totals are tested: a negative b-total fails its division
     * gate. A close below its low makes an a-term, and so a total,
     * genuinely negative, and rebuilding it would run on every bar: negSlot
     * remembers the newest negative term the last rebuild saw, and the
     * rebuild is skipped while that retained slot still holds a negative
     * term, which puts a close below its low in the next output's window.
     * One compare of the smallest a-total, not three: a chain of three
     * compiles to straight-line selects in Rust. The windows are nested,
     * so a1 <= a2 <= a3 and either select stays predictable should a
     * compiler emit it as a branch.
     */
    lowest = (a1Total < a2Total) ? a1Total : a2Total;
    lowest = (a3Total < lowest) ? a3Total : lowest;
    if ((lowest < 0.0) && (negSlot === term_Idx || term_closeMinusTrueLow[negSlot] >= 0.0)) {
      a1Total = 0.0;
      b1Total = 0.0;
      a2Total = 0.0;
      b2Total = 0.0;
      a3Total = 0.0;
      b3Total = 0.0;
      for (i = 1; i < optInTimePeriod3; i += 1) {
        j = term_Idx + i;
        if (j >= optInTimePeriod3) {
          j -= optInTimePeriod3;
        }
        if (i > optInTimePeriod3 - optInTimePeriod1) {
          a1Total += term_closeMinusTrueLow[j];
          b1Total += term_trueRange[j];
        }
        if (i > optInTimePeriod3 - optInTimePeriod2) {
          a2Total += term_closeMinusTrueLow[j];
          b2Total += term_trueRange[j];
        }
        a3Total += term_closeMinusTrueLow[j];
        b3Total += term_trueRange[j];
        if (term_closeMinusTrueLow[j] < 0.0) {
          negSlot = j;
        }
      }
    }
    /* Increment indexes */
    outIdx += 1;
    today += 1;
  }
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  if (term_closeMinusTrueLow.length === 256) {
    ultosc_term_closeMinusTrueLow_slot = term_closeMinusTrueLow;
    ultosc_term_trueRange_slot = term_trueRange;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function ultoscPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod1: number,
  optInTimePeriod2: number,
  optInTimePeriod3: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ULTOSC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ULTOSC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod1 !== 'number' || (optInTimePeriod1 | 0) !== optInTimePeriod1) {
    optInTimePeriod1 = requireInt32('ULTOSC', 'timePeriod1', optInTimePeriod1);
  }
  if (optInTimePeriod1 === 0) {
    optInTimePeriod1 = 0;
  }
  if (typeof optInTimePeriod2 !== 'number' || (optInTimePeriod2 | 0) !== optInTimePeriod2) {
    optInTimePeriod2 = requireInt32('ULTOSC', 'timePeriod2', optInTimePeriod2);
  }
  if (optInTimePeriod2 === 0) {
    optInTimePeriod2 = 0;
  }
  if (typeof optInTimePeriod3 !== 'number' || (optInTimePeriod3 | 0) !== optInTimePeriod3) {
    optInTimePeriod3 = requireInt32('ULTOSC', 'timePeriod3', optInTimePeriod3);
  }
  if (optInTimePeriod3 === 0) {
    optInTimePeriod3 = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ULTOSC', startIdx, endIdx);
  }
  const guardLookback = ultoscLookbackPositional(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULTOSC', PARAM_RANGES, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ULTOSC', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ULTOSC', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('ULTOSC', 'prices.close', inClose, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('ULTOSC', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('ULTOSC', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('ULTOSC', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('ULTOSC', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ultoscImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULTOSC', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Ultimate Oscillator: momentum indicator combining buying-pressure/true-range
 * ratios over three time periods into one 0-100 weighted average. Blends short-,
 * medium-, and long-term momentum to damp single-period noise. Ranges 0-100;
 * conventionally >70 overbought, \<30 oversold.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ultosc](https://ta-lib.org/functions/ultosc).
 *
 * **Notes**
 * - The three periods are sorted internally, so the 4/2/1 weighting always applies
 *   to the shortest, middle, and longest period regardless of the order in which
 *   you pass them.
 * - A period whose bars all have a zero true range makes its average 0/0; it
 *   counts as the neutral 0.5, with its usual weight. When the price stops moving,
 *   the oscillator therefore reaches 50 once the longest period holds only such
 *   bars. Up to 0.8.4 an empty period counted as 0, which pulled the result toward
 *   oversold.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link ultoscLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link UltoscOptions}.
 * @returns `begIdx` and the values; see {@link UltoscResult}. Each output is a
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
 * import { ultosc } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = ultosc({ high, low, close }, {
 *   timePeriod1: 7,
 *   timePeriod2: 14,
 *   timePeriod3: 28,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`trange`](https://ta-lib.org/functions/trange)
 * @see [`rsi`](https://ta-lib.org/functions/rsi)
 */
export function ultosc(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: UltoscOptions): UltoscResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('ULTOSC', 'prices', prices);
  }
  const o = ultoscOptionsOf('ULTOSC', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('ULTOSC', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('ULTOSC', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('ULTOSC', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod1 = orDefault(o.timePeriod1, Core.INTEGER_DEFAULT);
  let optInTimePeriod2 = orDefault(o.timePeriod2, Core.INTEGER_DEFAULT);
  let optInTimePeriod3 = orDefault(o.timePeriod3, Core.INTEGER_DEFAULT);
  const core = coreOf('ULTOSC', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ULTOSC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ULTOSC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod1 !== 'number' || (optInTimePeriod1 | 0) !== optInTimePeriod1) {
    optInTimePeriod1 = requireInt32('ULTOSC', 'timePeriod1', optInTimePeriod1);
  }
  if (optInTimePeriod1 === 0) {
    optInTimePeriod1 = 0;
  }
  if (typeof optInTimePeriod2 !== 'number' || (optInTimePeriod2 | 0) !== optInTimePeriod2) {
    optInTimePeriod2 = requireInt32('ULTOSC', 'timePeriod2', optInTimePeriod2);
  }
  if (optInTimePeriod2 === 0) {
    optInTimePeriod2 = 0;
  }
  if (typeof optInTimePeriod3 !== 'number' || (optInTimePeriod3 | 0) !== optInTimePeriod3) {
    optInTimePeriod3 = requireInt32('ULTOSC', 'timePeriod3', optInTimePeriod3);
  }
  if (optInTimePeriod3 === 0) {
    optInTimePeriod3 = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ULTOSC', startIdx, endIdx);
  }
  const guardLookback = ultoscLookbackPositional(optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULTOSC', PARAM_RANGES, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ULTOSC', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ULTOSC', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('ULTOSC', 'prices.close', inClose, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('ULTOSC', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('ULTOSC', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('ULTOSC', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('ULTOSC', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = ultoscImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod1, optInTimePeriod2, optInTimePeriod3, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ULTOSC', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
