// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, lrsiLookbackPositional, lrsiOptionsOf } from '../shared/lrsi.ts';
import type { LrsiOptions, LrsiResult } from '../shared/lrsi.ts';
import type { lrsi } from '../batch/lrsi.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live LRSI stream: one value per closed bar, bit-identical to {@link lrsi} over
 * the same series. Open it with {@link lrsiOpen} or {@link lrsiOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/lrsi](https://ta-lib.org/functions/lrsi).
 */
export class LrsiStream {
  /** @internal */
  prevL0: number = 0;
  /** @internal */
  pole: number = 0;
  /** @internal */
  prevL1: number = 0;
  /** @internal */
  oneMinusPole: number = 0;
  /** @internal */
  prevL2: number = 0;
  /** @internal */
  prevL3: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): LrsiStream {
    return new LrsiStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link lrsi} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('LRSI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: The series to measure; Ehlers uses the
   *   close.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +lrsiUpdateEvent(this, real);
    }
    lrsiStepImpl(this, real);
    this.left = (left - 1) | 0;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: The series to measure; Ehlers uses the
   *   close.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('LRSI peek', 'real');
    }
    const sp = this;
    const prevL0 = sp.prevL0;
    const prevL1 = sp.prevL1;
    const prevL2 = sp.prevL2;
    const _a: number = sp.pole;
    const _b: number = prevL0 - real;
    const _p = _a * _b;
    const _t = 134217729 * _a;
    const _ah = _t - (_t - _a);
    const _al = _a - _ah;
    const _t2 = 134217729 * _b;
    const _bh = _t2 - (_t2 - _b);
    const _bl = _b - _bh;
    const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
    const _th = real + _p;
    const _z = _th - real;
    const _tl = real - (_th - _z) + (_p - _z);
    const _v = _tl + _pl;
    const _v2 = _v + _v;
    const term = 2 ** -1000;
    const _n = _p * _p > term;
    const l0 = _n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, real, _th, _tl, _pl);
    const _b2: number = prevL1 - l0;
    const _p2 = _a * _b2;
    const _t3 = 134217729 * _b2;
    const _bh2 = _t3 - (_t3 - _b2);
    const _bl2 = _b2 - _bh2;
    const _pl2 = _ah * _bh2 - _p2 + _ah * _bl2 + _al * _bh2 + _al * _bl2;
    const _th2 = prevL0 + _p2;
    const _z2 = _th2 - prevL0;
    const _tl2 = prevL0 - (_th2 - _z2) + (_p2 - _z2);
    const _v3 = _tl2 + _pl2;
    const _v2_2 = _v3 + _v3;
    const _n2 = _p2 * _p2 > term;
    const l1 = _n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a === 0 || _b2 === 0 ? _th2 : +fmaSlow(_a, _b2, prevL0, _th2, _tl2, _pl2);
    const _b3: number = prevL2 - l1;
    const _p3 = _a * _b3;
    const _t4 = 134217729 * _b3;
    const _bh3 = _t4 - (_t4 - _b3);
    const _bl3 = _b3 - _bh3;
    const _pl3 = _ah * _bh3 - _p3 + _ah * _bl3 + _al * _bh3 + _al * _bl3;
    const _th3 = prevL1 + _p3;
    const _z3 = _th3 - prevL1;
    const _tl3 = prevL1 - (_th3 - _z3) + (_p3 - _z3);
    const _v4 = _tl3 + _pl3;
    const _v2_3 = _v4 + _v4;
    const _n3 = _p3 * _p3 > term;
    const l2 = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a === 0 || _b3 === 0 ? _th3 : +fmaSlow(_a, _b3, prevL1, _th3, _tl3, _pl3);
    const _b4: number = sp.prevL3 - l2;
    const _p4 = _a * _b4;
    const _t5 = 134217729 * _b4;
    const _bh4 = _t5 - (_t5 - _b4);
    const _bl4 = _b4 - _bh4;
    const _pl4 = _ah * _bh4 - _p4 + _ah * _bl4 + _al * _bh4 + _al * _bl4;
    const _th4 = prevL2 + _p4;
    const _z4 = _th4 - prevL2;
    const _tl4 = prevL2 - (_th4 - _z4) + (_p4 - _z4);
    const _v5 = _tl4 + _pl4;
    const _v2_4 = _v5 + _v5;
    const _n4 = _p4 * _p4 > term;
    const l3 = _n4 && _pl4 === 0 ? _th4 : _n4 && Math.abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || _a === 0 || _b4 === 0 ? _th4 : +fmaSlow(_a, _b4, prevL2, _th4, _tl4, _pl4);
    const d0 = l0 - l1;
    const d1 = l1 - l2;
    const d2 = l2 - l3;
    const abs = Math.abs;
    const total = abs(d0) + abs(d1) + abs(d2);
    return !(abs(total * sp.oneMinusPole) <= 0.00000000000001 * (abs(l0) + abs(l3))) ? 0.5 * ((d0 + d1 + d2) / total + 1.0) : 0.5;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): LrsiStream {
    const c = new LrsiStream();
    c.prevL0 = this.prevL0;
    c.pole = this.pole;
    c.prevL1 = this.prevL1;
    c.oneMinusPole = this.oneMinusPole;
    c.prevL2 = this.prevL2;
    c.prevL3 = this.prevL3;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function lrsiUpdateEvent(sp: LrsiStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('LRSI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('LRSI update', 'real');
  }
  lrsiStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function lrsiStepImpl(sp: LrsiStream, inReal: number): void {
  const _a: number = sp.pole;
  const prevL0 = sp.prevL0;
  const _b: number = prevL0 - inReal;
  const _p = _a * _b;
  const _t = 134217729 * _a;
  const _ah = _t - (_t - _a);
  const _al = _a - _ah;
  const _t2 = 134217729 * _b;
  const _bh = _t2 - (_t2 - _b);
  const _bl = _b - _bh;
  const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
  const _th = inReal + _p;
  const _z = _th - inReal;
  const _tl = inReal - (_th - _z) + (_p - _z);
  const _v = _tl + _pl;
  const _v2 = _v + _v;
  const term = 2 ** -1000;
  const _n = _p * _p > term;
  const l0 = _n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, inReal, _th, _tl, _pl);
  const prevL1 = sp.prevL1;
  const _b2: number = prevL1 - l0;
  const _p2 = _a * _b2;
  const _t3 = 134217729 * _b2;
  const _bh2 = _t3 - (_t3 - _b2);
  const _bl2 = _b2 - _bh2;
  const _pl2 = _ah * _bh2 - _p2 + _ah * _bl2 + _al * _bh2 + _al * _bl2;
  const _th2 = prevL0 + _p2;
  const _z2 = _th2 - prevL0;
  const _tl2 = prevL0 - (_th2 - _z2) + (_p2 - _z2);
  const _v3 = _tl2 + _pl2;
  const _v2_2 = _v3 + _v3;
  const _n2 = _p2 * _p2 > term;
  const l1 = _n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a === 0 || _b2 === 0 ? _th2 : +fmaSlow(_a, _b2, prevL0, _th2, _tl2, _pl2);
  const prevL2 = sp.prevL2;
  const _b3: number = prevL2 - l1;
  const _p3 = _a * _b3;
  const _t4 = 134217729 * _b3;
  const _bh3 = _t4 - (_t4 - _b3);
  const _bl3 = _b3 - _bh3;
  const _pl3 = _ah * _bh3 - _p3 + _ah * _bl3 + _al * _bh3 + _al * _bl3;
  const _th3 = prevL1 + _p3;
  const _z3 = _th3 - prevL1;
  const _tl3 = prevL1 - (_th3 - _z3) + (_p3 - _z3);
  const _v4 = _tl3 + _pl3;
  const _v2_3 = _v4 + _v4;
  const _n3 = _p3 * _p3 > term;
  const l2 = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a === 0 || _b3 === 0 ? _th3 : +fmaSlow(_a, _b3, prevL1, _th3, _tl3, _pl3);
  const _b4: number = sp.prevL3 - l2;
  const _p4 = _a * _b4;
  const _t5 = 134217729 * _b4;
  const _bh4 = _t5 - (_t5 - _b4);
  const _bl4 = _b4 - _bh4;
  const _pl4 = _ah * _bh4 - _p4 + _ah * _bl4 + _al * _bh4 + _al * _bl4;
  const _th4 = prevL2 + _p4;
  const _z4 = _th4 - prevL2;
  const _tl4 = prevL2 - (_th4 - _z4) + (_p4 - _z4);
  const _v5 = _tl4 + _pl4;
  const _v2_4 = _v5 + _v5;
  const _n4 = _p4 * _p4 > term;
  const l3 = _n4 && _pl4 === 0 ? _th4 : _n4 && Math.abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || _a === 0 || _b4 === 0 ? _th4 : +fmaSlow(_a, _b4, prevL2, _th4, _tl4, _pl4);
  sp.prevL0 = l0;
  sp.prevL1 = l1;
  sp.prevL2 = l2;
  sp.prevL3 = l3;
  const d0 = l0 - l1;
  const d1 = l1 - l2;
  const d2 = l2 - l3;
  const abs = Math.abs;
  const total = abs(d0) + abs(d1) + abs(d2);
  if (!(abs(total * sp.oneMinusPole) <= 0.00000000000001 * (abs(l0) + abs(l3)))) {
    sp.cur_outReal = 0.5 * ((d0 + d1 + d2) / total + 1.0);
  } else {
    sp.cur_outReal = 0.5;
  }
}

function lrsiOpenImpl(
  sp: LrsiStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInGamma: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let x0 = 0;
  let l0 = 0;
  let l1 = 0;
  let l2 = 0;
  let l3 = 0;
  let prevL0 = 0;
  let pole = 0;
  let prevL1 = 0;
  let oneMinusPole = 0;
  let prevL2 = 0;
  let prevL3 = 0;
  let d0 = 0;
  let d1 = 0;
  let d2 = 0;
  let net = 0;
  let total = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInGamma === Core.REAL_DEFAULT) {
    optInGamma = 0.5;
  } else if (!(optInGamma >= 0e0 && optInGamma <= 9.9e-1)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* prevL0, prevL1 and prevL2 are declared between constants for the C stream
   * handle: side by side, gcc stores them as one vector, and the next bar's
   * loads wait for it.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = lrsiLookbackPositional(optInGamma, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* A local, not optInGamma, in the loops: its products are what fuses. */
  pole = optInGamma;
  oneMinusPole = 1.0 - pole;
  /* Seed: the steady state of a constant input equal to the first bar. */
  today = startIdx - lookbackTotal;
  prevL0 = inReal[today];
  prevL1 = prevL0;
  prevL2 = prevL0;
  prevL3 = prevL0;
  today += 1;
  i = lookbackTotal - 1;
  while (i !== 0) {
    x0 = inReal[today];
    {
      const _a: number = pole, _b: number = prevL0 - x0, _c: number = x0;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      l0 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = pole, _b: number = prevL1 - l0, _c: number = prevL0;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      l1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = pole, _b: number = prevL2 - l1, _c: number = prevL1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      l2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = pole, _b: number = prevL3 - l2, _c: number = prevL2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      l3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    prevL0 = l0;
    prevL1 = l1;
    prevL2 = l2;
    prevL3 = l3;
    today += 1;
    i -= 1;
  }
  outIdx = 0;
  while (today <= endIdx) {
    /* Each tap in two operations: g*(own previous - l) + previous of the tap
     * before is the formula's three terms, and exact on a constant input.
     */
    x0 = inReal[today];
    {
      const _a: number = pole, _b: number = prevL0 - x0, _c: number = x0;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      l0 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = pole, _b: number = prevL1 - l0, _c: number = prevL0;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      l1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = pole, _b: number = prevL2 - l1, _c: number = prevL1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      l2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = pole, _b: number = prevL3 - l2, _c: number = prevL2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      l3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    prevL0 = l0;
    prevL1 = l1;
    prevL2 = l2;
    prevL3 = l3;
    /* CU/(CU + CD) without a branch: total = CU + CD and net = CU - CD.
     * Keep both sums in the same order: |net| <= total then holds after
     * rounding too, so the output stays in [0, 1] and is exactly 0 or 1 when
     * the three differences share a sign.
     */
    d0 = l0 - l1;
    d1 = l1 - l2;
    d2 = l2 - l3;
    net = d0 + d1 + d2;
    total = Math.abs(d0) + Math.abs(d1) + Math.abs(d2);
    /* On a flat input the taps come to rest up to about 1/(1 - gamma) rounding
     * errors apart, so the band has to widen by that factor.
     */
    if (!(Math.abs(total * oneMinusPole) <= 0.00000000000001 * (Math.abs(l0) + Math.abs(l3)))) {
      outReal[((outIdx * outStride) | 0)] = 0.5 * (net / total + 1.0);
    } else {
      outReal[((outIdx * outStride) | 0)] = 0.5;
    }
    outIdx = outIdx + 1;
    today += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.prevL0 = prevL0;
  sp.pole = pole;
  sp.prevL1 = prevL1;
  sp.oneMinusPole = oneMinusPole;
  sp.prevL2 = prevL2;
  sp.prevL3 = prevL3;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function lrsiOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInGamma: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): LrsiStream {
  const sp = LrsiStream.of();
  const retCode = lrsiOpenImpl(sp, core, inReal, startIdx, optInGamma, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('LRSI openAndFill', inReal.length, startIdx, lrsiLookbackPositional(optInGamma, core));
  }
  if (retCode === RetCode.BAD_PARAM && lrsiLookbackPositional(optInGamma, core) < 0) {
    throw rejectedParams('LRSI openAndFill', PARAM_RANGES, optInGamma);
  }
  throw streamFailure('LRSI openAndFill', retCode);
}

/** @internal */
export function lrsiOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInGamma: number,
): LrsiStream {
  const sp = LrsiStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = lrsiOpenImpl(sp, core, inReal, startIdx, optInGamma, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('LRSI open', inReal.length, startIdx, lrsiLookbackPositional(optInGamma, core));
  }
  if (retCode === RetCode.BAD_PARAM && lrsiLookbackPositional(optInGamma, core) < 0) {
    throw rejectedParams('LRSI open', PARAM_RANGES, optInGamma);
  }
  throw streamFailure('LRSI open', retCode);
}

/** @internal */
export function lrsiOpenPositional(
  inReal: ArrayLike<number>,
  optInGamma: number,
  core: Core = Core.DEFAULT,
): LrsiStream {
  optInGamma = requireReal('LRSI open', 'gamma', optInGamma);
  requireArgument('LRSI open', 'real', inReal);
  requireHistory('LRSI open', 'real', inReal.length);
  return lrsiOpenInternal(core, float64(inReal), 0, optInGamma);
}

/** @internal */
export function lrsiOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInGamma: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): LrsiStream {
  optInGamma = requireReal('LRSI openAndFill', 'gamma', optInGamma);
  requireArgument('LRSI openAndFill', 'real', inReal);
  requireHistory('LRSI openAndFill', 'real', inReal.length);
  const guardLookback = lrsiLookbackPositional(optInGamma, core);
  if (guardLookback < 0) {
    throw rejectedParams('LRSI openAndFill', PARAM_RANGES, optInGamma);
  }
  const guardOutLen = openFillCount('LRSI openAndFill', inReal.length, guardLookback);
  requireOutput('LRSI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('LRSI openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('LRSI openAndFill', 'outReal', 'real');
  }
  return lrsiOpenAndFillInternal(core, inRealF64, 0, optInGamma, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live LRSI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link lrsi} there.
 *
 * @param real - Warm-up history. The series to measure; Ehlers uses the close.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link LrsiOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `lrsiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, a real parameter that is not a
 *   number or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { lrsiOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = lrsiOpen(series, { gamma: 0.5 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function lrsiOpen(real: ArrayLike<number>, options?: LrsiOptions): LrsiStream {
  const o = lrsiOptionsOf('LRSI open', options);
  const optInGamma = orDefault(o.gamma, Core.REAL_DEFAULT);
  const core = coreOf('LRSI open', o.core);
  return lrsiOpenPositional(real, optInGamma, core);
}

/**
 * {@link lrsiOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link lrsi}.
 *
 * @param real - Warm-up history. The series to measure; Ehlers uses the close.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link LrsiOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link lrsi} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `lrsiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, a real parameter that is not a
 *   number, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { lrsiOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = lrsiOpenAndFill(series, { gamma: 0.5 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function lrsiOpenAndFill(real: ArrayLike<number>, options?: LrsiOptions): LrsiResult & { stream: LrsiStream } {
  const o = lrsiOptionsOf('LRSI openAndFill', options);
  const optInGamma = orDefault(o.gamma, Core.REAL_DEFAULT);
  const core = coreOf('LRSI openAndFill', o.core);
  const capacity = fillCapacity(lrsiLookbackPositional(optInGamma, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = lrsiOpenAndFillPositional(real, optInGamma, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
