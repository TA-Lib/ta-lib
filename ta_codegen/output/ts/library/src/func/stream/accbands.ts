// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { smaLookbackPositional } from '../shared/sma.ts';
import { PARAM_RANGES, accbandsLookbackPositional, accbandsOptionsOf } from '../shared/accbands.ts';
import type { AccbandsOptions, AccbandsResult } from '../shared/accbands.ts';
import type { accbands } from '../batch/accbands.ts';

/**** Streaming API *****/

/* Using accbands_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

/**
 * A live ACCBANDS stream: one value per closed bar, bit-identical to
 * {@link accbands} over the same series. Open it with {@link accbandsOpen} or
 * {@link accbandsOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/accbands](https://ta-lib.org/functions/accbands).
 */
export class AccbandsStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  periodTotalUpper: number = 0;
  /** @internal */
  periodTotalMiddle: number = 0;
  /** @internal */
  periodTotalLower: number = 0;
  /** @internal */
  trailingUpper: number = 0;
  /** @internal */
  trailingMiddle: number = 0;
  /** @internal */
  trailingLower: number = 0;
  /** @internal */
  lookbackTotal: number = 0;
  /** @internal */
  resumIntervalMask: number = 0;
  /** @internal */
  advancedCount: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inHigh: Float64Array = new Float64Array(1);
  /** @internal */
  ring_trailingIdx_inLow: Float64Array = new Float64Array(1);
  /** @internal */
  ring_trailingIdx_inClose: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outRealUpperBand: number = 0;
  /** @internal */
  cur_outRealMiddleBand: number = 0;
  /** @internal */
  cur_outRealLowerBand: number = 0;
  // The first outRangeCount `update` cannot take its fast path at: the step
  // to it lands on a re-sum, or it is the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): AccbandsStream {
    return new AccbandsStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link accbands} reports them over the same bars. Each accepted `update` and
   * each `advance` adds one to `count`.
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
      throw streamFailure('ACCBANDS advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
    this.advancedCount++;
    if (this.outRangeBegIdx + this.nextEvent <= Core.INDEX_MAX) {
      this.nextEvent++;
    }
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link AccbandsOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: AccbandsOut): AccbandsOut {
    if (this.outRangeCount >= this.nextEvent) {
      return accbandsUpdateEvent(this, high, low, close, out);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ACCBANDS update', 'AccbandsOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('ACCBANDS update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    accbandsStepImpl(this, high, low, close);
    this.outRangeCount++;
    if (out === undefined) {
      out = new AccbandsOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link AccbandsOut}
   *   when omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: AccbandsOut): AccbandsOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ACCBANDS peek', 'AccbandsOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('ACCBANDS peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let tempUpper = 0;
    let tempLower = 0;
    let tempReal = 0;
    let flatTotal = 0;
    let sumUpper = 0;
    let sumMiddle = 0;
    let sumLower = 0;
    let cur_outRealLowerBand = 0;
    let cur_outRealMiddleBand = 0;
    let cur_outRealUpperBand = 0;
    let periodTotalLower = sp.periodTotalLower;
    let periodTotalMiddle = sp.periodTotalMiddle;
    let periodTotalUpper = sp.periodTotalUpper;
    let trailingLower = sp.trailingLower;
    let trailingMiddle = sp.trailingMiddle;
    let trailingUpper = sp.trailingUpper;
    tempReal = inHigh + inLow;
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh) + Math.abs(inLow)))) {
      tempReal = 4 * (inHigh - inLow) / tempReal;
      tempUpper = inHigh * (1 + tempReal);
      tempLower = inLow * (1 - tempReal);
    } else {
      tempUpper = inHigh;
      tempLower = inLow;
    }
    sumUpper = periodTotalUpper + (tempUpper - trailingUpper);
    sumMiddle = periodTotalMiddle + (inClose - trailingMiddle);
    sumLower = periodTotalLower + (tempLower - trailingLower);
    tempReal = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] + sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx]) + Math.abs(sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx])))) {
    } else {
    }
    cur_outRealUpperBand = sumUpper / sp.optInTimePeriod;
    cur_outRealMiddleBand = sumMiddle / sp.optInTimePeriod;
    cur_outRealLowerBand = sumLower / sp.optInTimePeriod;
    if (tempUpper <= tempLower) {
      flatTotal = tempUpper * sp.optInTimePeriod;
      if (Math.abs(sumUpper - flatTotal) + Math.abs(sumMiddle - flatTotal) + Math.abs(sumLower - flatTotal) <= 4e-12 * Math.abs(flatTotal)) {
        cur_outRealUpperBand = tempUpper;
        cur_outRealMiddleBand = tempUpper;
        cur_outRealLowerBand = tempUpper;
      }
    }
    if (out === undefined) {
      out = new AccbandsOut();
    }
    out.outUpperBand = cur_outRealUpperBand;
    out.outMiddleBand = cur_outRealMiddleBand;
    out.outLowerBand = cur_outRealLowerBand;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link AccbandsOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: AccbandsOut): AccbandsOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ACCBANDS value', 'AccbandsOut');
    }
    if (out === undefined) {
      out = new AccbandsOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): AccbandsStream {
    const c = new AccbandsStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.periodTotalUpper = this.periodTotalUpper;
    c.periodTotalMiddle = this.periodTotalMiddle;
    c.periodTotalLower = this.periodTotalLower;
    c.trailingUpper = this.trailingUpper;
    c.trailingMiddle = this.trailingMiddle;
    c.trailingLower = this.trailingLower;
    c.lookbackTotal = this.lookbackTotal;
    c.resumIntervalMask = this.resumIntervalMask;
    c.advancedCount = this.advancedCount;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_inHigh = this.ring_trailingIdx_inHigh.slice();
    c.ring_trailingIdx_inLow = this.ring_trailingIdx_inLow.slice();
    c.ring_trailingIdx_inClose = this.ring_trailingIdx_inClose.slice();
    c.cur_outRealUpperBand = this.cur_outRealUpperBand;
    c.cur_outRealMiddleBand = this.cur_outRealMiddleBand;
    c.cur_outRealLowerBand = this.cur_outRealLowerBand;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one ACCBANDS bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class AccbandsOut {
  /** SMA of the range-scaled high band. */
  outUpperBand: number = NaN;
  /** SMA of the close. */
  outMiddleBand: number = NaN;
  /** SMA of the range-scaled low band. */
  outLowerBand: number = NaN;
}

function accbandsRunEvents(sp: AccbandsStream): void {
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (((sp.outRangeCount - sp.advancedCount) & sp.resumIntervalMask) === 0) {
    sp.periodTotalUpper = accbandsRefresh(sp);
    sp.periodTotalMiddle = accbandsRefresh2(sp);
    sp.periodTotalLower = accbandsRefresh3(sp);
  }
  const next = sp.outRangeCount + ((sp.advancedCount - sp.outRangeCount - 1) & sp.resumIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  sp.nextEvent = nextEvent;
}

function accbandsUpdateEvent(sp: AccbandsStream, high: number, low: number, close: number, out?: AccbandsOut): AccbandsOut {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('ACCBANDS update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('ACCBANDS update', 'AccbandsOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('ACCBANDS update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  accbandsStepImpl(sp, high, low, close);
  sp.outRangeCount++;
  accbandsRunEvents(sp);
  if (out === undefined) {
    out = new AccbandsOut();
  }
  out.outUpperBand = sp.cur_outRealUpperBand;
  out.outMiddleBand = sp.cur_outRealMiddleBand;
  out.outLowerBand = sp.cur_outRealLowerBand;
  return out;
}

function accbandsRefresh(sp: AccbandsStream): number {
  let tempUpper = 0;
  let tempLower = 0;
  let tempReal = 0;
  let u0 = 0;
  let u1 = 0;
  let u2 = 0;
  let u3 = 0;
  let m0 = 0;
  let m1 = 0;
  let m2 = 0;
  let m3 = 0;
  let l0 = 0;
  let l1 = 0;
  let l2 = 0;
  let l3 = 0;
  let j = 0;
  u0 = 0.0;
  u1 = 0.0;
  u2 = 0.0;
  u3 = sp.trailingUpper;
  m0 = 0.0;
  m1 = 0.0;
  m2 = 0.0;
  m3 = sp.trailingMiddle;
  l0 = 0.0;
  l1 = 0.0;
  l2 = 0.0;
  l3 = sp.trailingLower;
  for (j = sp.lookbackTotal; j >= 1; j -= 1) {
    tempReal = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] + sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) + Math.abs(sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j])))) {
      tempReal = 4 * (sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] - sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) / tempReal;
      tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 + tempReal);
      tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 - tempReal);
    } else {
      tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
      tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    }
    tempReal = u0 + tempUpper;
    u0 = u1;
    u1 = u2;
    u2 = u3;
    u3 = tempReal;
    tempReal = m0 + sp.ring_trailingIdx_inClose[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    m0 = m1;
    m1 = m2;
    m2 = m3;
    m3 = tempReal;
    tempReal = l0 + tempLower;
    l0 = l1;
    l1 = l2;
    l2 = l3;
    l3 = tempReal;
  }
  return u0 + u1 + (u2 + u3);
}

