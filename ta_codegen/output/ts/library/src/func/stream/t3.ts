// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, t3LookbackPositional, t3OptionsOf } from '../shared/t3.ts';
import type { T3Options, T3Result } from '../shared/t3.ts';
import type { t3 } from '../batch/t3.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live T3 stream: one value per closed bar, bit-identical to {@link t3} over the
 * same series. Open it with {@link t3Open} or {@link t3OpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/t3](https://ta-lib.org/functions/t3).
 */
export class T3Stream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  k: number = 0;
  /** @internal */
  one_minus_k: number = 0;
  /** @internal */
  e1: number = 0;
  /** @internal */
  e2: number = 0;
  /** @internal */
  e3: number = 0;
  /** @internal */
  e4: number = 0;
  /** @internal */
  e5: number = 0;
  /** @internal */
  e6: number = 0;
  /** @internal */
  c1: number = 0;
  /** @internal */
  c2: number = 0;
  /** @internal */
  c3: number = 0;
  /** @internal */
  c4: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  // The count `update` cannot take its fast path at, `left` bars from now: 0
  // where a period of 1 leaves the step, else the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): T3Stream {
    return new T3Stream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link t3} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('T3 advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source series to smooth.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +t3UpdateEvent(this, real);
    }
    t3FastStepImpl(this, real);
    this.left = (left - 1) | 0;
    return this.cur_outReal;
  }

  /** @internal */
  step(real: number): number {
    t3StepImpl(this, real);
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source series to smooth.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('T3 peek', 'real');
    }
    const sp = this;
    const e1 = sp.e1;
    const e2 = sp.e2;
    const e3 = sp.e3;
    const e4 = sp.e4;
    const e5 = sp.e5;
    const e6 = sp.e6;
    if (sp.optInTimePeriod === 1) {
      return real;
    }
    const _a: number = sp.one_minus_k;
    const k = sp.k;
    const _c: number = k * real;
    const _p = _a * e1;
    const _t = 134217729 * _a;
    const _ah = _t - (_t - _a);
    const _al = _a - _ah;
    const _t2 = 134217729 * e1;
    const _bh = _t2 - (_t2 - e1);
    const _bl = e1 - _bh;
    const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
    const _th = _c + _p;
    const _z = _th - _c;
    const _tl = _c - (_th - _z) + (_p - _z);
    const _v = _tl + _pl;
    const _v2 = _v + _v;
    const term = 2 ** -1000;
    const _n = _p * _p > term;
    const _c2: number = k * (_n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || e1 === 0 ? _th : +fmaSlow(_a, e1, _c, _th, _tl, _pl));
    const _p2 = _a * e2;
    const _t3 = 134217729 * e2;
    const _bh2 = _t3 - (_t3 - e2);
    const _bl2 = e2 - _bh2;
    const _pl2 = _ah * _bh2 - _p2 + _ah * _bl2 + _al * _bh2 + _al * _bl2;
    const _th2 = _c2 + _p2;
    const _z2 = _th2 - _c2;
    const _tl2 = _c2 - (_th2 - _z2) + (_p2 - _z2);
    const _v3 = _tl2 + _pl2;
    const _v2_2 = _v3 + _v3;
    const _n2 = _p2 * _p2 > term;
    const _c3: number = k * (_n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a === 0 || e2 === 0 ? _th2 : +fmaSlow(_a, e2, _c2, _th2, _tl2, _pl2));
    const _p3 = _a * e3;
    const _t4 = 134217729 * e3;
    const _bh3 = _t4 - (_t4 - e3);
    const _bl3 = e3 - _bh3;
    const _pl3 = _ah * _bh3 - _p3 + _ah * _bl3 + _al * _bh3 + _al * _bl3;
    const _th3 = _c3 + _p3;
    const _z3 = _th3 - _c3;
    const _tl3 = _c3 - (_th3 - _z3) + (_p3 - _z3);
    const _v4 = _tl3 + _pl3;
    const _v2_3 = _v4 + _v4;
    const _n3 = _p3 * _p3 > term;
    const e3_2 = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a === 0 || e3 === 0 ? _th3 : +fmaSlow(_a, e3, _c3, _th3, _tl3, _pl3);
    const _c4: number = k * e3_2;
    const _p4 = _a * e4;
    const _t5 = 134217729 * e4;
    const _bh4 = _t5 - (_t5 - e4);
    const _bl4 = e4 - _bh4;
    const _pl4 = _ah * _bh4 - _p4 + _ah * _bl4 + _al * _bh4 + _al * _bl4;
    const _th4 = _c4 + _p4;
    const _z4 = _th4 - _c4;
    const _tl4 = _c4 - (_th4 - _z4) + (_p4 - _z4);
    const _v5 = _tl4 + _pl4;
    const _v2_4 = _v5 + _v5;
    const _n4 = _p4 * _p4 > term;
    const e4_2 = _n4 && _pl4 === 0 ? _th4 : _n4 && Math.abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || _a === 0 || e4 === 0 ? _th4 : +fmaSlow(_a, e4, _c4, _th4, _tl4, _pl4);
    const _c5: number = k * e4_2;
    const _p5 = _a * e5;
    const _t6 = 134217729 * e5;
    const _bh5 = _t6 - (_t6 - e5);
    const _bl5 = e5 - _bh5;
    const _pl5 = _ah * _bh5 - _p5 + _ah * _bl5 + _al * _bh5 + _al * _bl5;
    const _th5 = _c5 + _p5;
    const _z5 = _th5 - _c5;
    const _tl5 = _c5 - (_th5 - _z5) + (_p5 - _z5);
    const _v6 = _tl5 + _pl5;
    const _v2_5 = _v6 + _v6;
    const _n5 = _p5 * _p5 > term;
    const e5_2 = _n5 && _pl5 === 0 ? _th5 : _n5 && Math.abs(_th5 + _v2_5 - _th5 - _v2_5) > 0 ? _th5 + _v6 : (_n5 && _v6 === 0) || _a === 0 || e5 === 0 ? _th5 : +fmaSlow(_a, e5, _c5, _th5, _tl5, _pl5);
    const _c6: number = k * e5_2;
    const _p6 = _a * e6;
    const _t7 = 134217729 * e6;
    const _bh6 = _t7 - (_t7 - e6);
    const _bl6 = e6 - _bh6;
    const _pl6 = _ah * _bh6 - _p6 + _ah * _bl6 + _al * _bh6 + _al * _bl6;
    const _th6 = _c6 + _p6;
    const _z6 = _th6 - _c6;
    const _tl6 = _c6 - (_th6 - _z6) + (_p6 - _z6);
    const _v7 = _tl6 + _pl6;
    const _v2_6 = _v7 + _v7;
    const _n6 = _p6 * _p6 > term;
    const e6_2 = _n6 && _pl6 === 0 ? _th6 : _n6 && Math.abs(_th6 + _v2_6 - _th6 - _v2_6) > 0 ? _th6 + _v7 : (_n6 && _v7 === 0) || _a === 0 || e6 === 0 ? _th6 : +fmaSlow(_a, e6, _c6, _th6, _tl6, _pl6);
    const _a2: number = sp.c1;
    const _c7: number = sp.c2 * e5_2;
    const _p7 = _a2 * e6_2;
    const _t8 = 134217729 * _a2;
    const _ah2 = _t8 - (_t8 - _a2);
    const _al2 = _a2 - _ah2;
    const _t9 = 134217729 * e6_2;
    const _bh7 = _t9 - (_t9 - e6_2);
    const _bl7 = e6_2 - _bh7;
    const _pl7 = _ah2 * _bh7 - _p7 + _ah2 * _bl7 + _al2 * _bh7 + _al2 * _bl7;
    const _th7 = _c7 + _p7;
    const _z7 = _th7 - _c7;
    const _tl7 = _c7 - (_th7 - _z7) + (_p7 - _z7);
    const _v8 = _tl7 + _pl7;
    const _v2_7 = _v8 + _v8;
    const _n7 = _p7 * _p7 > term;
    const _fma6 = _n7 && _pl7 === 0 ? _th7 : _n7 && Math.abs(_th7 + _v2_7 - _th7 - _v2_7) > 0 ? _th7 + _v8 : (_n7 && _v8 === 0) || _a2 === 0 || e6_2 === 0 ? _th7 : +fmaSlow(_a2, e6_2, _c7, _th7, _tl7, _pl7);
    const _a3: number = sp.c3;
    const _p8 = _a3 * e4_2;
    const _t10 = 134217729 * _a3;
    const _ah3 = _t10 - (_t10 - _a3);
    const _al3 = _a3 - _ah3;
    const _t11 = 134217729 * e4_2;
    const _bh8 = _t11 - (_t11 - e4_2);
    const _bl8 = e4_2 - _bh8;
    const _pl8 = _ah3 * _bh8 - _p8 + _ah3 * _bl8 + _al3 * _bh8 + _al3 * _bl8;
    const _th8 = _fma6 + _p8;
    const _z8 = _th8 - _fma6;
    const _tl8 = _fma6 - (_th8 - _z8) + (_p8 - _z8);
    const _v9 = _tl8 + _pl8;
    const _v2_8 = _v9 + _v9;
    const _n8 = _p8 * _p8 > term;
    const _fma7 = _n8 && _pl8 === 0 ? _th8 : _n8 && Math.abs(_th8 + _v2_8 - _th8 - _v2_8) > 0 ? _th8 + _v9 : (_n8 && _v9 === 0) || _a3 === 0 || e4_2 === 0 ? _th8 : +fmaSlow(_a3, e4_2, _fma6, _th8, _tl8, _pl8);
    const _a4: number = sp.c4;
    const _p9 = _a4 * e3_2;
    const _t12 = 134217729 * _a4;
    const _ah4 = _t12 - (_t12 - _a4);
    const _al4 = _a4 - _ah4;
    const _t13 = 134217729 * e3_2;
    const _bh9 = _t13 - (_t13 - e3_2);
    const _bl9 = e3_2 - _bh9;
    const _pl9 = _ah4 * _bh9 - _p9 + _ah4 * _bl9 + _al4 * _bh9 + _al4 * _bl9;
    const _th9 = _fma7 + _p9;
    const _z9 = _th9 - _fma7;
    const _tl9 = _fma7 - (_th9 - _z9) + (_p9 - _z9);
    const _v10 = _tl9 + _pl9;
    const _v2_9 = _v10 + _v10;
    const _n9 = _p9 * _p9 > term;
    return _n9 && _pl9 === 0 ? _th9 : _n9 && Math.abs(_th9 + _v2_9 - _th9 - _v2_9) > 0 ? _th9 + _v10 : (_n9 && _v10 === 0) || _a4 === 0 || e3_2 === 0 ? _th9 : +fmaSlow(_a4, e3_2, _fma7, _th9, _tl9, _pl9);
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
  clone(): T3Stream {
    const c = new T3Stream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.k = this.k;
    c.one_minus_k = this.one_minus_k;
    c.e1 = this.e1;
    c.e2 = this.e2;
    c.e3 = this.e3;
    c.e4 = this.e4;
    c.e5 = this.e5;
    c.e6 = this.e6;
    c.c1 = this.c1;
    c.c2 = this.c2;
    c.c3 = this.c3;
    c.c4 = this.c4;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function t3UpdateEvent(sp: T3Stream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('T3 update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('T3 update', 'real');
  }
  t3StepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function t3FastStepImpl(sp: T3Stream, inReal: number): void {
  const _a: number = sp.one_minus_k;
  const _b: number = sp.e1;
  const k = sp.k;
  const _c: number = k * inReal;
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
  const e1 = _n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  sp.e1 = e1;
  const _b2: number = sp.e2;
  const _c2: number = k * e1;
  const _p2 = _a * _b2;
  const _t3 = 134217729 * _b2;
  const _bh2 = _t3 - (_t3 - _b2);
  const _bl2 = _b2 - _bh2;
  const _pl2 = _ah * _bh2 - _p2 + _ah * _bl2 + _al * _bh2 + _al * _bl2;
  const _th2 = _c2 + _p2;
  const _z2 = _th2 - _c2;
  const _tl2 = _c2 - (_th2 - _z2) + (_p2 - _z2);
  const _v3 = _tl2 + _pl2;
  const _v2_2 = _v3 + _v3;
  const _n2 = _p2 * _p2 > term;
  const e2 = _n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a === 0 || _b2 === 0 ? _th2 : +fmaSlow(_a, _b2, _c2, _th2, _tl2, _pl2);
  sp.e2 = e2;
  const _b3: number = sp.e3;
  const _c3: number = k * e2;
  const _p3 = _a * _b3;
  const _t4 = 134217729 * _b3;
  const _bh3 = _t4 - (_t4 - _b3);
  const _bl3 = _b3 - _bh3;
  const _pl3 = _ah * _bh3 - _p3 + _ah * _bl3 + _al * _bh3 + _al * _bl3;
  const _th3 = _c3 + _p3;
  const _z3 = _th3 - _c3;
  const _tl3 = _c3 - (_th3 - _z3) + (_p3 - _z3);
  const _v4 = _tl3 + _pl3;
  const _v2_3 = _v4 + _v4;
  const _n3 = _p3 * _p3 > term;
  const e3 = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a === 0 || _b3 === 0 ? _th3 : +fmaSlow(_a, _b3, _c3, _th3, _tl3, _pl3);
  sp.e3 = e3;
  const _b4: number = sp.e4;
  const _c4: number = k * e3;
  const _p4 = _a * _b4;
  const _t5 = 134217729 * _b4;
  const _bh4 = _t5 - (_t5 - _b4);
  const _bl4 = _b4 - _bh4;
  const _pl4 = _ah * _bh4 - _p4 + _ah * _bl4 + _al * _bh4 + _al * _bl4;
  const _th4 = _c4 + _p4;
  const _z4 = _th4 - _c4;
  const _tl4 = _c4 - (_th4 - _z4) + (_p4 - _z4);
  const _v5 = _tl4 + _pl4;
  const _v2_4 = _v5 + _v5;
  const _n4 = _p4 * _p4 > term;
  const e4 = _n4 && _pl4 === 0 ? _th4 : _n4 && Math.abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || _a === 0 || _b4 === 0 ? _th4 : +fmaSlow(_a, _b4, _c4, _th4, _tl4, _pl4);
  sp.e4 = e4;
  const _b5: number = sp.e5;
  const _c5: number = k * e4;
  const _p5 = _a * _b5;
  const _t6 = 134217729 * _b5;
  const _bh5 = _t6 - (_t6 - _b5);
  const _bl5 = _b5 - _bh5;
  const _pl5 = _ah * _bh5 - _p5 + _ah * _bl5 + _al * _bh5 + _al * _bl5;
  const _th5 = _c5 + _p5;
  const _z5 = _th5 - _c5;
  const _tl5 = _c5 - (_th5 - _z5) + (_p5 - _z5);
  const _v6 = _tl5 + _pl5;
  const _v2_5 = _v6 + _v6;
  const _n5 = _p5 * _p5 > term;
  const e5 = _n5 && _pl5 === 0 ? _th5 : _n5 && Math.abs(_th5 + _v2_5 - _th5 - _v2_5) > 0 ? _th5 + _v6 : (_n5 && _v6 === 0) || _a === 0 || _b5 === 0 ? _th5 : +fmaSlow(_a, _b5, _c5, _th5, _tl5, _pl5);
  sp.e5 = e5;
  const _b6: number = sp.e6;
  const _c6: number = k * e5;
  const _p6 = _a * _b6;
  const _t7 = 134217729 * _b6;
  const _bh6 = _t7 - (_t7 - _b6);
  const _bl6 = _b6 - _bh6;
  const _pl6 = _ah * _bh6 - _p6 + _ah * _bl6 + _al * _bh6 + _al * _bl6;
  const _th6 = _c6 + _p6;
  const _z6 = _th6 - _c6;
  const _tl6 = _c6 - (_th6 - _z6) + (_p6 - _z6);
  const _v7 = _tl6 + _pl6;
  const _v2_6 = _v7 + _v7;
  const _n6 = _p6 * _p6 > term;
  const e6 = _n6 && _pl6 === 0 ? _th6 : _n6 && Math.abs(_th6 + _v2_6 - _th6 - _v2_6) > 0 ? _th6 + _v7 : (_n6 && _v7 === 0) || _a === 0 || _b6 === 0 ? _th6 : +fmaSlow(_a, _b6, _c6, _th6, _tl6, _pl6);
  sp.e6 = e6;
  const _a2: number = sp.c1;
  const _c7: number = sp.c2 * e5;
  const _p7 = _a2 * e6;
  const _t8 = 134217729 * _a2;
  const _ah2 = _t8 - (_t8 - _a2);
  const _al2 = _a2 - _ah2;
  const _t9 = 134217729 * e6;
  const _bh7 = _t9 - (_t9 - e6);
  const _bl7 = e6 - _bh7;
  const _pl7 = _ah2 * _bh7 - _p7 + _ah2 * _bl7 + _al2 * _bh7 + _al2 * _bl7;
  const _th7 = _c7 + _p7;
  const _z7 = _th7 - _c7;
  const _tl7 = _c7 - (_th7 - _z7) + (_p7 - _z7);
  const _v8 = _tl7 + _pl7;
  const _v2_7 = _v8 + _v8;
  const _n7 = _p7 * _p7 > term;
  const _fma15 = _n7 && _pl7 === 0 ? _th7 : _n7 && Math.abs(_th7 + _v2_7 - _th7 - _v2_7) > 0 ? _th7 + _v8 : (_n7 && _v8 === 0) || _a2 === 0 || e6 === 0 ? _th7 : +fmaSlow(_a2, e6, _c7, _th7, _tl7, _pl7);
  const _a3: number = sp.c3;
  const _p8 = _a3 * e4;
  const _t10 = 134217729 * _a3;
  const _ah3 = _t10 - (_t10 - _a3);
  const _al3 = _a3 - _ah3;
  const _t11 = 134217729 * e4;
  const _bh8 = _t11 - (_t11 - e4);
  const _bl8 = e4 - _bh8;
  const _pl8 = _ah3 * _bh8 - _p8 + _ah3 * _bl8 + _al3 * _bh8 + _al3 * _bl8;
  const _th8 = _fma15 + _p8;
  const _z8 = _th8 - _fma15;
  const _tl8 = _fma15 - (_th8 - _z8) + (_p8 - _z8);
  const _v9 = _tl8 + _pl8;
  const _v2_8 = _v9 + _v9;
  const _n8 = _p8 * _p8 > term;
  const _fma16 = _n8 && _pl8 === 0 ? _th8 : _n8 && Math.abs(_th8 + _v2_8 - _th8 - _v2_8) > 0 ? _th8 + _v9 : (_n8 && _v9 === 0) || _a3 === 0 || e4 === 0 ? _th8 : +fmaSlow(_a3, e4, _fma15, _th8, _tl8, _pl8);
  const _a4: number = sp.c4;
  const _p9 = _a4 * e3;
  const _t12 = 134217729 * _a4;
  const _ah4 = _t12 - (_t12 - _a4);
  const _al4 = _a4 - _ah4;
  const _t13 = 134217729 * e3;
  const _bh9 = _t13 - (_t13 - e3);
  const _bl9 = e3 - _bh9;
  const _pl9 = _ah4 * _bh9 - _p9 + _ah4 * _bl9 + _al4 * _bh9 + _al4 * _bl9;
  const _th9 = _fma16 + _p9;
  const _z9 = _th9 - _fma16;
  const _tl9 = _fma16 - (_th9 - _z9) + (_p9 - _z9);
  const _v10 = _tl9 + _pl9;
  const _v2_9 = _v10 + _v10;
  const _n9 = _p9 * _p9 > term;
  const cur_outReal = _n9 && _pl9 === 0 ? _th9 : _n9 && Math.abs(_th9 + _v2_9 - _th9 - _v2_9) > 0 ? _th9 + _v10 : (_n9 && _v10 === 0) || _a4 === 0 || e3 === 0 ? _th9 : +fmaSlow(_a4, e3, _fma16, _th9, _tl9, _pl9);
  sp.cur_outReal = cur_outReal;
}

function t3StepImpl(sp: T3Stream, inReal: number): void {
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
  } else {
    const _a: number = sp.one_minus_k;
    const _b: number = sp.e1;
    const k = sp.k;
    const _c: number = k * inReal;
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
    const e1 = _n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    sp.e1 = e1;
    const _b2: number = sp.e2;
    const _c2: number = k * e1;
    const _p2 = _a * _b2;
    const _t3 = 134217729 * _b2;
    const _bh2 = _t3 - (_t3 - _b2);
    const _bl2 = _b2 - _bh2;
    const _pl2 = _ah * _bh2 - _p2 + _ah * _bl2 + _al * _bh2 + _al * _bl2;
    const _th2 = _c2 + _p2;
    const _z2 = _th2 - _c2;
    const _tl2 = _c2 - (_th2 - _z2) + (_p2 - _z2);
    const _v3 = _tl2 + _pl2;
    const _v2_2 = _v3 + _v3;
    const _n2 = _p2 * _p2 > term;
    const e2 = _n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a === 0 || _b2 === 0 ? _th2 : +fmaSlow(_a, _b2, _c2, _th2, _tl2, _pl2);
    sp.e2 = e2;
    const _b3: number = sp.e3;
    const _c3: number = k * e2;
    const _p3 = _a * _b3;
    const _t4 = 134217729 * _b3;
    const _bh3 = _t4 - (_t4 - _b3);
    const _bl3 = _b3 - _bh3;
    const _pl3 = _ah * _bh3 - _p3 + _ah * _bl3 + _al * _bh3 + _al * _bl3;
    const _th3 = _c3 + _p3;
    const _z3 = _th3 - _c3;
    const _tl3 = _c3 - (_th3 - _z3) + (_p3 - _z3);
    const _v4 = _tl3 + _pl3;
    const _v2_3 = _v4 + _v4;
    const _n3 = _p3 * _p3 > term;
    const e3 = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a === 0 || _b3 === 0 ? _th3 : +fmaSlow(_a, _b3, _c3, _th3, _tl3, _pl3);
    sp.e3 = e3;
    const _b4: number = sp.e4;
    const _c4: number = k * e3;
    const _p4 = _a * _b4;
    const _t5 = 134217729 * _b4;
    const _bh4 = _t5 - (_t5 - _b4);
    const _bl4 = _b4 - _bh4;
    const _pl4 = _ah * _bh4 - _p4 + _ah * _bl4 + _al * _bh4 + _al * _bl4;
    const _th4 = _c4 + _p4;
    const _z4 = _th4 - _c4;
    const _tl4 = _c4 - (_th4 - _z4) + (_p4 - _z4);
    const _v5 = _tl4 + _pl4;
    const _v2_4 = _v5 + _v5;
    const _n4 = _p4 * _p4 > term;
    const e4 = _n4 && _pl4 === 0 ? _th4 : _n4 && Math.abs(_th4 + _v2_4 - _th4 - _v2_4) > 0 ? _th4 + _v5 : (_n4 && _v5 === 0) || _a === 0 || _b4 === 0 ? _th4 : +fmaSlow(_a, _b4, _c4, _th4, _tl4, _pl4);
    sp.e4 = e4;
    const _b5: number = sp.e5;
    const _c5: number = k * e4;
    const _p5 = _a * _b5;
    const _t6 = 134217729 * _b5;
    const _bh5 = _t6 - (_t6 - _b5);
    const _bl5 = _b5 - _bh5;
    const _pl5 = _ah * _bh5 - _p5 + _ah * _bl5 + _al * _bh5 + _al * _bl5;
    const _th5 = _c5 + _p5;
    const _z5 = _th5 - _c5;
    const _tl5 = _c5 - (_th5 - _z5) + (_p5 - _z5);
    const _v6 = _tl5 + _pl5;
    const _v2_5 = _v6 + _v6;
    const _n5 = _p5 * _p5 > term;
    const e5 = _n5 && _pl5 === 0 ? _th5 : _n5 && Math.abs(_th5 + _v2_5 - _th5 - _v2_5) > 0 ? _th5 + _v6 : (_n5 && _v6 === 0) || _a === 0 || _b5 === 0 ? _th5 : +fmaSlow(_a, _b5, _c5, _th5, _tl5, _pl5);
    sp.e5 = e5;
    const _b6: number = sp.e6;
    const _c6: number = k * e5;
    const _p6 = _a * _b6;
    const _t7 = 134217729 * _b6;
    const _bh6 = _t7 - (_t7 - _b6);
    const _bl6 = _b6 - _bh6;
    const _pl6 = _ah * _bh6 - _p6 + _ah * _bl6 + _al * _bh6 + _al * _bl6;
    const _th6 = _c6 + _p6;
    const _z6 = _th6 - _c6;
    const _tl6 = _c6 - (_th6 - _z6) + (_p6 - _z6);
    const _v7 = _tl6 + _pl6;
    const _v2_6 = _v7 + _v7;
    const _n6 = _p6 * _p6 > term;
    const e6 = _n6 && _pl6 === 0 ? _th6 : _n6 && Math.abs(_th6 + _v2_6 - _th6 - _v2_6) > 0 ? _th6 + _v7 : (_n6 && _v7 === 0) || _a === 0 || _b6 === 0 ? _th6 : +fmaSlow(_a, _b6, _c6, _th6, _tl6, _pl6);
    sp.e6 = e6;
    const _a2: number = sp.c1;
    const _c7: number = sp.c2 * e5;
    const _p7 = _a2 * e6;
    const _t8 = 134217729 * _a2;
    const _ah2 = _t8 - (_t8 - _a2);
    const _al2 = _a2 - _ah2;
    const _t9 = 134217729 * e6;
    const _bh7 = _t9 - (_t9 - e6);
    const _bl7 = e6 - _bh7;
    const _pl7 = _ah2 * _bh7 - _p7 + _ah2 * _bl7 + _al2 * _bh7 + _al2 * _bl7;
    const _th7 = _c7 + _p7;
    const _z7 = _th7 - _c7;
    const _tl7 = _c7 - (_th7 - _z7) + (_p7 - _z7);
    const _v8 = _tl7 + _pl7;
    const _v2_7 = _v8 + _v8;
    const _n7 = _p7 * _p7 > term;
    const _fma24 = _n7 && _pl7 === 0 ? _th7 : _n7 && Math.abs(_th7 + _v2_7 - _th7 - _v2_7) > 0 ? _th7 + _v8 : (_n7 && _v8 === 0) || _a2 === 0 || e6 === 0 ? _th7 : +fmaSlow(_a2, e6, _c7, _th7, _tl7, _pl7);
    const _a3: number = sp.c3;
    const _p8 = _a3 * e4;
    const _t10 = 134217729 * _a3;
    const _ah3 = _t10 - (_t10 - _a3);
    const _al3 = _a3 - _ah3;
    const _t11 = 134217729 * e4;
    const _bh8 = _t11 - (_t11 - e4);
    const _bl8 = e4 - _bh8;
    const _pl8 = _ah3 * _bh8 - _p8 + _ah3 * _bl8 + _al3 * _bh8 + _al3 * _bl8;
    const _th8 = _fma24 + _p8;
    const _z8 = _th8 - _fma24;
    const _tl8 = _fma24 - (_th8 - _z8) + (_p8 - _z8);
    const _v9 = _tl8 + _pl8;
    const _v2_8 = _v9 + _v9;
    const _n8 = _p8 * _p8 > term;
    const _fma25 = _n8 && _pl8 === 0 ? _th8 : _n8 && Math.abs(_th8 + _v2_8 - _th8 - _v2_8) > 0 ? _th8 + _v9 : (_n8 && _v9 === 0) || _a3 === 0 || e4 === 0 ? _th8 : +fmaSlow(_a3, e4, _fma24, _th8, _tl8, _pl8);
    const _a4: number = sp.c4;
    const _p9 = _a4 * e3;
    const _t12 = 134217729 * _a4;
    const _ah4 = _t12 - (_t12 - _a4);
    const _al4 = _a4 - _ah4;
    const _t13 = 134217729 * e3;
    const _bh9 = _t13 - (_t13 - e3);
    const _bl9 = e3 - _bh9;
    const _pl9 = _ah4 * _bh9 - _p9 + _ah4 * _bl9 + _al4 * _bh9 + _al4 * _bl9;
    const _th9 = _fma25 + _p9;
    const _z9 = _th9 - _fma25;
    const _tl9 = _fma25 - (_th9 - _z9) + (_p9 - _z9);
    const _v10 = _tl9 + _pl9;
    const _v2_9 = _v10 + _v10;
    const _n9 = _p9 * _p9 > term;
    const cur_outReal = _n9 && _pl9 === 0 ? _th9 : _n9 && Math.abs(_th9 + _v2_9 - _th9 - _v2_9) > 0 ? _th9 + _v10 : (_n9 && _v10 === 0) || _a4 === 0 || e3 === 0 ? _th9 : +fmaSlow(_a4, e3, _fma25, _th9, _tl9, _pl9);
    sp.cur_outReal = cur_outReal;
  }
}

function t3OpenImpl(
  sp: T3Stream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInVFactor: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let lookbackTotal = 0;
  let today = 0;
  let i = 0;
  let k = 0;
  let one_minus_k = 0;
  let e1 = 0;
  let e2 = 0;
  let e3 = 0;
  let e4 = 0;
  let e5 = 0;
  let e6 = 0;
  let c1 = 0;
  let c2 = 0;
  let c3 = 0;
  let c4 = 0;
  let tempReal = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 5;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInVFactor === Core.REAL_DEFAULT) {
    optInVFactor = 0.7;
  } else if (!(optInVFactor >= 0e0 && optInVFactor <= 1e0)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1) {
    let fillLb = t3LookbackPositional(optInTimePeriod, optInVFactor, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.k = 0;
    sp.one_minus_k = 0;
    sp.e1 = 0;
    sp.e2 = 0;
    sp.e3 = 0;
    sp.e4 = 0;
    sp.e5 = 0;
    sp.e6 = 0;
    sp.c1 = 0;
    sp.c2 = 0;
    sp.c3 = 0;
    sp.c4 = 0;
    outBegIdx.value = fillLb;
    outNBElement.value = historyLen - fillLb;
    if (outStride === 0) {
      outReal[0] = inReal[historyLen - 1];
    } else {
      for (let fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++) {
        outReal[fillIdx] = inReal[fillLb + fillIdx];
      }
    }
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
  /* For an explanation of this function, please read:
   *
   * Magazine articles written by Tim Tillson
   *
   * Essentially, a T3 of time serie 't' is:
   *   EMA1(x,Period) = EMA(x,Period)
   *   EMA2(x,Period) = EMA(EMA1(x,Period),Period)
   *   GD(x,Period,vFactor) = (EMA1(x,Period)*(1+vFactor)) - (EMA2(x,Period)*vFactor)
   *   T3 = GD (GD ( GD(t, Period, vFactor), Period, vFactor), Period, vFactor);
   *
   * T3 offers a moving average with less lags then the
   * traditional EMA.
   *
   * Do not confuse a T3 with EMA3. Both are called "Triple EMA"
   * in the litterature.
   */
  lookbackTotal = t3LookbackPositional(optInTimePeriod, optInVFactor, core);
  if (startIdx <= lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outNBElement.value = 0;
    outBegIdx.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = startIdx;
  today = startIdx - lookbackTotal;
  k = 2.0 / (optInTimePeriod + 1.0);
  one_minus_k = 1.0 - k;
  /* Initialize e1 */
  tempReal = inReal[today++];
  for (i = optInTimePeriod - 1; i > 0; i -= 1) {
    tempReal += inReal[today++];
  }
  e1 = tempReal / optInTimePeriod;
  /* Initialize e2 */
  tempReal = e1;
  for (i = optInTimePeriod - 1; i > 0; i -= 1) {
    {
      const _a: number = one_minus_k, _b: number = e1, _c: number = k * inReal[today++];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    tempReal += e1;
  }
  e2 = tempReal / optInTimePeriod;
  /* Initialize e3 */
  tempReal = e2;
  for (i = optInTimePeriod - 1; i > 0; i -= 1) {
    {
      const _a: number = one_minus_k, _b: number = e1, _c: number = k * inReal[today++];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e2, _c: number = k * e1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    tempReal += e2;
  }
  e3 = tempReal / optInTimePeriod;
  /* Initialize e4 */
  tempReal = e3;
  for (i = optInTimePeriod - 1; i > 0; i -= 1) {
    {
      const _a: number = one_minus_k, _b: number = e1, _c: number = k * inReal[today++];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e2, _c: number = k * e1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e3, _c: number = k * e2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    tempReal += e3;
  }
  e4 = tempReal / optInTimePeriod;
  /* Initialize e5 */
  tempReal = e4;
  for (i = optInTimePeriod - 1; i > 0; i -= 1) {
    {
      const _a: number = one_minus_k, _b: number = e1, _c: number = k * inReal[today++];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e2, _c: number = k * e1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e3, _c: number = k * e2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e4, _c: number = k * e3;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e4 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    tempReal += e4;
  }
  e5 = tempReal / optInTimePeriod;
  /* Initialize e6 */
  tempReal = e5;
  for (i = optInTimePeriod - 1; i > 0; i -= 1) {
    {
      const _a: number = one_minus_k, _b: number = e1, _c: number = k * inReal[today++];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e2, _c: number = k * e1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e3, _c: number = k * e2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e4, _c: number = k * e3;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e4 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e5, _c: number = k * e4;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e5 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    tempReal += e5;
  }
  e6 = tempReal / optInTimePeriod;
  /* Skip the unstable period */
  while (today <= startIdx) {
    /* Do the calculation but do not write the output */
    {
      const _a: number = one_minus_k, _b: number = e1, _c: number = k * inReal[today++];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e2, _c: number = k * e1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e3, _c: number = k * e2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e4, _c: number = k * e3;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e4 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e5, _c: number = k * e4;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e5 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e6, _c: number = k * e5;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e6 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
  }
  /* Calculate the constants */
  tempReal = optInVFactor * optInVFactor;
  c1 = -(tempReal * optInVFactor);
  c2 = 3.0 * (tempReal - c1);
  c3 = -6.0 * tempReal - 3.0 * (optInVFactor - c1);
  c4 = fma(3.0, tempReal, fma(3.0, optInVFactor, 1.0) - c1);
  /* Write the first output */
  outIdx = 0;
  outReal[((outIdx++ * outStride) | 0)] = fma(c4, e3, fma(c3, e4, fma(c1, e6, c2 * e5)));
  /* Calculate and output the remaining of the range. */
  while (today <= endIdx) {
    {
      const _a: number = one_minus_k, _b: number = e1, _c: number = k * inReal[today++];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e2, _c: number = k * e1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e3, _c: number = k * e2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e4, _c: number = k * e3;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e4 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e5, _c: number = k * e4;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e5 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = one_minus_k, _b: number = e6, _c: number = k * e5;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      e6 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    let _fma54: number;
    {
      const _a: number = c1, _b: number = e6, _c: number = c2 * e5;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      _fma54 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    let _fma55: number;
    {
      const _a: number = c3, _b: number = e4, _c: number = _fma54;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      _fma55 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = c4, _b: number = e3, _c: number = _fma55;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      outReal[((outIdx++ * outStride) | 0)] = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
  }
  /* Indicates to the caller the number of output
   * successfully calculated.
   */
  outNBElement.value = outIdx;
  sp.optInTimePeriod = optInTimePeriod;
  sp.k = k;
  sp.one_minus_k = one_minus_k;
  sp.e1 = e1;
  sp.e2 = e2;
  sp.e3 = e3;
  sp.e4 = e4;
  sp.e5 = e5;
  sp.e6 = e6;
  sp.c1 = c1;
  sp.c2 = c2;
  sp.c3 = c3;
  sp.c4 = c4;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function t3OpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInVFactor: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): T3Stream {
  const sp = T3Stream.of();
  const retCode = t3OpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInVFactor, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('T3 openAndFill', inReal.length, startIdx, t3LookbackPositional(optInTimePeriod, optInVFactor, core));
  }
  if (retCode === RetCode.BAD_PARAM && t3LookbackPositional(optInTimePeriod, optInVFactor, core) < 0) {
    throw rejectedParams('T3 openAndFill', PARAM_RANGES, optInTimePeriod, optInVFactor);
  }
  throw streamFailure('T3 openAndFill', retCode);
}

/** @internal */
export function t3OpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInVFactor: number,
): T3Stream {
  const sp = T3Stream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = t3OpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInVFactor, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('T3 open', inReal.length, startIdx, t3LookbackPositional(optInTimePeriod, optInVFactor, core));
  }
  if (retCode === RetCode.BAD_PARAM && t3LookbackPositional(optInTimePeriod, optInVFactor, core) < 0) {
    throw rejectedParams('T3 open', PARAM_RANGES, optInTimePeriod, optInVFactor);
  }
  throw streamFailure('T3 open', retCode);
}

/** @internal */
export function t3OpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInVFactor: number,
  core: Core = Core.DEFAULT,
): T3Stream {
  optInTimePeriod = requireInt32('T3 open', 'timePeriod', optInTimePeriod);
  optInVFactor = requireReal('T3 open', 'vFactor', optInVFactor);
  requireArgument('T3 open', 'real', inReal);
  requireHistory('T3 open', 'real', inReal.length);
  return t3OpenInternal(core, float64(inReal), 0, optInTimePeriod, optInVFactor);
}

/** @internal */
export function t3OpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInVFactor: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): T3Stream {
  optInTimePeriod = requireInt32('T3 openAndFill', 'timePeriod', optInTimePeriod);
  optInVFactor = requireReal('T3 openAndFill', 'vFactor', optInVFactor);
  requireArgument('T3 openAndFill', 'real', inReal);
  requireHistory('T3 openAndFill', 'real', inReal.length);
  const guardLookback = t3LookbackPositional(optInTimePeriod, optInVFactor, core);
  if (guardLookback < 0) {
    throw rejectedParams('T3 openAndFill', PARAM_RANGES, optInTimePeriod, optInVFactor);
  }
  const guardOutLen = openFillCount('T3 openAndFill', inReal.length, guardLookback);
  requireOutput('T3 openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('T3 openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('T3 openAndFill', 'outReal', 'real');
  }
  return t3OpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInVFactor, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live T3 stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link t3} there.
 *
 * @param real - Warm-up history. Source series to smooth.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link T3Options}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `t3Lookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number or a parameter outside its
 *   range.
 *
 * @example
 * ```ts
 * import { t3Open } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = t3Open(series, { timePeriod: 5, vFactor: 0.7 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function t3Open(real: ArrayLike<number>, options?: T3Options): T3Stream {
  const o = t3OptionsOf('T3 open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInVFactor = orDefault(o.vFactor, Core.REAL_DEFAULT);
  const core = coreOf('T3 open', o.core);
  return t3OpenPositional(real, optInTimePeriod, optInVFactor, core);
}

/**
 * {@link t3Open} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link t3}.
 *
 * @param real - Warm-up history. Source series to smooth.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link T3Options}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link t3} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `t3Lookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number, a parameter outside its range
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { t3OpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = t3OpenAndFill(series, {
 *   timePeriod: 5,
 *   vFactor: 0.7,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function t3OpenAndFill(real: ArrayLike<number>, options?: T3Options): T3Result & { stream: T3Stream } {
  const o = t3OptionsOf('T3 openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInVFactor = orDefault(o.vFactor, Core.REAL_DEFAULT);
  const core = coreOf('T3 openAndFill', o.core);
  const capacity = fillCapacity(t3LookbackPositional(optInTimePeriod, optInVFactor, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = t3OpenAndFillPositional(real, optInTimePeriod, optInVFactor, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function t3StepTape(sp: T3Stream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  t3StepImpl(sp, inReal);
  sp.left--;
  return sp.cur_outReal;
}

/** @internal */
export function t3PeekTape(sp: T3Stream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  return sp.peek(inReal);
}

/** @internal */
export function t3TapeDetach(_sp: T3Stream): number {
  return 0;
}
