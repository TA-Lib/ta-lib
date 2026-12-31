// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { MedpriceStream, medpriceOpenAndFillInternal } from '../stream/medprice.ts';
import { MidpriceStream, midpriceOpenAndFillInternal } from '../stream/midprice.ts';
import { PARAM_RANGES, ichimokuLookbackPositional, ichimokuOptionsOf } from '../shared/ichimoku.ts';
import type { IchimokuOptions, IchimokuResult } from '../shared/ichimoku.ts';
import type { ichimoku } from '../batch/ichimoku.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live ICHIMOKU stream: one value per closed bar, bit-identical to
 * {@link ichimoku} over the same series. Open it with {@link ichimokuOpen} or
 * {@link ichimokuOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ichimoku](https://ta-lib.org/functions/ichimoku).
 */
export class IchimokuStream {
  /** @internal */
  cur_outTenkanSen: number = 0;
  /** @internal */
  cur_outKijunSen: number = 0;
  /** @internal */
  cur_outSenkouSpanA: number = 0;
  /** @internal */
  cur_outSenkouSpanB: number = 0;
  /** @internal */
  sub0!: MidpriceStream;
  /** @internal */
  sub1!: MidpriceStream;
  /** @internal */
  sub2!: MidpriceStream;
  /** @internal */
  sub3!: MedpriceStream;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): IchimokuStream {
    return new IchimokuStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ichimoku} reports them over the same bars. Each accepted `update` and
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
      throw streamFailure('ICHIMOKU advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param out - Receives the outputs and is returned; a new {@link IchimokuOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, out?: IchimokuOut): IchimokuOut {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !isNumber(high) || !isNumber(low)) {
      return ichimokuUpdateEvent(this, high, low, out);
    }
    ichimokuStepImpl(this, high, low);
    this.left = left - 1;
    if (out === undefined) {
      out = new IchimokuOut();
    }
    out.outTenkanSen = this.cur_outTenkanSen;
    out.outKijunSen = this.cur_outKijunSen;
    out.outSenkouSpanA = this.cur_outSenkouSpanA;
    out.outSenkouSpanB = this.cur_outSenkouSpanB;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price series.
   * @param low - The bar's `low` value: Low price series.
   * @param out - Receives the outputs and is returned; a new {@link IchimokuOut}
   *   when omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, out?: IchimokuOut): IchimokuOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ICHIMOKU peek', 'IchimokuOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('ICHIMOKU peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let cur_tempT = 0;
    let cur_tempK = 0;
    let cur_outSenkouSpanB = 0;
    let cur_outSenkouSpanA = 0;
    let cur_outTenkanSen = 0;
    let cur_outKijunSen = 0;
    cur_tempT = sp.sub0.peek(inHigh, inLow);
    cur_tempK = sp.sub1.peek(inHigh, inLow);
    cur_outSenkouSpanB = sp.sub2.peek(inHigh, inLow);
    cur_outSenkouSpanA = sp.sub3.peek(cur_tempT, cur_tempK);
    cur_outTenkanSen = cur_tempT;
    cur_outKijunSen = cur_tempK;
    if (out === undefined) {
      out = new IchimokuOut();
    }
    out.outTenkanSen = cur_outTenkanSen;
    out.outKijunSen = cur_outKijunSen;
    out.outSenkouSpanA = cur_outSenkouSpanA;
    out.outSenkouSpanB = cur_outSenkouSpanB;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link IchimokuOut}
   *   when omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: IchimokuOut): IchimokuOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('ICHIMOKU value', 'IchimokuOut');
    }
    if (out === undefined) {
      out = new IchimokuOut();
    }
    out.outTenkanSen = this.cur_outTenkanSen;
    out.outKijunSen = this.cur_outKijunSen;
    out.outSenkouSpanA = this.cur_outSenkouSpanA;
    out.outSenkouSpanB = this.cur_outSenkouSpanB;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): IchimokuStream {
    const c = new IchimokuStream();
    c.cur_outTenkanSen = this.cur_outTenkanSen;
    c.cur_outKijunSen = this.cur_outKijunSen;
    c.cur_outSenkouSpanA = this.cur_outSenkouSpanA;
    c.cur_outSenkouSpanB = this.cur_outSenkouSpanB;
    c.sub0 = this.sub0.clone();
    c.sub1 = this.sub1.clone();
    c.sub2 = this.sub2.clone();
    c.sub3 = this.sub3.clone();
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one ICHIMOKU bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class IchimokuOut {
  /** Conversion line. */
  outTenkanSen: number = NaN;
  /** Base line. */
  outKijunSen: number = NaN;
  /** First leading span, drawn ahead by the base period. */
  outSenkouSpanA: number = NaN;
  /** Second leading span, drawn ahead by the base period. */
  outSenkouSpanB: number = NaN;
}

function ichimokuUpdateEvent(sp: IchimokuStream, high: number, low: number, out?: IchimokuOut): IchimokuOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('ICHIMOKU update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('ICHIMOKU update', 'IchimokuOut');
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('ICHIMOKU update', !Number.isFinite(high) ? 'high' : 'low');
  }
  ichimokuStepImpl(sp, high, low);
  sp.left--;
  if (out === undefined) {
    out = new IchimokuOut();
  }
  out.outTenkanSen = sp.cur_outTenkanSen;
  out.outKijunSen = sp.cur_outKijunSen;
  out.outSenkouSpanA = sp.cur_outSenkouSpanA;
  out.outSenkouSpanB = sp.cur_outSenkouSpanB;
  return out;
}

