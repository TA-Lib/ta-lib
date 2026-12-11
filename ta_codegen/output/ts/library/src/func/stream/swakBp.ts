// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, swakBpLookbackPositional, swakBpOptionsOf } from '../shared/swakBp.ts';
import type { SwakBpOptions, SwakBpResult } from '../shared/swakBp.ts';
import type { swakBp } from '../batch/swakBp.ts';

/**** Streaming API *****/

/**
 * A live SWAK_BP stream: one value per closed bar, bit-identical to {@link swakBp}
 * over the same series. Open it with {@link swakBpOpen} or
 * {@link swakBpOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/swak_bp](https://ta-lib.org/functions/swak_bp).
 */
export class SwakBpStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInDelta: number = 0;
  /** @internal */
  c0: number = 0;
  /** @internal */
  a1: number = 0;
  /** @internal */
  a2: number = 0;
  /** @internal */
  x1: number = 0;
  /** @internal */
  x2: number = 0;
  /** @internal */
  y1: number = 0;
  /** @internal */
  y2: number = 0;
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
  static of(core: Core): SwakBpStream {
    return new SwakBpStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link swakBp} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('SWAK_BP advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: The series to filter; Ehlers' default is
   *   the bar midpoint `(H+L)/2`, which the caller passes as `medprice` output.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('SWAK_BP update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SWAK_BP update', 'real');
    }
    swakBpStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: The series to filter; Ehlers' default is
   *   the bar midpoint `(H+L)/2`, which the caller passes as `medprice` output.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SWAK_BP peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let x0 = 0;
    let y = 0;
    let cur_outReal = 0;
    let x2 = sp.x2;
    let y1 = sp.y1;
    let y2 = sp.y2;
    /* a1*y1 stays the outermost term. y1 is the newest output, so the bar
     * rate is the latency of whatever y1 crosses to become y: outermost, that
     * is one fused step. Nested inside, it is three, and every backend's last
     * bit moves with it.
     */
    x0 = inReal;
    y = fma(sp.a1, y1, fma(sp.a2, y2, sp.c0 * (x0 - x2)));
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
  clone(): SwakBpStream {
    const c = new SwakBpStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInDelta = this.optInDelta;
    c.c0 = this.c0;
    c.a1 = this.a1;
    c.a2 = this.a2;
    c.x1 = this.x1;
    c.x2 = this.x2;
    c.y1 = this.y1;
    c.y2 = this.y2;
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function swakBpStepImpl(sp: SwakBpStream, inReal: number): void {
  let x0 = 0;
  let y = 0;
  /* a1*y1 stays the outermost term. y1 is the newest output, so the bar
   * rate is the latency of whatever y1 crosses to become y: outermost, that
   * is one fused step. Nested inside, it is three, and every backend's last
   * bit moves with it.
   */
  x0 = inReal;
  y = fma(sp.a1, sp.y1, fma(sp.a2, sp.y2, sp.c0 * (x0 - sp.x2)));
  sp.x2 = sp.x1;
  sp.x1 = x0;
  sp.y2 = sp.y1;
  sp.y1 = y;
  sp.cur_outReal = y;
}

function swakBpOpenImpl(
  sp: SwakBpStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInDelta: number,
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
  let w = 0;
  let beta = 0;
  let t = 0;
  let abp = 0;
  let c0 = 0;
  let a1 = 0;
  let a2 = 0;
  let x0 = 0;
  let x1 = 0;
  let x2 = 0;
  let y = 0;
  let y1 = 0;
  let y2 = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 5 || optInTimePeriod > 2000) {
    return RetCode.BAD_PARAM;
  }
  if (optInDelta === Core.REAL_DEFAULT) {
    optInDelta = 0.1;
  } else if (!(optInDelta >= 5e-2 && optInDelta <= 5e-1)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = swakBpLookbackPositional(optInTimePeriod, optInDelta, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The band-pass row (Ehlers, "Swiss Army Knife Indicator", Figure 5).
   * The paper's 360/P is a full turn, so 2*pi/P; beta is the cosine of the
   * centre frequency and t is the half-bandwidth angle.
   */
  w = 2.0 * 3.141592653589793 / optInTimePeriod;
  beta = Math.cos(w);
  t = 4.0 * 3.141592653589793 * optInDelta / optInTimePeriod;
  /* abp is written as (1 - sin t)/cos t rather than the paper's
   * gamma - sqrt(gamma^2 - 1) with gamma = 1/cos t. The two are equal for
   * 0 < t < pi/2, which this function's ranges guarantee (t <= 0.4*pi), but
   * the published form cancels as t -> 0 because gamma^2 - 1 goes as t^2.
   * Against a 60-digit reference the published form is already 4.5e-13 off
   * at the period cap; this one is not, and that is what lets the cap be
   * 2000 rather than 1000.
   */
  abp = (1.0 - Math.sin(t)) / Math.cos(t);
  /* The numerator (1, 0, -1) is zero both on a constant and on a Nyquist
   * alternation, so this row answers 0 at DC and at Nyquist, and exactly 1
   * with zero phase at the centre period itself.
   */
  c0 = (1.0 - abp) / 2.0;
  a1 = beta * (1.0 + abp);
  a2 = -abp;
  today = startIdx - lookbackTotal;
  /* Start in the steady state of a constant input equal to the first bar: a
   * band-pass of a constant is 0, so both output slots start there while both
   * input slots hold the bar. The input slots are carried in locals and never
   * re-read from inReal, because outReal may alias it.
   */
  x1 = inReal[today];
  x2 = x1;
  y1 = 0.0;
  y2 = 0.0;
  /* Skip the unstable period: run the recurrence but publish nothing. */
  i = lookbackTotal;
  while (i !== 0) {
    x0 = inReal[today];
    let _fma0: number;
    {
      const _a: number = a2, _b: number = y2, _c: number = c0 * (x0 - x2);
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
      const _a: number = a1, _b: number = y1, _c: number = _fma0;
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
    y2 = y1;
    y1 = y;
    today += 1;
    i -= 1;
  }
  outIdx = 0;
  while (today <= endIdx) {
    /* a1*y1 stays the outermost term. y1 is the newest output, so the bar
     * rate is the latency of whatever y1 crosses to become y: outermost, that
     * is one fused step. Nested inside, it is three, and every backend's last
     * bit moves with it.
     */
    x0 = inReal[today];
    let _fma2: number;
    {
      const _a: number = a2, _b: number = y2, _c: number = c0 * (x0 - x2);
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
      const _a: number = a1, _b: number = y1, _c: number = _fma2;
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
    y2 = y1;
    y1 = y;
    outReal[((outIdx * outStride) | 0)] = y;
    outIdx = outIdx + 1;
    today += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInDelta = optInDelta;
  sp.c0 = c0;
  sp.a1 = a1;
  sp.a2 = a2;
  sp.x1 = x1;
  sp.x2 = x2;
  sp.y1 = y1;
  sp.y2 = y2;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function swakBpOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInDelta: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): SwakBpStream {
  const sp = SwakBpStream.of(core);
  const retCode = swakBpOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInDelta, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SWAK_BP openAndFill', inReal.length, startIdx, swakBpLookbackPositional(optInTimePeriod, optInDelta, core));
  }
  if (retCode === RetCode.BAD_PARAM && swakBpLookbackPositional(optInTimePeriod, optInDelta, core) < 0) {
    throw rejectedParams('SWAK_BP openAndFill', PARAM_RANGES, optInTimePeriod, optInDelta);
  }
  throw streamFailure('SWAK_BP openAndFill', retCode);
}

/** @internal */
export function swakBpOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInDelta: number,
): SwakBpStream {
  const sp = SwakBpStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = swakBpOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInDelta, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SWAK_BP open', inReal.length, startIdx, swakBpLookbackPositional(optInTimePeriod, optInDelta, core));
  }
  if (retCode === RetCode.BAD_PARAM && swakBpLookbackPositional(optInTimePeriod, optInDelta, core) < 0) {
    throw rejectedParams('SWAK_BP open', PARAM_RANGES, optInTimePeriod, optInDelta);
  }
  throw streamFailure('SWAK_BP open', retCode);
}

/** @internal */
export function swakBpOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInDelta: number,
  core: Core = Core.DEFAULT,
): SwakBpStream {
  optInTimePeriod = requireInt32('SWAK_BP open', 'timePeriod', optInTimePeriod);
  optInDelta = requireReal('SWAK_BP open', 'delta', optInDelta);
  requireArgument('SWAK_BP open', 'real', inReal);
  requireHistory('SWAK_BP open', 'real', inReal.length);
  return swakBpOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInDelta);
}

