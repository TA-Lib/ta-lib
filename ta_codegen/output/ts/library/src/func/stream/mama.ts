// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, mamaLookbackPositional, mamaOptionsOf } from '../shared/mama.ts';
import type { MamaOptions, MamaResult } from '../shared/mama.ts';
import type { mama } from '../batch/mama.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MAMA stream: one value per closed bar, bit-identical to {@link mama} over
 * the same series. Open it with {@link mamaOpen} or {@link mamaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/mama](https://ta-lib.org/functions/mama).
 */
export class MamaStream {
  /** @internal */
  optInFastLimit: number = 0;
  /** @internal */
  optInSlowLimit: number = 0;
  /** @internal */
  period: number = 0;
  /** @internal */
  periodWMASum: number = 0;
  /** @internal */
  periodWMASub: number = 0;
  /** @internal */
  trailingWMAValue: number = 0;
  /** @internal */
  a: number = 0;
  /** @internal */
  b: number = 0;
  /** @internal */
  hilbertIdx: number = 0;
  /** @internal */
  detrender_Odd: Float64Array = new Float64Array(3);
  /** @internal */
  detrender_Even: Float64Array = new Float64Array(3);
  /** @internal */
  prev_detrender_Odd: number = 0;
  /** @internal */
  prev_detrender_Even: number = 0;
  /** @internal */
  prev_detrender_input_Odd: number = 0;
  /** @internal */
  prev_detrender_input_Even: number = 0;
  /** @internal */
  Q1_Odd: Float64Array = new Float64Array(3);
  /** @internal */
  Q1_Even: Float64Array = new Float64Array(3);
  /** @internal */
  prev_Q1_Odd: number = 0;
  /** @internal */
  prev_Q1_Even: number = 0;
  /** @internal */
  prev_Q1_input_Odd: number = 0;
  /** @internal */
  prev_Q1_input_Even: number = 0;
  /** @internal */
  jI_Odd: Float64Array = new Float64Array(3);
  /** @internal */
  jI_Even: Float64Array = new Float64Array(3);
  /** @internal */
  prev_jI_Odd: number = 0;
  /** @internal */
  prev_jI_Even: number = 0;
  /** @internal */
  prev_jI_input_Odd: number = 0;
  /** @internal */
  prev_jI_input_Even: number = 0;
  /** @internal */
  jQ_Odd: Float64Array = new Float64Array(3);
  /** @internal */
  jQ_Even: Float64Array = new Float64Array(3);
  /** @internal */
  prev_jQ_Odd: number = 0;
  /** @internal */
  prev_jQ_Even: number = 0;
  /** @internal */
  prev_jQ_input_Odd: number = 0;
  /** @internal */
  prev_jQ_input_Even: number = 0;
  /** @internal */
  prevQ2: number = 0;
  /** @internal */
  prevI2: number = 0;
  /** @internal */
  Re: number = 0;
  /** @internal */
  Im: number = 0;
  /** @internal */
  I1ForOddPrev2: number = 0;
  /** @internal */
  I1ForOddPrev3: number = 0;
  /** @internal */
  I1ForEvenPrev2: number = 0;
  /** @internal */
  I1ForEvenPrev3: number = 0;
  /** @internal */
  rad2Deg: number = 0;
  /** @internal */
  mama: number = 0;
  /** @internal */
  fama: number = 0;
  /** @internal */
  prevPhase: number = 0;
  /** @internal */
  streamParity: number = 0;
  /** @internal */
  ringPos_trailingWMAIdx: number = 0;
  /** @internal */
  ringCap_trailingWMAIdx: number = 0;
  /** @internal */
  ring_trailingWMAIdx_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outMAMA: number = 0;
  /** @internal */
  cur_outFAMA: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): MamaStream {
    return new MamaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link mama} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MAMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param real - The bar's `real` value: Price series to smooth.
   * @param out - Receives the outputs and is returned; a new {@link MamaOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(real: number, out?: MamaOut): MamaOut {
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !finite(real)) {
      return mamaUpdateEvent(this, real, out);
    }
    mamaStepImpl(this, real);
    this.left = (left - 1) | 0;
    if (out === undefined) {
      out = new MamaOut();
    }
    out.outMama = this.cur_outMAMA;
    out.outFama = this.cur_outFAMA;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Price series to smooth.
   * @param out - Receives the outputs and is returned; a new {@link MamaOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(real: number, out?: MamaOut): MamaOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MAMA peek', 'MamaOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MAMA peek', 'real');
    }
    const sp = this;
    const I1ForEvenPrev3 = sp.I1ForEvenPrev3;
    const I1ForOddPrev3 = sp.I1ForOddPrev3;
    const fama = sp.fama;
    const hilbertIdx = sp.hilbertIdx;
    const mama = sp.mama;
    let prev_Q1_Even = sp.prev_Q1_Even;
    let prev_Q1_Odd = sp.prev_Q1_Odd;
    let prev_detrender_Even = sp.prev_detrender_Even;
    let prev_detrender_Odd = sp.prev_detrender_Odd;
    const _b: number = sp.period;
    const _p = 0.075 * _b;
    const _t = 134217729 * 0.075;
    const _ah = _t - (_t - 0.075);
    const _al = 0.075 - _ah;
    const _t2 = 134217729 * _b;
    const _bh = _t2 - (_t2 - _b);
    const _bl = _b - _bh;
    const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
    const _th = 0.54 + _p;
    const _z = _th - 0.54;
    const _tl = 0.54 - (_th - _z) + (_p - _z);
    const _v = _tl + _pl;
    const _v2 = _v + _v;
    const term = 2 ** -1000;
    const _n = _p * _p > term;
    const adjustedPrevPeriod = _n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || false || _b === 0 ? _th : +fmaSlow(0.075, _b, 0.54, _th, _tl, _pl);
    const smoothedValue = (sp.periodWMASum + real * 4.0) * 0.1;
    let tempReal2 = 0;
    if (sp.streamParity === 0) {
      const a = sp.a;
      let hilbertTempReal = a * smoothedValue;
      let detrender = -sp.detrender_Even[hilbertIdx];
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Even;
      const b = sp.b;
      prev_detrender_Even = b * sp.prev_detrender_input_Even;
      detrender += prev_detrender_Even;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a * detrender;
      let Q1 = -sp.Q1_Even[hilbertIdx];
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Even;
      prev_Q1_Even = b * sp.prev_Q1_input_Even;
      Q1 += prev_Q1_Even;
      Q1 *= adjustedPrevPeriod;
      if (I1ForEvenPrev3 !== 0.0) {
        tempReal2 = Math.atan(Q1 / I1ForEvenPrev3) * sp.rad2Deg;
      }
    } else {
      const a2 = sp.a;
      let hilbertTempReal = a2 * smoothedValue;
      let detrender = -sp.detrender_Odd[hilbertIdx];
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Odd;
      const b2 = sp.b;
      prev_detrender_Odd = b2 * sp.prev_detrender_input_Odd;
      detrender += prev_detrender_Odd;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a2 * detrender;
      let Q1 = -sp.Q1_Odd[hilbertIdx];
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Odd;
      prev_Q1_Odd = b2 * sp.prev_Q1_input_Odd;
      Q1 += prev_Q1_Odd;
      Q1 *= adjustedPrevPeriod;
      if (I1ForOddPrev3 !== 0.0) {
        tempReal2 = Math.atan(Q1 / I1ForOddPrev3) * sp.rad2Deg;
      }
    }
    let tempReal = sp.prevPhase - tempReal2;
    if (tempReal < 1.0) {
      tempReal = 1.0;
    }
    if (tempReal > 1.0) {
      tempReal = sp.optInFastLimit / tempReal;
      if (tempReal < sp.optInSlowLimit) {
        tempReal = sp.optInSlowLimit;
      }
    } else {
      tempReal = sp.optInFastLimit;
    }
    const _a: number = 1 - tempReal;
    const _c: number = tempReal * real;
    const _p2 = _a * mama;
    const _t3 = 134217729 * _a;
    const _ah2 = _t3 - (_t3 - _a);
    const _al2 = _a - _ah2;
    const _t4 = 134217729 * mama;
    const _bh2 = _t4 - (_t4 - mama);
    const _bl2 = mama - _bh2;
    const _pl2 = _ah2 * _bh2 - _p2 + _ah2 * _bl2 + _al2 * _bh2 + _al2 * _bl2;
    const _th2 = _c + _p2;
    const _z2 = _th2 - _c;
    const _tl2 = _c - (_th2 - _z2) + (_p2 - _z2);
    const _v3 = _tl2 + _pl2;
    const _v2_2 = _v3 + _v3;
    const _n2 = _p2 * _p2 > term;
    const mama2 = _n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a === 0 || mama === 0 ? _th2 : +fmaSlow(_a, mama, _c, _th2, _tl2, _pl2);
    const tempReal3 = tempReal * 0.5;
    const _a2: number = 1 - tempReal3;
    const _c2: number = tempReal3 * mama2;
    const _p3 = _a2 * fama;
    const _t5 = 134217729 * _a2;
    const _ah3 = _t5 - (_t5 - _a2);
    const _al3 = _a2 - _ah3;
    const _t6 = 134217729 * fama;
    const _bh3 = _t6 - (_t6 - fama);
    const _bl3 = fama - _bh3;
    const _pl3 = _ah3 * _bh3 - _p3 + _ah3 * _bl3 + _al3 * _bh3 + _al3 * _bl3;
    const _th3 = _c2 + _p3;
    const _z3 = _th3 - _c2;
    const _tl3 = _c2 - (_th3 - _z3) + (_p3 - _z3);
    const _v4 = _tl3 + _pl3;
    const _v2_3 = _v4 + _v4;
    const _n3 = _p3 * _p3 > term;
    const fama2 = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a2 === 0 || fama === 0 ? _th3 : +fmaSlow(_a2, fama, _c2, _th3, _tl3, _pl3);
    if (out === undefined) {
      out = new MamaOut();
    }
    out.outMama = mama2;
    out.outFama = fama2;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link MamaOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: MamaOut): MamaOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MAMA value', 'MamaOut');
    }
    if (out === undefined) {
      out = new MamaOut();
    }
    out.outMama = this.cur_outMAMA;
    out.outFama = this.cur_outFAMA;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): MamaStream {
    const c = new MamaStream();
    c.optInFastLimit = this.optInFastLimit;
    c.optInSlowLimit = this.optInSlowLimit;
    c.period = this.period;
    c.periodWMASum = this.periodWMASum;
    c.periodWMASub = this.periodWMASub;
    c.trailingWMAValue = this.trailingWMAValue;
    c.a = this.a;
    c.b = this.b;
    c.hilbertIdx = this.hilbertIdx;
    c.detrender_Odd = this.detrender_Odd.slice();
    c.detrender_Even = this.detrender_Even.slice();
    c.prev_detrender_Odd = this.prev_detrender_Odd;
    c.prev_detrender_Even = this.prev_detrender_Even;
    c.prev_detrender_input_Odd = this.prev_detrender_input_Odd;
    c.prev_detrender_input_Even = this.prev_detrender_input_Even;
    c.Q1_Odd = this.Q1_Odd.slice();
    c.Q1_Even = this.Q1_Even.slice();
    c.prev_Q1_Odd = this.prev_Q1_Odd;
    c.prev_Q1_Even = this.prev_Q1_Even;
    c.prev_Q1_input_Odd = this.prev_Q1_input_Odd;
    c.prev_Q1_input_Even = this.prev_Q1_input_Even;
    c.jI_Odd = this.jI_Odd.slice();
    c.jI_Even = this.jI_Even.slice();
    c.prev_jI_Odd = this.prev_jI_Odd;
    c.prev_jI_Even = this.prev_jI_Even;
    c.prev_jI_input_Odd = this.prev_jI_input_Odd;
    c.prev_jI_input_Even = this.prev_jI_input_Even;
    c.jQ_Odd = this.jQ_Odd.slice();
    c.jQ_Even = this.jQ_Even.slice();
    c.prev_jQ_Odd = this.prev_jQ_Odd;
    c.prev_jQ_Even = this.prev_jQ_Even;
    c.prev_jQ_input_Odd = this.prev_jQ_input_Odd;
    c.prev_jQ_input_Even = this.prev_jQ_input_Even;
    c.prevQ2 = this.prevQ2;
    c.prevI2 = this.prevI2;
    c.Re = this.Re;
    c.Im = this.Im;
    c.I1ForOddPrev2 = this.I1ForOddPrev2;
    c.I1ForOddPrev3 = this.I1ForOddPrev3;
    c.I1ForEvenPrev2 = this.I1ForEvenPrev2;
    c.I1ForEvenPrev3 = this.I1ForEvenPrev3;
    c.rad2Deg = this.rad2Deg;
    c.mama = this.mama;
    c.fama = this.fama;
    c.prevPhase = this.prevPhase;
    c.streamParity = this.streamParity;
    c.ringPos_trailingWMAIdx = this.ringPos_trailingWMAIdx;
    c.ringCap_trailingWMAIdx = this.ringCap_trailingWMAIdx;
    c.ring_trailingWMAIdx_inReal = this.ring_trailingWMAIdx_inReal.slice();
    c.cur_outMAMA = this.cur_outMAMA;
    c.cur_outFAMA = this.cur_outFAMA;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one MAMA bar, as `update`, `peek` and `value` return them. Passed
 * back to one of them, it is filled and returned again, so no result object is
 * created; it holds its values until the next call that writes it. A new one holds
 * `NaN`.
 */
export class MamaOut {
  /** Adaptive moving average (fast line) */
  outMama: number = NaN;
  /** Following adaptive moving average, using half the alpha (slow line) */
  outFama: number = NaN;
}

function mamaUpdateEvent(sp: MamaStream, real: number, out?: MamaOut): MamaOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MAMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('MAMA update', 'MamaOut');
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('MAMA update', 'real');
  }
  mamaStepImpl(sp, real);
  sp.left--;
  if (out === undefined) {
    out = new MamaOut();
  }
  out.outMama = sp.cur_outMAMA;
  out.outFama = sp.cur_outFAMA;
  return out;
}