function ichimokuStepImpl(sp: IchimokuStream, inHigh: number, inLow: number): void {
  const cur_tempT = sp.sub0.step(inHigh, inLow);
  const cur_tempK = sp.sub1.step(inHigh, inLow);
  const cur_outSenkouSpanB = sp.sub2.step(inHigh, inLow);
  const cur_outSenkouSpanA = sp.sub3.update(cur_tempT, cur_tempK);
  sp.cur_outTenkanSen = cur_tempT;
  sp.cur_outKijunSen = cur_tempK;
  sp.cur_outSenkouSpanA = cur_outSenkouSpanA;
  sp.cur_outSenkouSpanB = cur_outSenkouSpanB;
}

function ichimokuOpenImpl(
  sp: IchimokuStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTenkanPeriod: number,
  optInKijunPeriod: number,
  optInSenkouBPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outTenkanSen: Float64Array,
  outKijunSen: Float64Array,
  outSenkouSpanA: Float64Array,
  outSenkouSpanB: Float64Array,
  outStride: number,
): RetCode {
  let lookbackTotal = 0;
  let n = 0;
  let i = 0;
  const tempBegIdx = new MInteger();
  const tempNbElement = new MInteger();
  let tempT!: Float64Array;
  let tempK!: Float64Array;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTenkanPeriod === Core.INTEGER_DEFAULT) {
    optInTenkanPeriod = 9;
  } else if (optInTenkanPeriod < 2 || optInTenkanPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInKijunPeriod === Core.INTEGER_DEFAULT) {
    optInKijunPeriod = 26;
  } else if (optInKijunPeriod < 2 || optInKijunPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSenkouBPeriod === Core.INTEGER_DEFAULT) {
    optInSenkouBPeriod = 52;
  } else if (optInSenkouBPeriod < 2 || optInSenkouBPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outTenkanSen = outStride === 1 ? outTenkanSen : new Float64Array(historyLen);
  const sc_outKijunSen = outStride === 1 ? outKijunSen : new Float64Array(historyLen);
  const sc_outSenkouSpanA = outStride === 1 ? outSenkouSpanA : new Float64Array(historyLen);
  const sc_outSenkouSpanB = outStride === 1 ? outSenkouSpanB : new Float64Array(historyLen);
  let lagNb0 = 0;
  let lagNb1 = 0;
  let lagNb2 = 0;
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  n = endIdx - startIdx + 1;
  tempT = new Float64Array(n);
  tempK = new Float64Array(n);
  /* An output may alias inHigh or inLow: no output is written before the
   * last midprice call, which is the last read of either input.
   */
  const sub0 = midpriceOpenAndFillInternal(core, inHigh, inLow, startIdx, optInTenkanPeriod, tempBegIdx, tempNbElement, tempT);
  lagNb0 = tempNbElement.value;
  const sub1 = midpriceOpenAndFillInternal(core, inHigh, inLow, startIdx, optInKijunPeriod, tempBegIdx, tempNbElement, tempK);
  lagNb1 = tempNbElement.value;
  const sub2 = midpriceOpenAndFillInternal(core, inHigh, inLow, startIdx, optInSenkouBPeriod, tempBegIdx, tempNbElement, sc_outSenkouSpanB);
  lagNb2 = tempNbElement.value;
  /* Span A halves the two rounded midpoints. (hh+ll+hh+ll)/4 is a different
   * double in the last bit.
   */
  const sub3 = medpriceOpenAndFillInternal(core, tempT.slice(0, (n - 1) + 1), tempK.slice(0, (n - 1) + 1), 0, tempBegIdx, tempNbElement, sc_outSenkouSpanA);
  if (lagNb0 - 1 - (n - 1) !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  if (lagNb1 - 1 - (n - 1) !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  if (n < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb0 - n !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  if (lagNb1 - n !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  for (i = 0; i < n; i += 1) {
    sc_outTenkanSen[i] = tempT[i];
    sc_outKijunSen[i] = tempK[i];
  }
  outBegIdx.value = startIdx;
  outNBElement.value = n;
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (lagNb2 - outNBElement.value !== 0) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.sub0 = sub0;
  sp.sub1 = sub1;
  sp.sub2 = sub2;
  sp.sub3 = sub3;
  sp.cur_outTenkanSen = sc_outTenkanSen[outNBElement.value - 1];
  sp.cur_outKijunSen = sc_outKijunSen[outNBElement.value - 1];
  sp.cur_outSenkouSpanA = sc_outSenkouSpanA[outNBElement.value - 1];
  sp.cur_outSenkouSpanB = sc_outSenkouSpanB[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function ichimokuOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTenkanPeriod: number,
  optInKijunPeriod: number,
  optInSenkouBPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outTenkanSen: Float64Array,
  outKijunSen: Float64Array,
  outSenkouSpanA: Float64Array,
  outSenkouSpanB: Float64Array,
): IchimokuStream {
  const sp = IchimokuStream.of();
  const retCode = ichimokuOpenImpl(sp, core, inHigh, inLow, startIdx, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, outBegIdx, outNBElement, outTenkanSen, outKijunSen, outSenkouSpanA, outSenkouSpanB, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ICHIMOKU openAndFill', inHigh.length, startIdx, ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core) < 0) {
    throw rejectedParams('ICHIMOKU openAndFill', PARAM_RANGES, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod);
  }
  throw streamFailure('ICHIMOKU openAndFill', retCode);
}

/** @internal */
export function ichimokuOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTenkanPeriod: number,
  optInKijunPeriod: number,
  optInSenkouBPeriod: number,
): IchimokuStream {
  const sp = IchimokuStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outTenkanSen = new Float64Array(1);
  const sink_outKijunSen = new Float64Array(1);
  const sink_outSenkouSpanA = new Float64Array(1);
  const sink_outSenkouSpanB = new Float64Array(1);
  const retCode = ichimokuOpenImpl(sp, core, inHigh, inLow, startIdx, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, outBegIdx, outNBElement, sink_outTenkanSen, sink_outKijunSen, sink_outSenkouSpanA, sink_outSenkouSpanB, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ICHIMOKU open', inHigh.length, startIdx, ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core) < 0) {
    throw rejectedParams('ICHIMOKU open', PARAM_RANGES, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod);
  }
  throw streamFailure('ICHIMOKU open', retCode);
}

/** @internal */
export function ichimokuOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTenkanPeriod: number,
  optInKijunPeriod: number,
  optInSenkouBPeriod: number,
  core: Core = Core.DEFAULT,
): IchimokuStream {
  optInTenkanPeriod = requireInt32('ICHIMOKU open', 'tenkanPeriod', optInTenkanPeriod);
  optInKijunPeriod = requireInt32('ICHIMOKU open', 'kijunPeriod', optInKijunPeriod);
  optInSenkouBPeriod = requireInt32('ICHIMOKU open', 'senkouBPeriod', optInSenkouBPeriod);
  requireArgument('ICHIMOKU open', 'prices.high', inHigh);
  requireHistory('ICHIMOKU open', 'prices.high', inHigh.length);
  requireArgument('ICHIMOKU open', 'prices.low', inLow);
  requireHistoryLength('ICHIMOKU open', 'prices.low', inLow.length, inHigh.length);
  return ichimokuOpenInternal(core, float64(inHigh), float64(inLow), 0, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod);
}

/** @internal */
export function ichimokuOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTenkanPeriod: number,
  optInKijunPeriod: number,
  optInSenkouBPeriod: number,
  outTenkanSen: Float64Array,
  outKijunSen: Float64Array,
  outSenkouSpanA: Float64Array,
  outSenkouSpanB: Float64Array,
  core: Core = Core.DEFAULT,
): IchimokuStream {
  optInTenkanPeriod = requireInt32('ICHIMOKU openAndFill', 'tenkanPeriod', optInTenkanPeriod);
  optInKijunPeriod = requireInt32('ICHIMOKU openAndFill', 'kijunPeriod', optInKijunPeriod);
  optInSenkouBPeriod = requireInt32('ICHIMOKU openAndFill', 'senkouBPeriod', optInSenkouBPeriod);
  requireArgument('ICHIMOKU openAndFill', 'prices.high', inHigh);
  requireHistory('ICHIMOKU openAndFill', 'prices.high', inHigh.length);
  requireArgument('ICHIMOKU openAndFill', 'prices.low', inLow);
  const guardLookback = ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ICHIMOKU openAndFill', PARAM_RANGES, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod);
  }
  const guardOutLen = openFillCount('ICHIMOKU openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('ICHIMOKU openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('ICHIMOKU openAndFill', 'outTenkanSen', outTenkanSen, guardOutLen, Float64Array);
  requireOutput('ICHIMOKU openAndFill', 'outKijunSen', outKijunSen, guardOutLen, Float64Array);
  requireOutput('ICHIMOKU openAndFill', 'outSenkouSpanA', outSenkouSpanA, guardOutLen, Float64Array);
  requireOutput('ICHIMOKU openAndFill', 'outSenkouSpanB', outSenkouSpanB, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outTenkanSen.buffer === inHighF64.buffer && outTenkanSen.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'prices.high');
  }
  if (outTenkanSen.buffer === inLowF64.buffer && outTenkanSen.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'prices.low');
  }
  if (outKijunSen.buffer === inHighF64.buffer && outKijunSen.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outKijunSen', 'prices.high');
  }
  if (outKijunSen.buffer === inLowF64.buffer && outKijunSen.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outKijunSen', 'prices.low');
  }
  if (outSenkouSpanA.buffer === inHighF64.buffer && outSenkouSpanA.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanA', 'prices.high');
  }
  if (outSenkouSpanA.buffer === inLowF64.buffer && outSenkouSpanA.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanA', 'prices.low');
  }
  if (outSenkouSpanB.buffer === inHighF64.buffer && outSenkouSpanB.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanB', 'prices.high');
  }
  if (outSenkouSpanB.buffer === inLowF64.buffer && outSenkouSpanB.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanB', 'prices.low');
  }
  if (outTenkanSen.buffer === outKijunSen.buffer && outTenkanSen.byteOffset === outKijunSen.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'outKijunSen');
  }
  if (outTenkanSen.buffer === outSenkouSpanA.buffer && outTenkanSen.byteOffset === outSenkouSpanA.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'outSenkouSpanA');
  }
  if (outTenkanSen.buffer === outSenkouSpanB.buffer && outTenkanSen.byteOffset === outSenkouSpanB.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'outSenkouSpanB');
  }
  if (outKijunSen.buffer === outSenkouSpanA.buffer && outKijunSen.byteOffset === outSenkouSpanA.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outKijunSen', 'outSenkouSpanA');
  }
  if (outKijunSen.buffer === outSenkouSpanB.buffer && outKijunSen.byteOffset === outSenkouSpanB.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outKijunSen', 'outSenkouSpanB');
  }
  if (outSenkouSpanA.buffer === outSenkouSpanB.buffer && outSenkouSpanA.byteOffset === outSenkouSpanB.byteOffset) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanA', 'outSenkouSpanB');
  }
  if (guardOutLen > 0 && overlaps(outTenkanSen, inHighF64)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outTenkanSen, inLowF64)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outKijunSen, inHighF64)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outKijunSen', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outKijunSen, inLowF64)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outKijunSen', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outSenkouSpanA, inHighF64)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanA', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outSenkouSpanA, inLowF64)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanA', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outSenkouSpanB, inHighF64)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanB', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outSenkouSpanB, inLowF64)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanB', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outTenkanSen, outKijunSen)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'outKijunSen');
  }
  if (guardOutLen > 0 && overlaps(outTenkanSen, outSenkouSpanA)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'outSenkouSpanA');
  }
  if (guardOutLen > 0 && overlaps(outTenkanSen, outSenkouSpanB)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outTenkanSen', 'outSenkouSpanB');
  }
  if (guardOutLen > 0 && overlaps(outKijunSen, outSenkouSpanA)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outKijunSen', 'outSenkouSpanA');
  }
  if (guardOutLen > 0 && overlaps(outKijunSen, outSenkouSpanB)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outKijunSen', 'outSenkouSpanB');
  }
  if (guardOutLen > 0 && overlaps(outSenkouSpanA, outSenkouSpanB)) {
    throw sharedMemory('ICHIMOKU openAndFill', 'outSenkouSpanA', 'outSenkouSpanB');
  }
  return ichimokuOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, new MInteger(), new MInteger(), outTenkanSen, outKijunSen, outSenkouSpanA, outSenkouSpanB);
}

