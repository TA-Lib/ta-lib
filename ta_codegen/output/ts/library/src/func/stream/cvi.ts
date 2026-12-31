// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { rocpLookbackPositional } from '../shared/rocp.ts';
import { PARAM_RANGES, cviLookbackPositional, cviOptionsOf } from '../shared/cvi.ts';
import type { CviOptions, CviResult } from '../shared/cvi.ts';
import type { cvi } from '../batch/cvi.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live CVI stream: one value per closed bar, bit-identical to {@link cvi} over
 * the same series. Open it with {@link cviOpen} or {@link cviOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cvi](https://ta-lib.org/functions/cvi).
 */
export class CviStream {
  /** @internal */
  prevEMA: number = 0;
  /** @internal */
  prevEMAHeld: number = 0;
  /** @internal */
  prevEMABack: number = 0;
  /** @internal */
  emaBeta2: number = 0;
  /** @internal */
  emaBetaNowK: number = 0;
  /** @internal */
  emaBetaBackK: number = 0;
  /** @internal */
  emaRing_Idx: number = 0;
  /** @internal */
  maxIdx_emaRing: number = 0;
  /** @internal */
  cb_emaRing: Float64Array = new Float64Array(1);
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
  static of(): CviStream {
    return new CviStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link cvi} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('CVI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price.
   * @param low - The bar's `low` value: Low price.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(high) || !isNumber(low)) {
      return +cviUpdateEvent(this, high, low);
    }
    const tempReal = high - low;
    const prevEMANew = this.prevEMAHeld + this.emaBetaNowK * tempReal;
    this.prevEMAHeld = this.emaBetaBackK * tempReal;
    const prevEMANew2 = this.emaBeta2 * this.prevEMABack + prevEMANew;
    this.prevEMABack = this.prevEMA;
    this.prevEMA = prevEMANew2;
    const emaRing_Idx = this.emaRing_Idx;
    const cb_emaRing = this.cb_emaRing;
    const laggedEMA = cb_emaRing[emaRing_Idx];
    cb_emaRing[emaRing_Idx] = prevEMANew2;
    const emaRing_Idx2 = emaRing_Idx + 1;
    this.emaRing_Idx = emaRing_Idx2;
    if (emaRing_Idx2 > this.maxIdx_emaRing) {
      this.emaRing_Idx = 0;
    }
    const answer: number = !(Math.abs(laggedEMA) < 2.2250738585072014e-308) ? 100.0 * ((prevEMANew2 - laggedEMA) / laggedEMA) : 0.0;
    this.cur_outReal = answer;
    this.left = left - 1;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price.
   * @param low - The bar's `low` value: Low price.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('CVI peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let laggedEMA = 0;
    let tempReal = 0;
    let prevEMANew = 0;
    let cur_outReal = 0;
    let emaRing_Idx = sp.emaRing_Idx;
    let prevEMA = 0;
    let prevEMABack = sp.prevEMABack;
    let prevEMAHeld = sp.prevEMAHeld;
    tempReal = inHigh - inLow;
    prevEMANew = prevEMAHeld + sp.emaBetaNowK * tempReal;
    prevEMANew = sp.emaBeta2 * prevEMABack + prevEMANew;
    prevEMA = prevEMANew;
    laggedEMA = sp.cb_emaRing[emaRing_Idx];
    /* In a flat run the EMA decays to a subnormal floor, where the ROC is
     * rounding noise: below the smallest normal double it answers 0. A NaN
     * still reaches the divide.
     */
    if (!(Math.abs(laggedEMA) < 2.2250738585072014e-308)) {
      cur_outReal = 100.0 * ((prevEMA - laggedEMA) / laggedEMA);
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
  clone(): CviStream {
    const c = new CviStream();
    c.prevEMA = this.prevEMA;
    c.prevEMAHeld = this.prevEMAHeld;
    c.prevEMABack = this.prevEMABack;
    c.emaBeta2 = this.emaBeta2;
    c.emaBetaNowK = this.emaBetaNowK;
    c.emaBetaBackK = this.emaBetaBackK;
    c.emaRing_Idx = this.emaRing_Idx;
    c.maxIdx_emaRing = this.maxIdx_emaRing;
    c.cb_emaRing = this.cb_emaRing.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function cviUpdateEvent(sp: CviStream, high: number, low: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('CVI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('CVI update', !Number.isFinite(high) ? 'high' : 'low');
  }
  cviStepImpl(sp, high, low);
  sp.left--;
  return sp.cur_outReal;
}

function cviStepImpl(sp: CviStream, inHigh: number, inLow: number): void {
  const tempReal = inHigh - inLow;
  const prevEMANew = sp.prevEMAHeld + sp.emaBetaNowK * tempReal;
  sp.prevEMAHeld = sp.emaBetaBackK * tempReal;
  const prevEMANew2 = sp.emaBeta2 * sp.prevEMABack + prevEMANew;
  sp.prevEMABack = sp.prevEMA;
  sp.prevEMA = prevEMANew2;
  const emaRing_Idx = sp.emaRing_Idx;
  const cb_emaRing = sp.cb_emaRing;
  const laggedEMA = cb_emaRing[emaRing_Idx];
  cb_emaRing[emaRing_Idx] = prevEMANew2;
  const emaRing_Idx2 = emaRing_Idx + 1;
  sp.emaRing_Idx = emaRing_Idx2;
  if (emaRing_Idx2 > sp.maxIdx_emaRing) {
    sp.emaRing_Idx = 0;
  }
  if (!(Math.abs(laggedEMA) < 2.2250738585072014e-308)) {
    sp.cur_outReal = 100.0 * ((prevEMANew2 - laggedEMA) / laggedEMA);
  } else {
    sp.cur_outReal = 0.0;
  }
}

function cviOpenImpl(
  sp: CviStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInROCPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let prevEMA = 0;
  let laggedEMA = 0;
  let tempReal = 0;
  let optInK_1 = 0;
  let emaBeta = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let prevEMANew = 0;
  let prevEMAHeld = 0;
  let prevEMABack = 0;
  let emaBeta2 = 0;
  let emaBetaNowK = 0;
  let emaBetaBackK = 0;
  let emaRing!: Float64Array;
  let emaRing_Idx = 0;
  let maxIdx_emaRing = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInROCPeriod === Core.INTEGER_DEFAULT) {
    optInROCPeriod = 10;
  } else if (optInROCPeriod < 1 || optInROCPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* CVI[t] = 100 * (E[t] - E[t-optInROCPeriod]) / E[t-optInROCPeriod], with E
   * an EMA of the high-low spread. The spread is never materialised and the
   * EMA is anchored optInROCPeriod bars behind startIdx.
   *
   * The seed and the unstable period are TA_EMA's, so this agrees, to
   * rounding, with composing TA_SUB, TA_EMA and TA_ROCP. The
   * guard stays an exact `!= 0.0` and never TA_IS_ZERO -- an epsilon band
   * carries the quote unit and would zero the indicator for anything priced
   * under it (issue #253).
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = emaLookbackPositional(optInTimePeriod, core) + rocpLookbackPositional(optInROCPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInROCPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  emaRing = new Float64Array(optInROCPeriod);
  maxIdx_emaRing = optInROCPeriod - 1;
  emaRing_Idx = 0;
  emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  optInK_1 = 1.0 - emaBeta;
  if (emaBeta < 0.5) {
    emaBeta = 1.0 - optInK_1;
  }
  emaBeta2 = emaBeta * emaBeta;
  emaBetaBackK = 1.0 - emaBeta2;
  emaBetaNowK = emaBetaBackK / (1.0 + emaBeta);
  emaBetaBackK = emaBetaBackK - emaBetaNowK;
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevEMA = inHigh[0] - inLow[0];
    prevEMAHeld = emaBetaBackK * prevEMA;
    prevEMABack = prevEMA;
    today = 1;
  } else {
    today = startIdx - lookbackTotal;
    i = optInTimePeriod;
    tempReal = 0.0;
    while (i-- > 0) {
      tempReal += inHigh[today] - inLow[today];
      today += 1;
    }
    prevEMA = tempReal / optInTimePeriod;
    prevEMAHeld = emaBetaBackK * prevEMA;
    prevEMABack = prevEMA;
  }
  /* The ring keeps only the newest optInROCPeriod values, so pushing every EMA
   * value from the seed bar on leaves exactly the lagged terms the output
   * loop reads.
   */
  emaRing[emaRing_Idx] = prevEMA;
  emaRing_Idx++;
  if (emaRing_Idx > maxIdx_emaRing) {
    emaRing_Idx = 0;
  }
  while (today < startIdx) {
    tempReal = inHigh[today] - inLow[today];
    prevEMANew = prevEMAHeld + emaBetaNowK * tempReal;
    prevEMAHeld = emaBetaBackK * tempReal;
    prevEMANew = emaBeta2 * prevEMABack + prevEMANew;
    prevEMABack = prevEMA;
    prevEMA = prevEMANew;
    today += 1;
    emaRing[emaRing_Idx] = prevEMA;
    emaRing_Idx++;
    if (emaRing_Idx > maxIdx_emaRing) {
      emaRing_Idx = 0;
    }
  }
  /* Read the expiring slot before overwriting it: that is what makes the lag
   * exactly optInROCPeriod rather than one less.
   */
  outIdx = 0;
  while (today <= endIdx) {
    tempReal = inHigh[today] - inLow[today];
    prevEMANew = prevEMAHeld + emaBetaNowK * tempReal;
    prevEMAHeld = emaBetaBackK * tempReal;
    prevEMANew = emaBeta2 * prevEMABack + prevEMANew;
    prevEMABack = prevEMA;
    prevEMA = prevEMANew;
    today += 1;
    laggedEMA = emaRing[emaRing_Idx];
    emaRing[emaRing_Idx] = prevEMA;
    emaRing_Idx++;
    if (emaRing_Idx > maxIdx_emaRing) {
      emaRing_Idx = 0;
    }
    /* In a flat run the EMA decays to a subnormal floor, where the ROC is
     * rounding noise: below the smallest normal double it answers 0. A NaN
     * still reaches the divide.
     */
    if (!(Math.abs(laggedEMA) < 2.2250738585072014e-308)) {
      outReal[((outIdx++ * outStride) | 0)] = 100.0 * ((prevEMA - laggedEMA) / laggedEMA);
    } else {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    }
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const capCb_emaRing = maxIdx_emaRing + 1;
  if (capCb_emaRing > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.prevEMA = prevEMA;
  sp.prevEMAHeld = prevEMAHeld;
  sp.prevEMABack = prevEMABack;
  sp.emaBeta2 = emaBeta2;
  sp.emaBetaNowK = emaBetaNowK;
  sp.emaBetaBackK = emaBetaBackK;
  sp.emaRing_Idx = emaRing_Idx;
  sp.maxIdx_emaRing = maxIdx_emaRing;
  sp.cb_emaRing = emaRing;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function cviOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInROCPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): CviStream {
  const sp = CviStream.of();
  const retCode = cviOpenImpl(sp, core, inHigh, inLow, startIdx, optInTimePeriod, optInROCPeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CVI openAndFill', inHigh.length, startIdx, cviLookbackPositional(optInTimePeriod, optInROCPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && cviLookbackPositional(optInTimePeriod, optInROCPeriod, core) < 0) {
    throw rejectedParams('CVI openAndFill', PARAM_RANGES, optInTimePeriod, optInROCPeriod);
  }
  throw streamFailure('CVI openAndFill', retCode);
}

/** @internal */
export function cviOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInROCPeriod: number,
): CviStream {
  const sp = CviStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = cviOpenImpl(sp, core, inHigh, inLow, startIdx, optInTimePeriod, optInROCPeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CVI open', inHigh.length, startIdx, cviLookbackPositional(optInTimePeriod, optInROCPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && cviLookbackPositional(optInTimePeriod, optInROCPeriod, core) < 0) {
    throw rejectedParams('CVI open', PARAM_RANGES, optInTimePeriod, optInROCPeriod);
  }
  throw streamFailure('CVI open', retCode);
}

/** @internal */
export function cviOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  optInROCPeriod: number,
  core: Core = Core.DEFAULT,
): CviStream {
  optInTimePeriod = requireInt32('CVI open', 'timePeriod', optInTimePeriod);
  optInROCPeriod = requireInt32('CVI open', 'rocPeriod', optInROCPeriod);
  requireArgument('CVI open', 'prices.high', inHigh);
  requireHistory('CVI open', 'prices.high', inHigh.length);
  requireArgument('CVI open', 'prices.low', inLow);
  requireHistoryLength('CVI open', 'prices.low', inLow.length, inHigh.length);
  return cviOpenInternal(core, float64(inHigh), float64(inLow), 0, optInTimePeriod, optInROCPeriod);
}

/** @internal */
export function cviOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  optInROCPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): CviStream {
  optInTimePeriod = requireInt32('CVI openAndFill', 'timePeriod', optInTimePeriod);
  optInROCPeriod = requireInt32('CVI openAndFill', 'rocPeriod', optInROCPeriod);
  requireArgument('CVI openAndFill', 'prices.high', inHigh);
  requireHistory('CVI openAndFill', 'prices.high', inHigh.length);
  requireArgument('CVI openAndFill', 'prices.low', inLow);
  const guardLookback = cviLookbackPositional(optInTimePeriod, optInROCPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CVI openAndFill', PARAM_RANGES, optInTimePeriod, optInROCPeriod);
  }
  const guardOutLen = openFillCount('CVI openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('CVI openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('CVI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CVI openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CVI openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('CVI openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('CVI openAndFill', 'outReal', 'prices.low');
  }
  return cviOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInTimePeriod, optInROCPeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live CVI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link cvi} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price. `low`: Low price.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CviOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cviLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { cviOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = cviOpen({ high, low }, { timePeriod: 10, rocPeriod: 10 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function cviOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CviOptions): CviStream {
  requireArgument('CVI open', 'prices', prices);
  const o = cviOptionsOf('CVI open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInROCPeriod = orDefault(o.rocPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CVI open', o.core);
  return cviOpenPositional(prices.high, prices.low, optInTimePeriod, optInROCPeriod, core);
}

/**
 * {@link cviOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link cvi}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price. `low`: Low price.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link CviOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link cvi} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cviLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { cviOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const { stream, begIdx, values } = cviOpenAndFill({ high, low }, {
 *   timePeriod: 10,
 *   rocPeriod: 10,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function cviOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CviOptions): CviResult & { stream: CviStream } {
  requireArgument('CVI openAndFill', 'prices', prices);
  const o = cviOptionsOf('CVI openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInROCPeriod = orDefault(o.rocPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CVI openAndFill', o.core);
  const capacity = fillCapacity(cviLookbackPositional(optInTimePeriod, optInROCPeriod, core), prices.high, prices.low);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = cviOpenAndFillPositional(prices.high, prices.low, optInTimePeriod, optInROCPeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
