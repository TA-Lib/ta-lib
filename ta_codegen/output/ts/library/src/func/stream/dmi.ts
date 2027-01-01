// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, dmiLookbackPositional, dmiOptionsOf } from '../shared/dmi.ts';
import type { DmiOptions, DmiResult } from '../shared/dmi.ts';
import type { dmi } from '../batch/dmi.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live DMI stream: one value per closed bar, bit-identical to {@link dmi} over
 * the same series. Open it with {@link dmiOpen} or {@link dmiOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/dmi](https://ta-lib.org/functions/dmi).
 */
export class DmiStream {
  /** @internal */
  prevHigh: number = 0;
  /** @internal */
  kept: number = 0;
  /** @internal */
  prevLow: number = 0;
  /** @internal */
  prevClose: number = 0;
  /** @internal */
  invADXPeriod: number = 0;
  /** @internal */
  prevMinusDM: number = 0;
  /** @internal */
  prevPlusDM: number = 0;
  /** @internal */
  prevTR: number = 0;
  /** @internal */
  prevADX: number = 0;
  /** @internal */
  cur_outPlusDI: number = 0;
  /** @internal */
  cur_outMinusDI: number = 0;
  /** @internal */
  cur_outADX: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): DmiStream {
    return new DmiStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link dmi} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('DMI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link DmiOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: DmiOut): DmiOut {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !isNumber(high) || !isNumber(low) || !isNumber(close)) {
      return dmiUpdateEvent(this, high, low, close, out);
    }
    dmiStepImpl(this, high, low, close);
    this.left = left - 1;
    if (out === undefined) {
      out = new DmiOut();
    }
    out.outPlusDi = this.cur_outPlusDI;
    out.outMinusDi = this.cur_outMinusDI;
    out.outAdx = this.cur_outADX;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link DmiOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: DmiOut): DmiOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('DMI peek', 'DmiOut');
    }
    const finite = Number.isFinite;
    if (!finite(high) || !finite(low) || !finite(close)) {
      throw nonFiniteBar('DMI peek', !finite(high) ? 'high' : !finite(low) ? 'low' : 'close');
    }
    const sp = this;
    let prevADX = sp.prevADX;
    const prevClose = sp.prevClose;
    const diffP = high - sp.prevHigh;
    const diffM = sp.prevLow - low;
    const kept = sp.kept;
    const prevMinusDM = sp.prevMinusDM * kept + (diffM > 0.0 ? (diffM - diffP > 0.0 ? diffM : 0.0) : 0.0);
    const prevPlusDM = sp.prevPlusDM * kept + (diffP > 0.0 ? (diffP - diffM > 0.0 ? diffP : 0.0) : 0.0);
    let range_0 = high - low;
    const abs = Math.abs;
    const tmp_0 = abs(high - prevClose);
    if (tmp_0 > range_0) {
      range_0 = tmp_0;
    }
    const tmp_0_2 = abs(low - prevClose);
    if (tmp_0_2 > range_0) {
      range_0 = tmp_0_2;
    }
    const prevTR = sp.prevTR * kept + range_0;
    let tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = 100.0 * (abs(prevMinusDM - prevPlusDM) / tempReal);
      prevADX = prevADX - (prevADX - tempReal) * sp.invADXPeriod;
    }
    let plusDI = 0.0;
    let minusDI = 0.0;
    if (prevTR >= 2.2250738585072014e-308) {
      plusDI = 100.0 * (prevPlusDM / prevTR);
      minusDI = 100.0 * (prevMinusDM / prevTR);
    }
    if (out === undefined) {
      out = new DmiOut();
    }
    out.outPlusDi = plusDI;
    out.outMinusDi = minusDI;
    out.outAdx = prevADX;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link DmiOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: DmiOut): DmiOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('DMI value', 'DmiOut');
    }
    if (out === undefined) {
      out = new DmiOut();
    }
    out.outPlusDi = this.cur_outPlusDI;
    out.outMinusDi = this.cur_outMinusDI;
    out.outAdx = this.cur_outADX;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): DmiStream {
    const c = new DmiStream();
    c.prevHigh = this.prevHigh;
    c.kept = this.kept;
    c.prevLow = this.prevLow;
    c.prevClose = this.prevClose;
    c.invADXPeriod = this.invADXPeriod;
    c.prevMinusDM = this.prevMinusDM;
    c.prevPlusDM = this.prevPlusDM;
    c.prevTR = this.prevTR;
    c.prevADX = this.prevADX;
    c.cur_outPlusDI = this.cur_outPlusDI;
    c.cur_outMinusDI = this.cur_outMinusDI;
    c.cur_outADX = this.cur_outADX;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one DMI bar, as `update`, `peek` and `value` return them. Passed
 * back to one of them, it is filled and returned again, so no result object is
 * created; it holds its values until the next call that writes it. A new one holds
 * `NaN`.
 */
export class DmiOut {
  /** +DI, the strength of upward movement (0-100) */
  outPlusDi: number = NaN;
  /** -DI, the strength of downward movement (0-100) */
  outMinusDi: number = NaN;
  /** ADX, the strength of the trend in either direction (0-100) */
  outAdx: number = NaN;
}

function dmiUpdateEvent(sp: DmiStream, high: number, low: number, close: number, out?: DmiOut): DmiOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('DMI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('DMI update', 'DmiOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('DMI update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  dmiStepImpl(sp, high, low, close);
  sp.left--;
  if (out === undefined) {
    out = new DmiOut();
  }
  out.outPlusDi = sp.cur_outPlusDI;
  out.outMinusDi = sp.cur_outMinusDI;
  out.outAdx = sp.cur_outADX;
  return out;
}

function dmiStepImpl(sp: DmiStream, inHigh: number, inLow: number, inClose: number): void {
  const diffP = inHigh - sp.prevHigh;
  sp.prevHigh = inHigh;
  const diffM = sp.prevLow - inLow;
  sp.prevLow = inLow;
  const minusDM1: number = diffM > diffP && diffM > 0.0 ? diffM : 0.0;
  const plusDM1: number = diffP > diffM && diffP > 0.0 ? diffP : 0.0;
  const kept = sp.kept;
  const prevMinusDM = sp.prevMinusDM * kept + minusDM1;
  sp.prevMinusDM = prevMinusDM;
  const prevPlusDM = sp.prevPlusDM * kept + plusDM1;
  sp.prevPlusDM = prevPlusDM;
  let range_1 = inHigh - inLow;
  const abs = Math.abs;
  const tmp_1 = abs(inHigh - sp.prevClose);
  if (tmp_1 > range_1) {
    range_1 = tmp_1;
  }
  const tmp_1_2 = abs(inLow - sp.prevClose);
  if (tmp_1_2 > range_1) {
    range_1 = tmp_1_2;
  }
  const prevTR = sp.prevTR * kept + range_1;
  sp.prevTR = prevTR;
  sp.prevClose = inClose;
  let tempReal = prevMinusDM + prevPlusDM;
  if (tempReal >= 2.2250738585072014e-308) {
    tempReal = 100.0 * (abs(prevMinusDM - prevPlusDM) / tempReal);
    const prevADX = sp.prevADX;
    sp.prevADX = prevADX - (prevADX - tempReal) * sp.invADXPeriod;
  }
  let plusDI = 0.0;
  let minusDI = 0.0;
  if (prevTR >= 2.2250738585072014e-308) {
    plusDI = 100.0 * (prevPlusDM / prevTR);
    minusDI = 100.0 * (prevMinusDM / prevTR);
  }
  sp.cur_outPlusDI = plusDI;
  sp.cur_outMinusDI = minusDI;
  sp.cur_outADX = sp.prevADX;
}

function dmiOpenImpl(
  sp: DmiStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInADXPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outPlusDI: Float64Array,
  outMinusDI: Float64Array,
  outADX: Float64Array,
  outStride: number,
): RetCode {
  let today = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let prevHigh = 0;
  let kept = 0;
  let prevLow = 0;
  let prevClose = 0;
  let invADXPeriod = 0;
  let prevMinusDM = 0;
  let prevPlusDM = 0;
  let prevTR = 0;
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
  let plusDI = 0;
  let minusDI = 0;
  let heldMinusDM = 0;
  let heldPlusDM = 0;
  let heldTR = 0;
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
  if (optInADXPeriod === Core.INTEGER_DEFAULT) {
    optInADXPeriod = 14;
  } else if (optInADXPeriod < 2 || optInADXPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Every operation is the one ADX, PLUS_DI and MINUS_DI do, in their order: with
   * equal periods and sums started on the same bar, each output has their bits.
   */
  lookbackTotal = dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core);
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
  outBegIdx.value = startIdx;
  prevMinusDM = 0.0;
  prevPlusDM = 0.0;
  prevTR = 0.0;
  invADXPeriod = 1.0 / optInADXPeriod;
  kept = (optInTimePeriod - 1) / optInTimePeriod;
  today = startIdx - lookbackTotal;
  prevHigh = inHigh[today];
  prevLow = inLow[today];
  prevClose = inClose[today];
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
    let _true_range_2 = 0;
    let range_2 = prevHigh - prevLow;
    let tmp_2 = Math.abs(prevHigh - prevClose);
    if (tmp_2 > range_2) {
      range_2 = tmp_2;
    }
    tmp_2 = Math.abs(prevLow - prevClose);
    if (tmp_2 > range_2) {
      range_2 = tmp_2;
    }
    _true_range_2 = range_2;
    tempReal = _true_range_2;
    prevTR += tempReal;
    prevClose = inClose[today];
  }
  /* Add up the DX of the first ADX. */
  sumDX = 0.0;
  i = optInADXPeriod;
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
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * kept;
    prevPlusDM = heldPlusDM + plusDM1;
    let _true_range_3 = 0;
    let range_3 = prevHigh - prevLow;
    let tmp_3 = Math.abs(prevHigh - prevClose);
    if (tmp_3 > range_3) {
      range_3 = tmp_3;
    }
    tmp_3 = Math.abs(prevLow - prevClose);
    if (tmp_3 > range_3) {
      range_3 = tmp_3;
    }
    _true_range_3 = range_3;
    tempReal = _true_range_3;
    heldTR = prevTR * kept;
    prevTR = heldTR + tempReal;
    prevClose = inClose[today];
    /* The true range cancels in the DX. The DM total carries the quote unit, so it
     * is tested against the smallest normal double: a fixed band would zero an
     * instrument quoted below it, and under that double the ratio is rounding noise.
     */
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      sumDX += (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
    }
  }
  /* Calculate the first ADX */
  prevADX = (sumDX / optInADXPeriod);
  /* Skip the unstable period */
  i = lookbackTotal - (optInTimePeriod + optInADXPeriod - 1);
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
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * kept;
    prevPlusDM = heldPlusDM + plusDM1;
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
    heldTR = prevTR * kept;
    prevTR = heldTR + tempReal;
    prevClose = inClose[today];
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
      prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
    }
  }
  /* The true-range sum and the DM total go under the smallest normal double on
   * different bars of a flat run: the DI lines answer 0 there, ADX holds.
   */
  plusDI = 0.0;
  minusDI = 0.0;
  if (prevTR >= 2.2250738585072014e-308) {
    plusDI = (100.0 * (prevPlusDM / prevTR));
    minusDI = (100.0 * (prevMinusDM / prevTR));
  }
  outPlusDI[((0 * outStride) | 0)] = plusDI;
  outMinusDI[((0 * outStride) | 0)] = minusDI;
  outADX[((0 * outStride) | 0)] = prevADX;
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
    minusSel = (diffM - diffP > 0.0) ? diffM : 0.0;
    plusSel = (diffP - diffM > 0.0) ? diffP : 0.0;
    minusDM1 = (diffM > 0.0) ? minusSel : 0.0;
    plusDM1 = (diffP > 0.0) ? plusSel : 0.0;
    heldMinusDM = prevMinusDM * kept;
    prevMinusDM = heldMinusDM + minusDM1;
    heldPlusDM = prevPlusDM * kept;
    prevPlusDM = heldPlusDM + plusDM1;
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
    heldTR = prevTR * kept;
    prevTR = heldTR + tempReal;
    prevClose = inClose[today];
    tempReal = prevMinusDM + prevPlusDM;
    if (tempReal >= 2.2250738585072014e-308) {
      tempReal = (100.0 * (Math.abs(prevMinusDM - prevPlusDM) / tempReal));
      prevADX = (prevADX - (prevADX - tempReal) * invADXPeriod);
    }
    plusDI = 0.0;
    minusDI = 0.0;
    if (prevTR >= 2.2250738585072014e-308) {
      plusDI = (100.0 * (prevPlusDM / prevTR));
      minusDI = (100.0 * (prevMinusDM / prevTR));
    }
    outPlusDI[((outIdx * outStride) | 0)] = plusDI;
    outMinusDI[((outIdx * outStride) | 0)] = minusDI;
    outADX[((outIdx * outStride) | 0)] = prevADX;
    outIdx += 1;
  }
  outNBElement.value = outIdx;
  sp.prevHigh = prevHigh;
  sp.kept = kept;
  sp.prevLow = prevLow;
  sp.prevClose = prevClose;
  sp.invADXPeriod = invADXPeriod;
  sp.prevMinusDM = prevMinusDM;
  sp.prevPlusDM = prevPlusDM;
  sp.prevTR = prevTR;
  sp.prevADX = prevADX;
  sp.cur_outPlusDI = outPlusDI[(outNBElement.value - 1) * outStride];
  sp.cur_outMinusDI = outMinusDI[(outNBElement.value - 1) * outStride];
  sp.cur_outADX = outADX[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function dmiOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInADXPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outPlusDI: Float64Array,
  outMinusDI: Float64Array,
  outADX: Float64Array,
): DmiStream {
  const sp = DmiStream.of();
  const retCode = dmiOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInADXPeriod, outBegIdx, outNBElement, outPlusDI, outMinusDI, outADX, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DMI openAndFill', inHigh.length, startIdx, dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core) < 0) {
    throw rejectedParams('DMI openAndFill', PARAM_RANGES, optInTimePeriod, optInADXPeriod);
  }
  throw streamFailure('DMI openAndFill', retCode);
}