/**
 * Opens a live ICHIMOKU stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link ichimoku} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link IchimokuOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ichimokuLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { ichimokuOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = ichimokuOpen({ high, low }, {
 *   tenkanPeriod: 9,
 *   kijunPeriod: 26,
 *   senkouBPeriod: 52,
 * });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function ichimokuOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: IchimokuOptions): IchimokuStream {
  requireArgument('ICHIMOKU open', 'prices', prices);
  const o = ichimokuOptionsOf('ICHIMOKU open', options);
  const optInTenkanPeriod = orDefault(o.tenkanPeriod, Core.INTEGER_DEFAULT);
  const optInKijunPeriod = orDefault(o.kijunPeriod, Core.INTEGER_DEFAULT);
  const optInSenkouBPeriod = orDefault(o.senkouBPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ICHIMOKU open', o.core);
  return ichimokuOpenPositional(prices.high, prices.low, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core);
}

/**
 * {@link ichimokuOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link ichimoku}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price series. `low`: Low price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link IchimokuOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ichimoku} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ichimokuLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { ichimokuOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outTenkanSen,
 *   outKijunSen,
 *   outSenkouSpanA,
 *   outSenkouSpanB,
 * } = ichimokuOpenAndFill({ high, low }, {
 *   tenkanPeriod: 9,
 *   kijunPeriod: 26,
 *   senkouBPeriod: 52,
 * });
 * // outTenkanSen[k] is the value at bar begIdx + k
 * ```
 */