function accbandsRefresh2(sp: AccbandsStream): number {
  let tempUpper = 0;
  let tempLower = 0;
  let tempReal = 0;
  let u0 = 0;
  let u1 = 0;
  let u2 = 0;
  let u3 = 0;
  let m0 = 0;
  let m1 = 0;
  let m2 = 0;
  let m3 = 0;
  let l0 = 0;
  let l1 = 0;
  let l2 = 0;
  let l3 = 0;
  let j = 0;
  u0 = 0.0;
  u1 = 0.0;
  u2 = 0.0;
  u3 = sp.trailingUpper;
  m0 = 0.0;
  m1 = 0.0;
  m2 = 0.0;
  m3 = sp.trailingMiddle;
  l0 = 0.0;
  l1 = 0.0;
  l2 = 0.0;
  l3 = sp.trailingLower;
  for (j = sp.lookbackTotal; j >= 1; j -= 1) {
    tempReal = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] + sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) + Math.abs(sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j])))) {
      tempReal = 4 * (sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] - sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) / tempReal;
      tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 + tempReal);
      tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 - tempReal);
    } else {
      tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
      tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    }
    tempReal = u0 + tempUpper;
    u0 = u1;
    u1 = u2;
    u2 = u3;
    u3 = tempReal;
    tempReal = m0 + sp.ring_trailingIdx_inClose[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    m0 = m1;
    m1 = m2;
    m2 = m3;
    m3 = tempReal;
    tempReal = l0 + tempLower;
    l0 = l1;
    l1 = l2;
    l2 = l3;
    l3 = tempReal;
  }
  return m0 + m1 + (m2 + m3);
}

