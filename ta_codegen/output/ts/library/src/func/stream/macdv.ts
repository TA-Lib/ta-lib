// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { atrLookbackPositional } from '../shared/atr.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, macdvLookbackPositional, macdvOptionsOf } from '../shared/macdv.ts';
import type { MacdvOptions, MacdvResult } from '../shared/macdv.ts';
import type { macdv } from '../batch/macdv.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MACDV stream: one value per closed bar, bit-identical to {@link macdv}
 * over the same series. Open it with {@link macdvOpen} or
 * {@link macdvOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/macdv](https://ta-lib.org/functions/macdv).
 */
export class MacdvStream {
  /** @internal */
  prevFast: number = 0;
  /** @internal */
  prevSlow: number = 0;
  /** @internal */
  prevATR: number = 0;
  /** @internal */
  prevSignal: number = 0;
  /** @internal */
  slowK: number = 0;
  /** @internal */
  fastK: number = 0;
  /** @internal */
  signalK: number = 0;
  /** @internal */
  slowBeta: number = 0;
  /** @internal */
  fastBeta: number = 0;
  /** @internal */
  signalBeta: number = 0;
  /** @internal */
  wAlpha: number = 0;
  /** @internal */
  wBeta: number = 0;
  /** @internal */
  periodScale: number = 0;
  /** @internal */
  lag1_inClose: number = 0;
  /** @internal */
  cur_outMACDV: number = 0;
  /** @internal */
  cur_outMACDVSignal: number = 0;
  /** @internal */
  cur_outMACDVHist: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): MacdvStream {
    return new MacdvStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link macdv} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MACDV advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link MacdvOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: MacdvOut): MacdvOut {
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !finite(high) || !finite(low) || !finite(close)) {
      return macdvUpdateEvent(this, high, low, close, out);
    }
    macdvStepImpl(this, high, low, close);
    this.left = (left - 1) | 0;
    if (out === undefined) {
      out = new MacdvOut();
    }
    out.outMacdv = this.cur_outMACDV;
    out.outMacdvSignal = this.cur_outMACDVSignal;
    out.outMacdvHist = this.cur_outMACDVHist;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link MacdvOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: MacdvOut): MacdvOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MACDV peek', 'MacdvOut');
    }
    const finite = Number.isFinite;
    if (!finite(high) || !finite(low) || !finite(close)) {
      throw nonFiniteBar('MACDV peek', !finite(high) ? 'high' : !finite(low) ? 'low' : 'close');
    }
    const sp = this;
    const prevATR = sp.prevATR;
    const prevFast = sp.prevFast;
    const prevSignal = sp.prevSignal;
    const prevSlow = sp.prevSlow;
    const tempCY = sp.lag1_inClose;
    let greatest = high - low;
    const abs = Math.abs;
    const val2 = abs(tempCY - high);
    if (val2 > greatest) {
      greatest = val2;
    }
    const val3 = abs(tempCY - low);
    if (val3 > greatest) {
      greatest = val3;
    }
    const _a: number = sp.wBeta;
    const _c: number = sp.wAlpha * greatest;
    const _p = _a * prevATR;
    const _t = 134217729 * _a;
    const _ah = _t - (_t - _a);
    const _al = _a - _ah;
    const _t2 = 134217729 * prevATR;
    const _bh = _t2 - (_t2 - prevATR);
    const _bl = prevATR - _bh;
    const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
    const _th = _c + _p;
    const _z = _th - _c;
    const _tl = _c - (_th - _z) + (_p - _z);
    const _v = _tl + _pl;
    const _v2 = _v + _v;
    const term = 2 ** -1000;
    const _n = _p * _p > term;
    const prevATR2 = _n && _pl === 0 ? _th : _n && abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || prevATR === 0 ? _th : +fmaSlow(_a, prevATR, _c, _th, _tl, _pl);
    const _a2: number = sp.fastBeta;
    const _c2: number = sp.fastK * close;
    const _p2 = _a2 * prevFast;
    const _t3 = 134217729 * _a2;
    const _ah2 = _t3 - (_t3 - _a2);
    const _al2 = _a2 - _ah2;
    const _t4 = 134217729 * prevFast;
    const _bh2 = _t4 - (_t4 - prevFast);
    const _bl2 = prevFast - _bh2;
    const _pl2 = _ah2 * _bh2 - _p2 + _ah2 * _bl2 + _al2 * _bh2 + _al2 * _bl2;
    const _th2 = _c2 + _p2;
    const _z2 = _th2 - _c2;
    const _tl2 = _c2 - (_th2 - _z2) + (_p2 - _z2);
    const _v3 = _tl2 + _pl2;
    const _v2_2 = _v3 + _v3;
    const _n2 = _p2 * _p2 > term;
    const prevFast2 = _n2 && _pl2 === 0 ? _th2 : _n2 && abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a2 === 0 || prevFast === 0 ? _th2 : +fmaSlow(_a2, prevFast, _c2, _th2, _tl2, _pl2);
    const _a3: number = sp.slowBeta;
    const _c3: number = sp.slowK * close;
    const _p3 = _a3 * prevSlow;
    const _t5 = 134217729 * _a3;
    const _ah3 = _t5 - (_t5 - _a3);
    const _al3 = _a3 - _ah3;
    const _t6 = 134217729 * prevSlow;
    const _bh3 = _t6 - (_t6 - prevSlow);
    const _bl3 = prevSlow - _bh3;
    const _pl3 = _ah3 * _bh3 - _p3 + _ah3 * _bl3 + _al3 * _bh3 + _al3 * _bl3;
    const _th3 = _c3 + _p3;
    const _z3 = _th3 - _c3;
    const _tl3 = _c3 - (_th3 - _z3) + (_p3 - _z3);
    const _v4 = _tl3 + _pl3;
    const _v2_3 = _v4 + _v4;
    const _n3 = _p3 * _p3 > term;
    const prevSlow2 = _n3 && _pl3 === 0 ? _th3 : _n3 && abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a3 === 0 || prevSlow === 0 ? _th3 : +fmaSlow(_a3, prevSlow, _c3, _th3, _tl3, _pl3);
    const spread = prevFast2 - prevSlow2;
    let bandScale = abs(prevFast2);
    const term2 = abs(prevSlow2);
    if (term2 > bandScale) {
      bandScale = term2;
    }
    const term3 = 0.00000000000001 * (bandScale * sp.periodScale);
    let lineValue = 0.0;
    if (!(abs(spread) <= term3) && !(abs(prevATR2) <= term3) && prevATR2 >= 2.2250738585072014e-308) {
      lineValue = spread / prevATR2 * 100.0;
    }
    const _a4: number = sp.signalBeta;
    const _c4: number = sp.signalK * lineValue;
    const _p4 = _a4 * prevSignal;
    const _t7 = 134217729 * _a4;
    const _ah4 = _t7 - (_t7 - _a4);
    const _al4 = _a4 - _ah4;
    const _t8 = 134217729 * prevSignal;
    const _bh4 = _t8 - (_t8 - prevSignal);
    const _bl4 = prevSignal - _bh4;
    const _pl4 = _ah4 * _bh4 - _p4 + _ah4 * _bl4 + _al4 * _bh4 + _al4 * _bl4;
    const _th4 = _c4 + _p4;
    const _z4 = _th4 - _c4;
    const _tl4 = _c4 - (_th4 - _z4) + (_p4 - _z4);
    const _v5 = _tl4 + _pl4;
    const _v2_4 = _v5 + _v5;
    const _n4 = _p4 * _p4 > term;
    const prevSignal2 = _n4 && _pl4 === 0 ? _th4 : _n4 && abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || _a4 === 0 || prevSignal === 0 ? _th4 : +fmaSlow(_a4, prevSignal, _c4, _th4, _tl4, _pl4);
    const cur_outMACDVHist = lineValue - prevSignal2;
    if (out === undefined) {
      out = new MacdvOut();
    }
    out.outMacdv = lineValue;
    out.outMacdvSignal = prevSignal2;
    out.outMacdvHist = cur_outMACDVHist;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link MacdvOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: MacdvOut): MacdvOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MACDV value', 'MacdvOut');
    }
    if (out === undefined) {
      out = new MacdvOut();
    }
    out.outMacdv = this.cur_outMACDV;
    out.outMacdvSignal = this.cur_outMACDVSignal;
    out.outMacdvHist = this.cur_outMACDVHist;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): MacdvStream {
    const c = new MacdvStream();
    c.prevFast = this.prevFast;
    c.prevSlow = this.prevSlow;
    c.prevATR = this.prevATR;
    c.prevSignal = this.prevSignal;
    c.slowK = this.slowK;
    c.fastK = this.fastK;
    c.signalK = this.signalK;
    c.slowBeta = this.slowBeta;
    c.fastBeta = this.fastBeta;
    c.signalBeta = this.signalBeta;
    c.wAlpha = this.wAlpha;
    c.wBeta = this.wBeta;
    c.periodScale = this.periodScale;
    c.lag1_inClose = this.lag1_inClose;
    c.cur_outMACDV = this.cur_outMACDV;
    c.cur_outMACDVSignal = this.cur_outMACDVSignal;
    c.cur_outMACDVHist = this.cur_outMACDVHist;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one MACDV bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class MacdvOut {
  /** Fast EMA minus slow EMA, divided by the Average True Range, times 100. */
  outMacdv: number = NaN;
  /** EMA of the MACD-V line. */
  outMacdvSignal: number = NaN;
  /** MACD-V minus signal line. */
  outMacdvHist: number = NaN;
}

function macdvUpdateEvent(sp: MacdvStream, high: number, low: number, close: number, out?: MacdvOut): MacdvOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MACDV update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('MACDV update', 'MacdvOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('MACDV update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  macdvStepImpl(sp, high, low, close);
  sp.left--;
  if (out === undefined) {
    out = new MacdvOut();
  }
  out.outMacdv = sp.cur_outMACDV;
  out.outMacdvSignal = sp.cur_outMACDVSignal;
  out.outMacdvHist = sp.cur_outMACDVHist;
  return out;
}

function macdvStepImpl(sp: MacdvStream, inHigh: number, inLow: number, inClose: number): void {
  const tempCY = sp.lag1_inClose;
  let greatest = inHigh - inLow;
  const abs = Math.abs;
  const val2 = abs(tempCY - inHigh);
  if (val2 > greatest) {
    greatest = val2;
  }
  const val3 = abs(tempCY - inLow);
  if (val3 > greatest) {
    greatest = val3;
  }
  const _a: number = sp.wBeta;
  const _b: number = sp.prevATR;
  const _c: number = sp.wAlpha * greatest;
  const _p = _a * _b;
  const _t = 134217729 * _a;
  const _ah = _t - (_t - _a);
  const _al = _a - _ah;
  const _t2 = 134217729 * _b;
  const _bh = _t2 - (_t2 - _b);
  const _bl = _b - _bh;
  const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
  const _th = _c + _p;
  const _z = _th - _c;
  const _tl = _c - (_th - _z) + (_p - _z);
  const _v = _tl + _pl;
  const _v2 = _v + _v;
  const term = 2 ** -1000;
  const _n = _p * _p > term;
  const prevATR = _n && _pl === 0 ? _th : _n && abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  sp.prevATR = prevATR;
  const _a2: number = sp.fastBeta;
  const _b2: number = sp.prevFast;
  const _c2: number = sp.fastK * inClose;
  const _p2 = _a2 * _b2;
  const _t3 = 134217729 * _a2;
  const _ah2 = _t3 - (_t3 - _a2);
  const _al2 = _a2 - _ah2;
  const _t4 = 134217729 * _b2;
  const _bh2 = _t4 - (_t4 - _b2);
  const _bl2 = _b2 - _bh2;
  const _pl2 = _ah2 * _bh2 - _p2 + _ah2 * _bl2 + _al2 * _bh2 + _al2 * _bl2;
  const _th2 = _c2 + _p2;
  const _z2 = _th2 - _c2;
  const _tl2 = _c2 - (_th2 - _z2) + (_p2 - _z2);
  const _v3 = _tl2 + _pl2;
  const _v2_2 = _v3 + _v3;
  const _n2 = _p2 * _p2 > term;
  const prevFast = _n2 && _pl2 === 0 ? _th2 : _n2 && abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a2 === 0 || _b2 === 0 ? _th2 : +fmaSlow(_a2, _b2, _c2, _th2, _tl2, _pl2);
  sp.prevFast = prevFast;
  const _a3: number = sp.slowBeta;
  const _b3: number = sp.prevSlow;
  const _c3: number = sp.slowK * inClose;
  const _p3 = _a3 * _b3;
  const _t5 = 134217729 * _a3;
  const _ah3 = _t5 - (_t5 - _a3);
  const _al3 = _a3 - _ah3;
  const _t6 = 134217729 * _b3;
  const _bh3 = _t6 - (_t6 - _b3);
  const _bl3 = _b3 - _bh3;
  const _pl3 = _ah3 * _bh3 - _p3 + _ah3 * _bl3 + _al3 * _bh3 + _al3 * _bl3;
  const _th3 = _c3 + _p3;
  const _z3 = _th3 - _c3;
  const _tl3 = _c3 - (_th3 - _z3) + (_p3 - _z3);
  const _v4 = _tl3 + _pl3;
  const _v2_3 = _v4 + _v4;
  const _n3 = _p3 * _p3 > term;
  const prevSlow = _n3 && _pl3 === 0 ? _th3 : _n3 && abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a3 === 0 || _b3 === 0 ? _th3 : +fmaSlow(_a3, _b3, _c3, _th3, _tl3, _pl3);
  sp.prevSlow = prevSlow;
  const spread = prevFast - prevSlow;
  let bandScale = abs(prevFast);
  const term2 = abs(prevSlow);
  if (term2 > bandScale) {
    bandScale = term2;
  }
  const term3 = 0.00000000000001 * (bandScale * sp.periodScale);
  let lineValue = 0.0;
  if (!(abs(spread) <= term3) && !(abs(prevATR) <= term3) && prevATR >= 2.2250738585072014e-308) {
    lineValue = spread / prevATR * 100.0;
  }
  const _a4: number = sp.signalBeta;
  const _b4: number = sp.prevSignal;
  const _c4: number = sp.signalK * lineValue;
  const _p4 = _a4 * _b4;
  const _t7 = 134217729 * _a4;
  const _ah4 = _t7 - (_t7 - _a4);
  const _al4 = _a4 - _ah4;
  const _t8 = 134217729 * _b4;
  const _bh4 = _t8 - (_t8 - _b4);
  const _bl4 = _b4 - _bh4;
  const _pl4 = _ah4 * _bh4 - _p4 + _ah4 * _bl4 + _al4 * _bh4 + _al4 * _bl4;
  const _th4 = _c4 + _p4;
  const _z4 = _th4 - _c4;
  const _tl4 = _c4 - (_th4 - _z4) + (_p4 - _z4);
  const _v5 = _tl4 + _pl4;
  const _v2_4 = _v5 + _v5;
  const _n4 = _p4 * _p4 > term;
  const prevSignal = _n4 && _pl4 === 0 ? _th4 : _n4 && abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || _a4 === 0 || _b4 === 0 ? _th4 : +fmaSlow(_a4, _b4, _c4, _th4, _tl4, _pl4);
  sp.prevSignal = prevSignal;
  sp.cur_outMACDV = lineValue;
  sp.cur_outMACDVSignal = prevSignal;
  sp.cur_outMACDVHist = lineValue - prevSignal;
  sp.lag1_inClose = inClose;
}

function macdvOpenImpl(
  sp: MacdvStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMACDV: Float64Array,
  outMACDVSignal: Float64Array,
  outMACDVHist: Float64Array,
  outStride: number,
): RetCode {
  let prevFast = 0;
  let prevSlow = 0;
  let prevATR = 0;
  let prevSignal = 0;
  let lineValue = 0;
  let tempReal = 0;
  let slowK = 0;
  let fastK = 0;
  let signalK = 0;
  let slowBeta = 0;
  let fastBeta = 0;
  let signalBeta = 0;
  let wAlpha = 0;
  let wBeta = 0;
  let periodTotal = 0;
  let val2 = 0;
  let val3 = 0;
  let greatest = 0;
  let spread = 0;
  let bandScale = 0;
  let periodScale = 0;
  let tempCY = 0;
  let tempLT = 0;
  let tempHT = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let tempInteger = 0;
  let lookbackTotal = 0;
  let lookbackSignal = 0;
  let lookbackSlow = 0;
  let lookbackFast = 0;
  let lookbackATR = 0;
  let lineIdx = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 12;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 26;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 9;
  } else if (optInSignalPeriod < 1 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Make sure slow is really slower than
   * the fast period! if not, swap...
   */
  if (optInSlowPeriod < optInFastPeriod) {
    /* swap */
    tempInteger = optInSlowPeriod;
    optInSlowPeriod = optInFastPeriod;
    optInFastPeriod = tempInteger;
  }
  /* macd.c's k and beta for the three EMA. */
  slowBeta = (optInSlowPeriod - 1) / (optInSlowPeriod + 1);
  slowK = 1.0 - slowBeta;
  if (slowBeta < 0.5) {
    slowBeta = 1.0 - slowK;
  }
  fastBeta = (optInFastPeriod - 1) / (optInFastPeriod + 1);
  fastK = 1.0 - fastBeta;
  if (fastBeta < 0.5) {
    fastBeta = 1.0 - fastK;
  }
  /* At a signal period of 1 the recursion, with a beta of 0.0 and a k of 1.0,
   * returns its input: the signal IS the MACD-V line and the histogram is
   * exactly zero. It would lose the sign of a -0.0, which macd.c guards
   * against; here the line is one only when the division underflows.
   */
  signalBeta = (optInSignalPeriod - 1) / (optInSignalPeriod + 1);
  signalK = 1.0 - signalBeta;
  if (signalBeta < 0.5) {
    signalBeta = 1.0 - signalK;
  }
  /* atr.c's Wilder coefficients: wAlpha derived FROM wBeta, never the
   * reverse, so that the pair is the one TA_ATR runs.
   */
  wBeta = (optInSlowPeriod - 1) / optInSlowPeriod;
  wAlpha = 1.0 - wBeta;
  /* An EMA of a constant can settle short of it by a number of ulps that
   * grows in proportion to the period.
   */
  periodScale = (optInSlowPeriod + 1);
  lookbackSignal = emaLookbackPositional(optInSignalPeriod, core);
  lookbackSlow = emaLookbackPositional(optInSlowPeriod, core);
  lookbackFast = emaLookbackPositional(optInFastPeriod, core);
  lookbackATR = atrLookbackPositional(optInSlowPeriod, core);
  lookbackTotal = macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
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
  /* Everything is computed in a single lockstep pass: each bar advances the
   * fast EMA, the slow EMA and the Average True Range, the scaled quotient
   * is the MACD-V line, and each line value is immediately fed into the
   * signal EMA. No temporary buffers.
   *
   * The arithmetic order below is the bit-exactness contract with
   * TA_MACD and TA_ATR (do not reorder or fuse operations):
   *  - EMA recursion: k*x + beta*prev. Each pair must sum to
   *    exactly 1.0, or a flat input drifts off its level.
   *  - True Range: start from high-low, then compare/replace with the two
   *    previous-close distances, in that order; Wilder smoothing in ONE
   *    statement.
   *  - Each recursion's default seed is the sum of its first 'period' inputs,
   *    accumulated from 0.0 in input order, divided by the period. The
   *    signal EMA's is formed the same way from the first 'signal period'
   *    line values.
   *  - The line is the spread divided by the Average True Range, then
   *    scaled: what a caller dividing TA_MACD by TA_ATR computes.
   *
   * In-place (an output == an input) is supported: outputs at [outIdx] are
   * written only after every input at or before bar startIdx+outIdx was
   * read, and the previous close is re-read from the input one bar back,
   * which no output store has reached.
   */
  /* Each leg is seeded where the shipped function seeds it and warmed up to
   * lineIdx, the first MACD-V line bar, so each is the shipped function
   * entered at that bar and nothing here over-warms the shorter one: a caller
   * who wants a leg converged sets that function's unstable period, exactly
   * as when calling it directly.
   */
  lineIdx = startIdx - lookbackSignal;
  /* The first-bar seed does not move with startIdx: both EMA start on
   * inClose[0], the signal EMA on the first line value of the call.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevSlow = inClose[0];
    prevFast = inClose[0];
    today = 1;
    while (today <= lineIdx) {
      tempReal = inClose[today++];
      {
        const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevFast = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevSlow = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
  } else {
    /* Slow EMA. */
    today = lineIdx - lookbackSlow;
    tempReal = 0.0;
    i = optInSlowPeriod;
    while (i-- > 0) {
      tempReal += inClose[today++];
    }
    prevSlow = tempReal / optInSlowPeriod;
    while (today <= lineIdx) {
      tempReal = inClose[today++];
      {
        const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevSlow = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
    /* Fast EMA. */
    today = lineIdx - lookbackFast;
    tempReal = 0.0;
    i = optInFastPeriod;
    while (i-- > 0) {
      tempReal += inClose[today++];
    }
    prevFast = tempReal / optInFastPeriod;
    while (today <= lineIdx) {
      tempReal = inClose[today++];
      {
        const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevFast = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
  }
  /* Average True Range: the first True Range consumes a previous close. */
  today = lineIdx - lookbackATR + 1;
  periodTotal = 0.0;
  i = optInSlowPeriod;
  while (i-- > 0) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    periodTotal += greatest;
    today += 1;
  }
  prevATR = periodTotal / optInSlowPeriod;
  while (today <= lineIdx) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    {
      const _a: number = wBeta, _b: number = prevATR, _c: number = wAlpha * greatest;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevATR = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  /* Without price movement the line answers its neutral point, 0.0 (#570).
   * In a flat run the Wilder average only decays, to a subnormal floor,
   * while the spread stalls at the EMAs' rounding residue, so an exact test
   * lets their quotient grow until it overflows. Both are therefore tested
   * against the EMAs' own magnitude times the residue's period factor: that
   * also bounds |line| for any finite input, which a scale taken from the
   * close cannot, since a close may lie outside its bar and be zero.
   */
  spread = prevFast - prevSlow;
  bandScale = Math.abs(prevFast);
  if (Math.abs(prevSlow) > bandScale) {
    bandScale = Math.abs(prevSlow);
  }
  bandScale = bandScale * periodScale;
  lineValue = 0.0;
  if (!(Math.abs(spread) <= 0.00000000000001 * (bandScale)) && !(Math.abs(prevATR) <= 0.00000000000001 * (bandScale)) && prevATR >= 2.2250738585072014e-308) {
    lineValue = spread / prevATR * 100.0;
  }
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevSignal = lineValue;
  } else {
    /* Seed the signal EMA with a simple average of the first 'signal period'
     * line values, accumulated as they are produced.
     */
    prevSignal = 0.0;
    prevSignal += lineValue;
    i = optInSignalPeriod - 1;
    while (i-- > 0) {
      tempLT = inLow[today];
      tempHT = inHigh[today];
      tempCY = inClose[today - 1];
      tempReal = inClose[today];
      greatest = tempHT - tempLT;
      /* val1 */
      val2 = Math.abs(tempCY - tempHT);
      if (val2 > greatest) {
        greatest = val2;
      }
      val3 = Math.abs(tempCY - tempLT);
      if (val3 > greatest) {
        greatest = val3;
      }
      {
        const _a: number = wBeta, _b: number = prevATR, _c: number = wAlpha * greatest;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevATR = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevFast = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevSlow = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      spread = prevFast - prevSlow;
      bandScale = Math.abs(prevFast);
      if (Math.abs(prevSlow) > bandScale) {
        bandScale = Math.abs(prevSlow);
      }
      bandScale = bandScale * periodScale;
      lineValue = 0.0;
      if (!(Math.abs(spread) <= 0.00000000000001 * (bandScale)) && !(Math.abs(prevATR) <= 0.00000000000001 * (bandScale)) && prevATR >= 2.2250738585072014e-308) {
        lineValue = spread / prevATR * 100.0;
      }
      prevSignal += lineValue;
      today += 1;
    }
    prevSignal = prevSignal / optInSignalPeriod;
  }
  /* Advance everything in lockstep through the unstable period of the
   * signal EMA, up to the first output bar.
   */
  while (today <= startIdx) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    tempReal = inClose[today];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    {
      const _a: number = wBeta, _b: number = prevATR, _c: number = wAlpha * greatest;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevATR = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevFast = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevSlow = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    spread = prevFast - prevSlow;
    bandScale = Math.abs(prevFast);
    if (Math.abs(prevSlow) > bandScale) {
      bandScale = Math.abs(prevSlow);
    }
    bandScale = bandScale * periodScale;
    lineValue = 0.0;
    if (!(Math.abs(spread) <= 0.00000000000001 * (bandScale)) && !(Math.abs(prevATR) <= 0.00000000000001 * (bandScale)) && prevATR >= 2.2250738585072014e-308) {
      lineValue = spread / prevATR * 100.0;
    }
    {
      const _a: number = signalBeta, _b: number = prevSignal, _c: number = signalK * lineValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevSignal = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  /* Stable zone: keep advancing in lockstep and write the three outputs. */
  outMACDV[((0 * outStride) | 0)] = lineValue;
  outMACDVSignal[((0 * outStride) | 0)] = prevSignal;
  outMACDVHist[((0 * outStride) | 0)] = lineValue - prevSignal;
  outIdx = 1;
  while (today <= endIdx) {
    tempLT = inLow[today];
    tempHT = inHigh[today];
    tempCY = inClose[today - 1];
    tempReal = inClose[today];
    greatest = tempHT - tempLT;
    /* val1 */
    val2 = Math.abs(tempCY - tempHT);
    if (val2 > greatest) {
      greatest = val2;
    }
    val3 = Math.abs(tempCY - tempLT);
    if (val3 > greatest) {
      greatest = val3;
    }
    {
      const _a: number = wBeta, _b: number = prevATR, _c: number = wAlpha * greatest;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevATR = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = fastBeta, _b: number = prevFast, _c: number = fastK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevFast = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = slowBeta, _b: number = prevSlow, _c: number = slowK * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevSlow = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    spread = prevFast - prevSlow;
    bandScale = Math.abs(prevFast);
    if (Math.abs(prevSlow) > bandScale) {
      bandScale = Math.abs(prevSlow);
    }
    bandScale = bandScale * periodScale;
    lineValue = 0.0;
    if (!(Math.abs(spread) <= 0.00000000000001 * (bandScale)) && !(Math.abs(prevATR) <= 0.00000000000001 * (bandScale)) && prevATR >= 2.2250738585072014e-308) {
      lineValue = spread / prevATR * 100.0;
    }
    {
      const _a: number = signalBeta, _b: number = prevSignal, _c: number = signalK * lineValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevSignal = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    outMACDV[((outIdx * outStride) | 0)] = lineValue;
    outMACDVSignal[((outIdx * outStride) | 0)] = prevSignal;
    outMACDVHist[((outIdx * outStride) | 0)] = lineValue - prevSignal;
    outIdx += 1;
    today += 1;
  }
  /* All done! Indicate the output limits and return success. */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.prevFast = prevFast;
  sp.prevSlow = prevSlow;
  sp.prevATR = prevATR;
  sp.prevSignal = prevSignal;
  sp.slowK = slowK;
  sp.fastK = fastK;
  sp.signalK = signalK;
  sp.slowBeta = slowBeta;
  sp.fastBeta = fastBeta;
  sp.signalBeta = signalBeta;
  sp.wAlpha = wAlpha;
  sp.wBeta = wBeta;
  sp.periodScale = periodScale;
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.cur_outMACDV = outMACDV[(outNBElement.value - 1) * outStride];
  sp.cur_outMACDVSignal = outMACDVSignal[(outNBElement.value - 1) * outStride];
  sp.cur_outMACDVHist = outMACDVHist[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function macdvOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMACDV: Float64Array,
  outMACDVSignal: Float64Array,
  outMACDVHist: Float64Array,
): MacdvStream {
  const sp = MacdvStream.of();
  const retCode = macdvOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outMACDV, outMACDVSignal, outMACDVHist, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MACDV openAndFill', inHigh.length, startIdx, macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('MACDV openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  throw streamFailure('MACDV openAndFill', retCode);
}

/** @internal */
export function macdvOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
): MacdvStream {
  const sp = MacdvStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outMACDV = new Float64Array(1);
  const sink_outMACDVSignal = new Float64Array(1);
  const sink_outMACDVHist = new Float64Array(1);
  const retCode = macdvOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, sink_outMACDV, sink_outMACDVSignal, sink_outMACDVHist, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MACDV open', inHigh.length, startIdx, macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core) < 0) {
    throw rejectedParams('MACDV open', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  throw streamFailure('MACDV open', retCode);
}

/** @internal */
export function macdvOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  core: Core = Core.DEFAULT,
): MacdvStream {
  optInFastPeriod = requireInt32('MACDV open', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('MACDV open', 'slowPeriod', optInSlowPeriod);
  optInSignalPeriod = requireInt32('MACDV open', 'signalPeriod', optInSignalPeriod);
  requireArgument('MACDV open', 'prices.high', inHigh);
  requireHistory('MACDV open', 'prices.high', inHigh.length);
  requireArgument('MACDV open', 'prices.low', inLow);
  requireArgument('MACDV open', 'prices.close', inClose);
  requireHistoryLength('MACDV open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('MACDV open', 'prices.close', inClose.length, inHigh.length);
  return macdvOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
}

/** @internal */
export function macdvOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outMACDV: Float64Array,
  outMACDVSignal: Float64Array,
  outMACDVHist: Float64Array,
  core: Core = Core.DEFAULT,
): MacdvStream {
  optInFastPeriod = requireInt32('MACDV openAndFill', 'fastPeriod', optInFastPeriod);
  optInSlowPeriod = requireInt32('MACDV openAndFill', 'slowPeriod', optInSlowPeriod);
  optInSignalPeriod = requireInt32('MACDV openAndFill', 'signalPeriod', optInSignalPeriod);
  requireArgument('MACDV openAndFill', 'prices.high', inHigh);
  requireHistory('MACDV openAndFill', 'prices.high', inHigh.length);
  requireArgument('MACDV openAndFill', 'prices.low', inLow);
  requireArgument('MACDV openAndFill', 'prices.close', inClose);
  const guardLookback = macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MACDV openAndFill', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardOutLen = openFillCount('MACDV openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('MACDV openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('MACDV openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('MACDV openAndFill', 'outMacdv', outMACDV, guardOutLen, Float64Array);
  requireOutput('MACDV openAndFill', 'outMacdvSignal', outMACDVSignal, guardOutLen, Float64Array);
  requireOutput('MACDV openAndFill', 'outMacdvHist', outMACDVHist, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outMACDV.buffer === inHighF64.buffer && outMACDV.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'prices.high');
  }
  if (outMACDV.buffer === inLowF64.buffer && outMACDV.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'prices.low');
  }
  if (outMACDV.buffer === inCloseF64.buffer && outMACDV.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'prices.close');
  }
  if (outMACDVSignal.buffer === inHighF64.buffer && outMACDVSignal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvSignal', 'prices.high');
  }
  if (outMACDVSignal.buffer === inLowF64.buffer && outMACDVSignal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvSignal', 'prices.low');
  }
  if (outMACDVSignal.buffer === inCloseF64.buffer && outMACDVSignal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvSignal', 'prices.close');
  }
  if (outMACDVHist.buffer === inHighF64.buffer && outMACDVHist.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvHist', 'prices.high');
  }
  if (outMACDVHist.buffer === inLowF64.buffer && outMACDVHist.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvHist', 'prices.low');
  }
  if (outMACDVHist.buffer === inCloseF64.buffer && outMACDVHist.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvHist', 'prices.close');
  }
  if (outMACDV.buffer === outMACDVSignal.buffer && outMACDV.byteOffset === outMACDVSignal.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'outMacdvSignal');
  }
  if (outMACDV.buffer === outMACDVHist.buffer && outMACDV.byteOffset === outMACDVHist.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'outMacdvHist');
  }
  if (outMACDVSignal.buffer === outMACDVHist.buffer && outMACDVSignal.byteOffset === outMACDVHist.byteOffset) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvSignal', 'outMacdvHist');
  }
  if (guardOutLen > 0 && overlaps(outMACDV, inHighF64)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outMACDV, inLowF64)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outMACDV, inCloseF64)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outMACDVSignal, inHighF64)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvSignal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outMACDVSignal, inLowF64)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvSignal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outMACDVSignal, inCloseF64)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvSignal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outMACDVHist, inHighF64)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvHist', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outMACDVHist, inLowF64)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvHist', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outMACDVHist, inCloseF64)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvHist', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outMACDV, outMACDVSignal)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'outMacdvSignal');
  }
  if (guardOutLen > 0 && overlaps(outMACDV, outMACDVHist)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdv', 'outMacdvHist');
  }
  if (guardOutLen > 0 && overlaps(outMACDVSignal, outMACDVHist)) {
    throw sharedMemory('MACDV openAndFill', 'outMacdvSignal', 'outMacdvHist');
  }
  return macdvOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, new MInteger(), new MInteger(), outMACDV, outMACDVSignal, outMACDVHist);
}

