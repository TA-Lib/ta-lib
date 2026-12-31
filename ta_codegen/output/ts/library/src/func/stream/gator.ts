// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { rmaLookbackPositional } from '../shared/rma.ts';
import { PARAM_RANGES, gatorLookbackPositional, gatorOptionsOf } from '../shared/gator.ts';
import type { GatorOptions, GatorResult } from '../shared/gator.ts';
import type { gator } from '../batch/gator.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live GATOR stream: one value per closed bar, bit-identical to {@link gator}
 * over the same series. Open it with {@link gatorOpen} or
 * {@link gatorOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/gator](https://ta-lib.org/functions/gator).
 */
export class GatorStream {
  /** @internal */
  lateUpper: number = 0;
  /** @internal */
  lateUpperAlpha: number = 0;
  /** @internal */
  lateUpperBeta: number = 0;
  /** @internal */
  nowUpper: number = 0;
  /** @internal */
  nowUpperAlpha: number = 0;
  /** @internal */
  nowUpperBeta: number = 0;
  /** @internal */
  lateLower: number = 0;
  /** @internal */
  lateLowerAlpha: number = 0;
  /** @internal */
  lateLowerBeta: number = 0;
  /** @internal */
  nowLower: number = 0;
  /** @internal */
  nowLowerAlpha: number = 0;
  /** @internal */
  nowLowerBeta: number = 0;
  /** @internal */
  ringPos_lateLowerIdx: number = 0;
  /** @internal */
  ringCap_lateLowerIdx: number = 0;
  /** @internal */
  ring_lateLowerIdx_derived: Float64Array = new Float64Array(1);
  /** @internal */
  ringPos_lateUpperIdx: number = 0;
  /** @internal */
  ringCap_lateUpperIdx: number = 0;
  /** @internal */
  ring_lateUpperIdx_derived: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outUpper: number = 0;
  /** @internal */
  cur_outLower: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): GatorStream {
    return new GatorStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link gator} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('GATOR advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link GatorOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, out?: GatorOut): GatorOut {
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !finite(high) || !finite(low)) {
      return gatorUpdateEvent(this, high, low, out);
    }
    gatorStepImpl(this, high, low);
    this.left = (left - 1) | 0;
    if (out === undefined) {
      out = new GatorOut();
    }
    out.outUpper = this.cur_outUpper;
    out.outLower = this.cur_outLower;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link GatorOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, out?: GatorOut): GatorOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('GATOR peek', 'GatorOut');
    }
    const finite = Number.isFinite;
    if (!finite(high) || !finite(low)) {
      throw nonFiniteBar('GATOR peek', !finite(high) ? 'high' : 'low');
    }
    const sp = this;
    const lateLower = sp.lateLower;
    const lateUpper = sp.lateUpper;
    const nowLower = sp.nowLower;
    const nowUpper = sp.nowUpper;
    let pkSlot0 = -1;
    let pkSlot1 = -1;
    let pkVal0 = 0;
    if (sp.ringCap_lateLowerIdx === 0) {
      pkSlot0 = 0;
      pkVal0 = (high + low) / 2.0;
    }
    let pkVal1 = 0;
    if (sp.ringCap_lateUpperIdx === 0) {
      pkSlot1 = 0;
      pkVal1 = (high + low) / 2.0;
    }
    const _a: number = sp.lateUpperBeta;
    const ringPos_lateUpperIdx = sp.ringPos_lateUpperIdx;
    const _c: number = sp.lateUpperAlpha * (ringPos_lateUpperIdx !== pkSlot1 ? sp.ring_lateUpperIdx_derived[ringPos_lateUpperIdx] : pkVal1);
    const _p = _a * lateUpper;
    const _t = 134217729 * _a;
    const _ah = _t - (_t - _a);
    const _al = _a - _ah;
    const _t2 = 134217729 * lateUpper;
    const _bh = _t2 - (_t2 - lateUpper);
    const _bl = lateUpper - _bh;
    const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
    const _th = _c + _p;
    const _z = _th - _c;
    const _tl = _c - (_th - _z) + (_p - _z);
    const _v = _tl + _pl;
    const _v2 = _v + _v;
    const term = 2 ** -1000;
    const _n = _p * _p > term;
    const _a2: number = sp.lateLowerBeta;
    const ringPos_lateLowerIdx = sp.ringPos_lateLowerIdx;
    const _c2: number = sp.lateLowerAlpha * (ringPos_lateLowerIdx !== pkSlot0 ? sp.ring_lateLowerIdx_derived[ringPos_lateLowerIdx] : pkVal0);
    const _p2 = _a2 * lateLower;
    const _t3 = 134217729 * _a2;
    const _ah2 = _t3 - (_t3 - _a2);
    const _al2 = _a2 - _ah2;
    const _t4 = 134217729 * lateLower;
    const _bh2 = _t4 - (_t4 - lateLower);
    const _bl2 = lateLower - _bh2;
    const _pl2 = _ah2 * _bh2 - _p2 + _ah2 * _bl2 + _al2 * _bh2 + _al2 * _bl2;
    const _th2 = _c2 + _p2;
    const _z2 = _th2 - _c2;
    const _tl2 = _c2 - (_th2 - _z2) + (_p2 - _z2);
    const _v3 = _tl2 + _pl2;
    const _v2_2 = _v3 + _v3;
    const _n2 = _p2 * _p2 > term;
    const lateLower2 = _n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a2 === 0 || lateLower === 0 ? _th2 : +fmaSlow(_a2, lateLower, _c2, _th2, _tl2, _pl2);
    const medianPrice = (high + low) / 2.0;
    const _a3: number = sp.nowUpperBeta;
    const _c3: number = sp.nowUpperAlpha * medianPrice;
    const _p3 = _a3 * nowUpper;
    const _t5 = 134217729 * _a3;
    const _ah3 = _t5 - (_t5 - _a3);
    const _al3 = _a3 - _ah3;
    const _t6 = 134217729 * nowUpper;
    const _bh3 = _t6 - (_t6 - nowUpper);
    const _bl3 = nowUpper - _bh3;
    const _pl3 = _ah3 * _bh3 - _p3 + _ah3 * _bl3 + _al3 * _bh3 + _al3 * _bl3;
    const _th3 = _c3 + _p3;
    const _z3 = _th3 - _c3;
    const _tl3 = _c3 - (_th3 - _z3) + (_p3 - _z3);
    const _v4 = _tl3 + _pl3;
    const _v2_3 = _v4 + _v4;
    const _n3 = _p3 * _p3 > term;
    const _a4: number = sp.nowLowerBeta;
    const _c4: number = sp.nowLowerAlpha * medianPrice;
    const _p4 = _a4 * nowLower;
    const _t7 = 134217729 * _a4;
    const _ah4 = _t7 - (_t7 - _a4);
    const _al4 = _a4 - _ah4;
    const _t8 = 134217729 * nowLower;
    const _bh4 = _t8 - (_t8 - nowLower);
    const _bl4 = nowLower - _bh4;
    const _pl4 = _ah4 * _bh4 - _p4 + _ah4 * _bl4 + _al4 * _bh4 + _al4 * _bl4;
    const _th4 = _c4 + _p4;
    const _z4 = _th4 - _c4;
    const _tl4 = _c4 - (_th4 - _z4) + (_p4 - _z4);
    const _v5 = _tl4 + _pl4;
    const _v2_4 = _v5 + _v5;
    const _n4 = _p4 * _p4 > term;
    const nowLower2 = _n4 && _pl4 === 0 ? _th4 : _n4 && Math.abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || _a4 === 0 || nowLower === 0 ? _th4 : +fmaSlow(_a4, nowLower, _c4, _th4, _tl4, _pl4);
    const abs = Math.abs;
    const cur_outUpper = abs((_n && _pl === 0 ? _th : _n && abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || lateUpper === 0 ? _th : +fmaSlow(_a, lateUpper, _c, _th, _tl, _pl)) - (_n3 && _pl3 === 0 ? _th3 : _n3 && abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a3 === 0 || nowUpper === 0 ? _th3 : +fmaSlow(_a3, nowUpper, _c3, _th3, _tl3, _pl3)));
    const spread = lateLower2 - nowLower2;
    const negSpread = nowLower2 - lateLower2;
    const cur_outLower = spread < negSpread ? spread : negSpread;
    if (out === undefined) {
      out = new GatorOut();
    }
    out.outUpper = cur_outUpper;
    out.outLower = cur_outLower;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link GatorOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: GatorOut): GatorOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('GATOR value', 'GatorOut');
    }
    if (out === undefined) {
      out = new GatorOut();
    }
    out.outUpper = this.cur_outUpper;
    out.outLower = this.cur_outLower;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): GatorStream {
    const c = new GatorStream();
    c.lateUpper = this.lateUpper;
    c.lateUpperAlpha = this.lateUpperAlpha;
    c.lateUpperBeta = this.lateUpperBeta;
    c.nowUpper = this.nowUpper;
    c.nowUpperAlpha = this.nowUpperAlpha;
    c.nowUpperBeta = this.nowUpperBeta;
    c.lateLower = this.lateLower;
    c.lateLowerAlpha = this.lateLowerAlpha;
    c.lateLowerBeta = this.lateLowerBeta;
    c.nowLower = this.nowLower;
    c.nowLowerAlpha = this.nowLowerAlpha;
    c.nowLowerBeta = this.nowLowerBeta;
    c.ringPos_lateLowerIdx = this.ringPos_lateLowerIdx;
    c.ringCap_lateLowerIdx = this.ringCap_lateLowerIdx;
    c.ring_lateLowerIdx_derived = this.ring_lateLowerIdx_derived.slice();
    c.ringPos_lateUpperIdx = this.ringPos_lateUpperIdx;
    c.ringCap_lateUpperIdx = this.ringCap_lateUpperIdx;
    c.ring_lateUpperIdx_derived = this.ring_lateUpperIdx_derived.slice();
    c.cur_outUpper = this.cur_outUpper;
    c.cur_outLower = this.cur_outLower;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one GATOR bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class GatorOut {
  /** Gap between the Jaw and the Teeth, zero or above. */
  outUpper: number = NaN;
  /** Gap between the Teeth and the Lips, zero or below. */
  outLower: number = NaN;
}

function gatorUpdateEvent(sp: GatorStream, high: number, low: number, out?: GatorOut): GatorOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('GATOR update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('GATOR update', 'GatorOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('GATOR update', !Number.isFinite(high) ? 'high' : 'low');
  }
  gatorStepImpl(sp, high, low);
  sp.left--;
  if (out === undefined) {
    out = new GatorOut();
  }
  out.outUpper = sp.cur_outUpper;
  out.outLower = sp.cur_outLower;
  return out;
}

