// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, wavetrendLookbackPositional, wavetrendOptionsOf } from '../shared/wavetrend.ts';
import type { WavetrendOptions, WavetrendResult } from '../shared/wavetrend.ts';
import type { wavetrend } from '../batch/wavetrend.ts';

/**** Streaming API *****/

/* Using wavetrend_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

/**
 * A live WAVETREND stream: one value per closed bar, bit-identical to
 * {@link wavetrend} over the same series. Open it with {@link wavetrendOpen} or
 * {@link wavetrendOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/wavetrend](https://ta-lib.org/functions/wavetrend).
 */
export class WavetrendStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInChannelPeriod: number = 0;
  /** @internal */
  optInAveragePeriod: number = 0;
  /** @internal */
  optInSignalPeriod: number = 0;
  /** @internal */
  k1: number = 0;
  /** @internal */
  beta1: number = 0;
  /** @internal */
  k2: number = 0;
  /** @internal */
  beta2: number = 0;
  /** @internal */
  devScale: number = 0;
  /** @internal */
  wt1Sum: number = 0;
  /** @internal */
  esa: number = 0;
  /** @internal */
  d: number = 0;
  /** @internal */
  prevAp: number = 0;
  /** @internal */
  prevEsa: number = 0;
  /** @internal */
  sumSignal: number = 0;
  /** @internal */
  wtBuffer_Idx: number = 0;
  /** @internal */
  maxIdx_wtBuffer: number = 0;
  /** @internal */
  resumIntervalMask: number = 0;
  /** @internal */
  advancedCount: number = 0;
  /** @internal */
  cb_wtBuffer: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outWT1: number = 0;
  /** @internal */
  cur_outWT2: number = 0;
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
  static of(core: Core): WavetrendStream {
    return new WavetrendStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link wavetrend} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('WAVETREND advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param close - The bar's `close` value: Close price series.
   * @param out - Receives the outputs and is returned; a new {@link WavetrendOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: WavetrendOut): WavetrendOut {
    if (this.outRangeCount >= this.nextEvent) {
      return wavetrendUpdateEvent(this, high, low, close, out);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('WAVETREND update', 'WavetrendOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('WAVETREND update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    wavetrendStepImpl(this, high, low, close);
    this.outRangeCount++;
    if (out === undefined) {
      out = new WavetrendOut();
    }
    out.outWt1 = this.cur_outWT1;
    out.outWt2 = this.cur_outWT2;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param close - The bar's `close` value: Close price series.
   * @param out - Receives the outputs and is returned; a new {@link WavetrendOut}
   *   when omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: WavetrendOut): WavetrendOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('WAVETREND peek', 'WavetrendOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('WAVETREND peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let ap = 0;
    let dev = 0;
    let ci = 0;
    let wt1 = 0;
    let num = 0;
    let scaledDev = 0;
    let sum = 0;
    let cur_outWT1 = 0;
    let cur_outWT2 = 0;
    let d = sp.d;
    let esa = sp.esa;
    let sumSignal = sp.sumSignal;
    let wt1Sum = sp.wt1Sum;
    ap = (inHigh + inLow + inClose) / 3.0;
    {
      const _a: number = sp.beta1, _b: number = esa, _c: number = sp.k1 * ap;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      esa = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    num = ap - esa;
    if (ap === sp.prevAp && esa === sp.prevEsa) {
      num = 0.0;
    }
    dev = Math.abs(num);
    {
      const _a: number = sp.beta1, _b: number = d, _c: number = dev;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      d = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    scaledDev = sp.devScale * d;
    if (scaledDev > 0.0) {
      ci = num / scaledDev;
    } else {
      ci = 0.0;
    }
    {
      const _a: number = sp.beta2, _b: number = wt1Sum, _c: number = ci;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      wt1Sum = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    wt1 = sp.k2 * wt1Sum;
    sum = sumSignal + (wt1 - sp.cb_wtBuffer[sp.wtBuffer_Idx]);
    cur_outWT1 = wt1;
    cur_outWT2 = (sp.optInSignalPeriod === 1) ? wt1 : sum / sp.optInSignalPeriod;
    if (out === undefined) {
      out = new WavetrendOut();
    }
    out.outWt1 = cur_outWT1;
    out.outWt2 = cur_outWT2;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link WavetrendOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: WavetrendOut): WavetrendOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('WAVETREND value', 'WavetrendOut');
    }
    if (out === undefined) {
      out = new WavetrendOut();
    }
    out.outWt1 = this.cur_outWT1;
    out.outWt2 = this.cur_outWT2;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): WavetrendStream {
    const c = new WavetrendStream(this.core);
    c.optInChannelPeriod = this.optInChannelPeriod;
    c.optInAveragePeriod = this.optInAveragePeriod;
    c.optInSignalPeriod = this.optInSignalPeriod;
    c.k1 = this.k1;
    c.beta1 = this.beta1;
    c.k2 = this.k2;
    c.beta2 = this.beta2;
    c.devScale = this.devScale;
    c.wt1Sum = this.wt1Sum;
    c.esa = this.esa;
    c.d = this.d;
    c.prevAp = this.prevAp;
    c.prevEsa = this.prevEsa;
    c.sumSignal = this.sumSignal;
    c.wtBuffer_Idx = this.wtBuffer_Idx;
    c.maxIdx_wtBuffer = this.maxIdx_wtBuffer;
    c.resumIntervalMask = this.resumIntervalMask;
    c.advancedCount = this.advancedCount;
    c.cb_wtBuffer = this.cb_wtBuffer.slice();
    c.cur_outWT1 = this.cur_outWT1;
    c.cur_outWT2 = this.cur_outWT2;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one WAVETREND bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class WavetrendOut {
  /** WaveTrend oscillator line. */
  outWt1: number = NaN;
  /** Simple average of the oscillator line. */
  outWt2: number = NaN;
}

function wavetrendRunEvents(sp: WavetrendStream): void {
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (((sp.outRangeCount - sp.advancedCount) & sp.resumIntervalMask) === 0) {
    sp.sumSignal = wavetrendRefresh(sp);
  }
  const next = sp.outRangeCount + ((sp.advancedCount - sp.outRangeCount - 1) & sp.resumIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  sp.nextEvent = nextEvent;
}

function wavetrendUpdateEvent(sp: WavetrendStream, high: number, low: number, close: number, out?: WavetrendOut): WavetrendOut {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('WAVETREND update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('WAVETREND update', 'WavetrendOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('WAVETREND update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  wavetrendStepImpl(sp, high, low, close);
  sp.outRangeCount++;
  wavetrendRunEvents(sp);
  if (out === undefined) {
    out = new WavetrendOut();
  }
  out.outWt1 = sp.cur_outWT1;
  out.outWt2 = sp.cur_outWT2;
  return out;
}

function wavetrendRefresh(sp: WavetrendStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = sp.cb_wtBuffer[sp.wtBuffer_Idx];
  t1 = 0.0;
  t2 = 0.0;
  t3 = 0.0;
  j = sp.wtBuffer_Idx + 1;
  while (j + 3 < sp.optInSignalPeriod) {
    t1 += sp.cb_wtBuffer[j];
    t2 += sp.cb_wtBuffer[j + 1];
    t3 += sp.cb_wtBuffer[j + 2];
    t0 += sp.cb_wtBuffer[j + 3];
    j += 4;
  }
  if (j < sp.optInSignalPeriod) {
    t1 += sp.cb_wtBuffer[j];
  }
  if (j + 1 < sp.optInSignalPeriod) {
    t2 += sp.cb_wtBuffer[j + 1];
  }
  if (j + 2 < sp.optInSignalPeriod) {
    t3 += sp.cb_wtBuffer[j + 2];
  }
  for (j = (sp.optInSignalPeriod - sp.wtBuffer_Idx) & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  j = 0;
  while (j + 3 < sp.wtBuffer_Idx) {
    t0 += sp.cb_wtBuffer[j];
    t1 += sp.cb_wtBuffer[j + 1];
    t2 += sp.cb_wtBuffer[j + 2];
    t3 += sp.cb_wtBuffer[j + 3];
    j += 4;
  }
  if (j < sp.wtBuffer_Idx) {
    t0 += sp.cb_wtBuffer[j];
  }
  if (j + 1 < sp.wtBuffer_Idx) {
    t1 += sp.cb_wtBuffer[j + 1];
  }
  if (j + 2 < sp.wtBuffer_Idx) {
    t2 += sp.cb_wtBuffer[j + 2];
  }
  for (j = sp.wtBuffer_Idx & 3; j > 0; j -= 1) {
    tempReal = t0;
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function wavetrendStepImpl(sp: WavetrendStream, inHigh: number, inLow: number, inClose: number): void {
  let ap = 0;
  let dev = 0;
  let ci = 0;
  let wt1 = 0;
  let num = 0;
  let scaledDev = 0;
  let sum = 0;
  ap = (inHigh + inLow + inClose) / 3.0;
  {
    const _a: number = sp.beta1, _b: number = sp.esa, _c: number = sp.k1 * ap;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    sp.esa = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  num = ap - sp.esa;
  if (ap === sp.prevAp && sp.esa === sp.prevEsa) {
    num = 0.0;
  }
  dev = Math.abs(num);
  {
    const _a: number = sp.beta1, _b: number = sp.d, _c: number = dev;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    sp.d = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  scaledDev = sp.devScale * sp.d;
  if (scaledDev > 0.0) {
    ci = num / scaledDev;
  } else {
    ci = 0.0;
  }
  {
    const _a: number = sp.beta2, _b: number = sp.wt1Sum, _c: number = ci;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    sp.wt1Sum = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  wt1 = sp.k2 * sp.wt1Sum;
  sum = sp.sumSignal + (wt1 - sp.cb_wtBuffer[sp.wtBuffer_Idx]);
  sp.sumSignal = sum;
  sp.cb_wtBuffer[sp.wtBuffer_Idx] = wt1;
  sp.cur_outWT1 = wt1;
  sp.cur_outWT2 = (sp.optInSignalPeriod === 1) ? wt1 : sum / sp.optInSignalPeriod;
  sp.wtBuffer_Idx = sp.wtBuffer_Idx + 1;
  if (sp.wtBuffer_Idx > sp.maxIdx_wtBuffer) {
    sp.wtBuffer_Idx = 0;
  }
  sp.prevAp = ap;
  sp.prevEsa = sp.esa;
}

function wavetrendOpenImpl(
  sp: WavetrendStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInChannelPeriod: number,
  optInAveragePeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outWT1: Float64Array,
  outWT2: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let k1 = 0;
  let beta1 = 0;
  let k2 = 0;
  let beta2 = 0;
  let devScale = 0;
  let wt1Sum = 0;
  let ap = 0;
  let esa = 0;
  let dev = 0;
  let d = 0;
  let ci = 0;
  let wt1 = 0;
  let prevAp = 0;
  let prevEsa = 0;
  let num = 0;
  let scaledDev = 0;
  let sumEsa = 0;
  let sumD = 0;
  let sumCi = 0;
  let sumSignal = 0;
  let sum = 0;
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let lookbackTotal = 0;
  let lookbackChannel = 0;
  let lookbackAverage = 0;
  let today = 0;
  let outIdx = 0;
  let j = 0;
  let resumInterval = 0;
  let barsUntilResum = 0;
  let nAp = 0;
  let nDev = 0;
  let nCi = 0;
  let wtBuffer!: Float64Array;
  let wtBuffer_Idx = 0;
  let maxIdx_wtBuffer = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInChannelPeriod === Core.INTEGER_DEFAULT) {
    optInChannelPeriod = 10;
  } else if (optInChannelPeriod < 2 || optInChannelPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInAveragePeriod === Core.INTEGER_DEFAULT) {
    optInAveragePeriod = 21;
  } else if (optInAveragePeriod < 1 || optInAveragePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 4;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInSignalPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  wtBuffer = new Float64Array(optInSignalPeriod);
  maxIdx_wtBuffer = optInSignalPeriod - 1;
  wtBuffer_Idx = 0;
  lookbackChannel = emaLookbackPositional(optInChannelPeriod, core);
  lookbackAverage = emaLookbackPositional(optInAveragePeriod, core);
  beta1 = (optInChannelPeriod - 1) / (optInChannelPeriod + 1);
  k1 = 1.0 - beta1;
  if (beta1 < 0.5) {
    beta1 = 1.0 - k1;
  }
  beta2 = (optInAveragePeriod - 1) / (optInAveragePeriod + 1);
  k2 = 1.0 - beta2;
  devScale = 0.015 * k1;
  esa = 0.0;
  d = 0.0;
  ci = 0.0;
  wt1 = 0.0;
  wt1Sum = 0.0;
  sumEsa = 0.0;
  sumD = 0.0;
  sumCi = 0.0;
  sumSignal = 0.0;
  nAp = 0;
  prevAp = 0.0;
  prevEsa = 0.0;
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    today = 0;
    while (today <= startIdx) {
      ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
      if (nAp === 0) {
        esa = ap;
      } else {
        {
          const _a: number = beta1, _b: number = esa, _c: number = k1 * ap;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          esa = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      if (nAp >= startIdx - lookbackTotal + lookbackChannel) {
        num = ap - esa;
        if (ap === prevAp && esa === prevEsa) {
          num = 0.0;
        }
        dev = Math.abs(num);
        if (nAp === startIdx - lookbackTotal + lookbackChannel) {
          d = dev / k1;
        } else {
          {
            const _a: number = beta1, _b: number = d, _c: number = dev;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            d = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
        if (nAp >= startIdx - lookbackTotal + lookbackChannel + lookbackChannel) {
          scaledDev = devScale * d;
          if (scaledDev > 0.0) {
            ci = num / scaledDev;
          } else {
            ci = 0.0;
          }
          if (nAp === startIdx - lookbackTotal + lookbackChannel + lookbackChannel) {
            wt1Sum = ci / k2;
            wt1 = ci;
          } else {
            {
              const _a: number = beta2, _b: number = wt1Sum, _c: number = ci;
              const _p = _a * _b;
              let _t = 134217729 * _a;
              const _ah = _t - (_t - _a), _al = _a - _ah;
              _t = 134217729 * _b;
              const _bh = _t - (_t - _b), _bl = _b - _bh;
              const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
              const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
              const _v = _tl + _pl, _v2 = _v + _v;
              const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
              wt1Sum = _w && (_pl === 0 || _v === 0) ? _th
                : _w && _v2 !== (_th + _v2) - _th ? _th + _v
                : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
            }
            wt1 = k2 * wt1Sum;
          }
          if (nAp >= startIdx - lookbackTotal + lookbackChannel + lookbackChannel + lookbackAverage) {
            wtBuffer[wtBuffer_Idx] = wt1;
            sumSignal = sumSignal + wt1;
            wtBuffer_Idx++;
            if (wtBuffer_Idx > maxIdx_wtBuffer) {
              wtBuffer_Idx = 0;
            }
          }
        }
      }
      prevAp = ap;
      prevEsa = esa;
      nAp = nAp + 1;
      today = today + 1;
    }
  } else {
    today = startIdx - lookbackTotal;
    while (today <= startIdx) {
      ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
      if (nAp < optInChannelPeriod) {
        sumEsa = sumEsa + ap;
        if (nAp === optInChannelPeriod - 1) {
          esa = sumEsa / optInChannelPeriod;
        }
      } else {
        {
          const _a: number = beta1, _b: number = esa, _c: number = k1 * ap;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
          esa = _w && (_pl === 0 || _v === 0) ? _th
            : _w && _v2 !== (_th + _v2) - _th ? _th + _v
            : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      if (nAp >= lookbackChannel) {
        nDev = nAp - lookbackChannel;
        num = ap - esa;
        if (nAp >= optInChannelPeriod && ap === prevAp && esa === prevEsa) {
          num = 0.0;
        }
        dev = Math.abs(num);
        if (nDev < optInChannelPeriod) {
          sumD = sumD + dev;
          if (nDev === optInChannelPeriod - 1) {
            d = sumD / optInChannelPeriod / k1;
          }
        } else {
          {
            const _a: number = beta1, _b: number = d, _c: number = dev;
            const _p = _a * _b;
            let _t = 134217729 * _a;
            const _ah = _t - (_t - _a), _al = _a - _ah;
            _t = 134217729 * _b;
            const _bh = _t - (_t - _b), _bl = _b - _bh;
            const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
            const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
            const _v = _tl + _pl, _v2 = _v + _v;
            const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
            d = _w && (_pl === 0 || _v === 0) ? _th
              : _w && _v2 !== (_th + _v2) - _th ? _th + _v
              : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
          }
        }
        if (nDev >= lookbackChannel) {
          nCi = nDev - lookbackChannel;
          scaledDev = devScale * d;
          if (scaledDev > 0.0) {
            ci = num / scaledDev;
          } else {
            ci = 0.0;
          }
          if (nCi < optInAveragePeriod) {
            sumCi = sumCi + ci;
            if (nCi === optInAveragePeriod - 1) {
              wt1 = sumCi / optInAveragePeriod;
              wt1Sum = wt1 / k2;
            }
          } else {
            {
              const _a: number = beta2, _b: number = wt1Sum, _c: number = ci;
              const _p = _a * _b;
              let _t = 134217729 * _a;
              const _ah = _t - (_t - _a), _al = _a - _ah;
              _t = 134217729 * _b;
              const _bh = _t - (_t - _b), _bl = _b - _bh;
              const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
              const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
              const _v = _tl + _pl, _v2 = _v + _v;
              const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
              wt1Sum = _w && (_pl === 0 || _v === 0) ? _th
                : _w && _v2 !== (_th + _v2) - _th ? _th + _v
                : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
            }
            wt1 = k2 * wt1Sum;
          }
          if (nCi >= lookbackAverage) {
            wtBuffer[wtBuffer_Idx] = wt1;
            sumSignal = sumSignal + wt1;
            wtBuffer_Idx++;
            if (wtBuffer_Idx > maxIdx_wtBuffer) {
              wtBuffer_Idx = 0;
            }
          }
        }
      }
      prevAp = ap;
      prevEsa = esa;
      nAp = nAp + 1;
      today = today + 1;
    }
  }
  outWT1[((0 * outStride) | 0)] = wt1;
  outWT2[((0 * outStride) | 0)] = sumSignal / optInSignalPeriod;
  outIdx = 1;
  /* Stable zone. One bar past the first output every stage is past its seed,
   * at every reachable parameter triple: the shortest case, 2/1/1, arrives
   * with the deviation average and the oscillator smoothing both one bar
   * into their recursions. So nothing here branches on a counter, and the
   * stores always run -- which is what keeps the managed backends' peek
   * frames from carrying a seeded output local.
   */
  resumInterval = 4096;
  while (resumInterval < ((32 * optInSignalPeriod) | 0)) {
    resumInterval <<= 1;
  }
  barsUntilResum = resumInterval;
  while (today <= endIdx) {
    barsUntilResum -= 1;
    if (barsUntilResum <= 0) {
      barsUntilResum = resumInterval;
      t0 = wtBuffer[wtBuffer_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = wtBuffer_Idx + 1;
      while (j + 3 < optInSignalPeriod) {
        t1 += wtBuffer[j];
        t2 += wtBuffer[j + 1];
        t3 += wtBuffer[j + 2];
        t0 += wtBuffer[j + 3];
        j += 4;
      }
      if (j < optInSignalPeriod) {
        t1 += wtBuffer[j];
      }
      if (j + 1 < optInSignalPeriod) {
        t2 += wtBuffer[j + 1];
      }
      if (j + 2 < optInSignalPeriod) {
        t3 += wtBuffer[j + 2];
      }
      for (j = (optInSignalPeriod - wtBuffer_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < wtBuffer_Idx) {
        t0 += wtBuffer[j];
        t1 += wtBuffer[j + 1];
        t2 += wtBuffer[j + 2];
        t3 += wtBuffer[j + 3];
        j += 4;
      }
      if (j < wtBuffer_Idx) {
        t0 += wtBuffer[j];
      }
      if (j + 1 < wtBuffer_Idx) {
        t1 += wtBuffer[j + 1];
      }
      if (j + 2 < wtBuffer_Idx) {
        t2 += wtBuffer[j + 2];
      }
      for (j = wtBuffer_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumSignal = t0 + t1 + (t2 + t3);
    }
    ap = (inHigh[today] + inLow[today] + inClose[today]) / 3.0;
    {
      const _a: number = beta1, _b: number = esa, _c: number = k1 * ap;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      esa = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    num = ap - esa;
    if (ap === prevAp && esa === prevEsa) {
      num = 0.0;
    }
    dev = Math.abs(num);
    {
      const _a: number = beta1, _b: number = d, _c: number = dev;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      d = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    scaledDev = devScale * d;
    if (scaledDev > 0.0) {
      ci = num / scaledDev;
    } else {
      ci = 0.0;
    }
    {
      const _a: number = beta2, _b: number = wt1Sum, _c: number = ci;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      wt1Sum = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    wt1 = k2 * wt1Sum;
    sum = sumSignal + (wt1 - wtBuffer[wtBuffer_Idx]);
    sumSignal = sum;
    wtBuffer[wtBuffer_Idx] = wt1;
    outWT1[((outIdx * outStride) | 0)] = wt1;
    outWT2[((outIdx * outStride) | 0)] = (optInSignalPeriod === 1) ? wt1 : sum / optInSignalPeriod;
    outIdx = outIdx + 1;
    wtBuffer_Idx++;
    if (wtBuffer_Idx > maxIdx_wtBuffer) {
      wtBuffer_Idx = 0;
    }
    prevAp = ap;
    prevEsa = esa;
    today = today + 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_wtBuffer = maxIdx_wtBuffer + 1;
  if (capCb_wtBuffer > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInChannelPeriod = optInChannelPeriod;
  sp.optInAveragePeriod = optInAveragePeriod;
  sp.optInSignalPeriod = optInSignalPeriod;
  sp.k1 = k1;
  sp.beta1 = beta1;
  sp.k2 = k2;
  sp.beta2 = beta2;
  sp.devScale = devScale;
  sp.wt1Sum = wt1Sum;
  sp.esa = esa;
  sp.d = d;
  sp.prevAp = prevAp;
  sp.prevEsa = prevEsa;
  sp.sumSignal = sumSignal;
  sp.wtBuffer_Idx = wtBuffer_Idx;
  sp.maxIdx_wtBuffer = maxIdx_wtBuffer;
  sp.resumIntervalMask = (resumInterval - 1) | 0;
  sp.advancedCount = 0;
  sp.cb_wtBuffer = wtBuffer;
  sp.cur_outWT1 = outWT1[(outNBElement.value - 1) * outStride];
  sp.cur_outWT2 = outWT2[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function wavetrendOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInChannelPeriod: number,
  optInAveragePeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outWT1: Float64Array,
  outWT2: Float64Array,
): WavetrendStream {
  const sp = WavetrendStream.of(core);
  const retCode = wavetrendOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, outBegIdx, outNBElement, outWT1, outWT2, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    wavetrendRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('WAVETREND openAndFill', inHigh.length, startIdx, wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('WAVETREND openAndFill', PARAM_RANGES, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod);
  }
  throw streamFailure('WAVETREND openAndFill', retCode);
}

/** @internal */
export function wavetrendOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInChannelPeriod: number,
  optInAveragePeriod: number,
  optInSignalPeriod: number,
): WavetrendStream {
  const sp = WavetrendStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outWT1 = new Float64Array(1);
  const sink_outWT2 = new Float64Array(1);
  const retCode = wavetrendOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, outBegIdx, outNBElement, sink_outWT1, sink_outWT2, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    wavetrendRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('WAVETREND open', inHigh.length, startIdx, wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('WAVETREND open', PARAM_RANGES, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod);
  }
  throw streamFailure('WAVETREND open', retCode);
}

/** @internal */
export function wavetrendOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInChannelPeriod: number,
  optInAveragePeriod: number,
  optInSignalPeriod: number,
  core: Core = Core.DEFAULT,
): WavetrendStream {
  optInChannelPeriod = requireInt32('WAVETREND open', 'channelPeriod', optInChannelPeriod);
  optInAveragePeriod = requireInt32('WAVETREND open', 'averagePeriod', optInAveragePeriod);
  optInSignalPeriod = requireInt32('WAVETREND open', 'signalPeriod', optInSignalPeriod);
  requireArgument('WAVETREND open', 'prices.high', inHigh);
  requireHistory('WAVETREND open', 'prices.high', inHigh.length);
  requireArgument('WAVETREND open', 'prices.low', inLow);
  requireArgument('WAVETREND open', 'prices.close', inClose);
  requireHistoryLength('WAVETREND open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('WAVETREND open', 'prices.close', inClose.length, inHigh.length);
  return wavetrendOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod);
}

/** @internal */
export function wavetrendOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInChannelPeriod: number,
  optInAveragePeriod: number,
  optInSignalPeriod: number,
  outWT1: Float64Array,
  outWT2: Float64Array,
  core: Core = Core.DEFAULT,
): WavetrendStream {
  optInChannelPeriod = requireInt32('WAVETREND openAndFill', 'channelPeriod', optInChannelPeriod);
  optInAveragePeriod = requireInt32('WAVETREND openAndFill', 'averagePeriod', optInAveragePeriod);
  optInSignalPeriod = requireInt32('WAVETREND openAndFill', 'signalPeriod', optInSignalPeriod);
  requireArgument('WAVETREND openAndFill', 'prices.high', inHigh);
  requireHistory('WAVETREND openAndFill', 'prices.high', inHigh.length);
  requireArgument('WAVETREND openAndFill', 'prices.low', inLow);
  requireArgument('WAVETREND openAndFill', 'prices.close', inClose);
  const guardLookback = wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('WAVETREND openAndFill', PARAM_RANGES, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod);
  }
  const guardOutLen = openFillCount('WAVETREND openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('WAVETREND openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('WAVETREND openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('WAVETREND openAndFill', 'outWt1', outWT1, guardOutLen, Float64Array);
  requireOutput('WAVETREND openAndFill', 'outWt2', outWT2, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outWT1.buffer === inHighF64.buffer && outWT1.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt1', 'prices.high');
  }
  if (outWT1.buffer === inLowF64.buffer && outWT1.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt1', 'prices.low');
  }
  if (outWT1.buffer === inCloseF64.buffer && outWT1.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt1', 'prices.close');
  }
  if (outWT2.buffer === inHighF64.buffer && outWT2.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt2', 'prices.high');
  }
  if (outWT2.buffer === inLowF64.buffer && outWT2.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt2', 'prices.low');
  }
  if (outWT2.buffer === inCloseF64.buffer && outWT2.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt2', 'prices.close');
  }
  if (outWT1.buffer === outWT2.buffer && outWT1.byteOffset === outWT2.byteOffset) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt1', 'outWt2');
  }
  if (guardOutLen > 0 && overlaps(outWT1, inHighF64)) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt1', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outWT1, inLowF64)) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt1', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outWT1, inCloseF64)) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt1', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outWT2, inHighF64)) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt2', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outWT2, inLowF64)) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt2', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outWT2, inCloseF64)) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt2', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outWT1, outWT2)) {
    throw sharedMemory('WAVETREND openAndFill', 'outWt1', 'outWt2');
  }
  return wavetrendOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, new MInteger(), new MInteger(), outWT1, outWT2);
}

/**
 * Opens a live WAVETREND stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link wavetrend} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series. `close`: Close price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link WavetrendOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `wavetrendLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range or
 *   histories of different lengths.
 *
 * @example
 * ```ts
 * import { wavetrendOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = wavetrendOpen({ high, low, close }, {
 *   channelPeriod: 10,
 *   averagePeriod: 21,
 *   signalPeriod: 4,
 * });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function wavetrendOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: WavetrendOptions): WavetrendStream {
  requireArgument('WAVETREND open', 'prices', prices);
  const o = wavetrendOptionsOf('WAVETREND open', options);
  const optInChannelPeriod = orDefault(o.channelPeriod, Core.INTEGER_DEFAULT);
  const optInAveragePeriod = orDefault(o.averagePeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('WAVETREND open', o.core);
  return wavetrendOpenPositional(prices.high, prices.low, prices.close, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core);
}

/**
 * {@link wavetrendOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link wavetrend}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series. `close`: Close price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link WavetrendOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link wavetrend} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `wavetrendLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range, histories
 *   of different lengths or a buffer too short, of the wrong type or starting where
 *   another buffer or a `Float64Array` input starts, or, on a history long enough to
 *   open, one sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { wavetrendOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, outWt1, outWt2 } = wavetrendOpenAndFill({ high, low, close }, {
 *   channelPeriod: 10,
 *   averagePeriod: 21,
 *   signalPeriod: 4,
 * });
 * // outWt1[k] is the value at bar begIdx + k
 * ```
 */
export function wavetrendOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: WavetrendOptions): WavetrendResult & { stream: WavetrendStream } {
  requireArgument('WAVETREND openAndFill', 'prices', prices);
  const o = wavetrendOptionsOf('WAVETREND openAndFill', options);
  const optInChannelPeriod = orDefault(o.channelPeriod, Core.INTEGER_DEFAULT);
  const optInAveragePeriod = orDefault(o.averagePeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('WAVETREND openAndFill', o.core);
  const capacity = fillCapacity(wavetrendLookbackPositional(optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, core), prices.high, prices.low, prices.close);
  const outWT1 = o.outWt1 === undefined ? new Float64Array(capacity) : o.outWt1;
  const outWT2 = o.outWt2 === undefined ? new Float64Array(capacity) : o.outWt2;
  const stream = wavetrendOpenAndFillPositional(prices.high, prices.low, prices.close, optInChannelPeriod, optInAveragePeriod, optInSignalPeriod, outWT1, outWT2, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outWt1: range.count === outWT1.length ? outWT1 : outWT1.subarray(0, range.count), outWt2: range.count === outWT2.length ? outWT2 : outWT2.subarray(0, range.count) };
}
