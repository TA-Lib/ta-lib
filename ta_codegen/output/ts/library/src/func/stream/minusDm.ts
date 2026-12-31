// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, minusDmLookbackPositional, minusDmOptionsOf } from '../shared/minusDm.ts';
import type { MinusDmOptions, MinusDmResult } from '../shared/minusDm.ts';
import type { minusDm } from '../batch/minusDm.ts';

/**** Streaming API *****/

/* Using minus_dm_ALT1 for TA_ALT={ALL_API,TS} */

const finite = Number.isFinite;

/**
 * A live MINUS_DM stream: one value per closed bar, bit-identical to
 * {@link minusDm} over the same series. Open it with {@link minusDmOpen} or
 * {@link minusDmOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/minus_dm](https://ta-lib.org/functions/minus_dm).
 */
export class MinusDmStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  prevHigh: number = 0;
  /** @internal */
  prevLow: number = 0;
  /** @internal */
  kept: number = 0;
  /** @internal */
  prevMinusDM: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  // The count `update` cannot take its fast path at, `left` bars from now: 0
  // where a period of 1 leaves the step, else the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): MinusDmStream {
    return new MinusDmStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link minusDm} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MINUS_DM advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number): number {
    const left = this.left;
    if (left <= 0 || !finite(high) || !finite(low)) {
      return +minusDmUpdateEvent(this, high, low);
    }
    const diffP = high - this.prevHigh;
    this.prevHigh = high;
    const diffM = this.prevLow - low;
    this.prevLow = low;
    const minusDM1: number = diffM - diffP > 0.0 ? diffM : 0.0;
    const tempReal = this.prevMinusDM * this.kept;
    const prevMinusDM = tempReal + minusDM1;
    const prevMinusDM_ = tempReal > prevMinusDM ? tempReal : prevMinusDM;
    this.prevMinusDM = prevMinusDM_;
    this.cur_outReal = prevMinusDM_;
    this.left = (left - 1) | 0;
    return prevMinusDM_;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('MINUS_DM peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let cur_outReal = 0;
    if (sp.optInTimePeriod <= 1) {
      let price = 0;
      let diffP = 0;
      let diffM = 0;
      let minusDM1 = 0;
      let prevHigh = sp.prevHigh;
      let prevLow = sp.prevLow;
      price = inHigh;
      diffP = price - prevHigh;
      /* Plus Delta */
      price = inLow;
      diffM = prevLow - price;
      /* Minus Delta */
      minusDM1 = (diffM > 0.0) ? diffM : 0.0;
      minusDM1 = (diffP < diffM) ? minusDM1 : 0.0;
      cur_outReal = minusDM1;
    } else {
      let price = 0;
      let tempReal = 0;
      let diffP = 0;
      let diffM = 0;
      let minusDM1 = 0;
      let prevHigh = sp.prevHigh;
      let prevLow = sp.prevLow;
      let prevMinusDM = sp.prevMinusDM;
      price = inHigh;
      diffP = price - prevHigh;
      /* Plus Delta */
      price = inLow;
      diffM = prevLow - price;
      /* Minus Delta */
      tempReal = diffM - diffP;
      minusDM1 = (tempReal > 0.0) ? diffM : 0.0;
      tempReal = prevMinusDM * sp.kept;
      prevMinusDM = tempReal + minusDM1;
      prevMinusDM = (tempReal > prevMinusDM) ? tempReal : prevMinusDM;
      cur_outReal = prevMinusDM;
    }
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
  clone(): MinusDmStream {
    const c = new MinusDmStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.prevHigh = this.prevHigh;
    c.prevLow = this.prevLow;
    c.kept = this.kept;
    c.prevMinusDM = this.prevMinusDM;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function minusDmUpdateEvent(sp: MinusDmStream, high: number, low: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MINUS_DM update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('MINUS_DM update', !Number.isFinite(high) ? 'high' : 'low');
  }
  minusDmStepImpl(sp, high, low);
  sp.left--;
  return sp.cur_outReal;
}

function minusDmStepImpl(sp: MinusDmStream, inHigh: number, inLow: number): void {
  if (sp.optInTimePeriod <= 1) {
    const diffP = inHigh - sp.prevHigh;
    sp.prevHigh = inHigh;
    const diffM = sp.prevLow - inLow;
    sp.prevLow = inLow;
    const minusDM1: number = diffM > 0.0 ? diffM : 0.0;
    const minusDM1_2: number = diffP < diffM ? minusDM1 : 0.0;
    sp.cur_outReal = minusDM1_2;
  } else {
    const diffP2 = inHigh - sp.prevHigh;
    sp.prevHigh = inHigh;
    const diffM2 = sp.prevLow - inLow;
    sp.prevLow = inLow;
    const minusDM1_3: number = diffM2 - diffP2 > 0.0 ? diffM2 : 0.0;
    const tempReal = sp.prevMinusDM * sp.kept;
    const prevMinusDM = tempReal + minusDM1_3;
    const prevMinusDM_ = tempReal > prevMinusDM ? tempReal : prevMinusDM;
    sp.prevMinusDM = prevMinusDM_;
    sp.cur_outReal = prevMinusDM_;
  }
}

function minusDmOpenImpl(
  sp: MinusDmStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod <= 1) {
    let today = 0;
    let lookbackTotal = 0;
    let outIdx = 0;
    let prevHigh = 0;
    let prevLow = 0;
    let price = 0;
    let kept = 0;
    let prevMinusDM = 0;
    let diffP = 0;
    let diffM = 0;
    let minusDM1 = 0;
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
     * Reference:
     *    New Concepts In Technical Trading Systems, J. Welles Wilder Jr
     */
    lookbackTotal = minusDmLookbackPositional(optInTimePeriod, core);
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
    /* Indicate where the next output should be put
     * in the outReal.
     */
    outIdx = 0;
    /* Trap the case where no smoothing is needed. */
    /* No smoothing needed. Just do a simple DM1
     * for each price bar.
     */
    outBegIdx.value = startIdx;
    today = startIdx - 1;
    prevHigh = inHigh[today];
    prevLow = inLow[today];
    while (today < endIdx) {
      today += 1;
      price = inHigh[today];
      diffP = price - prevHigh;
      /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM = prevLow - price;
      /* Minus Delta */
      prevLow = price;
      minusDM1 = (diffM > 0.0) ? diffM : 0.0;
      minusDM1 = (diffP < diffM) ? minusDM1 : 0.0;
      outReal[((outIdx++ * outStride) | 0)] = minusDM1;
    }
    outNBElement.value = outIdx;
    sp.optInTimePeriod = optInTimePeriod;
    sp.prevHigh = prevHigh;
    sp.prevLow = prevLow;
    sp.kept = kept;
    sp.prevMinusDM = prevMinusDM;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  } else {
    let today = 0;
    let lookbackTotal = 0;
    let outIdx = 0;
    let prevHigh = 0;
    let prevLow = 0;
    let price = 0;
    let tempReal = 0;
    let kept = 0;
    let prevMinusDM = 0;
    let diffP = 0;
    let diffM = 0;
    let minusDM1 = 0;
    let i = 0;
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
     * Reference:
     *    New Concepts In Technical Trading Systems, J. Welles Wilder Jr
     */
    lookbackTotal = minusDmLookbackPositional(optInTimePeriod, core);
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
    /* Indicate where the next output should be put
     * in the outReal.
     */
    outIdx = 0;
    /* Trap the case where no smoothing is needed. */
    kept = (optInTimePeriod - 1) / optInTimePeriod;
    /* Process the initial DM */
    outBegIdx.value = startIdx;
    prevMinusDM = 0.0;
    today = startIdx - lookbackTotal;
    prevHigh = inHigh[today];
    prevLow = inLow[today];
    i = optInTimePeriod - 1;
    while (i-- > 0) {
      today += 1;
      price = inHigh[today];
      diffP = price - prevHigh;
      /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM = prevLow - price;
      /* Minus Delta */
      prevLow = price;
      tempReal = diffM - diffP;
      minusDM1 = (tempReal > 0.0) ? diffM : 0.0;
      tempReal = prevMinusDM + minusDM1;
      prevMinusDM = (prevMinusDM > tempReal) ? prevMinusDM : tempReal;
    }
    /* Process subsequent DM */
    /* Skip the unstable period. */
    i = lookbackTotal - (optInTimePeriod - 1);
    while (i-- !== 0) {
      today += 1;
      price = inHigh[today];
      diffP = price - prevHigh;
      /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM = prevLow - price;
      /* Minus Delta */
      prevLow = price;
      tempReal = diffM - diffP;
      minusDM1 = (tempReal > 0.0) ? diffM : 0.0;
      tempReal = prevMinusDM * kept;
      prevMinusDM = tempReal + minusDM1;
      prevMinusDM = (tempReal > prevMinusDM) ? tempReal : prevMinusDM;
    }
    /* Now start to write the output in
     * the caller provided outReal.
     */
    outReal[((0 * outStride) | 0)] = prevMinusDM;
    outIdx = 1;
    while (today < endIdx) {
      today += 1;
      price = inHigh[today];
      diffP = price - prevHigh;
      /* Plus Delta */
      prevHigh = price;
      price = inLow[today];
      diffM = prevLow - price;
      /* Minus Delta */
      prevLow = price;
      tempReal = diffM - diffP;
      minusDM1 = (tempReal > 0.0) ? diffM : 0.0;
      tempReal = prevMinusDM * kept;
      prevMinusDM = tempReal + minusDM1;
      prevMinusDM = (tempReal > prevMinusDM) ? tempReal : prevMinusDM;
      outReal[((outIdx++ * outStride) | 0)] = prevMinusDM;
    }
    outNBElement.value = outIdx;
    sp.optInTimePeriod = optInTimePeriod;
    sp.prevHigh = prevHigh;
    sp.prevLow = prevLow;
    sp.kept = kept;
    sp.prevMinusDM = prevMinusDM;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
}

/** @internal */
export function minusDmOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): MinusDmStream {
  const sp = MinusDmStream.of();
  const retCode = minusDmOpenImpl(sp, core, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = sp.optInTimePeriod <= 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MINUS_DM openAndFill', inHigh.length, startIdx, minusDmLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minusDmLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MINUS_DM openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MINUS_DM openAndFill', retCode);
}

/** @internal */
export function minusDmOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): MinusDmStream {
  const sp = MinusDmStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = minusDmOpenImpl(sp, core, inHigh, inLow, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = sp.optInTimePeriod <= 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MINUS_DM open', inHigh.length, startIdx, minusDmLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minusDmLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MINUS_DM open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MINUS_DM open', retCode);
}