function accbandsRefresh3(sp: AccbandsStream): number {
  let tempUpper = 0;
  let tempLower = 0;
  let tempReal = 0;
  let u0 = 0;
  let u1 = 0;
  let u2 = 0;
  let u3 = 0;
  let m0 = 0;
  let m1 = 0;
  let m2 = 0;
  let m3 = 0;
  let l0 = 0;
  let l1 = 0;
  let l2 = 0;
  let l3 = 0;
  let j = 0;
  u0 = 0.0;
  u1 = 0.0;
  u2 = 0.0;
  u3 = sp.trailingUpper;
  m0 = 0.0;
  m1 = 0.0;
  m2 = 0.0;
  m3 = sp.trailingMiddle;
  l0 = 0.0;
  l1 = 0.0;
  l2 = 0.0;
  l3 = sp.trailingLower;
  for (j = sp.lookbackTotal; j >= 1; j -= 1) {
    tempReal = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] + sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) + Math.abs(sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j])))) {
      tempReal = 4 * (sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] - sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j]) / tempReal;
      tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 + tempReal);
      tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j] * (1 - tempReal);
    } else {
      tempUpper = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
      tempLower = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    }
    tempReal = u0 + tempUpper;
    u0 = u1;
    u1 = u2;
    u2 = u3;
    u3 = tempReal;
    tempReal = m0 + sp.ring_trailingIdx_inClose[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    m0 = m1;
    m1 = m2;
    m2 = m3;
    m3 = tempReal;
    tempReal = l0 + tempLower;
    l0 = l1;
    l1 = l2;
    l2 = l3;
    l3 = tempReal;
  }
  return l0 + l1 + (l2 + l3);
}

