// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, emvLookbackPositional, emvOptionsOf } from '../shared/emv.ts';
import type { EmvOptions, EmvResult } from '../shared/emv.ts';
import type { emv } from '../batch/emv.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live EMV stream: one value per closed bar, bit-identical to {@link emv} over
 * the same series. Open it with {@link emvOpen} or {@link emvOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/emv](https://ta-lib.org/functions/emv).
 */
export class EmvStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInVolumeDivisor: number = 0;
  /** @internal */
  periodTotal: number = 0;
  /** @internal */
  periodError: number = 0;
  /** @internal */
  prevMid: number = 0;
  /** @internal */
  rawBuffer_Idx: number = 0;
  /** @internal */
  maxIdx_rawBuffer: number = 0;
  /** @internal */
  cb_rawBuffer: Float64Array = new Float64Array(1);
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
  static of(): EmvStream {
    return new EmvStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link emv} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('EMV advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, volume: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(high) || !isNumber(low) || !isNumber(volume)) {
      return +emvUpdateEvent(this, high, low, volume);
    }
    const mid = (high + low) / 2.0;
    const range = high - low;
    let raw = 0.0;
    if (range !== 0.0) {
      const boxRatio = volume / this.optInVolumeDivisor / range;
      if (boxRatio !== 0.0) {
        raw = (mid - this.prevMid) / boxRatio;
      }
    }
    this.prevMid = mid;
    const rawBuffer_Idx = this.rawBuffer_Idx;
    const cb_rawBuffer = this.cb_rawBuffer;
    cb_rawBuffer[rawBuffer_Idx] = raw;
    const periodTotal = this.periodTotal;
    const tempReal = periodTotal + raw;
    const virtualTerm = tempReal - periodTotal;
    const periodError = this.periodError + (periodTotal - (tempReal - virtualTerm) + (raw - virtualTerm));
    const cur_outReal = (tempReal + periodError) / this.optInTimePeriod;
    this.cur_outReal = cur_outReal;
    const rawBuffer_Idx2 = rawBuffer_Idx + 1;
    this.rawBuffer_Idx = rawBuffer_Idx2;
    if (rawBuffer_Idx2 > this.maxIdx_rawBuffer) {
      this.rawBuffer_Idx = 0;
    }
    const trailingRaw = cb_rawBuffer[this.rawBuffer_Idx];
    const tempReal2 = tempReal - trailingRaw;
    const virtualTerm2 = tempReal2 - tempReal;
    this.periodError = periodError + (tempReal - (tempReal2 - virtualTerm2) - (trailingRaw + virtualTerm2));
    this.periodTotal = tempReal2;
    this.left = left - 1;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param volume - The bar's `volume` value: Volume of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number, volume: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(volume)) {
      throw nonFiniteBar('EMV peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'volume');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inVolume = volume;
    let mid = 0;
    let range = 0;
    let boxRatio = 0;
    let raw = 0;
    let tempReal = 0;
    let virtualTerm = 0;
    let cur_outReal = 0;
    let periodError = sp.periodError;
    let periodTotal = sp.periodTotal;
    let prevMid = sp.prevMid;
    mid = (inHigh + inLow) / 2.0;
    range = inHigh - inLow;
    raw = 0.0;
    if (range !== 0.0) {
      boxRatio = inVolume / sp.optInVolumeDivisor / range;
      if (boxRatio !== 0.0) {
        raw = (mid - prevMid) / boxRatio;
      }
    }
    tempReal = periodTotal + raw;
    virtualTerm = tempReal - periodTotal;
    periodError += periodTotal - (tempReal - virtualTerm) + (raw - virtualTerm);
    periodTotal = tempReal;
    cur_outReal = (periodTotal + periodError) / sp.optInTimePeriod;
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
  clone(): EmvStream {
    const c = new EmvStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInVolumeDivisor = this.optInVolumeDivisor;
    c.periodTotal = this.periodTotal;
    c.periodError = this.periodError;
    c.prevMid = this.prevMid;
    c.rawBuffer_Idx = this.rawBuffer_Idx;
    c.maxIdx_rawBuffer = this.maxIdx_rawBuffer;
    c.cb_rawBuffer = this.cb_rawBuffer.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function emvUpdateEvent(sp: EmvStream, high: number, low: number, volume: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('EMV update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(volume)) {
    throw nonFiniteBar('EMV update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'volume');
  }
  emvStepImpl(sp, high, low, volume);
  sp.left--;
  return sp.cur_outReal;
}

function emvStepImpl(sp: EmvStream, inHigh: number, inLow: number, inVolume: number): void {
  const mid = (inHigh + inLow) / 2.0;
  const range = inHigh - inLow;
  let raw = 0.0;
  if (range !== 0.0) {
    const boxRatio = inVolume / sp.optInVolumeDivisor / range;
    if (boxRatio !== 0.0) {
      raw = (mid - sp.prevMid) / boxRatio;
    }
  }
  sp.prevMid = mid;
  const rawBuffer_Idx = sp.rawBuffer_Idx;
  const cb_rawBuffer = sp.cb_rawBuffer;
  cb_rawBuffer[rawBuffer_Idx] = raw;
  const periodTotal = sp.periodTotal;
  const tempReal = periodTotal + raw;
  const virtualTerm = tempReal - periodTotal;
  const periodError = sp.periodError + (periodTotal - (tempReal - virtualTerm) + (raw - virtualTerm));
  sp.cur_outReal = (tempReal + periodError) / sp.optInTimePeriod;
  const rawBuffer_Idx2 = rawBuffer_Idx + 1;
  sp.rawBuffer_Idx = rawBuffer_Idx2;
  if (rawBuffer_Idx2 > sp.maxIdx_rawBuffer) {
    sp.rawBuffer_Idx = 0;
  }
  const trailingRaw = cb_rawBuffer[sp.rawBuffer_Idx];
  const tempReal2 = tempReal - trailingRaw;
  const virtualTerm2 = tempReal2 - tempReal;
  sp.periodError = periodError + (tempReal - (tempReal2 - virtualTerm2) - (trailingRaw + virtualTerm2));
  sp.periodTotal = tempReal2;
}

function emvOpenImpl(
  sp: EmvStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInVolumeDivisor: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let periodTotal = 0;
  let periodError = 0;
  let prevMid = 0;
  let mid = 0;
  let range = 0;
  let boxRatio = 0;
  let raw = 0;
  let tempReal = 0;
  let virtualTerm = 0;
  let trailingRaw = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let i = 0;
  let rawBuffer!: Float64Array;
  let rawBuffer_Idx = 0;
  let maxIdx_rawBuffer = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inVolume.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInVolumeDivisor === Core.REAL_DEFAULT) {
    optInVolumeDivisor = 10000.0;
  } else if (!(optInVolumeDivisor >= 1e0 && optInVolumeDivisor <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The one-bar values are kept in a ring rather than recomputed at the
   * trailing index: outReal may alias an input, and those bars may already
   * hold outputs.
   */
  lookbackTotal = emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  rawBuffer = new Float64Array(optInTimePeriod);
  maxIdx_rawBuffer = optInTimePeriod - 1;
  rawBuffer_Idx = 0;
  /* Keep the operand order of the one-bar value: the composite gate rebuilds
   * it from MEDPRICE, MOM, SUB and DIV and compares bitwise.
   *
   * The one-bar value is a product of two price differences, so one bad tick
   * is squared in the sum. periodError accumulates the rounding error of
   * every add and subtract on periodTotal, each one exact, so what such a
   * bar leaves behind is the rounding of periodError alone. Each error term
   * is zero in real arithmetic: write it in another order, or build with a
   * flag that lets the compiler reorder it, and it becomes zero silently.
   *
   * The zero guards are exact != 0.0 tests, never TA_IS_ZERO: the output
   * scale follows the volume and the divisor, so no absolute band fits. A
   * nonzero range with a box ratio that underflows to 0 takes the guard too.
   */
  i = startIdx - lookbackTotal;
  prevMid = (inHigh[i] + inLow[i]) / 2.0;
  i = i + 1;
  periodTotal = 0.0;
  periodError = 0.0;
  while (i < startIdx) {
    mid = (inHigh[i] + inLow[i]) / 2.0;
    range = inHigh[i] - inLow[i];
    raw = 0.0;
    if (range !== 0.0) {
      boxRatio = inVolume[i] / optInVolumeDivisor / range;
      if (boxRatio !== 0.0) {
        raw = (mid - prevMid) / boxRatio;
      }
    }
    prevMid = mid;
    i = i + 1;
    rawBuffer[rawBuffer_Idx] = raw;
    tempReal = periodTotal + raw;
    virtualTerm = tempReal - periodTotal;
    periodError += periodTotal - (tempReal - virtualTerm) + (raw - virtualTerm);
    periodTotal = tempReal;
    rawBuffer_Idx++;
    if (rawBuffer_Idx > maxIdx_rawBuffer) {
      rawBuffer_Idx = 0;
    }
  }
  outIdx = 0;
  while (i <= endIdx) {
    mid = (inHigh[i] + inLow[i]) / 2.0;
    range = inHigh[i] - inLow[i];
    raw = 0.0;
    if (range !== 0.0) {
      boxRatio = inVolume[i] / optInVolumeDivisor / range;
      if (boxRatio !== 0.0) {
        raw = (mid - prevMid) / boxRatio;
      }
    }
    prevMid = mid;
    i = i + 1;
    rawBuffer[rawBuffer_Idx] = raw;
    tempReal = periodTotal + raw;
    virtualTerm = tempReal - periodTotal;
    periodError += periodTotal - (tempReal - virtualTerm) + (raw - virtualTerm);
    periodTotal = tempReal;
    outReal[((outIdx * outStride) | 0)] = (periodTotal + periodError) / optInTimePeriod;
    rawBuffer_Idx++;
    if (rawBuffer_Idx > maxIdx_rawBuffer) {
      rawBuffer_Idx = 0;
    }
    trailingRaw = rawBuffer[rawBuffer_Idx];
    tempReal = periodTotal - trailingRaw;
    virtualTerm = tempReal - periodTotal;
    periodError += periodTotal - (tempReal - virtualTerm) - (trailingRaw + virtualTerm);
    periodTotal = tempReal;
    outIdx = outIdx + 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const capCb_rawBuffer = maxIdx_rawBuffer + 1;
  if (capCb_rawBuffer > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInVolumeDivisor = optInVolumeDivisor;
  sp.periodTotal = periodTotal;
  sp.periodError = periodError;
  sp.prevMid = prevMid;
  sp.rawBuffer_Idx = rawBuffer_Idx;
  sp.maxIdx_rawBuffer = maxIdx_rawBuffer;
  sp.cb_rawBuffer = rawBuffer;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function emvOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInVolumeDivisor: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): EmvStream {
  const sp = EmvStream.of();
  const retCode = emvOpenImpl(sp, core, inHigh, inLow, inVolume, startIdx, optInTimePeriod, optInVolumeDivisor, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('EMV openAndFill', inHigh.length, startIdx, emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core));
  }
  if (retCode === RetCode.BAD_PARAM && emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core) < 0) {
    throw rejectedParams('EMV openAndFill', PARAM_RANGES, optInTimePeriod, optInVolumeDivisor);
  }
  throw streamFailure('EMV openAndFill', retCode);
}

/** @internal */
export function emvOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inVolume: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInVolumeDivisor: number,
): EmvStream {
  const sp = EmvStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = emvOpenImpl(sp, core, inHigh, inLow, inVolume, startIdx, optInTimePeriod, optInVolumeDivisor, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('EMV open', inHigh.length, startIdx, emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core));
  }
  if (retCode === RetCode.BAD_PARAM && emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core) < 0) {
    throw rejectedParams('EMV open', PARAM_RANGES, optInTimePeriod, optInVolumeDivisor);
  }
  throw streamFailure('EMV open', retCode);
}

/** @internal */
export function emvOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  optInVolumeDivisor: number,
  core: Core = Core.DEFAULT,
): EmvStream {
  optInTimePeriod = requireInt32('EMV open', 'timePeriod', optInTimePeriod);
  optInVolumeDivisor = requireReal('EMV open', 'volumeDivisor', optInVolumeDivisor);
  requireArgument('EMV open', 'prices.high', inHigh);
  requireHistory('EMV open', 'prices.high', inHigh.length);
  requireArgument('EMV open', 'prices.low', inLow);
  requireArgument('EMV open', 'prices.volume', inVolume);
  requireHistoryLength('EMV open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('EMV open', 'prices.volume', inVolume.length, inHigh.length);
  return emvOpenInternal(core, float64(inHigh), float64(inLow), float64(inVolume), 0, optInTimePeriod, optInVolumeDivisor);
}

/** @internal */
export function emvOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  optInVolumeDivisor: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): EmvStream {
  optInTimePeriod = requireInt32('EMV openAndFill', 'timePeriod', optInTimePeriod);
  optInVolumeDivisor = requireReal('EMV openAndFill', 'volumeDivisor', optInVolumeDivisor);
  requireArgument('EMV openAndFill', 'prices.high', inHigh);
  requireHistory('EMV openAndFill', 'prices.high', inHigh.length);
  requireArgument('EMV openAndFill', 'prices.low', inLow);
  requireArgument('EMV openAndFill', 'prices.volume', inVolume);
  const guardLookback = emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core);
  if (guardLookback < 0) {
    throw rejectedParams('EMV openAndFill', PARAM_RANGES, optInTimePeriod, optInVolumeDivisor);
  }
  const guardOutLen = openFillCount('EMV openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('EMV openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('EMV openAndFill', 'prices.volume', inVolume.length, inHigh.length);
  requireOutput('EMV openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inVolumeF64 = float64(inVolume);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('EMV openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('EMV openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inVolumeF64.buffer && outReal.byteOffset === inVolumeF64.byteOffset) {
    throw sharedMemory('EMV openAndFill', 'outReal', 'prices.volume');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('EMV openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('EMV openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inVolumeF64)) {
    throw sharedMemory('EMV openAndFill', 'outReal', 'prices.volume');
  }
  return emvOpenAndFillInternal(core, inHighF64, inLowF64, inVolumeF64, 0, optInTimePeriod, optInVolumeDivisor, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live EMV stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link emv} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `volume`: Volume
 *   of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link EmvOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `emvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number, a parameter outside its range
 *   or histories of different lengths.
 *
 * @example
 * ```ts
 * import { emvOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const stream = emvOpen({ high, low, volume }, {
 *   timePeriod: 14,
 *   volumeDivisor: 10000,
 * });
 * const peeked = stream.peek(101.4, 99.1, 12345); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 12345); // the bar closes
 * ```
 */
export function emvOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: EmvOptions): EmvStream {
  requireArgument('EMV open', 'prices', prices);
  const o = emvOptionsOf('EMV open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInVolumeDivisor = orDefault(o.volumeDivisor, Core.REAL_DEFAULT);
  const core = coreOf('EMV open', o.core);
  return emvOpenPositional(prices.high, prices.low, prices.volume, optInTimePeriod, optInVolumeDivisor, core);
}

/**
 * {@link emvOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link emv}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `volume`: Volume
 *   of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link EmvOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link emv} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `emvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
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
 * import { emvOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const volume = Float64Array.from({ length: 252 }, (_, i) =>
 *   10000 + 100 * i + 30 * (i % 20 - 10) * (i % 20 - 10));
 * const { stream, begIdx, values } = emvOpenAndFill({ high, low, volume }, {
 *   timePeriod: 14,
 *   volumeDivisor: 10000,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function emvOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: EmvOptions): EmvResult & { stream: EmvStream } {
  requireArgument('EMV openAndFill', 'prices', prices);
  const o = emvOptionsOf('EMV openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInVolumeDivisor = orDefault(o.volumeDivisor, Core.REAL_DEFAULT);
  const core = coreOf('EMV openAndFill', o.core);
  const capacity = fillCapacity(emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core), prices.high, prices.low, prices.volume);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = emvOpenAndFillPositional(prices.high, prices.low, prices.volume, optInTimePeriod, optInVolumeDivisor, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
