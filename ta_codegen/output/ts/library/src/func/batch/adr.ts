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
 *  090426 MF,CC  Initial version (#367).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC  Stream alternate reads the leaving value at its step (#690).
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  121926 MF,CC  Stream divides by the period converted once (#690).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, adrLookbackPositional, adrOptionsOf } from '../shared/adr.ts';
import type { AdrOptions, AdrResult, adrLookback } from '../shared/adr.ts';

/** @internal */
export function adrImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let periodTotal = 0;
  let trailingValue = 0;
  let i = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let j = 0;
  let runEndIdx = 0;
  let resumInterval = 0;
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* This is the arithmetic of ta_codegen/input/sma/sma.c with inReal[x]
   * replaced by (inHigh[x] - inLow[x]): the same running-sum order, the same
   * read-before-write of the trailing term, the same copy at period 1, and
   * the same divide by the period. The leaving value starts at 0.0, so the
   * first step is the exact add that ends sma.c's seed. Keeping the
   * arithmetic identical is what makes the composed reference in test_adr.c
   * -- TA_SUB followed by TA_SMA -- bit-exact rather than merely close.
   *
   * In particular the last statement divides; it does NOT multiply by a
   * precomputed 1/period, which would cost up to one ULP against TA_SMA and
   * silently downgrade that memcmp into a tolerance argument.
   *
   * Averaging the ranges is not the same computation as differencing two
   * averages: SMA(high) - SMA(low) is algebraically equal but subtracts two
   * price-magnitude means to reach a range-magnitude answer, so it inherits
   * the larger scale's rounding.
   */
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
  /* The running total below is not a bit copy of the range at period 1. */
  if (optInTimePeriod === 1) {
    i = startIdx;
    outIdx = 0;
    if (i <= endIdx) {
      const _wn = endIdx - i + 1;
      const _w2_0 = outIdx;
      const _w0_0 = i;
      const _w1_0 = i;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        outReal[(_w2_0 + _wk) | 0] = inHigh[(_w0_0 + _wk) | 0] - inLow[(_w1_0 + _wk) | 0];
        outReal[(_w2_0 + _wk + 1) | 0] = inHigh[(_w0_0 + _wk + 1) | 0] - inLow[(_w1_0 + _wk + 1) | 0];
        outReal[(_w2_0 + _wk + 2) | 0] = inHigh[(_w0_0 + _wk + 2) | 0] - inLow[(_w1_0 + _wk + 2) | 0];
        outReal[(_w2_0 + _wk + 3) | 0] = inHigh[(_w0_0 + _wk + 3) | 0] - inLow[(_w1_0 + _wk + 3) | 0];
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        outReal[(_w2_0 + _wk) | 0] = inHigh[(_w0_0 + _wk) | 0] - inLow[(_w1_0 + _wk) | 0];
      }
      i += _wn;
      outIdx += _wn;
    }
  } else {
    /* Add-up the initial period, except for the last value. */
    periodTotal = 0.0;
    trailingIdx = startIdx - lookbackTotal;
    i = trailingIdx;
    while (i < startIdx) {
      periodTotal += (inHigh[i] - inLow[i]);
      i = i + 1;
    }
    /* Proceed with the calculation for the requested range.
     * Note that this algorithm allows outReal to be the same
     * buffer as either input.
     */
    trailingValue = 0.0;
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
        periodTotal += (inHigh[i] - inLow[i]) - trailingValue;
        i = i + 1;
        trailingValue = (inHigh[trailingIdx] - inLow[trailingIdx]);
        trailingIdx = trailingIdx + 1;
        outReal[outIdx] = periodTotal / optInTimePeriod;
        outIdx = outIdx + 1;
      }
      /* sma.c's re-sum of the previous window, in its order. */
      if (i <= endIdx) {
        t0 = trailingValue;
        t1 = 0.0;
        t2 = 0.0;
        t3 = 0.0;
        j = i - lookbackTotal;
        while (j + 3 < i) {
          t1 += (inHigh[j] - inLow[j]);
          t2 += (inHigh[j + 1] - inLow[j + 1]);
          t3 += (inHigh[j + 2] - inLow[j + 2]);
          t0 += (inHigh[j + 3] - inLow[j + 3]);
          j += 4;
        }
        if (j < i) {
          t1 += (inHigh[j] - inLow[j]);
        }
        if (j + 1 < i) {
          t2 += (inHigh[j + 1] - inLow[j + 1]);
        }
        if (j + 2 < i) {
          t3 += (inHigh[j + 2] - inLow[j + 2]);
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
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function adrPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ADR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ADR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ADR', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ADR', startIdx, endIdx);
  }
  const guardLookback = adrLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ADR', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ADR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ADR', 'prices.low', inLow, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('ADR', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('ADR', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('ADR', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = adrImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ADR', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Average Day Range: the arithmetic mean of the last `timePeriod` bar ranges, high
 * minus low. It answers how far price travels *within* a bar, and is read as a
 * volatility budget — a stop or a target much smaller than ADR is inside the noise
 * the instrument produces on an ordinary bar, one much larger asks for a move that
 * rarely happens. Same family as ATR, and deliberately the narrower member: the
 * range excludes the overnight gap, so on a gapping instrument ADR is
 * systematically smaller than ATR. Having both is the point.
 *
 * Formula and more info at
 * [ta-lib.org/functions/adr](https://ta-lib.org/functions/adr).
 *
 * **Notes**
 * - The mean of the ranges, not the difference of the means.
 *   `SMA(high) - SMA(low)` is algebraically the same quantity and is what both
 *   TradingView pages spell, but it subtracts two price-magnitude averages to
 *   reach a range-magnitude answer and inherits the larger scale's rounding;
 *   TC2000's `AVG(H-L, x)` and kand's `SMA(High-Low, period)` spell the form
 *   implemented here.
 * - The "day" is not a calendar day or a trading session. No TA-Lib function takes
 *   a timestamp or a session boundary, so the bars the caller passes *are* the
 *   days — pass daily bars for a daily range, hourly bars for an hourly one. This
 *   is the convention VWAP already ships under.
 * - `high` below `low` is not rejected. The library validates ranges and
 *   parameters, not price sanity, so a bar entered upside down contributes a
 *   negative range and the average simply comes out lower, possibly negative, with
 *   no error.
 * - Not the width of a Donchian channel. `MAX(high, n) - MIN(low, n)` is how far
 *   the window's extremes lie apart; ADR is the mean of the per-bar ranges, which
 *   is smaller whenever the window trends. `DONCHIAN` ships the two extremes that
 *   width is built from, not the width itself.
 * - The request this function answers (`TA-Lib/ta-lib-python#575`) named "Average
 *   Day Range" but the freqtrade code behind it computes
 *   `MAX(close, 24) - MIN(close, 24)`, a channel width on the closes with no
 *   averaging and no high/low. That is a different series and already reachable,
 *   as `sub(max(close, 24), min(close, 24))`.
 * - No percentage form is emitted. The two published ones disagree by more than
 *   20% on ordinary data — Qullamaggie's `100 · (SMA(high/low, 20) - 1)` averages
 *   ratios, TradingView's `(SMA(high, 14) - SMA(low, 14)) / close · 100` takes a
 *   ratio of averages — so picking one silently would ship a second indicator
 *   under this one's name.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link adrLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AdrOptions}.
 * @returns `begIdx` and the values; see {@link AdrResult}. Each output is a view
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
 * import { adr } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = adr({ high, low }, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`donchian`](https://ta-lib.org/functions/donchian)
 * @see [`natr`](https://ta-lib.org/functions/natr)
 * @see [`qstick`](https://ta-lib.org/functions/qstick)
 * @see [`trange`](https://ta-lib.org/functions/trange)
 */
export function adr(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AdrOptions): AdrResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('ADR', 'prices', prices);
  }
  const o = adrOptionsOf('ADR', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('ADR', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('ADR', 'prices.low', prices.low);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ADR', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ADR', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ADR', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ADR', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ADR', startIdx, endIdx);
  }
  const guardLookback = adrLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ADR', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ADR', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ADR', 'prices.low', inLow, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('ADR', 'outReal', outRealArg, guardOutLen, Float64Array);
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
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('ADR', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('ADR', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = adrImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ADR', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
