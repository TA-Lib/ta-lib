// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  YV       Yvictor (@Yvictor)
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  072226 MF,CC  First version (issue #139).
 *  072326 MF,CC  Fused single-pass rewrite: rolling sums + sqrt(n)-sized
 *                CIRCBUF, no whole-range temporaries (issue #139).
 *  080926 MF,CC  Allow period of 1. Just copy input into output.
 *  102926 YV,CC  Weights in double (PR #565).
 *  102926 MF,CC  Steady loop: fewer live values, sqrt(n)-slot ring,
 *                unlikely re-anchors (PR #565).
 *  121226 MF,CC  TA_WMA's faster arithmetic (issue #692).
 *  121226 MF,CC  Streaming: rebuild the totals in locals (MSVC miscompile).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { wmaLookbackPositional } from '../shared/wma.ts';
import { PARAM_RANGES, hmaLookbackPositional, hmaOptionsOf } from '../shared/hma.ts';
import type { HmaOptions, HmaResult, hmaLookback } from '../shared/hma.ts';

let hma_dRing_slot: Float64Array | null = null;

/** @internal */
export function hmaImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let lookbackTotal = 0;
  let lookbackSqrt = 0;
  let halfPeriod = 0;
  let sqrtPeriod = 0;
  let ringSize = 0;
  let wmaStartIdx = 0;
  let today = 0;
  let outIdx = 0;
  let runEndIdx = 0;
  let runLength = 0;
  let dividerFull = 0;
  let dividerHalf = 0;
  let dividerSqrt = 0;
  let trailingIdxFull = 0;
  let trailingIdxHalf = 0;
  let periodSubFull = 0;
  let periodSumFull = 0;
  let trailingFull = 0;
  let periodSubHalf = 0;
  let periodSumHalf = 0;
  let trailingHalf = 0;
  let subHalf = 0;
  let periodSubSqrt = 0;
  let periodSumSqrt = 0;
  let tempReal = 0;
  let fullOut = 0;
  let halfOut = 0;
  let diffReal = 0;
  let jFull = 0;
  let jHalf = 0;
  let q = 0;
  let ringWalk = 0;
  let lookbackFull = 0;
  let lookbackHalf = 0;
  let barsUntilAnchorFull = 0;
  let barsUntilAnchorHalf = 0;
  let barsUntilAnchorSqrt = 0;
  let tempReal2 = 0;
  let weightFull = 0;
  let weightHalf = 0;
  let weightSqrt = 0;
  let rw = 0;
  let dRing!: Float64Array;
  let dRing_Idx = 0;
  let maxIdx_dRing = 0;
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
  /* The newest bar's weight in each stage: the stage's period. */
  /* Keep the weights double: they stay exact (never above the period), and
   * an integer weight slows the Rust loop.
   */
  /* The de-lagged series needs only its last sqrt(n) values, so the whole
   * computation runs in one pass over a single window into the input:
   * three interleaved WMA rolling sums plus this small ring. The ring has
   * sqrt(n) slots: on the stack while that fits the 50-slot prolog
   * (optInTimePeriod <= 2600), TA_Malloc from optInTimePeriod = 2601 up.
   */
  /* Hull Moving Average (Alan Hull, 2005):
   *
   *    HMA(n) = WMA( 2*WMA(price, Integer(n/2)) - WMA(price, n), Integer(SquareRoot(n)) )
   *
   * Both derived periods use the author's Integer() truncation; some other
   * published sources round to nearest instead, which is a visibly different
   * line. See hma.md and issue #139.
   *
   * Each of the three WMAs keeps TA_WMA's exact accumulation order
   * (one step per total and bar, same re-anchor bars), so this fused pass is
   * BIT-IDENTICAL to composing three TA_WMA calls -- the composite
   * differential in test_composite1.c holds it to that, memcmp-exact.
   */
  /* No smoothing at period of 1: the output is a copy of the input
   * (same convention as TA_MA for every MAType). Explicit because the
   * formula has no value there -- Integer(1/2) is 0 -- and the degenerate
   * arm below would leave a cancellation residual instead of a copy.
   */
  if (optInTimePeriod === 1) {
    outBegIdx.value = startIdx;
    outIdx = 0;
    today = startIdx;
    if (today <= endIdx) {
      const _wn = endIdx - today + 1;
      const _w1_0 = outIdx;
      const _w0_0 = today;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
        outReal[(_w1_0 + _wk + 1) | 0] = inReal[(_w0_0 + _wk + 1) | 0];
        outReal[(_w1_0 + _wk + 2) | 0] = inReal[(_w0_0 + _wk + 2) | 0];
        outReal[(_w1_0 + _wk + 3) | 0] = inReal[(_w0_0 + _wk + 3) | 0];
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
      }
      outIdx += _wn;
      today += _wn;
    }
    outNBElement.value = outIdx;
    return RetCode.SUCCESS;
  }
  halfPeriod = ((optInTimePeriod / 2) | 0);
  sqrtPeriod = (Math.sqrt(optInTimePeriod) | 0);
  lookbackSqrt = wmaLookbackPositional(sqrtPeriod, core);
  lookbackTotal = wmaLookbackPositional(optInTimePeriod, core) + lookbackSqrt;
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
  /* The two price WMAs are anchored where the first de-lagged value is
   * needed: lookbackSqrt bars before the first requested output.
   * wmaStartIdx >= optInTimePeriod-1 is implied by the clamp above.
   */
  wmaStartIdx = startIdx - lookbackSqrt;
  weightFull = optInTimePeriod;
  dividerFull = optInTimePeriod * (optInTimePeriod + 1) / 2.0;
  /* Each WMA stage counts its first bar as due for a re-anchor, as TA_WMA
   * does: the window scan also primes the totals.
   */
  lookbackFull = optInTimePeriod - 1;
  periodSubFull = 0.0;
  periodSumFull = 0.0;
  trailingIdxFull = wmaStartIdx - lookbackFull;
  barsUntilAnchorFull = 1;
  trailingFull = 0.0;
  outIdx = 0;
  /* sqrtPeriod == 1 exactly when optInTimePeriod is 2 or 3; stated on the
   * param so the stream analyzer sees a param-pure dual-mode split.
   */
  if (optInTimePeriod === 2 || optInTimePeriod === 3) {
    /* Degenerate regime, optInTimePeriod 2 or 3 only: halfPeriod and
     * sqrtPeriod are both 1, and a period-1 WMA is the identity (TA_WMA's
     * own short-circuit). The whole formula collapses to
     *    HMA[t] = 2*price[t] - WMA(price, n)[t]
     * with no de-lag ring at all. In-place note: the output store lands on
     * the SAME slot the trailing read just consumed (zero margin), so the
     * read stays ordered before the store.
     */
    for (today = startIdx; today <= endIdx; today += 1) {
      tempReal = inReal[today];
      barsUntilAnchorFull -= 1;
      if (barsUntilAnchorFull <= 0) {
        barsUntilAnchorFull = ((6 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumFull -= periodSubFull - tempReal * weightFull;
        periodSubFull += tempReal - trailingFull;
      }
      trailingFull = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      fullOut = periodSumFull / dividerFull;
      outReal[outIdx++] = 2.0 * tempReal - fullOut;
    }
  } else {
    /* General regime: optInTimePeriod >= 4, so halfPeriod >= 2 and
     * sqrtPeriod >= 2 -- no period-1 special cases below this point.
     */
    weightHalf = halfPeriod;
    weightSqrt = sqrtPeriod;
    dividerHalf = halfPeriod * (halfPeriod + 1) / 2.0;
    dividerSqrt = sqrtPeriod * (sqrtPeriod + 1) / 2.0;
    lookbackHalf = halfPeriod - 1;
    periodSubHalf = 0.0;
    periodSumHalf = 0.0;
    trailingIdxHalf = wmaStartIdx - lookbackHalf;
    barsUntilAnchorHalf = 1;
    trailingHalf = 0.0;
    /* The de-lagged value computed at bar t leaves the outer WMA's window
     * sqrtPeriod bars later, so a single-cursor ring of sqrtPeriod slots
     * still holds it when it leaves: subtract the slot, overwrite it with
     * the current value, advance. The warm-up leaves the last slot unfilled;
     * the first bar re-anchors and never subtracts it.
     */
    ringSize = sqrtPeriod;
    if (ringSize < 1) {
      return RetCode.INTERNAL_ERROR;
    }
    if (ringSize <= 256) {
      dRing = hma_dRing_slot ?? new Float64Array(256);
      hma_dRing_slot = null;
    } else {
      dRing = new Float64Array(ringSize);
    }
    if (dRing.length < ringSize) {
      return RetCode.INTERNAL_ERROR;
    }
    maxIdx_dRing = ringSize - 1;
    dRing_Idx = 0;
    dRing[ringSize - 1] = 0.0;
    /* Warm-up: the sqrtPeriod-1 de-lagged values before the first output
     * fill the ring, which the outer WMA's first re-anchor then reads.
     */
    for (today = wmaStartIdx; today < startIdx; today += 1) {
      tempReal = inReal[today];
      barsUntilAnchorFull -= 1;
      if (barsUntilAnchorFull <= 0) {
        barsUntilAnchorFull = ((6 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumFull -= periodSubFull - tempReal * weightFull;
        periodSubFull += tempReal - trailingFull;
      }
      trailingFull = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      fullOut = periodSumFull / dividerFull;
      barsUntilAnchorHalf -= 1;
      if (barsUntilAnchorHalf <= 0) {
        barsUntilAnchorHalf = ((6 * halfPeriod) | 0);
        periodSubHalf = 0.0;
        periodSumHalf = 0.0;
        rw = 1.0;
        for (jHalf = today - lookbackHalf; jHalf <= today; jHalf += 1) {
          tempReal2 = inReal[jHalf];
          periodSubHalf += tempReal2;
          periodSumHalf += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumHalf -= periodSubHalf - tempReal * weightHalf;
        periodSubHalf += tempReal - trailingHalf;
      }
      trailingHalf = inReal[trailingIdxHalf];
      trailingIdxHalf += 1;
      halfOut = periodSumHalf / dividerHalf;
      diffReal = 2.0 * halfOut - fullOut;
      dRing[dRing_Idx] = diffReal;
      dRing_Idx++;
      if (dRing_Idx > maxIdx_dRing) {
        dRing_Idx = 0;
      }
    }
    periodSubSqrt = 0.0;
    periodSumSqrt = 0.0;
    barsUntilAnchorSqrt = 1;
    /* Read each departing bar when it is subtracted: a value carried across
     * bars costs a register, and Java at 16 XMM registers then spills a
     * running sum every bar. Keep the steady loop's half-period sum apart
     * from the warm-up's: shared, arm64 C# copies it between two registers
     * every bar.
     */
    trailingIdxFull -= 1;
    trailingIdxHalf -= 1;
    subHalf = periodSubHalf;
    /* Steady state: one pass, three rolling WMAs. Each bar's trailing read
     * sits sqrtPeriod-2 or more slots ahead of its store, zero at periods
     * 4..8, so keep that read before the store for outReal == inReal.
     *
     * One bar that may re-anchor any stage, then a run up to the next
     * re-anchor with no counter in it.
     */
    today = startIdx;
    while (today <= endIdx) {
      tempReal = inReal[today];
      tempReal2 = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      barsUntilAnchorFull -= 1;
      if (barsUntilAnchorFull <= 0) {
        barsUntilAnchorFull = ((6 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumFull -= periodSubFull - tempReal * weightFull;
        periodSubFull += tempReal - tempReal2;
      }
      fullOut = periodSumFull / dividerFull;
      tempReal2 = inReal[trailingIdxHalf];
      trailingIdxHalf += 1;
      barsUntilAnchorHalf -= 1;
      if (barsUntilAnchorHalf <= 0) {
        barsUntilAnchorHalf = ((6 * halfPeriod) | 0);
        subHalf = 0.0;
        periodSumHalf = 0.0;
        rw = 1.0;
        for (jHalf = today - lookbackHalf; jHalf <= today; jHalf += 1) {
          tempReal2 = inReal[jHalf];
          subHalf += tempReal2;
          periodSumHalf += tempReal2 * rw;
          rw += 1;
        }
      } else {
        periodSumHalf -= subHalf - tempReal * weightHalf;
        subHalf += tempReal - tempReal2;
      }
      halfOut = periodSumHalf / dividerHalf;
      diffReal = 2.0 * halfOut - fullOut;
      /* The outer WMA consumes a DERIVED series that is never
       * materialised, so its rescan walks the de-lag ring: the slots after
       * dRing_Idx (which holds the departing value) and diffReal are the
       * whole window. Oldest first, weight counting up from 1 -- the
       * priming order above.
       */
      barsUntilAnchorSqrt -= 1;
      if (barsUntilAnchorSqrt <= 0) {
        barsUntilAnchorSqrt = ((6 * sqrtPeriod) | 0);
        periodSubSqrt = 0.0;
        periodSumSqrt = 0.0;
        rw = 1.0;
        ringWalk = dRing_Idx;
        for (q = 1; q < ringSize; q += 1) {
          ringWalk += 1;
          if (ringWalk >= ringSize) {
            ringWalk = 0;
          }
          tempReal2 = dRing[ringWalk];
          periodSubSqrt += tempReal2;
          periodSumSqrt += tempReal2 * rw;
          rw += 1;
        }
        periodSubSqrt += diffReal;
        periodSumSqrt += diffReal * weightSqrt;
      } else {
        periodSumSqrt -= periodSubSqrt - diffReal * weightSqrt;
        periodSubSqrt += diffReal - dRing[dRing_Idx];
      }
      dRing[dRing_Idx] = diffReal;
      dRing_Idx++;
      if (dRing_Idx > maxIdx_dRing) {
        dRing_Idx = 0;
      }
      outReal[outIdx++] = periodSumSqrt / dividerSqrt;
      today += 1;
      runLength = barsUntilAnchorFull;
      if (barsUntilAnchorHalf < runLength) {
        runLength = barsUntilAnchorHalf;
      }
      if (barsUntilAnchorSqrt < runLength) {
        runLength = barsUntilAnchorSqrt;
      }
      runLength -= 1;
      if (runLength > endIdx + 1 - today) {
        runLength = endIdx + 1 - today;
      }
      barsUntilAnchorFull -= runLength;
      barsUntilAnchorHalf -= runLength;
      barsUntilAnchorSqrt -= runLength;
      runEndIdx = today + runLength;
      while (today < runEndIdx) {
        tempReal = inReal[today];
        today += 1;
        periodSumFull -= periodSubFull - tempReal * weightFull;
        periodSubFull += tempReal - inReal[trailingIdxFull];
        trailingIdxFull += 1;
        fullOut = periodSumFull / dividerFull;
        periodSumHalf -= subHalf - tempReal * weightHalf;
        subHalf += tempReal - inReal[trailingIdxHalf];
        trailingIdxHalf += 1;
        halfOut = periodSumHalf / dividerHalf;
        diffReal = 2.0 * halfOut - fullOut;
        periodSumSqrt -= periodSubSqrt - diffReal * weightSqrt;
        periodSubSqrt += diffReal - dRing[dRing_Idx];
        dRing[dRing_Idx] = diffReal;
        dRing_Idx++;
        if (dRing_Idx > maxIdx_dRing) {
          dRing_Idx = 0;
        }
        outReal[outIdx++] = periodSumSqrt / dividerSqrt;
      }
    }
    if (dRing.length === 256) {
      hma_dRing_slot = dRing;
    }
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function hmaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('HMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('HMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('HMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('HMA', startIdx, endIdx);
  }
  const guardLookback = hmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('HMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('HMA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('HMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('HMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = hmaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * HMA is a smooth moving average designed to follow price with far less lag than
 * an SMA, WMA or EMA of the same length. Alan Hull published the Hull Moving
 * Average in 2005. It first removes lag by doubling a half-period
 * [`WMA`](https://ta-lib.org/functions/wma) and subtracting the full-period one —
 * extrapolating the average toward current price — then smooths that de-lagged
 * series with a final WMA over the square root of the period. HMA is also
 * selectable as a moving-average type (`MAType.HMA`) wherever an `maType`
 * parameter is accepted ([`MA`](https://ta-lib.org/functions/ma),
 * [`BBANDS`](https://ta-lib.org/functions/bbands),
 * [`STOCH`](https://ta-lib.org/functions/stoch),
 * [`MACDEXT`](https://ta-lib.org/functions/macdext), ...).
 *
 * Formula and more info at
 * [ta-lib.org/functions/hma](https://ta-lib.org/functions/hma).
 *
 * **Notes**
 * - The two derived periods `n/2` and `sqrt(n)` are **truncated** to integers,
 *   exactly as in Alan Hull's own statement of the formula (`Integer()`); Tulip
 *   Indicators and pandas-ta do the same. Some other published descriptions round
 *   to nearest instead, which changes both the values and, for the square root,
 *   the lookback — a visibly different line, not a tolerance-level difference.
 *   TA-Lib follows the author.
 * - The default period of 20 is Alan Hull's own default. It is also a period on
 *   which the truncate and round-to-nearest conventions coincide (20/2 is exact;
 *   sqrt(20) = 4.47 truncates and rounds to 4), so at the default a charting
 *   platform using the other convention still lands on TA-Lib's values.
 * - A period of 1 performs no smoothing: the output is a copy of the input.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link hmaLookback} is a success with empty outputs.
 *
 * @param real - Source price series, close by convention.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link HmaOptions}.
 * @returns `begIdx` and the values; see {@link HmaResult}. Each output is a view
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
 * import { hma } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = hma(series, { timePeriod: 20 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`wma`](https://ta-lib.org/functions/wma)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 */
export function hma(real: ArrayLike<number>, options?: HmaOptions): HmaResult {
  const o = hmaOptionsOf('HMA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('HMA', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('HMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('HMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('HMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('HMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('HMA', startIdx, endIdx);
  }
  const guardLookback = hmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('HMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('HMA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('HMA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('HMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = hmaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
