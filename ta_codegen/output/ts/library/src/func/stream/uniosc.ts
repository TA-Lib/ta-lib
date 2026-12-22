// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, unioscLookbackPositional, unioscOptionsOf } from '../shared/uniosc.ts';
import type { UnioscOptions, UnioscResult } from '../shared/uniosc.ts';
import type { uniosc } from '../batch/uniosc.ts';

/**** Streaming API *****/

/**
 * A live UNIOSC stream: one value per closed bar, bit-identical to {@link uniosc}
 * over the same series. Open it with {@link unioscOpen} or
 * {@link unioscOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/uniosc](https://ta-lib.org/functions/uniosc).
 */
export class UnioscStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  y1: number = 0;
  /** @internal */
  c2: number = 0;
  /** @internal */
  y2: number = 0;
  /** @internal */
  c3: number = 0;
  /** @internal */
  diff1: number = 0;
  /** @internal */
  c1q: number = 0;
  /** @internal */
  peak: number = 0;
  /** @internal */
  x1: number = 0;
  /** @internal */
  x2: number = 0;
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
  static of(core: Core): UnioscStream {
    return new UnioscStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link uniosc} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('UNIOSC advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      throw streamFailure('UNIOSC update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('UNIOSC update', 'real');
    }
    unioscStepImpl(this, real);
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
      throw nonFiniteBar('UNIOSC peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let x0 = 0;
    let diff = 0;
    let y = 0;
    let absY = 0;
    let cur_outReal = 0;
    let diff1 = sp.diff1;
    let peak = sp.peak;
    let x2 = sp.x2;
    let y1 = sp.y1;
    let y2 = sp.y2;
    /* c2*y1 stays the outermost term: y1 is the newest value, so that keeps
     * the bar rate at one fused step.
     */
    x0 = inReal;
    diff = x0 - x2;
    y = fma(sp.c2, y1, fma(sp.c3, y2, sp.c1q * (diff + diff1)));
    peak = 0.991 * peak;
    absY = Math.abs(y);
    if (absY > peak) {
      peak = absY;
    }
    /* The smallest normal double: on a long flat run the peak decays to a
     * subnormal that never reaches 0, and the ratio would freeze there.
     */
    if (peak >= 2.2250738585072014e-308) {
      cur_outReal = y / peak;
    } else {
      cur_outReal = 0.0;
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
  clone(): UnioscStream {
    const c = new UnioscStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.y1 = this.y1;
    c.c2 = this.c2;
    c.y2 = this.y2;
    c.c3 = this.c3;
    c.diff1 = this.diff1;
    c.c1q = this.c1q;
    c.peak = this.peak;
    c.x1 = this.x1;
    c.x2 = this.x2;
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function unioscStepImpl(sp: UnioscStream, inReal: number): void {
  let x0 = 0;
  let diff = 0;
  let y = 0;
  let absY = 0;
  /* c2*y1 stays the outermost term: y1 is the newest value, so that keeps
   * the bar rate at one fused step.
   */
  x0 = inReal;
  diff = x0 - sp.x2;
  y = fma(sp.c2, sp.y1, fma(sp.c3, sp.y2, sp.c1q * (diff + sp.diff1)));
  sp.x2 = sp.x1;
  sp.x1 = x0;
  sp.diff1 = diff;
  sp.y2 = sp.y1;
  sp.y1 = y;
  sp.peak = 0.991 * sp.peak;
  absY = Math.abs(y);
  if (absY > sp.peak) {
    sp.peak = absY;
  }
  /* The smallest normal double: on a long flat run the peak decays to a
   * subnormal that never reaches 0, and the ratio would freeze there.
   */
  if (sp.peak >= 2.2250738585072014e-308) {
    sp.cur_outReal = y / sp.peak;
  } else {
    sp.cur_outReal = 0.0;
  }
}

function unioscOpenImpl(
  sp: UnioscStream,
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
  let diff = 0;
  let y = 0;
  let absY = 0;
  let y1 = 0;
  let c2 = 0;
  let y2 = 0;
  let c3 = 0;
  let diff1 = 0;
  let c1q = 0;
  let peak = 0;
  let x1 = 0;
  let x2 = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 2000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* y1, y2, diff1 and peak are declared between constants for the C stream
   * handle: side by side, gcc stores them as one vector, and the next bar's
   * loads wait for it.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = unioscLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The SuperSmoother of SSF, with Ehlers' constants as he prints them: 1.414
   * and 3.14159 in the radius, a full-precision pi in the angle. Keep the
   * cosine as 1 - 2*sin(w/2)^2: cos(w) is close to 1 at a long period, where
   * a last-bit libm difference in it moves the filter.
   */
  a1 = Math.exp(-1.414 * 3.14159 / optInTimePeriod);
  s = Math.sin(1.414 * 3.141592653589793 / (2.0 * optInTimePeriod));
  c2 = 2.0 * a1 * (1.0 - 2.0 * s * s);
  c3 = -(a1 * a1);
  /* A quarter of c1: half for the average of two bars, half for Ehlers'
   * (x[0] - x[2])/2, so diff below is the plain difference. Both are exact.
   */
  c1q = 0.25 * (1.0 - c2 - c3);
  /* Zero state, the steady state of a flat price. */
  today = startIdx - lookbackTotal;
  x2 = inReal[today + 1];
  x1 = inReal[today + 2];
  diff1 = x1 - inReal[today];
  y1 = 0.0;
  y2 = 0.0;
  peak = 0.0;
  today += 3;
  /* Skip the rest of the lookback: run the recurrence, publish nothing. */
  i = lookbackTotal - 3;
  while (i !== 0) {
    x0 = inReal[today];
    diff = x0 - x2;
    let _fma0: number;
    {
      const _a: number = c3, _b: number = y2, _c: number = c1q * (diff + diff1);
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
      const _a: number = c2, _b: number = y1, _c: number = _fma0;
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
    diff1 = diff;
    y2 = y1;
    y1 = y;
    peak = 0.991 * peak;
    absY = Math.abs(y);
    if (absY > peak) {
      peak = absY;
    }
    today += 1;
    i -= 1;
  }
  outIdx = 0;
  while (today <= endIdx) {
    /* c2*y1 stays the outermost term: y1 is the newest value, so that keeps
     * the bar rate at one fused step.
     */
    x0 = inReal[today];
    diff = x0 - x2;
    let _fma2: number;
    {
      const _a: number = c3, _b: number = y2, _c: number = c1q * (diff + diff1);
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
      const _a: number = c2, _b: number = y1, _c: number = _fma2;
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
    diff1 = diff;
    y2 = y1;
    y1 = y;
    peak = 0.991 * peak;
    absY = Math.abs(y);
    if (absY > peak) {
      peak = absY;
    }
    /* The smallest normal double: on a long flat run the peak decays to a
     * subnormal that never reaches 0, and the ratio would freeze there.
     */
    if (peak >= 2.2250738585072014e-308) {
      outReal[((outIdx * outStride) | 0)] = y / peak;
    } else {
      outReal[((outIdx * outStride) | 0)] = 0.0;
    }
    outIdx = outIdx + 1;
    today += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.optInTimePeriod = optInTimePeriod;
  sp.y1 = y1;
  sp.c2 = c2;
  sp.y2 = y2;
  sp.c3 = c3;
  sp.diff1 = diff1;
  sp.c1q = c1q;
  sp.peak = peak;
  sp.x1 = x1;
  sp.x2 = x2;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function unioscOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): UnioscStream {
  const sp = UnioscStream.of(core);
  const retCode = unioscOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('UNIOSC openAndFill', inReal.length, startIdx, unioscLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && unioscLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('UNIOSC openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('UNIOSC openAndFill', retCode);
}

/** @internal */
export function unioscOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): UnioscStream {
  const sp = UnioscStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = unioscOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('UNIOSC open', inReal.length, startIdx, unioscLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && unioscLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('UNIOSC open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('UNIOSC open', retCode);
}

/** @internal */
export function unioscOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): UnioscStream {
  optInTimePeriod = requireInt32('UNIOSC open', 'timePeriod', optInTimePeriod);
  requireArgument('UNIOSC open', 'real', inReal);
  requireHistory('UNIOSC open', 'real', inReal.length);
  return unioscOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function unioscOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): UnioscStream {
  optInTimePeriod = requireInt32('UNIOSC openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('UNIOSC openAndFill', 'real', inReal);
  requireHistory('UNIOSC openAndFill', 'real', inReal.length);
  const guardLookback = unioscLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('UNIOSC openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('UNIOSC openAndFill', inReal.length, guardLookback);
  requireOutput('UNIOSC openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('UNIOSC openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('UNIOSC openAndFill', 'outReal', 'real');
  }
  return unioscOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live UNIOSC stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link uniosc} there.
 *
 * @param real - Warm-up history. The series to measure; Ehlers uses the close.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UnioscOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `unioscLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { unioscOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = unioscOpen(series, { timePeriod: 20 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function unioscOpen(real: ArrayLike<number>, options?: UnioscOptions): UnioscStream {
  const o = unioscOptionsOf('UNIOSC open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('UNIOSC open', o.core);
  return unioscOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link unioscOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link uniosc}.
 *
 * @param real - Warm-up history. The series to measure; Ehlers uses the close.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link UnioscOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link uniosc} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `unioscLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { unioscOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = unioscOpenAndFill(series, {
 *   timePeriod: 20,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function unioscOpenAndFill(real: ArrayLike<number>, options?: UnioscOptions): UnioscResult & { stream: UnioscStream } {
  const o = unioscOptionsOf('UNIOSC openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('UNIOSC openAndFill', o.core);
  const capacity = fillCapacity(unioscLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = unioscOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
