// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, roofingLookbackPositional, roofingOptionsOf } from '../shared/roofing.ts';
import type { RoofingOptions, RoofingResult } from '../shared/roofing.ts';
import type { roofing } from '../batch/roofing.ts';

/**** Streaming API *****/

/**
 * A live ROOFING stream: one value per closed bar, bit-identical to
 * {@link roofing} over the same series. Open it with {@link roofingOpen} or
 * {@link roofingOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/roofing](https://ta-lib.org/functions/roofing).
 */
export class RoofingStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInLPPeriod: number = 0;
  /** @internal */
  optInHPPeriod: number = 0;
  /** @internal */
  c0: number = 0;
  /** @internal */
  x1: number = 0;
  /** @internal */
  x2: number = 0;
  /** @internal */
  hp1: number = 0;
  /** @internal */
  a1: number = 0;
  /** @internal */
  y1: number = 0;
  /** @internal */
  c2: number = 0;
  /** @internal */
  hp2: number = 0;
  /** @internal */
  a2: number = 0;
  /** @internal */
  y2: number = 0;
  /** @internal */
  c3: number = 0;
  /** @internal */
  c1h: number = 0;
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
  static of(core: Core): RoofingStream {
    return new RoofingStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link roofing} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('ROOFING advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: The series to filter; Ehlers uses the
   *   close.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('ROOFING update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ROOFING update', 'real');
    }
    roofingStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: The series to filter; Ehlers uses the
   *   close.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ROOFING peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let x0 = 0;
    let hp = 0;
    let y = 0;
    let cur_outReal = 0;
    let hp1 = sp.hp1;
    let hp2 = sp.hp2;
    let x1 = sp.x1;
    let x2 = sp.x2;
    let y1 = sp.y1;
    let y2 = sp.y2;
    /* a1*hp1 and c2*y1 stay the outermost terms: each is the newest value of
     * its stage, so that keeps the bar rate at one fused step.
     */
    x0 = inReal;
    let _fma0: number;
    {
      const _a: number = sp.a2, _b: number = hp2, _c: number = sp.c0 * (x0 - 2.0 * x1 + x2);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma0 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = sp.a1, _b: number = hp1, _c: number = _fma0;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      hp = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    let _fma2: number;
    {
      const _a: number = sp.c3, _b: number = y2, _c: number = sp.c1h * (hp + hp1);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma2 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = sp.c2, _b: number = y1, _c: number = _fma2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      y = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    cur_outReal = y;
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
  clone(): RoofingStream {
    const c = new RoofingStream(this.core);
    c.optInLPPeriod = this.optInLPPeriod;
    c.optInHPPeriod = this.optInHPPeriod;
    c.c0 = this.c0;
    c.x1 = this.x1;
    c.x2 = this.x2;
    c.hp1 = this.hp1;
    c.a1 = this.a1;
    c.y1 = this.y1;
    c.c2 = this.c2;
    c.hp2 = this.hp2;
    c.a2 = this.a2;
    c.y2 = this.y2;
    c.c3 = this.c3;
    c.c1h = this.c1h;
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function roofingStepImpl(sp: RoofingStream, inReal: number): void {
  let x0 = 0;
  let hp = 0;
  let y = 0;
  /* a1*hp1 and c2*y1 stay the outermost terms: each is the newest value of
   * its stage, so that keeps the bar rate at one fused step.
   */
  x0 = inReal;
  let _fma4: number;
  {
    const _a: number = sp.a2, _b: number = sp.hp2, _c: number = sp.c0 * (x0 - 2.0 * sp.x1 + sp.x2);
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    _fma4 = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = sp.a1, _b: number = sp.hp1, _c: number = _fma4;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    hp = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  let _fma6: number;
  {
    const _a: number = sp.c3, _b: number = sp.y2, _c: number = sp.c1h * (hp + sp.hp1);
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    _fma6 = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  {
    const _a: number = sp.c2, _b: number = sp.y1, _c: number = _fma6;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
    y = _w && (_pl === 0 || _v === 0) ? _th
      : _w && _v2 !== (_th + _v2) - _th ? _th + _v
      : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  sp.x2 = sp.x1;
  sp.x1 = x0;
  sp.hp2 = sp.hp1;
  sp.hp1 = hp;
  sp.y2 = sp.y1;
  sp.y1 = y;
  sp.cur_outReal = y;
}

function roofingOpenImpl(
  sp: RoofingStream,
  inReal: Float64Array,
  startIdx: number,
  optInLPPeriod: number,
  optInHPPeriod: number,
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
  let h = 0;
  let sh = 0;
  let ch = 0;
  let alpha1 = 0;
  let om = 0;
  let radius = 0;
  let s = 0;
  let c0 = 0;
  let x0 = 0;
  let x1 = 0;
  let x2 = 0;
  let hp = 0;
  let y = 0;
  let hp1 = 0;
  let a1 = 0;
  let y1 = 0;
  let c2 = 0;
  let hp2 = 0;
  let a2 = 0;
  let y2 = 0;
  let c3 = 0;
  let c1h = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInLPPeriod === Core.INTEGER_DEFAULT) {
    optInLPPeriod = 10;
  } else if (optInLPPeriod < 2 || optInLPPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInHPPeriod === Core.INTEGER_DEFAULT) {
    optInHPPeriod = 48;
  } else if (optInHPPeriod < 3 || optInHPPeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* hp1, hp2, y1 and y2 are declared between constants for the C stream
   * handle: side by side, gcc stores them as one vector, and the next bar's
   * loads wait for it.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Ehlers' high-pass alpha, (cos t + sin t - 1) / cos t at t = .707*360/HP
   * degrees, so a full-precision pi in the angle.
   *
   * Keep it in the half angle h = t/2: cos t + sin t - 1 cancels more digits
   * the longer the period, and the cutoff drifts with them.
   */
  h = 0.707 * 3.141592653589793 / optInHPPeriod;
  sh = Math.sin(h);
  ch = Math.cos(h);
  alpha1 = 2.0 * sh * (ch - sh) / (1.0 - 2.0 * sh * sh);
  om = 1.0 - alpha1;
  c0 = (1.0 - alpha1 / 2.0) * (1.0 - alpha1 / 2.0);
  a1 = 2.0 * om;
  a2 = -(om * om);
  /* The SuperSmoother of SSF, with Ehlers' constants as he prints them: 1.414
   * and 3.14159 in the radius, a full-precision pi in the angle. Keep the
   * cosine as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where
   * a last-bit libm difference in it moves the filter.
   */
  radius = Math.exp(-1.414 * 3.14159 / optInLPPeriod);
  s = Math.sin(1.414 * 3.141592653589793 / (2.0 * optInLPPeriod));
  c2 = 2.0 * radius * (1.0 - 2.0 * s * s);
  c3 = -(radius * radius);
  c1h = 0.5 * (1.0 - c2 - c3);
  /* Start in the steady state of a constant input equal to the first bar: the
   * high-pass answers 0 for a constant, so both stages start at 0.
   */
  today = startIdx - lookbackTotal;
  x1 = inReal[today];
  x2 = x1;
  hp1 = 0.0;
  hp2 = 0.0;
  y1 = 0.0;
  y2 = 0.0;
  /* Skip the lookback: run the recurrence, publish nothing. */
  i = lookbackTotal;
  while (i !== 0) {
    x0 = inReal[today];
    let _fma8: number;
    {
      const _a: number = a2, _b: number = hp2, _c: number = c0 * (x0 - 2.0 * x1 + x2);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma8 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = a1, _b: number = hp1, _c: number = _fma8;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      hp = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    let _fma10: number;
    {
      const _a: number = c3, _b: number = y2, _c: number = c1h * (hp + hp1);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma10 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = c2, _b: number = y1, _c: number = _fma10;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      y = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    x2 = x1;
    x1 = x0;
    hp2 = hp1;
    hp1 = hp;
    y2 = y1;
    y1 = y;
    today += 1;
    i -= 1;
  }
  outIdx = 0;
  while (today <= endIdx) {
    /* a1*hp1 and c2*y1 stay the outermost terms: each is the newest value of
     * its stage, so that keeps the bar rate at one fused step.
     */
    x0 = inReal[today];
    let _fma12: number;
    {
      const _a: number = a2, _b: number = hp2, _c: number = c0 * (x0 - 2.0 * x1 + x2);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma12 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = a1, _b: number = hp1, _c: number = _fma12;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      hp = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    let _fma14: number;
    {
      const _a: number = c3, _b: number = y2, _c: number = c1h * (hp + hp1);
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      _fma14 = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = c2, _b: number = y1, _c: number = _fma14;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _w = _a * _a + _b * _b + _c * _c < 2 ** 1000 && _p * _p > 2 ** -1000;
      y = _w && (_pl === 0 || _v === 0) ? _th
        : _w && _v2 !== (_th + _v2) - _th ? _th + _v
        : _a === 0 || _b === 0 ? _p + _c : fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    x2 = x1;
    x1 = x0;
    hp2 = hp1;
    hp1 = hp;
    y2 = y1;
    y1 = y;
    outReal[((outIdx * outStride) | 0)] = y;
    outIdx = outIdx + 1;
    today += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.optInLPPeriod = optInLPPeriod;
  sp.optInHPPeriod = optInHPPeriod;
  sp.c0 = c0;
  sp.x1 = x1;
  sp.x2 = x2;
  sp.hp1 = hp1;
  sp.a1 = a1;
  sp.y1 = y1;
  sp.c2 = c2;
  sp.hp2 = hp2;
  sp.a2 = a2;
  sp.y2 = y2;
  sp.c3 = c3;
  sp.c1h = c1h;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function roofingOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInLPPeriod: number,
  optInHPPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RoofingStream {
  const sp = RoofingStream.of(core);
  const retCode = roofingOpenImpl(sp, inReal, startIdx, optInLPPeriod, optInHPPeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ROOFING openAndFill', inReal.length, startIdx, roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core) < 0) {
    throw rejectedParams('ROOFING openAndFill', PARAM_RANGES, optInLPPeriod, optInHPPeriod);
  }
  throw streamFailure('ROOFING openAndFill', retCode);
}

/** @internal */
export function roofingOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInLPPeriod: number,
  optInHPPeriod: number,
): RoofingStream {
  const sp = RoofingStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = roofingOpenImpl(sp, inReal, startIdx, optInLPPeriod, optInHPPeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ROOFING open', inReal.length, startIdx, roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core) < 0) {
    throw rejectedParams('ROOFING open', PARAM_RANGES, optInLPPeriod, optInHPPeriod);
  }
  throw streamFailure('ROOFING open', retCode);
}

/** @internal */
export function roofingOpenPositional(
  inReal: ArrayLike<number>,
  optInLPPeriod: number,
  optInHPPeriod: number,
  core: Core = Core.DEFAULT,
): RoofingStream {
  optInLPPeriod = requireInt32('ROOFING open', 'lpPeriod', optInLPPeriod);
  optInHPPeriod = requireInt32('ROOFING open', 'hpPeriod', optInHPPeriod);
  requireArgument('ROOFING open', 'real', inReal);
  requireHistory('ROOFING open', 'real', inReal.length);
  return roofingOpenInternal(core, float64(inReal), 0, optInLPPeriod, optInHPPeriod);
}

/** @internal */
export function roofingOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInLPPeriod: number,
  optInHPPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): RoofingStream {
  optInLPPeriod = requireInt32('ROOFING openAndFill', 'lpPeriod', optInLPPeriod);
  optInHPPeriod = requireInt32('ROOFING openAndFill', 'hpPeriod', optInHPPeriod);
  requireArgument('ROOFING openAndFill', 'real', inReal);
  requireHistory('ROOFING openAndFill', 'real', inReal.length);
  const guardLookback = roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ROOFING openAndFill', PARAM_RANGES, optInLPPeriod, optInHPPeriod);
  }
  const guardOutLen = openFillCount('ROOFING openAndFill', inReal.length, guardLookback);
  requireOutput('ROOFING openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ROOFING openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ROOFING openAndFill', 'outReal', 'real');
  }
  return roofingOpenAndFillInternal(core, inRealF64, 0, optInLPPeriod, optInHPPeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ROOFING stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link roofing} there.
 *
 * @param real - Warm-up history. The series to filter; Ehlers uses the close.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RoofingOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `roofingLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { roofingOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = roofingOpen(series, { lpPeriod: 10, hpPeriod: 48 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function roofingOpen(real: ArrayLike<number>, options?: RoofingOptions): RoofingStream {
  const o = roofingOptionsOf('ROOFING open', options);
  const optInLPPeriod = orDefault(o.lpPeriod, Core.INTEGER_DEFAULT);
  const optInHPPeriod = orDefault(o.hpPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ROOFING open', o.core);
  return roofingOpenPositional(real, optInLPPeriod, optInHPPeriod, core);
}

/**
 * {@link roofingOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link roofing}.
 *
 * @param real - Warm-up history. The series to filter; Ehlers uses the close.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link RoofingOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link roofing} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `roofingLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { roofingOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = roofingOpenAndFill(series, {
 *   lpPeriod: 10,
 *   hpPeriod: 48,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function roofingOpenAndFill(real: ArrayLike<number>, options?: RoofingOptions): RoofingResult & { stream: RoofingStream } {
  const o = roofingOptionsOf('ROOFING openAndFill', options);
  const optInLPPeriod = orDefault(o.lpPeriod, Core.INTEGER_DEFAULT);
  const optInHPPeriod = orDefault(o.hpPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ROOFING openAndFill', o.core);
  const capacity = fillCapacity(roofingLookbackPositional(optInLPPeriod, optInHPPeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = roofingOpenAndFillPositional(real, optInLPPeriod, optInHPPeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