/** @internal */
export function minusDmOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): MinusDmStream {
  optInTimePeriod = requireInt32('MINUS_DM open', 'timePeriod', optInTimePeriod);
  requireArgument('MINUS_DM open', 'prices.high', inHigh);
  requireHistory('MINUS_DM open', 'prices.high', inHigh.length);
  requireArgument('MINUS_DM open', 'prices.low', inLow);
  requireHistoryLength('MINUS_DM open', 'prices.low', inLow.length, inHigh.length);
  return minusDmOpenInternal(core, float64(inHigh), float64(inLow), 0, optInTimePeriod);
}

/** @internal */
export function minusDmOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MinusDmStream {
  optInTimePeriod = requireInt32('MINUS_DM openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('MINUS_DM openAndFill', 'prices.high', inHigh);
  requireHistory('MINUS_DM openAndFill', 'prices.high', inHigh.length);
  requireArgument('MINUS_DM openAndFill', 'prices.low', inLow);
  const guardLookback = minusDmLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MINUS_DM openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('MINUS_DM openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('MINUS_DM openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('MINUS_DM openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('MINUS_DM openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('MINUS_DM openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('MINUS_DM openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('MINUS_DM openAndFill', 'outReal', 'prices.low');
  }
  return minusDmOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live MINUS_DM stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link minusDm} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MinusDmOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minusDmLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { minusDmOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = minusDmOpen({ high, low }, { timePeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function minusDmOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MinusDmOptions): MinusDmStream {
  requireArgument('MINUS_DM open', 'prices', prices);
  const o = minusDmOptionsOf('MINUS_DM open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINUS_DM open', o.core);
  return minusDmOpenPositional(prices.high, prices.low, optInTimePeriod, core);
}

/**
 * {@link minusDmOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link minusDm}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MinusDmOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link minusDm} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minusDmLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { minusDmOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const { stream, begIdx, values } = minusDmOpenAndFill({ high, low }, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function minusDmOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MinusDmOptions): MinusDmResult & { stream: MinusDmStream } {
  requireArgument('MINUS_DM openAndFill', 'prices', prices);
  const o = minusDmOptionsOf('MINUS_DM openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINUS_DM openAndFill', o.core);
  const capacity = fillCapacity(minusDmLookbackPositional(optInTimePeriod, core), prices.high, prices.low);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = minusDmOpenAndFillPositional(prices.high, prices.low, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