function accbandsStepImpl(sp: AccbandsStream, inHigh: number, inLow: number, inClose: number): void {
  let tempUpper = 0;
  let tempLower = 0;
  let tempReal = 0;
  let flatTotal = 0;
  let sumUpper = 0;
  let sumMiddle = 0;
  let sumLower = 0;
  let ringPosL_trailingIdx = 0;
  let ringCapL_trailingIdx = 0;
  tempReal = inHigh + inLow;
  if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh) + Math.abs(inLow)))) {
    tempReal = 4 * (inHigh - inLow) / tempReal;
    tempUpper = inHigh * (1 + tempReal);
    tempLower = inLow * (1 - tempReal);
  } else {
    tempUpper = inHigh;
    tempLower = inLow;
  }
  sumUpper = sp.periodTotalUpper + (tempUpper - sp.trailingUpper);
  sumMiddle = sp.periodTotalMiddle + (inClose - sp.trailingMiddle);
  sumLower = sp.periodTotalLower + (tempLower - sp.trailingLower);
  sp.periodTotalUpper = sumUpper;
  sp.periodTotalMiddle = sumMiddle;
  sp.periodTotalLower = sumLower;
  tempReal = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] + sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
  if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx]) + Math.abs(sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx])))) {
    tempReal = 4 * (sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] - sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx]) / tempReal;
    sp.trailingUpper = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx] * (1 + tempReal);
    sp.trailingLower = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx] * (1 - tempReal);
  } else {
    sp.trailingUpper = sp.ring_trailingIdx_inHigh[sp.ringPos_trailingIdx];
    sp.trailingLower = sp.ring_trailingIdx_inLow[sp.ringPos_trailingIdx];
  }
  sp.trailingMiddle = sp.ring_trailingIdx_inClose[sp.ringPos_trailingIdx];
  sp.cur_outRealUpperBand = sumUpper / sp.optInTimePeriod;
  sp.cur_outRealMiddleBand = sumMiddle / sp.optInTimePeriod;
  sp.cur_outRealLowerBand = sumLower / sp.optInTimePeriod;
  if (tempUpper <= tempLower) {
    flatTotal = tempUpper * sp.optInTimePeriod;
    if (Math.abs(sumUpper - flatTotal) + Math.abs(sumMiddle - flatTotal) + Math.abs(sumLower - flatTotal) <= 4e-12 * Math.abs(flatTotal)) {
      sp.cur_outRealUpperBand = tempUpper;
      sp.cur_outRealMiddleBand = tempUpper;
      sp.cur_outRealLowerBand = tempUpper;
    }
  }
  ringCapL_trailingIdx = sp.ringCap_trailingIdx;
  ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  sp.ring_trailingIdx_inHigh[ringPosL_trailingIdx] = inHigh;
  sp.ring_trailingIdx_inLow[ringPosL_trailingIdx] = inLow;
  sp.ring_trailingIdx_inClose[ringPosL_trailingIdx] = inClose;
  ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
  ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
  sp.ringPos_trailingIdx = ringPosL_trailingIdx;
}