function gatorStepImpl(sp: GatorStream, inHigh: number, inLow: number): void {
  const ringCap_lateLowerIdx = sp.ringCap_lateLowerIdx;
  if (ringCap_lateLowerIdx === 0) {
    sp.ring_lateLowerIdx_derived[0] = (inHigh + inLow) / 2.0;
  }
  const ringCap_lateUpperIdx = sp.ringCap_lateUpperIdx;
  if (ringCap_lateUpperIdx === 0) {
    sp.ring_lateUpperIdx_derived[0] = (inHigh + inLow) / 2.0;
  }
  const ring_lateUpperIdx_derived = sp.ring_lateUpperIdx_derived;
  const medianPrice = ring_lateUpperIdx_derived[sp.ringPos_lateUpperIdx];
  const _a: number = sp.lateUpperBeta;
  const _b: number = sp.lateUpper;
  const _c: number = sp.lateUpperAlpha * medianPrice;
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
  const lateUpper = _n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  sp.lateUpper = lateUpper;
  const ring_lateLowerIdx_derived = sp.ring_lateLowerIdx_derived;
  const medianPrice2 = ring_lateLowerIdx_derived[sp.ringPos_lateLowerIdx];
  const _a2: number = sp.lateLowerBeta;
  const _b2: number = sp.lateLower;
  const _c2: number = sp.lateLowerAlpha * medianPrice2;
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
  const lateLower = _n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a2 === 0 || _b2 === 0 ? _th2 : +fmaSlow(_a2, _b2, _c2, _th2, _tl2, _pl2);
  sp.lateLower = lateLower;
  const medianPrice3 = (inHigh + inLow) / 2.0;
  const _a3: number = sp.nowUpperBeta;
  const _b3: number = sp.nowUpper;
  const _c3: number = sp.nowUpperAlpha * medianPrice3;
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
  const nowUpper = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a3 === 0 || _b3 === 0 ? _th3 : +fmaSlow(_a3, _b3, _c3, _th3, _tl3, _pl3);
  sp.nowUpper = nowUpper;
  const _a4: number = sp.nowLowerBeta;
  const _b4: number = sp.nowLower;
  const _c4: number = sp.nowLowerAlpha * medianPrice3;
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
  const nowLower = _n4 && _pl4 === 0 ? _th4 : _n4 && Math.abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || _a4 === 0 || _b4 === 0 ? _th4 : +fmaSlow(_a4, _b4, _c4, _th4, _tl4, _pl4);
  sp.nowLower = nowLower;
  sp.cur_outUpper = Math.abs(lateUpper - nowUpper);
  const spread = lateLower - nowLower;
  const negSpread = nowLower - lateLower;
  const cur_outLower = spread < negSpread ? spread : negSpread;
  sp.cur_outLower = cur_outLower;
  const ringPosL_lateLowerIdx = sp.ringPos_lateLowerIdx;
  ring_lateLowerIdx_derived[ringPosL_lateLowerIdx] = medianPrice3;
  const ringPosL_lateLowerIdx2 = ringPosL_lateLowerIdx + 1;
  sp.ringPos_lateLowerIdx = ringPosL_lateLowerIdx2 & ((ringPosL_lateLowerIdx2 - ringCap_lateLowerIdx) >> 31);
  const ringPosL_lateUpperIdx = sp.ringPos_lateUpperIdx;
  ring_lateUpperIdx_derived[ringPosL_lateUpperIdx] = medianPrice3;
  const ringPosL_lateUpperIdx2 = ringPosL_lateUpperIdx + 1;
  sp.ringPos_lateUpperIdx = ringPosL_lateUpperIdx2 & ((ringPosL_lateUpperIdx2 - ringCap_lateUpperIdx) >> 31);
}

