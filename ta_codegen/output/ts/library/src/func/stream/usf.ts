// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, usfLookbackPositional, usfOptionsOf } from '../shared/usf.ts';
import type { UsfOptions, UsfResult } from '../shared/usf.ts';
import type { usf } from '../batch/usf.ts';

/**** Streaming API *****/

/**
 * A live USF stream: one value per closed bar, bit-identical to {@link usf} over
 * the same series. Open it with {@link usfOpen} or {@link usfOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/usf](https://ta-lib.org/functions/usf).
 */
export class UsfStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  hp1: number = 0;
  /** @internal */
  c2: number = 0;
  /** @internal */
  hp2: number = 0;
  /** @internal */
  c3: number = 0;
  /** @internal */
  c1: number = 0;
  /** @internal */
  x1: number = 0;
  /** @internal */
  x2: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  // The first outRangeCount `update` cannot take its fast path at: 0 where a
  // period of 1 leaves the step, else the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): UsfStream {
    return new UsfStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link usf} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('USF advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: The series to smooth; Ehlers uses the
   *   close.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeCount >= this.nextEvent) {
      return +usfUpdateEvent(this, real);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('USF update', 'real');
    }
    usfFastStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: The series to smooth; Ehlers uses the
   *   close.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('USF peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let x0 = 0;
    let hp = 0;
    let cur_outReal = 0;
    let hp1 = sp.hp1;
    let hp2 = sp.hp2;
    let x1 = sp.x1;
    let x2 = sp.x2;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    /* The input minus its high-pass, not the closed form on the output: a
     * flat input comes back exactly. c2*hp1 stays the outermost term: hp1 is
     * the newest value, so that keeps the bar rate at one fused step.
     */
    x0 = inReal;
    hp = fma(sp.c2, hp1, fma(sp.c3, hp2, sp.c1 * (x0 - 2.0 * x1 + x2)));
    cur_outReal = x0 - hp;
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
  clone(): UsfStream {
    const c = new UsfStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.hp1 = this.hp1;
    c.c2 = this.c2;
    c.hp2 = this.hp2;
    c.c3 = this.c3;
    c.c1 = this.c1;
    c.x1 = this.x1;
    c.x2 = this.x2;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function usfUpdateEvent(sp: UsfStream, real: number): number {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('USF update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('USF update', 'real');
  }
  usfStepImpl(sp, real);
  sp.outRangeCount++;
  return sp.cur_outReal;
}

function usfFastStepImpl(sp: UsfStream, inReal: number): void {
  let x0 = 0;
  let hp = 0;
  /* The input minus its high-pass, not the closed form on the output: a
   * flat input comes back exactly. c2*hp1 stays the outermost term: hp1 is
   * the newest value, so that keeps the bar rate at one fused step.
   */
  x0 = inReal;
  hp = fma(sp.c2, sp.hp1, fma(sp.c3, sp.hp2, sp.c1 * (x0 - 2.0 * sp.x1 + sp.x2)));
  sp.x2 = sp.x1;
  sp.x1 = x0;
  sp.hp2 = sp.hp1;
  sp.hp1 = hp;
  sp.cur_outReal = x0 - hp;
}

function usfStepImpl(sp: UsfStream, inReal: number): void {
  let x0 = 0;
  let hp = 0;
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
    return;
  }
  /* The input minus its high-pass, not the closed form on the output: a
   * flat input comes back exactly. c2*hp1 stays the outermost term: hp1 is
   * the newest value, so that keeps the bar rate at one fused step.
   */
  x0 = inReal;
  hp = fma(sp.c2, sp.hp1, fma(sp.c3, sp.hp2, sp.c1 * (x0 - 2.0 * sp.x1 + sp.x2)));
  sp.x2 = sp.x1;
  sp.x1 = x0;
  sp.hp2 = sp.hp1;
  sp.hp1 = hp;
  sp.cur_outReal = x0 - hp;
}

function usfOpenImpl(
  sp: UsfStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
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
  let a1 = 0;
  let s = 0;
  let x0 = 0;
  let hp = 0;
  let hp1 = 0;
  let c2 = 0;
  let hp2 = 0;
  let c3 = 0;
  let c1 = 0;
  let x1 = 0;
  let x2 = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1) {
    let fillLb = usfLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.hp1 = 0;
    sp.c2 = 0;
    sp.hp2 = 0;
    sp.c3 = 0;
    sp.c1 = 0;
    sp.x1 = 0;
    sp.x2 = 0;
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
  /* hp1 and hp2 are declared between constants for the C stream
   * handle: side by side, gcc stores them as one vector, and the next bar's
   * loads wait for it.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = usfLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The poles of SSF, with Ehlers' constants as he prints them: 1.414 and
   * 3.14159 in the radius, a full-precision pi in the angle. Keep the cosine
   * as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where a
   * last-bit libm difference in it moves the filter.
   */
  a1 = Math.exp(-1.414 * 3.14159 / optInTimePeriod);
  s = Math.sin(1.414 * 3.141592653589793 / (2.0 * optInTimePeriod));
  c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
  c3 = -(a1 * a1);
  c1 = (1.0 + c2 - c3) / 4.0;
  /* The output is the price over the first three bars of the history, so the
   * high-pass starts at 0.
   */
  today = startIdx - lookbackTotal;
  x2 = inReal[today + 1];
  x1 = inReal[today + 2];
  hp1 = 0.0;
  hp2 = 0.0;
  today += 3;
  /* Skip the rest of the lookback: run the recurrence, publish nothing. */
  i = lookbackTotal - 3;
  while (i !== 0) {
    x0 = inReal[today];
    let _fma0: number;
    {
      const _a: number = c3, _b: number = hp2, _c: number = c1 * (x0 - 2.0 * x1 + x2);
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
      const _a: number = c2, _b: number = hp1, _c: number = _fma0;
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
    x2 = x1;
    x1 = x0;
    hp2 = hp1;
    hp1 = hp;
    today += 1;
    i -= 1;
  }
  outIdx = 0;
  while (today <= endIdx) {
    /* The input minus its high-pass, not the closed form on the output: a
     * flat input comes back exactly. c2*hp1 stays the outermost term: hp1 is
     * the newest value, so that keeps the bar rate at one fused step.
     */
    x0 = inReal[today];
    let _fma2: number;
    {
      const _a: number = c3, _b: number = hp2, _c: number = c1 * (x0 - 2.0 * x1 + x2);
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
      const _a: number = c2, _b: number = hp1, _c: number = _fma2;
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
    x2 = x1;
    x1 = x0;
    hp2 = hp1;
    hp1 = hp;
    outReal[((outIdx * outStride) | 0)] = x0 - hp;
    outIdx = outIdx + 1;
    today += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.optInTimePeriod = optInTimePeriod;
  sp.hp1 = hp1;
  sp.c2 = c2;
  sp.hp2 = hp2;
  sp.c3 = c3;
  sp.c1 = c1;
  sp.x1 = x1;
  sp.x2 = x2;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function usfOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): UsfStream {
  const sp = UsfStream.of(core);
  const retCode = usfOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('USF openAndFill', inReal.length, startIdx, usfLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && usfLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('USF openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('USF openAndFill', retCode);
}

/** @internal */
export function usfOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): UsfStream {
  const sp = UsfStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = usfOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('USF open', inReal.length, startIdx, usfLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && usfLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('USF open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('USF open', retCode);
}

/** @internal */
export function usfOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): UsfStream {
  optInTimePeriod = requireInt32('USF open', 'timePeriod', optInTimePeriod);
  requireArgument('USF open', 'real', inReal);
  requireHistory('USF open', 'real', inReal.length);
  return usfOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function usfOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): UsfStream {
  optInTimePeriod = requireInt32('USF openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('USF openAndFill', 'real', inReal);
  requireHistory('USF openAndFill', 'real', inReal.length);
  const guardLookback = usfLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('USF openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('USF openAndFill', inReal.length, guardLookback);
  requireOutput('USF openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('USF openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('USF openAndFill', 'outReal', 'real');
  }
  return usfOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live USF stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link usf} there.
 *
 * @param real - Warm-up history. The series to smooth; Ehlers uses the close.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UsfOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `usfLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { usfOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = usfOpen(series, { timePeriod: 20 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function usfOpen(real: ArrayLike<number>, options?: UsfOptions): UsfStream {
  const o = usfOptionsOf('USF open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('USF open', o.core);
  return usfOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link usfOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link usf}.
 *
 * @param real - Warm-up history. The series to smooth; Ehlers uses the close.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link UsfOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link usf} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `usfLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { usfOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = usfOpenAndFill(series, { timePeriod: 20 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function usfOpenAndFill(real: ArrayLike<number>, options?: UsfOptions): UsfResult & { stream: UsfStream } {
  const o = usfOptionsOf('USF openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('USF openAndFill', o.core);
  const capacity = fillCapacity(usfLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = usfOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function usfStepTape(sp: UsfStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  usfStepImpl(sp, inReal);
  sp.outRangeCount++;
  return sp.cur_outReal;
}

/** @internal */
export function usfPeekTape(sp: UsfStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  return sp.peek(inReal);
}

/** @internal */
export function usfTapeDetach(_sp: UsfStream): number {
  return 0;
}
