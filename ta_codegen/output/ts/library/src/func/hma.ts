/*! TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */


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
 */

import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireHistory, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';
import { wmaLookbackPositional } from './wma.ts';

/** @internal */
export function hmaLookbackPositional(optInTimePeriod: number, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return -1;
  }
  let sqrtPeriod = 0;
  sqrtPeriod = (Math.sqrt(optInTimePeriod) | 0);
  return wmaLookbackPositional(optInTimePeriod, core) + wmaLookbackPositional(sqrtPeriod, core);
}

/** @internal */
export function hmaDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (hmaLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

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
  let i = 0;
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
  let barsSinceReseedFull = 0;
  let barsSinceReseedHalf = 0;
  let barsSinceReseedSqrt = 0;
  let tempReal2 = 0;
  let w = 0;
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
   * (periodSub/periodSum, trailing subtract), so this fused pass is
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
  dividerFull = optInTimePeriod * (optInTimePeriod + 1) / 2.0;
  /* Prime the full-period WMA over the optInTimePeriod-1 bars before
   * wmaStartIdx, exactly as TA_WMA does (weights 1..period-1).
   */
  lookbackFull = optInTimePeriod - 1;
  periodSubFull = 0.0;
  periodSumFull = 0.0;
  trailingIdxFull = wmaStartIdx - lookbackFull;
  i = trailingIdxFull;
  w = 1.0;
  while (i < wmaStartIdx) {
    tempReal = inReal[i];
    i += 1;
    periodSubFull += tempReal;
    periodSumFull += tempReal * w;
    w += 1;
  }
  barsSinceReseedFull = ((8 * optInTimePeriod) | 0);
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
      periodSubFull += tempReal;
      periodSubFull -= trailingFull;
      periodSumFull += tempReal * optInTimePeriod;
      barsSinceReseedFull -= 1;
      if (barsSinceReseedFull <= 0) {
        barsSinceReseedFull = ((8 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      }
      trailingFull = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      fullOut = periodSumFull / dividerFull;
      periodSumFull -= periodSubFull;
      outReal[outIdx++] = 2.0 * tempReal - fullOut;
    }
  } else {
    /* General regime: optInTimePeriod >= 4, so halfPeriod >= 2 and
     * sqrtPeriod >= 2 -- no period-1 special cases below this point.
     */
    dividerHalf = halfPeriod * (halfPeriod + 1) / 2.0;
    dividerSqrt = sqrtPeriod * (sqrtPeriod + 1) / 2.0;
    /* Prime the half-period WMA the same way. */
    lookbackHalf = halfPeriod - 1;
    periodSubHalf = 0.0;
    periodSumHalf = 0.0;
    trailingIdxHalf = wmaStartIdx - lookbackHalf;
    i = trailingIdxHalf;
    w = 1.0;
    while (i < wmaStartIdx) {
      tempReal = inReal[i];
      i += 1;
      periodSubHalf += tempReal;
      periodSumHalf += tempReal * w;
      w += 1;
    }
    barsSinceReseedHalf = ((8 * halfPeriod) | 0);
    trailingHalf = 0.0;
    /* The de-lagged value computed at bar t leaves the outer WMA's window
     * sqrtPeriod bars later, so a single-cursor ring of sqrtPeriod slots
     * still holds it when it leaves: subtract the slot, overwrite it with
     * the current value, advance. The slot the warm-up does not fill is the
     * first bar's departing value, which is zero.
     */
    ringSize = sqrtPeriod;
    if (ringSize < 1) {
      return RetCode.INTERNAL_ERROR;
    }
    if (ringSize <= 50) {
      dRing = hma_dRing_slot ?? new Float64Array(50);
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
     * prime the outer WMA (weights 1..sqrtPeriod-1) and fill the ring.
     */
    periodSubSqrt = 0.0;
    periodSumSqrt = 0.0;
    w = 1.0;
    for (today = wmaStartIdx; today < startIdx; today += 1) {
      tempReal = inReal[today];
      periodSubFull += tempReal;
      periodSubFull -= trailingFull;
      periodSumFull += tempReal * optInTimePeriod;
      barsSinceReseedFull -= 1;
      if (barsSinceReseedFull <= 0) {
        barsSinceReseedFull = ((8 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      }
      trailingFull = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      fullOut = periodSumFull / dividerFull;
      periodSumFull -= periodSubFull;
      periodSubHalf += tempReal;
      periodSubHalf -= trailingHalf;
      periodSumHalf += tempReal * halfPeriod;
      barsSinceReseedHalf -= 1;
      if (barsSinceReseedHalf <= 0) {
        barsSinceReseedHalf = ((8 * halfPeriod) | 0);
        periodSubHalf = 0.0;
        periodSumHalf = 0.0;
        rw = 1.0;
        for (jHalf = today - lookbackHalf; jHalf <= today; jHalf += 1) {
          tempReal2 = inReal[jHalf];
          periodSubHalf += tempReal2;
          periodSumHalf += tempReal2 * rw;
          rw += 1;
        }
      }
      trailingHalf = inReal[trailingIdxHalf];
      trailingIdxHalf += 1;
      halfOut = periodSumHalf / dividerHalf;
      periodSumHalf -= periodSubHalf;
      diffReal = 2.0 * halfOut - fullOut;
      periodSubSqrt += diffReal;
      periodSumSqrt += diffReal * w;
      w += 1;
      dRing[dRing_Idx] = diffReal;
      dRing_Idx++;
      if (dRing_Idx > maxIdx_dRing) {
        dRing_Idx = 0;
      }
    }
    barsSinceReseedSqrt = ((8 * sqrtPeriod) | 0);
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
     */
    for (today = startIdx; today <= endIdx; today += 1) {
      tempReal = inReal[today];
      tempReal2 = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      periodSubFull += tempReal;
      periodSubFull -= tempReal2;
      periodSumFull += tempReal * optInTimePeriod;
      barsSinceReseedFull -= 1;
      if (barsSinceReseedFull <= 0) {
        barsSinceReseedFull = ((8 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      }
      fullOut = periodSumFull / dividerFull;
      periodSumFull -= periodSubFull;
      tempReal2 = inReal[trailingIdxHalf];
      trailingIdxHalf += 1;
      subHalf += tempReal;
      subHalf -= tempReal2;
      periodSumHalf += tempReal * halfPeriod;
      barsSinceReseedHalf -= 1;
      if (barsSinceReseedHalf <= 0) {
        barsSinceReseedHalf = ((8 * halfPeriod) | 0);
        subHalf = 0.0;
        periodSumHalf = 0.0;
        rw = 1.0;
        for (jHalf = today - lookbackHalf; jHalf <= today; jHalf += 1) {
          tempReal2 = inReal[jHalf];
          subHalf += tempReal2;
          periodSumHalf += tempReal2 * rw;
          rw += 1;
        }
      }
      halfOut = periodSumHalf / dividerHalf;
      periodSumHalf -= subHalf;
      diffReal = 2.0 * halfOut - fullOut;
      periodSubSqrt += diffReal;
      periodSubSqrt -= dRing[dRing_Idx];
      periodSumSqrt += diffReal * sqrtPeriod;
      /* The outer WMA consumes a DERIVED series that is never
       * materialised, so its rescan walks the de-lag ring: the slots after
       * dRing_Idx (which holds the departing value) and diffReal are the
       * whole window. Oldest first, weight counting up from 1 -- the
       * priming order above.
       */
      barsSinceReseedSqrt -= 1;
      if (barsSinceReseedSqrt <= 0) {
        barsSinceReseedSqrt = ((8 * sqrtPeriod) | 0);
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
        periodSumSqrt += diffReal * sqrtPeriod;
      }
      dRing[dRing_Idx] = diffReal;
      dRing_Idx++;
      if (dRing_Idx > maxIdx_dRing) {
        dRing_Idx = 0;
      }
      outReal[outIdx++] = periodSumSqrt / dividerSqrt;
      periodSumSqrt -= periodSubSqrt;
    }
    if (dRing.length === 50) {
      hma_dRing_slot = dRing;
    }
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/** @internal */
export function hmaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('HMA', 'startIdx', startIdx);
  endIdx = requireInt32('HMA', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('HMA', 'timePeriod', optInTimePeriod);
  requireIndexRange('HMA', startIdx, endIdx);
  const guardLookback = hmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('HMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('HMA', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('HMA', 'real', inReal, guardInLen);
  requireOutput('HMA', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('HMA', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = hmaImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link hma}, {@link hmaLookback}, {@link hmaDisplayShift},
 * {@link hmaOpen} and {@link hmaOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface HmaOptions {
  /**
   * Number of bars in the full-period WMA; the half and square-root periods derive
   * from it (default 20; range 1 to 100000; `Core.INTEGER_DEFAULT` selects the
   * default).
   */
  timePeriod?: number | undefined;
  /**
   * First bar of the requested range (default 0). The lookback's bars before it are
   * still read. Batch calls only.
   */
  startIdx?: number | undefined;
  /**
   * Last bar of the requested range, inclusive (default the last bar of the first
   * input). Batch calls only.
   */
  endIdx?: number | undefined;
  /**
   * Unstable periods and candle settings to compute with; `Core.DEFAULT` when
   * omitted.
   */
  core?: Core | undefined;
  /**
   * Buffer for `values`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outReal?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function hmaOptionsOf(funcName: string, options: HmaOptions | undefined): HmaOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link hma} returns, and {@link hmaOpenAndFill} with its stream. */
export interface HmaResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Hull moving average of the input. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link hma} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HmaOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function hmaLookback(options?: HmaOptions): number {
  const o = hmaOptionsOf('HMA lookback', options);
  return hmaLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('HMA lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link hma}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HmaOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function hmaDisplayShift(outputIdx: number, options?: HmaOptions): number {
  const o = hmaOptionsOf('HMA displayShift', options);
  return hmaDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('HMA displayShift', o.core));
}

/**
 * Hull Moving Average, published by Alan Hull in 2005: a moving average built to
 * track price with far less lag than an [`SMA`](https://ta-lib.org/functions/sma),
 * [`WMA`](https://ta-lib.org/functions/wma) or
 * [`EMA`](https://ta-lib.org/functions/ema) of the same length while staying
 * smooth. It first removes lag by doubling a half-period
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
    requireSeries('HMA', 'real', real);
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('HMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  startIdx = requireInt32('HMA', 'startIdx', startIdx);
  endIdx = requireInt32('HMA', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('HMA', 'timePeriod', optInTimePeriod);
  requireIndexRange('HMA', startIdx, endIdx);
  const guardLookback = hmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('HMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('HMA', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('HMA', 'real', inReal, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('HMA', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealF64 = float64(inReal);
  if (outRealArg !== undefined && overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('HMA', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = hmaImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('HMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live HMA stream: one value per closed bar, bit-identical to {@link hma} over
 * the same series. Open it with {@link hmaOpen} or {@link hmaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/hma](https://ta-lib.org/functions/hma).
 */
export class HmaStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  dividerFull: number = 0;
  /** @internal */
  periodSubFull: number = 0;
  /** @internal */
  periodSumFull: number = 0;
  /** @internal */
  trailingFull: number = 0;
  /** @internal */
  lookbackFull: number = 0;
  /** @internal */
  barsSinceReseedFull: number = 0;
  /** @internal */
  halfPeriod: number = 0;
  /** @internal */
  sqrtPeriod: number = 0;
  /** @internal */
  ringSize: number = 0;
  /** @internal */
  dividerHalf: number = 0;
  /** @internal */
  dividerSqrt: number = 0;
  /** @internal */
  periodSumHalf: number = 0;
  /** @internal */
  subHalf: number = 0;
  /** @internal */
  periodSubSqrt: number = 0;
  /** @internal */
  periodSumSqrt: number = 0;
  /** @internal */
  lookbackHalf: number = 0;
  /** @internal */
  barsSinceReseedHalf: number = 0;
  /** @internal */
  barsSinceReseedSqrt: number = 0;
  /** @internal */
  dRing_Idx: number = 0;
  /** @internal */
  maxIdx_dRing: number = 0;
  /** @internal */
  ringPos_trailingIdxFull: number = 0;
  /** @internal */
  ringCap_trailingIdxFull: number = 0;
  /** @internal */
  ring_trailingIdxFull_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  winPos_jFull: number = 0;
  /** @internal */
  winCap_jFull: number = 1;
  /** @internal */
  win_jFull_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  ringPos_trailingIdxHalf: number = 0;
  /** @internal */
  ringCap_trailingIdxHalf: number = 0;
  /** @internal */
  ring_trailingIdxHalf_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  winPos_jHalf: number = 0;
  /** @internal */
  winCap_jHalf: number = 1;
  /** @internal */
  win_jHalf_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cb_dRing: Float64Array = new Float64Array(1);
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): HmaStream {
    return new HmaStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link hma} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.outRangeCount);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('HMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price series, close by convention.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('HMA update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('HMA update', 'real');
    }
    hmaStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price series, close by convention.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('HMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let cur_outReal = 0;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    if (sp.optInTimePeriod === 2 || sp.optInTimePeriod === 3) {
      let tempReal = 0;
      let fullOut = 0;
      let jFull = 0;
      let tempReal2 = 0;
      let rw = 0;
      let barsSinceReseedFull = sp.barsSinceReseedFull;
      let periodSubFull = sp.periodSubFull;
      let periodSumFull = sp.periodSumFull;
      let trailingFull = sp.trailingFull;
      let pkSlot0 = -1;
      let pkVal0 = 0;
      let pkIdx0 = 0;
      pkSlot0 = sp.winPos_jFull;
      pkVal0 = inReal;
      tempReal = inReal;
      periodSubFull += tempReal;
      periodSubFull -= trailingFull;
      periodSumFull += tempReal * sp.optInTimePeriod;
      barsSinceReseedFull -= 1;
      if (barsSinceReseedFull <= 0) {
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
          pkIdx0 = (sp.winPos_jFull + sp.winCap_jFull - jFull >= sp.winCap_jFull) ? sp.winPos_jFull + sp.winCap_jFull - jFull - sp.winCap_jFull : sp.winPos_jFull + sp.winCap_jFull - jFull;
          tempReal2 = (pkIdx0 !== pkSlot0) ? sp.win_jFull_inReal[pkIdx0] : pkVal0;
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      }
      fullOut = periodSumFull / sp.dividerFull;
      periodSumFull -= periodSubFull;
      cur_outReal = 2.0 * tempReal - fullOut;
    } else {
      let tempReal = 0;
      let fullOut = 0;
      let halfOut = 0;
      let diffReal = 0;
      let jFull = 0;
      let jHalf = 0;
      let q = 0;
      let ringWalk = 0;
      let tempReal2 = 0;
      let rw = 0;
      let barsSinceReseedFull = sp.barsSinceReseedFull;
      let barsSinceReseedHalf = sp.barsSinceReseedHalf;
      let barsSinceReseedSqrt = sp.barsSinceReseedSqrt;
      let dRing_Idx = sp.dRing_Idx;
      let periodSubFull = sp.periodSubFull;
      let periodSumFull = sp.periodSumFull;
      let periodSumHalf = sp.periodSumHalf;
      let periodSumSqrt = sp.periodSumSqrt;
      let subHalf = sp.subHalf;
      let pkSlot0 = -1;
      let pkVal0 = 0;
      let pkSlot1 = -1;
      let pkVal1 = 0;
      let pkIdx0 = 0;
      let pkIdx1 = 0;
      pkSlot0 = sp.winPos_jFull;
      pkVal0 = inReal;
      pkSlot1 = sp.winPos_jHalf;
      pkVal1 = inReal;
      tempReal = inReal;
      tempReal2 = sp.ring_trailingIdxFull_inReal[sp.ringPos_trailingIdxFull];
      periodSubFull += tempReal;
      periodSubFull -= tempReal2;
      periodSumFull += tempReal * sp.optInTimePeriod;
      barsSinceReseedFull -= 1;
      if (barsSinceReseedFull <= 0) {
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
          pkIdx0 = (sp.winPos_jFull + sp.winCap_jFull - jFull >= sp.winCap_jFull) ? sp.winPos_jFull + sp.winCap_jFull - jFull - sp.winCap_jFull : sp.winPos_jFull + sp.winCap_jFull - jFull;
          tempReal2 = (pkIdx0 !== pkSlot0) ? sp.win_jFull_inReal[pkIdx0] : pkVal0;
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      }
      fullOut = periodSumFull / sp.dividerFull;
      periodSumFull -= periodSubFull;
      tempReal2 = sp.ring_trailingIdxHalf_inReal[sp.ringPos_trailingIdxHalf];
      subHalf += tempReal;
      subHalf -= tempReal2;
      periodSumHalf += tempReal * sp.halfPeriod;
      barsSinceReseedHalf -= 1;
      if (barsSinceReseedHalf <= 0) {
        subHalf = 0.0;
        periodSumHalf = 0.0;
        rw = 1.0;
        for (jHalf = sp.lookbackHalf; jHalf >= 0; jHalf -= 1) {
          pkIdx1 = (sp.winPos_jHalf + sp.winCap_jHalf - jHalf >= sp.winCap_jHalf) ? sp.winPos_jHalf + sp.winCap_jHalf - jHalf - sp.winCap_jHalf : sp.winPos_jHalf + sp.winCap_jHalf - jHalf;
          tempReal2 = (pkIdx1 !== pkSlot1) ? sp.win_jHalf_inReal[pkIdx1] : pkVal1;
          subHalf += tempReal2;
          periodSumHalf += tempReal2 * rw;
          rw += 1;
        }
      }
      halfOut = periodSumHalf / sp.dividerHalf;
      periodSumHalf -= subHalf;
      diffReal = 2.0 * halfOut - fullOut;
      periodSumSqrt += diffReal * sp.sqrtPeriod;
      /* The outer WMA consumes a DERIVED series that is never
       * materialised, so its rescan walks the de-lag ring: the slots after
       * dRing_Idx (which holds the departing value) and diffReal are the
       * whole window. Oldest first, weight counting up from 1 -- the
       * priming order above.
       */
      barsSinceReseedSqrt -= 1;
      if (barsSinceReseedSqrt <= 0) {
        periodSumSqrt = 0.0;
        rw = 1.0;
        ringWalk = dRing_Idx;
        for (q = 1; q < sp.ringSize; q += 1) {
          ringWalk += 1;
          if (ringWalk >= sp.ringSize) {
            ringWalk = 0;
          }
          tempReal2 = sp.cb_dRing[ringWalk];
          periodSumSqrt += tempReal2 * rw;
          rw += 1;
        }
        periodSumSqrt += diffReal * sp.sqrtPeriod;
      }
      cur_outReal = periodSumSqrt / sp.dividerSqrt;
    }
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): HmaStream {
    const c = new HmaStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.dividerFull = this.dividerFull;
    c.periodSubFull = this.periodSubFull;
    c.periodSumFull = this.periodSumFull;
    c.trailingFull = this.trailingFull;
    c.lookbackFull = this.lookbackFull;
    c.barsSinceReseedFull = this.barsSinceReseedFull;
    c.halfPeriod = this.halfPeriod;
    c.sqrtPeriod = this.sqrtPeriod;
    c.ringSize = this.ringSize;
    c.dividerHalf = this.dividerHalf;
    c.dividerSqrt = this.dividerSqrt;
    c.periodSumHalf = this.periodSumHalf;
    c.subHalf = this.subHalf;
    c.periodSubSqrt = this.periodSubSqrt;
    c.periodSumSqrt = this.periodSumSqrt;
    c.lookbackHalf = this.lookbackHalf;
    c.barsSinceReseedHalf = this.barsSinceReseedHalf;
    c.barsSinceReseedSqrt = this.barsSinceReseedSqrt;
    c.dRing_Idx = this.dRing_Idx;
    c.maxIdx_dRing = this.maxIdx_dRing;
    c.ringPos_trailingIdxFull = this.ringPos_trailingIdxFull;
    c.ringCap_trailingIdxFull = this.ringCap_trailingIdxFull;
    c.ring_trailingIdxFull_inReal = this.ring_trailingIdxFull_inReal.slice();
    c.winPos_jFull = this.winPos_jFull;
    c.winCap_jFull = this.winCap_jFull;
    c.win_jFull_inReal = this.win_jFull_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.ringPos_trailingIdxHalf = this.ringPos_trailingIdxHalf;
    c.ringCap_trailingIdxHalf = this.ringCap_trailingIdxHalf;
    c.ring_trailingIdxHalf_inReal = this.ring_trailingIdxHalf_inReal.slice();
    c.winPos_jHalf = this.winPos_jHalf;
    c.winCap_jHalf = this.winCap_jHalf;
    c.win_jHalf_inReal = this.win_jHalf_inReal.slice();
    c.cb_dRing = this.cb_dRing.slice();
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function hmaStepImpl(sp: HmaStream, inReal: number): void {
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
    return;
  }
  if (sp.optInTimePeriod === 2 || sp.optInTimePeriod === 3) {
    let tempReal = 0;
    let fullOut = 0;
    let jFull = 0;
    let tempReal2 = 0;
    let rw = 0;
    let ringPosL_trailingIdxFull = 0;
    let ringCapL_trailingIdxFull = 0;
    sp.win_jFull_inReal[sp.winPos_jFull] = inReal;
    tempReal = inReal;
    sp.periodSubFull += tempReal;
    sp.periodSubFull -= sp.trailingFull;
    sp.periodSumFull += tempReal * sp.optInTimePeriod;
    sp.barsSinceReseedFull -= 1;
    if (sp.barsSinceReseedFull <= 0) {
      sp.barsSinceReseedFull = ((8 * sp.optInTimePeriod) | 0);
      sp.periodSubFull = 0.0;
      sp.periodSumFull = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = sp.win_jFull_inReal[(sp.winPos_jFull + sp.winCap_jFull - jFull >= sp.winCap_jFull) ? sp.winPos_jFull + sp.winCap_jFull - jFull - sp.winCap_jFull : sp.winPos_jFull + sp.winCap_jFull - jFull];
        sp.periodSubFull += tempReal2;
        sp.periodSumFull += tempReal2 * rw;
        rw += 1;
      }
    }
    sp.trailingFull = sp.ring_trailingIdxFull_inReal[sp.ringPos_trailingIdxFull];
    fullOut = sp.periodSumFull / sp.dividerFull;
    sp.periodSumFull -= sp.periodSubFull;
    sp.cur_outReal = 2.0 * tempReal - fullOut;
    ringCapL_trailingIdxFull = sp.ringCap_trailingIdxFull;
    ringPosL_trailingIdxFull = sp.ringPos_trailingIdxFull;
    sp.ring_trailingIdxFull_inReal[ringPosL_trailingIdxFull] = inReal;
    ringPosL_trailingIdxFull = ringPosL_trailingIdxFull + 1;
    ringPosL_trailingIdxFull = ringPosL_trailingIdxFull & (ringPosL_trailingIdxFull - ringCapL_trailingIdxFull >> 31);
    sp.ringPos_trailingIdxFull = ringPosL_trailingIdxFull;
    sp.winPos_jFull = sp.winPos_jFull + 1;
    if (sp.winPos_jFull >= sp.winCap_jFull) {
      sp.winPos_jFull = 0;
    }
  } else {
    let tempReal = 0;
    let fullOut = 0;
    let halfOut = 0;
    let diffReal = 0;
    let jFull = 0;
    let jHalf = 0;
    let q = 0;
    let ringWalk = 0;
    let tempReal2 = 0;
    let rw = 0;
    let ringPosL_trailingIdxFull = 0;
    let ringPosL_trailingIdxHalf = 0;
    let ringCapL_trailingIdxFull = 0;
    let ringCapL_trailingIdxHalf = 0;
    sp.win_jFull_inReal[sp.winPos_jFull] = inReal;
    sp.win_jHalf_inReal[sp.winPos_jHalf] = inReal;
    tempReal = inReal;
    tempReal2 = sp.ring_trailingIdxFull_inReal[sp.ringPos_trailingIdxFull];
    sp.periodSubFull += tempReal;
    sp.periodSubFull -= tempReal2;
    sp.periodSumFull += tempReal * sp.optInTimePeriod;
    sp.barsSinceReseedFull -= 1;
    if (sp.barsSinceReseedFull <= 0) {
      sp.barsSinceReseedFull = ((8 * sp.optInTimePeriod) | 0);
      sp.periodSubFull = 0.0;
      sp.periodSumFull = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = sp.win_jFull_inReal[(sp.winPos_jFull + sp.winCap_jFull - jFull >= sp.winCap_jFull) ? sp.winPos_jFull + sp.winCap_jFull - jFull - sp.winCap_jFull : sp.winPos_jFull + sp.winCap_jFull - jFull];
        sp.periodSubFull += tempReal2;
        sp.periodSumFull += tempReal2 * rw;
        rw += 1;
      }
    }
    fullOut = sp.periodSumFull / sp.dividerFull;
    sp.periodSumFull -= sp.periodSubFull;
    tempReal2 = sp.ring_trailingIdxHalf_inReal[sp.ringPos_trailingIdxHalf];
    sp.subHalf += tempReal;
    sp.subHalf -= tempReal2;
    sp.periodSumHalf += tempReal * sp.halfPeriod;
    sp.barsSinceReseedHalf -= 1;
    if (sp.barsSinceReseedHalf <= 0) {
      sp.barsSinceReseedHalf = ((8 * sp.halfPeriod) | 0);
      sp.subHalf = 0.0;
      sp.periodSumHalf = 0.0;
      rw = 1.0;
      for (jHalf = sp.lookbackHalf; jHalf >= 0; jHalf -= 1) {
        tempReal2 = sp.win_jHalf_inReal[(sp.winPos_jHalf + sp.winCap_jHalf - jHalf >= sp.winCap_jHalf) ? sp.winPos_jHalf + sp.winCap_jHalf - jHalf - sp.winCap_jHalf : sp.winPos_jHalf + sp.winCap_jHalf - jHalf];
        sp.subHalf += tempReal2;
        sp.periodSumHalf += tempReal2 * rw;
        rw += 1;
      }
    }
    halfOut = sp.periodSumHalf / sp.dividerHalf;
    sp.periodSumHalf -= sp.subHalf;
    diffReal = 2.0 * halfOut - fullOut;
    sp.periodSubSqrt += diffReal;
    sp.periodSubSqrt -= sp.cb_dRing[sp.dRing_Idx];
    sp.periodSumSqrt += diffReal * sp.sqrtPeriod;
    /* The outer WMA consumes a DERIVED series that is never
     * materialised, so its rescan walks the de-lag ring: the slots after
     * dRing_Idx (which holds the departing value) and diffReal are the
     * whole window. Oldest first, weight counting up from 1 -- the
     * priming order above.
     */
    sp.barsSinceReseedSqrt -= 1;
    if (sp.barsSinceReseedSqrt <= 0) {
      sp.barsSinceReseedSqrt = ((8 * sp.sqrtPeriod) | 0);
      sp.periodSubSqrt = 0.0;
      sp.periodSumSqrt = 0.0;
      rw = 1.0;
      ringWalk = sp.dRing_Idx;
      for (q = 1; q < sp.ringSize; q += 1) {
        ringWalk += 1;
        if (ringWalk >= sp.ringSize) {
          ringWalk = 0;
        }
        tempReal2 = sp.cb_dRing[ringWalk];
        sp.periodSubSqrt += tempReal2;
        sp.periodSumSqrt += tempReal2 * rw;
        rw += 1;
      }
      sp.periodSubSqrt += diffReal;
      sp.periodSumSqrt += diffReal * sp.sqrtPeriod;
    }
    sp.cb_dRing[sp.dRing_Idx] = diffReal;
    sp.dRing_Idx = sp.dRing_Idx + 1;
    if (sp.dRing_Idx > sp.maxIdx_dRing) {
      sp.dRing_Idx = 0;
    }
    sp.cur_outReal = sp.periodSumSqrt / sp.dividerSqrt;
    sp.periodSumSqrt -= sp.periodSubSqrt;
    ringCapL_trailingIdxFull = sp.ringCap_trailingIdxFull;
    ringPosL_trailingIdxFull = sp.ringPos_trailingIdxFull;
    sp.ring_trailingIdxFull_inReal[ringPosL_trailingIdxFull] = inReal;
    ringPosL_trailingIdxFull = ringPosL_trailingIdxFull + 1;
    ringPosL_trailingIdxFull = ringPosL_trailingIdxFull & (ringPosL_trailingIdxFull - ringCapL_trailingIdxFull >> 31);
    sp.ringPos_trailingIdxFull = ringPosL_trailingIdxFull;
    ringCapL_trailingIdxHalf = sp.ringCap_trailingIdxHalf;
    ringPosL_trailingIdxHalf = sp.ringPos_trailingIdxHalf;
    sp.ring_trailingIdxHalf_inReal[ringPosL_trailingIdxHalf] = inReal;
    ringPosL_trailingIdxHalf = ringPosL_trailingIdxHalf + 1;
    ringPosL_trailingIdxHalf = ringPosL_trailingIdxHalf & (ringPosL_trailingIdxHalf - ringCapL_trailingIdxHalf >> 31);
    sp.ringPos_trailingIdxHalf = ringPosL_trailingIdxHalf;
    sp.winPos_jFull = sp.winPos_jFull + 1;
    if (sp.winPos_jFull >= sp.winCap_jFull) {
      sp.winPos_jFull = 0;
    }
    sp.winPos_jHalf = sp.winPos_jHalf + 1;
    if (sp.winPos_jHalf >= sp.winCap_jHalf) {
      sp.winPos_jHalf = 0;
    }
  }
}

function hmaOpenImpl(
  sp: HmaStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === 1) {
    let fillLb = hmaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.dividerFull = 0;
    sp.periodSubFull = 0;
    sp.periodSumFull = 0;
    sp.trailingFull = 0;
    sp.lookbackFull = 0;
    sp.barsSinceReseedFull = 0;
    sp.halfPeriod = 0;
    sp.sqrtPeriod = 0;
    sp.ringSize = 0;
    sp.dividerHalf = 0;
    sp.dividerSqrt = 0;
    sp.periodSumHalf = 0;
    sp.subHalf = 0;
    sp.periodSubSqrt = 0;
    sp.periodSumSqrt = 0;
    sp.lookbackHalf = 0;
    sp.barsSinceReseedHalf = 0;
    sp.barsSinceReseedSqrt = 0;
    sp.dRing_Idx = 0;
    sp.maxIdx_dRing = 0;
    sp.ringPos_trailingIdxFull = 0;
    sp.ringCap_trailingIdxFull = 0;
    sp.ring_trailingIdxFull_inReal = new Float64Array(1);
    sp.winPos_jFull = 0;
    sp.winCap_jFull = 1;
    sp.win_jFull_inReal = new Float64Array(1);
    sp.ringPos_trailingIdxHalf = 0;
    sp.ringCap_trailingIdxHalf = 0;
    sp.ring_trailingIdxHalf_inReal = new Float64Array(1);
    sp.winPos_jHalf = 0;
    sp.winCap_jHalf = 1;
    sp.win_jHalf_inReal = new Float64Array(1);
    sp.cb_dRing = new Float64Array(1);
    outBegIdx.value = fillLb;
    outNBElement.value = historyLen - fillLb;
    if (outStride === 0) {
      outReal[0] = inReal[historyLen - 1];
    } else {
      for (let fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++) {
        outReal[fillIdx] = inReal[fillLb + fillIdx];
      }
    }
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod === 2 || optInTimePeriod === 3) {
    let lookbackTotal = 0;
    let lookbackSqrt = 0;
    let halfPeriod = 0;
    let sqrtPeriod = 0;
    let ringSize = 0;
    let wmaStartIdx = 0;
    let today = 0;
    let outIdx = 0;
    let i = 0;
    let dividerFull = 0;
    let dividerHalf = 0;
    let dividerSqrt = 0;
    let trailingIdxFull = 0;
    let periodSubFull = 0;
    let periodSumFull = 0;
    let trailingFull = 0;
    let periodSumHalf = 0;
    let subHalf = 0;
    let periodSubSqrt = 0;
    let periodSumSqrt = 0;
    let tempReal = 0;
    let fullOut = 0;
    let jFull = 0;
    let lookbackFull = 0;
    let lookbackHalf = 0;
    let barsSinceReseedFull = 0;
    let barsSinceReseedHalf = 0;
    let barsSinceReseedSqrt = 0;
    let tempReal2 = 0;
    let w = 0;
    let rw = 0;
    let dRing_Idx = 0;
    let maxIdx_dRing = 0;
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
     * (periodSub/periodSum, trailing subtract), so this fused pass is
     * BIT-IDENTICAL to composing three TA_WMA calls -- the composite
     * differential in test_composite1.c holds it to that, memcmp-exact.
     */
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
      return RetCode.INSUFFICIENT_HISTORY;
    }
    /* The two price WMAs are anchored where the first de-lagged value is
     * needed: lookbackSqrt bars before the first requested output.
     * wmaStartIdx >= optInTimePeriod-1 is implied by the clamp above.
     */
    wmaStartIdx = startIdx - lookbackSqrt;
    dividerFull = optInTimePeriod * (optInTimePeriod + 1) / 2.0;
    /* Prime the full-period WMA over the optInTimePeriod-1 bars before
     * wmaStartIdx, exactly as TA_WMA does (weights 1..period-1).
     */
    lookbackFull = optInTimePeriod - 1;
    periodSubFull = 0.0;
    periodSumFull = 0.0;
    trailingIdxFull = wmaStartIdx - lookbackFull;
    i = trailingIdxFull;
    w = 1.0;
    while (i < wmaStartIdx) {
      tempReal = inReal[i];
      i += 1;
      periodSubFull += tempReal;
      periodSumFull += tempReal * w;
      w += 1;
    }
    barsSinceReseedFull = ((8 * optInTimePeriod) | 0);
    trailingFull = 0.0;
    outIdx = 0;
    /* sqrtPeriod == 1 exactly when optInTimePeriod is 2 or 3; stated on the
     * param so the stream analyzer sees a param-pure dual-mode split.
     */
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
      periodSubFull += tempReal;
      periodSubFull -= trailingFull;
      periodSumFull += tempReal * optInTimePeriod;
      barsSinceReseedFull -= 1;
      if (barsSinceReseedFull <= 0) {
        barsSinceReseedFull = ((8 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      }
      trailingFull = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      fullOut = periodSumFull / dividerFull;
      periodSumFull -= periodSubFull;
      outReal[((outIdx++ * outStride) | 0)] = 2.0 * tempReal - fullOut;
    }
    outBegIdx.value = startIdx;
    outNBElement.value = outIdx;
    const cap_trailingIdxFull = today - trailingIdxFull;
    if (cap_trailingIdxFull < 1 || cap_trailingIdxFull > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_trailingIdxFull = cap_trailingIdxFull > 0 ? cap_trailingIdxFull : 1;
    const capRing_trailingIdxFull_inReal = new Float64Array(allocN_trailingIdxFull);
    capRing_trailingIdxFull_inReal.set(inReal.subarray(historyLen - cap_trailingIdxFull, historyLen), 0);
    const cap_jFull = lookbackFull + 1;
    if (cap_jFull < 1 || cap_jFull > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const capWin_jFull_inReal = inReal.slice(historyLen - cap_jFull, historyLen);
    sp.optInTimePeriod = optInTimePeriod;
    sp.dividerFull = dividerFull;
    sp.periodSubFull = periodSubFull;
    sp.periodSumFull = periodSumFull;
    sp.trailingFull = trailingFull;
    sp.lookbackFull = lookbackFull;
    sp.barsSinceReseedFull = barsSinceReseedFull;
    sp.halfPeriod = halfPeriod;
    sp.sqrtPeriod = sqrtPeriod;
    sp.ringSize = ringSize;
    sp.dividerHalf = dividerHalf;
    sp.dividerSqrt = dividerSqrt;
    sp.periodSumHalf = periodSumHalf;
    sp.subHalf = subHalf;
    sp.periodSubSqrt = periodSubSqrt;
    sp.periodSumSqrt = periodSumSqrt;
    sp.lookbackHalf = lookbackHalf;
    sp.barsSinceReseedHalf = barsSinceReseedHalf;
    sp.barsSinceReseedSqrt = barsSinceReseedSqrt;
    sp.dRing_Idx = dRing_Idx;
    sp.maxIdx_dRing = maxIdx_dRing;
    sp.ringPos_trailingIdxFull = 0;
    sp.ringCap_trailingIdxFull = cap_trailingIdxFull;
    sp.ring_trailingIdxFull_inReal = capRing_trailingIdxFull_inReal;
    sp.winPos_jFull = 0;
    sp.winCap_jFull = cap_jFull;
    sp.win_jFull_inReal = capWin_jFull_inReal;
    sp.ring_trailingIdxHalf_inReal = new Float64Array(1);
    sp.win_jHalf_inReal = new Float64Array(1);
    sp.cb_dRing = new Float64Array(1);
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  } else {
    let lookbackTotal = 0;
    let lookbackSqrt = 0;
    let halfPeriod = 0;
    let sqrtPeriod = 0;
    let ringSize = 0;
    let wmaStartIdx = 0;
    let today = 0;
    let outIdx = 0;
    let i = 0;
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
    let barsSinceReseedFull = 0;
    let barsSinceReseedHalf = 0;
    let barsSinceReseedSqrt = 0;
    let tempReal2 = 0;
    let w = 0;
    let rw = 0;
    let dRing!: Float64Array;
    let dRing_Idx = 0;
    let maxIdx_dRing = 0;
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
     * (periodSub/periodSum, trailing subtract), so this fused pass is
     * BIT-IDENTICAL to composing three TA_WMA calls -- the composite
     * differential in test_composite1.c holds it to that, memcmp-exact.
     */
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
      return RetCode.INSUFFICIENT_HISTORY;
    }
    /* The two price WMAs are anchored where the first de-lagged value is
     * needed: lookbackSqrt bars before the first requested output.
     * wmaStartIdx >= optInTimePeriod-1 is implied by the clamp above.
     */
    wmaStartIdx = startIdx - lookbackSqrt;
    dividerFull = optInTimePeriod * (optInTimePeriod + 1) / 2.0;
    /* Prime the full-period WMA over the optInTimePeriod-1 bars before
     * wmaStartIdx, exactly as TA_WMA does (weights 1..period-1).
     */
    lookbackFull = optInTimePeriod - 1;
    periodSubFull = 0.0;
    periodSumFull = 0.0;
    trailingIdxFull = wmaStartIdx - lookbackFull;
    i = trailingIdxFull;
    w = 1.0;
    while (i < wmaStartIdx) {
      tempReal = inReal[i];
      i += 1;
      periodSubFull += tempReal;
      periodSumFull += tempReal * w;
      w += 1;
    }
    barsSinceReseedFull = ((8 * optInTimePeriod) | 0);
    trailingFull = 0.0;
    outIdx = 0;
    /* sqrtPeriod == 1 exactly when optInTimePeriod is 2 or 3; stated on the
     * param so the stream analyzer sees a param-pure dual-mode split.
     */
    /* General regime: optInTimePeriod >= 4, so halfPeriod >= 2 and
     * sqrtPeriod >= 2 -- no period-1 special cases below this point.
     */
    dividerHalf = halfPeriod * (halfPeriod + 1) / 2.0;
    dividerSqrt = sqrtPeriod * (sqrtPeriod + 1) / 2.0;
    /* Prime the half-period WMA the same way. */
    lookbackHalf = halfPeriod - 1;
    periodSubHalf = 0.0;
    periodSumHalf = 0.0;
    trailingIdxHalf = wmaStartIdx - lookbackHalf;
    i = trailingIdxHalf;
    w = 1.0;
    while (i < wmaStartIdx) {
      tempReal = inReal[i];
      i += 1;
      periodSubHalf += tempReal;
      periodSumHalf += tempReal * w;
      w += 1;
    }
    barsSinceReseedHalf = ((8 * halfPeriod) | 0);
    trailingHalf = 0.0;
    /* The de-lagged value computed at bar t leaves the outer WMA's window
     * sqrtPeriod bars later, so a single-cursor ring of sqrtPeriod slots
     * still holds it when it leaves: subtract the slot, overwrite it with
     * the current value, advance. The slot the warm-up does not fill is the
     * first bar's departing value, which is zero.
     */
    ringSize = sqrtPeriod;
    if (ringSize < 1) {
      return RetCode.INTERNAL_ERROR;
    }
    dRing = new Float64Array(ringSize);
    maxIdx_dRing = ringSize - 1;
    dRing_Idx = 0;
    dRing[ringSize - 1] = 0.0;
    /* Warm-up: the sqrtPeriod-1 de-lagged values before the first output
     * prime the outer WMA (weights 1..sqrtPeriod-1) and fill the ring.
     */
    periodSubSqrt = 0.0;
    periodSumSqrt = 0.0;
    w = 1.0;
    for (today = wmaStartIdx; today < startIdx; today += 1) {
      tempReal = inReal[today];
      periodSubFull += tempReal;
      periodSubFull -= trailingFull;
      periodSumFull += tempReal * optInTimePeriod;
      barsSinceReseedFull -= 1;
      if (barsSinceReseedFull <= 0) {
        barsSinceReseedFull = ((8 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      }
      trailingFull = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      fullOut = periodSumFull / dividerFull;
      periodSumFull -= periodSubFull;
      periodSubHalf += tempReal;
      periodSubHalf -= trailingHalf;
      periodSumHalf += tempReal * halfPeriod;
      barsSinceReseedHalf -= 1;
      if (barsSinceReseedHalf <= 0) {
        barsSinceReseedHalf = ((8 * halfPeriod) | 0);
        periodSubHalf = 0.0;
        periodSumHalf = 0.0;
        rw = 1.0;
        for (jHalf = today - lookbackHalf; jHalf <= today; jHalf += 1) {
          tempReal2 = inReal[jHalf];
          periodSubHalf += tempReal2;
          periodSumHalf += tempReal2 * rw;
          rw += 1;
        }
      }
      trailingHalf = inReal[trailingIdxHalf];
      trailingIdxHalf += 1;
      halfOut = periodSumHalf / dividerHalf;
      periodSumHalf -= periodSubHalf;
      diffReal = 2.0 * halfOut - fullOut;
      periodSubSqrt += diffReal;
      periodSumSqrt += diffReal * w;
      w += 1;
      dRing[dRing_Idx] = diffReal;
      dRing_Idx++;
      if (dRing_Idx > maxIdx_dRing) {
        dRing_Idx = 0;
      }
    }
    barsSinceReseedSqrt = ((8 * sqrtPeriod) | 0);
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
     */
    for (today = startIdx; today <= endIdx; today += 1) {
      tempReal = inReal[today];
      tempReal2 = inReal[trailingIdxFull];
      trailingIdxFull += 1;
      periodSubFull += tempReal;
      periodSubFull -= tempReal2;
      periodSumFull += tempReal * optInTimePeriod;
      barsSinceReseedFull -= 1;
      if (barsSinceReseedFull <= 0) {
        barsSinceReseedFull = ((8 * optInTimePeriod) | 0);
        periodSubFull = 0.0;
        periodSumFull = 0.0;
        rw = 1.0;
        for (jFull = today - lookbackFull; jFull <= today; jFull += 1) {
          tempReal2 = inReal[jFull];
          periodSubFull += tempReal2;
          periodSumFull += tempReal2 * rw;
          rw += 1;
        }
      }
      fullOut = periodSumFull / dividerFull;
      periodSumFull -= periodSubFull;
      tempReal2 = inReal[trailingIdxHalf];
      trailingIdxHalf += 1;
      subHalf += tempReal;
      subHalf -= tempReal2;
      periodSumHalf += tempReal * halfPeriod;
      barsSinceReseedHalf -= 1;
      if (barsSinceReseedHalf <= 0) {
        barsSinceReseedHalf = ((8 * halfPeriod) | 0);
        subHalf = 0.0;
        periodSumHalf = 0.0;
        rw = 1.0;
        for (jHalf = today - lookbackHalf; jHalf <= today; jHalf += 1) {
          tempReal2 = inReal[jHalf];
          subHalf += tempReal2;
          periodSumHalf += tempReal2 * rw;
          rw += 1;
        }
      }
      halfOut = periodSumHalf / dividerHalf;
      periodSumHalf -= subHalf;
      diffReal = 2.0 * halfOut - fullOut;
      periodSubSqrt += diffReal;
      periodSubSqrt -= dRing[dRing_Idx];
      periodSumSqrt += diffReal * sqrtPeriod;
      /* The outer WMA consumes a DERIVED series that is never
       * materialised, so its rescan walks the de-lag ring: the slots after
       * dRing_Idx (which holds the departing value) and diffReal are the
       * whole window. Oldest first, weight counting up from 1 -- the
       * priming order above.
       */
      barsSinceReseedSqrt -= 1;
      if (barsSinceReseedSqrt <= 0) {
        barsSinceReseedSqrt = ((8 * sqrtPeriod) | 0);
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
        periodSumSqrt += diffReal * sqrtPeriod;
      }
      dRing[dRing_Idx] = diffReal;
      dRing_Idx++;
      if (dRing_Idx > maxIdx_dRing) {
        dRing_Idx = 0;
      }
      outReal[((outIdx++ * outStride) | 0)] = periodSumSqrt / dividerSqrt;
      periodSumSqrt -= periodSubSqrt;
    }
    outBegIdx.value = startIdx;
    outNBElement.value = outIdx;
    const cap_trailingIdxFull = today - trailingIdxFull;
    if (cap_trailingIdxFull < 1 || cap_trailingIdxFull > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_trailingIdxFull = cap_trailingIdxFull > 0 ? cap_trailingIdxFull : 1;
    const capRing_trailingIdxFull_inReal = new Float64Array(allocN_trailingIdxFull);
    capRing_trailingIdxFull_inReal.set(inReal.subarray(historyLen - cap_trailingIdxFull, historyLen), 0);
    const cap_trailingIdxHalf = today - trailingIdxHalf;
    if (cap_trailingIdxHalf < 1 || cap_trailingIdxHalf > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_trailingIdxHalf = cap_trailingIdxHalf > 0 ? cap_trailingIdxHalf : 1;
    const capRing_trailingIdxHalf_inReal = new Float64Array(allocN_trailingIdxHalf);
    capRing_trailingIdxHalf_inReal.set(inReal.subarray(historyLen - cap_trailingIdxHalf, historyLen), 0);
    const cap_jFull = lookbackFull + 1;
    if (cap_jFull < 1 || cap_jFull > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const capWin_jFull_inReal = inReal.slice(historyLen - cap_jFull, historyLen);
    const cap_jHalf = lookbackHalf + 1;
    if (cap_jHalf < 1 || cap_jHalf > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const capWin_jHalf_inReal = inReal.slice(historyLen - cap_jHalf, historyLen);
    const capCb_dRing = maxIdx_dRing + 1;
    if (capCb_dRing > historyLen + 1) {
      return RetCode.INTERNAL_ERROR;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.dividerFull = dividerFull;
    sp.periodSubFull = periodSubFull;
    sp.periodSumFull = periodSumFull;
    sp.trailingFull = trailingFull;
    sp.lookbackFull = lookbackFull;
    sp.barsSinceReseedFull = barsSinceReseedFull;
    sp.halfPeriod = halfPeriod;
    sp.sqrtPeriod = sqrtPeriod;
    sp.ringSize = ringSize;
    sp.dividerHalf = dividerHalf;
    sp.dividerSqrt = dividerSqrt;
    sp.periodSumHalf = periodSumHalf;
    sp.subHalf = subHalf;
    sp.periodSubSqrt = periodSubSqrt;
    sp.periodSumSqrt = periodSumSqrt;
    sp.lookbackHalf = lookbackHalf;
    sp.barsSinceReseedHalf = barsSinceReseedHalf;
    sp.barsSinceReseedSqrt = barsSinceReseedSqrt;
    sp.dRing_Idx = dRing_Idx;
    sp.maxIdx_dRing = maxIdx_dRing;
    sp.ringPos_trailingIdxFull = 0;
    sp.ringCap_trailingIdxFull = cap_trailingIdxFull;
    sp.ring_trailingIdxFull_inReal = capRing_trailingIdxFull_inReal;
    sp.ringPos_trailingIdxHalf = 0;
    sp.ringCap_trailingIdxHalf = cap_trailingIdxHalf;
    sp.ring_trailingIdxHalf_inReal = capRing_trailingIdxHalf_inReal;
    sp.winPos_jFull = 0;
    sp.winCap_jFull = cap_jFull;
    sp.win_jFull_inReal = capWin_jFull_inReal;
    sp.winPos_jHalf = 0;
    sp.winCap_jHalf = cap_jHalf;
    sp.win_jHalf_inReal = capWin_jHalf_inReal;
    sp.cb_dRing = dRing;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
}

/** @internal */
export function hmaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): HmaStream {
  const sp = HmaStream.of(core);
  const retCode = hmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HMA openAndFill', inReal.length, startIdx, hmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && hmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('HMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('HMA openAndFill', retCode);
}

/** @internal */
export function hmaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): HmaStream {
  const sp = HmaStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = hmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HMA open', inReal.length, startIdx, hmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && hmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('HMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('HMA open', retCode);
}

/** @internal */
export function hmaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): HmaStream {
  optInTimePeriod = requireInt32('HMA open', 'timePeriod', optInTimePeriod);
  requireArgument('HMA open', 'real', inReal);
  requireHistory('HMA open', 'real', inReal.length);
  return hmaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function hmaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): HmaStream {
  optInTimePeriod = requireInt32('HMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('HMA openAndFill', 'real', inReal);
  requireHistory('HMA openAndFill', 'real', inReal.length);
  const guardLookback = hmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('HMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('HMA openAndFill', inReal.length, guardLookback);
  requireOutput('HMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('HMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('HMA openAndFill', 'outReal', 'real');
  }
  return hmaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live HMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link hma} there.
 *
 * @param real - Warm-up history. Source price series, close by convention.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `hmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { hmaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = hmaOpen(series, { timePeriod: 20 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function hmaOpen(real: ArrayLike<number>, options?: HmaOptions): HmaStream {
  const o = hmaOptionsOf('HMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('HMA open', o.core);
  return hmaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link hmaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link hma}.
 *
 * @param real - Warm-up history. Source price series, close by convention.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link HmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link hma} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `hmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { hmaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = hmaOpenAndFill(series, { timePeriod: 20 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function hmaOpenAndFill(real: ArrayLike<number>, options?: HmaOptions): HmaResult & { stream: HmaStream } {
  const o = hmaOptionsOf('HMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('HMA openAndFill', o.core);
  const capacity = fillCapacity(hmaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = hmaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function hmaStepTape(sp: HmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  if (sp.optInTimePeriod === 2 || sp.optInTimePeriod === 3) {
    let tempReal = 0;
    let fullOut = 0;
    let jFull = 0;
    let tempReal2 = 0;
    let rw = 0;
    tempReal = inReal;
    sp.periodSubFull += tempReal;
    sp.periodSubFull -= sp.trailingFull;
    sp.periodSumFull += tempReal * sp.optInTimePeriod;
    sp.barsSinceReseedFull -= 1;
    if (sp.barsSinceReseedFull <= 0) {
      sp.barsSinceReseedFull = ((8 * sp.optInTimePeriod) | 0);
      sp.periodSubFull = 0.0;
      sp.periodSumFull = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = tape[(tapeBase - jFull) & tapeMask];
        sp.periodSubFull += tempReal2;
        sp.periodSumFull += tempReal2 * rw;
        rw += 1;
      }
    }
    sp.trailingFull = tape[(tapeBase - sp.ringCap_trailingIdxFull) & tapeMask];
    fullOut = sp.periodSumFull / sp.dividerFull;
    sp.periodSumFull -= sp.periodSubFull;
    sp.cur_outReal = 2.0 * tempReal - fullOut;
  } else {
    let tempReal = 0;
    let fullOut = 0;
    let halfOut = 0;
    let diffReal = 0;
    let jFull = 0;
    let jHalf = 0;
    let q = 0;
    let ringWalk = 0;
    let tempReal2 = 0;
    let rw = 0;
    tempReal = inReal;
    tempReal2 = tape[(tapeBase - sp.ringCap_trailingIdxFull) & tapeMask];
    sp.periodSubFull += tempReal;
    sp.periodSubFull -= tempReal2;
    sp.periodSumFull += tempReal * sp.optInTimePeriod;
    sp.barsSinceReseedFull -= 1;
    if (sp.barsSinceReseedFull <= 0) {
      sp.barsSinceReseedFull = ((8 * sp.optInTimePeriod) | 0);
      sp.periodSubFull = 0.0;
      sp.periodSumFull = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = tape[(tapeBase - jFull) & tapeMask];
        sp.periodSubFull += tempReal2;
        sp.periodSumFull += tempReal2 * rw;
        rw += 1;
      }
    }
    fullOut = sp.periodSumFull / sp.dividerFull;
    sp.periodSumFull -= sp.periodSubFull;
    tempReal2 = tape[(tapeBase - sp.ringCap_trailingIdxHalf) & tapeMask];
    sp.subHalf += tempReal;
    sp.subHalf -= tempReal2;
    sp.periodSumHalf += tempReal * sp.halfPeriod;
    sp.barsSinceReseedHalf -= 1;
    if (sp.barsSinceReseedHalf <= 0) {
      sp.barsSinceReseedHalf = ((8 * sp.halfPeriod) | 0);
      sp.subHalf = 0.0;
      sp.periodSumHalf = 0.0;
      rw = 1.0;
      for (jHalf = sp.lookbackHalf; jHalf >= 0; jHalf -= 1) {
        tempReal2 = tape[(tapeBase - jHalf) & tapeMask];
        sp.subHalf += tempReal2;
        sp.periodSumHalf += tempReal2 * rw;
        rw += 1;
      }
    }
    halfOut = sp.periodSumHalf / sp.dividerHalf;
    sp.periodSumHalf -= sp.subHalf;
    diffReal = 2.0 * halfOut - fullOut;
    sp.periodSubSqrt += diffReal;
    sp.periodSubSqrt -= sp.cb_dRing[sp.dRing_Idx];
    sp.periodSumSqrt += diffReal * sp.sqrtPeriod;
    /* The outer WMA consumes a DERIVED series that is never
     * materialised, so its rescan walks the de-lag ring: the slots after
     * dRing_Idx (which holds the departing value) and diffReal are the
     * whole window. Oldest first, weight counting up from 1 -- the
     * priming order above.
     */
    sp.barsSinceReseedSqrt -= 1;
    if (sp.barsSinceReseedSqrt <= 0) {
      sp.barsSinceReseedSqrt = ((8 * sp.sqrtPeriod) | 0);
      sp.periodSubSqrt = 0.0;
      sp.periodSumSqrt = 0.0;
      rw = 1.0;
      ringWalk = sp.dRing_Idx;
      for (q = 1; q < sp.ringSize; q += 1) {
        ringWalk += 1;
        if (ringWalk >= sp.ringSize) {
          ringWalk = 0;
        }
        tempReal2 = sp.cb_dRing[ringWalk];
        sp.periodSubSqrt += tempReal2;
        sp.periodSumSqrt += tempReal2 * rw;
        rw += 1;
      }
      sp.periodSubSqrt += diffReal;
      sp.periodSumSqrt += diffReal * sp.sqrtPeriod;
    }
    sp.cb_dRing[sp.dRing_Idx] = diffReal;
    sp.dRing_Idx = sp.dRing_Idx + 1;
    if (sp.dRing_Idx > sp.maxIdx_dRing) {
      sp.dRing_Idx = 0;
    }
    sp.cur_outReal = sp.periodSumSqrt / sp.dividerSqrt;
    sp.periodSumSqrt -= sp.periodSubSqrt;
  }
  sp.outRangeCount++;
  return sp.cur_outReal;
}

/** @internal */
export function hmaPeekTape(sp: HmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let cur_outReal = 0;
  if (sp.optInTimePeriod === 2 || sp.optInTimePeriod === 3) {
    let tempReal = 0;
    let fullOut = 0;
    let jFull = 0;
    let tempReal2 = 0;
    let rw = 0;
    let barsSinceReseedFull = sp.barsSinceReseedFull;
    let periodSubFull = sp.periodSubFull;
    let periodSumFull = sp.periodSumFull;
    let trailingFull = sp.trailingFull;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = tapeBase & tapeMask;
    pkVal0 = inReal;
    tempReal = inReal;
    periodSubFull += tempReal;
    periodSubFull -= trailingFull;
    periodSumFull += tempReal * sp.optInTimePeriod;
    barsSinceReseedFull -= 1;
    if (barsSinceReseedFull <= 0) {
      periodSubFull = 0.0;
      periodSumFull = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = (((tapeBase - jFull) & tapeMask) !== pkSlot0) ? tape[(tapeBase - jFull) & tapeMask] : pkVal0;
        periodSubFull += tempReal2;
        periodSumFull += tempReal2 * rw;
        rw += 1;
      }
    }
    fullOut = periodSumFull / sp.dividerFull;
    periodSumFull -= periodSubFull;
    cur_outReal = 2.0 * tempReal - fullOut;
  } else {
    let tempReal = 0;
    let fullOut = 0;
    let halfOut = 0;
    let diffReal = 0;
    let jFull = 0;
    let jHalf = 0;
    let q = 0;
    let ringWalk = 0;
    let tempReal2 = 0;
    let rw = 0;
    let barsSinceReseedFull = sp.barsSinceReseedFull;
    let barsSinceReseedHalf = sp.barsSinceReseedHalf;
    let barsSinceReseedSqrt = sp.barsSinceReseedSqrt;
    let dRing_Idx = sp.dRing_Idx;
    let periodSubFull = sp.periodSubFull;
    let periodSumFull = sp.periodSumFull;
    let periodSumHalf = sp.periodSumHalf;
    let periodSumSqrt = sp.periodSumSqrt;
    let subHalf = sp.subHalf;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = tapeBase & tapeMask;
    pkVal0 = inReal;
    tempReal = inReal;
    tempReal2 = tape[(tapeBase - sp.ringCap_trailingIdxFull) & tapeMask];
    periodSubFull += tempReal;
    periodSubFull -= tempReal2;
    periodSumFull += tempReal * sp.optInTimePeriod;
    barsSinceReseedFull -= 1;
    if (barsSinceReseedFull <= 0) {
      periodSubFull = 0.0;
      periodSumFull = 0.0;
      rw = 1.0;
      for (jFull = sp.lookbackFull; jFull >= 0; jFull -= 1) {
        tempReal2 = (((tapeBase - jFull) & tapeMask) !== pkSlot0) ? tape[(tapeBase - jFull) & tapeMask] : pkVal0;
        periodSubFull += tempReal2;
        periodSumFull += tempReal2 * rw;
        rw += 1;
      }
    }
    fullOut = periodSumFull / sp.dividerFull;
    periodSumFull -= periodSubFull;
    tempReal2 = tape[(tapeBase - sp.ringCap_trailingIdxHalf) & tapeMask];
    subHalf += tempReal;
    subHalf -= tempReal2;
    periodSumHalf += tempReal * sp.halfPeriod;
    barsSinceReseedHalf -= 1;
    if (barsSinceReseedHalf <= 0) {
      subHalf = 0.0;
      periodSumHalf = 0.0;
      rw = 1.0;
      for (jHalf = sp.lookbackHalf; jHalf >= 0; jHalf -= 1) {
        tempReal2 = (((tapeBase - jHalf) & tapeMask) !== pkSlot0) ? tape[(tapeBase - jHalf) & tapeMask] : pkVal0;
        subHalf += tempReal2;
        periodSumHalf += tempReal2 * rw;
        rw += 1;
      }
    }
    halfOut = periodSumHalf / sp.dividerHalf;
    periodSumHalf -= subHalf;
    diffReal = 2.0 * halfOut - fullOut;
    periodSumSqrt += diffReal * sp.sqrtPeriod;
    /* The outer WMA consumes a DERIVED series that is never
     * materialised, so its rescan walks the de-lag ring: the slots after
     * dRing_Idx (which holds the departing value) and diffReal are the
     * whole window. Oldest first, weight counting up from 1 -- the
     * priming order above.
     */
    barsSinceReseedSqrt -= 1;
    if (barsSinceReseedSqrt <= 0) {
      periodSumSqrt = 0.0;
      rw = 1.0;
      ringWalk = dRing_Idx;
      for (q = 1; q < sp.ringSize; q += 1) {
        ringWalk += 1;
        if (ringWalk >= sp.ringSize) {
          ringWalk = 0;
        }
        tempReal2 = sp.cb_dRing[ringWalk];
        periodSumSqrt += tempReal2 * rw;
        rw += 1;
      }
      periodSumSqrt += diffReal * sp.sqrtPeriod;
    }
    cur_outReal = periodSumSqrt / sp.dividerSqrt;
  }
  return cur_outReal;
}

/** @internal */
export function hmaTapeDetach(sp: HmaStream): number {
  let reach = 0;
  sp.ring_trailingIdxFull_inReal = new Float64Array(0);
  if (sp.ringCap_trailingIdxFull > reach) {
    reach = sp.ringCap_trailingIdxFull;
  }
  sp.win_jFull_inReal = new Float64Array(0);
  if (sp.winCap_jFull - 1 > reach) {
    reach = sp.winCap_jFull - 1;
  }
  sp.ring_trailingIdxHalf_inReal = new Float64Array(0);
  if (sp.ringCap_trailingIdxHalf > reach) {
    reach = sp.ringCap_trailingIdxHalf;
  }
  sp.win_jHalf_inReal = new Float64Array(0);
  if (sp.winCap_jHalf - 1 > reach) {
    reach = sp.winCap_jHalf - 1;
  }
  return reach;
}