/** @internal */
export function swakBpOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInDelta: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): SwakBpStream {
  optInTimePeriod = requireInt32('SWAK_BP openAndFill', 'timePeriod', optInTimePeriod);
  optInDelta = requireReal('SWAK_BP openAndFill', 'delta', optInDelta);
  requireArgument('SWAK_BP openAndFill', 'real', inReal);
  requireHistory('SWAK_BP openAndFill', 'real', inReal.length);
  const guardLookback = swakBpLookbackPositional(optInTimePeriod, optInDelta, core);
  if (guardLookback < 0) {
    throw rejectedParams('SWAK_BP openAndFill', PARAM_RANGES, optInTimePeriod, optInDelta);
  }
  const guardOutLen = openFillCount('SWAK_BP openAndFill', inReal.length, guardLookback);
  requireOutput('SWAK_BP openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('SWAK_BP openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('SWAK_BP openAndFill', 'outReal', 'real');
  }
  return swakBpOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInDelta, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live SWAK_BP stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link swakBp} there.
 *
 * @param real - Warm-up history. The series to filter; Ehlers' default is the bar
 *   midpoint `(H+L)/2`, which the caller passes as `medprice` output.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SwakBpOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `swakBpLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number or a parameter outside
 *   its range.
 *
 * @example
 * ```ts
 * import { swakBpOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = swakBpOpen(series, { timePeriod: 20, delta: 0.1 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function swakBpOpen(real: ArrayLike<number>, options?: SwakBpOptions): SwakBpStream {
  const o = swakBpOptionsOf('SWAK_BP open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInDelta = orDefault(o.delta, Core.REAL_DEFAULT);
  const core = coreOf('SWAK_BP open', o.core);
  return swakBpOpenPositional(real, optInTimePeriod, optInDelta, core);
}

/**
 * {@link swakBpOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link swakBp}.
 *
 * @param real - Warm-up history. The series to filter; Ehlers' default is the bar
 *   midpoint `(H+L)/2`, which the caller passes as `medprice` output.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link SwakBpOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link swakBp} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `swakBpLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number, a parameter outside its
 *   range or a buffer too short, of the wrong type or starting where another buffer
 *   or a `Float64Array` input starts, or, on a history long enough to open, one
 *   sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { swakBpOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = swakBpOpenAndFill(series, {
 *   timePeriod: 20,
 *   delta: 0.1,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function swakBpOpenAndFill(real: ArrayLike<number>, options?: SwakBpOptions): SwakBpResult & { stream: SwakBpStream } {
  const o = swakBpOptionsOf('SWAK_BP openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInDelta = orDefault(o.delta, Core.REAL_DEFAULT);
  const core = coreOf('SWAK_BP openAndFill', o.core);
  const capacity = fillCapacity(swakBpLookbackPositional(optInTimePeriod, optInDelta, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = swakBpOpenAndFillPositional(real, optInTimePeriod, optInDelta, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
