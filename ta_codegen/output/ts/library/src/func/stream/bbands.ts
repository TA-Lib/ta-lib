// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { MaStream, maOpenAndFillInternal, maStepTarget } from '../stream/ma.ts';
import { SmaStream, smaPeekTape, smaStepTape, smaTapeDetach, smaTapeEvent } from '../stream/sma.ts';
import { StddevStream, stddevOpenAndFillInternal } from '../stream/stddev.ts';
import { VarStream } from '../stream/var.ts';
import { PARAM_RANGES, bbandsLookbackPositional, bbandsOptionsOf } from '../shared/bbands.ts';
import type { BbandsOptions, BbandsResult } from '../shared/bbands.ts';
import type { bbands } from '../batch/bbands.ts';

/**** Streaming API *****/

/* Using bbands_ALT2 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live BBANDS stream: one value per closed bar, bit-identical to {@link bbands}
 * over the same series. Open it with {@link bbandsOpen} or
 * {@link bbandsOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/bbands](https://ta-lib.org/functions/bbands).
 */
export class BbandsStream {
  /** @internal */
  optInNbDevUp: number = 0;
  /** @internal */
  optInNbDevDn: number = 0;
  /** @internal */
  cur_outRealUpperBand: number = 0;
  /** @internal */
  cur_outRealMiddleBand: number = 0;
  /** @internal */
  cur_outRealLowerBand: number = 0;
  /** @internal */
  isSma: number = 0;
  /** @internal */
  sub0!: MaStream;
  /** @internal */
  sub1!: StddevStream;
  // `sub0` where it averages over a window another sub keeps.
  /** @internal */
  tap: SmaStream | null = null;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): BbandsStream {
    return new BbandsStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link bbands} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('BBANDS advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param real - The bar's `real` value: Input data series.
   * @param out - Receives the outputs and is returned; a new {@link BbandsOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(real: number, out?: BbandsOut): BbandsOut {
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !finite(real)) {
      return bbandsUpdateEvent(this, real, out);
    }
    bbandsStepImpl(this, real);
    this.left = (left - 1) | 0;
    if (out === undefined) {
      out = new BbandsOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input data series.
   * @param out - Receives the outputs and is returned; a new {@link BbandsOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(real: number, out?: BbandsOut): BbandsOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('BBANDS peek', 'BbandsOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('BBANDS peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let tempReal = 0;
    let tempReal2 = 0;
    let cur_tempMA = 0;
    let cur_outRealUpperBand = 0;
    let cur_outRealMiddleBand = 0;
    let cur_outRealLowerBand = 0;
    const win = sp.sub1.sub0;
    const tap = sp.tap;
    if (tap !== null) {
      cur_tempMA = smaPeekTape(tap, win.x_inReal, win.i, win.xMask, inReal);
    } else {
      cur_tempMA = sp.sub0.peek(inReal);
    }
    cur_outRealUpperBand = sp.sub1.peek(inReal);
    let isSma = sp.isSma;
    tempReal2 = cur_tempMA;
    if (cur_outRealUpperBand <= 0.0 && (isSma !== 0 || Math.abs(tempReal2 - inReal) <= 4e-12 * Math.abs(inReal))) {
      tempReal2 = inReal;
    }
    cur_outRealMiddleBand = tempReal2;
    if (sp.optInNbDevUp === sp.optInNbDevDn) {
      tempReal = cur_outRealUpperBand * sp.optInNbDevUp;
      tempReal2 = cur_outRealMiddleBand;
      cur_outRealUpperBand = tempReal2 + tempReal;
      cur_outRealLowerBand = tempReal2 - tempReal;
    } else {
      tempReal = cur_outRealUpperBand;
      tempReal2 = cur_outRealMiddleBand;
      cur_outRealUpperBand = fma(tempReal, sp.optInNbDevUp, tempReal2);
      cur_outRealLowerBand = tempReal2 - tempReal * sp.optInNbDevDn;
    }
    if (out === undefined) {
      out = new BbandsOut();
    }
    out.outUpperBand = cur_outRealUpperBand;
    out.outMiddleBand = cur_outRealMiddleBand;
    out.outLowerBand = cur_outRealLowerBand;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link BbandsOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: BbandsOut): BbandsOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('BBANDS value', 'BbandsOut');
    }
    if (out === undefined) {
      out = new BbandsOut();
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
  clone(): BbandsStream {
    const c = new BbandsStream();
    c.optInNbDevUp = this.optInNbDevUp;
    c.optInNbDevDn = this.optInNbDevDn;
    c.cur_outRealUpperBand = this.cur_outRealUpperBand;
    c.cur_outRealMiddleBand = this.cur_outRealMiddleBand;
    c.cur_outRealLowerBand = this.cur_outRealLowerBand;
    c.isSma = this.isSma;
    c.sub0 = this.sub0.clone();
    c.sub1 = this.sub1.clone();
    c.tap = this.tap === null ? null : c.sub0 as unknown as SmaStream;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one BBANDS bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class BbandsOut {
  /** Middle band plus nbDevUp standard deviations. */
  outUpperBand: number = NaN;
  /** The moving average. */
  outMiddleBand: number = NaN;
  /** Middle band minus nbDevDn standard deviations. */
  outLowerBand: number = NaN;
}

function bbandsUpdateEvent(sp: BbandsStream, real: number, out?: BbandsOut): BbandsOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('BBANDS update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('BBANDS update', 'BbandsOut');
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('BBANDS update', 'real');
  }
  bbandsStepImpl(sp, real);
  sp.left--;
  if (out === undefined) {
    out = new BbandsOut();
  }
  out.outUpperBand = sp.cur_outRealUpperBand;
  out.outMiddleBand = sp.cur_outRealMiddleBand;
  out.outLowerBand = sp.cur_outRealLowerBand;
  return out;
}

function bbandsWindowEvent(tap: SmaStream, win: VarStream): void {
  const count = tap.nextEvent - tap.left;
  const left = smaTapeEvent(tap, win.x_inReal, win.i, win.xMask);
  tap.nextEvent = count + left;
  tap.left = left;
}

function bbandsStepImpl(sp: BbandsStream, inReal: number): void {
  const sub1 = sp.sub1;
  const win = sub1.sub0;
  const tap = sp.tap;
  const cur_tempMA = tap !== null ? smaStepTape(tap, win.x_inReal, win.i, win.xMask, inReal) : sp.sub0.step(inReal);
  let cur_outRealUpperBand = sub1.step(inReal);
  if (tap !== null && tap.left < 0) {
    bbandsWindowEvent(tap, win);
  }
  let tempReal2 = cur_tempMA;
  if (cur_outRealUpperBand <= 0.0 && (sp.isSma !== 0 || Math.abs(cur_tempMA - inReal) <= 4e-12 * Math.abs(inReal))) {
    tempReal2 = inReal;
  }
  const optInNbDevUp = sp.optInNbDevUp;
  let cur_outRealLowerBand = 0;
  if (optInNbDevUp === sp.optInNbDevDn) {
    const tempReal = cur_outRealUpperBand * optInNbDevUp;
    cur_outRealUpperBand = tempReal2 + tempReal;
    cur_outRealLowerBand = tempReal2 - tempReal;
  } else {
    const tempReal = cur_outRealUpperBand;
    cur_outRealUpperBand = fma(cur_outRealUpperBand, optInNbDevUp, tempReal2);
    cur_outRealLowerBand = tempReal2 - tempReal * sp.optInNbDevDn;
  }
  sp.cur_outRealUpperBand = cur_outRealUpperBand;
  sp.cur_outRealMiddleBand = tempReal2;
  sp.cur_outRealLowerBand = cur_outRealLowerBand;
}

function bbandsOpenImpl(
  sp: BbandsStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  let firstIdx = 0;
  const maBegIdx = new MInteger();
  const maNbElement = new MInteger();
  let offset = 0;
  let isSma = 0;
  let tempReal = 0;
  let tempReal2 = 0;
  let tempMA!: Float64Array;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDevUp === Core.REAL_DEFAULT) {
    optInNbDevUp = 2.0;
  } else if (!(optInNbDevUp >= Core.REAL_MIN && optInNbDevUp <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDevDn === Core.REAL_DEFAULT) {
    optInNbDevDn = 2.0;
  } else if (!(optInNbDevDn >= Core.REAL_MIN && optInNbDevDn <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outRealUpperBand = outStride === 1 ? outRealUpperBand : new Float64Array(historyLen);
  const sc_outRealMiddleBand = outStride === 1 ? outRealMiddleBand : new Float64Array(historyLen);
  const sc_outRealLowerBand = outStride === 1 ? outRealLowerBand : new Float64Array(historyLen);
  if (bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  tempMA = new Float64Array(endIdx - startIdx + 1);
  const sub0 = maOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, (optInMAType as MAType), maBegIdx, maNbElement, tempMA);
  const sub1 = stddevOpenAndFillInternal(core, inReal, maBegIdx.value, optInTimePeriod, 1.0, outBegIdx, outNBElement, sc_outRealUpperBand);
  offset = maNbElement.value - outNBElement.value;
  firstIdx = outBegIdx.value;
  /* As the batch bodies: on a window of one price the band is the price. */
  isSma = +(optInMAType === MAType.SMA);
  for (i = 0; i < outNBElement.value; i += 1) {
    tempReal2 = tempMA[i + offset];
    if (sc_outRealUpperBand[i] <= 0.0 && (isSma !== 0 || Math.abs(tempReal2 - inReal[firstIdx + i]) <= 4e-12 * Math.abs(inReal[firstIdx + i]))) {
      tempReal2 = inReal[firstIdx + i];
    }
    sc_outRealMiddleBand[i] = tempReal2;
  }
  if (optInNbDevUp === optInNbDevDn) {
    for (i = 0; i < outNBElement.value; i += 1) {
      tempReal = sc_outRealUpperBand[i] * optInNbDevUp;
      tempReal2 = sc_outRealMiddleBand[i];
      sc_outRealUpperBand[i] = tempReal2 + tempReal;
      sc_outRealLowerBand[i] = tempReal2 - tempReal;
    }
  } else {
    for (i = 0; i < outNBElement.value; i += 1) {
      tempReal = sc_outRealUpperBand[i];
      tempReal2 = sc_outRealMiddleBand[i];
      sc_outRealUpperBand[i] = fma(tempReal, optInNbDevUp, tempReal2);
      sc_outRealLowerBand[i] = tempReal2 - tempReal * optInNbDevDn;
    }
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInNbDevUp = optInNbDevUp;
  sp.optInNbDevDn = optInNbDevDn;
  sp.sub0 = maStepTarget(sub0);
  sp.sub1 = sub1;
  const average: object = sp.sub0;
  if (average instanceof SmaStream) {
    if (smaTapeDetach(average) > sp.sub1.sub0.xMask + 1) {
      return RetCode.INTERNAL_ERROR;
    }
    sp.tap = average;
  }
  sp.isSma = isSma;
  sp.cur_outRealUpperBand = sc_outRealUpperBand[outNBElement.value - 1];
  sp.cur_outRealMiddleBand = sc_outRealMiddleBand[outNBElement.value - 1];
  sp.cur_outRealLowerBand = sc_outRealLowerBand[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function bbandsOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): BbandsStream {
  const sp = BbandsStream.of();
  const retCode = bbandsOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BBANDS openAndFill', inReal.length, startIdx, bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('BBANDS openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  throw streamFailure('BBANDS openAndFill', retCode);
}

/** @internal */
export function bbandsOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
): BbandsStream {
  const sp = BbandsStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outRealUpperBand = new Float64Array(1);
  const sink_outRealMiddleBand = new Float64Array(1);
  const sink_outRealLowerBand = new Float64Array(1);
  const retCode = bbandsOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BBANDS open', inReal.length, startIdx, bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('BBANDS open', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  throw streamFailure('BBANDS open', retCode);
}

/** @internal */
export function bbandsOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): BbandsStream {
  optInTimePeriod = requireInt32('BBANDS open', 'timePeriod', optInTimePeriod);
  optInNbDevUp = requireReal('BBANDS open', 'nbDevUp', optInNbDevUp);
  optInNbDevDn = requireReal('BBANDS open', 'nbDevDn', optInNbDevDn);
  optInMAType = requireInt32('BBANDS open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('BBANDS open', 'real', inReal);
  requireHistory('BBANDS open', 'real', inReal.length);
  return bbandsOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
}

/** @internal */
export function bbandsOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): BbandsStream {
  optInTimePeriod = requireInt32('BBANDS openAndFill', 'timePeriod', optInTimePeriod);
  optInNbDevUp = requireReal('BBANDS openAndFill', 'nbDevUp', optInNbDevUp);
  optInNbDevDn = requireReal('BBANDS openAndFill', 'nbDevDn', optInNbDevDn);
  optInMAType = requireInt32('BBANDS openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('BBANDS openAndFill', 'real', inReal);
  requireHistory('BBANDS openAndFill', 'real', inReal.length);
  const guardLookback = bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('BBANDS openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardOutLen = openFillCount('BBANDS openAndFill', inReal.length, guardLookback);
  requireOutput('BBANDS openAndFill', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  requireOutput('BBANDS openAndFill', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  requireOutput('BBANDS openAndFill', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outRealUpperBand.buffer === inRealF64.buffer && outRealUpperBand.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'real');
  }
  if (outRealMiddleBand.buffer === inRealF64.buffer && outRealMiddleBand.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outMiddleBand', 'real');
  }
  if (outRealLowerBand.buffer === inRealF64.buffer && outRealLowerBand.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outLowerBand', 'real');
  }
  if (outRealUpperBand.buffer === outRealMiddleBand.buffer && outRealUpperBand.byteOffset === outRealMiddleBand.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBand.buffer === outRealLowerBand.buffer && outRealUpperBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBand.buffer === outRealLowerBand.buffer && outRealMiddleBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('BBANDS openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inRealF64)) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'real');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inRealF64)) {
    throw sharedMemory('BBANDS openAndFill', 'outMiddleBand', 'real');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inRealF64)) {
    throw sharedMemory('BBANDS openAndFill', 'outLowerBand', 'real');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('BBANDS openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('BBANDS openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  return bbandsOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, new MInteger(), new MInteger(), outRealUpperBand, outRealMiddleBand, outRealLowerBand);
}

/**
 * Opens a live BBANDS stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link bbands} there.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link BbandsOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `bbandsLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number or a parameter outside
 *   its range.
 *
 * @example
 * ```ts
 * import { MAType, bbandsOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = bbandsOpen(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function bbandsOpen(real: ArrayLike<number>, options?: BbandsOptions): BbandsStream {
  const o = bbandsOptionsOf('BBANDS open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  const optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('BBANDS open', o.core);
  return bbandsOpenPositional(real, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
}

/**
 * {@link bbandsOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link bbands}.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link BbandsOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link bbands} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `bbandsLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number, a parameter outside its
 *   range or a buffer too short, of the wrong type or starting where another buffer
 *   or a `Float64Array` input starts, or, on a history long enough to open, one
 *   sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, bbandsOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = bbandsOpenAndFill(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * // outUpperBand[k] is the value at bar begIdx + k
 * ```
 */
export function bbandsOpenAndFill(real: ArrayLike<number>, options?: BbandsOptions): BbandsResult & { stream: BbandsStream } {
  const o = bbandsOptionsOf('BBANDS openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  const optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('BBANDS openAndFill', o.core);
  const capacity = fillCapacity(bbandsLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core), real);
  const outRealUpperBand = o.outUpperBand === undefined ? new Float64Array(capacity) : o.outUpperBand;
  const outRealMiddleBand = o.outMiddleBand === undefined ? new Float64Array(capacity) : o.outMiddleBand;
  const outRealLowerBand = o.outLowerBand === undefined ? new Float64Array(capacity) : o.outLowerBand;
  const stream = bbandsOpenAndFillPositional(real, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outRealUpperBand, outRealMiddleBand, outRealLowerBand, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outUpperBand: range.count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, range.count), outMiddleBand: range.count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, range.count), outLowerBand: range.count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, range.count) };
}
