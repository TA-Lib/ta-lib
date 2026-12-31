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
 *  090426 MF,CC  First version (issue #358).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 *  120226 MF,CC  0 once the lagged EMA decays below the smallest normal double
 *                (#633).
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { rocpLookbackPositional } from '../shared/rocp.ts';
import { PARAM_RANGES, cviLookbackPositional, cviOptionsOf } from '../shared/cvi.ts';
import type { CviOptions, CviResult, cviLookback } from '../shared/cvi.ts';

let cvi_emaRing_slot: Float64Array | null = null;

/** @internal */
export function cviImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInTimePeriod: number,
  optInROCPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let prevEMA = 0;
  let laggedEMA = 0;
  let tempReal = 0;
  let optInK_1 = 0;
  let emaBeta = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let prevEMANew = 0;
  let prevEMAHeld = 0;
  let prevEMABack = 0;
  let emaBeta2 = 0;
  let emaBetaNowK = 0;
  let emaBetaBackK = 0;
  let emaRing!: Float64Array;
  let emaRing_Idx = 0;
  let maxIdx_emaRing = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROCPeriod === Core.INTEGER_DEFAULT) {
    optInROCPeriod = 10;
  } else if (optInROCPeriod < 1 || optInROCPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* CVI[t] = 100 * (E[t] - E[t-optInROCPeriod]) / E[t-optInROCPeriod], with E
   * an EMA of the high-low spread. The spread is never materialised and the
   * EMA is anchored optInROCPeriod bars behind startIdx.
   *
   * The seed and the unstable period are TA_EMA's, so this agrees, to
   * rounding, with composing TA_SUB, TA_EMA and TA_ROCP. The
   * guard stays an exact `!= 0.0` and never TA_IS_ZERO -- an epsilon band
   * carries the quote unit and would zero the indicator for anything priced
   * under it (issue #253).
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = emaLookbackPositional(optInTimePeriod, core) + rocpLookbackPositional(optInROCPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  if (optInROCPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInROCPeriod <= 256) {
    emaRing = cvi_emaRing_slot ?? new Float64Array(256);
    cvi_emaRing_slot = null;
  } else {
    emaRing = new Float64Array(optInROCPeriod);
  }
  if (emaRing.length < optInROCPeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_emaRing = optInROCPeriod - 1;
  emaRing_Idx = 0;
  emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  optInK_1 = 1.0 - emaBeta;
  if (emaBeta < 0.5) {
    emaBeta = 1.0 - optInK_1;
  }
  emaBeta2 = emaBeta * emaBeta;
  emaBetaBackK = 1.0 - emaBeta2;
  emaBetaNowK = emaBetaBackK / (1.0 + emaBeta);
  emaBetaBackK = emaBetaBackK - emaBetaNowK;
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevEMA = inHigh[0] - inLow[0];
    prevEMAHeld = emaBetaBackK * prevEMA;
    prevEMABack = prevEMA;
    today = 1;
  } else {
    today = startIdx - lookbackTotal;
    i = optInTimePeriod;
    tempReal = 0.0;
    while (i-- > 0) {
      tempReal += inHigh[today] - inLow[today];
      today += 1;
    }
    prevEMA = tempReal / optInTimePeriod;
    prevEMAHeld = emaBetaBackK * prevEMA;
    prevEMABack = prevEMA;
  }
  /* The ring keeps only the newest optInROCPeriod values, so pushing every EMA
   * value from the seed bar on leaves exactly the lagged terms the output
   * loop reads.
   */
  emaRing[emaRing_Idx] = prevEMA;
  emaRing_Idx++;
  if (emaRing_Idx > maxIdx_emaRing) {
    emaRing_Idx = 0;
  }
  while (today < startIdx) {
    tempReal = inHigh[today] - inLow[today];
    prevEMANew = prevEMAHeld + emaBetaNowK * tempReal;
    prevEMAHeld = emaBetaBackK * tempReal;
    prevEMANew = emaBeta2 * prevEMABack + prevEMANew;
    prevEMABack = prevEMA;
    prevEMA = prevEMANew;
    today += 1;
    emaRing[emaRing_Idx] = prevEMA;
    emaRing_Idx++;
    if (emaRing_Idx > maxIdx_emaRing) {
      emaRing_Idx = 0;
    }
  }
  /* Read the expiring slot before overwriting it: that is what makes the lag
   * exactly optInROCPeriod rather than one less.
   */
  outIdx = 0;
  while (today < endIdx) {
    tempReal = inHigh[today] - inLow[today];
    prevEMANew = prevEMAHeld + emaBetaNowK * tempReal;
    prevEMAHeld = emaBetaBackK * tempReal;
    prevEMABack = emaBeta2 * prevEMABack + prevEMANew;
    today += 1;
    laggedEMA = emaRing[emaRing_Idx];
    emaRing[emaRing_Idx] = prevEMABack;
    emaRing_Idx++;
    if (emaRing_Idx > maxIdx_emaRing) {
      emaRing_Idx = 0;
    }
    /* In a flat run the EMA decays to a subnormal floor, where the ROC is
     * rounding noise: below the smallest normal double it answers 0. A NaN
     * still reaches the divide.
     */
    if (!(Math.abs(laggedEMA) < 2.2250738585072014e-308)) {
      outReal[outIdx++] = 100.0 * ((prevEMABack - laggedEMA) / laggedEMA);
    } else {
      outReal[outIdx++] = 0.0;
    }
    tempReal = inHigh[today] - inLow[today];
    prevEMANew = prevEMAHeld + emaBetaNowK * tempReal;
    prevEMAHeld = emaBetaBackK * tempReal;
    prevEMA = emaBeta2 * prevEMA + prevEMANew;
    today += 1;
    laggedEMA = emaRing[emaRing_Idx];
    emaRing[emaRing_Idx] = prevEMA;
    emaRing_Idx++;
    if (emaRing_Idx > maxIdx_emaRing) {
      emaRing_Idx = 0;
    }
    /* In a flat run the EMA decays to a subnormal floor, where the ROC is
     * rounding noise: below the smallest normal double it answers 0. A NaN
     * still reaches the divide.
     */
    if (!(Math.abs(laggedEMA) < 2.2250738585072014e-308)) {
      outReal[outIdx++] = 100.0 * ((prevEMA - laggedEMA) / laggedEMA);
    } else {
      outReal[outIdx++] = 0.0;
    }
  }
  while (today <= endIdx) {
    tempReal = inHigh[today] - inLow[today];
    prevEMANew = prevEMAHeld + emaBetaNowK * tempReal;
    prevEMAHeld = emaBetaBackK * tempReal;
    prevEMANew = emaBeta2 * prevEMABack + prevEMANew;
    prevEMABack = prevEMA;
    prevEMA = prevEMANew;
    today += 1;
    laggedEMA = emaRing[emaRing_Idx];
    emaRing[emaRing_Idx] = prevEMA;
    emaRing_Idx++;
    if (emaRing_Idx > maxIdx_emaRing) {
      emaRing_Idx = 0;
    }
    /* In a flat run the EMA decays to a subnormal floor, where the ROC is
     * rounding noise: below the smallest normal double it answers 0. A NaN
     * still reaches the divide.
     */
    if (!(Math.abs(laggedEMA) < 2.2250738585072014e-308)) {
      outReal[outIdx++] = 100.0 * ((prevEMA - laggedEMA) / laggedEMA);
    } else {
      outReal[outIdx++] = 0.0;
    }
  }
  if (emaRing.length === 256) {
    cvi_emaRing_slot = emaRing;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function cviPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  optInROCPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CVI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CVI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CVI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInROCPeriod !== 'number' || (optInROCPeriod | 0) !== optInROCPeriod) {
    optInROCPeriod = requireInt32('CVI', 'rocPeriod', optInROCPeriod);
  }
  if (optInROCPeriod === 0) {
    optInROCPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CVI', startIdx, endIdx);
  }
  const guardLookback = cviLookbackPositional(optInTimePeriod, optInROCPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CVI', PARAM_RANGES, optInTimePeriod, optInROCPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CVI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CVI', 'prices.low', inLow, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('CVI', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('CVI', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('CVI', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cviImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, optInROCPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CVI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Chaikin's Volatility: Marc Chaikin's reading of how fast a market's daily
 * trading range is widening or narrowing. The high-low spread is smoothed by an
 * exponential moving average, and the indicator reports the percent that average
 * has changed over a lookback of its own. Read it as a rate of expansion. Positive
 * means the smoothed range is wider than it was; negative means it has contracted.
 * Chaikin's own interpretation is contrarian on the fast side: a range that widens
 * sharply over a short span is typical of the panic near a market bottom, while a
 * range that narrows steadily over a long span is typical of a market topping out.
 * It measures range, not direction, so it says nothing about which way price is
 * heading.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cvi](https://ta-lib.org/functions/cvi).
 *
 * **Notes**
 * - The averaging length and the rate-of-change length are independent, as in
 *   Achelis's relay of the author ("an exponential moving average of the
 *   difference between the daily high and low prices ... then the percent that
 *   this moving average has changed over a specified time period") and in the
 *   MathWorks `chaikvolat` signature. Implementations that expose a single length
 *   are the special case where both are set to the same value.
 * - Some vendors default the rate-of-change length to 12 rather than to Achelis's
 *   recommendation, which is the same for both lengths.
 * - When every bar so far is exactly flat, high equal to low, the lagged average
 *   is zero and CVI reports 0. After any movement, a flat stretch only makes the
 *   average decay, and CVI holds a constant negative value. Tulip Indicators and
 *   pandas-ta-classic leave the division unguarded and emit NaN; trading-signals
 *   returns 0, as here.
 * - Implementations disagree on how the inner EMA is seeded. TA-Lib uses its own
 *   EMA convention, the simple average of the first `timePeriod` spreads, where
 *   Tulip Indicators and trading-signals seed from a single raw spread and
 *   converge to these values only after many bars. Under the [EMA
 *   variation](https://ta-lib.org/spec/settings-threads/#ema-variation)
 *   `FIRST_BAR_SEED`, TA-Lib seeds it with the first spread instead.
 * - CVI inherits EMA's unstable period rather than owning one:
 *   `CoreBuilder.unstablePeriod(FuncUnstId.EMA, ...)` moves CVI's first output
 *   too.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link cviLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price.
 *   `low`: Low price.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CviOptions}.
 * @returns `begIdx` and the values; see {@link CviResult}. Each output is a view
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
 * import { cvi } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = cvi({ high, low }, {
 *   timePeriod: 10,
 *   rocPeriod: 10,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`atr`](https://ta-lib.org/functions/atr)
 * @see [`natr`](https://ta-lib.org/functions/natr)
 * @see [`trange`](https://ta-lib.org/functions/trange)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`rocp`](https://ta-lib.org/functions/rocp)
 */
export function cvi(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CviOptions): CviResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('CVI', 'prices', prices);
  }
  const o = cviOptionsOf('CVI', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('CVI', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('CVI', 'prices.low', prices.low);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInROCPeriod = orDefault(o.rocPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CVI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CVI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CVI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CVI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInROCPeriod !== 'number' || (optInROCPeriod | 0) !== optInROCPeriod) {
    optInROCPeriod = requireInt32('CVI', 'rocPeriod', optInROCPeriod);
  }
  if (optInROCPeriod === 0) {
    optInROCPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CVI', startIdx, endIdx);
  }
  const guardLookback = cviLookbackPositional(optInTimePeriod, optInROCPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CVI', PARAM_RANGES, optInTimePeriod, optInROCPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CVI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CVI', 'prices.low', inLow, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('CVI', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('CVI', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('CVI', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cviImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, optInROCPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CVI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