function mamaStepImpl(sp: MamaStream, inReal: number): void {
  const _b: number = sp.period;
  const _p = 0.075 * _b;
  const _t = 134217729 * 0.075;
  const _ah = _t - (_t - 0.075);
  const _al = 0.075 - _ah;
  const _t2 = 134217729 * _b;
  const _bh = _t2 - (_t2 - _b);
  const _bl = _b - _bh;
  const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
  const _th = 0.54 + _p;
  const _z = _th - 0.54;
  const _tl = 0.54 - (_th - _z) + (_p - _z);
  const _v = _tl + _pl;
  const _v2 = _v + _v;
  const term = 2 ** -1000;
  const _n = _p * _p > term;
  const adjustedPrevPeriod = _n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || false || _b === 0 ? _th : +fmaSlow(0.075, _b, 0.54, _th, _tl, _pl);
  const periodWMASub_ = sp.periodWMASub + inReal - sp.trailingWMAValue;
  sp.periodWMASub = periodWMASub_;
  const periodWMASum = sp.periodWMASum + inReal * 4.0;
  const ring_trailingWMAIdx_inReal = sp.ring_trailingWMAIdx_inReal;
  const trailingWMAValue = ring_trailingWMAIdx_inReal[sp.ringPos_trailingWMAIdx];
  sp.trailingWMAValue = trailingWMAValue;
  const smoothedValue = periodWMASum * 0.1;
  sp.periodWMASum = periodWMASum - periodWMASub_;
  const streamParity = sp.streamParity;
  let tempReal2 = 0;
  let Q2 = 0;
  let I2 = 0;
  if (streamParity === 0) {
    const a = sp.a;
    let hilbertTempReal = a * smoothedValue;
    const hilbertIdx = sp.hilbertIdx;
    const detrender_Even = sp.detrender_Even;
    let detrender = -detrender_Even[hilbertIdx];
    detrender_Even[hilbertIdx] = hilbertTempReal;
    detrender += hilbertTempReal;
    detrender -= sp.prev_detrender_Even;
    const b = sp.b;
    const prev_detrender_Even = b * sp.prev_detrender_input_Even;
    sp.prev_detrender_Even = prev_detrender_Even;
    detrender += prev_detrender_Even;
    sp.prev_detrender_input_Even = smoothedValue;
    detrender *= adjustedPrevPeriod;
    hilbertTempReal = a * detrender;
    const Q1_Even = sp.Q1_Even;
    let Q1 = -Q1_Even[hilbertIdx];
    Q1_Even[hilbertIdx] = hilbertTempReal;
    Q1 += hilbertTempReal;
    Q1 -= sp.prev_Q1_Even;
    const prev_Q1_Even = b * sp.prev_Q1_input_Even;
    sp.prev_Q1_Even = prev_Q1_Even;
    Q1 += prev_Q1_Even;
    sp.prev_Q1_input_Even = detrender;
    Q1 *= adjustedPrevPeriod;
    const I1ForEvenPrev3 = sp.I1ForEvenPrev3;
    hilbertTempReal = a * I1ForEvenPrev3;
    const jI_Even = sp.jI_Even;
    let jI = -jI_Even[hilbertIdx];
    jI_Even[hilbertIdx] = hilbertTempReal;
    jI += hilbertTempReal;
    jI -= sp.prev_jI_Even;
    const prev_jI_Even = b * sp.prev_jI_input_Even;
    sp.prev_jI_Even = prev_jI_Even;
    jI += prev_jI_Even;
    sp.prev_jI_input_Even = I1ForEvenPrev3;
    jI *= adjustedPrevPeriod;
    hilbertTempReal = a * Q1;
    const jQ_Even = sp.jQ_Even;
    let jQ = -jQ_Even[hilbertIdx];
    jQ_Even[hilbertIdx] = hilbertTempReal;
    jQ += hilbertTempReal;
    jQ -= sp.prev_jQ_Even;
    const prev_jQ_Even = b * sp.prev_jQ_input_Even;
    sp.prev_jQ_Even = prev_jQ_Even;
    jQ += prev_jQ_Even;
    sp.prev_jQ_input_Even = Q1;
    jQ *= adjustedPrevPeriod;
    if (++sp.hilbertIdx === 3) {
      sp.hilbertIdx = 0;
    }
    const _b2: number = Q1 + jI;
    const _c: number = 0.8 * sp.prevQ2;
    const _p2 = 0.2 * _b2;
    const _t3 = 134217729 * 0.2;
    const _ah2 = _t3 - (_t3 - 0.2);
    const _al2 = 0.2 - _ah2;
    const _t4 = 134217729 * _b2;
    const _bh2 = _t4 - (_t4 - _b2);
    const _bl2 = _b2 - _bh2;
    const _pl2 = _ah2 * _bh2 - _p2 + _ah2 * _bl2 + _al2 * _bh2 + _al2 * _bl2;
    const _th2 = _c + _p2;
    const _z2 = _th2 - _c;
    const _tl2 = _c - (_th2 - _z2) + (_p2 - _z2);
    const _v3 = _tl2 + _pl2;
    const _v2_2 = _v3 + _v3;
    const _n2 = _p2 * _p2 > term;
    Q2 = _n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || false || _b2 === 0 ? _th2 : +fmaSlow(0.2, _b2, _c, _th2, _tl2, _pl2);
    const _b3: number = I1ForEvenPrev3 - jQ;
    const _c2: number = 0.8 * sp.prevI2;
    const _p3 = 0.2 * _b3;
    const _t5 = 134217729 * _b3;
    const _bh3 = _t5 - (_t5 - _b3);
    const _bl3 = _b3 - _bh3;
    const _pl3 = _ah2 * _bh3 - _p3 + _ah2 * _bl3 + _al2 * _bh3 + _al2 * _bl3;
    const _th3 = _c2 + _p3;
    const _z3 = _th3 - _c2;
    const _tl3 = _c2 - (_th3 - _z3) + (_p3 - _z3);
    const _v4 = _tl3 + _pl3;
    const _v2_3 = _v4 + _v4;
    const _n3 = _p3 * _p3 > term;
    I2 = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || false || _b3 === 0 ? _th3 : +fmaSlow(0.2, _b3, _c2, _th3, _tl3, _pl3);
    sp.I1ForOddPrev3 = sp.I1ForOddPrev2;
    sp.I1ForOddPrev2 = detrender;
    if (I1ForEvenPrev3 !== 0.0) {
      tempReal2 = Math.atan(Q1 / I1ForEvenPrev3) * sp.rad2Deg;
    }
  } else {
    const a2 = sp.a;
    let hilbertTempReal = a2 * smoothedValue;
    const hilbertIdx2 = sp.hilbertIdx;
    const detrender_Odd = sp.detrender_Odd;
    let detrender = -detrender_Odd[hilbertIdx2];
    detrender_Odd[hilbertIdx2] = hilbertTempReal;
    detrender += hilbertTempReal;
    detrender -= sp.prev_detrender_Odd;
    const b2 = sp.b;
    const prev_detrender_Odd = b2 * sp.prev_detrender_input_Odd;
    sp.prev_detrender_Odd = prev_detrender_Odd;
    detrender += prev_detrender_Odd;
    sp.prev_detrender_input_Odd = smoothedValue;
    detrender *= adjustedPrevPeriod;
    hilbertTempReal = a2 * detrender;
    const Q1_Odd = sp.Q1_Odd;
    let Q1 = -Q1_Odd[hilbertIdx2];
    Q1_Odd[hilbertIdx2] = hilbertTempReal;
    Q1 += hilbertTempReal;
    Q1 -= sp.prev_Q1_Odd;
    const prev_Q1_Odd = b2 * sp.prev_Q1_input_Odd;
    sp.prev_Q1_Odd = prev_Q1_Odd;
    Q1 += prev_Q1_Odd;
    sp.prev_Q1_input_Odd = detrender;
    Q1 *= adjustedPrevPeriod;
    const I1ForOddPrev3 = sp.I1ForOddPrev3;
    hilbertTempReal = a2 * I1ForOddPrev3;
    const jI_Odd = sp.jI_Odd;
    let jI = -jI_Odd[hilbertIdx2];
    jI_Odd[hilbertIdx2] = hilbertTempReal;
    jI += hilbertTempReal;
    jI -= sp.prev_jI_Odd;
    const prev_jI_Odd = b2 * sp.prev_jI_input_Odd;
    sp.prev_jI_Odd = prev_jI_Odd;
    jI += prev_jI_Odd;
    sp.prev_jI_input_Odd = I1ForOddPrev3;
    jI *= adjustedPrevPeriod;
    hilbertTempReal = a2 * Q1;
    const jQ_Odd = sp.jQ_Odd;
    let jQ = -jQ_Odd[hilbertIdx2];
    jQ_Odd[hilbertIdx2] = hilbertTempReal;
    jQ += hilbertTempReal;
    jQ -= sp.prev_jQ_Odd;
    const prev_jQ_Odd = b2 * sp.prev_jQ_input_Odd;
    sp.prev_jQ_Odd = prev_jQ_Odd;
    jQ += prev_jQ_Odd;
    sp.prev_jQ_input_Odd = Q1;
    jQ *= adjustedPrevPeriod;
    const _b4: number = Q1 + jI;
    const _c3: number = 0.8 * sp.prevQ2;
    const _p4 = 0.2 * _b4;
    const _t6 = 134217729 * 0.2;
    const _ah3 = _t6 - (_t6 - 0.2);
    const _al3 = 0.2 - _ah3;
    const _t7 = 134217729 * _b4;
    const _bh4 = _t7 - (_t7 - _b4);
    const _bl4 = _b4 - _bh4;
    const _pl4 = _ah3 * _bh4 - _p4 + _ah3 * _bl4 + _al3 * _bh4 + _al3 * _bl4;
    const _th4 = _c3 + _p4;
    const _z4 = _th4 - _c3;
    const _tl4 = _c3 - (_th4 - _z4) + (_p4 - _z4);
    const _v5 = _tl4 + _pl4;
    const _v2_4 = _v5 + _v5;
    const _n4 = _p4 * _p4 > term;
    Q2 = _n4 && _pl4 === 0 ? _th4 : _n4 && Math.abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || false || _b4 === 0 ? _th4 : +fmaSlow(0.2, _b4, _c3, _th4, _tl4, _pl4);
    const _b5: number = I1ForOddPrev3 - jQ;
    const _c4: number = 0.8 * sp.prevI2;
    const _p5 = 0.2 * _b5;
    const _t8 = 134217729 * _b5;
    const _bh5 = _t8 - (_t8 - _b5);
    const _bl5 = _b5 - _bh5;
    const _pl5 = _ah3 * _bh5 - _p5 + _ah3 * _bl5 + _al3 * _bh5 + _al3 * _bl5;
    const _th5 = _c4 + _p5;
    const _z5 = _th5 - _c4;
    const _tl5 = _c4 - (_th5 - _z5) + (_p5 - _z5);
    const _v6 = _tl5 + _pl5;
    const _v2_5 = _v6 + _v6;
    const _n5 = _p5 * _p5 > term;
    I2 = _n5 && _pl5 === 0 ? _th5 : _n5 && Math.abs(_th5 + _v2_5 - _th5 - _v2_5) > 0 ? _th5 + _v6 : (_n5 && _v6 === 0) || false || _b5 === 0 ? _th5 : +fmaSlow(0.2, _b5, _c4, _th5, _tl5, _pl5);
    sp.I1ForEvenPrev3 = sp.I1ForEvenPrev2;
    sp.I1ForEvenPrev2 = detrender;
    if (I1ForOddPrev3 !== 0.0) {
      tempReal2 = Math.atan(Q1 / I1ForOddPrev3) * sp.rad2Deg;
    }
  }
  let tempReal = sp.prevPhase - tempReal2;
  sp.prevPhase = tempReal2;
  if (tempReal < 1.0) {
    tempReal = 1.0;
  }
  if (tempReal > 1.0) {
    tempReal = sp.optInFastLimit / tempReal;
    if (tempReal < sp.optInSlowLimit) {
      tempReal = sp.optInSlowLimit;
    }
  } else {
    tempReal = sp.optInFastLimit;
  }
  const _a: number = 1 - tempReal;
  const _b6: number = sp.mama;
  const _c5: number = tempReal * inReal;
  const _p6 = _a * _b6;
  const _t9 = 134217729 * _a;
  const _ah4 = _t9 - (_t9 - _a);
  const _al4 = _a - _ah4;
  const _t10 = 134217729 * _b6;
  const _bh6 = _t10 - (_t10 - _b6);
  const _bl6 = _b6 - _bh6;
  const _pl6 = _ah4 * _bh6 - _p6 + _ah4 * _bl6 + _al4 * _bh6 + _al4 * _bl6;
  const _th6 = _c5 + _p6;
  const _z6 = _th6 - _c5;
  const _tl6 = _c5 - (_th6 - _z6) + (_p6 - _z6);
  const _v7 = _tl6 + _pl6;
  const _v2_6 = _v7 + _v7;
  const _n6 = _p6 * _p6 > term;
  const mama = _n6 && _pl6 === 0 ? _th6 : _n6 && Math.abs(_th6 + _v2_6 - _th6 - _v2_6) > 0 ? _th6 + _v7 : (_n6 && _v7 === 0) || _a === 0 || _b6 === 0 ? _th6 : +fmaSlow(_a, _b6, _c5, _th6, _tl6, _pl6);
  sp.mama = mama;
  const tempReal3 = tempReal * 0.5;
  const _a2: number = 1 - tempReal3;
  const _b7: number = sp.fama;
  const _c6: number = tempReal3 * mama;
  const _p7 = _a2 * _b7;
  const _t11 = 134217729 * _a2;
  const _ah5 = _t11 - (_t11 - _a2);
  const _al5 = _a2 - _ah5;
  const _t12 = 134217729 * _b7;
  const _bh7 = _t12 - (_t12 - _b7);
  const _bl7 = _b7 - _bh7;
  const _pl7 = _ah5 * _bh7 - _p7 + _ah5 * _bl7 + _al5 * _bh7 + _al5 * _bl7;
  const _th7 = _c6 + _p7;
  const _z7 = _th7 - _c6;
  const _tl7 = _c6 - (_th7 - _z7) + (_p7 - _z7);
  const _v8 = _tl7 + _pl7;
  const _v2_7 = _v8 + _v8;
  const _n7 = _p7 * _p7 > term;
  const fama = _n7 && _pl7 === 0 ? _th7 : _n7 && Math.abs(_th7 + _v2_7 - _th7 - _v2_7) > 0 ? _th7 + _v8 : (_n7 && _v8 === 0) || _a2 === 0 || _b7 === 0 ? _th7 : +fmaSlow(_a2, _b7, _c6, _th7, _tl7, _pl7);
  sp.fama = fama;
  sp.cur_outFAMA = fama;
  sp.cur_outMAMA = mama;
  const _b8: number = sp.prevI2;
  const _c7: number = Q2 * sp.prevQ2;
  const _p8 = I2 * _b8;
  const _t13 = 134217729 * I2;
  const _ah6 = _t13 - (_t13 - I2);
  const _al6 = I2 - _ah6;
  const _t14 = 134217729 * _b8;
  const _bh8 = _t14 - (_t14 - _b8);
  const _bl8 = _b8 - _bh8;
  const _pl8 = _ah6 * _bh8 - _p8 + _ah6 * _bl8 + _al6 * _bh8 + _al6 * _bl8;
  const _th8 = _c7 + _p8;
  const _z8 = _th8 - _c7;
  const _tl8 = _c7 - (_th8 - _z8) + (_p8 - _z8);
  const _v9 = _tl8 + _pl8;
  const _v2_8 = _v9 + _v9;
  const _n8 = _p8 * _p8 > term;
  const _fma10 = _n8 && _pl8 === 0 ? _th8 : _n8 && Math.abs(_th8 + _v2_8 - _th8 - _v2_8) > 0 ? _th8 + _v9 : (_n8 && _v9 === 0) || I2 === 0 || _b8 === 0 ? _th8 : +fmaSlow(I2, _b8, _c7, _th8, _tl8, _pl8);
  const _b9: number = sp.Re;
  const _c8: number = 0.2 * _fma10;
  const _p9 = 0.8 * _b9;
  const _t15 = 134217729 * 0.8;
  const _ah7 = _t15 - (_t15 - 0.8);
  const _al7 = 0.8 - _ah7;
  const _t16 = 134217729 * _b9;
  const _bh9 = _t16 - (_t16 - _b9);
  const _bl9 = _b9 - _bh9;
  const _pl9 = _ah7 * _bh9 - _p9 + _ah7 * _bl9 + _al7 * _bh9 + _al7 * _bl9;
  const _th9 = _c8 + _p9;
  const _z9 = _th9 - _c8;
  const _tl9 = _c8 - (_th9 - _z9) + (_p9 - _z9);
  const _v10 = _tl9 + _pl9;
  const _v2_9 = _v10 + _v10;
  const _n9 = _p9 * _p9 > term;
  const Re = _n9 && _pl9 === 0 ? _th9 : _n9 && Math.abs(_th9 + _v2_9 - _th9 - _v2_9) > 0 ? _th9 + _v10 : (_n9 && _v10 === 0) || false || _b9 === 0 ? _th9 : +fmaSlow(0.8, _b9, _c8, _th9, _tl9, _pl9);
  sp.Re = Re;
  const _b10: number = sp.Im;
  const _c9: number = 0.2 * (I2 * sp.prevQ2 - Q2 * _b8);
  const _p10 = 0.8 * _b10;
  const _t17 = 134217729 * _b10;
  const _bh10 = _t17 - (_t17 - _b10);
  const _bl10 = _b10 - _bh10;
  const _pl10 = _ah7 * _bh10 - _p10 + _ah7 * _bl10 + _al7 * _bh10 + _al7 * _bl10;
  const _th10 = _c9 + _p10;
  const _z10 = _th10 - _c9;
  const _tl10 = _c9 - (_th10 - _z10) + (_p10 - _z10);
  const _v11 = _tl10 + _pl10;
  const _v2_10 = _v11 + _v11;
  const _n10 = _p10 * _p10 > term;
  const Im = _n10 && _pl10 === 0 ? _th10 : _n10 && Math.abs(_th10 + _v2_10 - _th10 - _v2_10) > 0 ? _th10 + _v11 : (_n10 && _v11 === 0) || false || _b10 === 0 ? _th10 : +fmaSlow(0.8, _b10, _c9, _th10, _tl10, _pl10);
  sp.Im = Im;
  sp.prevQ2 = Q2;
  sp.prevI2 = I2;
  if (Im !== 0.0 && Re !== 0.0) {
    sp.period = 360.0 / (Math.atan(Im / Re) * sp.rad2Deg);
  }
  const tempReal2_2 = 1.5 * _b;
  if (sp.period > tempReal2_2) {
    sp.period = tempReal2_2;
  }
  const tempReal2_3 = 0.67 * _b;
  if (sp.period < tempReal2_3) {
    sp.period = tempReal2_3;
  }
  if (sp.period < 6) {
    sp.period = 6;
  } else if (sp.period > 50) {
    sp.period = 50;
  }
  const _b11: number = sp.period;
  const _c10: number = 0.8 * _b;
  const _p11 = 0.2 * _b11;
  const _t18 = 134217729 * 0.2;
  const _ah8 = _t18 - (_t18 - 0.2);
  const _al8 = 0.2 - _ah8;
  const _t19 = 134217729 * _b11;
  const _bh11 = _t19 - (_t19 - _b11);
  const _bl11 = _b11 - _bh11;
  const _pl11 = _ah8 * _bh11 - _p11 + _ah8 * _bl11 + _al8 * _bh11 + _al8 * _bl11;
  const _th11 = _c10 + _p11;
  const _z11 = _th11 - _c10;
  const _tl11 = _c10 - (_th11 - _z11) + (_p11 - _z11);
  const _v12 = _tl11 + _pl11;
  const _v2_11 = _v12 + _v12;
  const _n11 = _p11 * _p11 > term;
  const period_ = _n11 && _pl11 === 0 ? _th11 : _n11 && Math.abs(_th11 + _v2_11 - _th11 - _v2_11) > 0 ? _th11 + _v12 : (_n11 && _v12 === 0) || false || _b11 === 0 ? _th11 : +fmaSlow(0.2, _b11, _c10, _th11, _tl11, _pl11);
  sp.period = period_;
  const ringPosL_trailingWMAIdx = sp.ringPos_trailingWMAIdx;
  ring_trailingWMAIdx_inReal[ringPosL_trailingWMAIdx] = inReal;
  const ringPosL_trailingWMAIdx2 = ringPosL_trailingWMAIdx + 1;
  sp.ringPos_trailingWMAIdx = ringPosL_trailingWMAIdx2 & ((ringPosL_trailingWMAIdx2 - sp.ringCap_trailingWMAIdx) >> 31);
  sp.streamParity = 1 - streamParity;
}