/** @internal */
export function dmiOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInADXPeriod: number,
): DmiStream {
  const sp = DmiStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outPlusDI = new Float64Array(1);
  const sink_outMinusDI = new Float64Array(1);
  const sink_outADX = new Float64Array(1);
  const retCode = dmiOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInADXPeriod, outBegIdx, outNBElement, sink_outPlusDI, sink_outMinusDI, sink_outADX, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DMI open', inHigh.length, startIdx, dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core) < 0) {
    throw rejectedParams('DMI open', PARAM_RANGES, optInTimePeriod, optInADXPeriod);
  }
  throw streamFailure('DMI open', retCode);
}

/** @internal */
export function dmiOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInADXPeriod: number,
  core: Core = Core.DEFAULT,
): DmiStream {
  optInTimePeriod = requireInt32('DMI open', 'timePeriod', optInTimePeriod);
  optInADXPeriod = requireInt32('DMI open', 'adxPeriod', optInADXPeriod);
  requireArgument('DMI open', 'prices.high', inHigh);
  requireHistory('DMI open', 'prices.high', inHigh.length);
  requireArgument('DMI open', 'prices.low', inLow);
  requireArgument('DMI open', 'prices.close', inClose);
  requireHistoryLength('DMI open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('DMI open', 'prices.close', inClose.length, inHigh.length);
  return dmiOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod, optInADXPeriod);
}

