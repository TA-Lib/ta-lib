// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, swakHpLookbackPositional, swakHpOptionsOf } from '../shared/swakHp.ts';
import type { SwakHpOptions, SwakHpResult } from '../shared/swakHp.ts';
import type { swakHp } from '../batch/swakHp.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live SWAK_HP stream: one value per closed bar, bit-identical to {@link swakHp}
 * over the same series. Open it with {@link swakHpOpen} or
 * {@link swakHpOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/swak_hp](https://ta-lib.org/functions/swak_hp).
 */
export class SwakHpStream {
  /** @internal */
  c0: number = 0;
  /** @internal */
  a1: number = 0;
  /** @internal */
  x1: number = 0;
  /** @internal */
  y1: number = 0;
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
  static of(): SwakHpStream {
    return new SwakHpStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link swakHp} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('SWAK_HP advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: The series to detrend; Ehlers' default is
   *   the bar midpoint `(H+L)/2`, which the caller passes as `medprice` output.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +swakHpUpdateEvent(this, real);
    }
    const y = fma(this.a1, this.y1, this.c0 * (real - this.x1));
    this.x1 = real;
    this.y1 = y;
    this.cur_outReal = y;
    this.left = (left - 1) | 0;
    return y;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: The series to detrend; Ehlers' default is
   *   the bar midpoint `(H+L)/2`, which the caller passes as `medprice` output.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SWAK_HP peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let x0 = 0;
    let y = 0;
    let cur_outReal = 0;
    let x1 = sp.x1;
    let y1 = sp.y1;
    /* a1*y1 stays the outermost term. y1 is the newest output, so the bar
     * rate is the latency of whatever y1 crosses to become y: outermost, that
     * is one fused step. Nested inside, it is two, and every backend's last
     * bit moves with it.
     */
    x0 = inReal;
    y = fma(sp.a1, y1, sp.c0 * (x0 - x1));
    cur_outReal = y;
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
  clone(): SwakHpStream {
    const c = new SwakHpStream();
    c.c0 = this.c0;
    c.a1 = this.a1;
    c.x1 = this.x1;
    c.y1 = this.y1;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function swakHpUpdateEvent(sp: SwakHpStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('SWAK_HP update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('SWAK_HP update', 'real');
  }
  swakHpStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function swakHpStepImpl(sp: SwakHpStream, inReal: number): void {
  /* a1*y1 stays the outermost term. y1 is the newest output, so the bar
   * rate is the latency of whatever y1 crosses to become y: outermost, that
   * is one fused step. Nested inside, it is two, and every backend's last
   * bit moves with it.
   */
  let x0 = inReal;
  let y = fma(sp.a1, sp.y1, sp.c0 * (x0 - sp.x1));
  sp.x1 = x0;
  sp.y1 = y;
  sp.cur_outReal = y;
}

function swakHpOpenImpl(
  sp: SwakHpStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let h = 0;
  let sh = 0;
  let ch = 0;
  let a1p = 0;
  let c0 = 0;
  let a1 = 0;
  let x0 = 0;
  let x1 = 0;
  let y = 0;
  let y1 = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 5 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = swakHpLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The one-pole alpha (Ehlers, "Swiss Army Knife Indicator", Figure 5).
   * The paper says this one "is computed exactly the same as it is for the
   * EMA" -- meaning the cutoff-period formula below, not TA_EMA's
   * 2/(n+1). The paper's 360/P is a full turn, so 2*pi/P.
   *
   * The period range starts at 5 because of what this expression does below
   * it, not for taste: at P = 4 it is 0/0, and what the doubles make of that
   * is no filter. At P = 2, cos(w) is -1 and c0 is 0, a dead filter. No
   * contiguous range below 5 avoids both.
   *
   * Keep it in the half angle h = w/2, where it is 2*sin h*(cos h - sin h)
   * over 1 - 2*sin(h)^2. Written in w, cos(w) - 1 cancels more of the
   * numerator's digits the longer the period, and the cutoff drifts with
   * them.
   */
  h = 3.141592653589793 / optInTimePeriod;
  sh = Math.sin(h);
  ch = Math.cos(h);
  a1p = 2.0 * sh * (ch - sh) / (1.0 - 2.0 * sh * sh);
  /* The high-pass row: a (1, -1) numerator, so its DC gain is 0 and the line
   * is centred on zero rather than on price.
   */
  c0 = 1.0 - a1p / 2.0;
  a1 = 1.0 - a1p;
  today = startIdx - lookbackTotal;
  /* Start in the steady state of a constant input equal to the first bar: a
   * DC-gain-0 row answers 0 for a constant, so the output slot starts there
   * while the input slot holds the bar. The input slot is carried in a local
   * and never re-read from inReal, because outReal may alias it.
   */
  x1 = inReal[today];
  y1 = 0.0;
  /* Skip the unstable period: run the recurrence but publish nothing. */
  i = lookbackTotal;
  while (i !== 0) {
    x0 = inReal[today];
    y = fma(a1, y1, c0 * (x0 - x1));
    x1 = x0;
    y1 = y;
    today += 1;
    i -= 1;
  }
  outIdx = 0;
  while (today <= endIdx) {
    /* a1*y1 stays the outermost term. y1 is the newest output, so the bar
     * rate is the latency of whatever y1 crosses to become y: outermost, that
     * is one fused step. Nested inside, it is two, and every backend's last
     * bit moves with it.
     */
    x0 = inReal[today];
    y = fma(a1, y1, c0 * (x0 - x1));
    x1 = x0;
    y1 = y;
    outReal[((outIdx * outStride) | 0)] = y;
    outIdx = outIdx + 1;
    today += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.c0 = c0;
  sp.a1 = a1;
  sp.x1 = x1;
  sp.y1 = y1;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function swakHpOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): SwakHpStream {
  const sp = SwakHpStream.of();
  const retCode = swakHpOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SWAK_HP openAndFill', inReal.length, startIdx, swakHpLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && swakHpLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('SWAK_HP openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('SWAK_HP openAndFill', retCode);
}

/** @internal */
export function swakHpOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): SwakHpStream {
  const sp = SwakHpStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = swakHpOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SWAK_HP open', inReal.length, startIdx, swakHpLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && swakHpLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('SWAK_HP open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('SWAK_HP open', retCode);
}

/** @internal */
export function swakHpOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): SwakHpStream {
  optInTimePeriod = requireInt32('SWAK_HP open', 'timePeriod', optInTimePeriod);
  requireArgument('SWAK_HP open', 'real', inReal);
  requireHistory('SWAK_HP open', 'real', inReal.length);
  return swakHpOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function swakHpOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): SwakHpStream {
  optInTimePeriod = requireInt32('SWAK_HP openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('SWAK_HP openAndFill', 'real', inReal);
  requireHistory('SWAK_HP openAndFill', 'real', inReal.length);
  const guardLookback = swakHpLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SWAK_HP openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('SWAK_HP openAndFill', inReal.length, guardLookback);
  requireOutput('SWAK_HP openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('SWAK_HP openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('SWAK_HP openAndFill', 'outReal', 'real');
  }
  return swakHpOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live SWAK_HP stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link swakHp} there.
 *
 * @param real - Warm-up history. The series to detrend; Ehlers' default is the bar
 *   midpoint `(H+L)/2`, which the caller passes as `medprice` output.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SwakHpOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `swakHpLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { swakHpOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = swakHpOpen(series, { timePeriod: 20 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function swakHpOpen(real: ArrayLike<number>, options?: SwakHpOptions): SwakHpStream {
  const o = swakHpOptionsOf('SWAK_HP open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SWAK_HP open', o.core);
  return swakHpOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link swakHpOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link swakHp}.
 *
 * @param real - Warm-up history. The series to detrend; Ehlers' default is the bar
 *   midpoint `(H+L)/2`, which the caller passes as `medprice` output.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link SwakHpOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link swakHp} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `swakHpLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { swakHpOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = swakHpOpenAndFill(series, {
 *   timePeriod: 20,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function swakHpOpenAndFill(real: ArrayLike<number>, options?: SwakHpOptions): SwakHpResult & { stream: SwakHpStream } {
  const o = swakHpOptionsOf('SWAK_HP openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SWAK_HP openAndFill', o.core);
  const capacity = fillCapacity(swakHpLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = swakHpOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
