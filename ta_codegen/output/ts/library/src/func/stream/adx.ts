// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, adxLookbackPositional, adxOptionsOf } from '../shared/adx.ts';
import type { AdxOptions, AdxResult } from '../shared/adx.ts';
import type { adx } from '../batch/adx.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live ADX stream: one value per closed bar, bit-identical to {@link adx} over
 * the same series. Open it with {@link adxOpen} or {@link adxOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/adx](https://ta-lib.org/functions/adx).
 */
export class AdxStream {
  /** @internal */
  prevHigh: number = 0;
  /** @internal */
  kept: number = 0;
  /** @internal */
  prevLow: number = 0;
  /** @internal */
  invPeriod: number = 0;
  /** @internal */
  prevMinusDM: number = 0;
  /** @internal */
  prevPlusDM: number = 0;
  /** @internal */
  prevADX: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): AdxStream {
    return new AdxStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link adx} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.nextEvent - this.left);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.nextEvent - this.left > Core.INDEX_MAX) {
      throw streamFailure('ADX advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number): number {
    const left = this.left;
    if (left <= 0 || !finite(high) || !finite(low) || !finite(close)) {
      return +adxUpdateEvent(this, high, low, close);
    }
    const diffP = high - this.prevHigh;
    this.prevHigh = high;
    const diffM = this.prevLow - low;
    this.prevLow = low;
    const minusSel: number = diffM - diffP > 0.0 ? diffM : 0.0;
    const plusSel: number = diffP - diffM > 0.0 ? diffP : 0.0;
    const minusDM1: number = diffM > 0.0 ? minusSel : 0.0;
    const plusDM1: number = diffP > 0.0 ? plusSel : 0.0;
    const prevMinusDM = this.prevMinusDM * this.kept + minusDM1;
    this.prevMinusDM = prevMinusDM;
    const prevPlusDM = this.prevPlusDM * this.kept + plusDM1;
    this.prevPlusDM = prevPlusDM;
    let tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = 100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal);
      const prevADX = this.prevADX;
      this.prevADX = prevADX - (prevADX - tempReal) * this.invPeriod;
    }
    const cur_outReal = this.prevADX;
    this.cur_outReal = cur_outReal;
    this.left = (left - 1) | 0;
    return cur_outReal;
  }

  /** @internal */
  step(high: number, low: number, _close: number): number {
    const diffP = high - this.prevHigh;
    this.prevHigh = high;
    const diffM = this.prevLow - low;
    this.prevLow = low;
    const minusSel: number = diffM - diffP > 0.0 ? diffM : 0.0;
    const plusSel: number = diffP - diffM > 0.0 ? diffP : 0.0;
    const minusDM1: number = diffM > 0.0 ? minusSel : 0.0;
    const plusDM1: number = diffP > 0.0 ? plusSel : 0.0;
    const prevMinusDM = this.prevMinusDM * this.kept + minusDM1;
    this.prevMinusDM = prevMinusDM;
    const prevPlusDM = this.prevPlusDM * this.kept + plusDM1;
    this.prevPlusDM = prevPlusDM;
    let tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = 100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal);
      const prevADX = this.prevADX;
      this.prevADX = prevADX - (prevADX - tempReal) * this.invPeriod;
    }
    const cur_outReal = this.prevADX;
    this.cur_outReal = cur_outReal;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number, close: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('ADX peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let price = 0;
    let tempReal = 0;
    let diffP = 0;
    let diffM = 0;
    let minusSel = 0;
    let plusSel = 0;
    let minusDM1 = 0;
    let plusDM1 = 0;
    let heldMinusDM = 0;
    let heldPlusDM = 0;
    let cur_outReal = 0;
    let prevADX = sp.prevADX;
    let prevHigh = sp.prevHigh;
    let prevLow = sp.prevLow;
    let prevMinusDM = sp.prevMinusDM;
    let prevPlusDM = sp.prevPlusDM;
    /* Calculate the prevMinusDM and prevPlusDM */
    price = inHigh;
    diffP = price - prevHigh;
    /* Plus Delta */
    price = inLow;
    diffM = prevLow - price;
    /* Minus Delta */
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * sp.kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * sp.kept;
    prevPlusDM = heldPlusDM + plusDM1;
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
      /* Calculate the ADX */
      prevADX = (prevADX - (prevADX - tempReal) * sp.invPeriod);
    }
    /* Output the ADX */
    cur_outReal = prevADX;
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): AdxStream {
    const c = new AdxStream();
    c.prevHigh = this.prevHigh;
    c.kept = this.kept;
    c.prevLow = this.prevLow;
    c.invPeriod = this.invPeriod;
    c.prevMinusDM = this.prevMinusDM;
    c.prevPlusDM = this.prevPlusDM;
    c.prevADX = this.prevADX;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function adxUpdateEvent(sp: AdxStream, high: number, low: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('ADX update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('ADX update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  adxStepImpl(sp, high, low, close);
  sp.left--;
  return sp.cur_outReal;
}

function adxStepImpl(sp: AdxStream, inHigh: number, inLow: number, _inClose: number): void {
  const diffP = inHigh - sp.prevHigh;
  sp.prevHigh = inHigh;
  const diffM = sp.prevLow - inLow;
  sp.prevLow = inLow;
  const minusSel: number = diffM - diffP > 0.0 ? diffM : 0.0;
  const plusSel: number = diffP - diffM > 0.0 ? diffP : 0.0;
  const minusDM1: number = diffM > 0.0 ? minusSel : 0.0;
  const plusDM1: number = diffP > 0.0 ? plusSel : 0.0;
  const prevMinusDM = sp.prevMinusDM * sp.kept + minusDM1;
  sp.prevMinusDM = prevMinusDM;
  const prevPlusDM = sp.prevPlusDM * sp.kept + plusDM1;
  sp.prevPlusDM = prevPlusDM;
  let tempReal = prevMinusDM + prevPlusDM;
  if (tempReal >= 2.2250738585072014e-308) {
    tempReal = 100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal);
    const prevADX = sp.prevADX;
    sp.prevADX = prevADX - (prevADX - tempReal) * sp.invPeriod;
  }
  sp.cur_outReal = sp.prevADX;
}

function adxOpenImpl(
  sp: AdxStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let today = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let prevHigh = 0;
  let kept = 0;
  let prevLow = 0;
  let invPeriod = 0;
  let prevMinusDM = 0;
  let prevPlusDM = 0;
  let price = 0;
  let tempReal = 0;
  let diffP = 0;
  let diffM = 0;
  let minusSel = 0;
  let plusSel = 0;
  let minusDM1 = 0;
  let plusDM1 = 0;
  let sumDX = 0;
  let prevADX = 0;
  let heldMinusDM = 0;
  let heldPlusDM = 0;
  let i = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /*
   * The DM1 (one period) is base on the largest part of
   * today's range that is outside of yesterdays range.
   *
   * The following 7 cases explain how the +DM and -DM are
   * calculated on one period:
   *
   * Case 1:                       Case 2:
   *    C|                        A|
   *     |                         | C|
   *     | +DM1 = (C-A)           B|  | +DM1 = 0
   *     | -DM1 = 0                   | -DM1 = (B-D)
   * A|  |                           D|
   *  | D|
   * B|
   *
   * Case 3:                       Case 4:
   *    C|                           C|
   *     |                        A|  |
   *     | +DM1 = (C-A)            |  | +DM1 = 0
   *     | -DM1 = 0               B|  | -DM1 = (B-D)
   * A|  |                            |
   *  |  |                           D|
   * B|  |
   *    D|
   *
   * Case 5:                      Case 6:
   * A|                           A| C|
   *  | C| +DM1 = 0                |  |  +DM1 = 0
   *  |  | -DM1 = 0                |  |  -DM1 = 0
   *  | D|                         |  |
   * B|                           B| D|
   *
   *
   * Case 7:
   *
   *    C|
   * A|  |
   *  |  | +DM=0
   * B|  | -DM=0
   *    D|
   *
   * In case 3 and 4, the rule is that the smallest delta between
   * (C-A) and (B-D) determine which of +DM or -DM is zero.
   *
   * In case 7, (C-A) and (B-D) are equal, so both +DM and -DM are
   * zero.
   *
   * The rules remain the same when A=B and C=D (when the highs
   * equal the lows).
   *
   * When calculating the DM over a period > 1, the one-period DM
   * for the desired period are initialy sum. In other word,
   * for a -DM14, sum the -DM1 for the first 14 days (that's
   * 13 values because there is no DM for the first day!)
   * Subsequent DM are calculated using the Wilder's
   * smoothing approach:
   *
   *                                    Previous -DM14
   *  Today's -DM14 = Previous -DM14 -  -------------- + Today's -DM1
   *                                         14
   *
   * (Same thing for +DM14)
   *
   * Calculation of a -DI14 is as follow:
   *
   *               -DM14
   *     -DI14 =  --------
   *                TR14
   *
   * (Same thing for +DI14)
   *
   * Calculation of the TR14 is:
   *
   *                                   Previous TR14
   *    Today's TR14 = Previous TR14 - -------------- + Today's TR1
   *                                         14
   *
   *    The first TR14 is the summation of the first 14 TR1. See the
   *    TA_TRANGE function on how to calculate the true range.
   *
   * Calculation of the DX14 is:
   *
   *    diffDI = ABS( (-DI14) - (+DI14) )
   *    sumDI  = (-DI14) + (+DI14)
   *
   *    DX14 = 100 * (diffDI / sumDI)
   *
   * Calculation of the first ADX:
   *
   *    ADX14 = SUM of the first 14 DX
   *
   * Calculation of subsequent ADX:
   *
   *            ((Previous ADX14)*(14-1))+ Today's DX
   *    ADX14 = -------------------------------------
   *                             14
   *
   * Reference:
   *    New Concepts In Technical Trading Systems, J. Welles Wilder Jr
   */
  /* Original implementation from Wilder's book was doing some integer
   * rounding in its calculations.
   *
   * This was understandable in the context that at the time the book
   * was written, most user were doing the calculation by hand.
   *
   * For a computer, rounding is unnecessary (and even problematic when inputs
   * are close to 1).
   *
   * TA-Lib does not do the rounding.
   */
  lookbackTotal = adxLookbackPositional(optInTimePeriod, core);
  /* Adjust startIdx to account for the lookback period. */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Process the initial DM */
  today = startIdx;
  outBegIdx.value = today;
  prevMinusDM = 0.0;
  prevPlusDM = 0.0;
  invPeriod = 1.0 / optInTimePeriod;
  kept = (optInTimePeriod - 1) / optInTimePeriod;
  today = startIdx - lookbackTotal;
  prevHigh = inHigh[today];
  prevLow = inLow[today];
  i = optInTimePeriod - 1;
  while (i-- > 0) {
    /* Calculate the prevMinusDM and prevPlusDM */
    today += 1;
    price = inHigh[today];
    diffP = price - prevHigh;
    /* Plus Delta */
    prevHigh = price;
    price = inLow[today];
    diffM = prevLow - price;
    /* Minus Delta */
    prevLow = price;
    /* Gate on the leg subtraction first, then on the sign: comparing diffM > diffP
     * directly, or testing the sign first, lets gcc thread the selects back into
     * branches. a-b > 0.0 is exactly a > b for any in-domain difference.
     */
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    prevMinusDM += minusDM1;
    prevPlusDM += plusDM1;
  }
  /* Add up all the initial DX. */
  sumDX = 0.0;
  i = optInTimePeriod;
  while (i-- > 0) {
    /* Calculate the prevMinusDM and prevPlusDM */
    today += 1;
    price = inHigh[today];
    diffP = price - prevHigh;
    /* Plus Delta */
    prevHigh = price;
    price = inLow[today];
    diffM = prevLow - price;
    /* Minus Delta */
    prevLow = price;
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * kept;
    prevPlusDM = heldPlusDM + plusDM1;
    /* Each DI is 100 times a DM total over the same true-range total, which
     * cancels in the DX: |-DI - +DI| / (-DI + +DI) is the same ratio of the two
     * DM totals.
     *
     * Their sum is tested against the smallest normal double, not a band: it
     * carries the quote unit, so a fixed TA_IS_ZERO band zeroes the index for any
     * instrument quoted below it (issue #253). Not against 0 either: in a flat
     * run both totals only decay, and on their subnormal floor the ratio is
     * rounding noise.
     */
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      sumDX += (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
    }
  }
  /* Calculate the first ADX */
  prevADX = (sumDX / optInTimePeriod);
  /* Skip the unstable period */
  i = lookbackTotal - (((2 * optInTimePeriod) | 0) - 1);
  while (i-- > 0) {
    /* Calculate the prevMinusDM and prevPlusDM */
    today += 1;
    price = inHigh[today];
    diffP = price - prevHigh;
    /* Plus Delta */
    prevHigh = price;
    price = inLow[today];
    diffM = prevLow - price;
    /* Minus Delta */
    prevLow = price;
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * kept;
    prevPlusDM = heldPlusDM + plusDM1;
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
      /* Calculate the ADX */
      prevADX = (prevADX - (prevADX - tempReal) * invPeriod);
    }
  }
  /* Output the first ADX */
  outReal[((0 * outStride) | 0)] = prevADX;
  outIdx = 1;
  /* Calculate and output subsequent ADX */
  while (today < endIdx) {
    /* Calculate the prevMinusDM and prevPlusDM */
    today += 1;
    price = inHigh[today];
    diffP = price - prevHigh;
    /* Plus Delta */
    prevHigh = price;
    price = inLow[today];
    diffM = prevLow - price;
    /* Minus Delta */
    prevLow = price;
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * kept;
    prevPlusDM = heldPlusDM + plusDM1;
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
      /* Calculate the ADX */
      prevADX = (prevADX - (prevADX - tempReal) * invPeriod);
    }
    /* Output the ADX */
    outReal[((outIdx++ * outStride) | 0)] = prevADX;
  }
  outNBElement.value = outIdx;
  sp.prevHigh = prevHigh;
  sp.kept = kept;
  sp.prevLow = prevLow;
  sp.invPeriod = invPeriod;
  sp.prevMinusDM = prevMinusDM;
  sp.prevPlusDM = prevPlusDM;
  sp.prevADX = prevADX;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function adxOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): AdxStream {
  const sp = AdxStream.of();
  const retCode = adxOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ADX openAndFill', inHigh.length, startIdx, adxLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && adxLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ADX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ADX openAndFill', retCode);
}

