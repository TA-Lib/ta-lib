// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma, fmaSlow } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, foscLookbackPositional, foscOptionsOf } from '../shared/fosc.ts';
import type { FoscOptions, FoscResult } from '../shared/fosc.ts';
import type { fosc } from '../batch/fosc.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live FOSC stream: one value per closed bar, bit-identical to {@link fosc} over
 * the same series. Open it with {@link foscOpen} or {@link foscOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/fosc](https://ta-lib.org/functions/fosc).
 */
export class FoscStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  lookbackTotal: number = 0;
  /** @internal */
  trailingIdx: number = 0;
  /** @internal */
  SumX: number = 0;
  /** @internal */
  SumXY: number = 0;
  /** @internal */
  SumY: number = 0;
  /** @internal */
  slopeScale: number = 0;
  /** @internal */
  barsSinceReseed: number = 0;
  /** @internal */
  trailingValue: number = 0;
  /** @internal */
  sumAbs: number = 0;
  /** @internal */
  j: number = 0;
  /** @internal */
  today: number = 0;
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
  static of(): FoscStream {
    return new FoscStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link fosc} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('FOSC advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price/value series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +foscUpdateEvent(this, real);
    }
    foscStepImpl(this, real);
    this.left = (left - 1) | 0;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price/value series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('FOSC peek', 'real');
    }
    const sp = this;
    const SumY = sp.SumY;
    const trailingValue = sp.trailingValue;
    const today = sp.today;
    const xMask = sp.xMask;
    const pkSlot0 = today & xMask;
    const optInTimePeriod = sp.optInTimePeriod;
    const weightedTrailing = optInTimePeriod * trailingValue;
    let SumXY = sp.SumXY + SumY - weightedTrailing;
    const term = (today - 1) & xMask;
    const term2 = term !== pkSlot0 ? sp.x_inReal[term] : real;
    let SumY2 = SumY - trailingValue + term2;
    const abs = Math.abs;
    let sumAbs = sp.sumAbs - abs(trailingValue) + abs(term2);
    if (sp.barsSinceReseed - 1 <= 0 || abs(weightedTrailing) > 100.0 * sumAbs) {
      const windowStart = today - sp.lookbackTotal;
      SumY2 = 0;
      SumXY = 0;
      sumAbs = 0;
      let tempValue2 = optInTimePeriod - 1;
      let j = 0;
      for (j = windowStart; j < today; j += 1) {
        const term3 = j & xMask;
        const tempValue1 = term3 !== pkSlot0 ? sp.x_inReal[term3] : real;
        SumY2 += tempValue1;
        SumXY += tempValue2 * tempValue1;
        sumAbs += abs(tempValue1);
        tempValue2 -= 1.0;
      }
    }
    let cur_outReal = 0;
    if (real !== 0.0) {
      cur_outReal = 100.0 * (real - fma(sp.slopeScale, optInTimePeriod * SumXY - sp.SumX * SumY2, SumY2 / optInTimePeriod)) / real;
    }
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
  clone(): FoscStream {
    const c = new FoscStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.lookbackTotal = this.lookbackTotal;
    c.trailingIdx = this.trailingIdx;
    c.SumX = this.SumX;
    c.SumXY = this.SumXY;
    c.SumY = this.SumY;
    c.slopeScale = this.slopeScale;
    c.barsSinceReseed = this.barsSinceReseed;
    c.trailingValue = this.trailingValue;
    c.sumAbs = this.sumAbs;
    c.j = this.j;
    c.today = this.today;
    c.xMask = this.xMask;
    c.x_inReal = this.x_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function foscUpdateEvent(sp: FoscStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('FOSC update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('FOSC update', 'real');
  }
  foscStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function foscStepImpl(sp: FoscStream, inReal: number): void {
  const today = sp.today;
  const x_inReal = sp.x_inReal;
  const xMask = sp.xMask;
  x_inReal[today & xMask] = inReal;
  const trailingValue = sp.trailingValue;
  const weightedTrailing = sp.optInTimePeriod * trailingValue;
  const SumY = sp.SumY;
  sp.SumXY = sp.SumXY + SumY - weightedTrailing;
  const term = today - 1;
  const SumY2 = SumY - trailingValue + x_inReal[term & xMask];
  sp.SumY = SumY2;
  const abs = Math.abs;
  const sumAbs = sp.sumAbs - abs(trailingValue) + abs(x_inReal[term & xMask]);
  sp.sumAbs = sumAbs;
  const barsSinceReseed = sp.barsSinceReseed - 1;
  sp.barsSinceReseed = barsSinceReseed;
  if (barsSinceReseed <= 0 || abs(weightedTrailing) > 100.0 * sumAbs) {
    foscCold0(sp, 0);
  }
  const trailingIdx = sp.trailingIdx;
  const trailingValue2 = sp.x_inReal[trailingIdx & sp.xMask];
  sp.trailingValue = trailingValue2;
  sp.trailingIdx = trailingIdx + 1;
  if (inReal !== 0.0) {
    const SumY3 = sp.SumY;
    const optInTimePeriod = sp.optInTimePeriod;
    sp.cur_outReal = 100.0 * (inReal - fma(sp.slopeScale, optInTimePeriod * sp.SumXY - sp.SumX * SumY3, SumY3 / optInTimePeriod)) / inReal;
  } else {
    sp.cur_outReal = 0.0;
  }
  sp.today = sp.today + 1;
}

function foscCold0(sp: FoscStream, tempValue1: number): void {
  sp.barsSinceReseed = ((32 * sp.optInTimePeriod) | 0);
  let windowStart = sp.today - sp.lookbackTotal;
  sp.SumY = 0;
  sp.SumXY = 0;
  sp.sumAbs = 0;
  let tempValue2 = (sp.optInTimePeriod - 1);
  for (sp.j = windowStart; sp.j < sp.today; sp.j += 1) {
    tempValue1 = sp.x_inReal[sp.j & sp.xMask];
    sp.SumY += tempValue1;
    sp.SumXY += tempValue2 * tempValue1;
    sp.sumAbs += Math.abs(tempValue1);
    tempValue2 -= 1.0;
  }
}

function foscOpenImpl(
  sp: FoscStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let trailingIdx = 0;
  let SumX = 0;
  let SumXY = 0;
  let SumY = 0;
  let SumXSqr = 0;
  let Divisor = 0;
  let slopeScale = 0;
  let fit = 0;
  let closeValue = 0;
  let i = 0;
  let j = 0;
  let windowStart = 0;
  let barsSinceReseed = 0;
  let tempValue1 = 0;
  let tempValue2 = 0;
  let trailingValue = 0;
  let weightedTrailing = 0;
  let sumAbs = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 5;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The forecast compared against the close is the one made one bar EARLIER:
   * FOSC[t] = 100*(inReal[t] - TSF[t-1])/inReal[t]. The regression window
   * ends at t-1, so the lookback is period, not period-1.
   *
   * The window arithmetic below is TA_TSF's verbatim -- priming scan, O(1)
   * recurrence, both re-anchor triggers (#254) and the fused
   * `b + m*(double)optInTimePeriod` -- which is what makes FOSC bit-identical
   * to a TA_TSF call anchored one bar earlier. Reshaping any of it breaks
   * that silently.
   *
   * trailingValue -- the value the NEXT bar's window drops -- is read before
   * the output write because with outReal==inReal (#130) that write lands on
   * exactly that cell whenever startIdx is the clamped minimum. closeValue
   * carries no such constraint: it sits startIdx bars ahead of the cursor.
   */
  lookbackTotal = foscLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outIdx = 0;
  today = startIdx;
  trailingIdx = startIdx - lookbackTotal;
  SumX = optInTimePeriod * (optInTimePeriod - 1) * 0.5;
  SumXSqr = optInTimePeriod * (optInTimePeriod - 1) * (((2 * optInTimePeriod) | 0) - 1) / 6.0;
  Divisor = SumX * SumX - optInTimePeriod * SumXSqr;
  /* The line passes through the window mean at its middle bar; the next bar is (n+1)/2 bars past it. */
  slopeScale = 0.5 * (optInTimePeriod + 1) / Divisor;
  SumXY = 0;
  SumY = 0;
  sumAbs = 0;
  for (i = optInTimePeriod; i-- !== 0; ) {
    tempValue1 = inReal[today - 1 - i];
    SumY += tempValue1;
    SumXY += i * tempValue1;
    sumAbs += Math.abs(tempValue1);
  }
  fit = fma(slopeScale, optInTimePeriod * SumXY - SumX * SumY, SumY / optInTimePeriod);
  barsSinceReseed = ((32 * optInTimePeriod) | 0);
  trailingValue = inReal[trailingIdx];
  trailingIdx += 1;
  closeValue = inReal[today];
  if (closeValue !== 0.0) {
    outReal[((outIdx++ * outStride) | 0)] = 100.0 * (closeValue - fit) / closeValue;
  } else {
    outReal[((outIdx++ * outStride) | 0)] = 0.0;
  }
  today += 1;
  while (today <= endIdx) {
    weightedTrailing = optInTimePeriod * trailingValue;
    SumXY = SumXY + SumY - weightedTrailing;
    SumY = SumY - trailingValue + inReal[today - 1];
    sumAbs = sumAbs - Math.abs(trailingValue) + Math.abs(inReal[today - 1]);
    barsSinceReseed -= 1;
    if (barsSinceReseed <= 0 || Math.abs(weightedTrailing) > 100.0 * sumAbs) {
      barsSinceReseed = ((32 * optInTimePeriod) | 0);
      windowStart = today - lookbackTotal;
      SumY = 0;
      SumXY = 0;
      sumAbs = 0;
      tempValue2 = (optInTimePeriod - 1);
      for (j = windowStart; j < today; j += 1) {
        tempValue1 = inReal[j];
        SumY += tempValue1;
        SumXY += tempValue2 * tempValue1;
        sumAbs += Math.abs(tempValue1);
        tempValue2 -= 1.0;
      }
    }
    {
      const _a: number = slopeScale, _b: number = optInTimePeriod * SumXY - SumX * SumY, _c: number = SumY / optInTimePeriod;
      const _p = _a * _b;
      let _t = 134217729 * _a;
      const _ah = _t - (_t - _a), _al = _a - _ah;
      _t = 134217729 * _b;
      const _bh = _t - (_t - _b), _bl = _b - _bh;
      const _pl = ((_ah * _bh - _p) + _ah * _bl + _al * _bh) + _al * _bl;
      const _th = _c + _p, _z = _th - _c, _tl = (_c - (_th - _z)) + (_p - _z);
      const _v = _tl + _pl, _v2 = _v + _v;
      const _n = _p * _p > 2 ** -1000;
      fit = _n && _pl === 0 ? _th
        : _n && Math.abs((_th + _v2) - _th - _v2) > 0 ? _th + _v
        : _n && _v === 0 || _a === 0 || _b === 0 ? _th : +fmaSlow(_a, _b, _c, _th, _tl, _pl);
    }
    trailingValue = inReal[trailingIdx];
    trailingIdx += 1;
    closeValue = inReal[today];
    if (closeValue !== 0.0) {
      outReal[((outIdx++ * outStride) | 0)] = 100.0 * (closeValue - fit) / closeValue;
    } else {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    }
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const capX = today - trailingIdx + 1;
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
  sp.optInTimePeriod = optInTimePeriod;
  sp.lookbackTotal = lookbackTotal;
  sp.trailingIdx = trailingIdx;
  sp.SumX = SumX;
  sp.SumXY = SumXY;
  sp.SumY = SumY;
  sp.slopeScale = slopeScale;
  sp.barsSinceReseed = barsSinceReseed;
  sp.trailingValue = trailingValue;
  sp.sumAbs = sumAbs;
  sp.j = j;
  sp.today = today;
  sp.xMask = physX - 1;
  sp.x_inReal = capX_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function foscOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): FoscStream {
  const sp = FoscStream.of();
  const retCode = foscOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('FOSC openAndFill', inReal.length, startIdx, foscLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && foscLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('FOSC openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('FOSC openAndFill', retCode);
}

/** @internal */
export function foscOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): FoscStream {
  const sp = FoscStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = foscOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('FOSC open', inReal.length, startIdx, foscLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && foscLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('FOSC open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('FOSC open', retCode);
}

/** @internal */
export function foscOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): FoscStream {
  optInTimePeriod = requireInt32('FOSC open', 'timePeriod', optInTimePeriod);
  requireArgument('FOSC open', 'real', inReal);
  requireHistory('FOSC open', 'real', inReal.length);
  return foscOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function foscOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): FoscStream {
  optInTimePeriod = requireInt32('FOSC openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('FOSC openAndFill', 'real', inReal);
  requireHistory('FOSC openAndFill', 'real', inReal.length);
  const guardLookback = foscLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('FOSC openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('FOSC openAndFill', inReal.length, guardLookback);
  requireOutput('FOSC openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('FOSC openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('FOSC openAndFill', 'outReal', 'real');
  }
  return foscOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live FOSC stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link fosc} there.
 *
 * @param real - Warm-up history. Source price/value series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link FoscOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `foscLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { foscOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = foscOpen(series, { timePeriod: 5 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function foscOpen(real: ArrayLike<number>, options?: FoscOptions): FoscStream {
  const o = foscOptionsOf('FOSC open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('FOSC open', o.core);
  return foscOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link foscOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link fosc}.
 *
 * @param real - Warm-up history. Source price/value series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link FoscOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link fosc} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `foscLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { foscOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = foscOpenAndFill(series, { timePeriod: 5 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function foscOpenAndFill(real: ArrayLike<number>, options?: FoscOptions): FoscResult & { stream: FoscStream } {
  const o = foscOptionsOf('FOSC openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('FOSC openAndFill', o.core);
  const capacity = fillCapacity(foscLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = foscOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