function accbandsOpenImpl(
  sp: AccbandsStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let periodTotalUpper = 0;
  let periodTotalMiddle = 0;
  let periodTotalLower = 0;
  let tempUpper = 0;
  let tempLower = 0;
  let trailingUpper = 0;
  let trailingMiddle = 0;
  let trailingLower = 0;
  let tempReal = 0;
  let flatTotal = 0;
  let sumUpper = 0;
  let sumMiddle = 0;
  let sumLower = 0;
  let u0 = 0;
  let u1 = 0;
  let u2 = 0;
  let u3 = 0;
  let m0 = 0;
  let m1 = 0;
  let m2 = 0;
  let m3 = 0;
  let l0 = 0;
  let l1 = 0;
  let l2 = 0;
  let l3 = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let resumInterval = 0;
  let barsUntilResum = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = smaLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  periodTotalUpper = 0.0;
  periodTotalMiddle = 0.0;
  periodTotalLower = 0.0;
  trailingIdx = startIdx - lookbackTotal;
  tempUpper = 0.0;
  tempLower = 0.0;
  i = trailingIdx;
  while (i <= startIdx) {
    tempReal = inHigh[i] + inLow[i];
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[i]) + Math.abs(inLow[i])))) {
      tempReal = 4 * (inHigh[i] - inLow[i]) / tempReal;
      tempUpper = inHigh[i] * (1 + tempReal);
      tempLower = inLow[i] * (1 - tempReal);
    } else {
      tempUpper = inHigh[i];
      tempLower = inLow[i];
    }
    periodTotalUpper += tempUpper;
    periodTotalLower += tempLower;
    periodTotalMiddle += inClose[i];
    i = i + 1;
  }
  outIdx = 0;
  outRealUpperBand[((outIdx * outStride) | 0)] = periodTotalUpper / optInTimePeriod;
  outRealMiddleBand[((outIdx * outStride) | 0)] = periodTotalMiddle / optInTimePeriod;
  outRealLowerBand[((outIdx * outStride) | 0)] = periodTotalLower / optInTimePeriod;
  if (tempUpper <= tempLower) {
    flatTotal = tempUpper * optInTimePeriod;
    if (Math.abs(periodTotalUpper - flatTotal) + Math.abs(periodTotalMiddle - flatTotal) + Math.abs(periodTotalLower - flatTotal) <= 4e-12 * Math.abs(flatTotal)) {
      outRealUpperBand[((outIdx * outStride) | 0)] = tempUpper;
      outRealMiddleBand[((outIdx * outStride) | 0)] = tempUpper;
      outRealLowerBand[((outIdx * outStride) | 0)] = tempUpper;
    }
  }
  outIdx += 1;
  tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
  if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[trailingIdx]) + Math.abs(inLow[trailingIdx])))) {
    tempReal = 4 * (inHigh[trailingIdx] - inLow[trailingIdx]) / tempReal;
    trailingUpper = inHigh[trailingIdx] * (1 + tempReal);
    trailingLower = inLow[trailingIdx] * (1 - tempReal);
  } else {
    trailingUpper = inHigh[trailingIdx];
    trailingLower = inLow[trailingIdx];
  }
  trailingMiddle = inClose[trailingIdx];
  trailingIdx = trailingIdx + 1;
  resumInterval = 4096;
  while (resumInterval < ((32 * optInTimePeriod) | 0)) {
    resumInterval <<= 1;
  }
  barsUntilResum = resumInterval;
  while (i <= endIdx) {
    barsUntilResum -= 1;
    if (barsUntilResum <= 0) {
      barsUntilResum = resumInterval;
      u0 = 0.0;
      u1 = 0.0;
      u2 = 0.0;
      u3 = trailingUpper;
      m0 = 0.0;
      m1 = 0.0;
      m2 = 0.0;
      m3 = trailingMiddle;
      l0 = 0.0;
      l1 = 0.0;
      l2 = 0.0;
      l3 = trailingLower;
      for (j = i - lookbackTotal; j < i; j += 1) {
        tempReal = inHigh[j] + inLow[j];
        if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[j]) + Math.abs(inLow[j])))) {
          tempReal = 4 * (inHigh[j] - inLow[j]) / tempReal;
          tempUpper = inHigh[j] * (1 + tempReal);
          tempLower = inLow[j] * (1 - tempReal);
        } else {
          tempUpper = inHigh[j];
          tempLower = inLow[j];
        }
        tempReal = u0 + tempUpper;
        u0 = u1;
        u1 = u2;
        u2 = u3;
        u3 = tempReal;
        tempReal = m0 + inClose[j];
        m0 = m1;
        m1 = m2;
        m2 = m3;
        m3 = tempReal;
        tempReal = l0 + tempLower;
        l0 = l1;
        l1 = l2;
        l2 = l3;
        l3 = tempReal;
      }
      periodTotalUpper = u0 + u1 + (u2 + u3);
      periodTotalMiddle = m0 + m1 + (m2 + m3);
      periodTotalLower = l0 + l1 + (l2 + l3);
    }
    tempReal = inHigh[i] + inLow[i];
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[i]) + Math.abs(inLow[i])))) {
      tempReal = 4 * (inHigh[i] - inLow[i]) / tempReal;
      tempUpper = inHigh[i] * (1 + tempReal);
      tempLower = inLow[i] * (1 - tempReal);
    } else {
      tempUpper = inHigh[i];
      tempLower = inLow[i];
    }
    sumUpper = periodTotalUpper + (tempUpper - trailingUpper);
    sumMiddle = periodTotalMiddle + (inClose[i] - trailingMiddle);
    sumLower = periodTotalLower + (tempLower - trailingLower);
    periodTotalUpper = sumUpper;
    periodTotalMiddle = sumMiddle;
    periodTotalLower = sumLower;
    i = i + 1;
    tempReal = inHigh[trailingIdx] + inLow[trailingIdx];
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (Math.abs(inHigh[trailingIdx]) + Math.abs(inLow[trailingIdx])))) {
      tempReal = 4 * (inHigh[trailingIdx] - inLow[trailingIdx]) / tempReal;
      trailingUpper = inHigh[trailingIdx] * (1 + tempReal);
      trailingLower = inLow[trailingIdx] * (1 - tempReal);
    } else {
      trailingUpper = inHigh[trailingIdx];
      trailingLower = inLow[trailingIdx];
    }
    trailingMiddle = inClose[trailingIdx];
    trailingIdx = trailingIdx + 1;
    outRealUpperBand[((outIdx * outStride) | 0)] = sumUpper / optInTimePeriod;
    outRealMiddleBand[((outIdx * outStride) | 0)] = sumMiddle / optInTimePeriod;
    outRealLowerBand[((outIdx * outStride) | 0)] = sumLower / optInTimePeriod;
    if (tempUpper <= tempLower) {
      flatTotal = tempUpper * optInTimePeriod;
      if (Math.abs(sumUpper - flatTotal) + Math.abs(sumMiddle - flatTotal) + Math.abs(sumLower - flatTotal) <= 4e-12 * Math.abs(flatTotal)) {
        outRealUpperBand[((outIdx * outStride) | 0)] = tempUpper;
        outRealMiddleBand[((outIdx * outStride) | 0)] = tempUpper;
        outRealLowerBand[((outIdx * outStride) | 0)] = tempUpper;
      }
    }
    outIdx = outIdx + 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_trailingIdx = i - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen || cap_trailingIdx < lookbackTotal) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inHigh = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inHigh.set(inHigh.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  const capRing_trailingIdx_inLow = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inLow.set(inLow.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  const capRing_trailingIdx_inClose = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inClose.set(inClose.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.periodTotalUpper = periodTotalUpper;
  sp.periodTotalMiddle = periodTotalMiddle;
  sp.periodTotalLower = periodTotalLower;
  sp.trailingUpper = trailingUpper;
  sp.trailingMiddle = trailingMiddle;
  sp.trailingLower = trailingLower;
  sp.lookbackTotal = lookbackTotal;
  sp.resumIntervalMask = (resumInterval - 1) | 0;
  sp.advancedCount = 0;
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_inHigh = capRing_trailingIdx_inHigh;
  sp.ring_trailingIdx_inLow = capRing_trailingIdx_inLow;
  sp.ring_trailingIdx_inClose = capRing_trailingIdx_inClose;
  sp.cur_outRealUpperBand = outRealUpperBand[(outNBElement.value - 1) * outStride];
  sp.cur_outRealMiddleBand = outRealMiddleBand[(outNBElement.value - 1) * outStride];
  sp.cur_outRealLowerBand = outRealLowerBand[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function accbandsOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): AccbandsStream {
  const sp = AccbandsStream.of(core);
  const retCode = accbandsOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    accbandsRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ACCBANDS openAndFill', inHigh.length, startIdx, accbandsLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && accbandsLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ACCBANDS openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ACCBANDS openAndFill', retCode);
}

/** @internal */
export function accbandsOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): AccbandsStream {
  const sp = AccbandsStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outRealUpperBand = new Float64Array(1);
  const sink_outRealMiddleBand = new Float64Array(1);
  const sink_outRealLowerBand = new Float64Array(1);
  const retCode = accbandsOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    accbandsRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ACCBANDS open', inHigh.length, startIdx, accbandsLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && accbandsLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ACCBANDS open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ACCBANDS open', retCode);
}

