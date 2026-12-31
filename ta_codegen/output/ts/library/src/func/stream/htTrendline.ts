// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { htTrendlineLookbackPositional, htTrendlineOptionsOf } from '../shared/htTrendline.ts';
import type { HtTrendlineOptions, HtTrendlineResult } from '../shared/htTrendline.ts';
import type { htTrendline } from '../batch/htTrendline.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live HT_TRENDLINE stream: one value per closed bar, bit-identical to
 * {@link htTrendline} over the same series. Open it with {@link htTrendlineOpen}
 * or {@link htTrendlineOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ht_trendline](https://ta-lib.org/functions/ht_trendline).
 */
export class HtTrendlineStream {
  /** @internal */
  period: number = 0;
  /** @internal */
  periodWMASum: number = 0;
  /** @internal */
  periodWMASub: number = 0;
  /** @internal */
  trailingWMAValue: number = 0;
  /** @internal */
  iTrend1: number = 0;
  /** @internal */
  iTrend2: number = 0;
  /** @internal */
  iTrend3: number = 0;
  /** @internal */
  a: number = 0;
  /** @internal */
  b: number = 0;
  /** @internal */
  hilbertIdx: number = 0;
  /** @internal */
  detrender_Odd: Float64Array = new Float64Array(3);
  /** @internal */
  detrender_Even: Float64Array = new Float64Array(3);
  /** @internal */
  prev_detrender_Odd: number = 0;
  /** @internal */
  prev_detrender_Even: number = 0;
  /** @internal */
  prev_detrender_input_Odd: number = 0;
  /** @internal */
  prev_detrender_input_Even: number = 0;
  /** @internal */
  Q1_Odd: Float64Array = new Float64Array(3);
  /** @internal */
  Q1_Even: Float64Array = new Float64Array(3);
  /** @internal */
  prev_Q1_Odd: number = 0;
  /** @internal */
  prev_Q1_Even: number = 0;
  /** @internal */
  prev_Q1_input_Odd: number = 0;
  /** @internal */
  prev_Q1_input_Even: number = 0;
  /** @internal */
  jI_Odd: Float64Array = new Float64Array(3);
  /** @internal */
  jI_Even: Float64Array = new Float64Array(3);
  /** @internal */
  prev_jI_Odd: number = 0;
  /** @internal */
  prev_jI_Even: number = 0;
  /** @internal */
  prev_jI_input_Odd: number = 0;
  /** @internal */
  prev_jI_input_Even: number = 0;
  /** @internal */
  jQ_Odd: Float64Array = new Float64Array(3);
  /** @internal */
  jQ_Even: Float64Array = new Float64Array(3);
  /** @internal */
  prev_jQ_Odd: number = 0;
  /** @internal */
  prev_jQ_Even: number = 0;
  /** @internal */
  prev_jQ_input_Odd: number = 0;
  /** @internal */
  prev_jQ_input_Even: number = 0;
  /** @internal */
  prevQ2: number = 0;
  /** @internal */
  prevI2: number = 0;
  /** @internal */
  Re: number = 0;
  /** @internal */
  Im: number = 0;
  /** @internal */
  I1ForOddPrev2: number = 0;
  /** @internal */
  I1ForOddPrev3: number = 0;
  /** @internal */
  I1ForEvenPrev2: number = 0;
  /** @internal */
  I1ForEvenPrev3: number = 0;
  /** @internal */
  rad2Deg: number = 0;
  /** @internal */
  smoothPeriod: number = 0;
  /** @internal */
  streamParity: number = 0;
  /** @internal */
  ringPos_trailingWMAIdx: number = 0;
  /** @internal */
  ringCap_trailingWMAIdx: number = 0;
  /** @internal */
  ring_trailingWMAIdx_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inReal: Float64Array = new Float64Array(1);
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
  static of(): HtTrendlineStream {
    return new HtTrendlineStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link htTrendline} reports them over the same bars. Each accepted `update` and
   * each `advance` adds one to `count`.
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
      throw streamFailure('HT_TRENDLINE advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +htTrendlineUpdateEvent(this, real);
    }
    htTrendlineStepImpl(this, real);
    this.left = (left - 1) | 0;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('HT_TRENDLINE peek', 'real');
    }
    const sp = this;
    const I1ForEvenPrev3 = sp.I1ForEvenPrev3;
    const I1ForOddPrev3 = sp.I1ForOddPrev3;
    const hilbertIdx = sp.hilbertIdx;
    let period = sp.period;
    const prevI2 = sp.prevI2;
    const prevQ2 = sp.prevQ2;
    let prev_Q1_Even = sp.prev_Q1_Even;
    let prev_Q1_Odd = sp.prev_Q1_Odd;
    let prev_detrender_Even = sp.prev_detrender_Even;
    let prev_detrender_Odd = sp.prev_detrender_Odd;
    let prev_jI_Even = sp.prev_jI_Even;
    let prev_jI_Odd = sp.prev_jI_Odd;
    let prev_jQ_Even = sp.prev_jQ_Even;
    let prev_jQ_Odd = sp.prev_jQ_Odd;
    const pkSlot0 = sp.winPos_i + sp.winCap_i;
    const adjustedPrevPeriod = 0.075 * period + 0.54;
    const smoothedValue = (sp.periodWMASum + real * 4.0) * 0.1;
    let Q2 = 0;
    let I2 = 0;
    if (sp.streamParity === 0) {
      const a = sp.a;
      let hilbertTempReal = a * smoothedValue;
      let detrender = -sp.detrender_Even[hilbertIdx];
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Even;
      const b = sp.b;
      prev_detrender_Even = b * sp.prev_detrender_input_Even;
      detrender += prev_detrender_Even;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a * detrender;
      let Q1 = -sp.Q1_Even[hilbertIdx];
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Even;
      prev_Q1_Even = b * sp.prev_Q1_input_Even;
      Q1 += prev_Q1_Even;
      Q1 *= adjustedPrevPeriod;
      hilbertTempReal = a * I1ForEvenPrev3;
      let jI = -sp.jI_Even[hilbertIdx];
      jI += hilbertTempReal;
      jI -= prev_jI_Even;
      prev_jI_Even = b * sp.prev_jI_input_Even;
      jI += prev_jI_Even;
      jI *= adjustedPrevPeriod;
      hilbertTempReal = a * Q1;
      let jQ = -sp.jQ_Even[hilbertIdx];
      jQ += hilbertTempReal;
      jQ -= prev_jQ_Even;
      prev_jQ_Even = b * sp.prev_jQ_input_Even;
      jQ += prev_jQ_Even;
      jQ *= adjustedPrevPeriod;
      Q2 = 0.2 * (Q1 + jI) + 0.8 * prevQ2;
      I2 = 0.2 * (I1ForEvenPrev3 - jQ) + 0.8 * prevI2;
    } else {
      const a2 = sp.a;
      let hilbertTempReal = a2 * smoothedValue;
      let detrender = -sp.detrender_Odd[hilbertIdx];
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Odd;
      const b2 = sp.b;
      prev_detrender_Odd = b2 * sp.prev_detrender_input_Odd;
      detrender += prev_detrender_Odd;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a2 * detrender;
      let Q1 = -sp.Q1_Odd[hilbertIdx];
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Odd;
      prev_Q1_Odd = b2 * sp.prev_Q1_input_Odd;
      Q1 += prev_Q1_Odd;
      Q1 *= adjustedPrevPeriod;
      hilbertTempReal = a2 * I1ForOddPrev3;
      let jI = -sp.jI_Odd[hilbertIdx];
      jI += hilbertTempReal;
      jI -= prev_jI_Odd;
      prev_jI_Odd = b2 * sp.prev_jI_input_Odd;
      jI += prev_jI_Odd;
      jI *= adjustedPrevPeriod;
      hilbertTempReal = a2 * Q1;
      let jQ = -sp.jQ_Odd[hilbertIdx];
      jQ += hilbertTempReal;
      jQ -= prev_jQ_Odd;
      prev_jQ_Odd = b2 * sp.prev_jQ_input_Odd;
      jQ += prev_jQ_Odd;
      jQ *= adjustedPrevPeriod;
      Q2 = 0.2 * (Q1 + jI) + 0.8 * prevQ2;
      I2 = 0.2 * (I1ForOddPrev3 - jQ) + 0.8 * prevI2;
    }
    const Re = 0.2 * (I2 * prevI2 + Q2 * prevQ2) + 0.8 * sp.Re;
    const Im = 0.2 * (I2 * prevQ2 - Q2 * prevI2) + 0.8 * sp.Im;
    const tempReal = period;
    if (Im !== 0.0 && Re !== 0.0) {
      period = 360.0 / (Math.atan(Im / Re) * sp.rad2Deg);
    }
    const tempReal2 = 1.5 * tempReal;
    if (period > tempReal2) {
      period = tempReal2;
    }
    const tempReal2_2 = 0.67 * tempReal;
    if (period < tempReal2_2) {
      period = tempReal2_2;
    }
    if (period < 6) {
      period = 6;
    } else if (period > 50) {
      period = 50;
    }
    const DCPeriod = 0.33 * (0.2 * period + 0.8 * tempReal) + 0.67 * sp.smoothPeriod + 0.5;
    let DCPeriodInt = 0;
    if (DCPeriod >= 0.0) {
      DCPeriodInt = DCPeriod | 0;
    }
    let tempReal3 = 0.0;
    let i = 0;
    for (i = 0; i < 50 && i < DCPeriodInt; i += 1) {
      const term = pkSlot0 - i;
      tempReal3 += term !== pkSlot0 ? sp.win_i_inReal[term] : real;
    }
    if (DCPeriodInt > 0) {
      tempReal3 = tempReal3 / DCPeriodInt;
    }
    return (4.0 * tempReal3 + 3.0 * sp.iTrend1 + 2.0 * sp.iTrend2 + sp.iTrend3) / 10.0;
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
  clone(): HtTrendlineStream {
    const c = new HtTrendlineStream();
    c.period = this.period;
    c.periodWMASum = this.periodWMASum;
    c.periodWMASub = this.periodWMASub;
    c.trailingWMAValue = this.trailingWMAValue;
    c.iTrend1 = this.iTrend1;
    c.iTrend2 = this.iTrend2;
    c.iTrend3 = this.iTrend3;
    c.a = this.a;
    c.b = this.b;
    c.hilbertIdx = this.hilbertIdx;
    c.detrender_Odd = this.detrender_Odd.slice();
    c.detrender_Even = this.detrender_Even.slice();
    c.prev_detrender_Odd = this.prev_detrender_Odd;
    c.prev_detrender_Even = this.prev_detrender_Even;
    c.prev_detrender_input_Odd = this.prev_detrender_input_Odd;
    c.prev_detrender_input_Even = this.prev_detrender_input_Even;
    c.Q1_Odd = this.Q1_Odd.slice();
    c.Q1_Even = this.Q1_Even.slice();
    c.prev_Q1_Odd = this.prev_Q1_Odd;
    c.prev_Q1_Even = this.prev_Q1_Even;
    c.prev_Q1_input_Odd = this.prev_Q1_input_Odd;
    c.prev_Q1_input_Even = this.prev_Q1_input_Even;
    c.jI_Odd = this.jI_Odd.slice();
    c.jI_Even = this.jI_Even.slice();
    c.prev_jI_Odd = this.prev_jI_Odd;
    c.prev_jI_Even = this.prev_jI_Even;
    c.prev_jI_input_Odd = this.prev_jI_input_Odd;
    c.prev_jI_input_Even = this.prev_jI_input_Even;
    c.jQ_Odd = this.jQ_Odd.slice();
    c.jQ_Even = this.jQ_Even.slice();
    c.prev_jQ_Odd = this.prev_jQ_Odd;
    c.prev_jQ_Even = this.prev_jQ_Even;
    c.prev_jQ_input_Odd = this.prev_jQ_input_Odd;
    c.prev_jQ_input_Even = this.prev_jQ_input_Even;
    c.prevQ2 = this.prevQ2;
    c.prevI2 = this.prevI2;
    c.Re = this.Re;
    c.Im = this.Im;
    c.I1ForOddPrev2 = this.I1ForOddPrev2;
    c.I1ForOddPrev3 = this.I1ForOddPrev3;
    c.I1ForEvenPrev2 = this.I1ForEvenPrev2;
    c.I1ForEvenPrev3 = this.I1ForEvenPrev3;
    c.rad2Deg = this.rad2Deg;
    c.smoothPeriod = this.smoothPeriod;
    c.streamParity = this.streamParity;
    c.ringPos_trailingWMAIdx = this.ringPos_trailingWMAIdx;
    c.ringCap_trailingWMAIdx = this.ringCap_trailingWMAIdx;
    c.ring_trailingWMAIdx_inReal = this.ring_trailingWMAIdx_inReal.slice();
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inReal = this.win_i_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function htTrendlineUpdateEvent(sp: HtTrendlineStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('HT_TRENDLINE update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('HT_TRENDLINE update', 'real');
  }
  htTrendlineStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function htTrendlineStepImpl(sp: HtTrendlineStream, inReal: number): void {
  const winPos_i = sp.winPos_i;
  const win_i_inReal = sp.win_i_inReal;
  const term = winPos_i + sp.winCap_i;
  win_i_inReal[term] = inReal;
  const adjustedPrevPeriod = 0.075 * sp.period + 0.54;
  const periodWMASub_ = sp.periodWMASub + inReal - sp.trailingWMAValue;
  sp.periodWMASub = periodWMASub_;
  const periodWMASum = sp.periodWMASum + inReal * 4.0;
  const ring_trailingWMAIdx_inReal = sp.ring_trailingWMAIdx_inReal;
  const trailingWMAValue = ring_trailingWMAIdx_inReal[sp.ringPos_trailingWMAIdx];
  sp.trailingWMAValue = trailingWMAValue;
  const smoothedValue = periodWMASum * 0.1;
  sp.periodWMASum = periodWMASum - periodWMASub_;
  const streamParity = sp.streamParity;
  let Q2 = 0;
  let I2 = 0;
  if (streamParity === 0) {
    const a = sp.a;
    let hilbertTempReal = a * smoothedValue;
    const hilbertIdx = sp.hilbertIdx;
    const detrender_Even = sp.detrender_Even;
    let detrender = -detrender_Even[hilbertIdx];
    detrender_Even[hilbertIdx] = hilbertTempReal;
    detrender += hilbertTempReal;
    detrender -= sp.prev_detrender_Even;
    const b = sp.b;
    const prev_detrender_Even = b * sp.prev_detrender_input_Even;
    sp.prev_detrender_Even = prev_detrender_Even;
    detrender += prev_detrender_Even;
    sp.prev_detrender_input_Even = smoothedValue;
    detrender *= adjustedPrevPeriod;
    hilbertTempReal = a * detrender;
    const Q1_Even = sp.Q1_Even;
    let Q1 = -Q1_Even[hilbertIdx];
    Q1_Even[hilbertIdx] = hilbertTempReal;
    Q1 += hilbertTempReal;
    Q1 -= sp.prev_Q1_Even;
    const prev_Q1_Even = b * sp.prev_Q1_input_Even;
    sp.prev_Q1_Even = prev_Q1_Even;
    Q1 += prev_Q1_Even;
    sp.prev_Q1_input_Even = detrender;
    Q1 *= adjustedPrevPeriod;
    const I1ForEvenPrev3 = sp.I1ForEvenPrev3;
    hilbertTempReal = a * I1ForEvenPrev3;
    const jI_Even = sp.jI_Even;
    let jI = -jI_Even[hilbertIdx];
    jI_Even[hilbertIdx] = hilbertTempReal;
    jI += hilbertTempReal;
    jI -= sp.prev_jI_Even;
    const prev_jI_Even = b * sp.prev_jI_input_Even;
    sp.prev_jI_Even = prev_jI_Even;
    jI += prev_jI_Even;
    sp.prev_jI_input_Even = I1ForEvenPrev3;
    jI *= adjustedPrevPeriod;
    hilbertTempReal = a * Q1;
    const jQ_Even = sp.jQ_Even;
    let jQ = -jQ_Even[hilbertIdx];
    jQ_Even[hilbertIdx] = hilbertTempReal;
    jQ += hilbertTempReal;
    jQ -= sp.prev_jQ_Even;
    const prev_jQ_Even = b * sp.prev_jQ_input_Even;
    sp.prev_jQ_Even = prev_jQ_Even;
    jQ += prev_jQ_Even;
    sp.prev_jQ_input_Even = Q1;
    jQ *= adjustedPrevPeriod;
    if (++sp.hilbertIdx === 3) {
      sp.hilbertIdx = 0;
    }
    Q2 = 0.2 * (Q1 + jI) + 0.8 * sp.prevQ2;
    I2 = 0.2 * (I1ForEvenPrev3 - jQ) + 0.8 * sp.prevI2;
    sp.I1ForOddPrev3 = sp.I1ForOddPrev2;
    sp.I1ForOddPrev2 = detrender;
  } else {
    const a2 = sp.a;
    let hilbertTempReal = a2 * smoothedValue;
    const hilbertIdx2 = sp.hilbertIdx;
    const detrender_Odd = sp.detrender_Odd;
    let detrender = -detrender_Odd[hilbertIdx2];
    detrender_Odd[hilbertIdx2] = hilbertTempReal;
    detrender += hilbertTempReal;
    detrender -= sp.prev_detrender_Odd;
    const b2 = sp.b;
    const prev_detrender_Odd = b2 * sp.prev_detrender_input_Odd;
    sp.prev_detrender_Odd = prev_detrender_Odd;
    detrender += prev_detrender_Odd;
    sp.prev_detrender_input_Odd = smoothedValue;
    detrender *= adjustedPrevPeriod;
    hilbertTempReal = a2 * detrender;
    const Q1_Odd = sp.Q1_Odd;
    let Q1 = -Q1_Odd[hilbertIdx2];
    Q1_Odd[hilbertIdx2] = hilbertTempReal;
    Q1 += hilbertTempReal;
    Q1 -= sp.prev_Q1_Odd;
    const prev_Q1_Odd = b2 * sp.prev_Q1_input_Odd;
    sp.prev_Q1_Odd = prev_Q1_Odd;
    Q1 += prev_Q1_Odd;
    sp.prev_Q1_input_Odd = detrender;
    Q1 *= adjustedPrevPeriod;
    const I1ForOddPrev3 = sp.I1ForOddPrev3;
    hilbertTempReal = a2 * I1ForOddPrev3;
    const jI_Odd = sp.jI_Odd;
    let jI = -jI_Odd[hilbertIdx2];
    jI_Odd[hilbertIdx2] = hilbertTempReal;
    jI += hilbertTempReal;
    jI -= sp.prev_jI_Odd;
    const prev_jI_Odd = b2 * sp.prev_jI_input_Odd;
    sp.prev_jI_Odd = prev_jI_Odd;
    jI += prev_jI_Odd;
    sp.prev_jI_input_Odd = I1ForOddPrev3;
    jI *= adjustedPrevPeriod;
    hilbertTempReal = a2 * Q1;
    const jQ_Odd = sp.jQ_Odd;
    let jQ = -jQ_Odd[hilbertIdx2];
    jQ_Odd[hilbertIdx2] = hilbertTempReal;
    jQ += hilbertTempReal;
    jQ -= sp.prev_jQ_Odd;
    const prev_jQ_Odd = b2 * sp.prev_jQ_input_Odd;
    sp.prev_jQ_Odd = prev_jQ_Odd;
    jQ += prev_jQ_Odd;
    sp.prev_jQ_input_Odd = Q1;
    jQ *= adjustedPrevPeriod;
    Q2 = 0.2 * (Q1 + jI) + 0.8 * sp.prevQ2;
    I2 = 0.2 * (I1ForOddPrev3 - jQ) + 0.8 * sp.prevI2;
    sp.I1ForEvenPrev3 = sp.I1ForEvenPrev2;
    sp.I1ForEvenPrev2 = detrender;
  }
  const Re = 0.2 * (I2 * sp.prevI2 + Q2 * sp.prevQ2) + 0.8 * sp.Re;
  sp.Re = Re;
  const Im = 0.2 * (I2 * sp.prevQ2 - Q2 * sp.prevI2) + 0.8 * sp.Im;
  sp.Im = Im;
  sp.prevQ2 = Q2;
  sp.prevI2 = I2;
  const tempReal = sp.period;
  if (Im !== 0.0 && Re !== 0.0) {
    sp.period = 360.0 / (Math.atan(Im / Re) * sp.rad2Deg);
  }
  const tempReal2 = 1.5 * tempReal;
  if (sp.period > tempReal2) {
    sp.period = tempReal2;
  }
  const tempReal2_2 = 0.67 * tempReal;
  if (sp.period < tempReal2_2) {
    sp.period = tempReal2_2;
  }
  if (sp.period < 6) {
    sp.period = 6;
  } else if (sp.period > 50) {
    sp.period = 50;
  }
  const period_ = 0.2 * sp.period + 0.8 * tempReal;
  sp.period = period_;
  const smoothPeriod = 0.33 * period_ + 0.67 * sp.smoothPeriod;
  sp.smoothPeriod = smoothPeriod;
  const DCPeriod = smoothPeriod + 0.5;
  let DCPeriodInt = 0;
  if (DCPeriod >= 0.0) {
    DCPeriodInt = DCPeriod | 0;
  }
  let tempReal3 = 0.0;
  let i = 0;
  for (i = 0; i < 50 && i < DCPeriodInt; i += 1) {
    tempReal3 += win_i_inReal[term - i];
  }
  if (DCPeriodInt > 0) {
    tempReal3 = tempReal3 / DCPeriodInt;
  }
  const tempReal2_3 = (4.0 * tempReal3 + 3.0 * sp.iTrend1 + 2.0 * sp.iTrend2 + sp.iTrend3) / 10.0;
  sp.iTrend3 = sp.iTrend2;
  sp.iTrend2 = sp.iTrend1;
  sp.iTrend1 = tempReal3;
  sp.cur_outReal = tempReal2_3;
  const ringPosL_trailingWMAIdx = sp.ringPos_trailingWMAIdx;
  ring_trailingWMAIdx_inReal[ringPosL_trailingWMAIdx] = inReal;
  const ringPosL_trailingWMAIdx2 = ringPosL_trailingWMAIdx + 1;
  sp.ringPos_trailingWMAIdx = ringPosL_trailingWMAIdx2 & ((ringPosL_trailingWMAIdx2 - sp.ringCap_trailingWMAIdx) >> 31);
  win_i_inReal[winPos_i] = inReal;
  const winPos_i2 = winPos_i + 1;
  sp.winPos_i = winPos_i2;
  if (winPos_i2 >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
  sp.streamParity = 1 - streamParity;
}

function htTrendlineOpenImpl(
  sp: HtTrendlineStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let i = 0;
  let lookbackTotal = 0;
  let today = 0;
  let tempReal = 0;
  let tempReal2 = 0;
  let adjustedPrevPeriod = 0;
  let period = 0;
  let trailingWMAIdx = 0;
  let periodWMASum = 0;
  let periodWMASub = 0;
  let trailingWMAValue = 0;
  let smoothedValue = 0;
  let iTrend1 = 0;
  let iTrend2 = 0;
  let iTrend3 = 0;
  let a = 0;
  let b = 0;
  let hilbertTempReal = 0;
  let hilbertIdx = 0;
  const detrender_Odd = new Float64Array(3);
  const detrender_Even = new Float64Array(3);
  let detrender = 0;
  let prev_detrender_Odd = 0;
  let prev_detrender_Even = 0;
  let prev_detrender_input_Odd = 0;
  let prev_detrender_input_Even = 0;
  const Q1_Odd = new Float64Array(3);
  const Q1_Even = new Float64Array(3);
  let Q1 = 0;
  let prev_Q1_Odd = 0;
  let prev_Q1_Even = 0;
  let prev_Q1_input_Odd = 0;
  let prev_Q1_input_Even = 0;
  const jI_Odd = new Float64Array(3);
  const jI_Even = new Float64Array(3);
  let jI = 0;
  let prev_jI_Odd = 0;
  let prev_jI_Even = 0;
  let prev_jI_input_Odd = 0;
  let prev_jI_input_Even = 0;
  const jQ_Odd = new Float64Array(3);
  const jQ_Even = new Float64Array(3);
  let jQ = 0;
  let prev_jQ_Odd = 0;
  let prev_jQ_Even = 0;
  let prev_jQ_input_Odd = 0;
  let prev_jQ_input_Even = 0;
  let Q2 = 0;
  let I2 = 0;
  let prevQ2 = 0;
  let prevI2 = 0;
  let Re = 0;
  let Im = 0;
  let I1ForOddPrev2 = 0;
  let I1ForOddPrev3 = 0;
  let I1ForEvenPrev2 = 0;
  let I1ForEvenPrev3 = 0;
  let rad2Deg = 0;
  let todayValue = 0;
  let smoothPeriod = 0;
  let DCPeriodInt = 0;
  let DCPeriod = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  a = 0.0962;
  b = 0.5769;
  /* Variable used for the price smoother (a weighted moving average). */
  /* Variable to keep track of the last 3 ITrend */
  /* Variables used for the Hilbert Transormation */
  /* Variable used to calculate the dominant cycle phase */
  /* circular buffer already declared */
  iTrend3 = 0.0;
  iTrend2 = iTrend3;
  iTrend1 = iTrend2;
  /* Constant */
  tempReal = Math.atan(1);
  rad2Deg = 45.0 / tempReal;
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = htTrendlineLookbackPositional(core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = startIdx;
  /* Initialize the price smoother, which is simply a weighted
   * moving average of the price.
   * To understand this algorithm, I strongly suggest to understand
   * first how TA_WMA is done.
   */
  trailingWMAIdx = startIdx - lookbackTotal;
  today = trailingWMAIdx;
  /* Initialization is same as WMA, except loop is unrolled
   * for speed optimization.
   */
  tempReal = inReal[today++];
  periodWMASub = tempReal;
  periodWMASum = tempReal;
  tempReal = inReal[today++];
  periodWMASub += tempReal;
  periodWMASum += tempReal * 2.0;
  tempReal = inReal[today++];
  periodWMASub += tempReal;
  periodWMASum += tempReal * 3.0;
  trailingWMAValue = 0.0;
  /* Subsequent WMA value are evaluated by using
   * the DO_PRICE_WMA macro.
   */
  i = 34;
  do {
    tempReal = inReal[today++];
    periodWMASub += tempReal;
    periodWMASub -= trailingWMAValue;
    periodWMASum += tempReal * 4.0;
    trailingWMAValue = inReal[trailingWMAIdx++];
    smoothedValue = periodWMASum * 0.1;
    periodWMASum -= periodWMASub;
  } while (--i !== 0);
  /* Initialize the circular buffers used by the hilbert
   * transform logic.
   * A buffer is used for odd day and another for even days.
   * This minimize the number of memory access and floating point
   * operations needed (note also that by using static circular buffer,
   * no large dynamic memory allocation is needed for storing
   * intermediate calculation!).
   */
  hilbertIdx = 0;
  detrender_Odd[0] = 0.0;
  detrender_Odd[1] = 0.0;
  detrender_Odd[2] = 0.0;
  detrender_Even[0] = 0.0;
  detrender_Even[1] = 0.0;
  detrender_Even[2] = 0.0;
  detrender = 0.0;
  prev_detrender_Odd = 0.0;
  prev_detrender_Even = 0.0;
  prev_detrender_input_Odd = 0.0;
  prev_detrender_input_Even = 0.0;
  Q1_Odd[0] = 0.0;
  Q1_Odd[1] = 0.0;
  Q1_Odd[2] = 0.0;
  Q1_Even[0] = 0.0;
  Q1_Even[1] = 0.0;
  Q1_Even[2] = 0.0;
  Q1 = 0.0;
  prev_Q1_Odd = 0.0;
  prev_Q1_Even = 0.0;
  prev_Q1_input_Odd = 0.0;
  prev_Q1_input_Even = 0.0;
  jI_Odd[0] = 0.0;
  jI_Odd[1] = 0.0;
  jI_Odd[2] = 0.0;
  jI_Even[0] = 0.0;
  jI_Even[1] = 0.0;
  jI_Even[2] = 0.0;
  jI = 0.0;
  prev_jI_Odd = 0.0;
  prev_jI_Even = 0.0;
  prev_jI_input_Odd = 0.0;
  prev_jI_input_Even = 0.0;
  jQ_Odd[0] = 0.0;
  jQ_Odd[1] = 0.0;
  jQ_Odd[2] = 0.0;
  jQ_Even[0] = 0.0;
  jQ_Even[1] = 0.0;
  jQ_Even[2] = 0.0;
  jQ = 0.0;
  prev_jQ_Odd = 0.0;
  prev_jQ_Even = 0.0;
  prev_jQ_input_Odd = 0.0;
  prev_jQ_input_Even = 0.0;
  period = 0.0;
  outIdx = 0;
  prevQ2 = 0.0;
  prevI2 = prevQ2;
  Im = 0.0;
  Re = Im;
  I1ForEvenPrev3 = 0.0;
  I1ForOddPrev3 = I1ForEvenPrev3;
  I1ForEvenPrev2 = 0.0;
  I1ForOddPrev2 = I1ForEvenPrev2;
  smoothPeriod = 0.0;
  /* The code is speed optimized and is most likely very
   * hard to follow if you do not already know well the
   * original algorithm.
   * To understadn better, it is strongly suggested to look
   * first at the Excel implementation in "test_MAMA.xls" included
   * in this package.
   */
  while (today <= endIdx) {
    adjustedPrevPeriod = 0.075 * period + 0.54;
    todayValue = inReal[today];
    periodWMASub += todayValue;
    periodWMASub -= trailingWMAValue;
    periodWMASum += todayValue * 4.0;
    trailingWMAValue = inReal[trailingWMAIdx++];
    smoothedValue = periodWMASum * 0.1;
    periodWMASum -= periodWMASub;
    if (((today % 2) | 0) === 0) {
      /* Do the Hilbert Transforms for even price bar */
      hilbertTempReal = a * smoothedValue;
      detrender = -detrender_Even[hilbertIdx];
      detrender_Even[hilbertIdx] = hilbertTempReal;
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Even;
      prev_detrender_Even = b * prev_detrender_input_Even;
      detrender += prev_detrender_Even;
      prev_detrender_input_Even = smoothedValue;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a * detrender;
      Q1 = -Q1_Even[hilbertIdx];
      Q1_Even[hilbertIdx] = hilbertTempReal;
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Even;
      prev_Q1_Even = b * prev_Q1_input_Even;
      Q1 += prev_Q1_Even;
      prev_Q1_input_Even = detrender;
      Q1 *= adjustedPrevPeriod;
      hilbertTempReal = a * I1ForEvenPrev3;
      jI = -jI_Even[hilbertIdx];
      jI_Even[hilbertIdx] = hilbertTempReal;
      jI += hilbertTempReal;
      jI -= prev_jI_Even;
      prev_jI_Even = b * prev_jI_input_Even;
      jI += prev_jI_Even;
      prev_jI_input_Even = I1ForEvenPrev3;
      jI *= adjustedPrevPeriod;
      hilbertTempReal = a * Q1;
      jQ = -jQ_Even[hilbertIdx];
      jQ_Even[hilbertIdx] = hilbertTempReal;
      jQ += hilbertTempReal;
      jQ -= prev_jQ_Even;
      prev_jQ_Even = b * prev_jQ_input_Even;
      jQ += prev_jQ_Even;
      prev_jQ_input_Even = Q1;
      jQ *= adjustedPrevPeriod;
      if (++hilbertIdx === 3) {
        hilbertIdx = 0;
      }
      Q2 = 0.2 * (Q1 + jI) + 0.8 * prevQ2;
      I2 = 0.2 * (I1ForEvenPrev3 - jQ) + 0.8 * prevI2;
      /* The variable I1 is the detrender delayed for
       * 3 price bars.
       *
       * Save the current detrender value for being
       * used by the "odd" logic later.
       */
      I1ForOddPrev3 = I1ForOddPrev2;
      I1ForOddPrev2 = detrender;
    } else {
      /* Do the Hilbert Transforms for odd price bar */
      hilbertTempReal = a * smoothedValue;
      detrender = -detrender_Odd[hilbertIdx];
      detrender_Odd[hilbertIdx] = hilbertTempReal;
      detrender += hilbertTempReal;
      detrender -= prev_detrender_Odd;
      prev_detrender_Odd = b * prev_detrender_input_Odd;
      detrender += prev_detrender_Odd;
      prev_detrender_input_Odd = smoothedValue;
      detrender *= adjustedPrevPeriod;
      hilbertTempReal = a * detrender;
      Q1 = -Q1_Odd[hilbertIdx];
      Q1_Odd[hilbertIdx] = hilbertTempReal;
      Q1 += hilbertTempReal;
      Q1 -= prev_Q1_Odd;
      prev_Q1_Odd = b * prev_Q1_input_Odd;
      Q1 += prev_Q1_Odd;
      prev_Q1_input_Odd = detrender;
      Q1 *= adjustedPrevPeriod;
      hilbertTempReal = a * I1ForOddPrev3;
      jI = -jI_Odd[hilbertIdx];
      jI_Odd[hilbertIdx] = hilbertTempReal;
      jI += hilbertTempReal;
      jI -= prev_jI_Odd;
      prev_jI_Odd = b * prev_jI_input_Odd;
      jI += prev_jI_Odd;
      prev_jI_input_Odd = I1ForOddPrev3;
      jI *= adjustedPrevPeriod;
      hilbertTempReal = a * Q1;
      jQ = -jQ_Odd[hilbertIdx];
      jQ_Odd[hilbertIdx] = hilbertTempReal;
      jQ += hilbertTempReal;
      jQ -= prev_jQ_Odd;
      prev_jQ_Odd = b * prev_jQ_input_Odd;
      jQ += prev_jQ_Odd;
      prev_jQ_input_Odd = Q1;
      jQ *= adjustedPrevPeriod;
      Q2 = 0.2 * (Q1 + jI) + 0.8 * prevQ2;
      I2 = 0.2 * (I1ForOddPrev3 - jQ) + 0.8 * prevI2;
      /* The varaiable I1 is the detrender delayed for
       * 3 price bars.
       *
       * Save the current detrender value for being
       * used by the "even" logic later.
       */
      I1ForEvenPrev3 = I1ForEvenPrev2;
      I1ForEvenPrev2 = detrender;
    }
    /* Adjust the period for next price bar */
    Re = 0.2 * (I2 * prevI2 + Q2 * prevQ2) + 0.8 * Re;
    Im = 0.2 * (I2 * prevQ2 - Q2 * prevI2) + 0.8 * Im;
    prevQ2 = Q2;
    prevI2 = I2;
    tempReal = period;
    if (Im !== 0.0 && Re !== 0.0) {
      period = 360.0 / (Math.atan(Im / Re) * rad2Deg);
    }
    tempReal2 = 1.5 * tempReal;
    if (period > tempReal2) {
      period = tempReal2;
    }
    tempReal2 = 0.67 * tempReal;
    if (period < tempReal2) {
      period = tempReal2;
    }
    if (period < 6) {
      period = 6;
    } else if (period > 50) {
      period = 50;
    }
    period = 0.2 * period + 0.8 * tempReal;
    smoothPeriod = 0.33 * period + 0.67 * smoothPeriod;
    /* Compute Trendline */
    DCPeriod = smoothPeriod + 0.5;
    /* A NaN period has no int value, and C leaves converting one undefined. */
    if (DCPeriod >= 0.0) {
      DCPeriodInt = (DCPeriod | 0);
    } else {
      DCPeriodInt = 0;
    }
    /* Average the RAW price over the dominant cycle period
     * (Ehlers, "Rocket Science for Traders": the Instantaneous
     * Trendline sums Price — not SmoothPrice, which only feeds
     * the Hilbert detrender above). See issue #88.
     */
    /* DCPeriodInt never exceeds 50: that bound is what sizes the stream's window. */
    tempReal = 0.0;
    for (i = 0; i < 50 && i < DCPeriodInt; i += 1) {
      tempReal += inReal[today - i];
    }
    if (DCPeriodInt > 0) {
      tempReal = tempReal / DCPeriodInt;
    }
    tempReal2 = (4.0 * tempReal + 3.0 * iTrend1 + 2.0 * iTrend2 + iTrend3) / 10.0;
    iTrend3 = iTrend2;
    iTrend2 = iTrend1;
    iTrend1 = tempReal;
    if (today >= startIdx) {
      outReal[((outIdx++ * outStride) | 0)] = tempReal2;
    }
    /* Ooof... let's do the next price bar now! */
    today += 1;
  }
  outNBElement.value = outIdx;
  const cap_trailingWMAIdx = today - trailingWMAIdx;
  if (cap_trailingWMAIdx < 1 || cap_trailingWMAIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingWMAIdx = cap_trailingWMAIdx > 0 ? cap_trailingWMAIdx : 1;
  const capRing_trailingWMAIdx_inReal = new Float64Array(allocN_trailingWMAIdx);
  capRing_trailingWMAIdx_inReal.set(inReal.subarray(historyLen - cap_trailingWMAIdx, historyLen), 0);
  const cap_i = 50;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inReal = new Float64Array(2 * cap_i);
  capWin_i_inReal.set(inReal.subarray(historyLen - cap_i, historyLen), 0);
  sp.period = period;
  sp.periodWMASum = periodWMASum;
  sp.periodWMASub = periodWMASub;
  sp.trailingWMAValue = trailingWMAValue;
  sp.iTrend1 = iTrend1;
  sp.iTrend2 = iTrend2;
  sp.iTrend3 = iTrend3;
  sp.a = a;
  sp.b = b;
  sp.hilbertIdx = hilbertIdx;
  sp.detrender_Odd = detrender_Odd;
  sp.detrender_Even = detrender_Even;
  sp.prev_detrender_Odd = prev_detrender_Odd;
  sp.prev_detrender_Even = prev_detrender_Even;
  sp.prev_detrender_input_Odd = prev_detrender_input_Odd;
  sp.prev_detrender_input_Even = prev_detrender_input_Even;
  sp.Q1_Odd = Q1_Odd;
  sp.Q1_Even = Q1_Even;
  sp.prev_Q1_Odd = prev_Q1_Odd;
  sp.prev_Q1_Even = prev_Q1_Even;
  sp.prev_Q1_input_Odd = prev_Q1_input_Odd;
  sp.prev_Q1_input_Even = prev_Q1_input_Even;
  sp.jI_Odd = jI_Odd;
  sp.jI_Even = jI_Even;
  sp.prev_jI_Odd = prev_jI_Odd;
  sp.prev_jI_Even = prev_jI_Even;
  sp.prev_jI_input_Odd = prev_jI_input_Odd;
  sp.prev_jI_input_Even = prev_jI_input_Even;
  sp.jQ_Odd = jQ_Odd;
  sp.jQ_Even = jQ_Even;
  sp.prev_jQ_Odd = prev_jQ_Odd;
  sp.prev_jQ_Even = prev_jQ_Even;
  sp.prev_jQ_input_Odd = prev_jQ_input_Odd;
  sp.prev_jQ_input_Even = prev_jQ_input_Even;
  sp.prevQ2 = prevQ2;
  sp.prevI2 = prevI2;
  sp.Re = Re;
  sp.Im = Im;
  sp.I1ForOddPrev2 = I1ForOddPrev2;
  sp.I1ForOddPrev3 = I1ForOddPrev3;
  sp.I1ForEvenPrev2 = I1ForEvenPrev2;
  sp.I1ForEvenPrev3 = I1ForEvenPrev3;
  sp.rad2Deg = rad2Deg;
  sp.smoothPeriod = smoothPeriod;
  sp.streamParity = historyLen % 2;
  sp.ringPos_trailingWMAIdx = 0;
  sp.ringCap_trailingWMAIdx = cap_trailingWMAIdx;
  sp.ring_trailingWMAIdx_inReal = capRing_trailingWMAIdx_inReal;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inReal = capWin_i_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function htTrendlineOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): HtTrendlineStream {
  const sp = HtTrendlineStream.of();
  const retCode = htTrendlineOpenImpl(sp, core, inReal, startIdx, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HT_TRENDLINE openAndFill', inReal.length, startIdx, htTrendlineLookbackPositional(core));
  }
  throw streamFailure('HT_TRENDLINE openAndFill', retCode);
}

/** @internal */
export function htTrendlineOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
): HtTrendlineStream {
  const sp = HtTrendlineStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = htTrendlineOpenImpl(sp, core, inReal, startIdx, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HT_TRENDLINE open', inReal.length, startIdx, htTrendlineLookbackPositional(core));
  }
  throw streamFailure('HT_TRENDLINE open', retCode);
}

/** @internal */
export function htTrendlineOpenPositional(
  inReal: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): HtTrendlineStream {
  requireArgument('HT_TRENDLINE open', 'real', inReal);
  requireHistory('HT_TRENDLINE open', 'real', inReal.length);
  return htTrendlineOpenInternal(core, float64(inReal), 0);
}

/** @internal */
export function htTrendlineOpenAndFillPositional(
  inReal: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): HtTrendlineStream {
  requireArgument('HT_TRENDLINE openAndFill', 'real', inReal);
  requireHistory('HT_TRENDLINE openAndFill', 'real', inReal.length);
  const guardOutLen = openFillCount('HT_TRENDLINE openAndFill', inReal.length, htTrendlineLookbackPositional(core));
  requireOutput('HT_TRENDLINE openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('HT_TRENDLINE openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('HT_TRENDLINE openAndFill', 'outReal', 'real');
  }
  return htTrendlineOpenAndFillInternal(core, inRealF64, 0, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live HT_TRENDLINE stream over the warm-up history: `value()` starts at
 * the last history bar, bit-identical to {@link htTrendline} there.
 *
 * @param real - Warm-up history. Source price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HtTrendlineOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `htTrendlineLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core` or an absent input.
 *
 * @example
 * ```ts
 * import { htTrendlineOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = htTrendlineOpen(series);
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function htTrendlineOpen(real: ArrayLike<number>, options?: HtTrendlineOptions): HtTrendlineStream {
  const o = htTrendlineOptionsOf('HT_TRENDLINE open', options);
  const core = coreOf('HT_TRENDLINE open', o.core);
  return htTrendlineOpenPositional(real, core);
}

/**
 * {@link htTrendlineOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link htTrendline}.
 *
 * @param real - Warm-up history. Source price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link HtTrendlineOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link htTrendline} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `htTrendlineLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { htTrendlineOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = htTrendlineOpenAndFill(series);
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function htTrendlineOpenAndFill(real: ArrayLike<number>, options?: HtTrendlineOptions): HtTrendlineResult & { stream: HtTrendlineStream } {
  const o = htTrendlineOptionsOf('HT_TRENDLINE openAndFill', options);
  const core = coreOf('HT_TRENDLINE openAndFill', o.core);
  const capacity = fillCapacity(htTrendlineLookbackPositional(core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = htTrendlineOpenAndFillPositional(real, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
