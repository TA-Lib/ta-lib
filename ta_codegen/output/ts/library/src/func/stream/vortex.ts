// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, vortexLookbackPositional, vortexOptionsOf } from '../shared/vortex.ts';
import type { VortexOptions, VortexResult } from '../shared/vortex.ts';
import type { vortex } from '../batch/vortex.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live VORTEX stream: one value per closed bar, bit-identical to {@link vortex}
 * over the same series. Open it with {@link vortexOpen} or
 * {@link vortexOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vortex](https://ta-lib.org/functions/vortex).
 */
export class VortexStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  nullRun: number = 0;
  /** @internal */
  prevHigh: number = 0;
  /** @internal */
  prevLow: number = 0;
  /** @internal */
  prevClose: number = 0;
  /** @internal */
  sTR: number = 0;
  /** @internal */
  sVMM: number = 0;
  /** @internal */
  sVMP: number = 0;
  /** @internal */
  lag1_inHigh: number = 0;
  /** @internal */
  lag1_inLow: number = 0;
  /** @internal */
  lag1_inClose: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 2;
  /** @internal */
  ringLag_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inHigh: Float64Array = new Float64Array(2);
  /** @internal */
  ring_trailingIdx_inLow: Float64Array = new Float64Array(2);
  /** @internal */
  ring_trailingIdx_inClose: Float64Array = new Float64Array(2);
  /** @internal */
  cur_outPlusVI: number = 0;
  /** @internal */
  cur_outMinusVI: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): VortexStream {
    return new VortexStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link vortex} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('VORTEX advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param close - The bar's `close` value: Close price series.
   * @param out - Receives the outputs and is returned; a new {@link VortexOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: VortexOut): VortexOut {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !isNumber(high) || !isNumber(low) || !isNumber(close)) {
      return vortexUpdateEvent(this, high, low, close, out);
    }
    vortexStepImpl(this, high, low, close);
    this.left = left - 1;
    if (out === undefined) {
      out = new VortexOut();
    }
    out.outPlusVi = this.cur_outPlusVI;
    out.outMinusVi = this.cur_outMinusVI;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param close - The bar's `close` value: Close price series.
   * @param out - Receives the outputs and is returned; a new {@link VortexOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: VortexOut): VortexOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('VORTEX peek', 'VortexOut');
    }
    const finite = Number.isFinite;
    if (!finite(high) || !finite(low) || !finite(close)) {
      throw nonFiniteBar('VORTEX peek', !finite(high) ? 'high' : !finite(low) ? 'low' : 'close');
    }
    const sp = this;
    const tempCY = sp.lag1_inClose;
    let trueRange = high - low;
    const abs = Math.abs;
    const tempDouble = abs(tempCY - high);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    const tempDouble2 = abs(tempCY - low);
    if (tempDouble2 > trueRange) {
      trueRange = tempDouble2;
    }
    let sTR = sp.sTR + trueRange;
    const sVMP = sp.sVMP + abs(high - sp.lag1_inLow);
    const sVMM = sp.sVMM + abs(low - sp.lag1_inHigh);
    if (((sp.nullRun + 1) & (+(!(trueRange <= 0.0)) - 1)) >= sp.optInTimePeriod) {
      sTR = 0.0;
    }
    let cur_outMinusVI = 0;
    let cur_outPlusVI = 0;
    if (sTR > 0.0) {
      cur_outPlusVI = sVMP / sTR;
      cur_outMinusVI = sVMM / sTR;
    }
    if (out === undefined) {
      out = new VortexOut();
    }
    out.outPlusVi = cur_outPlusVI;
    out.outMinusVi = cur_outMinusVI;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link VortexOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: VortexOut): VortexOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('VORTEX value', 'VortexOut');
    }
    if (out === undefined) {
      out = new VortexOut();
    }
    out.outPlusVi = this.cur_outPlusVI;
    out.outMinusVi = this.cur_outMinusVI;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): VortexStream {
    const c = new VortexStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.nullRun = this.nullRun;
    c.prevHigh = this.prevHigh;
    c.prevLow = this.prevLow;
    c.prevClose = this.prevClose;
    c.sTR = this.sTR;
    c.sVMM = this.sVMM;
    c.sVMP = this.sVMP;
    c.lag1_inHigh = this.lag1_inHigh;
    c.lag1_inLow = this.lag1_inLow;
    c.lag1_inClose = this.lag1_inClose;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ringLag_trailingIdx = this.ringLag_trailingIdx;
    c.ring_trailingIdx_inHigh = this.ring_trailingIdx_inHigh.slice();
    c.ring_trailingIdx_inLow = this.ring_trailingIdx_inLow.slice();
    c.ring_trailingIdx_inClose = this.ring_trailingIdx_inClose.slice();
    c.cur_outPlusVI = this.cur_outPlusVI;
    c.cur_outMinusVI = this.cur_outMinusVI;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one VORTEX bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class VortexOut {
  /** Positive vortex line (+VI) */
  outPlusVi: number = NaN;
  /** Negative vortex line (−VI) */
  outMinusVi: number = NaN;
}

function vortexUpdateEvent(sp: VortexStream, high: number, low: number, close: number, out?: VortexOut): VortexOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('VORTEX update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('VORTEX update', 'VortexOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('VORTEX update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  vortexStepImpl(sp, high, low, close);
  sp.left--;
  if (out === undefined) {
    out = new VortexOut();
  }
  out.outPlusVi = sp.cur_outPlusVI;
  out.outMinusVi = sp.cur_outMinusVI;
  return out;
}

function vortexStepImpl(sp: VortexStream, inHigh: number, inLow: number, inClose: number): void {
  const ringPos_trailingIdx = sp.ringPos_trailingIdx;
  const ring_trailingIdx_inHigh = sp.ring_trailingIdx_inHigh;
  ring_trailingIdx_inHigh[ringPos_trailingIdx] = inHigh;
  const ring_trailingIdx_inLow = sp.ring_trailingIdx_inLow;
  ring_trailingIdx_inLow[ringPos_trailingIdx] = inLow;
  const ring_trailingIdx_inClose = sp.ring_trailingIdx_inClose;
  ring_trailingIdx_inClose[ringPos_trailingIdx] = inClose;
  const tempCY = sp.lag1_inClose;
  let trueRange = inHigh - inLow;
  const abs = Math.abs;
  const tempDouble = abs(tempCY - inHigh);
  if (tempDouble > trueRange) {
    trueRange = tempDouble;
  }
  const tempDouble2 = abs(tempCY - inLow);
  if (tempDouble2 > trueRange) {
    trueRange = tempDouble2;
  }
  sp.sTR = sp.sTR + trueRange;
  const sVMP = sp.sVMP + abs(inHigh - sp.lag1_inLow);
  const sVMM = sp.sVMM + abs(inLow - sp.lag1_inHigh);
  const nullRun = (sp.nullRun + 1) & (+(!(trueRange <= 0.0)) - 1);
  sp.nullRun = nullRun;
  if (nullRun >= sp.optInTimePeriod) {
    sp.nullRun = sp.optInTimePeriod;
    sp.sTR = 0.0;
  }
  const curTR = sp.sTR;
  const ringCap_trailingIdx = sp.ringCap_trailingIdx;
  const term = ringPos_trailingIdx + ringCap_trailingIdx - sp.ringLag_trailingIdx;
  const term2 = (term % ringCap_trailingIdx) | 0;
  const tempLT = ring_trailingIdx_inLow[term2];
  const tempHT = ring_trailingIdx_inHigh[term2];
  const term3 = ((term - 1) % ringCap_trailingIdx) | 0;
  const tempCY2 = ring_trailingIdx_inClose[term3];
  let trueRange2 = tempHT - tempLT;
  const tempDouble3 = abs(tempCY2 - tempHT);
  if (tempDouble3 > trueRange2) {
    trueRange2 = tempDouble3;
  }
  const tempDouble4 = abs(tempCY2 - tempLT);
  if (tempDouble4 > trueRange2) {
    trueRange2 = tempDouble4;
  }
  sp.sTR = curTR - trueRange2;
  const sVMP_ = sVMP - abs(ring_trailingIdx_inHigh[term2] - ring_trailingIdx_inLow[term3]);
  sp.sVMP = sVMP_;
  const sVMM_ = sVMM - abs(ring_trailingIdx_inLow[term2] - ring_trailingIdx_inHigh[term3]);
  sp.sVMM = sVMM_;
  if (curTR > 0.0) {
    sp.cur_outPlusVI = sVMP / curTR;
    sp.cur_outMinusVI = sVMM / curTR;
  } else {
    sp.cur_outPlusVI = 0.0;
    sp.cur_outMinusVI = 0.0;
  }
  if (sVMP_ < 0.0 || sVMM_ < 0.0) {
    vortexCold0(sp, 0, trueRange2, tempDouble4, tempLT, tempHT);
  }
  sp.lag1_inHigh = inHigh;
  sp.lag1_inLow = inLow;
  sp.lag1_inClose = inClose;
  const ringPosL_trailingIdx = sp.ringPos_trailingIdx + 1;
  sp.ringPos_trailingIdx = ringPosL_trailingIdx & ((ringPosL_trailingIdx - sp.ringCap_trailingIdx) >> 31);
}

function vortexCold0(sp: VortexStream, i: number, trueRange: number, tempDouble: number, tempLT: number, tempHT: number): void {
  sp.sTR = 0.0;
  sp.sVMP = 0.0;
  sp.sVMM = 0.0;
  let seeded = 0;
  for (i = sp.optInTimePeriod; i >= 0; i -= 1) {
    if (seeded > 1) {
      tempLT = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i];
      tempHT = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i];
      trueRange = tempHT - tempLT;
      tempDouble = Math.abs(sp.prevClose - tempHT);
      if (tempDouble > trueRange) {
        trueRange = tempDouble;
      }
      tempDouble = Math.abs(sp.prevClose - tempLT);
      if (tempDouble > trueRange) {
        trueRange = tempDouble;
      }
      sp.sTR += trueRange;
      sp.sVMP += Math.abs(tempHT - sp.prevLow);
      sp.sVMM += Math.abs(tempLT - sp.prevHigh);
    }
    sp.prevHigh = sp.ring_trailingIdx_inHigh[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i];
    sp.prevLow = sp.ring_trailingIdx_inLow[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i];
    sp.prevClose = sp.ring_trailingIdx_inClose[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - i];
    seeded += 1;
  }
}