function gatorOpenImpl(
  sp: GatorStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outUpper: Float64Array,
  outLower: Float64Array,
  outStride: number,
): RetCode {
  let today = 0;
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let backUpper = 0;
  let backLower = 0;
  let lateUpperIdx = 0;
  let lateLowerIdx = 0;
  let lateUpperPeriod = 0;
  let nowUpperPeriod = 0;
  let lateLowerPeriod = 0;
  let nowLowerPeriod = 0;
  let medianPrice = 0;
  let periodTotal = 0;
  let lateUpper = 0;
  let lateUpperAlpha = 0;
  let lateUpperBeta = 0;
  let nowUpper = 0;
  let nowUpperAlpha = 0;
  let nowUpperBeta = 0;
  let lateLower = 0;
  let lateLowerAlpha = 0;
  let lateLowerBeta = 0;
  let nowLower = 0;
  let nowLowerAlpha = 0;
  let nowLowerBeta = 0;
  let spread = 0;
  let negSpread = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInJawPeriod === Core.INTEGER_DEFAULT) {
    optInJawPeriod = 13;
  } else if (optInJawPeriod < 1 || optInJawPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInJawShift === Core.INTEGER_DEFAULT) {
    optInJawShift = 8;
  } else if (optInJawShift < 0 || optInJawShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTeethPeriod === Core.INTEGER_DEFAULT) {
    optInTeethPeriod = 8;
  } else if (optInTeethPeriod < 1 || optInTeethPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTeethShift === Core.INTEGER_DEFAULT) {
    optInTeethShift = 5;
  } else if (optInTeethShift < 0 || optInTeethShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInLipsPeriod === Core.INTEGER_DEFAULT) {
    optInLipsPeriod = 5;
  } else if (optInLipsPeriod < 1 || optInLipsPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInLipsShift === Core.INTEGER_DEFAULT) {
    optInLipsShift = 3;
  } else if (optInLipsShift < 0 || optInLipsShift > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Return before touching anything, so that an input which stops short of
   * endIdx is never read past its end.
   */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* In each histogram one line is read back (late) and the other is read at
   * the output's own bar (now). Both outputs are symmetric in the two.
   */
  if (optInJawShift > optInTeethShift) {
    backUpper = optInJawShift - optInTeethShift;
    lateUpperPeriod = optInJawPeriod;
    nowUpperPeriod = optInTeethPeriod;
  } else {
    backUpper = optInTeethShift - optInJawShift;
    lateUpperPeriod = optInTeethPeriod;
    nowUpperPeriod = optInJawPeriod;
  }
  if (optInTeethShift > optInLipsShift) {
    backLower = optInTeethShift - optInLipsShift;
    lateLowerPeriod = optInTeethPeriod;
    nowLowerPeriod = optInLipsPeriod;
  } else {
    backLower = optInLipsShift - optInTeethShift;
    lateLowerPeriod = optInLipsPeriod;
    nowLowerPeriod = optInTeethPeriod;
  }
  /* Each line is exactly TA_RMA over the median price, bit for bit: keep
   * rma.c's weights, seed order and one-statement step. Each seeds at its own
   * lookback before the first bar it is read at, so from a given first output
   * bar neither histogram depends on the line it does not read; the teeth is
   * therefore advanced once per histogram.
   */
  lateUpperBeta = (lateUpperPeriod - 1) / lateUpperPeriod;
  lateUpperAlpha = 1.0 - lateUpperBeta;
  nowUpperBeta = (nowUpperPeriod - 1) / nowUpperPeriod;
  nowUpperAlpha = 1.0 - nowUpperBeta;
  lateLowerBeta = (lateLowerPeriod - 1) / lateLowerPeriod;
  lateLowerAlpha = 1.0 - lateLowerBeta;
  nowLowerBeta = (nowLowerPeriod - 1) / nowLowerPeriod;
  nowLowerAlpha = 1.0 - nowLowerBeta;
  lateUpperIdx = startIdx - backUpper;
  lateLowerIdx = startIdx - backLower;
  today = rmaLookbackPositional(lateUpperPeriod, core);
  today = lateUpperIdx - today;
  periodTotal = 0.0;
  for (i = 0; i < lateUpperPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  lateUpper = periodTotal / lateUpperPeriod;
  while (today <= lateUpperIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = lateUpperBeta, _b: number = lateUpper, _c: number = lateUpperAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      lateUpper = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  today = rmaLookbackPositional(nowUpperPeriod, core);
  today = startIdx - today;
  periodTotal = 0.0;
  for (i = 0; i < nowUpperPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  nowUpper = periodTotal / nowUpperPeriod;
  while (today <= startIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = nowUpperBeta, _b: number = nowUpper, _c: number = nowUpperAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      nowUpper = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  today = rmaLookbackPositional(lateLowerPeriod, core);
  today = lateLowerIdx - today;
  periodTotal = 0.0;
  for (i = 0; i < lateLowerPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  lateLower = periodTotal / lateLowerPeriod;
  while (today <= lateLowerIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = lateLowerBeta, _b: number = lateLower, _c: number = lateLowerAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      lateLower = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  today = rmaLookbackPositional(nowLowerPeriod, core);
  today = startIdx - today;
  periodTotal = 0.0;
  for (i = 0; i < nowLowerPeriod; i += 1) {
    periodTotal += (inHigh[today] + inLow[today]) / 2.0;
    today += 1;
  }
  nowLower = periodTotal / nowLowerPeriod;
  while (today <= startIdx) {
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = nowLowerBeta, _b: number = nowLower, _c: number = nowLowerAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      nowLower = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
  }
  /* An output may be aliased onto inHigh or inLow: no store lands on a bar
   * still to be read. A zero spread must come out +0.0. Keep the select: gcc
   * folds the literal 0.0 - fabs(x) into -fabs(x), which is -0.0 there. The
   * smaller of the two differences is a single min; choosing which one to
   * compute is a branch.
   */
  outUpper[((0 * outStride) | 0)] = Math.abs(lateUpper - nowUpper);
  spread = lateLower - nowLower;
  negSpread = nowLower - lateLower;
  outLower[((0 * outStride) | 0)] = (spread < negSpread) ? spread : negSpread;
  outIdx = 1;
  lateUpperIdx += 1;
  lateLowerIdx += 1;
  while (today <= endIdx) {
    medianPrice = (inHigh[lateUpperIdx] + inLow[lateUpperIdx]) / 2.0;
    {
      const _a: number = lateUpperBeta, _b: number = lateUpper, _c: number = lateUpperAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      lateUpper = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    lateUpperIdx += 1;
    medianPrice = (inHigh[lateLowerIdx] + inLow[lateLowerIdx]) / 2.0;
    {
      const _a: number = lateLowerBeta, _b: number = lateLower, _c: number = lateLowerAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      lateLower = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    lateLowerIdx += 1;
    medianPrice = (inHigh[today] + inLow[today]) / 2.0;
    {
      const _a: number = nowUpperBeta, _b: number = nowUpper, _c: number = nowUpperAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      nowUpper = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = nowLowerBeta, _b: number = nowLower, _c: number = nowLowerAlpha * medianPrice;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      nowLower = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    today += 1;
    outUpper[((outIdx * outStride) | 0)] = Math.abs(lateUpper - nowUpper);
    spread = lateLower - nowLower;
    negSpread = nowLower - lateLower;
    outLower[((outIdx * outStride) | 0)] = (spread < negSpread) ? spread : negSpread;
    outIdx += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_lateLowerIdx = today - lateLowerIdx;
  if (cap_lateLowerIdx < 0 || cap_lateLowerIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_lateLowerIdx = cap_lateLowerIdx > 0 ? cap_lateLowerIdx : 1;
  const capRing_lateLowerIdx_derived = new Float64Array(allocN_lateLowerIdx);
  for (let fillJ = historyLen - cap_lateLowerIdx; fillJ < historyLen; fillJ++) {
    capRing_lateLowerIdx_derived[fillJ - (historyLen - cap_lateLowerIdx)] = (inHigh[fillJ] + inLow[fillJ]) / 2.0;
  }
  const cap_lateUpperIdx = today - lateUpperIdx;
  if (cap_lateUpperIdx < 0 || cap_lateUpperIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_lateUpperIdx = cap_lateUpperIdx > 0 ? cap_lateUpperIdx : 1;
  const capRing_lateUpperIdx_derived = new Float64Array(allocN_lateUpperIdx);
  for (let fillJ = historyLen - cap_lateUpperIdx; fillJ < historyLen; fillJ++) {
    capRing_lateUpperIdx_derived[fillJ - (historyLen - cap_lateUpperIdx)] = (inHigh[fillJ] + inLow[fillJ]) / 2.0;
  }
  sp.lateUpper = lateUpper;
  sp.lateUpperAlpha = lateUpperAlpha;
  sp.lateUpperBeta = lateUpperBeta;
  sp.nowUpper = nowUpper;
  sp.nowUpperAlpha = nowUpperAlpha;
  sp.nowUpperBeta = nowUpperBeta;
  sp.lateLower = lateLower;
  sp.lateLowerAlpha = lateLowerAlpha;
  sp.lateLowerBeta = lateLowerBeta;
  sp.nowLower = nowLower;
  sp.nowLowerAlpha = nowLowerAlpha;
  sp.nowLowerBeta = nowLowerBeta;
  sp.ringPos_lateLowerIdx = 0;
  sp.ringCap_lateLowerIdx = cap_lateLowerIdx;
  sp.ring_lateLowerIdx_derived = capRing_lateLowerIdx_derived;
  sp.ringPos_lateUpperIdx = 0;
  sp.ringCap_lateUpperIdx = cap_lateUpperIdx;
  sp.ring_lateUpperIdx_derived = capRing_lateUpperIdx_derived;
  sp.cur_outUpper = outUpper[(outNBElement.value - 1) * outStride];
  sp.cur_outLower = outLower[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function gatorOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outUpper: Float64Array,
  outLower: Float64Array,
): GatorStream {
  const sp = GatorStream.of();
  const retCode = gatorOpenImpl(sp, core, inHigh, inLow, startIdx, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, outUpper, outLower, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('GATOR openAndFill', inHigh.length, startIdx, gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core));
  }
  if (retCode === RetCode.BAD_PARAM && gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core) < 0) {
    throw rejectedParams('GATOR openAndFill', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  throw streamFailure('GATOR openAndFill', retCode);
}

/** @internal */
export function gatorOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
): GatorStream {
  const sp = GatorStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outUpper = new Float64Array(1);
  const sink_outLower = new Float64Array(1);
  const retCode = gatorOpenImpl(sp, core, inHigh, inLow, startIdx, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outBegIdx, outNBElement, sink_outUpper, sink_outLower, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('GATOR open', inHigh.length, startIdx, gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core));
  }
  if (retCode === RetCode.BAD_PARAM && gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core) < 0) {
    throw rejectedParams('GATOR open', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  throw streamFailure('GATOR open', retCode);
}

/** @internal */
export function gatorOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  core: Core = Core.DEFAULT,
): GatorStream {
  optInJawPeriod = requireInt32('GATOR open', 'jawPeriod', optInJawPeriod);
  optInJawShift = requireInt32('GATOR open', 'jawShift', optInJawShift);
  optInTeethPeriod = requireInt32('GATOR open', 'teethPeriod', optInTeethPeriod);
  optInTeethShift = requireInt32('GATOR open', 'teethShift', optInTeethShift);
  optInLipsPeriod = requireInt32('GATOR open', 'lipsPeriod', optInLipsPeriod);
  optInLipsShift = requireInt32('GATOR open', 'lipsShift', optInLipsShift);
  requireArgument('GATOR open', 'prices.high', inHigh);
  requireHistory('GATOR open', 'prices.high', inHigh.length);
  requireArgument('GATOR open', 'prices.low', inLow);
  requireHistoryLength('GATOR open', 'prices.low', inLow.length, inHigh.length);
  return gatorOpenInternal(core, float64(inHigh), float64(inLow), 0, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
}

/** @internal */
export function gatorOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInJawPeriod: number,
  optInJawShift: number,
  optInTeethPeriod: number,
  optInTeethShift: number,
  optInLipsPeriod: number,
  optInLipsShift: number,
  outUpper: Float64Array,
  outLower: Float64Array,
  core: Core = Core.DEFAULT,
): GatorStream {
  optInJawPeriod = requireInt32('GATOR openAndFill', 'jawPeriod', optInJawPeriod);
  optInJawShift = requireInt32('GATOR openAndFill', 'jawShift', optInJawShift);
  optInTeethPeriod = requireInt32('GATOR openAndFill', 'teethPeriod', optInTeethPeriod);
  optInTeethShift = requireInt32('GATOR openAndFill', 'teethShift', optInTeethShift);
  optInLipsPeriod = requireInt32('GATOR openAndFill', 'lipsPeriod', optInLipsPeriod);
  optInLipsShift = requireInt32('GATOR openAndFill', 'lipsShift', optInLipsShift);
  requireArgument('GATOR openAndFill', 'prices.high', inHigh);
  requireHistory('GATOR openAndFill', 'prices.high', inHigh.length);
  requireArgument('GATOR openAndFill', 'prices.low', inLow);
  const guardLookback = gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
  if (guardLookback < 0) {
    throw rejectedParams('GATOR openAndFill', PARAM_RANGES, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift);
  }
  const guardOutLen = openFillCount('GATOR openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('GATOR openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('GATOR openAndFill', 'outUpper', outUpper, guardOutLen, Float64Array);
  requireOutput('GATOR openAndFill', 'outLower', outLower, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outUpper.buffer === inHighF64.buffer && outUpper.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('GATOR openAndFill', 'outUpper', 'prices.high');
  }
  if (outUpper.buffer === inLowF64.buffer && outUpper.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('GATOR openAndFill', 'outUpper', 'prices.low');
  }
  if (outLower.buffer === inHighF64.buffer && outLower.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('GATOR openAndFill', 'outLower', 'prices.high');
  }
  if (outLower.buffer === inLowF64.buffer && outLower.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('GATOR openAndFill', 'outLower', 'prices.low');
  }
  if (outUpper.buffer === outLower.buffer && outUpper.byteOffset === outLower.byteOffset) {
    throw sharedMemory('GATOR openAndFill', 'outUpper', 'outLower');
  }
  if (guardOutLen > 0 && overlaps(outUpper, inHighF64)) {
    throw sharedMemory('GATOR openAndFill', 'outUpper', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outUpper, inLowF64)) {
    throw sharedMemory('GATOR openAndFill', 'outUpper', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outLower, inHighF64)) {
    throw sharedMemory('GATOR openAndFill', 'outLower', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outLower, inLowF64)) {
    throw sharedMemory('GATOR openAndFill', 'outLower', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outUpper, outLower)) {
    throw sharedMemory('GATOR openAndFill', 'outUpper', 'outLower');
  }
  return gatorOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, new MInteger(), new MInteger(), outUpper, outLower);
}

/**
 * Opens a live GATOR stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link gator} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link GatorOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `gatorLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { gatorOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = gatorOpen({ high, low }, {
 *   jawPeriod: 13,
 *   jawShift: 8,
 *   teethPeriod: 8,
 *   teethShift: 5,
 *   lipsPeriod: 5,
 *   lipsShift: 3,
 * });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function gatorOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: GatorOptions): GatorStream {
  requireArgument('GATOR open', 'prices', prices);
  const o = gatorOptionsOf('GATOR open', options);
  const optInJawPeriod = orDefault(o.jawPeriod, Core.INTEGER_DEFAULT);
  const optInJawShift = orDefault(o.jawShift, Core.INTEGER_DEFAULT);
  const optInTeethPeriod = orDefault(o.teethPeriod, Core.INTEGER_DEFAULT);
  const optInTeethShift = orDefault(o.teethShift, Core.INTEGER_DEFAULT);
  const optInLipsPeriod = orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT);
  const optInLipsShift = orDefault(o.lipsShift, Core.INTEGER_DEFAULT);
  const core = coreOf('GATOR open', o.core);
  return gatorOpenPositional(prices.high, prices.low, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core);
}

/**
 * {@link gatorOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link gator}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link GatorOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link gator} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `gatorLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { gatorOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const { stream, begIdx, outUpper, outLower } = gatorOpenAndFill({ high, low }, {
 *   jawPeriod: 13,
 *   jawShift: 8,
 *   teethPeriod: 8,
 *   teethShift: 5,
 *   lipsPeriod: 5,
 *   lipsShift: 3,
 * });
 * // outUpper[k] is the value at bar begIdx + k
 * ```
 */
export function gatorOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: GatorOptions): GatorResult & { stream: GatorStream } {
  requireArgument('GATOR openAndFill', 'prices', prices);
  const o = gatorOptionsOf('GATOR openAndFill', options);
  const optInJawPeriod = orDefault(o.jawPeriod, Core.INTEGER_DEFAULT);
  const optInJawShift = orDefault(o.jawShift, Core.INTEGER_DEFAULT);
  const optInTeethPeriod = orDefault(o.teethPeriod, Core.INTEGER_DEFAULT);
  const optInTeethShift = orDefault(o.teethShift, Core.INTEGER_DEFAULT);
  const optInLipsPeriod = orDefault(o.lipsPeriod, Core.INTEGER_DEFAULT);
  const optInLipsShift = orDefault(o.lipsShift, Core.INTEGER_DEFAULT);
  const core = coreOf('GATOR openAndFill', o.core);
  const capacity = fillCapacity(gatorLookbackPositional(optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, core), prices.high, prices.low);
  const outUpper = o.outUpper === undefined ? new Float64Array(capacity) : o.outUpper;
  const outLower = o.outLower === undefined ? new Float64Array(capacity) : o.outLower;
  const stream = gatorOpenAndFillPositional(prices.high, prices.low, optInJawPeriod, optInJawShift, optInTeethPeriod, optInTeethShift, optInLipsPeriod, optInLipsShift, outUpper, outLower, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outUpper: range.count === outUpper.length ? outUpper : outUpper.subarray(0, range.count), outLower: range.count === outLower.length ? outLower : outLower.subarray(0, range.count) };
}