function mamaOpenImpl(
  sp: MamaStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInFastLimit: number,
  optInSlowLimit: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMAMA: Float64Array,
  outFAMA: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let i = 0;
  let lookbackTotal = 0;
  let today = 0;
  let tempReal = 0;
  let tempReal2 = 0;
  let adjustedPrevPeriod = 0;
  let period = 0;
  let trailingWMAIdx = 0;
  let periodWMASum = 0;
  let periodWMASub = 0;
  let trailingWMAValue = 0;
  let smoothedValue = 0;
  let a = 0;
  let b = 0;
  let hilbertTempReal = 0;
  let hilbertIdx = 0;
  const detrender_Odd = new Float64Array(3);
  const detrender_Even = new Float64Array(3);
  let detrender = 0;
  let prev_detrender_Odd = 0;
  let prev_detrender_Even = 0;
  let prev_detrender_input_Odd = 0;
  let prev_detrender_input_Even = 0;
  const Q1_Odd = new Float64Array(3);
  const Q1_Even = new Float64Array(3);
  let Q1 = 0;
  let prev_Q1_Odd = 0;
  let prev_Q1_Even = 0;
  let prev_Q1_input_Odd = 0;
  let prev_Q1_input_Even = 0;
  const jI_Odd = new Float64Array(3);
  const jI_Even = new Float64Array(3);
  let jI = 0;
  let prev_jI_Odd = 0;
  let prev_jI_Even = 0;
  let prev_jI_input_Odd = 0;
  let prev_jI_input_Even = 0;
  const jQ_Odd = new Float64Array(3);
  const jQ_Even = new Float64Array(3);
  let jQ = 0;
  let prev_jQ_Odd = 0;
  let prev_jQ_Even = 0;
  let prev_jQ_input_Odd = 0;
  let prev_jQ_input_Even = 0;
  let Q2 = 0;
  let I2 = 0;
  let prevQ2 = 0;
  let prevI2 = 0;
  let Re = 0;
  let Im = 0;
  let I1ForOddPrev2 = 0;
  let I1ForOddPrev3 = 0;
  let I1ForEvenPrev2 = 0;
  let I1ForEvenPrev3 = 0;
  let rad2Deg = 0;
  let mama = 0;
  let fama = 0;
  let todayValue = 0;
  let prevPhase = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastLimit === Core.REAL_DEFAULT) {
    optInFastLimit = 0.5;
  } else if (!(optInFastLimit >= 1e-2 && optInFastLimit <= 9.9e-1)) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowLimit === Core.REAL_DEFAULT) {
    optInSlowLimit = 0.05;
  } else if (!(optInSlowLimit >= 1e-2 && optInSlowLimit <= 9.9e-1)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  a = 0.0962;
  b = 0.5769;
  /* Variable used for the price smoother (a weighted moving average). */
  /* Variables used for the Hilbert Transormation */
  /* Constant */
  rad2Deg = 180.0 / (4.0 * Math.atan(1));
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = mamaLookbackPositional(optInFastLimit, optInSlowLimit, core);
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
  outBegIdx.value = startIdx;
  /* Initialize the price smoother, which is simply a weighted
   * moving average of the price.
   * To understand this algorithm, I strongly suggest to understand
   * first how TA_WMA is done.
   */
  trailingWMAIdx = startIdx - lookbackTotal;
  today = trailingWMAIdx;
  /* Initialization is same as WMA, except loop is unrolled
   * for speed optimization.
   */
  tempReal = inReal[today++];
  periodWMASub = tempReal;
  periodWMASum = tempReal;
  tempReal = inReal[today++];
  periodWMASub += tempReal;
  periodWMASum += tempReal * 2.0;
  tempReal = inReal[today++];
  periodWMASub += tempReal;
  periodWMASum += tempReal * 3.0;
  trailingWMAValue = 0.0;
  /* Subsequent WMA value are evaluated by using
   * the DO_PRICE_WMA macro.
   */
  i = 9;
  do {
    tempReal = inReal[today++];
    periodWMASub += tempReal;
    periodWMASub -= trailingWMAValue;
    periodWMASum += tempReal * 4.0;
    trailingWMAValue = inReal[trailingWMAIdx++];
    smoothedValue = periodWMASum * 0.1;
    periodWMASum -= periodWMASub;
  } while (--i !== 0);
  /* Initialize the circular buffers used by the hilbert
   * transform logic.
   * A buffer is used for odd day and another for even days.
   * This minimize the number of memory access and floating point
   * operations needed (note also that by using static circular buffer,
   * no large dynamic memory allocation is needed for storing
   * intermediate calculation!).
   */
  hilbertIdx = 0;
  detrender_Odd[0] = 0.0;
  detrender_Odd[1] = 0.0;
  detrender_Odd[2] = 0.0;
  detrender_Even[0] = 0.0;
  detrender_Even[1] = 0.0;
  detrender_Even[2] = 0.0;
  detrender = 0.0;
  prev_detrender_Odd = 0.0;
  prev_detrender_Even = 0.0;
  prev_detrender_input_Odd = 0.0;
  prev_detrender_input_Even = 0.0;
  Q1_Odd[0] = 0.0;
  Q1_Odd[1] = 0.0;
  Q1_Odd[2] = 0.0;
  Q1_Even[0] = 0.0;
  Q1_Even[1] = 0.0;
  Q1_Even[2] = 0.0;
  Q1 = 0.0;
  prev_Q1_Odd = 0.0;
  prev_Q1_Even = 0.0;
  prev_Q1_input_Odd = 0.0;
  prev_Q1_input_Even = 0.0;
  jI_Odd[0] = 0.0;
  jI_Odd[1] = 0.0;
  jI_Odd[2] = 0.0;
  jI_Even[0] = 0.0;
  jI_Even[1] = 0.0;
  jI_Even[2] = 0.0;
  jI = 0.0;
  prev_jI_Odd = 0.0;
  prev_jI_Even = 0.0;
  prev_jI_input_Odd = 0.0;
  prev_jI_input_Even = 0.0;
  jQ_Odd[0] = 0.0;
  jQ_Odd[1] = 0.0;
  jQ_Odd[2] = 0.0;
  jQ_Even[0] = 0.0;
  jQ_Even[1] = 0.0;
  jQ_Even[2] = 0.0;
  jQ = 0.0;
  prev_jQ_Odd = 0.0;
  prev_jQ_Even = 0.0;
  prev_jQ_input_Odd = 0.0;
  prev_jQ_input_Even = 0.0;
  period = 0.0;
  outIdx = 0;
  prevQ2 = 0.0;
  prevI2 = prevQ2;
  Im = 0.0;
  Re = Im;
  fama = 0.0;
  mama = fama;
  I1ForEvenPrev3 = 0.0;
  I1ForOddPrev3 = I1ForEvenPrev3;
  I1ForEvenPrev2 = 0.0;
  I1ForOddPrev2 = I1ForEvenPrev2;
  prevPhase = 0.0;
  /* The code is speed optimized and is most likely very
   * hard to follow if you do not already know well the
   * original algorithm.
   * To understadn better, it is strongly suggested to look
   * first at the Excel implementation in "test_MAMA.xls" included
   * in this package.
   */
  while (today <= endIdx) {
    {
      const _a: number = 0.075, _b: number = period, _c: number = 0.54;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      adjustedPrevPeriod = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    todayValue = inReal[today];
    periodWMASub += todayValue;
    periodWMASub -= trailingWMAValue;
    periodWMASum += todayValue * 4.0;
    trailingWMAValue = inReal[trailingWMAIdx++];
    smoothedValue = periodWMASum * 0.1;
    periodWMASum -= periodWMASub;
    if (((today % 2) | 0) === 0) {
      /* Do the Hilbert Transforms for even price bar */
      hilbertTempReal = a * smoothedValue;
      detrender = -detrender_Even[hilbertIdx];
      detrender_Even[hilbertIdx] = hilbertTempReal;
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Even;
      prev_detrender_Even = b * prev_detrender_input_Even;
      detrender += prev_detrender_Even;
      prev_detrender_input_Even = smoothedValue;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a * detrender;
      Q1 = -Q1_Even[hilbertIdx];
      Q1_Even[hilbertIdx] = hilbertTempReal;
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Even;
      prev_Q1_Even = b * prev_Q1_input_Even;
      Q1 += prev_Q1_Even;
      prev_Q1_input_Even = detrender;
      Q1 *= adjustedPrevPeriod;
      hilbertTempReal = a * I1ForEvenPrev3;
      jI = -jI_Even[hilbertIdx];
      jI_Even[hilbertIdx] = hilbertTempReal;
      jI += hilbertTempReal;
      jI -= prev_jI_Even;
      prev_jI_Even = b * prev_jI_input_Even;
      jI += prev_jI_Even;
      prev_jI_input_Even = I1ForEvenPrev3;
      jI *= adjustedPrevPeriod;
      hilbertTempReal = a * Q1;
      jQ = -jQ_Even[hilbertIdx];
      jQ_Even[hilbertIdx] = hilbertTempReal;
      jQ += hilbertTempReal;
      jQ -= prev_jQ_Even;
      prev_jQ_Even = b * prev_jQ_input_Even;
      jQ += prev_jQ_Even;
      prev_jQ_input_Even = Q1;
      jQ *= adjustedPrevPeriod;
      if (++hilbertIdx === 3) {
        hilbertIdx = 0;
      }
      {
        const _a: number = 0.2, _b: number = Q1 + jI, _c: number = 0.8 * prevQ2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        Q2 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = 0.2, _b: number = I1ForEvenPrev3 - jQ, _c: number = 0.8 * prevI2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        I2 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      /* The variable I1 is the detrender delayed for
       * 3 price bars.
       *
       * Save the current detrender value for being
       * used by the "odd" logic later.
       */
      I1ForOddPrev3 = I1ForOddPrev2;
      I1ForOddPrev2 = detrender;
      /* Put Alpha in tempReal2 */
      if (I1ForEvenPrev3 !== 0.0) {
        tempReal2 = Math.atan(Q1 / I1ForEvenPrev3) * rad2Deg;
      } else {
        tempReal2 = 0.0;
      }
    } else {
      /* Do the Hilbert Transforms for odd price bar */
      hilbertTempReal = a * smoothedValue;
      detrender = -detrender_Odd[hilbertIdx];
      detrender_Odd[hilbertIdx] = hilbertTempReal;
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Odd;
      prev_detrender_Odd = b * prev_detrender_input_Odd;
      detrender += prev_detrender_Odd;
      prev_detrender_input_Odd = smoothedValue;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a * detrender;
      Q1 = -Q1_Odd[hilbertIdx];
      Q1_Odd[hilbertIdx] = hilbertTempReal;
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Odd;
      prev_Q1_Odd = b * prev_Q1_input_Odd;
      Q1 += prev_Q1_Odd;
      prev_Q1_input_Odd = detrender;
      Q1 *= adjustedPrevPeriod;
      hilbertTempReal = a * I1ForOddPrev3;
      jI = -jI_Odd[hilbertIdx];
      jI_Odd[hilbertIdx] = hilbertTempReal;
      jI += hilbertTempReal;
      jI -= prev_jI_Odd;
      prev_jI_Odd = b * prev_jI_input_Odd;
      jI += prev_jI_Odd;
      prev_jI_input_Odd = I1ForOddPrev3;
      jI *= adjustedPrevPeriod;
      hilbertTempReal = a * Q1;
      jQ = -jQ_Odd[hilbertIdx];
      jQ_Odd[hilbertIdx] = hilbertTempReal;
      jQ += hilbertTempReal;
      jQ -= prev_jQ_Odd;
      prev_jQ_Odd = b * prev_jQ_input_Odd;
      jQ += prev_jQ_Odd;
      prev_jQ_input_Odd = Q1;
      jQ *= adjustedPrevPeriod;
      {
        const _a: number = 0.2, _b: number = Q1 + jI, _c: number = 0.8 * prevQ2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        Q2 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      {
        const _a: number = 0.2, _b: number = I1ForOddPrev3 - jQ, _c: number = 0.8 * prevI2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        I2 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      /* The varaiable I1 is the detrender delayed for
       * 3 price bars.
       *
       * Save the current detrender value for being
       * used by the "odd" logic later.
       */
      I1ForEvenPrev3 = I1ForEvenPrev2;
      I1ForEvenPrev2 = detrender;
      /* Put Alpha in tempReal2 */
      if (I1ForOddPrev3 !== 0.0) {
        tempReal2 = Math.atan(Q1 / I1ForOddPrev3) * rad2Deg;
      } else {
        tempReal2 = 0.0;
      }
    }
    /* Put Delta Phase into tempReal */
    tempReal = prevPhase - tempReal2;
    prevPhase = tempReal2;
    if (tempReal < 1.0) {
      tempReal = 1.0;
    }
    /* Put Alpha into tempReal */
    if (tempReal > 1.0) {
      tempReal = optInFastLimit / tempReal;
      if (tempReal < optInSlowLimit) {
        tempReal = optInSlowLimit;
      }
    } else {
      tempReal = optInFastLimit;
    }
    /* Calculate MAMA, FAMA */
    {
      const _a: number = 1 - tempReal, _b: number = mama, _c: number = tempReal * todayValue;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      mama = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    tempReal *= 0.5;
    {
      const _a: number = 1 - tempReal, _b: number = fama, _c: number = tempReal * mama;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      fama = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    if (today >= startIdx) {
      outFAMA[((outIdx * outStride) | 0)] = fama;
      outMAMA[((outIdx++ * outStride) | 0)] = mama;
    }
    /* Adjust the period for next price bar */
    let _fma21: number;
    {
      const _a: number = I2, _b: number = prevI2, _c: number = Q2 * prevQ2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      _fma21 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = 0.8, _b: number = Re, _c: number = 0.2 * _fma21;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      Re = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = 0.8, _b: number = Im, _c: number = 0.2 * (I2 * prevQ2 - Q2 * prevI2);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      Im = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    prevQ2 = Q2;
    prevI2 = I2;
    tempReal = period;
    if (Im !== 0.0 && Re !== 0.0) {
      period = 360.0 / (Math.atan(Im / Re) * rad2Deg);
    }
    tempReal2 = 1.5 * tempReal;
    if (period > tempReal2) {
      period = tempReal2;
    }
    tempReal2 = 0.67 * tempReal;
    if (period < tempReal2) {
      period = tempReal2;
    }
    if (period < 6) {
      period = 6;
    } else if (period > 50) {
      period = 50;
    }
    {
      const _a: number = 0.2, _b: number = period, _c: number = 0.8 * tempReal;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      period = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    /* Ooof... let's do the next price bar now! */
    today += 1;
  }
  /* Default return values */
  outNBElement.value = outIdx;
  const cap_trailingWMAIdx = today - trailingWMAIdx;
  if (cap_trailingWMAIdx < 1 || cap_trailingWMAIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingWMAIdx = cap_trailingWMAIdx > 0 ? cap_trailingWMAIdx : 1;
  const capRing_trailingWMAIdx_inReal = new Float64Array(allocN_trailingWMAIdx);
  capRing_trailingWMAIdx_inReal.set(inReal.subarray(historyLen - cap_trailingWMAIdx, historyLen), 0);
  sp.optInFastLimit = optInFastLimit;
  sp.optInSlowLimit = optInSlowLimit;
  sp.period = period;
  sp.periodWMASum = periodWMASum;
  sp.periodWMASub = periodWMASub;
  sp.trailingWMAValue = trailingWMAValue;
  sp.a = a;
  sp.b = b;
  sp.hilbertIdx = hilbertIdx;
  sp.detrender_Odd = detrender_Odd;
  sp.detrender_Even = detrender_Even;
  sp.prev_detrender_Odd = prev_detrender_Odd;
  sp.prev_detrender_Even = prev_detrender_Even;
  sp.prev_detrender_input_Odd = prev_detrender_input_Odd;
  sp.prev_detrender_input_Even = prev_detrender_input_Even;
  sp.Q1_Odd = Q1_Odd;
  sp.Q1_Even = Q1_Even;
  sp.prev_Q1_Odd = prev_Q1_Odd;
  sp.prev_Q1_Even = prev_Q1_Even;
  sp.prev_Q1_input_Odd = prev_Q1_input_Odd;
  sp.prev_Q1_input_Even = prev_Q1_input_Even;
  sp.jI_Odd = jI_Odd;
  sp.jI_Even = jI_Even;
  sp.prev_jI_Odd = prev_jI_Odd;
  sp.prev_jI_Even = prev_jI_Even;
  sp.prev_jI_input_Odd = prev_jI_input_Odd;
  sp.prev_jI_input_Even = prev_jI_input_Even;
  sp.jQ_Odd = jQ_Odd;
  sp.jQ_Even = jQ_Even;
  sp.prev_jQ_Odd = prev_jQ_Odd;
  sp.prev_jQ_Even = prev_jQ_Even;
  sp.prev_jQ_input_Odd = prev_jQ_input_Odd;
  sp.prev_jQ_input_Even = prev_jQ_input_Even;
  sp.prevQ2 = prevQ2;
  sp.prevI2 = prevI2;
  sp.Re = Re;
  sp.Im = Im;
  sp.I1ForOddPrev2 = I1ForOddPrev2;
  sp.I1ForOddPrev3 = I1ForOddPrev3;
  sp.I1ForEvenPrev2 = I1ForEvenPrev2;
  sp.I1ForEvenPrev3 = I1ForEvenPrev3;
  sp.rad2Deg = rad2Deg;
  sp.mama = mama;
  sp.fama = fama;
  sp.prevPhase = prevPhase;
  sp.streamParity = historyLen % 2;
  sp.ringPos_trailingWMAIdx = 0;
  sp.ringCap_trailingWMAIdx = cap_trailingWMAIdx;
  sp.ring_trailingWMAIdx_inReal = capRing_trailingWMAIdx_inReal;
  sp.cur_outMAMA = outMAMA[(outNBElement.value - 1) * outStride];
  sp.cur_outFAMA = outFAMA[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function mamaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInFastLimit: number,
  optInSlowLimit: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outMAMA: Float64Array,
  outFAMA: Float64Array,
): MamaStream {
  const sp = MamaStream.of();
  const retCode = mamaOpenImpl(sp, core, inReal, startIdx, optInFastLimit, optInSlowLimit, outBegIdx, outNBElement, outMAMA, outFAMA, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAMA openAndFill', inReal.length, startIdx, mamaLookbackPositional(optInFastLimit, optInSlowLimit, core));
  }
  if (retCode === RetCode.BAD_PARAM && mamaLookbackPositional(optInFastLimit, optInSlowLimit, core) < 0) {
    throw rejectedParams('MAMA openAndFill', PARAM_RANGES, optInFastLimit, optInSlowLimit);
  }
  throw streamFailure('MAMA openAndFill', retCode);
}

/** @internal */
export function mamaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInFastLimit: number,
  optInSlowLimit: number,
): MamaStream {
  const sp = MamaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outMAMA = new Float64Array(1);
  const sink_outFAMA = new Float64Array(1);
  const retCode = mamaOpenImpl(sp, core, inReal, startIdx, optInFastLimit, optInSlowLimit, outBegIdx, outNBElement, sink_outMAMA, sink_outFAMA, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAMA open', inReal.length, startIdx, mamaLookbackPositional(optInFastLimit, optInSlowLimit, core));
  }
  if (retCode === RetCode.BAD_PARAM && mamaLookbackPositional(optInFastLimit, optInSlowLimit, core) < 0) {
    throw rejectedParams('MAMA open', PARAM_RANGES, optInFastLimit, optInSlowLimit);
  }
  throw streamFailure('MAMA open', retCode);
}

/** @internal */
export function mamaOpenPositional(
  inReal: ArrayLike<number>,
  optInFastLimit: number,
  optInSlowLimit: number,
  core: Core = Core.DEFAULT,
): MamaStream {
  optInFastLimit = requireReal('MAMA open', 'fastLimit', optInFastLimit);
  optInSlowLimit = requireReal('MAMA open', 'slowLimit', optInSlowLimit);
  requireArgument('MAMA open', 'real', inReal);
  requireHistory('MAMA open', 'real', inReal.length);
  return mamaOpenInternal(core, float64(inReal), 0, optInFastLimit, optInSlowLimit);
}

/** @internal */
export function mamaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInFastLimit: number,
  optInSlowLimit: number,
  outMAMA: Float64Array,
  outFAMA: Float64Array,
  core: Core = Core.DEFAULT,
): MamaStream {
  optInFastLimit = requireReal('MAMA openAndFill', 'fastLimit', optInFastLimit);
  optInSlowLimit = requireReal('MAMA openAndFill', 'slowLimit', optInSlowLimit);
  requireArgument('MAMA openAndFill', 'real', inReal);
  requireHistory('MAMA openAndFill', 'real', inReal.length);
  const guardLookback = mamaLookbackPositional(optInFastLimit, optInSlowLimit, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAMA openAndFill', PARAM_RANGES, optInFastLimit, optInSlowLimit);
  }
  const guardOutLen = openFillCount('MAMA openAndFill', inReal.length, guardLookback);
  requireOutput('MAMA openAndFill', 'outMama', outMAMA, guardOutLen, Float64Array);
  requireOutput('MAMA openAndFill', 'outFama', outFAMA, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outMAMA.buffer === inRealF64.buffer && outMAMA.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MAMA openAndFill', 'outMama', 'real');
  }
  if (outFAMA.buffer === inRealF64.buffer && outFAMA.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MAMA openAndFill', 'outFama', 'real');
  }
  if (outMAMA.buffer === outFAMA.buffer && outMAMA.byteOffset === outFAMA.byteOffset) {
    throw sharedMemory('MAMA openAndFill', 'outMama', 'outFama');
  }
  if (guardOutLen > 0 && overlaps(outMAMA, inRealF64)) {
    throw sharedMemory('MAMA openAndFill', 'outMama', 'real');
  }
  if (guardOutLen > 0 && overlaps(outFAMA, inRealF64)) {
    throw sharedMemory('MAMA openAndFill', 'outFama', 'real');
  }
  if (guardOutLen > 0 && overlaps(outMAMA, outFAMA)) {
    throw sharedMemory('MAMA openAndFill', 'outMama', 'outFama');
  }
  return mamaOpenAndFillInternal(core, inRealF64, 0, optInFastLimit, optInSlowLimit, new MInteger(), new MInteger(), outMAMA, outFAMA);
}

/**
 * Opens a live MAMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link mama} there.
 *
 * @param real - Warm-up history. Price series to smooth.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MamaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `mamaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, a real parameter that is not a
 *   number or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { mamaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = mamaOpen(series, { fastLimit: 0.5, slowLimit: 0.05 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function mamaOpen(real: ArrayLike<number>, options?: MamaOptions): MamaStream {
  const o = mamaOptionsOf('MAMA open', options);
  const optInFastLimit = orDefault(o.fastLimit, Core.REAL_DEFAULT);
  const optInSlowLimit = orDefault(o.slowLimit, Core.REAL_DEFAULT);
  const core = coreOf('MAMA open', o.core);
  return mamaOpenPositional(real, optInFastLimit, optInSlowLimit, core);
}

/**
 * {@link mamaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link mama}.
 *
 * @param real - Warm-up history. Price series to smooth.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MamaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link mama} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `mamaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, a real parameter that is not a
 *   number, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { mamaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, outMama, outFama } = mamaOpenAndFill(series, {
 *   fastLimit: 0.5,
 *   slowLimit: 0.05,
 * });
 * // outMama[k] is the value at bar begIdx + k
 * ```
 */
export function mamaOpenAndFill(real: ArrayLike<number>, options?: MamaOptions): MamaResult & { stream: MamaStream } {
  const o = mamaOptionsOf('MAMA openAndFill', options);
  const optInFastLimit = orDefault(o.fastLimit, Core.REAL_DEFAULT);
  const optInSlowLimit = orDefault(o.slowLimit, Core.REAL_DEFAULT);
  const core = coreOf('MAMA openAndFill', o.core);
  const capacity = fillCapacity(mamaLookbackPositional(optInFastLimit, optInSlowLimit, core), real);
  const outMAMA = o.outMama === undefined ? new Float64Array(capacity) : o.outMama;
  const outFAMA = o.outFama === undefined ? new Float64Array(capacity) : o.outFama;
  const stream = mamaOpenAndFillPositional(real, optInFastLimit, optInSlowLimit, outMAMA, outFAMA, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outMama: range.count === outMAMA.length ? outMAMA : outMAMA.subarray(0, range.count), outFama: range.count === outFAMA.length ? outFAMA : outFAMA.subarray(0, range.count) };
}

/** @internal */
export function mamaStepTape(sp: MamaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): void {
  let tempReal2 = 0;
  let adjustedPrevPeriod = 0;
  let hilbertTempReal = 0;
  let detrender = 0;
  let Q1 = 0;
  let jI = 0;
  let jQ = 0;
  let Q2 = 0;
  let I2 = 0;
  {
    const _a: number = 0.075, _b: number = sp.period, _c: number = 0.54;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    adjustedPrevPeriod = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  let todayValue = inReal;
  sp.periodWMASub += todayValue;
  sp.periodWMASub -= sp.trailingWMAValue;
  sp.periodWMASum += todayValue * 4.0;
  sp.trailingWMAValue = tape[(tapeBase - sp.ringCap_trailingWMAIdx) & tapeMask];
  let smoothedValue = sp.periodWMASum * 0.1;
  sp.periodWMASum -= sp.periodWMASub;
  if (sp.streamParity === 0) {
    /* Do the Hilbert Transforms for even price bar */
    hilbertTempReal = sp.a * smoothedValue;
    detrender = -sp.detrender_Even[sp.hilbertIdx];
    sp.detrender_Even[sp.hilbertIdx] = hilbertTempReal;
    detrender += hilbertTempReal;
    detrender -= sp.prev_detrender_Even;
    sp.prev_detrender_Even = sp.b * sp.prev_detrender_input_Even;
    detrender += sp.prev_detrender_Even;
    sp.prev_detrender_input_Even = smoothedValue;
    detrender *= adjustedPrevPeriod;
    hilbertTempReal = sp.a * detrender;
    Q1 = -sp.Q1_Even[sp.hilbertIdx];
    sp.Q1_Even[sp.hilbertIdx] = hilbertTempReal;
    Q1 += hilbertTempReal;
    Q1 -= sp.prev_Q1_Even;
    sp.prev_Q1_Even = sp.b * sp.prev_Q1_input_Even;
    Q1 += sp.prev_Q1_Even;
    sp.prev_Q1_input_Even = detrender;
    Q1 *= adjustedPrevPeriod;
    hilbertTempReal = sp.a * sp.I1ForEvenPrev3;
    jI = -sp.jI_Even[sp.hilbertIdx];
    sp.jI_Even[sp.hilbertIdx] = hilbertTempReal;
    jI += hilbertTempReal;
    jI -= sp.prev_jI_Even;
    sp.prev_jI_Even = sp.b * sp.prev_jI_input_Even;
    jI += sp.prev_jI_Even;
    sp.prev_jI_input_Even = sp.I1ForEvenPrev3;
    jI *= adjustedPrevPeriod;
    hilbertTempReal = sp.a * Q1;
    jQ = -sp.jQ_Even[sp.hilbertIdx];
    sp.jQ_Even[sp.hilbertIdx] = hilbertTempReal;
    jQ += hilbertTempReal;
    jQ -= sp.prev_jQ_Even;
    sp.prev_jQ_Even = sp.b * sp.prev_jQ_input_Even;
    jQ += sp.prev_jQ_Even;
    sp.prev_jQ_input_Even = Q1;
    jQ *= adjustedPrevPeriod;
    if (++sp.hilbertIdx === 3) {
      sp.hilbertIdx = 0;
    }
    {
      const _a: number = 0.2, _b: number = Q1 + jI, _c: number = 0.8 * sp.prevQ2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      Q2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = 0.2, _b: number = sp.I1ForEvenPrev3 - jQ, _c: number = 0.8 * sp.prevI2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      I2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    /* The variable I1 is the detrender delayed for
     * 3 price bars.
     *
     * Save the current detrender value for being
     * used by the "odd" logic later.
     */
    sp.I1ForOddPrev3 = sp.I1ForOddPrev2;
    sp.I1ForOddPrev2 = detrender;
    /* Put Alpha in tempReal2 */
    if (sp.I1ForEvenPrev3 !== 0.0) {
      tempReal2 = Math.atan(Q1 / sp.I1ForEvenPrev3) * sp.rad2Deg;
    } else {
      tempReal2 = 0.0;
    }
  } else {
    /* Do the Hilbert Transforms for odd price bar */
    hilbertTempReal = sp.a * smoothedValue;
    detrender = -sp.detrender_Odd[sp.hilbertIdx];
    sp.detrender_Odd[sp.hilbertIdx] = hilbertTempReal;
    detrender += hilbertTempReal;
    detrender -= sp.prev_detrender_Odd;
    sp.prev_detrender_Odd = sp.b * sp.prev_detrender_input_Odd;
    detrender += sp.prev_detrender_Odd;
    sp.prev_detrender_input_Odd = smoothedValue;
    detrender *= adjustedPrevPeriod;
    hilbertTempReal = sp.a * detrender;
    Q1 = -sp.Q1_Odd[sp.hilbertIdx];
    sp.Q1_Odd[sp.hilbertIdx] = hilbertTempReal;
    Q1 += hilbertTempReal;
    Q1 -= sp.prev_Q1_Odd;
    sp.prev_Q1_Odd = sp.b * sp.prev_Q1_input_Odd;
    Q1 += sp.prev_Q1_Odd;
    sp.prev_Q1_input_Odd = detrender;
    Q1 *= adjustedPrevPeriod;
    hilbertTempReal = sp.a * sp.I1ForOddPrev3;
    jI = -sp.jI_Odd[sp.hilbertIdx];
    sp.jI_Odd[sp.hilbertIdx] = hilbertTempReal;
    jI += hilbertTempReal;
    jI -= sp.prev_jI_Odd;
    sp.prev_jI_Odd = sp.b * sp.prev_jI_input_Odd;
    jI += sp.prev_jI_Odd;
    sp.prev_jI_input_Odd = sp.I1ForOddPrev3;
    jI *= adjustedPrevPeriod;
    hilbertTempReal = sp.a * Q1;
    jQ = -sp.jQ_Odd[sp.hilbertIdx];
    sp.jQ_Odd[sp.hilbertIdx] = hilbertTempReal;
    jQ += hilbertTempReal;
    jQ -= sp.prev_jQ_Odd;
    sp.prev_jQ_Odd = sp.b * sp.prev_jQ_input_Odd;
    jQ += sp.prev_jQ_Odd;
    sp.prev_jQ_input_Odd = Q1;
    jQ *= adjustedPrevPeriod;
    {
      const _a: number = 0.2, _b: number = Q1 + jI, _c: number = 0.8 * sp.prevQ2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      Q2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = 0.2, _b: number = sp.I1ForOddPrev3 - jQ, _c: number = 0.8 * sp.prevI2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      I2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    /* The varaiable I1 is the detrender delayed for
     * 3 price bars.
     *
     * Save the current detrender value for being
     * used by the "odd" logic later.
     */
    sp.I1ForEvenPrev3 = sp.I1ForEvenPrev2;
    sp.I1ForEvenPrev2 = detrender;
    /* Put Alpha in tempReal2 */
    if (sp.I1ForOddPrev3 !== 0.0) {
      tempReal2 = Math.atan(Q1 / sp.I1ForOddPrev3) * sp.rad2Deg;
    } else {
      tempReal2 = 0.0;
    }
  }
  /* Put Delta Phase into tempReal */
  let tempReal = sp.prevPhase - tempReal2;
  sp.prevPhase = tempReal2;
  if (tempReal < 1.0) {
    tempReal = 1.0;
  }
  /* Put Alpha into tempReal */
  if (tempReal > 1.0) {
    tempReal = sp.optInFastLimit / tempReal;
    if (tempReal < sp.optInSlowLimit) {
      tempReal = sp.optInSlowLimit;
    }
  } else {
    tempReal = sp.optInFastLimit;
  }
  /* Calculate MAMA, FAMA */
  {
    const _a: number = 1 - tempReal, _b: number = sp.mama, _c: number = tempReal * todayValue;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    sp.mama = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  tempReal *= 0.5;
  {
    const _a: number = 1 - tempReal, _b: number = sp.fama, _c: number = tempReal * sp.mama;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    sp.fama = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  sp.cur_outFAMA = sp.fama;
  sp.cur_outMAMA = sp.mama;
  /* Adjust the period for next price bar */
  let _fma32: number;
  {
    const _a: number = I2, _b: number = sp.prevI2, _c: number = Q2 * sp.prevQ2;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    _fma32 = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = 0.8, _b: number = sp.Re, _c: number = 0.2 * _fma32;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    sp.Re = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = 0.8, _b: number = sp.Im, _c: number = 0.2 * (I2 * sp.prevQ2 - Q2 * sp.prevI2);
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    sp.Im = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  sp.prevQ2 = Q2;
  sp.prevI2 = I2;
  tempReal = sp.period;
  if (sp.Im !== 0.0 && sp.Re !== 0.0) {
    sp.period = 360.0 / (Math.atan(sp.Im / sp.Re) * sp.rad2Deg);
  }
  tempReal2 = 1.5 * tempReal;
  if (sp.period > tempReal2) {
    sp.period = tempReal2;
  }
  tempReal2 = 0.67 * tempReal;
  if (sp.period < tempReal2) {
    sp.period = tempReal2;
  }
  if (sp.period < 6) {
    sp.period = 6;
  } else if (sp.period > 50) {
    sp.period = 50;
  }
  {
    const _a: number = 0.2, _b: number = sp.period, _c: number = 0.8 * tempReal;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    sp.period = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  /* Ooof... let's do the next price bar now! */
  sp.streamParity = 1 - sp.streamParity;
  sp.left--;
}

/** @internal */
export function mamaPeekTape(sp: MamaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number, out: MamaOut): void {
  let tempReal = 0;
  let tempReal2 = 0;
  let adjustedPrevPeriod = 0;
  let smoothedValue = 0;
  let hilbertTempReal = 0;
  let detrender = 0;
  let Q1 = 0;
  let todayValue = 0;
  let I1ForEvenPrev3 = sp.I1ForEvenPrev3;
  let I1ForOddPrev3 = sp.I1ForOddPrev3;
  let cur_outFAMA = 0;
  let cur_outMAMA = 0;
  let fama = sp.fama;
  let hilbertIdx = sp.hilbertIdx;
  let mama = sp.mama;
  let periodWMASub = sp.periodWMASub;
  let periodWMASum = sp.periodWMASum;
  let prevPhase = sp.prevPhase;
  let prev_Q1_Even = sp.prev_Q1_Even;
  let prev_Q1_Odd = sp.prev_Q1_Odd;
  let prev_Q1_input_Even = sp.prev_Q1_input_Even;
  let prev_Q1_input_Odd = sp.prev_Q1_input_Odd;
  let prev_detrender_Even = sp.prev_detrender_Even;
  let prev_detrender_Odd = sp.prev_detrender_Odd;
  let prev_detrender_input_Even = sp.prev_detrender_input_Even;
  let prev_detrender_input_Odd = sp.prev_detrender_input_Odd;
  let trailingWMAValue = sp.trailingWMAValue;
  {
    const _a: number = 0.075, _b: number = sp.period, _c: number = 0.54;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    adjustedPrevPeriod = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  todayValue = inReal;
  periodWMASub += todayValue;
  periodWMASub -= trailingWMAValue;
  periodWMASum += todayValue * 4.0;
  smoothedValue = periodWMASum * 0.1;
  periodWMASum -= periodWMASub;
  if (sp.streamParity === 0) {
    /* Do the Hilbert Transforms for even price bar */
    hilbertTempReal = sp.a * smoothedValue;
    detrender = -sp.detrender_Even[hilbertIdx];
    detrender += hilbertTempReal;
    detrender -= prev_detrender_Even;
    prev_detrender_Even = sp.b * prev_detrender_input_Even;
    detrender += prev_detrender_Even;
    detrender *= adjustedPrevPeriod;
    hilbertTempReal = sp.a * detrender;
    Q1 = -sp.Q1_Even[hilbertIdx];
    Q1 += hilbertTempReal;
    Q1 -= prev_Q1_Even;
    prev_Q1_Even = sp.b * prev_Q1_input_Even;
    Q1 += prev_Q1_Even;
    Q1 *= adjustedPrevPeriod;
    /* The variable I1 is the detrender delayed for
     * 3 price bars.
     *
     * Save the current detrender value for being
     * used by the "odd" logic later.
     */
    /* Put Alpha in tempReal2 */
    if (I1ForEvenPrev3 !== 0.0) {
      tempReal2 = Math.atan(Q1 / I1ForEvenPrev3) * sp.rad2Deg;
    } else {
      tempReal2 = 0.0;
    }
  } else {
    /* Do the Hilbert Transforms for odd price bar */
    hilbertTempReal = sp.a * smoothedValue;
    detrender = -sp.detrender_Odd[hilbertIdx];
    detrender += hilbertTempReal;
    detrender -= prev_detrender_Odd;
    prev_detrender_Odd = sp.b * prev_detrender_input_Odd;
    detrender += prev_detrender_Odd;
    detrender *= adjustedPrevPeriod;
    hilbertTempReal = sp.a * detrender;
    Q1 = -sp.Q1_Odd[hilbertIdx];
    Q1 += hilbertTempReal;
    Q1 -= prev_Q1_Odd;
    prev_Q1_Odd = sp.b * prev_Q1_input_Odd;
    Q1 += prev_Q1_Odd;
    Q1 *= adjustedPrevPeriod;
    /* The varaiable I1 is the detrender delayed for
     * 3 price bars.
     *
     * Save the current detrender value for being
     * used by the "odd" logic later.
     */
    /* Put Alpha in tempReal2 */
    if (I1ForOddPrev3 !== 0.0) {
      tempReal2 = Math.atan(Q1 / I1ForOddPrev3) * sp.rad2Deg;
    } else {
      tempReal2 = 0.0;
    }
  }
  /* Put Delta Phase into tempReal */
  tempReal = prevPhase - tempReal2;
  if (tempReal < 1.0) {
    tempReal = 1.0;
  }
  /* Put Alpha into tempReal */
  if (tempReal > 1.0) {
    tempReal = sp.optInFastLimit / tempReal;
    if (tempReal < sp.optInSlowLimit) {
      tempReal = sp.optInSlowLimit;
    }
  } else {
    tempReal = sp.optInFastLimit;
  }
  /* Calculate MAMA, FAMA */
  {
    const _a: number = 1 - tempReal, _b: number = mama, _c: number = tempReal * todayValue;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    mama = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  tempReal *= 0.5;
  {
    const _a: number = 1 - tempReal, _b: number = fama, _c: number = tempReal * mama;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    fama = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  cur_outFAMA = fama;
  cur_outMAMA = mama;
  out.outMama = cur_outMAMA;
  out.outFama = cur_outFAMA;
}

/** @internal */
export function mamaTapeDetach(sp: MamaStream): number {
  let reach = 0;
  sp.ring_trailingWMAIdx_inReal = new Float64Array(0);
  if (sp.ringCap_trailingWMAIdx > reach) {
    reach = sp.ringCap_trailingWMAIdx;
  }
  return reach;
}
