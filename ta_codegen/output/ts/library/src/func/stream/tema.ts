// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { PARAM_RANGES, temaLookbackPositional, temaOptionsOf } from '../shared/tema.ts';
import type { TemaOptions, TemaResult } from '../shared/tema.ts';
import type { tema } from '../batch/tema.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live TEMA stream: one value per closed bar, bit-identical to {@link tema} over
 * the same series. Open it with {@link temaOpen} or {@link temaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/tema](https://ta-lib.org/functions/tema).
 */
export class TemaStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  prevEMA1: number = 0;
  /** @internal */
  prevEMA2: number = 0;
  /** @internal */
  prevEMA3: number = 0;
  /** @internal */
  emaBeta: number = 0;
  /** @internal */
  weight1: number = 0;
  /** @internal */
  weight2: number = 0;
  /** @internal */
  weight3: number = 0;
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
  static of(): TemaStream {
    return new TemaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link tema} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('TEMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price/data series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +temaUpdateEvent(this, real);
    }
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
    this.prevEMA3Back = this.prevEMA3;
    this.prevEMA3 = prevEMA3New2;
    const cur_outReal = this.weight3 * prevEMA3New2 + (this.weight1 * prevEMA1New2 - this.weight2 * prevEMA2New2);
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
      this.prevEMA3Back = this.prevEMA3;
      this.prevEMA3 = prevEMA3New2;
      answer = this.weight3 * prevEMA3New2 + (this.weight1 * prevEMA1New2 - this.weight2 * prevEMA2New2);
    }
    this.cur_outReal = answer;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price/data series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('TEMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let scaled1 = 0;
    let scaled2 = 0;
    let scaled3 = 0;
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
    let prevEMA3 = 0;
    let prevEMA3Back = sp.prevEMA3Back;
    let prevEMA3Held = sp.prevEMA3Held;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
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
    scaled1 = sp.weight1 * prevEMA1;
    scaled2 = sp.weight2 * prevEMA2;
    scaled3 = sp.weight3 * prevEMA3;
    cur_outReal = scaled3 + (scaled1 - scaled2);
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
  clone(): TemaStream {
    const c = new TemaStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.prevEMA1 = this.prevEMA1;
    c.prevEMA2 = this.prevEMA2;
    c.prevEMA3 = this.prevEMA3;
    c.emaBeta = this.emaBeta;
    c.weight1 = this.weight1;
    c.weight2 = this.weight2;
    c.weight3 = this.weight3;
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

function temaUpdateEvent(sp: TemaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('TEMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('TEMA update', 'real');
  }
  temaStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function temaStepImpl(sp: TemaStream, inReal: number): void {
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
  } else {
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
    sp.prevEMA3Back = sp.prevEMA3;
    sp.prevEMA3 = prevEMA3New2;
    sp.cur_outReal = sp.weight3 * prevEMA3New2 + (sp.weight1 * prevEMA1New2 - sp.weight2 * prevEMA2New2);
  }
}

function temaOpenImpl(
  sp: TemaStream,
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
  let prevEMA3 = 0;
  let tempReal = 0;
  let optInK_1 = 0;
  let emaBeta = 0;
  let weight1 = 0;
  let weight2 = 0;
  let weight3 = 0;
  let scaled1 = 0;
  let scaled2 = 0;
  let scaled3 = 0;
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
  if (optInTimePeriod === 1) {
    let fillLb = temaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.prevEMA1 = 0;
    sp.prevEMA2 = 0;
    sp.prevEMA3 = 0;
    sp.emaBeta = 0;
    sp.weight1 = 0;
    sp.weight2 = 0;
    sp.weight3 = 0;
    sp.prevEMA1Held = 0;
    sp.prevEMA1Back = 0;
    sp.emaBeta2 = 0;
    sp.prevEMA2Held = 0;
    sp.prevEMA2Back = 0;
    sp.prevEMA3Held = 0;
    sp.prevEMA3Back = 0;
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
   * Stocks & Commodities V. 12:1 (11-19):
   *   Smoothing Data With Faster Moving Averages
   * Stocks & Commodities V. 12:2 (72-80):
   *   Smoothing Data With Less Lag
   *
   * Both magazine articles written by Patrick G. Mulloy
   *
   * Essentially, a TEMA of time serie 't' is:
   *   EMA1 = EMA(t,period)
   *   EMA2 = EMA(EMA(t,period),period)
   *   EMA3 = EMA(EMA(EMA(t,period),period))
   *   TEMA = 3*EMA1 - 3*EMA2 + EMA3
   *
   * TEMA offers a moving average with less lags then the
   * traditional EMA.
   *
   * Do not confuse a TEMA with EMA3. Both are called "Triple EMA"
   * in the litterature.
   *
   * DEMA is very similar (and from the same author).
   */
  /* Will change only on success. */
  outNBElement.value = 0;
  outBegIdx.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackEMA = emaLookbackPositional(optInTimePeriod, core);
  lookbackTotal = ((lookbackEMA * 3) | 0);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The three EMA are computed in a single lockstep pass: each new
   * EMA1 value is immediately fed into EMA2, and each new EMA2 value
   * into EMA3. No temporary buffers are needed.
   *
   * The arithmetic order below is the bit-exactness contract
   * (do not reorder or fuse operations):
   *  - EMA recursion: beta*sum + x, a sum 1/k times the EMA: the k's sit in the
   *    combine's weights.
   *  - Each EMA's default seed is the sum of its first 'period'
   *    inputs, accumulated from 0.0 in input order (0.0+x is
   *    not x for x=-0.0), divided by the period.
   *  - The combine is the scaled EMA3, plus the scaled EMA1 less
   *    the scaled EMA2.
   *
   * In-place (inReal == outReal) is supported: outReal[outIdx]
   * is written only after inReal[startIdx+outIdx] was read.
   */
  emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  emaBeta2 = emaBeta * emaBeta;
  optInK_1 = 1.0 - emaBeta;
  weight1 = 3.0 * optInK_1;
  weight2 = weight1 * optInK_1;
  weight3 = optInK_1 * optInK_1 * optInK_1;
  /* The first-bar seed does not move with startIdx: EMA1 starts on
   * inReal[0], each later EMA on the first value of the one feeding it.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevEMA1 = inReal[0] / optInK_1;
    prevEMA1Held = emaBeta * prevEMA1;
    prevEMA1Back = 0.0;
    today = 1;
    while (today <= startIdx - ((lookbackEMA * 2) | 0)) {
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
    while (today <= startIdx - ((lookbackEMA * 2) | 0)) {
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
  while (today <= startIdx - lookbackEMA) {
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
   * period of EMA3, up to the first output bar.
   */
  while (today <= startIdx) {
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
   * write the TEMA into the output.
   */
  scaled1 = weight1 * prevEMA1;
  scaled2 = weight2 * prevEMA2;
  scaled3 = weight3 * prevEMA3;
  outReal[((0 * outStride) | 0)] = scaled3 + (scaled1 - scaled2);
  outIdx = 1;
  while (today <= endIdx) {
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
    scaled1 = weight1 * prevEMA1;
    scaled2 = weight2 * prevEMA2;
    scaled3 = weight3 * prevEMA3;
    outReal[((outIdx++ * outStride) | 0)] = scaled3 + (scaled1 - scaled2);
  }
  /* Succeed. Indicate where the output starts relative to
   * the caller input.
   */
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.optInTimePeriod = optInTimePeriod;
  sp.prevEMA1 = prevEMA1;
  sp.prevEMA2 = prevEMA2;
  sp.prevEMA3 = prevEMA3;
  sp.emaBeta = emaBeta;
  sp.weight1 = weight1;
  sp.weight2 = weight2;
  sp.weight3 = weight3;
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
export function temaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): TemaStream {
  const sp = TemaStream.of();
  const retCode = temaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('TEMA openAndFill', inReal.length, startIdx, temaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && temaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('TEMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('TEMA openAndFill', retCode);
}

/** @internal */
export function temaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): TemaStream {
  const sp = TemaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = temaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('TEMA open', inReal.length, startIdx, temaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && temaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('TEMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('TEMA open', retCode);
}

/** @internal */
export function temaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): TemaStream {
  optInTimePeriod = requireInt32('TEMA open', 'timePeriod', optInTimePeriod);
  requireArgument('TEMA open', 'real', inReal);
  requireHistory('TEMA open', 'real', inReal.length);
  return temaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function temaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): TemaStream {
  optInTimePeriod = requireInt32('TEMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('TEMA openAndFill', 'real', inReal);
  requireHistory('TEMA openAndFill', 'real', inReal.length);
  const guardLookback = temaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('TEMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('TEMA openAndFill', inReal.length, guardLookback);
  requireOutput('TEMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('TEMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('TEMA openAndFill', 'outReal', 'real');
  }
  return temaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live TEMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link tema} there.
 *
 * @param real - Warm-up history. Source price/data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link TemaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `temaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { temaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = temaOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function temaOpen(real: ArrayLike<number>, options?: TemaOptions): TemaStream {
  const o = temaOptionsOf('TEMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('TEMA open', o.core);
  return temaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link temaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link tema}.
 *
 * @param real - Warm-up history. Source price/data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link TemaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link tema} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `temaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { temaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = temaOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function temaOpenAndFill(real: ArrayLike<number>, options?: TemaOptions): TemaResult & { stream: TemaStream } {
  const o = temaOptionsOf('TEMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('TEMA openAndFill', o.core);
  const capacity = fillCapacity(temaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = temaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function temaStepTape(sp: TemaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  temaStepImpl(sp, inReal);
  sp.left--;
  return sp.cur_outReal;
}

/** @internal */
export function temaPeekTape(sp: TemaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  return sp.peek(inReal);
}

/** @internal */
export function temaTapeDetach(_sp: TemaStream): number {
  return 0;
}
