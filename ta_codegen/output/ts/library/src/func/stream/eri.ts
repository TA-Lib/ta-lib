// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, eriLookbackPositional, eriOptionsOf } from '../shared/eri.ts';
import type { EriOptions, EriResult } from '../shared/eri.ts';
import type { eri } from '../batch/eri.ts';

/**** Streaming API *****/

/**
 * A live ERI stream: one value per closed bar, bit-identical to {@link eri} over
 * the same series. Open it with {@link eriOpen} or {@link eriOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/eri](https://ta-lib.org/functions/eri).
 */
export class EriStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  prevMA: number = 0;
  /** @internal */
  k: number = 0;
  /** @internal */
  beta: number = 0;
  /** @internal */
  cur_outBullPower: number = 0;
  /** @internal */
  cur_outBearPower: number = 0;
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
  static of(core: Core): EriStream {
    return new EriStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link eri} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('ERI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param close - The bar's `close` value: Close price series.
   * @param out - Receives the outputs and is returned; a new {@link EriOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: EriOut): EriOut {
    if (this.outRangeCount >= this.nextEvent) {
      return eriUpdateEvent(this, high, low, close, out);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ERI update', 'EriOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('ERI update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    eriFastStepImpl(this, high, low, close);
    this.outRangeCount++;
    if (out === undefined) {
      out = new EriOut();
    }
    out.outBullPower = this.cur_outBullPower;
    out.outBearPower = this.cur_outBearPower;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param close - The bar's `close` value: Close price series.
   * @param out - Receives the outputs and is returned; a new {@link EriOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: EriOut): EriOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ERI peek', 'EriOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('ERI peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let cur_outBullPower = 0;
    let cur_outBearPower = 0;
    if (sp.optInTimePeriod === 1) {
      let tempReal = 0;
      let tempHT = 0;
      let tempLT = 0;
      tempHT = inHigh;
      tempLT = inLow;
      tempReal = inClose;
      cur_outBullPower = tempHT - tempReal;
      cur_outBearPower = tempLT - tempReal;
    } else {
      let tempHT = 0;
      let tempLT = 0;
      let prevMA = sp.prevMA;
      prevMA = fma(sp.beta, prevMA, sp.k * inClose);
      tempHT = inHigh;
      tempLT = inLow;
      cur_outBullPower = tempHT - prevMA;
      cur_outBearPower = tempLT - prevMA;
    }
    if (out === undefined) {
      out = new EriOut();
    }
    out.outBullPower = cur_outBullPower;
    out.outBearPower = cur_outBearPower;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link EriOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: EriOut): EriOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ERI value', 'EriOut');
    }
    if (out === undefined) {
      out = new EriOut();
    }
    out.outBullPower = this.cur_outBullPower;
    out.outBearPower = this.cur_outBearPower;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): EriStream {
    const c = new EriStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.prevMA = this.prevMA;
    c.k = this.k;
    c.beta = this.beta;
    c.cur_outBullPower = this.cur_outBullPower;
    c.cur_outBearPower = this.cur_outBearPower;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one ERI bar, as `update`, `peek` and `value` return them. Passed
 * back to one of them, it is filled and returned again, so no result object is
 * created; it holds its values until the next call that writes it. A new one holds
 * `NaN`.
 */
export class EriOut {
  /** High minus the EMA of close. */
  outBullPower: number = NaN;
  /** Low minus the EMA of close. */
  outBearPower: number = NaN;
}

function eriUpdateEvent(sp: EriStream, high: number, low: number, close: number, out?: EriOut): EriOut {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('ERI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('ERI update', 'EriOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('ERI update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  eriStepImpl(sp, high, low, close);
  sp.outRangeCount++;
  if (out === undefined) {
    out = new EriOut();
  }
  out.outBullPower = sp.cur_outBullPower;
  out.outBearPower = sp.cur_outBearPower;
  return out;
}

function eriFastStepImpl(sp: EriStream, inHigh: number, inLow: number, inClose: number): void {
  let tempHT = 0;
  let tempLT = 0;
  sp.prevMA = fma(sp.beta, sp.prevMA, sp.k * inClose);
  tempHT = inHigh;
  tempLT = inLow;
  sp.cur_outBullPower = tempHT - sp.prevMA;
  sp.cur_outBearPower = tempLT - sp.prevMA;
}

function eriStepImpl(sp: EriStream, inHigh: number, inLow: number, inClose: number): void {
  if (sp.optInTimePeriod === 1) {
    let tempReal = 0;
    let tempHT = 0;
    let tempLT = 0;
    tempHT = inHigh;
    tempLT = inLow;
    tempReal = inClose;
    sp.cur_outBullPower = tempHT - tempReal;
    sp.cur_outBearPower = tempLT - tempReal;
  } else {
    let tempHT = 0;
    let tempLT = 0;
    sp.prevMA = fma(sp.beta, sp.prevMA, sp.k * inClose);
    tempHT = inHigh;
    tempLT = inLow;
    sp.cur_outBullPower = tempHT - sp.prevMA;
    sp.cur_outBearPower = tempLT - sp.prevMA;
  }
}

function eriOpenImpl(
  sp: EriStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outBullPower: Float64Array,
  outBearPower: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 13;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === 1) {
    let outIdx = 0;
    let today = 0;
    let lookbackTotal = 0;
    let prevMA = 0;
    let tempReal = 0;
    let k = 0;
    let beta = 0;
    let tempHT = 0;
    let tempLT = 0;
    /* Elder Ray Index (Alexander Elder, Trading for a Living, 1993): how far
     * the bar's extremes sit from one shared EMA of close.
     *
     *   Bull Power = High - EMA(Close, n)
     *   Bear Power = Low  - EMA(Close, n)
     *
     * One fused loop, not ema() + a combine map: a composed form cannot
     * stream (raw bar inputs are outside check_map_step's provenance), which
     * is the same reason ACCBANDS is fused. The seed and the unstable period
     * are TA_EMA's, so the two agree to rounding.
     *
     * No division in the per-bar map: no 0/0, no NaN path (#112 by
     * construction). Bull >= Bear on every bar since high >= low.
     */
    lookbackTotal = eriLookbackPositional(optInTimePeriod, core);
    if (startIdx < lookbackTotal) {
      startIdx = lookbackTotal;
    }
    /* Make sure there is still something to evaluate. */
    if (startIdx > endIdx) {
      outBegIdx.value = 0;
      outNBElement.value = 0;
      return RetCode.INSUFFICIENT_HISTORY;
    }
    /* Period 1: ema.c's explicit copy arm, kept here for the same reason it
     * exists there. At n == 1 the recursion below does not keep the sign
     * of a -0.0 close, so without this arm `High - TA_EMA(Close, 1)` is not
     * what this function returns. The unstable period still delays the first
     * output, through the shared lookback above.
     */
    outIdx = 0;
    today = startIdx;
    while (today <= endIdx) {
      tempHT = inHigh[today];
      tempLT = inLow[today];
      tempReal = inClose[today];
      outBullPower[((outIdx * outStride) | 0)] = tempHT - tempReal;
      outBearPower[((outIdx * outStride) | 0)] = tempLT - tempReal;
      outIdx += 1;
      today += 1;
    }
    outBegIdx.value = startIdx;
    outNBElement.value = outIdx;
    sp.optInTimePeriod = optInTimePeriod;
    sp.prevMA = prevMA;
    sp.k = k;
    sp.beta = beta;
    sp.cur_outBullPower = outBullPower[(outNBElement.value - 1) * outStride];
    sp.cur_outBearPower = outBearPower[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  } else {
    let outIdx = 0;
    let today = 0;
    let lookbackTotal = 0;
    let i = 0;
    let prevMA = 0;
    let tempReal = 0;
    let k = 0;
    let beta = 0;
    let tempHT = 0;
    let tempLT = 0;
    /* Elder Ray Index (Alexander Elder, Trading for a Living, 1993): how far
     * the bar's extremes sit from one shared EMA of close.
     *
     *   Bull Power = High - EMA(Close, n)
     *   Bear Power = Low  - EMA(Close, n)
     *
     * One fused loop, not ema() + a combine map: a composed form cannot
     * stream (raw bar inputs are outside check_map_step's provenance), which
     * is the same reason ACCBANDS is fused. The seed and the unstable period
     * are TA_EMA's, so the two agree to rounding.
     *
     * No division in the per-bar map: no 0/0, no NaN path (#112 by
     * construction). Bull >= Bear on every bar since high >= low.
     */
    lookbackTotal = eriLookbackPositional(optInTimePeriod, core);
    if (startIdx < lookbackTotal) {
      startIdx = lookbackTotal;
    }
    /* Make sure there is still something to evaluate. */
    if (startIdx > endIdx) {
      outBegIdx.value = 0;
      outNBElement.value = 0;
      return RetCode.INSUFFICIENT_HISTORY;
    }
    /* Period 1: ema.c's explicit copy arm, kept here for the same reason it
     * exists there. At n == 1 the recursion below does not keep the sign
     * of a -0.0 close, so without this arm `High - TA_EMA(Close, 1)` is not
     * what this function returns. The unstable period still delays the first
     * output, through the shared lookback above.
     */
    beta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
    k = 1.0 - beta;
    if (beta < 0.5) {
      beta = 1.0 - k;
    }
    if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
      prevMA = inClose[0];
      today = 1;
    } else {
      /* Seed: ema.c's DEFAULT arm, op for op. */
      today = startIdx - lookbackTotal;
      i = optInTimePeriod;
      tempReal = 0.0;
      while (i-- > 0) {
        tempReal += inClose[today++];
      }
      prevMA = tempReal / optInTimePeriod;
    }
    /* The warm-up also consumes the EMA unstable period. */
    while (today <= startIdx) {
      prevMA = fma(beta, prevMA, k * inClose[today++]);
    }
    /* prevMA is the EMA at bar startIdx; today == startIdx + 1. Load the
     * extremes into temps BEFORE writing either output: with two outputs
     * over three inputs the caller may alias any pair, and the second write
     * must not read a clobbered bar.
     */
    tempHT = inHigh[startIdx];
    tempLT = inLow[startIdx];
    outBullPower[((0 * outStride) | 0)] = tempHT - prevMA;
    outBearPower[((0 * outStride) | 0)] = tempLT - prevMA;
    outIdx = 1;
    while (today <= endIdx) {
      prevMA = fma(beta, prevMA, k * inClose[today]);
      tempHT = inHigh[today];
      tempLT = inLow[today];
      outBullPower[((outIdx * outStride) | 0)] = tempHT - prevMA;
      outBearPower[((outIdx * outStride) | 0)] = tempLT - prevMA;
      outIdx += 1;
      today += 1;
    }
    outBegIdx.value = startIdx;
    outNBElement.value = outIdx;
    sp.optInTimePeriod = optInTimePeriod;
    sp.prevMA = prevMA;
    sp.k = k;
    sp.beta = beta;
    sp.cur_outBullPower = outBullPower[(outNBElement.value - 1) * outStride];
    sp.cur_outBearPower = outBearPower[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
}

/** @internal */
export function eriOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outBullPower: Float64Array,
  outBearPower: Float64Array,
): EriStream {
  const sp = EriStream.of(core);
  const retCode = eriOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outBullPower, outBearPower, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ERI openAndFill', inHigh.length, startIdx, eriLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && eriLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ERI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ERI openAndFill', retCode);
}

/** @internal */
export function eriOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): EriStream {
  const sp = EriStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outBullPower = new Float64Array(1);
  const sink_outBearPower = new Float64Array(1);
  const retCode = eriOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outBullPower, sink_outBearPower, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ERI open', inHigh.length, startIdx, eriLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && eriLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ERI open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ERI open', retCode);
}

/** @internal */
export function eriOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): EriStream {
  optInTimePeriod = requireInt32('ERI open', 'timePeriod', optInTimePeriod);
  requireArgument('ERI open', 'prices.high', inHigh);
  requireHistory('ERI open', 'prices.high', inHigh.length);
  requireArgument('ERI open', 'prices.low', inLow);
  requireArgument('ERI open', 'prices.close', inClose);
  requireHistoryLength('ERI open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('ERI open', 'prices.close', inClose.length, inHigh.length);
  return eriOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function eriOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outBullPower: Float64Array,
  outBearPower: Float64Array,
  core: Core = Core.DEFAULT,
): EriStream {
  optInTimePeriod = requireInt32('ERI openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ERI openAndFill', 'prices.high', inHigh);
  requireHistory('ERI openAndFill', 'prices.high', inHigh.length);
  requireArgument('ERI openAndFill', 'prices.low', inLow);
  requireArgument('ERI openAndFill', 'prices.close', inClose);
  const guardLookback = eriLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ERI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ERI openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('ERI openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('ERI openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('ERI openAndFill', 'outBullPower', outBullPower, guardOutLen, Float64Array);
  requireOutput('ERI openAndFill', 'outBearPower', outBearPower, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outBullPower.buffer === inHighF64.buffer && outBullPower.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ERI openAndFill', 'outBullPower', 'prices.high');
  }
  if (outBullPower.buffer === inLowF64.buffer && outBullPower.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ERI openAndFill', 'outBullPower', 'prices.low');
  }
  if (outBullPower.buffer === inCloseF64.buffer && outBullPower.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('ERI openAndFill', 'outBullPower', 'prices.close');
  }
  if (outBearPower.buffer === inHighF64.buffer && outBearPower.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ERI openAndFill', 'outBearPower', 'prices.high');
  }
  if (outBearPower.buffer === inLowF64.buffer && outBearPower.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ERI openAndFill', 'outBearPower', 'prices.low');
  }
  if (outBearPower.buffer === inCloseF64.buffer && outBearPower.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('ERI openAndFill', 'outBearPower', 'prices.close');
  }
  if (outBullPower.buffer === outBearPower.buffer && outBullPower.byteOffset === outBearPower.byteOffset) {
    throw sharedMemory('ERI openAndFill', 'outBullPower', 'outBearPower');
  }
  if (guardOutLen > 0 && overlaps(outBullPower, inHighF64)) {
    throw sharedMemory('ERI openAndFill', 'outBullPower', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outBullPower, inLowF64)) {
    throw sharedMemory('ERI openAndFill', 'outBullPower', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outBullPower, inCloseF64)) {
    throw sharedMemory('ERI openAndFill', 'outBullPower', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outBearPower, inHighF64)) {
    throw sharedMemory('ERI openAndFill', 'outBearPower', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outBearPower, inLowF64)) {
    throw sharedMemory('ERI openAndFill', 'outBearPower', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outBearPower, inCloseF64)) {
    throw sharedMemory('ERI openAndFill', 'outBearPower', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outBullPower, outBearPower)) {
    throw sharedMemory('ERI openAndFill', 'outBullPower', 'outBearPower');
  }
  return eriOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outBullPower, outBearPower);
}

/**
 * Opens a live ERI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link eri} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series. `close`: Close price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link EriOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `eriLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { eriOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = eriOpen({ high, low, close }, { timePeriod: 13 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function eriOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: EriOptions): EriStream {
  requireArgument('ERI open', 'prices', prices);
  const o = eriOptionsOf('ERI open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ERI open', o.core);
  return eriOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, core);
}

/**
 * {@link eriOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link eri}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series. `close`: Close price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link EriOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link eri} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `eriLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { eriOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outBullPower,
 *   outBearPower,
 * } = eriOpenAndFill({ high, low, close }, { timePeriod: 13 });
 * // outBullPower[k] is the value at bar begIdx + k
 * ```
 */
export function eriOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: EriOptions): EriResult & { stream: EriStream } {
  requireArgument('ERI openAndFill', 'prices', prices);
  const o = eriOptionsOf('ERI openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ERI openAndFill', o.core);
  const capacity = fillCapacity(eriLookbackPositional(optInTimePeriod, core), prices.high, prices.low, prices.close);
  const outBullPower = o.outBullPower === undefined ? new Float64Array(capacity) : o.outBullPower;
  const outBearPower = o.outBearPower === undefined ? new Float64Array(capacity) : o.outBearPower;
  const stream = eriOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, outBullPower, outBearPower, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outBullPower: range.count === outBullPower.length ? outBullPower : outBullPower.subarray(0, range.count), outBearPower: range.count === outBearPower.length ? outBearPower : outBearPower.subarray(0, range.count) };
}