export function ichimokuOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: IchimokuOptions): IchimokuResult & { stream: IchimokuStream } {
  requireArgument('ICHIMOKU openAndFill', 'prices', prices);
  const o = ichimokuOptionsOf('ICHIMOKU openAndFill', options);
  const optInTenkanPeriod = orDefault(o.tenkanPeriod, Core.INTEGER_DEFAULT);
  const optInKijunPeriod = orDefault(o.kijunPeriod, Core.INTEGER_DEFAULT);
  const optInSenkouBPeriod = orDefault(o.senkouBPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ICHIMOKU openAndFill', o.core);
  const capacity = fillCapacity(ichimokuLookbackPositional(optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, core), prices.high, prices.low);
  const outTenkanSen = o.outTenkanSen === undefined ? new Float64Array(capacity) : o.outTenkanSen;
  const outKijunSen = o.outKijunSen === undefined ? new Float64Array(capacity) : o.outKijunSen;
  const outSenkouSpanA = o.outSenkouSpanA === undefined ? new Float64Array(capacity) : o.outSenkouSpanA;
  const outSenkouSpanB = o.outSenkouSpanB === undefined ? new Float64Array(capacity) : o.outSenkouSpanB;
  const stream = ichimokuOpenAndFillPositional(prices.high, prices.low, optInTenkanPeriod, optInKijunPeriod, optInSenkouBPeriod, outTenkanSen, outKijunSen, outSenkouSpanA, outSenkouSpanB, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outTenkanSen: range.count === outTenkanSen.length ? outTenkanSen : outTenkanSen.subarray(0, range.count), outKijunSen: range.count === outKijunSen.length ? outKijunSen : outKijunSen.subarray(0, range.count), outSenkouSpanA: range.count === outSenkouSpanA.length ? outSenkouSpanA : outSenkouSpanA.subarray(0, range.count), outSenkouSpanB: range.count === outSenkouSpanB.length ? outSenkouSpanB : outSenkouSpanB.subarray(0, range.count) };
}
