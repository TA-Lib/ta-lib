// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, overlaps, requireArgument, requireHistory, requireHistoryLength, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { haLookbackPositional, haOptionsOf } from '../shared/ha.ts';
import type { HaOptions, HaResult } from '../shared/ha.ts';
import type { ha } from '../batch/ha.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live HA stream: one value per closed bar, bit-identical to {@link ha} over the
 * same series. Open it with {@link haOpen} or {@link haOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ha](https://ta-lib.org/functions/ha).
 */
export class HaStream {
  /** @internal */
  haOpen: number = 0;
  /** @internal */
  haClose: number = 0;
  /** @internal */
  cur_outHAOpen: number = 0;
  /** @internal */
  cur_outHAHigh: number = 0;
  /** @internal */
  cur_outHALow: number = 0;
  /** @internal */
  cur_outHAClose: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): HaStream {
    return new HaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ha} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('HA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link HaOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(open: number, high: number, low: number, close: number, out?: HaOut): HaOut {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || (out !== undefined && (typeof out !== 'object' || out === null)) || !isNumber(open) || !isNumber(high) || !isNumber(low) || !isNumber(close)) {
      return haUpdateEvent(this, open, high, low, close, out);
    }
    haStepImpl(this, open, high, low, close);
    this.left = left - 1;
    if (out === undefined) {
      out = new HaOut();
    }
    out.outHaOpen = this.cur_outHAOpen;
    out.outHaHigh = this.cur_outHAHigh;
    out.outHaLow = this.cur_outHALow;
    out.outHaClose = this.cur_outHAClose;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link HaOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(open: number, high: number, low: number, close: number, out?: HaOut): HaOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('HA peek', 'HaOut');
    }
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('HA peek', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inOpen = open;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let haHigh = 0;
    let haLow = 0;
    let tempOpen = 0;
    let tempHigh = 0;
    let tempLow = 0;
    let tempClose = 0;
    let cur_outHAClose = 0;
    let cur_outHAHigh = 0;
    let cur_outHALow = 0;
    let cur_outHAOpen = 0;
    let haClose = sp.haClose;
    let haOpen = sp.haOpen;
    /* Every price of the bar is read into a local before any output is
     * written, which is what lets an output alias any input: at startIdx 0
     * the store lands on the very slot the high and low were just read from.
     */
    tempOpen = inOpen;
    tempHigh = inHigh;
    tempLow = inLow;
    tempClose = inClose;
    haOpen = (haOpen + haClose) / 2.0;
    haClose = (tempOpen + tempHigh + tempLow + tempClose) / 4.0;
    haHigh = tempHigh;
    if (haOpen > haHigh) {
      haHigh = haOpen;
    }
    if (haClose > haHigh) {
      haHigh = haClose;
    }
    haLow = tempLow;
    if (haOpen < haLow) {
      haLow = haOpen;
    }
    if (haClose < haLow) {
      haLow = haClose;
    }
    cur_outHAOpen = haOpen;
    cur_outHAHigh = haHigh;
    cur_outHALow = haLow;
    cur_outHAClose = haClose;
    if (out === undefined) {
      out = new HaOut();
    }
    out.outHaOpen = cur_outHAOpen;
    out.outHaHigh = cur_outHAHigh;
    out.outHaLow = cur_outHALow;
    out.outHaClose = cur_outHAClose;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link HaOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: HaOut): HaOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('HA value', 'HaOut');
    }
    if (out === undefined) {
      out = new HaOut();
    }
    out.outHaOpen = this.cur_outHAOpen;
    out.outHaHigh = this.cur_outHAHigh;
    out.outHaLow = this.cur_outHALow;
    out.outHaClose = this.cur_outHAClose;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): HaStream {
    const c = new HaStream();
    c.haOpen = this.haOpen;
    c.haClose = this.haClose;
    c.cur_outHAOpen = this.cur_outHAOpen;
    c.cur_outHAHigh = this.cur_outHAHigh;
    c.cur_outHALow = this.cur_outHALow;
    c.cur_outHAClose = this.cur_outHAClose;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

/**
 * The outputs of one HA bar, as `update`, `peek` and `value` return them. Passed
 * back to one of them, it is filled and returned again, so no result object is
 * created; it holds its values until the next call that writes it. A new one holds
 * `NaN`.
 */
export class HaOut {
  /** Heikin-Ashi open. */
  outHaOpen: number = NaN;
  /** Heikin-Ashi high. */
  outHaHigh: number = NaN;
  /** Heikin-Ashi low. */
  outHaLow: number = NaN;
  /** Heikin-Ashi close. */
  outHaClose: number = NaN;
}

function haUpdateEvent(sp: HaStream, open: number, high: number, low: number, close: number, out?: HaOut): HaOut {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('HA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (out !== undefined && (typeof out !== 'object' || out === null)) {
    throw badSink('HA update', 'HaOut');
  }
  if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
    throw nonFiniteBar('HA update', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
  }
  haStepImpl(sp, open, high, low, close);
  sp.left--;
  if (out === undefined) {
    out = new HaOut();
  }
  out.outHaOpen = sp.cur_outHAOpen;
  out.outHaHigh = sp.cur_outHAHigh;
  out.outHaLow = sp.cur_outHALow;
  out.outHaClose = sp.cur_outHAClose;
  return out;
}

function haStepImpl(sp: HaStream, inOpen: number, inHigh: number, inLow: number, inClose: number): void {
  const haOpen = (sp.haOpen + sp.haClose) / 2.0;
  sp.haOpen = haOpen;
  const haClose = (inOpen + inHigh + inLow + inClose) / 4.0;
  sp.haClose = haClose;
  let haHigh = inHigh;
  if (haOpen > inHigh) {
    haHigh = haOpen;
  }
  if (haClose > haHigh) {
    haHigh = haClose;
  }
  let haLow = inLow;
  if (haOpen < inLow) {
    haLow = haOpen;
  }
  if (haClose < haLow) {
    haLow = haClose;
  }
  sp.cur_outHAOpen = haOpen;
  sp.cur_outHAHigh = haHigh;
  sp.cur_outHALow = haLow;
  sp.cur_outHAClose = haClose;
}

function haOpenImpl(
  sp: HaStream,
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outHAOpen: Float64Array,
  outHAHigh: Float64Array,
  outHALow: Float64Array,
  outHAClose: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let haOpen = 0;
  let haClose = 0;
  let haHigh = 0;
  let haLow = 0;
  let tempOpen = 0;
  let tempHigh = 0;
  let tempLow = 0;
  let tempClose = 0;
  const historyLen = inOpen.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inHigh.length !== inOpen.length || inLow.length !== inOpen.length || inClose.length !== inOpen.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = haLookbackPositional(core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The summation order ((O+H)+L)+C is the bit-exactness contract with every
   * external implementation of this indicator. TA_AVGPRICE is documented as
   * the same quantity but sums ((H+L)+C)+O, which is a different double on
   * some bars; the two are deliberately not unified.
   */
  today = startIdx - lookbackTotal;
  haOpen = (inOpen[today] + inClose[today]) / 2.0;
  haClose = (inOpen[today] + inHigh[today] + inLow[today] + inClose[today]) / 4.0;
  today += 1;
  /* Skip the unstable period. */
  i = lookbackTotal;
  while (i !== 0) {
    /* haOpen consumes the PREVIOUS candle on both sides of the midpoint, so
     * it must advance before haClose is overwritten. Swapping these two
     * still yields a plausible smoothed series.
     */
    haOpen = (haOpen + haClose) / 2.0;
    haClose = (inOpen[today] + inHigh[today] + inLow[today] + inClose[today]) / 4.0;
    today += 1;
    i -= 1;
  }
  tempHigh = inHigh[startIdx];
  tempLow = inLow[startIdx];
  /* The three-way extremum is spelled with plain comparisons, never the
   * max/min builtins: C's macros return their SECOND operand on a tie and
   * Rust's and Java's builtins do not, so a bar of signed zeros
   * emits different bytes per backend and the cross-language gate compares
   * bytes. Measured on (O,H,L,C) = (-0.0, +0.0, -0.0, -0.0).
   */
  haHigh = tempHigh;
  if (haOpen > haHigh) {
    haHigh = haOpen;
  }
  if (haClose > haHigh) {
    haHigh = haClose;
  }
  haLow = tempLow;
  if (haOpen < haLow) {
    haLow = haOpen;
  }
  if (haClose < haLow) {
    haLow = haClose;
  }
  outHAOpen[((0 * outStride) | 0)] = haOpen;
  outHAHigh[((0 * outStride) | 0)] = haHigh;
  outHALow[((0 * outStride) | 0)] = haLow;
  outHAClose[((0 * outStride) | 0)] = haClose;
  outIdx = 1;
  while (today <= endIdx) {
    /* Every price of the bar is read into a local before any output is
     * written, which is what lets an output alias any input: at startIdx 0
     * the store lands on the very slot the high and low were just read from.
     */
    tempOpen = inOpen[today];
    tempHigh = inHigh[today];
    tempLow = inLow[today];
    tempClose = inClose[today];
    haOpen = (haOpen + haClose) / 2.0;
    haClose = (tempOpen + tempHigh + tempLow + tempClose) / 4.0;
    haHigh = tempHigh;
    if (haOpen > haHigh) {
      haHigh = haOpen;
    }
    if (haClose > haHigh) {
      haHigh = haClose;
    }
    haLow = tempLow;
    if (haOpen < haLow) {
      haLow = haOpen;
    }
    if (haClose < haLow) {
      haLow = haClose;
    }
    outHAOpen[((outIdx * outStride) | 0)] = haOpen;
    outHAHigh[((outIdx * outStride) | 0)] = haHigh;
    outHALow[((outIdx * outStride) | 0)] = haLow;
    outHAClose[((outIdx * outStride) | 0)] = haClose;
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.haOpen = haOpen;
  sp.haClose = haClose;
  sp.cur_outHAOpen = outHAOpen[(outNBElement.value - 1) * outStride];
  sp.cur_outHAHigh = outHAHigh[(outNBElement.value - 1) * outStride];
  sp.cur_outHALow = outHALow[(outNBElement.value - 1) * outStride];
  sp.cur_outHAClose = outHAClose[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function haOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outHAOpen: Float64Array,
  outHAHigh: Float64Array,
  outHALow: Float64Array,
  outHAClose: Float64Array,
): HaStream {
  const sp = HaStream.of();
  const retCode = haOpenImpl(sp, core, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outHAOpen, outHAHigh, outHALow, outHAClose, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HA openAndFill', inOpen.length, startIdx, haLookbackPositional(core));
  }
  throw streamFailure('HA openAndFill', retCode);
}

/** @internal */
export function haOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
): HaStream {
  const sp = HaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outHAOpen = new Float64Array(1);
  const sink_outHAHigh = new Float64Array(1);
  const sink_outHALow = new Float64Array(1);
  const sink_outHAClose = new Float64Array(1);
  const retCode = haOpenImpl(sp, core, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, sink_outHAOpen, sink_outHAHigh, sink_outHALow, sink_outHAClose, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('HA open', inOpen.length, startIdx, haLookbackPositional(core));
  }
  throw streamFailure('HA open', retCode);
}

/** @internal */
export function haOpenPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): HaStream {
  requireArgument('HA open', 'prices.open', inOpen);
  requireHistory('HA open', 'prices.open', inOpen.length);
  requireArgument('HA open', 'prices.high', inHigh);
  requireArgument('HA open', 'prices.low', inLow);
  requireArgument('HA open', 'prices.close', inClose);
  requireHistoryLength('HA open', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('HA open', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('HA open', 'prices.close', inClose.length, inOpen.length);
  return haOpenInternal(core, float64(inOpen), float64(inHigh), float64(inLow), float64(inClose), 0);
}

/** @internal */
export function haOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outHAOpen: Float64Array,
  outHAHigh: Float64Array,
  outHALow: Float64Array,
  outHAClose: Float64Array,
  core: Core = Core.DEFAULT,
): HaStream {
  requireArgument('HA openAndFill', 'prices.open', inOpen);
  requireHistory('HA openAndFill', 'prices.open', inOpen.length);
  requireArgument('HA openAndFill', 'prices.high', inHigh);
  requireArgument('HA openAndFill', 'prices.low', inLow);
  requireArgument('HA openAndFill', 'prices.close', inClose);
  const guardOutLen = openFillCount('HA openAndFill', inOpen.length, haLookbackPositional(core));
  requireHistoryLength('HA openAndFill', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('HA openAndFill', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('HA openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('HA openAndFill', 'outHaOpen', outHAOpen, guardOutLen, Float64Array);
  requireOutput('HA openAndFill', 'outHaHigh', outHAHigh, guardOutLen, Float64Array);
  requireOutput('HA openAndFill', 'outHaLow', outHALow, guardOutLen, Float64Array);
  requireOutput('HA openAndFill', 'outHaClose', outHAClose, guardOutLen, Float64Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outHAOpen.buffer === inOpenF64.buffer && outHAOpen.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'prices.open');
  }
  if (outHAOpen.buffer === inHighF64.buffer && outHAOpen.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'prices.high');
  }
  if (outHAOpen.buffer === inLowF64.buffer && outHAOpen.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'prices.low');
  }
  if (outHAOpen.buffer === inCloseF64.buffer && outHAOpen.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'prices.close');
  }
  if (outHAHigh.buffer === inOpenF64.buffer && outHAHigh.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'prices.open');
  }
  if (outHAHigh.buffer === inHighF64.buffer && outHAHigh.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'prices.high');
  }
  if (outHAHigh.buffer === inLowF64.buffer && outHAHigh.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'prices.low');
  }
  if (outHAHigh.buffer === inCloseF64.buffer && outHAHigh.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'prices.close');
  }
  if (outHALow.buffer === inOpenF64.buffer && outHALow.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'prices.open');
  }
  if (outHALow.buffer === inHighF64.buffer && outHALow.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'prices.high');
  }
  if (outHALow.buffer === inLowF64.buffer && outHALow.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'prices.low');
  }
  if (outHALow.buffer === inCloseF64.buffer && outHALow.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'prices.close');
  }
  if (outHAClose.buffer === inOpenF64.buffer && outHAClose.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaClose', 'prices.open');
  }
  if (outHAClose.buffer === inHighF64.buffer && outHAClose.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaClose', 'prices.high');
  }
  if (outHAClose.buffer === inLowF64.buffer && outHAClose.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaClose', 'prices.low');
  }
  if (outHAClose.buffer === inCloseF64.buffer && outHAClose.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaClose', 'prices.close');
  }
  if (outHAOpen.buffer === outHAHigh.buffer && outHAOpen.byteOffset === outHAHigh.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'outHaHigh');
  }
  if (outHAOpen.buffer === outHALow.buffer && outHAOpen.byteOffset === outHALow.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'outHaLow');
  }
  if (outHAOpen.buffer === outHAClose.buffer && outHAOpen.byteOffset === outHAClose.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'outHaClose');
  }
  if (outHAHigh.buffer === outHALow.buffer && outHAHigh.byteOffset === outHALow.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'outHaLow');
  }
  if (outHAHigh.buffer === outHAClose.buffer && outHAHigh.byteOffset === outHAClose.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'outHaClose');
  }
  if (outHALow.buffer === outHAClose.buffer && outHALow.byteOffset === outHAClose.byteOffset) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'outHaClose');
  }
  if (guardOutLen > 0 && overlaps(outHAOpen, inOpenF64)) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outHAOpen, inHighF64)) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outHAOpen, inLowF64)) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outHAOpen, inCloseF64)) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outHAHigh, inOpenF64)) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outHAHigh, inHighF64)) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outHAHigh, inLowF64)) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outHAHigh, inCloseF64)) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outHALow, inOpenF64)) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outHALow, inHighF64)) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outHALow, inLowF64)) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outHALow, inCloseF64)) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outHAClose, inOpenF64)) {
    throw sharedMemory('HA openAndFill', 'outHaClose', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outHAClose, inHighF64)) {
    throw sharedMemory('HA openAndFill', 'outHaClose', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outHAClose, inLowF64)) {
    throw sharedMemory('HA openAndFill', 'outHaClose', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outHAClose, inCloseF64)) {
    throw sharedMemory('HA openAndFill', 'outHaClose', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outHAOpen, outHAHigh)) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'outHaHigh');
  }
  if (guardOutLen > 0 && overlaps(outHAOpen, outHALow)) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'outHaLow');
  }
  if (guardOutLen > 0 && overlaps(outHAOpen, outHAClose)) {
    throw sharedMemory('HA openAndFill', 'outHaOpen', 'outHaClose');
  }
  if (guardOutLen > 0 && overlaps(outHAHigh, outHALow)) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'outHaLow');
  }
  if (guardOutLen > 0 && overlaps(outHAHigh, outHAClose)) {
    throw sharedMemory('HA openAndFill', 'outHaHigh', 'outHaClose');
  }
  if (guardOutLen > 0 && overlaps(outHALow, outHAClose)) {
    throw sharedMemory('HA openAndFill', 'outHaLow', 'outHaClose');
  }
  return haOpenAndFillInternal(core, inOpenF64, inHighF64, inLowF64, inCloseF64, 0, new MInteger(), new MInteger(), outHAOpen, outHAHigh, outHALow, outHAClose);
}

