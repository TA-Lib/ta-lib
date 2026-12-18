// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, minusDiLookbackPositional, minusDiOptionsOf } from '../shared/minusDi.ts';
import type { MinusDiOptions, MinusDiResult } from '../shared/minusDi.ts';
import type { minusDi } from '../batch/minusDi.ts';

/**** Streaming API *****/

/**
 * A live MINUS_DI stream: one value per closed bar, bit-identical to
 * {@link minusDi} over the same series. Open it with {@link minusDiOpen} or
 * {@link minusDiOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/minus_di](https://ta-lib.org/functions/minus_di).
 */
export class MinusDiStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  prevHigh: number = 0;
  /** @internal */
  prevLow: number = 0;
  /** @internal */
  prevClose: number = 0;
  /** @internal */
  invPeriod: number = 0;
  /** @internal */
  prevMinusDM: number = 0;
  /** @internal */
  prevTR: number = 0;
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
  static of(core: Core): MinusDiStream {
    return new MinusDiStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link minusDi} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MINUS_DI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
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
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('MINUS_DI update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('MINUS_DI update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    minusDiStepImpl(this, high, low, close);
    this.outRangeCount++;
    return this.cur_outReal;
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
      throw nonFiniteBar('MINUS_DI peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let cur_outReal = 0;
    if (sp.optInTimePeriod <= 1) {
      let tempReal = 0;
      let diffP = 0;
      let diffM = 0;
      let prevHigh = sp.prevHigh;
      let prevLow = sp.prevLow;
      tempReal = inHigh;
      diffP = tempReal - prevHigh;
      /* Plus Delta */
      prevHigh = tempReal;
      tempReal = inLow;
      diffM = prevLow - tempReal;
      /* Minus Delta */
      prevLow = tempReal;
      if (diffM > 0 && diffP < diffM) {
        /* Case 2 and 4: +DM=0,-DM=diffM */
        let _true_range_0 = 0;
        let range_0 = prevHigh - prevLow;
        let tmp_0 = Math.abs(prevHigh - sp.prevClose);
        if (tmp_0 > range_0) {
          range_0 = tmp_0;
        }
        tmp_0 = Math.abs(prevLow - sp.prevClose);
        if (tmp_0 > range_0) {
          range_0 = tmp_0;
        }
        _true_range_0 = range_0;
        tempReal = _true_range_0;
        if (tempReal <= 0.0) {
          cur_outReal = 0.0;
        } else {
          cur_outReal = 100.0 * (diffM / tempReal);
        }
      } else {
        cur_outReal = 0.0;
      }
    } else {
      let tempReal = 0;
      let diffP = 0;
      let diffM = 0;
      let minusDM1 = 0;
      let prevClose = sp.prevClose;
      let prevHigh = sp.prevHigh;
      let prevLow = sp.prevLow;
      let prevMinusDM = sp.prevMinusDM;
      let prevTR = sp.prevTR;
      /* Calculate the prevMinusDM */
      tempReal = inHigh;
      diffP = tempReal - prevHigh;
      /* Plus Delta */
      prevHigh = tempReal;
      tempReal = inLow;
      diffM = prevLow - tempReal;
      /* Minus Delta */
      prevLow = tempReal;
      tempReal = diffM - diffP;
      minusDM1 = (tempReal > 0.0) ? diffM : 0.0;
      tempReal = prevMinusDM - prevMinusDM * sp.invPeriod;
      prevMinusDM = tempReal + minusDM1;
      prevMinusDM = (tempReal > prevMinusDM) ? tempReal : prevMinusDM;
      /* Calculate the prevTR */
      let _true_range_1 = 0;
      let range_1 = prevHigh - prevLow;
      let tmp_1 = Math.abs(prevHigh - prevClose);
      if (tmp_1 > range_1) {
        range_1 = tmp_1;
      }
      tmp_1 = Math.abs(prevLow - prevClose);
      if (tmp_1 > range_1) {
        range_1 = tmp_1;
      }
      _true_range_1 = range_1;
      tempReal = _true_range_1;
      prevTR = prevTR - prevTR * sp.invPeriod + tempReal;
      /* Calculate the DI. The value is rounded (see Wilder book). */
      if (prevTR >= 2.2250738585072014e-308) {
        cur_outReal = (100.0 * (prevMinusDM / prevTR));
      } else {
        cur_outReal = 0.0;
      }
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
  clone(): MinusDiStream {
    const c = new MinusDiStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.prevHigh = this.prevHigh;
    c.prevLow = this.prevLow;
    c.prevClose = this.prevClose;
    c.invPeriod = this.invPeriod;
    c.prevMinusDM = this.prevMinusDM;
    c.prevTR = this.prevTR;
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function minusDiStepImpl(sp: MinusDiStream, inHigh: number, inLow: number, inClose: number): void {
  if (sp.optInTimePeriod <= 1) {
    let tempReal = 0;
    let diffP = 0;
    let diffM = 0;
    tempReal = inHigh;
    diffP = tempReal - sp.prevHigh;
    /* Plus Delta */
    sp.prevHigh = tempReal;
    tempReal = inLow;
    diffM = sp.prevLow - tempReal;
    /* Minus Delta */
    sp.prevLow = tempReal;
    if (diffM > 0 && diffP < diffM) {
      /* Case 2 and 4: +DM=0,-DM=diffM */
      let _true_range_2 = 0;
      let range_2 = sp.prevHigh - sp.prevLow;
      let tmp_2 = Math.abs(sp.prevHigh - sp.prevClose);
      if (tmp_2 > range_2) {
        range_2 = tmp_2;
      }
      tmp_2 = Math.abs(sp.prevLow - sp.prevClose);
      if (tmp_2 > range_2) {
        range_2 = tmp_2;
      }
      _true_range_2 = range_2;
      tempReal = _true_range_2;
      if (tempReal <= 0.0) {
        sp.cur_outReal = 0.0;
      } else {
        sp.cur_outReal = 100.0 * (diffM / tempReal);
      }
    } else {
      sp.cur_outReal = 0.0;
    }
    sp.prevClose = inClose;
  } else {
    let tempReal = 0;
    let diffP = 0;
    let diffM = 0;
    let minusDM1 = 0;
    /* Calculate the prevMinusDM */
    tempReal = inHigh;
    diffP = tempReal - sp.prevHigh;
    /* Plus Delta */
    sp.prevHigh = tempReal;
    tempReal = inLow;
    diffM = sp.prevLow - tempReal;
    /* Minus Delta */
    sp.prevLow = tempReal;
    tempReal = diffM - diffP;
    minusDM1 = (tempReal > 0.0) ? diffM : 0.0;
    tempReal = sp.prevMinusDM - sp.prevMinusDM * sp.invPeriod;
    sp.prevMinusDM = tempReal + minusDM1;
    sp.prevMinusDM = (tempReal > sp.prevMinusDM) ? tempReal : sp.prevMinusDM;
    /* Calculate the prevTR */
    let _true_range_3 = 0;
    let range_3 = sp.prevHigh - sp.prevLow;
    let tmp_3 = Math.abs(sp.prevHigh - sp.prevClose);
    if (tmp_3 > range_3) {
      range_3 = tmp_3;
    }
    tmp_3 = Math.abs(sp.prevLow - sp.prevClose);
    if (tmp_3 > range_3) {
      range_3 = tmp_3;
    }
    _true_range_3 = range_3;
    tempReal = _true_range_3;
    sp.prevTR = sp.prevTR - sp.prevTR * sp.invPeriod + tempReal;
    sp.prevClose = inClose;
    /* Calculate the DI. The value is rounded (see Wilder book). */
    if (sp.prevTR >= 2.2250738585072014e-308) {
      sp.cur_outReal = (100.0 * (sp.prevMinusDM / sp.prevTR));
    } else {
      sp.cur_outReal = 0.0;
    }
  }
}

function minusDiOpenImpl(
  sp: MinusDiStream,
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
  const core = sp.core;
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
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod <= 1) {
    let today = 0;
    let lookbackTotal = 0;
    let outIdx = 0;
    let prevHigh = 0;
    let prevLow = 0;
    let prevClose = 0;
    let invPeriod = 0;
    let prevMinusDM = 0;
    let prevTR = 0;
    let tempReal = 0;
    let diffP = 0;
    let diffM = 0;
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
     *  |  | +DM1=0
     * B|  | -DM1=0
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
     * Calculation of a -DI14 is as follow:
     *
     *               -DM14
     *     -DI14 =  --------
     *                TR14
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
     * TA-Lib does not do the rounding. Still, if you want to reproduce Wilder's examples,
     * you can comment out the following #undef/#define and rebuild the library.
     */
    lookbackTotal = minusDiLookbackPositional(optInTimePeriod, core);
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
    /* No smoothing needed. Just do the following:
     * for each price bar.
     *          -DM1
     *   -DI1 = ----
     *           TR1
     */
    outBegIdx.value = startIdx;
    today = startIdx - 1;
    prevHigh = inHigh[today];
    prevLow = inLow[today];
    prevClose = inClose[today];
    while (today < endIdx) {
      today += 1;
      tempReal = inHigh[today];
      diffP = tempReal - prevHigh;
      /* Plus Delta */
      prevHigh = tempReal;
      tempReal = inLow[today];
      diffM = prevLow - tempReal;
      /* Minus Delta */
      prevLow = tempReal;
      if (diffM > 0 && diffP < diffM) {
        /* Case 2 and 4: +DM=0,-DM=diffM */
        let _true_range_4 = 0;
        let range_4 = prevHigh - prevLow;
        let tmp_4 = Math.abs(prevHigh - prevClose);
        if (tmp_4 > range_4) {
          range_4 = tmp_4;
        }
        tmp_4 = Math.abs(prevLow - prevClose);
        if (tmp_4 > range_4) {
          range_4 = tmp_4;
        }
        _true_range_4 = range_4;
        tempReal = _true_range_4;
        if (tempReal <= 0.0) {
          outReal[((outIdx++ * outStride) | 0)] = 0.0;
        } else {
          outReal[((outIdx++ * outStride) | 0)] = 100.0 * (diffM / tempReal);
        }
      } else {
        outReal[((outIdx++ * outStride) | 0)] = 0.0;
      }
      prevClose = inClose[today];
    }
    outNBElement.value = outIdx;
    sp.optInTimePeriod = optInTimePeriod;
    sp.prevHigh = prevHigh;
    sp.prevLow = prevLow;
    sp.prevClose = prevClose;
    sp.invPeriod = invPeriod;
    sp.prevMinusDM = prevMinusDM;
    sp.prevTR = prevTR;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  } else {
    let today = 0;
    let lookbackTotal = 0;
    let outIdx = 0;
    let prevHigh = 0;
    let prevLow = 0;
    let prevClose = 0;
    let invPeriod = 0;
    let prevMinusDM = 0;
    let prevTR = 0;
    let tempReal = 0;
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
     *  |  | +DM1=0
     * B|  | -DM1=0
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
     * Calculation of a -DI14 is as follow:
     *
     *               -DM14
     *     -DI14 =  --------
     *                TR14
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
     * TA-Lib does not do the rounding. Still, if you want to reproduce Wilder's examples,
     * you can comment out the following #undef/#define and rebuild the library.
     */
    lookbackTotal = minusDiLookbackPositional(optInTimePeriod, core);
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
    /* The declaration order above sets invPeriod's place in the stream state,
     * and that place is load-bearing: a layout that lets Update load it paired
     * with a field the previous bar stored stalls every call. Re-measure Update
     * in C and Rust before reordering those declarations.
     */
    invPeriod = 1.0 / optInTimePeriod;
    /* Process the initial DM and TR */
    today = startIdx;
    outBegIdx.value = today;
    prevMinusDM = 0.0;
    prevTR = 0.0;
    today = startIdx - lookbackTotal;
    prevHigh = inHigh[today];
    prevLow = inLow[today];
    prevClose = inClose[today];
    i = optInTimePeriod - 1;
    while (i-- > 0) {
      today += 1;
      tempReal = inHigh[today];
      diffP = tempReal - prevHigh;
      /* Plus Delta */
      prevHigh = tempReal;
      tempReal = inLow[today];
      diffM = prevLow - tempReal;
      /* Minus Delta */
      prevLow = tempReal;
      /* -DM1 = diffM when diffP < diffM and diffM > 0: the select takes the
       * first test and the max the second, as a non-positive delta cannot raise
       * the sum. gcc keeps a branch if a select, not the max, ends the step.
       */
      tempReal = diffM - diffP;
      minusDM1 = (tempReal > 0.0) ? diffM : 0.0;
      tempReal = prevMinusDM + minusDM1;
      prevMinusDM = (prevMinusDM > tempReal) ? prevMinusDM : tempReal;
      let _true_range_5 = 0;
      let range_5 = prevHigh - prevLow;
      let tmp_5 = Math.abs(prevHigh - prevClose);
      if (tmp_5 > range_5) {
        range_5 = tmp_5;
      }
      tmp_5 = Math.abs(prevLow - prevClose);
      if (tmp_5 > range_5) {
        range_5 = tmp_5;
      }
      _true_range_5 = range_5;
      tempReal = _true_range_5;
      prevTR += tempReal;
      prevClose = inClose[today];
    }
    /* Process subsequent DI */
    /* Skip the unstable period. Note that this loop must be executed
     * at least ONCE to calculate the first DI.
     */
    i = lookbackTotal - (optInTimePeriod - 1);
    while (i-- !== 0) {
      /* Calculate the prevMinusDM */
      today += 1;
      tempReal = inHigh[today];
      diffP = tempReal - prevHigh;
      /* Plus Delta */
      prevHigh = tempReal;
      tempReal = inLow[today];
      diffM = prevLow - tempReal;
      /* Minus Delta */
      prevLow = tempReal;
      tempReal = diffM - diffP;
      minusDM1 = (tempReal > 0.0) ? diffM : 0.0;
      tempReal = prevMinusDM - prevMinusDM * invPeriod;
      prevMinusDM = tempReal + minusDM1;
      prevMinusDM = (tempReal > prevMinusDM) ? tempReal : prevMinusDM;
      /* Calculate the prevTR */
      let _true_range_6 = 0;
      let range_6 = prevHigh - prevLow;
      let tmp_6 = Math.abs(prevHigh - prevClose);
      if (tmp_6 > range_6) {
        range_6 = tmp_6;
      }
      tmp_6 = Math.abs(prevLow - prevClose);
      if (tmp_6 > range_6) {
        range_6 = tmp_6;
      }
      _true_range_6 = range_6;
      tempReal = _true_range_6;
      prevTR = prevTR - prevTR * invPeriod + tempReal;
      prevClose = inClose[today];
    }
    /* Now start to write the output in
     * the caller provided outReal.
     */
    /* prevTR is tested against the smallest normal double, not a band: a true
     * range carries the quote unit, so a fixed TA_IS_ZERO band zeroes the index
     * for any instrument quoted below it (issue #253). Not against 0 either: in
     * a flat run prevTR and the DM sum only decay, and on their subnormal floor
     * the quotient is rounding noise.
     */
    if (prevTR >= 2.2250738585072014e-308) {
      outReal[((0 * outStride) | 0)] = (100.0 * (prevMinusDM / prevTR));
    } else {
      outReal[((0 * outStride) | 0)] = 0.0;
    }
    outIdx = 1;
    while (today < endIdx) {
      /* Calculate the prevMinusDM */
      today += 1;
      tempReal = inHigh[today];
      diffP = tempReal - prevHigh;
      /* Plus Delta */
      prevHigh = tempReal;
      tempReal = inLow[today];
      diffM = prevLow - tempReal;
      /* Minus Delta */
      prevLow = tempReal;
      tempReal = diffM - diffP;
      minusDM1 = (tempReal > 0.0) ? diffM : 0.0;
      tempReal = prevMinusDM - prevMinusDM * invPeriod;
      prevMinusDM = tempReal + minusDM1;
      prevMinusDM = (tempReal > prevMinusDM) ? tempReal : prevMinusDM;
      /* Calculate the prevTR */
      let _true_range_7 = 0;
      let range_7 = prevHigh - prevLow;
      let tmp_7 = Math.abs(prevHigh - prevClose);
      if (tmp_7 > range_7) {
        range_7 = tmp_7;
      }
      tmp_7 = Math.abs(prevLow - prevClose);
      if (tmp_7 > range_7) {
        range_7 = tmp_7;
      }
      _true_range_7 = range_7;
      tempReal = _true_range_7;
      prevTR = prevTR - prevTR * invPeriod + tempReal;
      prevClose = inClose[today];
      /* Calculate the DI. The value is rounded (see Wilder book). */
      if (prevTR >= 2.2250738585072014e-308) {
        outReal[((outIdx++ * outStride) | 0)] = (100.0 * (prevMinusDM / prevTR));
      } else {
        outReal[((outIdx++ * outStride) | 0)] = 0.0;
      }
    }
    outNBElement.value = outIdx;
    sp.optInTimePeriod = optInTimePeriod;
    sp.prevHigh = prevHigh;
    sp.prevLow = prevLow;
    sp.prevClose = prevClose;
    sp.invPeriod = invPeriod;
    sp.prevMinusDM = prevMinusDM;
    sp.prevTR = prevTR;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
}

/** @internal */
export function minusDiOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): MinusDiStream {
  const sp = MinusDiStream.of(core);
  const retCode = minusDiOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MINUS_DI openAndFill', inHigh.length, startIdx, minusDiLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minusDiLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MINUS_DI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MINUS_DI openAndFill', retCode);
}

/** @internal */
export function minusDiOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): MinusDiStream {
  const sp = MinusDiStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = minusDiOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MINUS_DI open', inHigh.length, startIdx, minusDiLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && minusDiLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MINUS_DI open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MINUS_DI open', retCode);
}