/**
 * Opens a live MACDV stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link macdv} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MacdvOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `macdvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { macdvOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = macdvOpen({ high, low, close }, {
 *   fastPeriod: 12,
 *   slowPeriod: 26,
 *   signalPeriod: 9,
 * });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function macdvOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MacdvOptions): MacdvStream {
  requireArgument('MACDV open', 'prices', prices);
  const o = macdvOptionsOf('MACDV open', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MACDV open', o.core);
  return macdvOpenPositional(prices.high, prices.low, prices.close, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
}

/**
 * {@link macdvOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link macdv}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MacdvOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link macdv} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `macdvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { macdvOpenAndFill } from 'ta-lib';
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
 *   outMacdv,
 *   outMacdvSignal,
 *   outMacdvHist,
 * } = macdvOpenAndFill({ high, low, close }, {
 *   fastPeriod: 12,
 *   slowPeriod: 26,
 *   signalPeriod: 9,
 * });
 * // outMacdv[k] is the value at bar begIdx + k
 * ```
 */
export function macdvOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: MacdvOptions): MacdvResult & { stream: MacdvStream } {
  requireArgument('MACDV openAndFill', 'prices', prices);
  const o = macdvOptionsOf('MACDV openAndFill', options);
  const optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  const optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  const optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MACDV openAndFill', o.core);
  const capacity = fillCapacity(macdvLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core), prices.high, prices.low, prices.close);
  const outMACDV = o.outMacdv === undefined ? new Float64Array(capacity) : o.outMacdv;
  const outMACDVSignal = o.outMacdvSignal === undefined ? new Float64Array(capacity) : o.outMacdvSignal;
  const outMACDVHist = o.outMacdvHist === undefined ? new Float64Array(capacity) : o.outMacdvHist;
  const stream = macdvOpenAndFillPositional(prices.high, prices.low, prices.close, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outMACDV, outMACDVSignal, outMACDVHist, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outMacdv: range.count === outMACDV.length ? outMACDV : outMACDV.subarray(0, range.count), outMacdvSignal: range.count === outMACDVSignal.length ? outMACDVSignal : outMACDVSignal.subarray(0, range.count), outMacdvHist: range.count === outMACDVHist.length ? outMACDVHist : outMACDVHist.subarray(0, range.count) };
}
