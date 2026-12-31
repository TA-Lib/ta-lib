// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, demaLookbackPositional, demaOptionsOf } from '../shared/dema.ts';
import type { DemaOptions, DemaResult } from '../shared/dema.ts';
import type { dema } from '../batch/dema.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live DEMA stream: one value per closed bar, bit-identical to {@link dema} over
 * the same series. Open it with {@link demaOpen} or {@link demaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/dema](https://ta-lib.org/functions/dema).
 */
export class DemaStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  prevEMA1: number = 0;
  /** @internal */
  prevEMA2: number = 0;
  /** @internal */
  optInK_1: number = 0;
  /** @internal */
  emaBeta: number = 0;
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
  static of(): DemaStream {
    return new DemaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link dema} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('DEMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source series (typically price)
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +demaUpdateEvent(this, real);
    }
    const optInK_1 = this.optInK_1;
    const emaBeta = this.emaBeta;
    const prevEMA1 = fma(emaBeta, this.prevEMA1, optInK_1 * real);
    this.prevEMA1 = prevEMA1;
    const prevEMA2 = fma(emaBeta, this.prevEMA2, optInK_1 * prevEMA1);
    this.prevEMA2 = prevEMA2;
    const cur_outReal = 2.0 * prevEMA1 - prevEMA2;
    this.cur_outReal = cur_outReal;
    this.left = (left - 1) | 0;
    return cur_outReal;
  }

  /** @internal */
  step(real: number): number {
    let answer = 0;
    if (this.optInTimePeriod === 1) {
      answer = real;
    } else {
      const optInK_1 = this.optInK_1;
      const emaBeta = this.emaBeta;
      const prevEMA1 = fma(emaBeta, this.prevEMA1, optInK_1 * real);
      this.prevEMA1 = prevEMA1;
      const prevEMA2 = fma(emaBeta, this.prevEMA2, optInK_1 * prevEMA1);
      this.prevEMA2 = prevEMA2;
      answer = 2.0 * prevEMA1 - prevEMA2;
    }
    this.cur_outReal = answer;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source series (typically price)
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('DEMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let cur_outReal = 0;
    let prevEMA1 = sp.prevEMA1;
    let prevEMA2 = sp.prevEMA2;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    prevEMA1 = fma(sp.emaBeta, prevEMA1, sp.optInK_1 * inReal);
    prevEMA2 = fma(sp.emaBeta, prevEMA2, sp.optInK_1 * prevEMA1);
    cur_outReal = 2.0 * prevEMA1 - prevEMA2;
    return cur_outReal;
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
  clone(): DemaStream {
    const c = new DemaStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.prevEMA1 = this.prevEMA1;
    c.prevEMA2 = this.prevEMA2;
    c.optInK_1 = this.optInK_1;
    c.emaBeta = this.emaBeta;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function demaUpdateEvent(sp: DemaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('DEMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('DEMA update', 'real');
  }
  demaStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function demaStepImpl(sp: DemaStream, inReal: number): void {
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
  } else {
    const optInK_1 = sp.optInK_1;
    const emaBeta = sp.emaBeta;
    const prevEMA1 = fma(emaBeta, sp.prevEMA1, optInK_1 * inReal);
    sp.prevEMA1 = prevEMA1;
    const prevEMA2 = fma(emaBeta, sp.prevEMA2, optInK_1 * prevEMA1);
    sp.prevEMA2 = prevEMA2;
    sp.cur_outReal = 2.0 * prevEMA1 - prevEMA2;
  }
}

function demaOpenImpl(
  sp: DemaStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let prevEMA1 = 0;
  let prevEMA2 = 0;
  let tempReal = 0;
  let optInK_1 = 0;
  let emaBeta = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackEMA = 0;
  let lookbackTotal = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1) {
    let fillLb = demaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.prevEMA1 = 0;
    sp.prevEMA2 = 0;
    sp.optInK_1 = 0;
    sp.emaBeta = 0;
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
  /* For an explanation of this function, please read
   *
   * Stocks & Commodities V. 12:1 (11-19):
   *   Smoothing Data With Faster Moving Averages
   * Stocks & Commodities V. 12:2 (72-80):
   *   Smoothing Data With Less Lag
   *
   * Both magazine articles written by Patrick G. Mulloy
   *
   * Essentially, a DEMA of time serie 't' is:
   *   EMA2 = EMA(EMA(t,period),period)
   *   DEMA = 2*EMA(t,period)- EMA2
   *
   * DEMA offers a moving average with less lags then the
   * traditional EMA.
   *
   * Do not confuse a DEMA with the EMA2. Both are called
   * "Double EMA" in the litterature, but EMA2 is a simple
   * EMA of an EMA, while DEMA is a compostie of a single
   * EMA with EMA2.
   *
   * TEMA is very similar (and from the same author).
   */
  /* Will change only on success. */
  outNBElement.value = 0;
  outBegIdx.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackEMA = emaLookbackPositional(optInTimePeriod, core);
  lookbackTotal = ((lookbackEMA * 2) | 0);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Both EMA are computed in a single lockstep pass: each new
   * EMA1 value is immediately fed into EMA2. No temporary
   * buffers are needed.
   *
   * The arithmetic order below is the bit-exactness contract
   * (do not reorder or fuse operations):
   *  - EMA recursion: k*x + beta*prev. Each pair must sum to
   *    exactly 1.0, or a flat input drifts off its level.
   *  - Each EMA's default seed is the sum of its first 'period'
   *    inputs, accumulated from 0.0 in input order (0.0+x is
   *    not x for x=-0.0), divided by the period.
   *
   * In-place (inReal == outReal) is supported: outReal[outIdx]
   * is written only after inReal[startIdx+outIdx] was read.
   */
  emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  optInK_1 = 1.0 - emaBeta;
  if (emaBeta < 0.5) {
    emaBeta = 1.0 - optInK_1;
  }
  /* The first-bar seed does not move with startIdx: EMA1 starts on
   * inReal[0], EMA2 on the first EMA1 value of the call.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevEMA1 = inReal[0];
    today = 1;
    while (today <= startIdx - lookbackEMA) {
      {
        const _a: number = emaBeta, _b: number = prevEMA1, _c: number = optInK_1 * inReal[today++];
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevEMA1 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
    prevEMA2 = prevEMA1;
  } else {
    /* Seed EMA1 with a simple average of the first
     * 'period' price bars.
     */
    today = startIdx - lookbackTotal;
    i = optInTimePeriod;
    tempReal = 0.0;
    while (i-- > 0) {
      tempReal += inReal[today++];
    }
    prevEMA1 = tempReal / optInTimePeriod;
    /* Advance EMA1 alone through its unstable period, up to
     * the bar where EMA2 seeding begins.
     */
    while (today <= startIdx - lookbackEMA) {
      {
        const _a: number = emaBeta, _b: number = prevEMA1, _c: number = optInK_1 * inReal[today++];
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevEMA1 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
    }
    /* Seed EMA2 with a simple average of the first 'period'
     * EMA1 values, accumulated as EMA1 produces them.
     */
    tempReal = 0.0;
    tempReal += prevEMA1;
    i = optInTimePeriod - 1;
    while (i-- > 0) {
      {
        const _a: number = emaBeta, _b: number = prevEMA1, _c: number = optInK_1 * inReal[today++];
        const _p = _a * _b;
        let _t = 134217729 * _a;
        const _ah = _t - (_t - _a), _al = _a - _ah;
        _t = 134217729 * _b;
        const _bh = _t - (_t - _b), _bl = _b - _bh;
        const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
        const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
        const _v = _tl + _pl, _v2 = _v + _v;
        const _n = _p * _p > 2 ** -1000;
        prevEMA1 = _n && _pl === 0 ? _th
          : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
          : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
      }
      tempReal += prevEMA1;
    }
    prevEMA2 = tempReal / optInTimePeriod;
  }
  /* Advance both EMA in lockstep through the unstable period
   * of EMA2, up to the first output bar.
   */
  while (today <= startIdx) {
    {
      const _a: number = emaBeta, _b: number = prevEMA1, _c: number = optInK_1 * inReal[today++];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevEMA1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = emaBeta, _b: number = prevEMA2, _c: number = optInK_1 * prevEMA1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevEMA2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
  }
  /* Stable zone: keep advancing both EMA in lockstep and
   * write the DEMA into the output.
   */
  outReal[((0 * outStride) | 0)] = 2.0 * prevEMA1 - prevEMA2;
  outIdx = 1;
  while (today <= endIdx) {
    {
      const _a: number = emaBeta, _b: number = prevEMA1, _c: number = optInK_1 * inReal[today++];
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevEMA1 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    {
      const _a: number = emaBeta, _b: number = prevEMA2, _c: number = optInK_1 * prevEMA1;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      prevEMA2 = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    outReal[((outIdx++ * outStride) | 0)] = 2.0 * prevEMA1 - prevEMA2;
  }
  /* Succeed. Indicate where the output starts relative to
   * the caller input.
   */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.optInTimePeriod = optInTimePeriod;
  sp.prevEMA1 = prevEMA1;
  sp.prevEMA2 = prevEMA2;
  sp.optInK_1 = optInK_1;
  sp.emaBeta = emaBeta;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function demaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): DemaStream {
  const sp = DemaStream.of();
  const retCode = demaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DEMA openAndFill', inReal.length, startIdx, demaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && demaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('DEMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('DEMA openAndFill', retCode);
}

/** @internal */
export function demaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): DemaStream {
  const sp = DemaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = demaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DEMA open', inReal.length, startIdx, demaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && demaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('DEMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('DEMA open', retCode);
}

/** @internal */
export function demaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): DemaStream {
  optInTimePeriod = requireInt32('DEMA open', 'timePeriod', optInTimePeriod);
  requireArgument('DEMA open', 'real', inReal);
  requireHistory('DEMA open', 'real', inReal.length);
  return demaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function demaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): DemaStream {
  optInTimePeriod = requireInt32('DEMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('DEMA openAndFill', 'real', inReal);
  requireHistory('DEMA openAndFill', 'real', inReal.length);
  const guardLookback = demaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DEMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('DEMA openAndFill', inReal.length, guardLookback);
  requireOutput('DEMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('DEMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('DEMA openAndFill', 'outReal', 'real');
  }
  return demaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live DEMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link dema} there.
 *
 * @param real - Warm-up history. Source series (typically price)
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DemaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `demaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { demaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = demaOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function demaOpen(real: ArrayLike<number>, options?: DemaOptions): DemaStream {
  const o = demaOptionsOf('DEMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DEMA open', o.core);
  return demaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link demaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link dema}.
 *
 * @param real - Warm-up history. Source series (typically price)
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link DemaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link dema} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `demaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { demaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = demaOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function demaOpenAndFill(real: ArrayLike<number>, options?: DemaOptions): DemaResult & { stream: DemaStream } {
  const o = demaOptionsOf('DEMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DEMA openAndFill', o.core);
  const capacity = fillCapacity(demaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = demaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function demaStepTape(sp: DemaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  demaStepImpl(sp, inReal);
  sp.left--;
  return sp.cur_outReal;
}

/** @internal */
export function demaPeekTape(sp: DemaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  return sp.peek(inReal);
}

/** @internal */
export function demaTapeDetach(_sp: DemaStream): number {
  return 0;
}