/** @internal */
export function minusDiOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): MinusDiStream {
  optInTimePeriod = requireInt32('MINUS_DI open', 'timePeriod', optInTimePeriod);
  requireArgument('MINUS_DI open', 'prices.high', inHigh);
  requireHistory('MINUS_DI open', 'prices.high', inHigh.length);
  requireArgument('MINUS_DI open', 'prices.low', inLow);
  requireArgument('MINUS_DI open', 'prices.close', inClose);
  requireHistoryLength('MINUS_DI open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('MINUS_DI open', 'prices.close', inClose.length, inHigh.length);
  return minusDiOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function minusDiOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MinusDiStream {
  optInTimePeriod = requireInt32('MINUS_DI openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('MINUS_DI openAndFill', 'prices.high', inHigh);
  requireHistory('MINUS_DI openAndFill', 'prices.high', inHigh.length);
  requireArgument('MINUS_DI openAndFill', 'prices.low', inLow);
  requireArgument('MINUS_DI openAndFill', 'prices.close', inClose);
  const guardLookback = minusDiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MINUS_DI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('MINUS_DI openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('MINUS_DI openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('MINUS_DI openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('MINUS_DI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('MINUS_DI openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('MINUS_DI openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('MINUS_DI openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('MINUS_DI openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('MINUS_DI openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('MINUS_DI openAndFill', 'outReal', 'prices.close');
  }
  return minusDiOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live MINUS_DI stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link minusDi} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MinusDiOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minusDiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { minusDiOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = minusDiOpen({ high, low, close }, { timePeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function minusDiOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MinusDiOptions): MinusDiStream {
  requireArgument('MINUS_DI open', 'prices', prices);
  const o = minusDiOptionsOf('MINUS_DI open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINUS_DI open', o.core);
  return minusDiOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, core);
}

/**
 * {@link minusDiOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link minusDi}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MinusDiOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link minusDi} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `minusDiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { minusDiOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = minusDiOpenAndFill({ high, low, close }, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function minusDiOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MinusDiOptions): MinusDiResult & { stream: MinusDiStream } {
  requireArgument('MINUS_DI openAndFill', 'prices', prices);
  const o = minusDiOptionsOf('MINUS_DI openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MINUS_DI openAndFill', o.core);
  const capacity = fillCapacity(minusDiLookbackPositional(optInTimePeriod, core), prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = minusDiOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