function vortexOpenImpl(
  sp: VortexStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outPlusVI: Float64Array,
  outMinusVI: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let today = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let nullRun = 0;
  let live = 0;
  let seeded = 0;
  let prevHigh = 0;
  let prevLow = 0;
  let prevClose = 0;
  let sTR = 0;
  let sVMM = 0;
  let sVMP = 0;
  let curTR = 0;
  let curVMP = 0;
  let curVMM = 0;
  let trueRange = 0;
  let tempDouble = 0;
  let tempLT = 0;
  let tempHT = 0;
  let tempCY = 0;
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
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Keep sVMM declared before sVMP: the stream state takes this order, and
   * the reverse lets gcc pair the previous bar's low and high in one load
   * that straddles two stores, a store-forwarding stall on every update.
   */
  /* Vortex Indicator (Botes & Siepman, TASC 28:1, Jan 2010): two lines,
   * each a rolling sum of "vortex movement" normalized by the rolling sum
   * of true range over the same optInTimePeriod bars.
   *
   *   TR[i]  = max( H[i]-L[i], |C[i-1]-H[i]|, |C[i-1]-L[i]| )   == TA_TRANGE
   *   VMP[i] = |H[i] - L[i-1]|
   *   VMM[i] = |L[i] - H[i-1]|
   *   +VI = SUM(VMP, n) / SUM(TR, n),  -VI = SUM(VMM, n) / SUM(TR, n)
   *
   * No smoothing, no recursion, nothing to seed. The TR expansion below is
   * TA_TRANGE's own operation order, bit for bit -- the differential test
   * composes TA_TRANGE + TA_SUM and asserts equality with memcmp.
   *
   * The trailing terms are recomputed from the inputs rather than carried
   * in a ring; the subtraction re-reads bars trailingIdx and trailingIdx-1,
   * both of which sit at or ahead of the output slot, which is why the
   * outputs are written LAST (see the loop comment).
   */
  lookbackTotal = vortexLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Prime the three window sums over the optInTimePeriod-1 terms before the
   * first output bar: [startIdx-optInTimePeriod+1, startIdx). Each term at
   * bar i reads bar i-1, so the earliest read is bar startIdx-optInTimePeriod
   * >= 0.
   */
  sTR = 0.0;
  sVMP = 0.0;
  sVMM = 0.0;
  nullRun = 0;
  for (i = startIdx - optInTimePeriod + 1; i < startIdx; i += 1) {
    tempLT = inLow[i];
    tempHT = inHigh[i];
    tempCY = inClose[i - 1];
    trueRange = tempHT - tempLT;
    tempDouble = Math.abs(tempCY - tempHT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    tempDouble = Math.abs(tempCY - tempLT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    sTR += trueRange;
    sVMP += Math.abs(inHigh[i] - inLow[i - 1]);
    sVMM += Math.abs(inLow[i] - inHigh[i - 1]);
    live = +(!(trueRange <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
  }
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - optInTimePeriod + 1;
  while (today <= endIdx) {
    /* Add on today's terms. */
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    trueRange = tempHT - tempLT;
    tempDouble = Math.abs(tempCY - tempHT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    tempDouble = Math.abs(tempCY - tempLT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    sTR += trueRange;
    sVMP += Math.abs(inHigh[today] - inLow[today - 1]);
    sVMM += Math.abs(inLow[today] - inHigh[today - 1]);
    live = +(!(trueRange <= 0.0));
    nullRun = (nullRun + 1) & (live - 1);
    /* Once the whole window is flat, every TRUE-RANGE term in it is
     * provably zero (nullRun counts exactly that), so sTR's only content
     * is the running add/subtract's rounding residue -- purge it, and the
     * exact division gate below recognizes the case with no absolute
     * band. ONLY sTR: a zero true range (H == L == prevClose) does NOT
     * zero that bar's vortex terms, which read the PREVIOUS bar's
     * extremes -- a spread bar followed by a halt leaves |H - prevL| and
     * |L - prevH| alive inside the window, and zeroing the numerator sums
     * would poison both lines permanently (an unreachable negative -VI).
     * ULTOSC can reseed all its totals because its predicate covers both
     * of its per-bar terms; VORTEX's covers only the denominator's.
     */
    if (nullRun >= optInTimePeriod) {
      nullRun = optInTimePeriod;
      sTR = 0.0;
    }
    /* Record the current window sums, then retire the trailing bar's
     * terms so the sums are ready for the next iteration.
     */
    curTR = sTR;
    curVMP = sVMP;
    curVMM = sVMM;
    tempLT = inLow[trailingIdx];
    tempHT = inHigh[trailingIdx];
    tempCY = inClose[trailingIdx - 1];
    trueRange = tempHT - tempLT;
    tempDouble = Math.abs(tempCY - tempHT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    tempDouble = Math.abs(tempCY - tempLT);
    if (tempDouble > trueRange) {
      trueRange = tempDouble;
    }
    sTR -= trueRange;
    sVMP -= Math.abs(inHigh[trailingIdx] - inLow[trailingIdx - 1]);
    sVMM -= Math.abs(inLow[trailingIdx] - inHigh[trailingIdx - 1]);
    trailingIdx += 1;
    /* Last operation is to write the outputs. Must be done after the
     * trailing bar has been fully consumed: the caller is allowed to pass
     * an output buffer aliasing any input, and the trailing reads above
     * touch bars trailingIdx-1 == outIdx and trailingIdx == outIdx+1 --
     * an emit-first order would have clobbered them (ULTOSC's own rule;
     * ACCBANDS' multi-output form).
     *
     * Zero-denominator gate, on the DENOMINATOR itself and exact: the
     * flat-run reseed above removes the running sums' residue, so
     * `curTR > 0.0` is a precise test -- ULTOSC gates its divisions the
     * same way after the same reseed. The flat-bar count alone is only a
     * proxy for sTR == 0 in exact arithmetic: floating-point absorption
     * can zero the running sum while the window still holds a live term
     * (a large spread swallows a 1-ULP one; the later subtract leaves
     * exactly 0.0 with nullRun far below n), and an ungated division
     * then emits NaN/Inf, which VORTEX does not declare. An absolute
     * TA_IS_ZERO band is no better: it zeroes legitimate ratios on any
     * instrument quoted below 1e-14, and the QUOTE-UNIT/SCALE gate
     * rejects it (VORTEX is homogeneous of degree 0).
     */
    if (curTR > 0.0) {
      outPlusVI[((outIdx * outStride) | 0)] = curVMP / curTR;
      outMinusVI[((outIdx * outStride) | 0)] = curVMM / curTR;
    } else {
      outPlusVI[((outIdx * outStride) | 0)] = 0.0;
      outMinusVI[((outIdx * outStride) | 0)] = 0.0;
    }
    /* Every term is non-negative, so a sum below zero is the residue a
     * term far larger than the rest of the window left when it retired.
     * Tested on the sums the next bar adds to, not on the ones it outputs:
     * a non-negative sum plus a non-negative term stays non-negative, and
     * nothing a peek returns depends on it. The rebuild sums the retained
     * terms oldest first, the state a call starting at the next bar primes.
     * The first bar it reads only seeds the second, so an aliased output
     * slot holding it changes nothing. Only the vortex sums are tested: a
     * negative sTR fails the division gate and writes 0.0. Keep
     * two compares rather than a min: the two sums have no order, and gcc
     * may emit that select as a branch that mispredicts whenever they swap
     * order.
     */
    if (sVMP < 0.0 || sVMM < 0.0) {
      sTR = 0.0;
      sVMP = 0.0;
      sVMM = 0.0;
      seeded = 0;
      for (i = today - optInTimePeriod; i <= today; i += 1) {
        if (seeded > 1) {
          tempLT = inLow[i];
          tempHT = inHigh[i];
          trueRange = tempHT - tempLT;
          tempDouble = Math.abs(prevClose - tempHT);
          if (tempDouble > trueRange) {
            trueRange = tempDouble;
          }
          tempDouble = Math.abs(prevClose - tempLT);
          if (tempDouble > trueRange) {
            trueRange = tempDouble;
          }
          sTR += trueRange;
          sVMP += Math.abs(tempHT - prevLow);
          sVMM += Math.abs(tempLT - prevHigh);
        }
        prevHigh = inHigh[i];
        prevLow = inLow[i];
        prevClose = inClose[i];
        seeded += 1;
      }
    }
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const capLag_trailingIdx = today - trailingIdx;
  const cap_trailingIdx = capLag_trailingIdx + 2;
  if (capLag_trailingIdx < 0 || cap_trailingIdx > historyLen || cap_trailingIdx < optInTimePeriod + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inHigh = new Float64Array(allocN_trailingIdx);
  for (let fillJ = historyLen - cap_trailingIdx; fillJ < historyLen; fillJ++) {
    capRing_trailingIdx_inHigh[fillJ % cap_trailingIdx] = inHigh[fillJ];
  }
  const capRing_trailingIdx_inLow = new Float64Array(allocN_trailingIdx);
  for (let fillJ = historyLen - cap_trailingIdx; fillJ < historyLen; fillJ++) {
    capRing_trailingIdx_inLow[fillJ % cap_trailingIdx] = inLow[fillJ];
  }
  const capRing_trailingIdx_inClose = new Float64Array(allocN_trailingIdx);
  for (let fillJ = historyLen - cap_trailingIdx; fillJ < historyLen; fillJ++) {
    capRing_trailingIdx_inClose[fillJ % cap_trailingIdx] = inClose[fillJ];
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.nullRun = nullRun;
  sp.prevHigh = prevHigh;
  sp.prevLow = prevLow;
  sp.prevClose = prevClose;
  sp.sTR = sTR;
  sp.sVMM = sVMM;
  sp.sVMP = sVMP;
  sp.lag1_inHigh = inHigh[historyLen - 1];
  sp.lag1_inLow = inLow[historyLen - 1];
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.ringPos_trailingIdx = historyLen % cap_trailingIdx;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ringLag_trailingIdx = capLag_trailingIdx;
  sp.ring_trailingIdx_inHigh = capRing_trailingIdx_inHigh;
  sp.ring_trailingIdx_inLow = capRing_trailingIdx_inLow;
  sp.ring_trailingIdx_inClose = capRing_trailingIdx_inClose;
  sp.cur_outPlusVI = outPlusVI[(outNBElement.value - 1) * outStride];
  sp.cur_outMinusVI = outMinusVI[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function vortexOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outPlusVI: Float64Array,
  outMinusVI: Float64Array,
): VortexStream {
  const sp = VortexStream.of();
  const retCode = vortexOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outPlusVI, outMinusVI, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VORTEX openAndFill', inHigh.length, startIdx, vortexLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && vortexLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('VORTEX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('VORTEX openAndFill', retCode);
}

/** @internal */
export function vortexOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): VortexStream {
  const sp = VortexStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outPlusVI = new Float64Array(1);
  const sink_outMinusVI = new Float64Array(1);
  const retCode = vortexOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outPlusVI, sink_outMinusVI, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VORTEX open', inHigh.length, startIdx, vortexLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && vortexLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('VORTEX open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('VORTEX open', retCode);
}

/** @internal */
export function vortexOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): VortexStream {
  optInTimePeriod = requireInt32('VORTEX open', 'timePeriod', optInTimePeriod);
  requireArgument('VORTEX open', 'prices.high', inHigh);
  requireHistory('VORTEX open', 'prices.high', inHigh.length);
  requireArgument('VORTEX open', 'prices.low', inLow);
  requireArgument('VORTEX open', 'prices.close', inClose);
  requireHistoryLength('VORTEX open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('VORTEX open', 'prices.close', inClose.length, inHigh.length);
  return vortexOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function vortexOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outPlusVI: Float64Array,
  outMinusVI: Float64Array,
  core: Core = Core.DEFAULT,
): VortexStream {
  optInTimePeriod = requireInt32('VORTEX openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('VORTEX openAndFill', 'prices.high', inHigh);
  requireHistory('VORTEX openAndFill', 'prices.high', inHigh.length);
  requireArgument('VORTEX openAndFill', 'prices.low', inLow);
  requireArgument('VORTEX openAndFill', 'prices.close', inClose);
  const guardLookback = vortexLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VORTEX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('VORTEX openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('VORTEX openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('VORTEX openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('VORTEX openAndFill', 'outPlusVi', outPlusVI, guardOutLen, Float64Array);
  requireOutput('VORTEX openAndFill', 'outMinusVi', outMinusVI, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outPlusVI.buffer === inHighF64.buffer && outPlusVI.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('VORTEX openAndFill', 'outPlusVi', 'prices.high');
  }
  if (outPlusVI.buffer === inLowF64.buffer && outPlusVI.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('VORTEX openAndFill', 'outPlusVi', 'prices.low');
  }
  if (outPlusVI.buffer === inCloseF64.buffer && outPlusVI.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('VORTEX openAndFill', 'outPlusVi', 'prices.close');
  }
  if (outMinusVI.buffer === inHighF64.buffer && outMinusVI.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('VORTEX openAndFill', 'outMinusVi', 'prices.high');
  }
  if (outMinusVI.buffer === inLowF64.buffer && outMinusVI.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('VORTEX openAndFill', 'outMinusVi', 'prices.low');
  }
  if (outMinusVI.buffer === inCloseF64.buffer && outMinusVI.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('VORTEX openAndFill', 'outMinusVi', 'prices.close');
  }
  if (outPlusVI.buffer === outMinusVI.buffer && outPlusVI.byteOffset === outMinusVI.byteOffset) {
    throw sharedMemory('VORTEX openAndFill', 'outPlusVi', 'outMinusVi');
  }
  if (guardOutLen > 0 && overlaps(outPlusVI, inHighF64)) {
    throw sharedMemory('VORTEX openAndFill', 'outPlusVi', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outPlusVI, inLowF64)) {
    throw sharedMemory('VORTEX openAndFill', 'outPlusVi', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outPlusVI, inCloseF64)) {
    throw sharedMemory('VORTEX openAndFill', 'outPlusVi', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outMinusVI, inHighF64)) {
    throw sharedMemory('VORTEX openAndFill', 'outMinusVi', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outMinusVI, inLowF64)) {
    throw sharedMemory('VORTEX openAndFill', 'outMinusVi', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outMinusVI, inCloseF64)) {
    throw sharedMemory('VORTEX openAndFill', 'outMinusVi', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outPlusVI, outMinusVI)) {
    throw sharedMemory('VORTEX openAndFill', 'outPlusVi', 'outMinusVi');
  }
  return vortexOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outPlusVI, outMinusVI);
}

/**
 * Opens a live VORTEX stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link vortex} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series. `close`: Close price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VortexOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vortexLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { vortexOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = vortexOpen({ high, low, close }, { timePeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function vortexOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: VortexOptions): VortexStream {
  requireArgument('VORTEX open', 'prices', prices);
  const o = vortexOptionsOf('VORTEX open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VORTEX open', o.core);
  return vortexOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, core);
}

/**
 * {@link vortexOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link vortex}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series. `close`: Close price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link VortexOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link vortex} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vortexLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { vortexOpenAndFill } from 'ta-lib';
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
 *   outPlusVi,
 *   outMinusVi,
 * } = vortexOpenAndFill({ high, low, close }, { timePeriod: 14 });
 * // outPlusVi[k] is the value at bar begIdx + k
 * ```
 */
export function vortexOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: VortexOptions): VortexResult & { stream: VortexStream } {
  requireArgument('VORTEX openAndFill', 'prices', prices);
  const o = vortexOptionsOf('VORTEX openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VORTEX openAndFill', o.core);
  const capacity = fillCapacity(vortexLookbackPositional(optInTimePeriod, core), prices.high, prices.low, prices.close);
  const outPlusVI = o.outPlusVi === undefined ? new Float64Array(capacity) : o.outPlusVi;
  const outMinusVI = o.outMinusVi === undefined ? new Float64Array(capacity) : o.outMinusVi;
  const stream = vortexOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, outPlusVI, outMinusVI, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outPlusVi: range.count === outPlusVI.length ? outPlusVI : outPlusVI.subarray(0, range.count), outMinusVi: range.count === outMinusVI.length ? outMinusVI : outMinusVI.subarray(0, range.count) };
}