/** @internal */
export function accbandsOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): AccbandsStream {
  optInTimePeriod = requireInt32('ACCBANDS open', 'timePeriod', optInTimePeriod);
  requireArgument('ACCBANDS open', 'prices.high', inHigh);
  requireHistory('ACCBANDS open', 'prices.high', inHigh.length);
  requireArgument('ACCBANDS open', 'prices.low', inLow);
  requireArgument('ACCBANDS open', 'prices.close', inClose);
  requireHistoryLength('ACCBANDS open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('ACCBANDS open', 'prices.close', inClose.length, inHigh.length);
  return accbandsOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function accbandsOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): AccbandsStream {
  optInTimePeriod = requireInt32('ACCBANDS openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ACCBANDS openAndFill', 'prices.high', inHigh);
  requireHistory('ACCBANDS openAndFill', 'prices.high', inHigh.length);
  requireArgument('ACCBANDS openAndFill', 'prices.low', inLow);
  requireArgument('ACCBANDS openAndFill', 'prices.close', inClose);
  const guardLookback = accbandsLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ACCBANDS openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ACCBANDS openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('ACCBANDS openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('ACCBANDS openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('ACCBANDS openAndFill', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  requireOutput('ACCBANDS openAndFill', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  requireOutput('ACCBANDS openAndFill', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outRealUpperBand.buffer === inHighF64.buffer && outRealUpperBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'prices.high');
  }
  if (outRealUpperBand.buffer === inLowF64.buffer && outRealUpperBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'prices.low');
  }
  if (outRealUpperBand.buffer === inCloseF64.buffer && outRealUpperBand.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'prices.close');
  }
  if (outRealMiddleBand.buffer === inHighF64.buffer && outRealMiddleBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outMiddleBand', 'prices.high');
  }
  if (outRealMiddleBand.buffer === inLowF64.buffer && outRealMiddleBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outMiddleBand', 'prices.low');
  }
  if (outRealMiddleBand.buffer === inCloseF64.buffer && outRealMiddleBand.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outMiddleBand', 'prices.close');
  }
  if (outRealLowerBand.buffer === inHighF64.buffer && outRealLowerBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outLowerBand', 'prices.high');
  }
  if (outRealLowerBand.buffer === inLowF64.buffer && outRealLowerBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outLowerBand', 'prices.low');
  }
  if (outRealLowerBand.buffer === inCloseF64.buffer && outRealLowerBand.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outLowerBand', 'prices.close');
  }
  if (outRealUpperBand.buffer === outRealMiddleBand.buffer && outRealUpperBand.byteOffset === outRealMiddleBand.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBand.buffer === outRealLowerBand.buffer && outRealUpperBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBand.buffer === outRealLowerBand.buffer && outRealMiddleBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('ACCBANDS openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inHighF64)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inLowF64)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inCloseF64)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inHighF64)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outMiddleBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inLowF64)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outMiddleBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inCloseF64)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outMiddleBand', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inHighF64)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outLowerBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inLowF64)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outLowerBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inCloseF64)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outLowerBand', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('ACCBANDS openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  return accbandsOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outRealUpperBand, outRealMiddleBand, outRealLowerBand);
}

