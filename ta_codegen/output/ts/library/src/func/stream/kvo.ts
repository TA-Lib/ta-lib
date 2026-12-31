// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, kvoLookbackPositional, kvoOptionsOf } from '../shared/kvo.ts';
import type { KvoOptions, KvoResult } from '../shared/kvo.ts';
import type { kvo } from '../batch/kvo.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live KVO stream: one value per closed bar, bit-identical to {@link kvo} over
 * the same series. Open it with {@link kvoOpen} or {@link kvoOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kvo](https://ta-lib.org/functions/kvo).
 */
export class KvoStream {
  /** @internal */
  kFast: number = 0;
  /** @internal */
  kSlow: number = 0;
  /** @internal */
  kSignal: number = 0;
  /** @internal */
  betaFast: number = 0;
  /** @internal */
  betaSlow: number = 0;
  /** @internal */
  betaSignal: number = 0;
  /** @internal */
  prevHlc: number = 0;
  /** @internal */
  prevDm: number = 0;
  /** @internal */
  emaFast: number = 0;
  /** @internal */
  emaSlow: number = 0;
  /** @internal */
  cm: number = 0;
  /** @internal */
  prevTrend: number = 0;
  /** @internal */
  signalValue: number = 0;
  /** @internal */
  cur_outKVO: number = 0;
  /** @internal */
  cur_outKVOSignal: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): KvoStream {
    return new KvoStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link kvo} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('KVO advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param close - The bar's `close` value: Close price series.
   * @param volume - The bar's `volume` value: Volume series.
   * @param out - Receives the outputs and is returned; a new {@link KvoOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, volume: number, out?: KvoOut): KvoOut {
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !finite(high) || !finite(low) || !finite(close) || !finite(volume)) {
      return kvoUpdateEvent(this, high, low, close, volume, out);
    }
    kvoStepImpl(this, high, low, close, volume);
    this.left = (left - 1) | 0;
    if (out === undefined) {
      out = new KvoOut();
    }
    out.outKvo = this.cur_outKVO;
    out.outKvoSignal = this.cur_outKVOSignal;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param close - The bar's `close` value: Close price series.
   * @param volume - The bar's `volume` value: Volume series.
   * @param out - Receives the outputs and is returned; a new {@link KvoOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, volume: number, out?: KvoOut): KvoOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KVO peek', 'KvoOut');
    }
    const finite = Number.isFinite;
    if (!finite(high) || !finite(low) || !finite(close) || !finite(volume)) {
      throw nonFiniteBar('KVO peek', !finite(high) ? 'high' : !finite(low) ? 'low' : !finite(close) ? 'close' : 'volume');
    }
    const sp = this;
    let cm = sp.cm;
    const emaFast = sp.emaFast;
    const emaSlow = sp.emaSlow;
    const signalValue = sp.signalValue;
    const hlc = high + low + close;
    const dmToday = high - low;
    let trend = 0;
    if (hlc > sp.prevHlc) {
      trend = 1.0;
    } else if (hlc < sp.prevHlc) {
      trend = -1.0;
    } else {
      trend = sp.prevTrend;
    }
    if (trend !== sp.prevTrend) {
      cm = sp.prevDm + dmToday;
    } else {
      cm = cm + dmToday;
    }
    let vf = 0;
    if (cm !== 0.0) {
      vf = volume * Math.abs(2.0 * (dmToday / cm) - 1.0) * 100.0 * trend;
    }
    const _a: number = sp.betaFast;
    const _c: number = sp.kFast * vf;
    const _p = _a * emaFast;
    const _t = 134217729 * _a;
    const _ah = _t - (_t - _a);
    const _al = _a - _ah;
    const _t2 = 134217729 * emaFast;
    const _bh = _t2 - (_t2 - emaFast);
    const _bl = emaFast - _bh;
    const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
    const _th = _c + _p;
    const _z = _th - _c;
    const _tl = _c - (_th - _z) + (_p - _z);
    const _v = _tl + _pl;
    const _v2 = _v + _v;
    const term = 2 ** -1000;
    const _n = _p * _p > term;
    const _a2: number = sp.betaSlow;
    const _c2: number = sp.kSlow * vf;
    const _p2 = _a2 * emaSlow;
    const _t3 = 134217729 * _a2;
    const _ah2 = _t3 - (_t3 - _a2);
    const _al2 = _a2 - _ah2;
    const _t4 = 134217729 * emaSlow;
    const _bh2 = _t4 - (_t4 - emaSlow);
    const _bl2 = emaSlow - _bh2;
    const _pl2 = _ah2 * _bh2 - _p2 + _ah2 * _bl2 + _al2 * _bh2 + _al2 * _bl2;
    const _th2 = _c2 + _p2;
    const _z2 = _th2 - _c2;
    const _tl2 = _c2 - (_th2 - _z2) + (_p2 - _z2);
    const _v3 = _tl2 + _pl2;
    const _v2_2 = _v3 + _v3;
    const _n2 = _p2 * _p2 > term;
    const kvoValue = (_n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || emaFast === 0 ? _th : +fmaSlow(_a, emaFast, _c, _th, _tl, _pl)) - (_n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a2 === 0 || emaSlow === 0 ? _th2 : +fmaSlow(_a2, emaSlow, _c2, _th2, _tl2, _pl2));
    const _a3: number = sp.betaSignal;
    const _c3: number = sp.kSignal * kvoValue;
    const _p3 = _a3 * signalValue;
    const _t5 = 134217729 * _a3;
    const _ah3 = _t5 - (_t5 - _a3);
    const _al3 = _a3 - _ah3;
    const _t6 = 134217729 * signalValue;
    const _bh3 = _t6 - (_t6 - signalValue);
    const _bl3 = signalValue - _bh3;
    const _pl3 = _ah3 * _bh3 - _p3 + _ah3 * _bl3 + _al3 * _bh3 + _al3 * _bl3;
    const _th3 = _c3 + _p3;
    const _z3 = _th3 - _c3;
    const _tl3 = _c3 - (_th3 - _z3) + (_p3 - _z3);
    const _v4 = _tl3 + _pl3;
    const _v2_3 = _v4 + _v4;
    const _n3 = _p3 * _p3 > term;
    const signalValue2 = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a3 === 0 || signalValue === 0 ? _th3 : +fmaSlow(_a3, signalValue, _c3, _th3, _tl3, _pl3);
    if (out === undefined) {
      out = new KvoOut();
    }
    out.outKvo = kvoValue;
    out.outKvoSignal = signalValue2;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link KvoOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: KvoOut): KvoOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KVO value', 'KvoOut');
    }
    if (out === undefined) {
      out = new KvoOut();
    }
    out.outKvo = this.cur_outKVO;
    out.outKvoSignal = this.cur_outKVOSignal;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): KvoStream {
    const c = new KvoStream();
    c.kFast = this.kFast;
    c.kSlow = this.kSlow;
    c.kSignal = this.kSignal;
    c.betaFast = this.betaFast;
    c.betaSlow = this.betaSlow;
    c.betaSignal = this.betaSignal;
    c.prevHlc = this.prevHlc;
    c.prevDm = this.prevDm;
    c.emaFast = this.emaFast;
    c.emaSlow = this.emaSlow;
    c.cm = this.cm;
    c.prevTrend = this.prevTrend;
    c.signalValue = this.signalValue;
    c.cur_outKVO = this.cur_outKVO;
    c.cur_outKVOSignal = this.cur_outKVOSignal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one KVO bar, as `update`, `peek` and `value` return them. Passed
 * back to one of them, it is filled and returned again, so no result object is
 * created; it holds its values until the next call that writes it. A new one holds
 * `NaN`.
 */
export class KvoOut {
  /** Klinger Volume Oscillator. */
  outKvo: number = NaN;
  /** Trigger line, an exponential average of the oscillator. */
  outKvoSignal: number = NaN;
}

function kvoUpdateEvent(sp: KvoStream, high: number, low: number, close: number, volume: number, out?: KvoOut): KvoOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('KVO update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('KVO update', 'KvoOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close) || !Number.isFinite(volume)) {
    throw nonFiniteBar('KVO update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : !Number.isFinite(close) ? 'close' : 'volume');
  }
  kvoStepImpl(sp, high, low, close, volume);
  sp.left--;
  if (out === undefined) {
    out = new KvoOut();
  }
  out.outKvo = sp.cur_outKVO;
  out.outKvoSignal = sp.cur_outKVOSignal;
  return out;
}