/** @internal */
export function dmiOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInADXPeriod: number,
  outPlusDI: Float64Array,
  outMinusDI: Float64Array,
  outADX: Float64Array,
  core: Core = Core.DEFAULT,
): DmiStream {
  optInTimePeriod = requireInt32('DMI openAndFill', 'timePeriod', optInTimePeriod);
  optInADXPeriod = requireInt32('DMI openAndFill', 'adxPeriod', optInADXPeriod);
  requireArgument('DMI openAndFill', 'prices.high', inHigh);
  requireHistory('DMI openAndFill', 'prices.high', inHigh.length);
  requireArgument('DMI openAndFill', 'prices.low', inLow);
  requireArgument('DMI openAndFill', 'prices.close', inClose);
  const guardLookback = dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DMI openAndFill', PARAM_RANGES, optInTimePeriod, optInADXPeriod);
  }
  const guardOutLen = openFillCount('DMI openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('DMI openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('DMI openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('DMI openAndFill', 'outPlusDi', outPlusDI, guardOutLen, Float64Array);
  requireOutput('DMI openAndFill', 'outMinusDi', outMinusDI, guardOutLen, Float64Array);
  requireOutput('DMI openAndFill', 'outAdx', outADX, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outPlusDI.buffer === inHighF64.buffer && outPlusDI.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'prices.high');
  }
  if (outPlusDI.buffer === inLowF64.buffer && outPlusDI.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'prices.low');
  }
  if (outPlusDI.buffer === inCloseF64.buffer && outPlusDI.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'prices.close');
  }
  if (outMinusDI.buffer === inHighF64.buffer && outMinusDI.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outMinusDi', 'prices.high');
  }
  if (outMinusDI.buffer === inLowF64.buffer && outMinusDI.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outMinusDi', 'prices.low');
  }
  if (outMinusDI.buffer === inCloseF64.buffer && outMinusDI.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outMinusDi', 'prices.close');
  }
  if (outADX.buffer === inHighF64.buffer && outADX.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outAdx', 'prices.high');
  }
  if (outADX.buffer === inLowF64.buffer && outADX.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outAdx', 'prices.low');
  }
  if (outADX.buffer === inCloseF64.buffer && outADX.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outAdx', 'prices.close');
  }
  if (outPlusDI.buffer === outMinusDI.buffer && outPlusDI.byteOffset === outMinusDI.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'outMinusDi');
  }
  if (outPlusDI.buffer === outADX.buffer && outPlusDI.byteOffset === outADX.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'outAdx');
  }
  if (outMinusDI.buffer === outADX.buffer && outMinusDI.byteOffset === outADX.byteOffset) {
    throw sharedMemory('DMI openAndFill', 'outMinusDi', 'outAdx');
  }
  if (guardOutLen > 0 && overlaps(outPlusDI, inHighF64)) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outPlusDI, inLowF64)) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outPlusDI, inCloseF64)) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outMinusDI, inHighF64)) {
    throw sharedMemory('DMI openAndFill', 'outMinusDi', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outMinusDI, inLowF64)) {
    throw sharedMemory('DMI openAndFill', 'outMinusDi', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outMinusDI, inCloseF64)) {
    throw sharedMemory('DMI openAndFill', 'outMinusDi', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outADX, inHighF64)) {
    throw sharedMemory('DMI openAndFill', 'outAdx', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outADX, inLowF64)) {
    throw sharedMemory('DMI openAndFill', 'outAdx', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outADX, inCloseF64)) {
    throw sharedMemory('DMI openAndFill', 'outAdx', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outPlusDI, outMinusDI)) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'outMinusDi');
  }
  if (guardOutLen > 0 && overlaps(outPlusDI, outADX)) {
    throw sharedMemory('DMI openAndFill', 'outPlusDi', 'outAdx');
  }
  if (guardOutLen > 0 && overlaps(outMinusDI, outADX)) {
    throw sharedMemory('DMI openAndFill', 'outMinusDi', 'outAdx');
  }
  return dmiOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, optInADXPeriod, new MInteger(), new MInteger(), outPlusDI, outMinusDI, outADX);
}