/**
 * Opens a live ACCBANDS stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link accbands} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AccbandsOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `accbandsLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { accbandsOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = accbandsOpen({ high, low, close }, { timePeriod: 20 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function accbandsOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AccbandsOptions): AccbandsStream {
  requireArgument('ACCBANDS open', 'prices', prices);
  const o = accbandsOptionsOf('ACCBANDS open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ACCBANDS open', o.core);
  return accbandsOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, core);
}

/**
 * {@link accbandsOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link accbands}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AccbandsOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link accbands} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `accbandsLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { accbandsOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = accbandsOpenAndFill({ high, low, close }, { timePeriod: 20 });
 * // outUpperBand[k] is the value at bar begIdx + k
 * ```
 */
export function accbandsOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AccbandsOptions): AccbandsResult & { stream: AccbandsStream } {
  requireArgument('ACCBANDS openAndFill', 'prices', prices);
  const o = accbandsOptionsOf('ACCBANDS openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ACCBANDS openAndFill', o.core);
  const capacity = fillCapacity(accbandsLookbackPositional(optInTimePeriod, core), prices.high, prices.low, prices.close);
  const outRealUpperBand = o.outUpperBand === undefined ? new Float64Array(capacity) : o.outUpperBand;
  const outRealMiddleBand = o.outMiddleBand === undefined ? new Float64Array(capacity) : o.outMiddleBand;
  const outRealLowerBand = o.outLowerBand === undefined ? new Float64Array(capacity) : o.outLowerBand;
  const stream = accbandsOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, outRealUpperBand, outRealMiddleBand, outRealLowerBand, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outUpperBand: range.count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, range.count), outMiddleBand: range.count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, range.count), outLowerBand: range.count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, range.count) };
}
