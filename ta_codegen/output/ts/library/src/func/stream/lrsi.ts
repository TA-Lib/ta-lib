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
  core: Core;
  /** @internal */
  optInGamma: number = 0;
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
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): LrsiStream {
    return new LrsiStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link lrsi} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('LRSI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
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
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('LRSI update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('LRSI update', 'real');
    }
    lrsiStepImpl(this, real);
    this.outRangeCount++;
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
    const inReal = real;
    let x0 = 0;
    let l0 = 0;
    let l1 = 0;
    let l2 = 0;
    let l3 = 0;
    let d0 = 0;
    let d1 = 0;
    let d2 = 0;
    let net = 0;
    let total = 0;
    let cur_outReal = 0;
    let prevL0 = sp.prevL0;
    let prevL1 = sp.prevL1;
    let prevL2 = sp.prevL2;
    let prevL3 = sp.prevL3;
    /* Each tap in two operations: g*(own previous - l) + previous of the tap
     * before is the formula's three terms, and exact on a constant input.
     */
    x0 = inReal;
    {
      const _a: number = sp.pole, _b: number = prevL0 - x0, _c: number = x0;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l0 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = sp.pole, _b: number = prevL1 - l0, _c: number = prevL0;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l1 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = sp.pole, _b: number = prevL2 - l1, _c: number = prevL1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l2 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = sp.pole, _b: number = prevL3 - l2, _c: number = prevL2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l3 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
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
    if (!(Math.abs(total * sp.oneMinusPole) <= 0.00000000000001 * (Math.abs(l0) + Math.abs(l3)))) {
      cur_outReal = 0.5 * (net / total + 1.0);
    } else {
      cur_outReal = 0.5;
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
  clone(): LrsiStream {
    const c = new LrsiStream(this.core);
    c.optInGamma = this.optInGamma;
    c.prevL0 = this.prevL0;
    c.pole = this.pole;
    c.prevL1 = this.prevL1;
    c.oneMinusPole = this.oneMinusPole;
    c.prevL2 = this.prevL2;
    c.prevL3 = this.prevL3;
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function lrsiStepImpl(sp: LrsiStream, inReal: number): void {
  let x0 = 0;
  let l0 = 0;
  let l1 = 0;
  let l2 = 0;
  let l3 = 0;
  let d0 = 0;
  let d1 = 0;
  let d2 = 0;
  let net = 0;
  let total = 0;
  /* Each tap in two operations: g*(own previous - l) + previous of the tap
   * before is the formula's three terms, and exact on a constant input.
   */
  x0 = inReal;
  {
    const _a: number = sp.pole, _b: number = sp.prevL0 - x0, _c: number = x0;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    l0 = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = sp.pole, _b: number = sp.prevL1 - l0, _c: number = sp.prevL0;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    l1 = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = sp.pole, _b: number = sp.prevL2 - l1, _c: number = sp.prevL1;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    l2 = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = sp.pole, _b: number = sp.prevL3 - l2, _c: number = sp.prevL2;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    l3 = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  sp.prevL0 = l0;
  sp.prevL1 = l1;
  sp.prevL2 = l2;
  sp.prevL3 = l3;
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
  if (!(Math.abs(total * sp.oneMinusPole) <= 0.00000000000001 * (Math.abs(l0) + Math.abs(l3)))) {
    sp.cur_outReal = 0.5 * (net / total + 1.0);
  } else {
    sp.cur_outReal = 0.5;
  }
}

function lrsiOpenImpl(
  sp: LrsiStream,
  inReal: Float64Array,
  startIdx: number,
  optInGamma: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l0 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l1 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l2 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l3 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l0 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l1 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l2 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      l3 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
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
  sp.optInGamma = optInGamma;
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
  const sp = LrsiStream.of(core);
  const retCode = lrsiOpenImpl(sp, inReal, startIdx, optInGamma, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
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
  const sp = LrsiStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = lrsiOpenImpl(sp, inReal, startIdx, optInGamma, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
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
