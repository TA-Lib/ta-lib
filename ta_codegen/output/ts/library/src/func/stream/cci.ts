// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, cciLookbackPositional, cciOptionsOf } from '../shared/cci.ts';
import type { CciOptions, CciResult } from '../shared/cci.ts';
import type { cci } from '../batch/cci.ts';

/**** Streaming API *****/

/**
 * A live CCI stream: one value per closed bar, bit-identical to {@link cci} over
 * the same series. Open it with {@link cciOpen} or {@link cciOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cci](https://ta-lib.org/functions/cci).
 */
export class CciStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  periodTotal: number = 0;
  /** @internal */
  periodPeak: number = 0;
  /** @internal */
  prevValue: number = 0;
  /** @internal */
  periodReal: number = 0;
  /** @internal */
  flatRun: number = 0;
  /** @internal */
  circBuffer_Idx: number = 0;
  /** @internal */
  maxIdx_circBuffer: number = 0;
  /** @internal */
  cb_circBuffer: Float64Array = new Float64Array(1);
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
  static of(core: Core): CciStream {
    return new CciStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link cci} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('CCI advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      throw streamFailure('CCI update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('CCI update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    cciStepImpl(this, high, low, close);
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
      throw nonFiniteBar('CCI peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let tempReal = 0;
    let tempReal2 = 0;
    let tempReal3 = 0;
    let theAverage = 0;
    let lastValue = 0;
    let j = 0;
    let k = 0;
    let m = 0;
    let cur_outReal = 0;
    let flatRun = sp.flatRun;
    let periodPeak = sp.periodPeak;
    let periodTotal = sp.periodTotal;
    let prevValue = sp.prevValue;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    lastValue = (inHigh + inLow + inClose) / 3;
    if (lastValue === prevValue) {
      flatRun += +(flatRun < sp.optInTimePeriod);
    } else {
      flatRun = 0;
    }
    /* A running sum carries the rounding of every bar it took and gave
     * back, at the scale of the sum when it did. The full pass on the bar
     * that stores into the last slot, and whenever the sum falls below 2/3
     * of the largest it held since the last pass, keeps that rounding at the
     * scale of the current window. An identical-price window's sum is its
     * price times the period instead: the residue of a plain sum of N equal
     * prices grows with N, and from about N = 360 the flatness band applied
     * to the deviation below no longer absorbs it. That sum takes the price of
     * the bar before, equal on a flat bar, so the average does not wait on
     * this bar's price.
     * Keep the peak test negated: a NaN sum must take the full pass too.
     */
    if (sp.circBuffer_Idx !== sp.optInTimePeriod - 1 && lastValue !== sp.cb_circBuffer[sp.circBuffer_Idx]) {
      periodTotal += lastValue - sp.cb_circBuffer[sp.circBuffer_Idx];
    }
    pkSlot0 = sp.circBuffer_Idx;
    pkVal0 = lastValue;
    tempReal = Math.abs(periodTotal);
    periodPeak = (tempReal > periodPeak) ? tempReal : periodPeak;
    if (flatRun >= sp.optInTimePeriod - 1) {
      periodTotal = prevValue * sp.periodReal;
      periodPeak = Math.abs(periodTotal);
      theAverage = periodTotal / sp.periodReal;
    } else if (sp.circBuffer_Idx === sp.optInTimePeriod - 1 || !(periodPeak <= 1.5 * tempReal)) {
      tempReal = 0;
      for (j = 0; j < sp.circBuffer_Idx; j += 1) {
        tempReal += sp.cb_circBuffer[j];
      }
      tempReal += lastValue;
      for (j = sp.circBuffer_Idx + 1; j < sp.optInTimePeriod; j += 1) {
        tempReal += sp.cb_circBuffer[j];
      }
      periodPeak = Math.abs(tempReal);
      theAverage = tempReal / sp.periodReal;
    } else {
      theAverage = periodTotal / sp.periodReal;
    }
    /* Do the summation of the ABS(TypePrice-average)
     * for the whole period, then its mean.
     */
    tempReal2 = 0;
    for (j = 0; j < sp.circBuffer_Idx; j += 1) {
      tempReal2 += Math.abs(sp.cb_circBuffer[j] - theAverage);
    }
    tempReal2 += Math.abs(lastValue - theAverage);
    for (j = sp.circBuffer_Idx + 1; j < sp.optInTimePeriod; j += 1) {
      tempReal2 += Math.abs(sp.cb_circBuffer[j] - theAverage);
    }
    tempReal2 /= sp.periodReal;
    /* And finally, the CCI... */
    tempReal = lastValue - theAverage;
    /* The third test is the divisor itself, and it is not implied by the
     * second: the deviation's band is RELATIVE and the product's underflow is
     * ABSOLUTE, so below ~1.6e-308 the band admits a deviation whose scaled
     * copy is exactly 0.0 (issue #395). An exact test, not a band -- the
     * flatness question is already answered above, and this one is only
     * asking whether the value the division uses exists.
     *
     * The first two tests are relative to the window's own price level (#253).
     * They ask "is this window flat?", and flatness is a property of the
     * prices relative to each other -- but a deviation carries the quote
     * unit, so the fixed TA_IS_ZERO band these used to be answered "flat" for
     * every window of an instrument quoted below it and zeroed the whole
     * output. The band is still wide enough (~90 ulp of the average) to
     * absorb the sub-epsilon residue an identical-price window leaves in the
     * average, which is what it was widened for in the first place (#7).
     * That residue grows with the period and the band does not, so a window
     * of bars within the band of each other is answered by the scan below.
     */
    tempReal3 = Math.abs(theAverage);
    /* Test this bar's own deviation first: on a flat window it settles the
     * output without waiting on the mean deviation.
     * The gate on the mean deviation must hold that of every window whose
     * bars are each within the band of the one before, or such a window
     * keeps its residue as its value. Keep it wider than the band: a window
     * inside the band but above the gate would divide instead of returning 0.
     */
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (tempReal3))) {
      k = 1;
      if (tempReal2 <= 2e-14 * sp.periodReal * tempReal3) {
        k = 0;
        if (!(Math.abs(tempReal2) <= 0.00000000000001 * (tempReal3))) {
          for (m = 1; m < sp.optInTimePeriod; m += 1) {
            k += +(m !== sp.circBuffer_Idx + 1 && !(Math.abs(((m !== pkSlot0) ? sp.cb_circBuffer[m] : pkVal0) - ((m - 1 !== pkSlot0) ? sp.cb_circBuffer[m - 1] : pkVal0)) <= 0.00000000000001 * (Math.abs((m !== pkSlot0) ? sp.cb_circBuffer[m] : pkVal0))));
          }
          k += +(sp.circBuffer_Idx + 1 !== sp.optInTimePeriod && !(Math.abs(((0 !== pkSlot0) ? sp.cb_circBuffer[0] : pkVal0) - ((sp.optInTimePeriod - 1 !== pkSlot0) ? sp.cb_circBuffer[sp.optInTimePeriod - 1] : pkVal0)) <= 0.00000000000001 * (Math.abs((0 !== pkSlot0) ? sp.cb_circBuffer[0] : pkVal0))));
        }
      }
      if (k !== 0 && 0.015 * tempReal2 !== 0.0) {
        cur_outReal = tempReal / (0.015 * tempReal2);
      } else {
        cur_outReal = 0.0;
      }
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
  clone(): CciStream {
    const c = new CciStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.periodTotal = this.periodTotal;
    c.periodPeak = this.periodPeak;
    c.prevValue = this.prevValue;
    c.periodReal = this.periodReal;
    c.flatRun = this.flatRun;
    c.circBuffer_Idx = this.circBuffer_Idx;
    c.maxIdx_circBuffer = this.maxIdx_circBuffer;
    c.cb_circBuffer = this.cb_circBuffer.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function cciStepImpl(sp: CciStream, inHigh: number, inLow: number, inClose: number): void {
  let tempReal = 0;
  let tempReal2 = 0;
  let tempReal3 = 0;
  let theAverage = 0;
  let lastValue = 0;
  let j = 0;
  let k = 0;
  let m = 0;
  lastValue = (inHigh + inLow + inClose) / 3;
  if (lastValue === sp.prevValue) {
    sp.flatRun += +(sp.flatRun < sp.optInTimePeriod);
  } else {
    sp.flatRun = 0;
  }
  /* A running sum carries the rounding of every bar it took and gave
   * back, at the scale of the sum when it did. The full pass on the bar
   * that stores into the last slot, and whenever the sum falls below 2/3
   * of the largest it held since the last pass, keeps that rounding at the
   * scale of the current window. An identical-price window's sum is its
   * price times the period instead: the residue of a plain sum of N equal
   * prices grows with N, and from about N = 360 the flatness band applied
   * to the deviation below no longer absorbs it. That sum takes the price of
   * the bar before, equal on a flat bar, so the average does not wait on
   * this bar's price.
   * Keep the peak test negated: a NaN sum must take the full pass too.
   */
  if (sp.circBuffer_Idx !== sp.optInTimePeriod - 1 && lastValue !== sp.cb_circBuffer[sp.circBuffer_Idx]) {
    sp.periodTotal += lastValue - sp.cb_circBuffer[sp.circBuffer_Idx];
  }
  sp.cb_circBuffer[sp.circBuffer_Idx] = lastValue;
  tempReal = Math.abs(sp.periodTotal);
  sp.periodPeak = (tempReal > sp.periodPeak) ? tempReal : sp.periodPeak;
  if (sp.flatRun >= sp.optInTimePeriod - 1) {
    sp.periodTotal = sp.prevValue * sp.periodReal;
    sp.periodPeak = Math.abs(sp.periodTotal);
    theAverage = sp.periodTotal / sp.periodReal;
  } else if (sp.circBuffer_Idx === sp.optInTimePeriod - 1 || !(sp.periodPeak <= 1.5 * tempReal)) {
    tempReal = 0;
    for (j = 0; j < sp.circBuffer_Idx; j += 1) {
      tempReal += sp.cb_circBuffer[j];
    }
    tempReal += lastValue;
    for (j = sp.circBuffer_Idx + 1; j < sp.optInTimePeriod; j += 1) {
      tempReal += sp.cb_circBuffer[j];
    }
    sp.periodTotal = tempReal;
    sp.periodPeak = Math.abs(tempReal);
    theAverage = tempReal / sp.periodReal;
  } else {
    theAverage = sp.periodTotal / sp.periodReal;
  }
  sp.prevValue = lastValue;
  /* Do the summation of the ABS(TypePrice-average)
   * for the whole period, then its mean.
   */
  tempReal2 = 0;
  for (j = 0; j < sp.circBuffer_Idx; j += 1) {
    tempReal2 += Math.abs(sp.cb_circBuffer[j] - theAverage);
  }
  tempReal2 += Math.abs(lastValue - theAverage);
  for (j = sp.circBuffer_Idx + 1; j < sp.optInTimePeriod; j += 1) {
    tempReal2 += Math.abs(sp.cb_circBuffer[j] - theAverage);
  }
  tempReal2 /= sp.periodReal;
  /* And finally, the CCI... */
  tempReal = lastValue - theAverage;
  /* The third test is the divisor itself, and it is not implied by the
   * second: the deviation's band is RELATIVE and the product's underflow is
   * ABSOLUTE, so below ~1.6e-308 the band admits a deviation whose scaled
   * copy is exactly 0.0 (issue #395). An exact test, not a band -- the
   * flatness question is already answered above, and this one is only
   * asking whether the value the division uses exists.
   *
   * The first two tests are relative to the window's own price level (#253).
   * They ask "is this window flat?", and flatness is a property of the
   * prices relative to each other -- but a deviation carries the quote
   * unit, so the fixed TA_IS_ZERO band these used to be answered "flat" for
   * every window of an instrument quoted below it and zeroed the whole
   * output. The band is still wide enough (~90 ulp of the average) to
   * absorb the sub-epsilon residue an identical-price window leaves in the
   * average, which is what it was widened for in the first place (#7).
   * That residue grows with the period and the band does not, so a window
   * of bars within the band of each other is answered by the scan below.
   */
  tempReal3 = Math.abs(theAverage);
  /* Test this bar's own deviation first: on a flat window it settles the
   * output without waiting on the mean deviation.
   * The gate on the mean deviation must hold that of every window whose
   * bars are each within the band of the one before, or such a window
   * keeps its residue as its value. Keep it wider than the band: a window
   * inside the band but above the gate would divide instead of returning 0.
   */
  if (!(Math.abs(tempReal) <= 0.00000000000001 * (tempReal3))) {
    k = 1;
    if (tempReal2 <= 2e-14 * sp.periodReal * tempReal3) {
      k = 0;
      if (!(Math.abs(tempReal2) <= 0.00000000000001 * (tempReal3))) {
        for (m = 1; m < sp.optInTimePeriod; m += 1) {
          k += +(m !== sp.circBuffer_Idx + 1 && !(Math.abs(sp.cb_circBuffer[m] - sp.cb_circBuffer[m - 1]) <= 0.00000000000001 * (Math.abs(sp.cb_circBuffer[m]))));
        }
        k += +(sp.circBuffer_Idx + 1 !== sp.optInTimePeriod && !(Math.abs(sp.cb_circBuffer[0] - sp.cb_circBuffer[sp.optInTimePeriod - 1]) <= 0.00000000000001 * (Math.abs(sp.cb_circBuffer[0]))));
      }
    }
    if (k !== 0 && 0.015 * tempReal2 !== 0.0) {
      sp.cur_outReal = tempReal / (0.015 * tempReal2);
    } else {
      sp.cur_outReal = 0.0;
    }
  } else {
    sp.cur_outReal = 0.0;
  }
  /* Move forward the circular buffer indexes. */
  sp.circBuffer_Idx = sp.circBuffer_Idx + 1;
  if (sp.circBuffer_Idx > sp.maxIdx_circBuffer) {
    sp.circBuffer_Idx = 0;
  }
}

function cciOpenImpl(
  sp: CciStream,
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
  let tempReal = 0;
  let tempReal2 = 0;
  let tempReal3 = 0;
  let theAverage = 0;
  let lastValue = 0;
  let periodTotal = 0;
  let periodPeak = 0;
  let prevValue = 0;
  let periodReal = 0;
  let i = 0;
  let j = 0;
  let k = 0;
  let m = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let flatRun = 0;
  let circBuffer!: Float64Array;
  let circBuffer_Idx = 0;
  let maxIdx_circBuffer = 0;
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
  /* This ptr will points on a circular buffer of
   * at least "optInTimePeriod" element.
   */
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = optInTimePeriod - 1;
  periodReal = optInTimePeriod;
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
  /* Allocate a circular buffer equal to the requested
   * period.
   */
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  circBuffer = new Float64Array(optInTimePeriod);
  maxIdx_circBuffer = optInTimePeriod - 1;
  circBuffer_Idx = 0;
  /* Do the MA calculation using tight loops. */
  /* Add-up the initial period, except for the last value.
   * Fill up the circular buffer at the same time.
   */
  i = startIdx - lookbackTotal;
  if (optInTimePeriod > 1) {
    while (i < startIdx) {
      circBuffer[circBuffer_Idx] = (inHigh[i] + inLow[i] + inClose[i]) / 3;
      i += 1;
      circBuffer_Idx++;
      if (circBuffer_Idx > maxIdx_circBuffer) {
        circBuffer_Idx = 0;
      }
    }
  }
  /* The run of bars equal to the one before them, ending on the last bar
   * filled above.
   */
  prevValue = (inHigh[startIdx - 1] + inLow[startIdx - 1] + inClose[startIdx - 1]) / 3;
  flatRun = 0;
  k = startIdx - 1;
  while (k > startIdx - lookbackTotal && (inHigh[k - 1] + inLow[k - 1] + inClose[k - 1]) / 3 === prevValue) {
    flatRun += 1;
    k -= 1;
  }
  /* Proceed with the calculation for the requested range.
   * Note that this algorithm allows the inReal and
   * outReal to be the same buffer.
   */
  outIdx = 0;
  periodTotal = 0.0;
  periodPeak = 0.0;
  do {
    lastValue = (inHigh[i] + inLow[i] + inClose[i]) / 3;
    if (lastValue === prevValue) {
      flatRun += +(flatRun < optInTimePeriod);
    } else {
      flatRun = 0;
    }
    /* A running sum carries the rounding of every bar it took and gave
     * back, at the scale of the sum when it did. The full pass on the bar
     * that stores into the last slot, and whenever the sum falls below 2/3
     * of the largest it held since the last pass, keeps that rounding at the
     * scale of the current window. An identical-price window's sum is its
     * price times the period instead: the residue of a plain sum of N equal
     * prices grows with N, and from about N = 360 the flatness band applied
     * to the deviation below no longer absorbs it. That sum takes the price of
     * the bar before, equal on a flat bar, so the average does not wait on
     * this bar's price.
     * Keep the peak test negated: a NaN sum must take the full pass too.
     */
    if (circBuffer_Idx !== optInTimePeriod - 1 && lastValue !== circBuffer[circBuffer_Idx]) {
      periodTotal += lastValue - circBuffer[circBuffer_Idx];
    }
    circBuffer[circBuffer_Idx] = lastValue;
    tempReal = Math.abs(periodTotal);
    periodPeak = (tempReal > periodPeak) ? tempReal : periodPeak;
    if (flatRun >= optInTimePeriod - 1) {
      periodTotal = prevValue * periodReal;
      periodPeak = Math.abs(periodTotal);
      theAverage = periodTotal / periodReal;
    } else if (circBuffer_Idx === optInTimePeriod - 1 || !(periodPeak <= 1.5 * tempReal)) {
      tempReal = 0;
      for (j = 0; j < circBuffer_Idx; j += 1) {
        tempReal += circBuffer[j];
      }
      tempReal += lastValue;
      for (j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1) {
        tempReal += circBuffer[j];
      }
      periodTotal = tempReal;
      periodPeak = Math.abs(tempReal);
      theAverage = tempReal / periodReal;
    } else {
      theAverage = periodTotal / periodReal;
    }
    prevValue = lastValue;
    /* Do the summation of the ABS(TypePrice-average)
     * for the whole period, then its mean.
     */
    tempReal2 = 0;
    for (j = 0; j < circBuffer_Idx; j += 1) {
      tempReal2 += Math.abs(circBuffer[j] - theAverage);
    }
    tempReal2 += Math.abs(lastValue - theAverage);
    for (j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1) {
      tempReal2 += Math.abs(circBuffer[j] - theAverage);
    }
    tempReal2 /= periodReal;
    /* And finally, the CCI... */
    tempReal = lastValue - theAverage;
    /* The third test is the divisor itself, and it is not implied by the
     * second: the deviation's band is RELATIVE and the product's underflow is
     * ABSOLUTE, so below ~1.6e-308 the band admits a deviation whose scaled
     * copy is exactly 0.0 (issue #395). An exact test, not a band -- the
     * flatness question is already answered above, and this one is only
     * asking whether the value the division uses exists.
     *
     * The first two tests are relative to the window's own price level (#253).
     * They ask "is this window flat?", and flatness is a property of the
     * prices relative to each other -- but a deviation carries the quote
     * unit, so the fixed TA_IS_ZERO band these used to be answered "flat" for
     * every window of an instrument quoted below it and zeroed the whole
     * output. The band is still wide enough (~90 ulp of the average) to
     * absorb the sub-epsilon residue an identical-price window leaves in the
     * average, which is what it was widened for in the first place (#7).
     * That residue grows with the period and the band does not, so a window
     * of bars within the band of each other is answered by the scan below.
     */
    tempReal3 = Math.abs(theAverage);
    /* Test this bar's own deviation first: on a flat window it settles the
     * output without waiting on the mean deviation.
     * The gate on the mean deviation must hold that of every window whose
     * bars are each within the band of the one before, or such a window
     * keeps its residue as its value. Keep it wider than the band: a window
     * inside the band but above the gate would divide instead of returning 0.
     */
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (tempReal3))) {
      k = 1;
      if (tempReal2 <= 2e-14 * periodReal * tempReal3) {
        k = 0;
        if (!(Math.abs(tempReal2) <= 0.00000000000001 * (tempReal3))) {
          for (m = 1; m < optInTimePeriod; m += 1) {
            k += +(m !== circBuffer_Idx + 1 && !(Math.abs(circBuffer[m] - circBuffer[m - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[m]))));
          }
          k += +(circBuffer_Idx + 1 !== optInTimePeriod && !(Math.abs(circBuffer[0] - circBuffer[optInTimePeriod - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[0]))));
        }
      }
      if (k !== 0 && 0.015 * tempReal2 !== 0.0) {
        outReal[((outIdx++ * outStride) | 0)] = tempReal / (0.015 * tempReal2);
      } else {
        outReal[((outIdx++ * outStride) | 0)] = 0.0;
      }
    } else {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    }
    /* Move forward the circular buffer indexes. */
    circBuffer_Idx++;
    if (circBuffer_Idx > maxIdx_circBuffer) {
      circBuffer_Idx = 0;
    }
    i += 1;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  /* Free the circular buffer if it was dynamically allocated. */
  const capCb_circBuffer = maxIdx_circBuffer + 1;
  if (capCb_circBuffer > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.periodTotal = periodTotal;
  sp.periodPeak = periodPeak;
  sp.prevValue = prevValue;
  sp.periodReal = periodReal;
  sp.flatRun = flatRun;
  sp.circBuffer_Idx = circBuffer_Idx;
  sp.maxIdx_circBuffer = maxIdx_circBuffer;
  sp.cb_circBuffer = circBuffer;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function cciOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): CciStream {
  const sp = CciStream.of(core);
  const retCode = cciOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CCI openAndFill', inHigh.length, startIdx, cciLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && cciLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('CCI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('CCI openAndFill', retCode);
}

/** @internal */
export function cciOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): CciStream {
  const sp = CciStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = cciOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CCI open', inHigh.length, startIdx, cciLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && cciLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('CCI open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('CCI open', retCode);
}

/** @internal */
export function cciOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): CciStream {
  optInTimePeriod = requireInt32('CCI open', 'timePeriod', optInTimePeriod);
  requireArgument('CCI open', 'prices.high', inHigh);
  requireHistory('CCI open', 'prices.high', inHigh.length);
  requireArgument('CCI open', 'prices.low', inLow);
  requireArgument('CCI open', 'prices.close', inClose);
  requireHistoryLength('CCI open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('CCI open', 'prices.close', inClose.length, inHigh.length);
  return cciOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function cciOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): CciStream {
  optInTimePeriod = requireInt32('CCI openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('CCI openAndFill', 'prices.high', inHigh);
  requireHistory('CCI openAndFill', 'prices.high', inHigh.length);
  requireArgument('CCI openAndFill', 'prices.low', inLow);
  requireArgument('CCI openAndFill', 'prices.close', inClose);
  const guardLookback = cciLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CCI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('CCI openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('CCI openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('CCI openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('CCI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CCI openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CCI openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CCI openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('CCI openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('CCI openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('CCI openAndFill', 'outReal', 'prices.close');
  }
  return cciOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live CCI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link cci} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CciOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cciLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { cciOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = cciOpen({ high, low, close }, { timePeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function cciOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CciOptions): CciStream {
  requireArgument('CCI open', 'prices', prices);
  const o = cciOptionsOf('CCI open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CCI open', o.core);
  return cciOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, core);
}

/**
 * {@link cciOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link cci}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link CciOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link cci} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cciLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { cciOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = cciOpenAndFill({ high, low, close }, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function cciOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CciOptions): CciResult & { stream: CciStream } {
  requireArgument('CCI openAndFill', 'prices', prices);
  const o = cciOptionsOf('CCI openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CCI openAndFill', o.core);
  const capacity = fillCapacity(cciLookbackPositional(optInTimePeriod, core), prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = cciOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
