// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, rogerssatchellLookbackPositional, rogerssatchellOptionsOf } from '../shared/rogerssatchell.ts';
import type { RogerssatchellOptions, RogerssatchellResult } from '../shared/rogerssatchell.ts';
import type { rogerssatchell } from '../batch/rogerssatchell.ts';

/**** Streaming API *****/

/**
 * A live ROGERSSATCHELL stream: one value per closed bar, bit-identical to
 * {@link rogerssatchell} over the same series. Open it with
 * {@link rogerssatchellOpen} or {@link rogerssatchellOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/rogerssatchell](https://ta-lib.org/functions/rogerssatchell).
 */
export class RogerssatchellStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInAnnualization: number = 0;
  /** @internal */
  periodTotal: number = 0;
  /** @internal */
  peakTotal: number = 0;
  /** @internal */
  sqrtA: number = 0;
  /** @internal */
  barsSinceRebuild: number = 0;
  /** @internal */
  termRing_Idx: number = 0;
  /** @internal */
  maxIdx_termRing: number = 0;
  /** @internal */
  cb_termRing: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): RogerssatchellStream {
    return new RogerssatchellStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link rogerssatchell} reports them over the same bars. Each accepted `update`
   * and each `advance` adds one to `count`.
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
      throw streamFailure('ROGERSSATCHELL advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(open: number, high: number, low: number, close: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('ROGERSSATCHELL update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('ROGERSSATCHELL update', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    rogerssatchellStepImpl(this, open, high, low, close);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(open: number, high: number, low: number, close: number): number {
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('ROGERSSATCHELL peek', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inOpen = open;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let o = 0;
    let h = 0;
    let l = 0;
    let c = 0;
    let p1 = 0;
    let p2 = 0;
    let term = 0;
    let windowTotal = 0;
    let windowMagnitude = 0;
    let j = 0;
    let barsSinceRebuild = sp.barsSinceRebuild;
    let cur_outReal = 0;
    let peakTotal = sp.peakTotal;
    let periodTotal = sp.periodTotal;
    let termRing_Idx = sp.termRing_Idx;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    o = inOpen;
    h = inHigh;
    l = inLow;
    c = inClose;
    if (o > 0.0 && h > 0.0 && l > 0.0 && c > 0.0) {
      p1 = Math.log(h / c) * Math.log(h / o);
      p2 = Math.log(l / c) * Math.log(l / o);
      term = p1 + p2;
    } else {
      term = 0.0;
    }
    /* Add, publish, subtract: the slot written here was taken out of the
     * sum at the end of the previous bar, and the advance lands on the
     * oldest term, the one that leaves next.
     */
    pkSlot0 = termRing_Idx;
    pkVal0 = term;
    periodTotal += term;
    windowTotal = periodTotal;
    windowMagnitude = Math.abs(windowTotal);
    peakTotal = (windowMagnitude > peakTotal) ? windowMagnitude : peakTotal;
    termRing_Idx = termRing_Idx + 1;
    if (termRing_Idx > sp.maxIdx_termRing) {
      termRing_Idx = 0;
    }
    periodTotal -= (termRing_Idx !== pkSlot0) ? sp.cb_termRing[termRing_Idx] : pkVal0;
    /* A running sum carries rounding at the scale of the largest window it
     * has held, so it is rebuilt as a fresh sum once it falls below 1e-6 of
     * that peak, and at least every 32 windows. Compare against the peak,
     * not the current sum: after a quiet stretch arrives the current sum
     * can be nothing but that rounding, of either sign, where a fresh sum
     * of an all-flat window is exactly 0.0.
     *
     * Compare magnitudes. A window holding a bar whose high or low sits
     * inside its open and close can sum below zero, and a signed test
     * would then rebuild on every bar for as long as it does.
     *
     * Sum oldest first, so the rebuilt value is the one a fresh pass over
     * the bars gives.
     */
    barsSinceRebuild -= 1;
    if (windowMagnitude < 1e-6 * peakTotal || barsSinceRebuild <= 0) {
      windowTotal = 0.0;
      for (j = termRing_Idx; j < sp.optInTimePeriod; j += 1) {
        windowTotal += (j !== pkSlot0) ? sp.cb_termRing[j] : pkVal0;
      }
      for (j = 0; j < termRing_Idx; j += 1) {
        windowTotal += (j !== pkSlot0) ? sp.cb_termRing[j] : pkVal0;
      }
      peakTotal = Math.abs(windowTotal);
      periodTotal = windowTotal;
      periodTotal -= (termRing_Idx !== pkSlot0) ? sp.cb_termRing[termRing_Idx] : pkVal0;
    }
    /* Divide, then root, then scale. A sum at or below zero answers 0.0
     * instead of reaching the root: only a bar whose high or low sits
     * strictly inside its open and close can make a fresh sum negative,
     * and the estimator is not defined on such a bar.
     */
    if (windowTotal > 0.0) {
      cur_outReal = sp.sqrtA * Math.sqrt(windowTotal / sp.optInTimePeriod);
    } else {
      cur_outReal = 0.0;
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
  clone(): RogerssatchellStream {
    const c = new RogerssatchellStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInAnnualization = this.optInAnnualization;
    c.periodTotal = this.periodTotal;
    c.peakTotal = this.peakTotal;
    c.sqrtA = this.sqrtA;
    c.barsSinceRebuild = this.barsSinceRebuild;
    c.termRing_Idx = this.termRing_Idx;
    c.maxIdx_termRing = this.maxIdx_termRing;
    c.cb_termRing = this.cb_termRing.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function rogerssatchellStepImpl(sp: RogerssatchellStream, inOpen: number, inHigh: number, inLow: number, inClose: number): void {
  let o = 0;
  let h = 0;
  let l = 0;
  let c = 0;
  let p1 = 0;
  let p2 = 0;
  let term = 0;
  let windowTotal = 0;
  let windowMagnitude = 0;
  let j = 0;
  o = inOpen;
  h = inHigh;
  l = inLow;
  c = inClose;
  if (o > 0.0 && h > 0.0 && l > 0.0 && c > 0.0) {
    p1 = Math.log(h / c) * Math.log(h / o);
    p2 = Math.log(l / c) * Math.log(l / o);
    term = p1 + p2;
  } else {
    term = 0.0;
  }
  /* Add, publish, subtract: the slot written here was taken out of the
   * sum at the end of the previous bar, and the advance lands on the
   * oldest term, the one that leaves next.
   */
  sp.cb_termRing[sp.termRing_Idx] = term;
  sp.periodTotal += term;
  windowTotal = sp.periodTotal;
  windowMagnitude = Math.abs(windowTotal);
  sp.peakTotal = (windowMagnitude > sp.peakTotal) ? windowMagnitude : sp.peakTotal;
  sp.termRing_Idx = sp.termRing_Idx + 1;
  if (sp.termRing_Idx > sp.maxIdx_termRing) {
    sp.termRing_Idx = 0;
  }
  sp.periodTotal -= sp.cb_termRing[sp.termRing_Idx];
  /* A running sum carries rounding at the scale of the largest window it
   * has held, so it is rebuilt as a fresh sum once it falls below 1e-6 of
   * that peak, and at least every 32 windows. Compare against the peak,
   * not the current sum: after a quiet stretch arrives the current sum
   * can be nothing but that rounding, of either sign, where a fresh sum
   * of an all-flat window is exactly 0.0.
   *
   * Compare magnitudes. A window holding a bar whose high or low sits
   * inside its open and close can sum below zero, and a signed test
   * would then rebuild on every bar for as long as it does.
   *
   * Sum oldest first, so the rebuilt value is the one a fresh pass over
   * the bars gives.
   */
  sp.barsSinceRebuild -= 1;
  if (windowMagnitude < 1e-6 * sp.peakTotal || sp.barsSinceRebuild <= 0) {
    sp.barsSinceRebuild = ((32 * sp.optInTimePeriod) | 0);
    windowTotal = 0.0;
    for (j = sp.termRing_Idx; j < sp.optInTimePeriod; j += 1) {
      windowTotal += sp.cb_termRing[j];
    }
    for (j = 0; j < sp.termRing_Idx; j += 1) {
      windowTotal += sp.cb_termRing[j];
    }
    sp.peakTotal = Math.abs(windowTotal);
    sp.periodTotal = windowTotal;
    sp.periodTotal -= sp.cb_termRing[sp.termRing_Idx];
  }
  /* Divide, then root, then scale. A sum at or below zero answers 0.0
   * instead of reaching the root: only a bar whose high or low sits
   * strictly inside its open and close can make a fresh sum negative,
   * and the estimator is not defined on such a bar.
   */
  if (windowTotal > 0.0) {
    sp.cur_outReal = sp.sqrtA * Math.sqrt(windowTotal / sp.optInTimePeriod);
  } else {
    sp.cur_outReal = 0.0;
  }
}

function rogerssatchellOpenImpl(
  sp: RogerssatchellStream,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInAnnualization: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let o = 0;
  let h = 0;
  let l = 0;
  let c = 0;
  let p1 = 0;
  let p2 = 0;
  let term = 0;
  let periodTotal = 0;
  let windowTotal = 0;
  let windowMagnitude = 0;
  let peakTotal = 0;
  let sqrtA = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let barsSinceRebuild = 0;
  let termRing!: Float64Array;
  let termRing_Idx = 0;
  let maxIdx_termRing = 0;
  const historyLen = inOpen.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inHigh.length !== inOpen.length || inLow.length !== inOpen.length || inClose.length !== inOpen.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInAnnualization === Core.REAL_DEFAULT) {
    optInAnnualization = 252.0;
  } else if (!(optInAnnualization >= 0e0 && optInAnnualization <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Each bar's term costs four logarithms, so it is computed once and kept
   * until it leaves the window. That also makes outReal safe to alias any
   * input: a bar is never read again once it has been consumed.
   */
  nbInitialElementNeeded = optInTimePeriod - 1;
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  termRing = new Float64Array(optInTimePeriod);
  maxIdx_termRing = optInTimePeriod - 1;
  termRing_Idx = 0;
  /* Rogers and Satchell, The Annals of Applied Probability 1(4):504-512 (1991),
   * eq. (2): with the log price measured from the bar's open, S1 = ln(H/O),
   * I1 = ln(L/O) and X1 = ln(C/O), one bar's estimate of its variance is
   * S1(S1 - X1) + I1(I1 - X1) = ln(H/C)ln(H/O) + ln(L/C)ln(L/O), unbiased
   * whatever the drift. The window mean, the root and the annual scale are
   * convention, not the paper's.
   *
   * Keep sqrt(A) a separate factor applied last: A = 1.0 is then an exact
   * identity and the annualised output is exactly sqrt(A) times the per-bar
   * one. Folding A under the root moves both by an ulp.
   */
  sqrtA = Math.sqrt(optInAnnualization);
  periodTotal = 0.0;
  for (j = startIdx - nbInitialElementNeeded; j < startIdx; j += 1) {
    /* Keep the two products separate statements. As one expression the
     * first product is fused into the add, which changes the values and
     * breaks bit equality with the same estimator composed from LN, DIV,
     * MULT, ADD and SUM.
     *
     * A bar with any price at or below zero contributes a 0.0 term and
     * still counts toward the window. The test is exact, not a band, so a
     * small-unit quote is not zeroed.
     */
    o = inOpen[j];
    h = inHigh[j];
    l = inLow[j];
    c = inClose[j];
    if (o > 0.0 && h > 0.0 && l > 0.0 && c > 0.0) {
      p1 = Math.log(h / c) * Math.log(h / o);
      p2 = Math.log(l / c) * Math.log(l / o);
      term = p1 + p2;
    } else {
      term = 0.0;
    }
    termRing[termRing_Idx] = term;
    periodTotal += term;
    termRing_Idx++;
    if (termRing_Idx > maxIdx_termRing) {
      termRing_Idx = 0;
    }
  }
  i = startIdx;
  outIdx = 0;
  barsSinceRebuild = ((32 * optInTimePeriod) | 0);
  peakTotal = Math.abs(periodTotal);
  do {
    o = inOpen[i];
    h = inHigh[i];
    l = inLow[i];
    c = inClose[i];
    if (o > 0.0 && h > 0.0 && l > 0.0 && c > 0.0) {
      p1 = Math.log(h / c) * Math.log(h / o);
      p2 = Math.log(l / c) * Math.log(l / o);
      term = p1 + p2;
    } else {
      term = 0.0;
    }
    /* Add, publish, subtract: the slot written here was taken out of the
     * sum at the end of the previous bar, and the advance lands on the
     * oldest term, the one that leaves next.
     */
    termRing[termRing_Idx] = term;
    periodTotal += term;
    windowTotal = periodTotal;
    windowMagnitude = Math.abs(windowTotal);
    peakTotal = (windowMagnitude > peakTotal) ? windowMagnitude : peakTotal;
    termRing_Idx++;
    if (termRing_Idx > maxIdx_termRing) {
      termRing_Idx = 0;
    }
    periodTotal -= termRing[termRing_Idx];
    /* A running sum carries rounding at the scale of the largest window it
     * has held, so it is rebuilt as a fresh sum once it falls below 1e-6 of
     * that peak, and at least every 32 windows. Compare against the peak,
     * not the current sum: after a quiet stretch arrives the current sum
     * can be nothing but that rounding, of either sign, where a fresh sum
     * of an all-flat window is exactly 0.0.
     *
     * Compare magnitudes. A window holding a bar whose high or low sits
     * inside its open and close can sum below zero, and a signed test
     * would then rebuild on every bar for as long as it does.
     *
     * Sum oldest first, so the rebuilt value is the one a fresh pass over
     * the bars gives.
     */
    barsSinceRebuild -= 1;
    if (windowMagnitude < 1e-6 * peakTotal || barsSinceRebuild <= 0) {
      barsSinceRebuild = ((32 * optInTimePeriod) | 0);
      windowTotal = 0.0;
      for (j = termRing_Idx; j < optInTimePeriod; j += 1) {
        windowTotal += termRing[j];
      }
      for (j = 0; j < termRing_Idx; j += 1) {
        windowTotal += termRing[j];
      }
      peakTotal = Math.abs(windowTotal);
      periodTotal = windowTotal;
      periodTotal -= termRing[termRing_Idx];
    }
    /* Divide, then root, then scale. A sum at or below zero answers 0.0
     * instead of reaching the root: only a bar whose high or low sits
     * strictly inside its open and close can make a fresh sum negative,
     * and the estimator is not defined on such a bar.
     */
    if (windowTotal > 0.0) {
      outReal[((outIdx * outStride) | 0)] = sqrtA * Math.sqrt(windowTotal / optInTimePeriod);
    } else {
      outReal[((outIdx * outStride) | 0)] = 0.0;
    }
    outIdx = outIdx + 1;
    i += 1;
  } while (i <= endIdx);
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_termRing = maxIdx_termRing + 1;
  if (capCb_termRing > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInAnnualization = optInAnnualization;
  sp.periodTotal = periodTotal;
  sp.peakTotal = peakTotal;
  sp.sqrtA = sqrtA;
  sp.barsSinceRebuild = barsSinceRebuild;
  sp.termRing_Idx = termRing_Idx;
  sp.maxIdx_termRing = maxIdx_termRing;
  sp.cb_termRing = termRing;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

function rogerssatchellOpenSinkFrame(
  sp: RogerssatchellStream,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInAnnualization: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let o = 0;
  let h = 0;
  let l = 0;
  let c = 0;
  let p1 = 0;
  let p2 = 0;
  let term = 0;
  let periodTotal = 0;
  let windowTotal = 0;
  let windowMagnitude = 0;
  let peakTotal = 0;
  let sqrtA = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let nbInitialElementNeeded = 0;
  let barsSinceRebuild = 0;
  let termRing!: Float64Array;
  let termRing_Idx = 0;
  let maxIdx_termRing = 0;
  const historyLen = inOpen.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inHigh.length !== inOpen.length || inLow.length !== inOpen.length || inClose.length !== inOpen.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInAnnualization === Core.REAL_DEFAULT) {
    optInAnnualization = 252.0;
  } else if (!(optInAnnualization >= 0e0 && optInAnnualization <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Each bar's term costs four logarithms, so it is computed once and kept
   * until it leaves the window. That also makes outReal safe to alias any
   * input: a bar is never read again once it has been consumed.
   */
  nbInitialElementNeeded = optInTimePeriod - 1;
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  termRing = new Float64Array(optInTimePeriod);
  maxIdx_termRing = optInTimePeriod - 1;
  termRing_Idx = 0;
  /* Rogers and Satchell, The Annals of Applied Probability 1(4):504-512 (1991),
   * eq. (2): with the log price measured from the bar's open, S1 = ln(H/O),
   * I1 = ln(L/O) and X1 = ln(C/O), one bar's estimate of its variance is
   * S1(S1 - X1) + I1(I1 - X1) = ln(H/C)ln(H/O) + ln(L/C)ln(L/O), unbiased
   * whatever the drift. The window mean, the root and the annual scale are
   * convention, not the paper's.
   *
   * Keep sqrt(A) a separate factor applied last: A = 1.0 is then an exact
   * identity and the annualised output is exactly sqrt(A) times the per-bar
   * one. Folding A under the root moves both by an ulp.
   */
  sqrtA = Math.sqrt(optInAnnualization);
  periodTotal = 0.0;
  for (j = startIdx - nbInitialElementNeeded; j < startIdx; j += 1) {
    /* Keep the two products separate statements. As one expression the
     * first product is fused into the add, which changes the values and
     * breaks bit equality with the same estimator composed from LN, DIV,
     * MULT, ADD and SUM.
     *
     * A bar with any price at or below zero contributes a 0.0 term and
     * still counts toward the window. The test is exact, not a band, so a
     * small-unit quote is not zeroed.
     */
    o = inOpen[j];
    h = inHigh[j];
    l = inLow[j];
    c = inClose[j];
    if (o > 0.0 && h > 0.0 && l > 0.0 && c > 0.0) {
      p1 = Math.log(h / c) * Math.log(h / o);
      p2 = Math.log(l / c) * Math.log(l / o);
      term = p1 + p2;
    } else {
      term = 0.0;
    }
    termRing[termRing_Idx] = term;
    periodTotal += term;
    termRing_Idx++;
    if (termRing_Idx > maxIdx_termRing) {
      termRing_Idx = 0;
    }
  }
  i = startIdx;
  outIdx = 0;
  barsSinceRebuild = ((32 * optInTimePeriod) | 0);
  peakTotal = Math.abs(periodTotal);
  while (i < endIdx) {
    o = inOpen[i];
    h = inHigh[i];
    l = inLow[i];
    c = inClose[i];
    if (o > 0.0 && h > 0.0 && l > 0.0 && c > 0.0) {
      p1 = Math.log(h / c) * Math.log(h / o);
      p2 = Math.log(l / c) * Math.log(l / o);
      term = p1 + p2;
    } else {
      term = 0.0;
    }
    /* Add, publish, subtract: the slot written here was taken out of the
     * sum at the end of the previous bar, and the advance lands on the
     * oldest term, the one that leaves next.
     */
    termRing[termRing_Idx] = term;
    periodTotal += term;
    windowTotal = periodTotal;
    windowMagnitude = Math.abs(windowTotal);
    peakTotal = (windowMagnitude > peakTotal) ? windowMagnitude : peakTotal;
    termRing_Idx++;
    if (termRing_Idx > maxIdx_termRing) {
      termRing_Idx = 0;
    }
    periodTotal -= termRing[termRing_Idx];
    /* A running sum carries rounding at the scale of the largest window it
     * has held, so it is rebuilt as a fresh sum once it falls below 1e-6 of
     * that peak, and at least every 32 windows. Compare against the peak,
     * not the current sum: after a quiet stretch arrives the current sum
     * can be nothing but that rounding, of either sign, where a fresh sum
     * of an all-flat window is exactly 0.0.
     *
     * Compare magnitudes. A window holding a bar whose high or low sits
     * inside its open and close can sum below zero, and a signed test
     * would then rebuild on every bar for as long as it does.
     *
     * Sum oldest first, so the rebuilt value is the one a fresh pass over
     * the bars gives.
     */
    barsSinceRebuild -= 1;
    if (windowMagnitude < 1e-6 * peakTotal || barsSinceRebuild <= 0) {
      barsSinceRebuild = ((32 * optInTimePeriod) | 0);
      windowTotal = 0.0;
      for (j = termRing_Idx; j < optInTimePeriod; j += 1) {
        windowTotal += termRing[j];
      }
      for (j = 0; j < termRing_Idx; j += 1) {
        windowTotal += termRing[j];
      }
      peakTotal = Math.abs(windowTotal);
      periodTotal = windowTotal;
      periodTotal -= termRing[termRing_Idx];
    }
    outIdx += 1;
    i += 1;
  }
  o = inOpen[i];
  h = inHigh[i];
  l = inLow[i];
  c = inClose[i];
  if (o > 0.0 && h > 0.0 && l > 0.0 && c > 0.0) {
    p1 = Math.log(h / c) * Math.log(h / o);
    p2 = Math.log(l / c) * Math.log(l / o);
    term = p1 + p2;
  } else {
    term = 0.0;
  }
  /* Add, publish, subtract: the slot written here was taken out of the
   * sum at the end of the previous bar, and the advance lands on the
   * oldest term, the one that leaves next.
   */
  termRing[termRing_Idx] = term;
  periodTotal += term;
  windowTotal = periodTotal;
  windowMagnitude = Math.abs(windowTotal);
  peakTotal = (windowMagnitude > peakTotal) ? windowMagnitude : peakTotal;
  termRing_Idx++;
  if (termRing_Idx > maxIdx_termRing) {
    termRing_Idx = 0;
  }
  periodTotal -= termRing[termRing_Idx];
  /* A running sum carries rounding at the scale of the largest window it
   * has held, so it is rebuilt as a fresh sum once it falls below 1e-6 of
   * that peak, and at least every 32 windows. Compare against the peak,
   * not the current sum: after a quiet stretch arrives the current sum
   * can be nothing but that rounding, of either sign, where a fresh sum
   * of an all-flat window is exactly 0.0.
   *
   * Compare magnitudes. A window holding a bar whose high or low sits
   * inside its open and close can sum below zero, and a signed test
   * would then rebuild on every bar for as long as it does.
   *
   * Sum oldest first, so the rebuilt value is the one a fresh pass over
   * the bars gives.
   */
  barsSinceRebuild -= 1;
  if (windowMagnitude < 1e-6 * peakTotal || barsSinceRebuild <= 0) {
    barsSinceRebuild = ((32 * optInTimePeriod) | 0);
    windowTotal = 0.0;
    for (j = termRing_Idx; j < optInTimePeriod; j += 1) {
      windowTotal += termRing[j];
    }
    for (j = 0; j < termRing_Idx; j += 1) {
      windowTotal += termRing[j];
    }
    peakTotal = Math.abs(windowTotal);
    periodTotal = windowTotal;
    periodTotal -= termRing[termRing_Idx];
  }
  /* Divide, then root, then scale. A sum at or below zero answers 0.0
   * instead of reaching the root: only a bar whose high or low sits
   * strictly inside its open and close can make a fresh sum negative,
   * and the estimator is not defined on such a bar.
   */
  if (windowTotal > 0.0) {
    outReal[0] = sqrtA * Math.sqrt(windowTotal / optInTimePeriod);
  } else {
    outReal[0] = 0.0;
  }
  outIdx = outIdx + 1;
  i += 1;
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_termRing = maxIdx_termRing + 1;
  if (capCb_termRing > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInAnnualization = optInAnnualization;
  sp.periodTotal = periodTotal;
  sp.peakTotal = peakTotal;
  sp.sqrtA = sqrtA;
  sp.barsSinceRebuild = barsSinceRebuild;
  sp.termRing_Idx = termRing_Idx;
  sp.maxIdx_termRing = maxIdx_termRing;
  sp.cb_termRing = termRing;
  sp.cur_outReal = outReal[0];
  return RetCode.SUCCESS;
}

/** @internal */
export function rogerssatchellOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInAnnualization: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RogerssatchellStream {
  const sp = RogerssatchellStream.of(core);
  const retCode = rogerssatchellOpenImpl(sp, inOpen, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ROGERSSATCHELL openAndFill', inOpen.length, startIdx, rogerssatchellLookbackPositional(optInTimePeriod, optInAnnualization, core));
  }
  if (retCode === RetCode.BAD_PARAM && rogerssatchellLookbackPositional(optInTimePeriod, optInAnnualization, core) < 0) {
    throw rejectedParams('ROGERSSATCHELL openAndFill', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  throw streamFailure('ROGERSSATCHELL openAndFill', retCode);
}

/** @internal */
export function rogerssatchellOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInAnnualization: number,
): RogerssatchellStream {
  const sp = RogerssatchellStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = rogerssatchellOpenSinkFrame(sp, inOpen, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInAnnualization, outBegIdx, outNBElement, sink_outReal);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ROGERSSATCHELL open', inOpen.length, startIdx, rogerssatchellLookbackPositional(optInTimePeriod, optInAnnualization, core));
  }
  if (retCode === RetCode.BAD_PARAM && rogerssatchellLookbackPositional(optInTimePeriod, optInAnnualization, core) < 0) {
    throw rejectedParams('ROGERSSATCHELL open', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  throw streamFailure('ROGERSSATCHELL open', retCode);
}

/** @internal */
export function rogerssatchellOpenPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInAnnualization: number,
  core: Core = Core.DEFAULT,
): RogerssatchellStream {
  optInTimePeriod = requireInt32('ROGERSSATCHELL open', 'timePeriod', optInTimePeriod);
  optInAnnualization = requireReal('ROGERSSATCHELL open', 'annualization', optInAnnualization);
  requireArgument('ROGERSSATCHELL open', 'prices.open', inOpen);
  requireHistory('ROGERSSATCHELL open', 'prices.open', inOpen.length);
  requireArgument('ROGERSSATCHELL open', 'prices.high', inHigh);
  requireArgument('ROGERSSATCHELL open', 'prices.low', inLow);
  requireArgument('ROGERSSATCHELL open', 'prices.close', inClose);
  requireHistoryLength('ROGERSSATCHELL open', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('ROGERSSATCHELL open', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('ROGERSSATCHELL open', 'prices.close', inClose.length, inOpen.length);
  return rogerssatchellOpenInternal(core, float64(inOpen), float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod, optInAnnualization);
}

/** @internal */
export function rogerssatchellOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInAnnualization: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): RogerssatchellStream {
  optInTimePeriod = requireInt32('ROGERSSATCHELL openAndFill', 'timePeriod', optInTimePeriod);
  optInAnnualization = requireReal('ROGERSSATCHELL openAndFill', 'annualization', optInAnnualization);
  requireArgument('ROGERSSATCHELL openAndFill', 'prices.open', inOpen);
  requireHistory('ROGERSSATCHELL openAndFill', 'prices.open', inOpen.length);
  requireArgument('ROGERSSATCHELL openAndFill', 'prices.high', inHigh);
  requireArgument('ROGERSSATCHELL openAndFill', 'prices.low', inLow);
  requireArgument('ROGERSSATCHELL openAndFill', 'prices.close', inClose);
  const guardLookback = rogerssatchellLookbackPositional(optInTimePeriod, optInAnnualization, core);
  if (guardLookback < 0) {
    throw rejectedParams('ROGERSSATCHELL openAndFill', PARAM_RANGES, optInTimePeriod, optInAnnualization);
  }
  const guardOutLen = openFillCount('ROGERSSATCHELL openAndFill', inOpen.length, guardLookback);
  requireHistoryLength('ROGERSSATCHELL openAndFill', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('ROGERSSATCHELL openAndFill', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('ROGERSSATCHELL openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('ROGERSSATCHELL openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inOpenF64.buffer && outReal.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('ROGERSSATCHELL openAndFill', 'outReal', 'prices.open');
  }
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ROGERSSATCHELL openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ROGERSSATCHELL openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('ROGERSSATCHELL openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inOpenF64)) {
    throw sharedMemory('ROGERSSATCHELL openAndFill', 'outReal', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('ROGERSSATCHELL openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('ROGERSSATCHELL openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('ROGERSSATCHELL openAndFill', 'outReal', 'prices.close');
  }
  return rogerssatchellOpenAndFillInternal(core, inOpenF64, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, optInAnnualization, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ROGERSSATCHELL stream over the warm-up history: `value()` starts at
 * the last history bar, bit-identical to {@link rogerssatchell} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RogerssatchellOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rogerssatchellLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a real parameter that is not a number, a
 *   parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { rogerssatchellOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = rogerssatchellOpen({ open, high, low, close }, {
 *   timePeriod: 10,
 *   annualization: 252,
 * });
 * const peeked = stream.peek(100.2, 101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function rogerssatchellOpen(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: RogerssatchellOptions): RogerssatchellStream {
  requireArgument('ROGERSSATCHELL open', 'prices', prices);
  const o = rogerssatchellOptionsOf('ROGERSSATCHELL open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInAnnualization = orDefault(o.annualization, Core.REAL_DEFAULT);
  const core = coreOf('ROGERSSATCHELL open', o.core);
  return rogerssatchellOpenPositional(prices.open, prices.high, prices.low, prices.close, optInTimePeriod, optInAnnualization, core);
}

/**
 * {@link rogerssatchellOpen} that also computes the outputs over the whole history
 * in the same pass, bit-identically to {@link rogerssatchell}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link RogerssatchellOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link rogerssatchell} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rogerssatchellLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a real parameter that is not a number, a
 *   parameter outside its range, histories of different lengths or a buffer too
 *   short, of the wrong type or starting where another buffer or a `Float64Array`
 *   input starts, or, on a history long enough to open, one sharing memory with
 *   another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { rogerssatchellOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = rogerssatchellOpenAndFill({ open, high, low, close }, {
 *   timePeriod: 10,
 *   annualization: 252,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function rogerssatchellOpenAndFill(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: RogerssatchellOptions): RogerssatchellResult & { stream: RogerssatchellStream } {
  requireArgument('ROGERSSATCHELL openAndFill', 'prices', prices);
  const o = rogerssatchellOptionsOf('ROGERSSATCHELL openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInAnnualization = orDefault(o.annualization, Core.REAL_DEFAULT);
  const core = coreOf('ROGERSSATCHELL openAndFill', o.core);
  const capacity = fillCapacity(rogerssatchellLookbackPositional(optInTimePeriod, optInAnnualization, core), prices.open, prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = rogerssatchellOpenAndFillPositional(prices.open, prices.high, prices.low, prices.close, optInTimePeriod, optInAnnualization, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