function kvoStepImpl(sp: KvoStream, inHigh: number, inLow: number, inClose: number, inVolume: number): void {
  let vf = 0;
  let trend = 0;
  let hlc = inHigh + inLow + inClose;
  let dmToday = inHigh - inLow;
  if (hlc > sp.prevHlc) {
    trend = 1.0;
  } else if (hlc < sp.prevHlc) {
    trend = -1.0;
  } else {
    trend = sp.prevTrend;
  }
  if (trend !== sp.prevTrend) {
    sp.cm = sp.prevDm + dmToday;
  } else {
    sp.cm = sp.cm + dmToday;
  }
  if (sp.cm === 0.0) {
    vf = 0.0;
  } else {
    vf = inVolume * Math.abs(2.0 * (dmToday / sp.cm) - 1.0) * 100.0 * trend;
  }
  {
    const _a: number = sp.betaFast, _b: number = sp.emaFast, _c: number = sp.kFast * vf;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    sp.emaFast = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = sp.betaSlow, _b: number = sp.emaSlow, _c: number = sp.kSlow * vf;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    sp.emaSlow = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  let kvoValue = sp.emaFast - sp.emaSlow;
  {
    const _a: number = sp.betaSignal, _b: number = sp.signalValue, _c: number = sp.kSignal * kvoValue;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    sp.signalValue = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  sp.cur_outKVO = kvoValue;
  sp.cur_outKVOSignal = sp.signalValue;
  sp.prevHlc = hlc;
  sp.prevDm = dmToday;
  sp.prevTrend = trend;
}

function kvoOpenImpl(
  sp: KvoStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outKVO: Float64Array,
  outKVOSignal: Float64Array,
  outStride: number,
): RetCode {
  let kFast = 0;
  let kSlow = 0;
  let kSignal = 0;
  let betaFast = 0;
  let betaSlow = 0;
  let betaSignal = 0;
  let hlc = 0;
  let prevHlc = 0;
  let dmToday = 0;
  let prevDm = 0;
  let emaFast = 0;
  let emaSlow = 0;
  let cm = 0;
  let vf = 0;
  let trend = 0;
  let prevTrend = 0;
  let kvoValue = 0;
  let signalValue = 0;
  let lookbackTotal = 0;
  let today = 0;
  let outIdx = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length || inVolume.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 34;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 55;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 13;
  } else if (optInSignalPeriod < 2 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The C stream struct follows this order, and a bad one can stall every
   * streamed update without changing a value. prevHlc/prevDm and
   * emaFast/emaSlow are each stored as one 16-byte pair and must sit 16-byte
   * aligned in the struct; prevTrend keeps cm and signalValue apart so no
   * load spans two stores.
   */
  /* Stephen J. Klinger, "Identifying Trends With Volume Analysis", Technical
   * Analysis of Stocks & Commodities V15:12 (December 1997), with the 1997
   * factor |2*(dm/cm) - 1| (#484, form A).
   *
   *    trend = +1 if H+L+C rose, -1 if it fell, unchanged on a tie
   *    cm    = previous + current range on a trend change, else cm + range
   *    vf    = volume * |2*(dm/cm) - 1| * 100 * trend
   *
   * The committed corpus holds a single tie in H+L+C, and reading it any other
   * way moves KVO by up to 1e7 from the next bar on: the tie rule is gated by
   * a built series in test_kvo.c, not by the corpus.
   *
   * All three EMAs seed raw on the first volume force, not on an SMA as
   * TA_EMA does. Each k + beta pair must sum to exactly 1.0.
   */
  lookbackTotal = kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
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
  betaFast = (optInFastPeriod - 1) / (optInFastPeriod + 1);
  kFast = 1.0 - betaFast;
  if (betaFast < 0.5) {
    betaFast = 1.0 - kFast;
  }
  betaSlow = (optInSlowPeriod - 1) / (optInSlowPeriod + 1);
  kSlow = 1.0 - betaSlow;
  if (betaSlow < 0.5) {
    betaSlow = 1.0 - kSlow;
  }
  betaSignal = (optInSignalPeriod - 1) / (optInSignalPeriod + 1);
  kSignal = 1.0 - betaSignal;
  if (betaSignal < 0.5) {
    betaSignal = 1.0 - kSignal;
  }
  /* The anchor: only its H+L+C and range are read, and the trend starts at +1. */
  today = startIdx - lookbackTotal;
  prevHlc = inHigh[today] + inLow[today] + inClose[today];
  prevDm = inHigh[today] - inLow[today];
  prevTrend = 1.0;
  today = today + 1;
  /* The seed bar: cm opens on both ranges whatever the trend, and both
   * averages start at this volume force, so KVO and the trigger are exactly 0.
   */
  hlc = inHigh[today] + inLow[today] + inClose[today];
  dmToday = inHigh[today] - inLow[today];
  if (hlc > prevHlc) {
    trend = 1.0;
  } else if (hlc < prevHlc) {
    trend = -1.0;
  } else {
    trend = prevTrend;
  }
  cm = prevDm + dmToday;
  if (cm === 0.0) {
    vf = 0.0;
  } else {
    vf = inVolume[today] * Math.abs(2.0 * (dmToday / cm) - 1.0) * 100.0 * trend;
  }
  emaFast = vf;
  emaSlow = vf;
  kvoValue = emaFast - emaSlow;
  signalValue = kvoValue;
  prevHlc = hlc;
  prevDm = dmToday;
  prevTrend = trend;
  today = today + 1;
  while (today < startIdx) {
    hlc = inHigh[today] + inLow[today] + inClose[today];
    dmToday = inHigh[today] - inLow[today];
    if (hlc > prevHlc) {
      trend = 1.0;
    } else if (hlc < prevHlc) {
      trend = -1.0;
    } else {
      trend = prevTrend;
    }
    /* A branch, not a select: LLVM turns a select between the two stored
     * ranges into a select of their address, which serializes each streamed
     * update behind the previous one on ARM64.
     */
    if (trend !== prevTrend) {
      cm = prevDm + dmToday;
    } else {
      cm = cm + dmToday;
    }
    if (cm === 0.0) {
      vf = 0.0;
    } else {
      vf = inVolume[today] * Math.abs(2.0 * (dmToday / cm) - 1.0) * 100.0 * trend;
    }
    {
      const _a: number = betaFast, _b: number = emaFast, _c: number = kFast * vf;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      emaFast = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaSlow, _b: number = emaSlow, _c: number = kSlow * vf;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      emaSlow = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    kvoValue = emaFast - emaSlow;
    {
      const _a: number = betaSignal, _b: number = signalValue, _c: number = kSignal * kvoValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      signalValue = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    prevHlc = hlc;
    prevDm = dmToday;
    prevTrend = trend;
    today = today + 1;
  }
  outIdx = 0;
  while (today <= endIdx) {
    hlc = inHigh[today] + inLow[today] + inClose[today];
    dmToday = inHigh[today] - inLow[today];
    if (hlc > prevHlc) {
      trend = 1.0;
    } else if (hlc < prevHlc) {
      trend = -1.0;
    } else {
      trend = prevTrend;
    }
    if (trend !== prevTrend) {
      cm = prevDm + dmToday;
    } else {
      cm = cm + dmToday;
    }
    if (cm === 0.0) {
      vf = 0.0;
    } else {
      vf = inVolume[today] * Math.abs(2.0 * (dmToday / cm) - 1.0) * 100.0 * trend;
    }
    {
      const _a: number = betaFast, _b: number = emaFast, _c: number = kFast * vf;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      emaFast = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = betaSlow, _b: number = emaSlow, _c: number = kSlow * vf;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      emaSlow = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    kvoValue = emaFast - emaSlow;
    {
      const _a: number = betaSignal, _b: number = signalValue, _c: number = kSignal * kvoValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      signalValue = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    outKVO[((outIdx * outStride) | 0)] = kvoValue;
    outKVOSignal[((outIdx * outStride) | 0)] = signalValue;
    outIdx = outIdx + 1;
    prevHlc = hlc;
    prevDm = dmToday;
    prevTrend = trend;
    today = today + 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.kFast = kFast;
  sp.kSlow = kSlow;
  sp.kSignal = kSignal;
  sp.betaFast = betaFast;
  sp.betaSlow = betaSlow;
  sp.betaSignal = betaSignal;
  sp.prevHlc = prevHlc;
  sp.prevDm = prevDm;
  sp.emaFast = emaFast;
  sp.emaSlow = emaSlow;
  sp.cm = cm;
  sp.prevTrend = prevTrend;
  sp.signalValue = signalValue;
  sp.cur_outKVO = outKVO[(outNBElement.value - 1) * outStride];
  sp.cur_outKVOSignal = outKVOSignal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function kvoOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outKVO: Float64Array,
  outKVOSignal: Float64Array,
): KvoStream {
  const sp = KvoStream.of();
  const retCode = kvoOpenImpl(sp, core, inHigh, inLow, inClose, inVolume, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outKVO, outKVOSignal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('KVO openAndFill', inHigh.length, startIdx, kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('KVO openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  throw streamFailure('KVO openAndFill', retCode);
}

/** @internal */
export function kvoOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
): KvoStream {
  const sp = KvoStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outKVO = new Float64Array(1);
  const sink_outKVOSignal = new Float64Array(1);
  const retCode = kvoOpenImpl(sp, core, inHigh, inLow, inClose, inVolume, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, sink_outKVO, sink_outKVOSignal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('KVO open', inHigh.length, startIdx, kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('KVO open', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  throw streamFailure('KVO open', retCode);
}

/** @internal */
export function kvoOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  core: Core = Core.DEFAULT,
): KvoStream {
  optInFastPeriod = requireInt32('KVO open', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('KVO open', 'slowPeriod', optInSlowPeriod);
  optInSignalPeriod = requireInt32('KVO open', 'signalPeriod', optInSignalPeriod);
  requireArgument('KVO open', 'prices.high', inHigh);
  requireHistory('KVO open', 'prices.high', inHigh.length);
  requireArgument('KVO open', 'prices.low', inLow);
  requireArgument('KVO open', 'prices.close', inClose);
  requireArgument('KVO open', 'prices.volume', inVolume);
  requireHistoryLength('KVO open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('KVO open', 'prices.close', inClose.length, inHigh.length);
  requireHistoryLength('KVO open', 'prices.volume', inVolume.length, inHigh.length);
  return kvoOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), float64(inVolume), 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
}

/** @internal */
export function kvoOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outKVO: Float64Array,
  outKVOSignal: Float64Array,
  core: Core = Core.DEFAULT,
): KvoStream {
  optInFastPeriod = requireInt32('KVO openAndFill', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('KVO openAndFill', 'slowPeriod', optInSlowPeriod);
  optInSignalPeriod = requireInt32('KVO openAndFill', 'signalPeriod', optInSignalPeriod);
  requireArgument('KVO openAndFill', 'prices.high', inHigh);
  requireHistory('KVO openAndFill', 'prices.high', inHigh.length);
  requireArgument('KVO openAndFill', 'prices.low', inLow);
  requireArgument('KVO openAndFill', 'prices.close', inClose);
  requireArgument('KVO openAndFill', 'prices.volume', inVolume);
  const guardLookback = kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('KVO openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardOutLen = openFillCount('KVO openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('KVO openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('KVO openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireHistoryLength('KVO openAndFill', 'prices.volume', inVolume.length, inHigh.length);
  requireOutput('KVO openAndFill', 'outKvo', outKVO, guardOutLen, Float64Array);
  requireOutput('KVO openAndFill', 'outKvoSignal', outKVOSignal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  const inVolumeF64 = float64(inVolume);
  if (outKVO.buffer === inHighF64.buffer && outKVO.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'prices.high');
  }
  if (outKVO.buffer === inLowF64.buffer && outKVO.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'prices.low');
  }
  if (outKVO.buffer === inCloseF64.buffer && outKVO.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'prices.close');
  }
  if (outKVO.buffer === inVolumeF64.buffer && outKVO.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'prices.volume');
  }
  if (outKVOSignal.buffer === inHighF64.buffer && outKVOSignal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('KVO openAndFill', 'outKvoSignal', 'prices.high');
  }
  if (outKVOSignal.buffer === inLowF64.buffer && outKVOSignal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('KVO openAndFill', 'outKvoSignal', 'prices.low');
  }
  if (outKVOSignal.buffer === inCloseF64.buffer && outKVOSignal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('KVO openAndFill', 'outKvoSignal', 'prices.close');
  }
  if (outKVOSignal.buffer === inVolumeF64.buffer && outKVOSignal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('KVO openAndFill', 'outKvoSignal', 'prices.volume');
  }
  if (outKVO.buffer === outKVOSignal.buffer && outKVO.byteOffset === outKVOSignal.byteOffset) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'outKvoSignal');
  }
  if (guardOutLen > 0 && overlaps(outKVO, inHighF64)) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outKVO, inLowF64)) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outKVO, inCloseF64)) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outKVO, inVolumeF64)) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outKVOSignal, inHighF64)) {
    throw sharedMemory('KVO openAndFill', 'outKvoSignal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outKVOSignal, inLowF64)) {
    throw sharedMemory('KVO openAndFill', 'outKvoSignal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outKVOSignal, inCloseF64)) {
    throw sharedMemory('KVO openAndFill', 'outKvoSignal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outKVOSignal, inVolumeF64)) {
    throw sharedMemory('KVO openAndFill', 'outKvoSignal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outKVO, outKVOSignal)) {
    throw sharedMemory('KVO openAndFill', 'outKvo', 'outKvoSignal');
  }
  return kvoOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, inVolumeF64, 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, new MInteger(), new MInteger(), outKVO, outKVOSignal);
}

/**
 * Opens a live KVO stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link kvo} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series. `close`: Close price series.
 *   `volume`: Volume series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KvoOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `kvoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { kvoOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = kvoOpen({ high, low, close, volume }, {
 *   fastPeriod: 34,
 *   slowPeriod: 55,
 *   signalPeriod: 13,
 * });
 * const peeked = stream.peek(101.4, 99.1, 100.9, 12345); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9, 12345); // the bar closes
 * ```
 */
export function kvoOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: KvoOptions): KvoStream {
  requireArgument('KVO open', 'prices', prices);
  const o = kvoOptionsOf('KVO open', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('KVO open', o.core);
  return kvoOpenPositional(prices.high, prices.low, prices.close, prices.volume, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
}

/**
 * {@link kvoOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link kvo}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series. `close`: Close price series.
 *   `volume`: Volume series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link KvoOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link kvo} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `kvoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { kvoOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const {
 *   stream,
 *   begIdx,
 *   outKvo,
 *   outKvoSignal,
 * } = kvoOpenAndFill({ high, low, close, volume }, {
 *   fastPeriod: 34,
 *   slowPeriod: 55,
 *   signalPeriod: 13,
 * });
 * // outKvo[k] is the value at bar begIdx + k
 * ```
 */
export function kvoOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: KvoOptions): KvoResult & { stream: KvoStream } {
  requireArgument('KVO openAndFill', 'prices', prices);
  const o = kvoOptionsOf('KVO openAndFill', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('KVO openAndFill', o.core);
  const capacity = fillCapacity(kvoLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core), prices.high, prices.low, prices.close, prices.volume);
  const outKVO = o.outKvo === undefined ? new Float64Array(capacity) : o.outKvo;
  const outKVOSignal = o.outKvoSignal === undefined ? new Float64Array(capacity) : o.outKvoSignal;
  const stream = kvoOpenAndFillPositional(prices.high, prices.low, prices.close, prices.volume, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outKVO, outKVOSignal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outKvo: range.count === outKVO.length ? outKVO : outKVO.subarray(0, range.count), outKvoSignal: range.count === outKVOSignal.length ? outKVOSignal : outKVOSignal.subarray(0, range.count) };
}
