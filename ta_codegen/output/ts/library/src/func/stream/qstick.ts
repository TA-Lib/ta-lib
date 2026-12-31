// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, qstickLookbackPositional, qstickOptionsOf } from '../shared/qstick.ts';
import type { QstickOptions, QstickResult } from '../shared/qstick.ts';
import type { qstick } from '../batch/qstick.ts';

/**** Streaming API *****/

/* Using qstick_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live QSTICK stream: one value per closed bar, bit-identical to {@link qstick}
 * over the same series. Open it with {@link qstickOpen} or
 * {@link qstickOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/qstick](https://ta-lib.org/functions/qstick).
 */
export class QstickStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  periodTotal: number = 0;
  /** @internal */
  periodReal: number = 0;
  /** @internal */
  lookbackTotal: number = 0;
  /** @internal */
  resumIntervalMask: number = 0;
  /** @internal */
  advancedCount: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_derived: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  // The count `update` cannot take its fast path at, `left` bars from now: the
  // step to it lands on a re-sum, or it is the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): QstickStream {
    return new QstickStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link qstick} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('QSTICK advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.advancedCount++;
    if (this.outRangeBegIdx + this.nextEvent <= Core.INDEX_MAX) {
      this.nextEvent++;
    } else {
      this.left--;
    }
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(open: number, close: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(open) || !isNumber(close)) {
      return +qstickUpdateEvent(this, open, close);
    }
    const body = close - open;
    const ring_trailingIdx_derived = this.ring_trailingIdx_derived;
    const sum = this.periodTotal + (body - ring_trailingIdx_derived[this.ringPos_trailingIdx]);
    this.periodTotal = sum;
    const cur_outReal = this.optInTimePeriod === 1 ? body : sum / this.periodReal;
    this.cur_outReal = cur_outReal;
    const ringPosL_trailingIdx = this.ringPos_trailingIdx;
    ring_trailingIdx_derived[ringPosL_trailingIdx] = body;
    const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
    this.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - this.ringCap_trailingIdx) >> 31);
    this.left = left - 1;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(open: number, close: number): number {
    if (!Number.isFinite(open) || !Number.isFinite(close)) {
      throw nonFiniteBar('QSTICK peek', !Number.isFinite(open) ? 'open' : 'close');
    }
    const sp = this;
    const inOpen = open;
    const inClose = close;
    let sum = 0;
    let body = 0;
    let cur_outReal = 0;
    let periodTotal = sp.periodTotal;
    body = (inClose - inOpen);
    sum = periodTotal + (body - sp.ring_trailingIdx_derived[sp.ringPos_trailingIdx]);
    cur_outReal = (sp.optInTimePeriod === 1) ? body : sum / sp.periodReal;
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
  clone(): QstickStream {
    const c = new QstickStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.periodTotal = this.periodTotal;
    c.periodReal = this.periodReal;
    c.lookbackTotal = this.lookbackTotal;
    c.resumIntervalMask = this.resumIntervalMask;
    c.advancedCount = this.advancedCount;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_derived = this.ring_trailingIdx_derived.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function qstickRunEvents(sp: QstickStream): void {
  const count = sp.nextEvent - sp.left;
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (((count - sp.advancedCount) & sp.resumIntervalMask) === 0) {
    sp.periodTotal = qstickRefresh(sp);
  }
  const next = count + ((sp.advancedCount - count - 1) & sp.resumIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  sp.nextEvent = nextEvent;
  sp.left = nextEvent - count;
}

function qstickUpdateEvent(sp: QstickStream, open: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('QSTICK update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(open) || !Number.isFinite(close)) {
    throw nonFiniteBar('QSTICK update', !Number.isFinite(open) ? 'open' : 'close');
  }
  qstickStepImpl(sp, open, close);
  sp.left--;
  qstickRunEvents(sp);
  return sp.cur_outReal;
}

function qstickRefresh(sp: QstickStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = 0.0;
  t1 = 0.0;
  t2 = 0.0;
  t3 = sp.ring_trailingIdx_derived[sp.ringPos_trailingIdx];
  for (j = sp.lookbackTotal; j >= 1; j -= 1) {
    tempReal = t0 + sp.ring_trailingIdx_derived[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function qstickStepImpl(sp: QstickStream, inOpen: number, inClose: number): void {
  const body = inClose - inOpen;
  const ring_trailingIdx_derived = sp.ring_trailingIdx_derived;
  const sum = sp.periodTotal + (body - ring_trailingIdx_derived[sp.ringPos_trailingIdx]);
  sp.periodTotal = sum;
  const cur_outReal = sp.optInTimePeriod === 1 ? body : sum / sp.periodReal;
  sp.cur_outReal = cur_outReal;
  const ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  ring_trailingIdx_derived[ringPosL_trailingIdx] = body;
  const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
  sp.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - sp.ringCap_trailingIdx) >> 31);
}

function qstickOpenImpl(
  sp: QstickStream,
  inOpen: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let periodTotal = 0;
  let sum = 0;
  let body = 0;
  let tempReal = 0;
  let periodReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let i = 0;
  let j = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let resumInterval = 0;
  let barsUntilResum = 0;
  const historyLen = inOpen.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inClose.length !== inOpen.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  periodReal = optInTimePeriod;
  resumInterval = 4096;
  while (resumInterval < ((32 * optInTimePeriod) | 0)) {
    resumInterval <<= 1;
  }
  periodTotal = 0.0;
  trailingIdx = startIdx - lookbackTotal;
  i = trailingIdx;
  while (i <= startIdx) {
    periodTotal += (inClose[i] - inOpen[i]);
    i = i + 1;
  }
  outIdx = 0;
  body = (inClose[startIdx] - inOpen[startIdx]);
  outReal[((outIdx * outStride) | 0)] = (optInTimePeriod === 1) ? body : periodTotal / periodReal;
  outIdx += 1;
  barsUntilResum = resumInterval;
  /* A stream never runs in place: read the leaving value at its step, and
   * re-sum from the bars before i.
   */
  while (i <= endIdx) {
    barsUntilResum -= 1;
    if (barsUntilResum <= 0) {
      barsUntilResum = resumInterval;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = (inClose[trailingIdx] - inOpen[trailingIdx]);
      for (j = i - lookbackTotal; j < i; j += 1) {
        tempReal = t0 + (inClose[j] - inOpen[j]);
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      periodTotal = t0 + t1 + (t2 + t3);
    }
    body = (inClose[i] - inOpen[i]);
    sum = periodTotal + (body - (inClose[trailingIdx] - inOpen[trailingIdx]));
    periodTotal = sum;
    i = i + 1;
    trailingIdx = trailingIdx + 1;
    outReal[((outIdx * outStride) | 0)] = (optInTimePeriod === 1) ? body : sum / periodReal;
    outIdx += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const cap_trailingIdx = i - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen || cap_trailingIdx < lookbackTotal) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_derived = new Float64Array(allocN_trailingIdx);
  for (let fillJ = historyLen - cap_trailingIdx; fillJ < historyLen; fillJ++) {
    capRing_trailingIdx_derived[fillJ - (historyLen - cap_trailingIdx)] = (inClose[fillJ] - inOpen[fillJ]);
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.periodTotal = periodTotal;
  sp.periodReal = periodReal;
  sp.lookbackTotal = lookbackTotal;
  sp.resumIntervalMask = (resumInterval - 1) | 0;
  sp.advancedCount = 0;
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_derived = capRing_trailingIdx_derived;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function qstickOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): QstickStream {
  const sp = QstickStream.of();
  const retCode = qstickOpenImpl(sp, inOpen, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    qstickRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('QSTICK openAndFill', inOpen.length, startIdx, qstickLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && qstickLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('QSTICK openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('QSTICK openAndFill', retCode);
}

/** @internal */
export function qstickOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): QstickStream {
  const sp = QstickStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = qstickOpenImpl(sp, inOpen, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    qstickRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('QSTICK open', inOpen.length, startIdx, qstickLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && qstickLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('QSTICK open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('QSTICK open', retCode);
}

/** @internal */
export function qstickOpenPositional(
  inOpen: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): QstickStream {
  optInTimePeriod = requireInt32('QSTICK open', 'timePeriod', optInTimePeriod);
  requireArgument('QSTICK open', 'prices.open', inOpen);
  requireHistory('QSTICK open', 'prices.open', inOpen.length);
  requireArgument('QSTICK open', 'prices.close', inClose);
  requireHistoryLength('QSTICK open', 'prices.close', inClose.length, inOpen.length);
  return qstickOpenInternal(core, float64(inOpen), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function qstickOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): QstickStream {
  optInTimePeriod = requireInt32('QSTICK openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('QSTICK openAndFill', 'prices.open', inOpen);
  requireHistory('QSTICK openAndFill', 'prices.open', inOpen.length);
  requireArgument('QSTICK openAndFill', 'prices.close', inClose);
  const guardLookback = qstickLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('QSTICK openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('QSTICK openAndFill', inOpen.length, guardLookback);
  requireHistoryLength('QSTICK openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('QSTICK openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inOpenF64 = float64(inOpen);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inOpenF64.buffer && outReal.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('QSTICK openAndFill', 'outReal', 'prices.open');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('QSTICK openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inOpenF64)) {
    throw sharedMemory('QSTICK openAndFill', 'outReal', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('QSTICK openAndFill', 'outReal', 'prices.close');
  }
  return qstickOpenAndFillInternal(core, inOpenF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live QSTICK stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link qstick} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link QstickOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `qstickLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or histories of different
 *   lengths.
 *
 * @example
 * ```ts
 * import { qstickOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = qstickOpen({ open, close }, { timePeriod: 10 });
 * const peeked = stream.peek(100.2, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 100.9); // the bar closes
 * ```
 */
export function qstickOpen(prices: { open: ArrayLike<number>; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: QstickOptions): QstickStream {
  requireArgument('QSTICK open', 'prices', prices);
  const o = qstickOptionsOf('QSTICK open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('QSTICK open', o.core);
  return qstickOpenPositional(prices.open, prices.close, optInTimePeriod, core);
}

/**
 * {@link qstickOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link qstick}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link QstickOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link qstick} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `qstickLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range, histories of different lengths
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { qstickOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = qstickOpenAndFill({ open, close }, {
 *   timePeriod: 10,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function qstickOpenAndFill(prices: { open: ArrayLike<number>; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: QstickOptions): QstickResult & { stream: QstickStream } {
  requireArgument('QSTICK openAndFill', 'prices', prices);
  const o = qstickOptionsOf('QSTICK openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('QSTICK openAndFill', o.core);
  const capacity = fillCapacity(qstickLookbackPositional(optInTimePeriod, core), prices.open, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = qstickOpenAndFillPositional(prices.open, prices.close, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