/**
 * Opens a live DMI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link dmi} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DmiOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `dmiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { dmiOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = dmiOpen({ high, low, close }, { timePeriod: 14, adxPeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function dmiOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: DmiOptions): DmiStream {
  requireArgument('DMI open', 'prices', prices);
  const o = dmiOptionsOf('DMI open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInADXPeriod = orDefault(o.adxPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DMI open', o.core);
  return dmiOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, optInADXPeriod, core);
}

/**
 * {@link dmiOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link dmi}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link DmiOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link dmi} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `dmiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { dmiOpenAndFill } from 'ta-lib';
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
 *   outPlusDi,
 *   outMinusDi,
 *   outAdx,
 * } = dmiOpenAndFill({ high, low, close }, { timePeriod: 14, adxPeriod: 14 });
 * // outPlusDi[k] is the value at bar begIdx + k
 * ```
 */
export function dmiOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: DmiOptions): DmiResult & { stream: DmiStream } {
  requireArgument('DMI openAndFill', 'prices', prices);
  const o = dmiOptionsOf('DMI openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInADXPeriod = orDefault(o.adxPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DMI openAndFill', o.core);
  const capacity = fillCapacity(dmiLookbackPositional(optInTimePeriod, optInADXPeriod, core), prices.high, prices.low, prices.close);
  const outPlusDI = o.outPlusDi === undefined ? new Float64Array(capacity) : o.outPlusDi;
  const outMinusDI = o.outMinusDi === undefined ? new Float64Array(capacity) : o.outMinusDi;
  const outADX = o.outAdx === undefined ? new Float64Array(capacity) : o.outAdx;
  const stream = dmiOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, optInADXPeriod, outPlusDI, outMinusDI, outADX, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outPlusDi: range.count === outPlusDI.length ? outPlusDI : outPlusDI.subarray(0, range.count), outMinusDi: range.count === outMinusDI.length ? outMinusDI : outMinusDI.subarray(0, range.count), outAdx: range.count === outADX.length ? outADX : outADX.subarray(0, range.count) };
}
