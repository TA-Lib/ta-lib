// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { rocrLookbackPositional } from '../shared/rocr.ts';
import { PARAM_RANGES, trixLookbackPositional, trixOptionsOf } from '../shared/trix.ts';
import type { TrixOptions, TrixResult } from '../shared/trix.ts';
import type { trix } from '../batch/trix.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live TRIX stream: one value per closed bar, bit-identical to {@link trix} over
 * the same series. Open it with {@link trixOpen} or {@link trixOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/trix](https://ta-lib.org/functions/trix).
 */
export class TrixStream {
  /** @internal */
  prevEMA1: number = 0;
  /** @internal */
  emaBeta: number = 0;
  /** @internal */
  prevEMA2: number = 0;
  /** @internal */
  prevEMA3: number = 0;
  /** @internal */
  prevEMA1Held: number = 0;
  /** @internal */
  prevEMA1Back: number = 0;
  /** @internal */
  emaBeta2: number = 0;
  /** @internal */
  prevEMA2Held: number = 0;
  /** @internal */
  prevEMA2Back: number = 0;
  /** @internal */
  prevEMA3Held: number = 0;
  /** @internal */
  prevEMA3Back: number = 0;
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
  static of(): TrixStream {
    return new TrixStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link trix} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('TRIX advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +trixUpdateEvent(this, real);
    }
    const tempReal = this.prevEMA3;
    const prevEMA1New = this.prevEMA1Held + real;
    const emaBeta = this.emaBeta;
    this.prevEMA1Held = emaBeta * real;
    const emaBeta2 = this.emaBeta2;
    const prevEMA1New2 = emaBeta2 * this.prevEMA1Back + prevEMA1New;
    this.prevEMA1Back = this.prevEMA1;
    this.prevEMA1 = prevEMA1New2;
    const prevEMA2New = this.prevEMA2Held + prevEMA1New2;
    this.prevEMA2Held = emaBeta * prevEMA1New2;
    const prevEMA2New2 = emaBeta2 * this.prevEMA2Back + prevEMA2New;
    this.prevEMA2Back = this.prevEMA2;
    this.prevEMA2 = prevEMA2New2;
    const prevEMA3New = this.prevEMA3Held + prevEMA2New2;
    this.prevEMA3Held = emaBeta * prevEMA2New2;
    const prevEMA3New2 = emaBeta2 * this.prevEMA3Back + prevEMA3New;
    this.prevEMA3Back = tempReal;
    this.prevEMA3 = prevEMA3New2;
    const answer: number = tempReal !== 0.0 ? (prevEMA3New2 / tempReal - 1.0) * 100.0 : 0.0;
    this.cur_outReal = answer;
    this.left = (left - 1) | 0;
    return answer;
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
      throw nonFiniteBar('TRIX peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let tempReal = 0;
    let prevEMA1New = 0;
    let prevEMA1In = 0;
    let prevEMA2New = 0;
    let prevEMA3New = 0;
    let cur_outReal = 0;
    let prevEMA1 = 0;
    let prevEMA1Back = sp.prevEMA1Back;
    let prevEMA1Held = sp.prevEMA1Held;
    let prevEMA2 = 0;
    let prevEMA2Back = sp.prevEMA2Back;
    let prevEMA2Held = sp.prevEMA2Held;
    let prevEMA3 = sp.prevEMA3;
    let prevEMA3Back = sp.prevEMA3Back;
    let prevEMA3Held = sp.prevEMA3Held;
    tempReal = prevEMA3;
    prevEMA1In = inReal;
    prevEMA1New = prevEMA1Held + prevEMA1In;
    prevEMA1New = sp.emaBeta2 * prevEMA1Back + prevEMA1New;
    prevEMA1 = prevEMA1New;
    prevEMA2New = prevEMA2Held + prevEMA1;
    prevEMA2New = sp.emaBeta2 * prevEMA2Back + prevEMA2New;
    prevEMA2 = prevEMA2New;
    prevEMA3New = prevEMA3Held + prevEMA2;
    prevEMA3New = sp.emaBeta2 * prevEMA3Back + prevEMA3New;
    prevEMA3 = prevEMA3New;
    if (tempReal !== 0.0) {
      cur_outReal = (prevEMA3 / tempReal - 1.0) * 100.0;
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
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): TrixStream {
    const c = new TrixStream();
    c.prevEMA1 = this.prevEMA1;
    c.emaBeta = this.emaBeta;
    c.prevEMA2 = this.prevEMA2;
    c.prevEMA3 = this.prevEMA3;
    c.prevEMA1Held = this.prevEMA1Held;
    c.prevEMA1Back = this.prevEMA1Back;
    c.emaBeta2 = this.emaBeta2;
    c.prevEMA2Held = this.prevEMA2Held;
    c.prevEMA2Back = this.prevEMA2Back;
    c.prevEMA3Held = this.prevEMA3Held;
    c.prevEMA3Back = this.prevEMA3Back;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function trixUpdateEvent(sp: TrixStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('TRIX update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('TRIX update', 'real');
  }
  trixStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function trixStepImpl(sp: TrixStream, inReal: number): void {
  const tempReal = sp.prevEMA3;
  const prevEMA1New = sp.prevEMA1Held + inReal;
  const emaBeta = sp.emaBeta;
  sp.prevEMA1Held = emaBeta * inReal;
  const emaBeta2 = sp.emaBeta2;
  const prevEMA1New2 = emaBeta2 * sp.prevEMA1Back + prevEMA1New;
  sp.prevEMA1Back = sp.prevEMA1;
  sp.prevEMA1 = prevEMA1New2;
  const prevEMA2New = sp.prevEMA2Held + prevEMA1New2;
  sp.prevEMA2Held = emaBeta * prevEMA1New2;
  const prevEMA2New2 = emaBeta2 * sp.prevEMA2Back + prevEMA2New;
  sp.prevEMA2Back = sp.prevEMA2;
  sp.prevEMA2 = prevEMA2New2;
  const prevEMA3New = sp.prevEMA3Held + prevEMA2New2;
  sp.prevEMA3Held = emaBeta * prevEMA2New2;
  const prevEMA3New2 = emaBeta2 * sp.prevEMA3Back + prevEMA3New;
  sp.prevEMA3Back = tempReal;
  sp.prevEMA3 = prevEMA3New2;
  if (tempReal !== 0.0) {
    sp.cur_outReal = (prevEMA3New2 / tempReal - 1.0) * 100.0;
  } else {
    sp.cur_outReal = 0.0;
  }
}

function trixOpenImpl(
  sp: TrixStream,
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
  let emaBeta = 0;
  let prevEMA2 = 0;
  let prevEMA3 = 0;
  let tempReal = 0;
  let optInK_1 = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackEMA = 0;
  let lookbackTotal = 0;
  let prevEMA1New = 0;
  let prevEMA1Held = 0;
  let prevEMA1Back = 0;
  let prevEMA1In = 0;
  let emaBeta2 = 0;
  let prevEMA2New = 0;
  let prevEMA2Held = 0;
  let prevEMA2Back = 0;
  let prevEMA3New = 0;
  let prevEMA3Held = 0;
  let prevEMA3Back = 0;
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
  /* TRIX = 1-day percent rate-of-change of a triple EMA. */
  /* Will change only on success. */
  outNBElement.value = 0;
  outBegIdx.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackEMA = emaLookbackPositional(optInTimePeriod, core);
  lookbackTotal = ((lookbackEMA * 3) | 0) + rocrLookbackPositional(1, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Single lockstep pass: EMA1 feeds EMA2 feeds EMA3, output is the
   * roc() of consecutive EMA3 values. Output element j is the TRIX
   * of bar startIdx+j (fix #98). The arithmetic order below is the
   * bit-exactness contract — do not reorder or fuse operations; the
   * seed sums accumulate from 0.0 in production order (0.0+x is not
   * x for x=-0.0). In-place safe: outReal[outIdx] is written after
   * inReal[startIdx+outIdx] was read.
   */
  emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  emaBeta2 = emaBeta * emaBeta;
  optInK_1 = 1.0 - emaBeta;
  /* The first-bar seed does not move with startIdx: EMA1 starts on
   * inReal[0], each later EMA on the first value of the one feeding it.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevEMA1 = inReal[0] / optInK_1;
    prevEMA1Held = emaBeta * prevEMA1;
    prevEMA1Back = 0.0;
    today = 1;
    while (today <= startIdx - (((lookbackEMA * 2) | 0) + 1)) {
      prevEMA1In = inReal[today++];
      prevEMA1New = prevEMA1Held + prevEMA1In;
      prevEMA1Held = emaBeta * prevEMA1In;
      prevEMA1New = emaBeta2 * prevEMA1Back + prevEMA1New;
      prevEMA1Back = prevEMA1;
      prevEMA1 = prevEMA1New;
    }
    prevEMA2 = prevEMA1 / optInK_1;
    prevEMA2Held = emaBeta * prevEMA2;
    prevEMA2Back = 0.0;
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
    prevEMA1 = tempReal / optInTimePeriod / optInK_1;
    prevEMA1Held = emaBeta * prevEMA1;
    prevEMA1Back = 0.0;
    /* Advance EMA1 alone through its unstable period, up to
     * the bar where EMA2 seeding begins.
     */
    while (today <= startIdx - (((lookbackEMA * 2) | 0) + 1)) {
      prevEMA1In = inReal[today++];
      prevEMA1New = prevEMA1Held + prevEMA1In;
      prevEMA1Held = emaBeta * prevEMA1In;
      prevEMA1New = emaBeta2 * prevEMA1Back + prevEMA1New;
      prevEMA1Back = prevEMA1;
      prevEMA1 = prevEMA1New;
    }
    /* Seed EMA2 with a simple average of the first 'period'
     * EMA1 values, accumulated as EMA1 produces them.
     */
    tempReal = 0.0;
    tempReal += prevEMA1;
    i = optInTimePeriod - 1;
    while (i-- > 0) {
      prevEMA1In = inReal[today++];
      prevEMA1New = prevEMA1Held + prevEMA1In;
      prevEMA1Held = emaBeta * prevEMA1In;
      prevEMA1New = emaBeta2 * prevEMA1Back + prevEMA1New;
      prevEMA1Back = prevEMA1;
      prevEMA1 = prevEMA1New;
      tempReal += prevEMA1;
    }
    prevEMA2 = tempReal / optInTimePeriod / optInK_1;
    prevEMA2Held = emaBeta * prevEMA2;
    prevEMA2Back = 0.0;
  }
  /* Advance EMA1 and EMA2 in lockstep through the unstable
   * period of EMA2, up to the bar where EMA3 seeding begins.
   */
  while (today <= startIdx - (lookbackEMA + 1)) {
    prevEMA1In = inReal[today++];
    prevEMA1New = prevEMA1Held + prevEMA1In;
    prevEMA1Held = emaBeta * prevEMA1In;
    prevEMA1New = emaBeta2 * prevEMA1Back + prevEMA1New;
    prevEMA1Back = prevEMA1;
    prevEMA1 = prevEMA1New;
    prevEMA2New = prevEMA2Held + prevEMA1;
    prevEMA2Held = emaBeta * prevEMA1;
    prevEMA2New = emaBeta2 * prevEMA2Back + prevEMA2New;
    prevEMA2Back = prevEMA2;
    prevEMA2 = prevEMA2New;
  }
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevEMA3 = prevEMA2 / optInK_1;
    prevEMA3Held = emaBeta * prevEMA3;
    prevEMA3Back = 0.0;
  } else {
    /* Seed EMA3 with a simple average of the first 'period'
     * EMA2 values, accumulated as EMA2 produces them.
     */
    tempReal = 0.0;
    tempReal += prevEMA2;
    i = optInTimePeriod - 1;
    while (i-- > 0) {
      prevEMA1In = inReal[today++];
      prevEMA1New = prevEMA1Held + prevEMA1In;
      prevEMA1Held = emaBeta * prevEMA1In;
      prevEMA1New = emaBeta2 * prevEMA1Back + prevEMA1New;
      prevEMA1Back = prevEMA1;
      prevEMA1 = prevEMA1New;
      prevEMA2New = prevEMA2Held + prevEMA1;
      prevEMA2Held = emaBeta * prevEMA1;
      prevEMA2New = emaBeta2 * prevEMA2Back + prevEMA2New;
      prevEMA2Back = prevEMA2;
      prevEMA2 = prevEMA2New;
      tempReal += prevEMA2;
    }
    prevEMA3 = tempReal / optInTimePeriod / optInK_1;
    prevEMA3Held = emaBeta * prevEMA3;
    prevEMA3Back = 0.0;
  }
  /* Advance all three EMA in lockstep through the unstable
   * period of EMA3, up to the bar before the first output.
   */
  while (today <= startIdx - 1) {
    prevEMA1In = inReal[today++];
    prevEMA1New = prevEMA1Held + prevEMA1In;
    prevEMA1Held = emaBeta * prevEMA1In;
    prevEMA1New = emaBeta2 * prevEMA1Back + prevEMA1New;
    prevEMA1Back = prevEMA1;
    prevEMA1 = prevEMA1New;
    prevEMA2New = prevEMA2Held + prevEMA1;
    prevEMA2Held = emaBeta * prevEMA1;
    prevEMA2New = emaBeta2 * prevEMA2Back + prevEMA2New;
    prevEMA2Back = prevEMA2;
    prevEMA2 = prevEMA2New;
    prevEMA3New = prevEMA3Held + prevEMA2;
    prevEMA3Held = emaBeta * prevEMA2;
    prevEMA3New = emaBeta2 * prevEMA3Back + prevEMA3New;
    prevEMA3Back = prevEMA3;
    prevEMA3 = prevEMA3New;
  }
  /* Stable zone: keep advancing the three EMA in lockstep and
   * write the 1-day rate-of-change of EMA3 into the output.
   */
  outIdx = 0;
  while (today <= endIdx) {
    tempReal = prevEMA3;
    prevEMA1In = inReal[today++];
    prevEMA1New = prevEMA1Held + prevEMA1In;
    prevEMA1Held = emaBeta * prevEMA1In;
    prevEMA1New = emaBeta2 * prevEMA1Back + prevEMA1New;
    prevEMA1Back = prevEMA1;
    prevEMA1 = prevEMA1New;
    prevEMA2New = prevEMA2Held + prevEMA1;
    prevEMA2Held = emaBeta * prevEMA1;
    prevEMA2New = emaBeta2 * prevEMA2Back + prevEMA2New;
    prevEMA2Back = prevEMA2;
    prevEMA2 = prevEMA2New;
    prevEMA3New = prevEMA3Held + prevEMA2;
    prevEMA3Held = emaBeta * prevEMA2;
    prevEMA3New = emaBeta2 * prevEMA3Back + prevEMA3New;
    prevEMA3Back = prevEMA3;
    prevEMA3 = prevEMA3New;
    if (tempReal !== 0.0) {
      outReal[((outIdx++ * outStride) | 0)] = (prevEMA3 / tempReal - 1.0) * 100.0;
    } else {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    }
  }
  /* Succeed. Indicate where the output starts relative to
   * the caller input.
   */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.prevEMA1 = prevEMA1;
  sp.emaBeta = emaBeta;
  sp.prevEMA2 = prevEMA2;
  sp.prevEMA3 = prevEMA3;
  sp.prevEMA1Held = prevEMA1Held;
  sp.prevEMA1Back = prevEMA1Back;
  sp.emaBeta2 = emaBeta2;
  sp.prevEMA2Held = prevEMA2Held;
  sp.prevEMA2Back = prevEMA2Back;
  sp.prevEMA3Held = prevEMA3Held;
  sp.prevEMA3Back = prevEMA3Back;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function trixOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): TrixStream {
  const sp = TrixStream.of();
  const retCode = trixOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('TRIX openAndFill', inReal.length, startIdx, trixLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && trixLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('TRIX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('TRIX openAndFill', retCode);
}

/** @internal */
export function trixOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): TrixStream {
  const sp = TrixStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = trixOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('TRIX open', inReal.length, startIdx, trixLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && trixLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('TRIX open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('TRIX open', retCode);
}

/** @internal */
export function trixOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): TrixStream {
  optInTimePeriod = requireInt32('TRIX open', 'timePeriod', optInTimePeriod);
  requireArgument('TRIX open', 'real', inReal);
  requireHistory('TRIX open', 'real', inReal.length);
  return trixOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function trixOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): TrixStream {
  optInTimePeriod = requireInt32('TRIX openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('TRIX openAndFill', 'real', inReal);
  requireHistory('TRIX openAndFill', 'real', inReal.length);
  const guardLookback = trixLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('TRIX openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('TRIX openAndFill', inReal.length, guardLookback);
  requireOutput('TRIX openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('TRIX openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('TRIX openAndFill', 'outReal', 'real');
  }
  return trixOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live TRIX stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link trix} there.
 *
 * @param real - Warm-up history. Source series to smooth.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link TrixOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `trixLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { trixOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = trixOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function trixOpen(real: ArrayLike<number>, options?: TrixOptions): TrixStream {
  const o = trixOptionsOf('TRIX open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('TRIX open', o.core);
  return trixOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link trixOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link trix}.
 *
 * @param real - Warm-up history. Source series to smooth.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link TrixOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link trix} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `trixLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { trixOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = trixOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function trixOpenAndFill(real: ArrayLike<number>, options?: TrixOptions): TrixResult & { stream: TrixStream } {
  const o = trixOptionsOf('TRIX openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('TRIX openAndFill', o.core);
  const capacity = fillCapacity(trixLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = trixOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