/**
 * Opens a live HA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link ha} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link HaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `haLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or histories of different lengths.
 *
 * @example
 * ```ts
 * import { haOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = haOpen({ open, high, low, close });
 * const peeked = stream.peek(100.2, 101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function haOpen(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: HaOptions): HaStream {
  requireArgument('HA open', 'prices', prices);
  const o = haOptionsOf('HA open', options);
  const core = coreOf('HA open', o.core);
  return haOpenPositional(prices.open, prices.high, prices.low, prices.close, core);
}

/**
 * {@link haOpen} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link ha}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link HaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ha} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `haLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, histories of different lengths or
 *   a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { haOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outHaOpen,
 *   outHaHigh,
 *   outHaLow,
 *   outHaClose,
 * } = haOpenAndFill({ open, high, low, close });
 * // outHaOpen[k] is the value at bar begIdx + k
 * ```
 */
export function haOpenAndFill(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: HaOptions): HaResult & { stream: HaStream } {
  requireArgument('HA openAndFill', 'prices', prices);
  const o = haOptionsOf('HA openAndFill', options);
  const core = coreOf('HA openAndFill', o.core);
  const capacity = fillCapacity(haLookbackPositional(core), prices.open, prices.high, prices.low, prices.close);
  const outHAOpen = o.outHaOpen === undefined ? new Float64Array(capacity) : o.outHaOpen;
  const outHAHigh = o.outHaHigh === undefined ? new Float64Array(capacity) : o.outHaHigh;
  const outHALow = o.outHaLow === undefined ? new Float64Array(capacity) : o.outHaLow;
  const outHAClose = o.outHaClose === undefined ? new Float64Array(capacity) : o.outHaClose;
  const stream = haOpenAndFillPositional(prices.open, prices.high, prices.low, prices.close, outHAOpen, outHAHigh, outHALow, outHAClose, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outHaOpen: range.count === outHAOpen.length ? outHAOpen : outHAOpen.subarray(0, range.count), outHaHigh: range.count === outHAHigh.length ? outHAHigh : outHAHigh.subarray(0, range.count), outHaLow: range.count === outHALow.length ? outHALow : outHALow.subarray(0, range.count), outHaClose: range.count === outHAClose.length ? outHAClose : outHAClose.subarray(0, range.count) };
}