/** @internal */
export function adxOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): AdxStream {
  const sp = AdxStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = adxOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ADX open', inHigh.length, startIdx, adxLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && adxLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ADX open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ADX open', retCode);
}

/** @internal */
export function adxOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): AdxStream {
  optInTimePeriod = requireInt32('ADX open', 'timePeriod', optInTimePeriod);
  requireArgument('ADX open', 'prices.high', inHigh);
  requireHistory('ADX open', 'prices.high', inHigh.length);
  requireArgument('ADX open', 'prices.low', inLow);
  requireArgument('ADX open', 'prices.close', inClose);
  requireHistoryLength('ADX open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('ADX open', 'prices.close', inClose.length, inHigh.length);
  return adxOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function adxOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): AdxStream {
  optInTimePeriod = requireInt32('ADX openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ADX openAndFill', 'prices.high', inHigh);
  requireHistory('ADX openAndFill', 'prices.high', inHigh.length);
  requireArgument('ADX openAndFill', 'prices.low', inLow);
  requireArgument('ADX openAndFill', 'prices.close', inClose);
  const guardLookback = adxLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ADX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ADX openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('ADX openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('ADX openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('ADX openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ADX openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ADX openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('ADX openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('ADX openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('ADX openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('ADX openAndFill', 'outReal', 'prices.close');
  }
  return adxOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ADX stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link adx} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AdxOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `adxLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { adxOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = adxOpen({ high, low, close }, { timePeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function adxOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AdxOptions): AdxStream {
  requireArgument('ADX open', 'prices', prices);
  const o = adxOptionsOf('ADX open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ADX open', o.core);
  return adxOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, core);
}

/**
 * {@link adxOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link adx}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AdxOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link adx} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `adxLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { adxOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = adxOpenAndFill({ high, low, close }, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function adxOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AdxOptions): AdxResult & { stream: AdxStream } {
  requireArgument('ADX openAndFill', 'prices', prices);
  const o = adxOptionsOf('ADX openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ADX openAndFill', o.core);
  const capacity = fillCapacity(adxLookbackPositional(optInTimePeriod, core), prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = adxOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
