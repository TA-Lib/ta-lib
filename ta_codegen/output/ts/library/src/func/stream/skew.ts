// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, skewLookbackPositional, skewOptionsOf } from '../shared/skew.ts';
import type { SkewOptions, SkewResult } from '../shared/skew.ts';
import type { skew } from '../batch/skew.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live SKEW stream: one value per closed bar, bit-identical to {@link skew} over
 * the same series. Open it with {@link skewOpen} or {@link skewOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/skew](https://ta-lib.org/functions/skew).
 */
export class SkewStream {
  /** @internal */
  shift: number = 0;
  /** @internal */
  total1: number = 0;
  /** @internal */
  total2: number = 0;
  /** @internal */
  total3: number = 0;
  /** @internal */
  dPeriod: number = 0;
  /** @internal */
  coef: number = 0;
  /** @internal */
  invPeriod: number = 0;
  /** @internal */
  peak2: number = 0;
  /** @internal */
  trailingIdx: number = 0;
  /** @internal */
  nbInitialElementNeeded: number = 0;
  /** @internal */
  barsSinceReseed: number = 0;
  /** @internal */
  reseedPeriod: number = 0;
  /** @internal */
  j: number = 0;
  /** @internal */
  i: number = 0;
  /** @internal */
  xMask: number = 0;
  /** @internal */
  x_inReal: Float64Array = new Float64Array(1);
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
  static of(): SkewStream {
    return new SkewStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link skew} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('SKEW advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: The series to measure.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +skewUpdateEvent(this, real);
    }
    skewStepImpl(this, real);
    this.left = (left - 1) | 0;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: The series to measure.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SKEW peek', 'real');
    }
    const sp = this;
    let peak2 = sp.peak2;
    let shift = sp.shift;
    const i = sp.i;
    const xMask = sp.xMask;
    const pkSlot0 = i & xMask;
    let dev = real - shift;
    let dev2 = dev * dev;
    let total1 = sp.total1 + dev;
    let total2 = sp.total2 + dev2;
    let total3 = sp.total3 + dev2 * dev;
    if (total2 > peak2) {
      peak2 = total2;
    }
    const invPeriod = sp.invPeriod;
    let residue = total1 * invPeriod;
    let residueSq = residue * residue;
    const dPeriod = sp.dPeriod;
    let moment2 = total2 - dPeriod * residueSq;
    const term = 2.0 * dPeriod;
    const _a: number = term * residueSq;
    const _c: number = total3 - 3.0 * residue * total2;
    const _p = _a * residue;
    const _t = 134217729 * _a;
    const _ah = _t - (_t - _a);
    const _al = _a - _ah;
    const _t2 = 134217729 * residue;
    const _bh = _t2 - (_t2 - residue);
    const _bl = residue - _bh;
    const _pl = _ah * _bh - _p + _ah * _bl + _al * _bh + _al * _bl;
    const _th = _c + _p;
    const _z = _th - _c;
    const _tl = _c - (_th - _z) + (_p - _z);
    const _v = _tl + _pl;
    const _v2 = _v + _v;
    const term2 = 2 ** -1000;
    const _n = _p * _p > term2;
    let moment3 = _n && _pl === 0 ? _th : _n && Math.abs(_th + _v2 - _th - _v2) > 0 ? _th + _v : (_n && _v === 0) || _a === 0 || residue === 0 ? _th : +fmaSlow(_a, residue, _c, _th, _tl, _pl);
    if (moment2 < 0.01 * peak2 || sp.barsSinceReseed - 1 <= 0) {
      const windowStart = i - sp.nbInitialElementNeeded;
      let tempReal = 0;
      let j = 0;
      for (j = windowStart; j <= i; j += 1) {
        const term3 = j & xMask;
        tempReal += term3 !== pkSlot0 ? sp.x_inReal[term3] : real;
      }
      shift = tempReal * invPeriod;
      total1 = 0.0;
      total2 = 0.0;
      total3 = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        const term4 = j & xMask;
        dev = (term4 !== pkSlot0 ? sp.x_inReal[term4] : real) - shift;
        dev2 = dev * dev;
        total1 += dev;
        total2 += dev2;
        total3 += dev2 * dev;
      }
      residue = total1 * invPeriod;
      residueSq = residue * residue;
      moment2 = total2 - dPeriod * residueSq;
      const _a2: number = term * residueSq;
      const _c2: number = total3 - 3.0 * residue * total2;
      const _p2 = _a2 * residue;
      const _t3 = 134217729 * _a2;
      const _ah2 = _t3 - (_t3 - _a2);
      const _al2 = _a2 - _ah2;
      const _t4 = 134217729 * residue;
      const _bh2 = _t4 - (_t4 - residue);
      const _bl2 = residue - _bh2;
      const _pl2 = _ah2 * _bh2 - _p2 + _ah2 * _bl2 + _al2 * _bh2 + _al2 * _bl2;
      const _th2 = _c2 + _p2;
      const _z2 = _th2 - _c2;
      const _tl2 = _c2 - (_th2 - _z2) + (_p2 - _z2);
      const _v3 = _tl2 + _pl2;
      const _v2_2 = _v3 + _v3;
      const _n2 = _p2 * _p2 > term2;
      moment3 = _n2 && _pl2 === 0 ? _th2 : _n2 && Math.abs(_th2 + _v2_2 - _th2 - _v2_2) > 0 ? _th2 + _v3 : (_n2 && _v3 === 0) || _a2 === 0 || residue === 0 ? _th2 : +fmaSlow(_a2, residue, _c2, _th2, _tl2, _pl2);
      if (moment2 < 0.01 * total2) {
        shift += residue;
        total1 = 0.0;
        total2 = 0.0;
        total3 = 0.0;
        for (j = windowStart; j <= i; j += 1) {
          const term5 = j & xMask;
          dev = (term5 !== pkSlot0 ? sp.x_inReal[term5] : real) - shift;
          dev2 = dev * dev;
          total1 += dev;
          total2 += dev2;
          total3 += dev2 * dev;
        }
        residue = total1 * invPeriod;
        residueSq = residue * residue;
        moment2 = total2 - dPeriod * residueSq;
        const _a3: number = term * residueSq;
        const _c3: number = total3 - 3.0 * residue * total2;
        const _p3 = _a3 * residue;
        const _t5 = 134217729 * _a3;
        const _ah3 = _t5 - (_t5 - _a3);
        const _al3 = _a3 - _ah3;
        const _t6 = 134217729 * residue;
        const _bh3 = _t6 - (_t6 - residue);
        const _bl3 = residue - _bh3;
        const _pl3 = _ah3 * _bh3 - _p3 + _ah3 * _bl3 + _al3 * _bh3 + _al3 * _bl3;
        const _th3 = _c3 + _p3;
        const _z3 = _th3 - _c3;
        const _tl3 = _c3 - (_th3 - _z3) + (_p3 - _z3);
        const _v4 = _tl3 + _pl3;
        const _v2_3 = _v4 + _v4;
        const _n3 = _p3 * _p3 > term2;
        moment3 = _n3 && _pl3 === 0 ? _th3 : _n3 && Math.abs(_th3 + _v2_3 - _th3 - _v2_3) > 0 ? _th3 + _v4 : (_n3 && _v4 === 0) || _a3 === 0 || residue === 0 ? _th3 : +fmaSlow(_a3, residue, _c3, _th3, _tl3, _pl3);
      }
    }
    const denominator = moment2 * Math.sqrt(moment2);
    let skewness = 0;
    if (!(denominator < 2.2250738585072014e-308)) {
      skewness = sp.coef * moment3 / denominator;
    }
    return skewness;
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
  clone(): SkewStream {
    const c = new SkewStream();
    c.shift = this.shift;
    c.total1 = this.total1;
    c.total2 = this.total2;
    c.total3 = this.total3;
    c.dPeriod = this.dPeriod;
    c.coef = this.coef;
    c.invPeriod = this.invPeriod;
    c.peak2 = this.peak2;
    c.trailingIdx = this.trailingIdx;
    c.nbInitialElementNeeded = this.nbInitialElementNeeded;
    c.barsSinceReseed = this.barsSinceReseed;
    c.reseedPeriod = this.reseedPeriod;
    c.j = this.j;
    c.i = this.i;
    c.xMask = this.xMask;
    c.x_inReal = this.x_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function skewUpdateEvent(sp: SkewStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('SKEW update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('SKEW update', 'real');
  }
  skewStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function skewStepImpl(sp: SkewStream, inReal: number): void {
  let tempReal = 0;
  let moment3 = 0;
  let skewness = 0;
  let windowStart = 0;
  sp.x_inReal[sp.i & sp.xMask] = inReal;
  let dev = inReal - sp.shift;
  let dev2 = dev * dev;
  sp.total1 += dev;
  sp.total2 += dev2;
  sp.total3 += dev2 * dev;
  if (sp.total2 > sp.peak2) {
    sp.peak2 = sp.total2;
  }
  let residue = sp.total1 * sp.invPeriod;
  let residueSq = residue * residue;
  let moment2 = sp.total2 - sp.dPeriod * residueSq;
  {
    const _a: number = 2.0 * sp.dPeriod * residueSq, _b: number = residue, _c: number = sp.total3 - 3.0 * residue * sp.total2;
    const _p = _a * _b;
    let _t = 134217729 * _a;
    const _ah = _t - (_t - _a), _al = _a - _ah;
    _t = 134217729 * _b;
    const _bh = _t - (_t - _b), _bl = _b - _bh;
    const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
    const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
    const _v = _tl + _pl, _v2 = _v + _v;
    const _n = _p * _p > 2 ** -1000;
    moment3 = _n && _pl === 0 ? _th
      : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
      : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
  }
  /* Each bar rounds the cubic sum by at most eps times the peak second
   * sum to the power 3/2, so G1's error grows as (peak/M2)^(3/2), at most
   * 1000x before the rebuild at 1% of the peak.
   */
  sp.barsSinceReseed -= 1;
  if (moment2 < 0.01 * sp.peak2 || sp.barsSinceReseed <= 0) {
    sp.barsSinceReseed = sp.reseedPeriod;
    windowStart = sp.i - sp.nbInitialElementNeeded;
    tempReal = 0.0;
    for (sp.j = windowStart; sp.j <= sp.i; sp.j += 1) {
      tempReal += sp.x_inReal[sp.j & sp.xMask];
    }
    sp.shift = tempReal * sp.invPeriod;
    sp.total1 = 0.0;
    sp.total2 = 0.0;
    sp.total3 = 0.0;
    for (sp.j = windowStart; sp.j <= sp.i; sp.j += 1) {
      dev = sp.x_inReal[sp.j & sp.xMask] - sp.shift;
      dev2 = dev * dev;
      sp.total1 += dev;
      sp.total2 += dev2;
      sp.total3 += dev2 * dev;
    }
    residue = sp.total1 * sp.invPeriod;
    residueSq = residue * residue;
    moment2 = sp.total2 - sp.dPeriod * residueSq;
    {
      const _a: number = 2.0 * sp.dPeriod * residueSq, _b: number = residue, _c: number = sp.total3 - 3.0 * residue * sp.total2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      moment3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    /* The left-to-right sum can miss the mean by more than the window's
     * spread, and the trigger would then fire again on every bar. Adding
     * the measured miss back lands within about an ulp of the mean, where
     * a flat window's deviations are exactly 0. Keep this threshold the
     * trigger's.
     */
    if (moment2 < 0.01 * sp.total2) {
      sp.shift += residue;
      sp.total1 = 0.0;
      sp.total2 = 0.0;
      sp.total3 = 0.0;
      for (sp.j = windowStart; sp.j <= sp.i; sp.j += 1) {
        dev = sp.x_inReal[sp.j & sp.xMask] - sp.shift;
        dev2 = dev * dev;
        sp.total1 += dev;
        sp.total2 += dev2;
        sp.total3 += dev2 * dev;
      }
      residue = sp.total1 * sp.invPeriod;
      residueSq = residue * residue;
      moment2 = sp.total2 - sp.dPeriod * residueSq;
      {
        const _a: number = 2.0 * sp.dPeriod * residueSq, _b: number = residue, _c: number = sp.total3 - 3.0 * residue * sp.total2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        moment3 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
    sp.peak2 = sp.total2;
  }
  /* A window of equal values is symmetric, and reaches here with every
   * deviation exactly 0. The bound is the smallest normal double, not a
   * scale: a denominator under it comes with cubed deviations that have
   * lost their precision in the subnormals.
   */
  let denominator = moment2 * Math.sqrt(moment2);
  if (denominator < 2.2250738585072014e-308) {
    skewness = 0.0;
  } else {
    skewness = sp.coef * moment3 / denominator;
  }
  /* inReal and outReal may be the same buffer: read the trailing value
   * before the output write.
   */
  dev = sp.x_inReal[sp.trailingIdx & sp.xMask] - sp.shift;
  dev2 = dev * dev;
  sp.total1 -= dev;
  sp.total2 -= dev2;
  sp.total3 -= dev2 * dev;
  sp.trailingIdx += 1;
  sp.cur_outReal = skewness;
  sp.i += 1;
}

function skewOpenImpl(
  sp: SkewStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let tempReal = 0;
  let shift = 0;
  let total1 = 0;
  let total2 = 0;
  let total3 = 0;
  let dev = 0;
  let dev2 = 0;
  let residue = 0;
  let residueSq = 0;
  let moment2 = 0;
  let moment3 = 0;
  let dPeriod = 0;
  let coef = 0;
  let invPeriod = 0;
  let skewness = 0;
  let peak2 = 0;
  let denominator = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let windowStart = 0;
  let nbInitialElementNeeded = 0;
  let barsSinceReseed = 0;
  let reseedPeriod = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 3 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  nbInitialElementNeeded = optInTimePeriod - 1;
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* G1 = n*sqrt(n-1)/(n-2) * M3 / M2^(3/2), over the central sums M2 and
   * M3. The n-2 is why the range starts at 3, and the n-1 lookback hands the
   * estimator a full window at the first emitted bar.
   */
  dPeriod = optInTimePeriod;
  coef = dPeriod * Math.sqrt(dPeriod - 1.0) / (dPeriod - 2.0);
  invPeriod = 1.0 / dPeriod;
  /* Deviations are measured against a shift near the window, and the
   * central sums are recovered from them below. The periodic rebuild bounds
   * the rounding the slide accumulates, and is the only way out of a NaN or
   * Inf input, on which every trigger comparison is false.
   */
  reseedPeriod = ((32 * optInTimePeriod) | 0);
  trailingIdx = startIdx - nbInitialElementNeeded;
  shift = inReal[trailingIdx];
  total1 = 0.0;
  total2 = 0.0;
  total3 = 0.0;
  for (j = trailingIdx; j < startIdx; j += 1) {
    dev = inReal[j] - shift;
    dev2 = dev * dev;
    total1 += dev;
    total2 += dev2;
    total3 += dev2 * dev;
  }
  i = startIdx;
  outIdx = 0;
  barsSinceReseed = reseedPeriod;
  peak2 = total2;
  do {
    dev = inReal[i] - shift;
    dev2 = dev * dev;
    total1 += dev;
    total2 += dev2;
    total3 += dev2 * dev;
    if (total2 > peak2) {
      peak2 = total2;
    }
    residue = total1 * invPeriod;
    residueSq = residue * residue;
    moment2 = total2 - dPeriod * residueSq;
    {
      const _a: number = 2.0 * dPeriod * residueSq, _b: number = residue, _c: number = total3 - 3.0 * residue * total2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      moment3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    /* Each bar rounds the cubic sum by at most eps times the peak second
     * sum to the power 3/2, so G1's error grows as (peak/M2)^(3/2), at most
     * 1000x before the rebuild at 1% of the peak.
     */
    barsSinceReseed -= 1;
    if (moment2 < 0.01 * peak2 || barsSinceReseed <= 0) {
      barsSinceReseed = reseedPeriod;
      windowStart = i - nbInitialElementNeeded;
      tempReal = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        tempReal += inReal[j];
      }
      shift = tempReal * invPeriod;
      total1 = 0.0;
      total2 = 0.0;
      total3 = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        dev = inReal[j] - shift;
        dev2 = dev * dev;
        total1 += dev;
        total2 += dev2;
        total3 += dev2 * dev;
      }
      residue = total1 * invPeriod;
      residueSq = residue * residue;
      moment2 = total2 - dPeriod * residueSq;
      {
        const _a: number = 2.0 * dPeriod * residueSq, _b: number = residue, _c: number = total3 - 3.0 * residue * total2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        moment3 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      /* The left-to-right sum can miss the mean by more than the window's
       * spread, and the trigger would then fire again on every bar. Adding
       * the measured miss back lands within about an ulp of the mean, where
       * a flat window's deviations are exactly 0. Keep this threshold the
       * trigger's.
       */
      if (moment2 < 0.01 * total2) {
        shift += residue;
        total1 = 0.0;
        total2 = 0.0;
        total3 = 0.0;
        for (j = windowStart; j <= i; j += 1) {
          dev = inReal[j] - shift;
          dev2 = dev * dev;
          total1 += dev;
          total2 += dev2;
          total3 += dev2 * dev;
        }
        residue = total1 * invPeriod;
        residueSq = residue * residue;
        moment2 = total2 - dPeriod * residueSq;
        {
          const _a: number = 2.0 * dPeriod * residueSq, _b: number = residue, _c: number = total3 - 3.0 * residue * total2;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _n = _p * _p > 2 ** -1000;
          moment3 = _n && _pl === 0 ? _th
            : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
            : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      peak2 = total2;
    }
    /* A window of equal values is symmetric, and reaches here with every
     * deviation exactly 0. The bound is the smallest normal double, not a
     * scale: a denominator under it comes with cubed deviations that have
     * lost their precision in the subnormals.
     */
    denominator = moment2 * Math.sqrt(moment2);
    if (denominator < 2.2250738585072014e-308) {
      skewness = 0.0;
    } else {
      skewness = coef * moment3 / denominator;
    }
    /* inReal and outReal may be the same buffer: read the trailing value
     * before the output write.
     */
    dev = inReal[trailingIdx] - shift;
    dev2 = dev * dev;
    total1 -= dev;
    total2 -= dev2;
    total3 -= dev2 * dev;
    trailingIdx += 1;
    outReal[((outIdx++ * outStride) | 0)] = skewness;
    i += 1;
  } while (i <= endIdx);
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capX = i - trailingIdx + 1;
  if (capX < 1 || capX > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  let physX = 1;
  while (physX < capX) {
    physX <<= 1;
  }
  const capX_inReal = new Float64Array(physX);
  for (let fillJ = historyLen - capX; fillJ < historyLen; fillJ++) {
    capX_inReal[fillJ & (physX - 1)] = inReal[fillJ];
  }
  sp.shift = shift;
  sp.total1 = total1;
  sp.total2 = total2;
  sp.total3 = total3;
  sp.dPeriod = dPeriod;
  sp.coef = coef;
  sp.invPeriod = invPeriod;
  sp.peak2 = peak2;
  sp.trailingIdx = trailingIdx;
  sp.nbInitialElementNeeded = nbInitialElementNeeded;
  sp.barsSinceReseed = barsSinceReseed;
  sp.reseedPeriod = reseedPeriod;
  sp.j = j;
  sp.i = i;
  sp.xMask = physX - 1;
  sp.x_inReal = capX_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

function skewOpenSinkFrame(
  sp: SkewStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let tempReal = 0;
  let shift = 0;
  let total1 = 0;
  let total2 = 0;
  let total3 = 0;
  let dev = 0;
  let dev2 = 0;
  let residue = 0;
  let residueSq = 0;
  let moment2 = 0;
  let moment3 = 0;
  let dPeriod = 0;
  let coef = 0;
  let invPeriod = 0;
  let skewness = 0;
  let peak2 = 0;
  let denominator = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let windowStart = 0;
  let nbInitialElementNeeded = 0;
  let barsSinceReseed = 0;
  let reseedPeriod = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 3 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  nbInitialElementNeeded = optInTimePeriod - 1;
  if (startIdx < nbInitialElementNeeded) {
    startIdx = nbInitialElementNeeded;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* G1 = n*sqrt(n-1)/(n-2) * M3 / M2^(3/2), over the central sums M2 and
   * M3. The n-2 is why the range starts at 3, and the n-1 lookback hands the
   * estimator a full window at the first emitted bar.
   */
  dPeriod = optInTimePeriod;
  coef = dPeriod * Math.sqrt(dPeriod - 1.0) / (dPeriod - 2.0);
  invPeriod = 1.0 / dPeriod;
  /* Deviations are measured against a shift near the window, and the
   * central sums are recovered from them below. The periodic rebuild bounds
   * the rounding the slide accumulates, and is the only way out of a NaN or
   * Inf input, on which every trigger comparison is false.
   */
  reseedPeriod = ((32 * optInTimePeriod) | 0);
  trailingIdx = startIdx - nbInitialElementNeeded;
  shift = inReal[trailingIdx];
  total1 = 0.0;
  total2 = 0.0;
  total3 = 0.0;
  for (j = trailingIdx; j < startIdx; j += 1) {
    dev = inReal[j] - shift;
    dev2 = dev * dev;
    total1 += dev;
    total2 += dev2;
    total3 += dev2 * dev;
  }
  i = startIdx;
  outIdx = 0;
  barsSinceReseed = reseedPeriod;
  peak2 = total2;
  while (i < endIdx) {
    dev = inReal[i] - shift;
    dev2 = dev * dev;
    total1 += dev;
    total2 += dev2;
    total3 += dev2 * dev;
    if (total2 > peak2) {
      peak2 = total2;
    }
    residue = total1 * invPeriod;
    residueSq = residue * residue;
    moment2 = total2 - dPeriod * residueSq;
    {
      const _a: number = 2.0 * dPeriod * residueSq, _b: number = residue, _c: number = total3 - 3.0 * residue * total2;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      moment3 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    /* Each bar rounds the cubic sum by at most eps times the peak second
     * sum to the power 3/2, so G1's error grows as (peak/M2)^(3/2), at most
     * 1000x before the rebuild at 1% of the peak.
     */
    barsSinceReseed -= 1;
    if (moment2 < 0.01 * peak2 || barsSinceReseed <= 0) {
      barsSinceReseed = reseedPeriod;
      windowStart = i - nbInitialElementNeeded;
      tempReal = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        tempReal += inReal[j];
      }
      shift = tempReal * invPeriod;
      total1 = 0.0;
      total2 = 0.0;
      total3 = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        dev = inReal[j] - shift;
        dev2 = dev * dev;
        total1 += dev;
        total2 += dev2;
        total3 += dev2 * dev;
      }
      residue = total1 * invPeriod;
      residueSq = residue * residue;
      moment2 = total2 - dPeriod * residueSq;
      {
        const _a: number = 2.0 * dPeriod * residueSq, _b: number = residue, _c: number = total3 - 3.0 * residue * total2;
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        moment3 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      /* The left-to-right sum can miss the mean by more than the window's
       * spread, and the trigger would then fire again on every bar. Adding
       * the measured miss back lands within about an ulp of the mean, where
       * a flat window's deviations are exactly 0. Keep this threshold the
       * trigger's.
       */
      if (moment2 < 0.01 * total2) {
        shift += residue;
        total1 = 0.0;
        total2 = 0.0;
        total3 = 0.0;
        for (j = windowStart; j <= i; j += 1) {
          dev = inReal[j] - shift;
          dev2 = dev * dev;
          total1 += dev;
          total2 += dev2;
          total3 += dev2 * dev;
        }
        residue = total1 * invPeriod;
        residueSq = residue * residue;
        moment2 = total2 - dPeriod * residueSq;
        {
          const _a: number = 2.0 * dPeriod * residueSq, _b: number = residue, _c: number = total3 - 3.0 * residue * total2;
          const _p = _a * _b;
          let _t = 134217729 * _a;
          const _ah = _t - (_t - _a), _al = _a - _ah;
          _t = 134217729 * _b;
          const _bh = _t - (_t - _b), _bl = _b - _bh;
          const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
          const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
          const _v = _tl + _pl, _v2 = _v + _v;
          const _n = _p * _p > 2 ** -1000;
          moment3 = _n && _pl === 0 ? _th
            : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
            : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
        }
      }
      peak2 = total2;
    }
    /* A window of equal values is symmetric, and reaches here with every
     * deviation exactly 0. The bound is the smallest normal double, not a
     * scale: a denominator under it comes with cubed deviations that have
     * lost their precision in the subnormals.
     */
    denominator = moment2 * Math.sqrt(moment2);
    if (denominator < 2.2250738585072014e-308) {
      skewness = 0.0;
    } else {
      skewness = coef * moment3 / denominator;
    }
    /* inReal and outReal may be the same buffer: read the trailing value
     * before the output write.
     */
    dev = inReal[trailingIdx] - shift;
    dev2 = dev * dev;
    total1 -= dev;
    total2 -= dev2;
    total3 -= dev2 * dev;
    trailingIdx += 1;
    outIdx += 1;
    i += 1;
  }
  dev = inReal[i] - shift;
  dev2 = dev * dev;
  total1 += dev;
  total2 += dev2;
  total3 += dev2 * dev;
  if (total2 > peak2) {
    peak2 = total2;
  }
  residue = total1 * invPeriod;
  residueSq = residue * residue;
  moment2 = total2 - dPeriod * residueSq;
  moment3 = fma(2.0 * dPeriod * residueSq, residue, total3 - 3.0 * residue * total2);
  /* Each bar rounds the cubic sum by at most eps times the peak second
   * sum to the power 3/2, so G1's error grows as (peak/M2)^(3/2), at most
   * 1000x before the rebuild at 1% of the peak.
   */
  barsSinceReseed -= 1;
  if (moment2 < 0.01 * peak2 || barsSinceReseed <= 0) {
    barsSinceReseed = reseedPeriod;
    windowStart = i - nbInitialElementNeeded;
    tempReal = 0.0;
    for (j = windowStart; j <= i; j += 1) {
      tempReal += inReal[j];
    }
    shift = tempReal * invPeriod;
    total1 = 0.0;
    total2 = 0.0;
    total3 = 0.0;
    for (j = windowStart; j <= i; j += 1) {
      dev = inReal[j] - shift;
      dev2 = dev * dev;
      total1 += dev;
      total2 += dev2;
      total3 += dev2 * dev;
    }
    residue = total1 * invPeriod;
    residueSq = residue * residue;
    moment2 = total2 - dPeriod * residueSq;
    moment3 = fma(2.0 * dPeriod * residueSq, residue, total3 - 3.0 * residue * total2);
    /* The left-to-right sum can miss the mean by more than the window's
     * spread, and the trigger would then fire again on every bar. Adding
     * the measured miss back lands within about an ulp of the mean, where
     * a flat window's deviations are exactly 0. Keep this threshold the
     * trigger's.
     */
    if (moment2 < 0.01 * total2) {
      shift += residue;
      total1 = 0.0;
      total2 = 0.0;
      total3 = 0.0;
      for (j = windowStart; j <= i; j += 1) {
        dev = inReal[j] - shift;
        dev2 = dev * dev;
        total1 += dev;
        total2 += dev2;
        total3 += dev2 * dev;
      }
      residue = total1 * invPeriod;
      residueSq = residue * residue;
      moment2 = total2 - dPeriod * residueSq;
      moment3 = fma(2.0 * dPeriod * residueSq, residue, total3 - 3.0 * residue * total2);
    }
    peak2 = total2;
  }
  /* A window of equal values is symmetric, and reaches here with every
   * deviation exactly 0. The bound is the smallest normal double, not a
   * scale: a denominator under it comes with cubed deviations that have
   * lost their precision in the subnormals.
   */
  denominator = moment2 * Math.sqrt(moment2);
  if (denominator < 2.2250738585072014e-308) {
    skewness = 0.0;
  } else {
    skewness = coef * moment3 / denominator;
  }
  /* inReal and outReal may be the same buffer: read the trailing value
   * before the output write.
   */
  dev = inReal[trailingIdx] - shift;
  dev2 = dev * dev;
  total1 -= dev;
  total2 -= dev2;
  total3 -= dev2 * dev;
  trailingIdx += 1;
  outReal[0] = skewness;
  outIdx += 1;
  i += 1;
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capX = i - trailingIdx + 1;
  if (capX < 1 || capX > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  let physX = 1;
  while (physX < capX) {
    physX <<= 1;
  }
  const capX_inReal = new Float64Array(physX);
  for (let fillJ = historyLen - capX; fillJ < historyLen; fillJ++) {
    capX_inReal[fillJ & (physX - 1)] = inReal[fillJ];
  }
  sp.shift = shift;
  sp.total1 = total1;
  sp.total2 = total2;
  sp.total3 = total3;
  sp.dPeriod = dPeriod;
  sp.coef = coef;
  sp.invPeriod = invPeriod;
  sp.peak2 = peak2;
  sp.trailingIdx = trailingIdx;
  sp.nbInitialElementNeeded = nbInitialElementNeeded;
  sp.barsSinceReseed = barsSinceReseed;
  sp.reseedPeriod = reseedPeriod;
  sp.j = j;
  sp.i = i;
  sp.xMask = physX - 1;
  sp.x_inReal = capX_inReal;
  sp.cur_outReal = outReal[0];
  return RetCode.SUCCESS;
}

/** @internal */
export function skewOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): SkewStream {
  const sp = SkewStream.of();
  const retCode = skewOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SKEW openAndFill', inReal.length, startIdx, skewLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && skewLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('SKEW openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('SKEW openAndFill', retCode);
}

/** @internal */
export function skewOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): SkewStream {
  const sp = SkewStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = skewOpenSinkFrame(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SKEW open', inReal.length, startIdx, skewLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && skewLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('SKEW open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('SKEW open', retCode);
}

/** @internal */
export function skewOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): SkewStream {
  optInTimePeriod = requireInt32('SKEW open', 'timePeriod', optInTimePeriod);
  requireArgument('SKEW open', 'real', inReal);
  requireHistory('SKEW open', 'real', inReal.length);
  return skewOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function skewOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): SkewStream {
  optInTimePeriod = requireInt32('SKEW openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('SKEW openAndFill', 'real', inReal);
  requireHistory('SKEW openAndFill', 'real', inReal.length);
  const guardLookback = skewLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SKEW openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('SKEW openAndFill', inReal.length, guardLookback);
  requireOutput('SKEW openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('SKEW openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('SKEW openAndFill', 'outReal', 'real');
  }
  return skewOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live SKEW stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link skew} there.
 *
 * @param real - Warm-up history. The series to measure.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SkewOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `skewLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { skewOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = skewOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function skewOpen(real: ArrayLike<number>, options?: SkewOptions): SkewStream {
  const o = skewOptionsOf('SKEW open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SKEW open', o.core);
  return skewOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link skewOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link skew}.
 *
 * @param real - Warm-up history. The series to measure.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link SkewOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link skew} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `skewLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { skewOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = skewOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function skewOpenAndFill(real: ArrayLike<number>, options?: SkewOptions): SkewResult & { stream: SkewStream } {
  const o = skewOptionsOf('SKEW openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SKEW openAndFill', o.core);
  const capacity = fillCapacity(skewLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = skewOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
