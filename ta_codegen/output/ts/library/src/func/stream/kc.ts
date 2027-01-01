// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { AtrStream, atrOpenAndFillInternal } from '../stream/atr.ts';
import { emaLookbackPositional } from '../shared/ema.ts';
import { EmaStream, emaOpenAndFillInternal } from '../stream/ema.ts';
import { TyppriceStream, typpriceOpenAndFillInternal } from '../stream/typprice.ts';
import { PARAM_RANGES, kcLookbackPositional, kcOptionsOf } from '../shared/kc.ts';
import type { KcOptions, KcResult } from '../shared/kc.ts';
import type { kc } from '../batch/kc.ts';

/**** Streaming API *****/

/* Using kc_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live KC stream: one value per closed bar, bit-identical to {@link kc} over the
 * same series. Open it with {@link kcOpen} or {@link kcOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/kc](https://ta-lib.org/functions/kc).
 */
export class KcStream {
  /** @internal */
  optInNbDev: number = 0;
  /** @internal */
  cur_outRealUpperBand: number = 0;
  /** @internal */
  cur_outRealMiddleBand: number = 0;
  /** @internal */
  cur_outRealLowerBand: number = 0;
  /** @internal */
  sub0!: TyppriceStream;
  /** @internal */
  sub1!: AtrStream;
  /** @internal */
  sub2!: EmaStream;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): KcStream {
    return new KcStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link kc} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('KC advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link KcOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: KcOut): KcOut {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !isNumber(high) || !isNumber(low) || !isNumber(close)) {
      return kcUpdateEvent(this, high, low, close, out);
    }
    kcStepImpl(this, high, low, close);
    this.left = left - 1;
    if (out === undefined) {
      out = new KcOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link KcOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: KcOut): KcOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KC peek', 'KcOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('KC peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let middle = 0;
    let tempReal = 0;
    let cur_tempTP = 0;
    let cur_tempATR = 0;
    let cur_outRealMiddleBand = 0;
    let cur_outRealUpperBand = 0;
    let cur_outRealLowerBand = 0;
    cur_tempTP = sp.sub0.peek(inHigh, inLow, inClose);
    cur_tempATR = sp.sub1.peek(inHigh, inLow, inClose);
    cur_outRealMiddleBand = sp.sub2.peek(cur_tempTP);
    middle = cur_outRealMiddleBand;
    tempReal = cur_tempATR * sp.optInNbDev;
    cur_outRealUpperBand = middle + tempReal;
    cur_outRealLowerBand = middle - tempReal;
    if (cur_outRealUpperBand === cur_outRealLowerBand && cur_tempATR <= 1e-14 * Math.abs(cur_outRealMiddleBand) && Math.abs(cur_outRealMiddleBand - inClose) <= 4e-12 * Math.abs(inClose)) {
      cur_outRealUpperBand = inClose;
      cur_outRealMiddleBand = inClose;
      cur_outRealLowerBand = inClose;
    }
    if (out === undefined) {
      out = new KcOut();
    }
    out.outUpperBand = cur_outRealUpperBand;
    out.outMiddleBand = cur_outRealMiddleBand;
    out.outLowerBand = cur_outRealLowerBand;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link KcOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: KcOut): KcOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('KC value', 'KcOut');
    }
    if (out === undefined) {
      out = new KcOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): KcStream {
    const c = new KcStream();
    c.optInNbDev = this.optInNbDev;
    c.cur_outRealUpperBand = this.cur_outRealUpperBand;
    c.cur_outRealMiddleBand = this.cur_outRealMiddleBand;
    c.cur_outRealLowerBand = this.cur_outRealLowerBand;
    c.sub0 = this.sub0.clone();
    c.sub1 = this.sub1.clone();
    c.sub2 = this.sub2.clone();
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one KC bar, as `update`, `peek` and `value` return them. Passed
 * back to one of them, it is filled and returned again, so no result object is
 * created; it holds its values until the next call that writes it. A new one holds
 * `NaN`.
 */
export class KcOut {
  /** Centre line plus the scaled Average True Range. */
  outUpperBand: number = NaN;
  /** Exponential moving average of the typical price. */
  outMiddleBand: number = NaN;
  /** Centre line minus the scaled Average True Range. */
  outLowerBand: number = NaN;
}

function kcUpdateEvent(sp: KcStream, high: number, low: number, close: number, out?: KcOut): KcOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('KC update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('KC update', 'KcOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('KC update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  kcStepImpl(sp, high, low, close);
  sp.left--;
  if (out === undefined) {
    out = new KcOut();
  }
  out.outUpperBand = sp.cur_outRealUpperBand;
  out.outMiddleBand = sp.cur_outRealMiddleBand;
  out.outLowerBand = sp.cur_outRealLowerBand;
  return out;
}

function kcStepImpl(sp: KcStream, inHigh: number, inLow: number, inClose: number): void {
  const cur_tempTP = sp.sub0.step(inHigh, inLow, inClose);
  const cur_tempATR = sp.sub1.step(inHigh, inLow, inClose);
  let cur_outRealMiddleBand = sp.sub2.update(cur_tempTP);
  const tempReal = cur_tempATR * sp.optInNbDev;
  let cur_outRealUpperBand = cur_outRealMiddleBand + tempReal;
  let cur_outRealLowerBand = cur_outRealMiddleBand - tempReal;
  if (cur_outRealUpperBand === cur_outRealLowerBand && cur_tempATR <= 1e-14 * Math.abs(cur_outRealMiddleBand) && Math.abs(cur_outRealMiddleBand - inClose) <= 4e-12 * Math.abs(inClose)) {
    cur_outRealUpperBand = inClose;
    cur_outRealMiddleBand = inClose;
    cur_outRealLowerBand = inClose;
  }
  sp.cur_outRealUpperBand = cur_outRealUpperBand;
  sp.cur_outRealMiddleBand = cur_outRealMiddleBand;
  sp.cur_outRealLowerBand = cur_outRealLowerBand;
}

function kcOpenImpl(
  sp: KcStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInATRPeriod: number,
  optInNbDev: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  let lookbackTotal = 0;
  let emaLookback = 0;
  let tpStartIdx = 0;
  const tempBegIdx = new MInteger();
  const tempNbElement = new MInteger();
  const atrBegIdx = new MInteger();
  let tempReal = 0;
  let middle = 0;
  let tempTP!: Float64Array;
  let tempATR!: Float64Array;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInATRPeriod === Core.INTEGER_DEFAULT) {
    optInATRPeriod = 10;
  } else if (optInATRPeriod < 1 || optInATRPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDev === Core.REAL_DEFAULT) {
    optInNbDev = 2.0;
  } else if (!(optInNbDev >= Core.REAL_MIN && optInNbDev <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outRealUpperBand = outStride === 1 ? outRealUpperBand : new Float64Array(historyLen);
  const sc_outRealMiddleBand = outStride === 1 ? outRealMiddleBand : new Float64Array(historyLen);
  const sc_outRealLowerBand = outStride === 1 ? outRealLowerBand : new Float64Array(historyLen);
  let lagNb0 = 0;
  let lagNb1 = 0;
  let lagNb2 = 0;
  emaLookback = emaLookbackPositional(optInTimePeriod, core);
  lookbackTotal = kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core);
  /* Nothing to produce: the range ends before the lookback. Return before
   * touching anything, so that a caller-supplied input which stops short of
   * endIdx is never read past its end.
   */
  if (lookbackTotal > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Each leg is the shipped function over this range, so nothing here
   * over-warms the shorter one: a caller who
   * wants the band converged sets TA_FUNC_UNST_ATR, exactly as they would when
   * calling TA_ATR directly. The typical price is a derived input, so it is
   * materialized only over the window the moving average reads.
   */
  /* The first-bar seed: the typical price starts on bar 0 so the moving
   * average seeds there, and is entered at startIdx itself.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    tpStartIdx = 0;
    emaLookback = startIdx;
  } else {
    tpStartIdx = startIdx - emaLookback;
  }
  tempTP = new Float64Array(endIdx - tpStartIdx + 1);
  tempATR = new Float64Array(endIdx - startIdx + 1);
  lagNb0 = endIdx + 1;
  const sub0 = typpriceOpenAndFillInternal(core, inHigh, inLow, inClose, tpStartIdx, tempBegIdx, tempNbElement, tempTP);
  lagNb1 = tempNbElement.value;
  const sub1 = atrOpenAndFillInternal(core, inHigh, inLow, inClose, startIdx, optInATRPeriod, atrBegIdx, tempNbElement, tempATR);
  lagNb2 = tempNbElement.value;
  /* tempTP is bar-tpStartIdx relative, where startIdx is emaLookback under
   * either seed: the moving average's first output lands where the ATR's is.
   */
  const sub2 = emaOpenAndFillInternal(core, tempTP.slice(0, (endIdx - tpStartIdx) + 1), emaLookback, optInTimePeriod, outBegIdx, outNBElement, sc_outRealMiddleBand);
  if (lagNb1 - 1 - (endIdx - tpStartIdx) !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  if (outNBElement.value === 0) {
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = startIdx;
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb2 - outNBElement.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  for (i = 0; i < outNBElement.value; i += 1) {
    middle = sc_outRealMiddleBand[i];
    tempReal = tempATR[i] * optInNbDev;
    sc_outRealUpperBand[i] = middle + tempReal;
    sc_outRealLowerBand[i] = middle - tempReal;
  }
  /* The base's test, the width first: it costs a bar of a moving price least. */
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb2 - outNBElement.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  if (lagNb0 - outNBElement.value - atrBegIdx.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  for (i = 0; i < outNBElement.value; i += 1) {
    if (sc_outRealUpperBand[i] === sc_outRealLowerBand[i] && tempATR[i] <= 1e-14 * Math.abs(sc_outRealMiddleBand[i]) && Math.abs(sc_outRealMiddleBand[i] - inClose[atrBegIdx.value + i]) <= 4e-12 * Math.abs(inClose[atrBegIdx.value + i])) {
      sc_outRealUpperBand[i] = inClose[atrBegIdx.value + i];
      sc_outRealMiddleBand[i] = inClose[atrBegIdx.value + i];
      sc_outRealLowerBand[i] = inClose[atrBegIdx.value + i];
    }
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInNbDev = optInNbDev;
  sp.sub0 = sub0;
  sp.sub1 = sub1;
  sp.sub2 = sub2;
  sp.cur_outRealUpperBand = sc_outRealUpperBand[outNBElement.value - 1];
  sp.cur_outRealMiddleBand = sc_outRealMiddleBand[outNBElement.value - 1];
  sp.cur_outRealLowerBand = sc_outRealLowerBand[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function kcOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInATRPeriod: number,
  optInNbDev: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): KcStream {
  const sp = KcStream.of();
  const retCode = kcOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInATRPeriod, optInNbDev, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('KC openAndFill', inHigh.length, startIdx, kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core));
  }
  if (retCode === RetCode.BAD_PARAM && kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core) < 0) {
    throw rejectedParams('KC openAndFill', PARAM_RANGES, optInTimePeriod, optInATRPeriod, optInNbDev);
  }
  throw streamFailure('KC openAndFill', retCode);
}

/** @internal */
export function kcOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInATRPeriod: number,
  optInNbDev: number,
): KcStream {
  const sp = KcStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outRealUpperBand = new Float64Array(1);
  const sink_outRealMiddleBand = new Float64Array(1);
  const sink_outRealLowerBand = new Float64Array(1);
  const retCode = kcOpenImpl(sp, core, inHigh, inLow, inClose, startIdx, optInTimePeriod, optInATRPeriod, optInNbDev, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('KC open', inHigh.length, startIdx, kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core));
  }
  if (retCode === RetCode.BAD_PARAM && kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core) < 0) {
    throw rejectedParams('KC open', PARAM_RANGES, optInTimePeriod, optInATRPeriod, optInNbDev);
  }
  throw streamFailure('KC open', retCode);
}

/** @internal */
export function kcOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInATRPeriod: number,
  optInNbDev: number,
  core: Core = Core.DEFAULT,
): KcStream {
  optInTimePeriod = requireInt32('KC open', 'timePeriod', optInTimePeriod);
  optInATRPeriod = requireInt32('KC open', 'atrPeriod', optInATRPeriod);
  optInNbDev = requireReal('KC open', 'nbDev', optInNbDev);
  requireArgument('KC open', 'prices.high', inHigh);
  requireHistory('KC open', 'prices.high', inHigh.length);
  requireArgument('KC open', 'prices.low', inLow);
  requireArgument('KC open', 'prices.close', inClose);
  requireHistoryLength('KC open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('KC open', 'prices.close', inClose.length, inHigh.length);
  return kcOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod, optInATRPeriod, optInNbDev);
}

/** @internal */
export function kcOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  optInATRPeriod: number,
  optInNbDev: number,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): KcStream {
  optInTimePeriod = requireInt32('KC openAndFill', 'timePeriod', optInTimePeriod);
  optInATRPeriod = requireInt32('KC openAndFill', 'atrPeriod', optInATRPeriod);
  optInNbDev = requireReal('KC openAndFill', 'nbDev', optInNbDev);
  requireArgument('KC openAndFill', 'prices.high', inHigh);
  requireHistory('KC openAndFill', 'prices.high', inHigh.length);
  requireArgument('KC openAndFill', 'prices.low', inLow);
  requireArgument('KC openAndFill', 'prices.close', inClose);
  const guardLookback = kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core);
  if (guardLookback < 0) {
    throw rejectedParams('KC openAndFill', PARAM_RANGES, optInTimePeriod, optInATRPeriod, optInNbDev);
  }
  const guardOutLen = openFillCount('KC openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('KC openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('KC openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('KC openAndFill', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  requireOutput('KC openAndFill', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  requireOutput('KC openAndFill', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outRealUpperBand.buffer === inHighF64.buffer && outRealUpperBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'prices.high');
  }
  if (outRealUpperBand.buffer === inLowF64.buffer && outRealUpperBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'prices.low');
  }
  if (outRealUpperBand.buffer === inCloseF64.buffer && outRealUpperBand.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'prices.close');
  }
  if (outRealMiddleBand.buffer === inHighF64.buffer && outRealMiddleBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outMiddleBand', 'prices.high');
  }
  if (outRealMiddleBand.buffer === inLowF64.buffer && outRealMiddleBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outMiddleBand', 'prices.low');
  }
  if (outRealMiddleBand.buffer === inCloseF64.buffer && outRealMiddleBand.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outMiddleBand', 'prices.close');
  }
  if (outRealLowerBand.buffer === inHighF64.buffer && outRealLowerBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outLowerBand', 'prices.high');
  }
  if (outRealLowerBand.buffer === inLowF64.buffer && outRealLowerBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outLowerBand', 'prices.low');
  }
  if (outRealLowerBand.buffer === inCloseF64.buffer && outRealLowerBand.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outLowerBand', 'prices.close');
  }
  if (outRealUpperBand.buffer === outRealMiddleBand.buffer && outRealUpperBand.byteOffset === outRealMiddleBand.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBand.buffer === outRealLowerBand.buffer && outRealUpperBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBand.buffer === outRealLowerBand.buffer && outRealMiddleBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('KC openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inHighF64)) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inLowF64)) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inCloseF64)) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inHighF64)) {
    throw sharedMemory('KC openAndFill', 'outMiddleBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inLowF64)) {
    throw sharedMemory('KC openAndFill', 'outMiddleBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inCloseF64)) {
    throw sharedMemory('KC openAndFill', 'outMiddleBand', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inHighF64)) {
    throw sharedMemory('KC openAndFill', 'outLowerBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inLowF64)) {
    throw sharedMemory('KC openAndFill', 'outLowerBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inCloseF64)) {
    throw sharedMemory('KC openAndFill', 'outLowerBand', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('KC openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('KC openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  return kcOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, optInATRPeriod, optInNbDev, new MInteger(), new MInteger(), outRealUpperBand, outRealMiddleBand, outRealLowerBand);
}

/**
 * Opens a live KC stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link kc} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link KcOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `kcLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number, a parameter outside its range
 *   or histories of different lengths.
 *
 * @example
 * ```ts
 * import { kcOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = kcOpen({ high, low, close }, {
 *   timePeriod: 20,
 *   atrPeriod: 10,
 *   nbDev: 2,
 * });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function kcOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: KcOptions): KcStream {
  requireArgument('KC open', 'prices', prices);
  const o = kcOptionsOf('KC open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInATRPeriod = orDefault(o.atrPeriod, Core.INTEGER_DEFAULT);
  const optInNbDev = orDefault(o.nbDev, Core.REAL_DEFAULT);
  const core = coreOf('KC open', o.core);
  return kcOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, optInATRPeriod, optInNbDev, core);
}

/**
 * {@link kcOpen} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link kc}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link KcOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link kc} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `kcLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number, a parameter outside its range,
 *   histories of different lengths or a buffer too short, of the wrong type or
 *   starting where another buffer or a `Float64Array` input starts, or, on a history
 *   long enough to open, one sharing memory with another buffer or a `Float64Array`
 *   input.
 *
 * @example
 * ```ts
 * import { kcOpenAndFill } from 'ta-lib';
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
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = kcOpenAndFill({ high, low, close }, {
 *   timePeriod: 20,
 *   atrPeriod: 10,
 *   nbDev: 2,
 * });
 * // outUpperBand[k] is the value at bar begIdx + k
 * ```
 */
export function kcOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: KcOptions): KcResult & { stream: KcStream } {
  requireArgument('KC openAndFill', 'prices', prices);
  const o = kcOptionsOf('KC openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInATRPeriod = orDefault(o.atrPeriod, Core.INTEGER_DEFAULT);
  const optInNbDev = orDefault(o.nbDev, Core.REAL_DEFAULT);
  const core = coreOf('KC openAndFill', o.core);
  const capacity = fillCapacity(kcLookbackPositional(optInTimePeriod, optInATRPeriod, optInNbDev, core), prices.high, prices.low, prices.close);
  const outRealUpperBand = o.outUpperBand === undefined ? new Float64Array(capacity) : o.outUpperBand;
  const outRealMiddleBand = o.outMiddleBand === undefined ? new Float64Array(capacity) : o.outMiddleBand;
  const outRealLowerBand = o.outLowerBand === undefined ? new Float64Array(capacity) : o.outLowerBand;
  const stream = kcOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, optInATRPeriod, optInNbDev, outRealUpperBand, outRealMiddleBand, outRealLowerBand, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outUpperBand: range.count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, range.count), outMiddleBand: range.count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, range.count), outLowerBand: range.count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, range.count) };
}
