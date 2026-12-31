// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { RviStream, rviOpenAndFillInternal } from '../stream/rvi.ts';
import { PARAM_RANGES, rvirLookbackPositional, rvirOptionsOf } from '../shared/rvir.ts';
import type { RvirOptions, RvirResult } from '../shared/rvir.ts';
import type { rvir } from '../batch/rvir.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live RVIR stream: one value per closed bar, bit-identical to {@link rvir} over
 * the same series. Open it with {@link rvirOpen} or {@link rvirOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/rvir](https://ta-lib.org/functions/rvir).
 */
export class RvirStream {
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  sub0!: RviStream;
  /** @internal */
  sub1!: RviStream;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): RvirStream {
    return new RvirStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link rvir} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('RVIR advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number): number {
    const isNumber = finite;
    const left = this.left;
    if (left <= 0 || !isNumber(high) || !isNumber(low)) {
      return +rvirUpdateEvent(this, high, low);
    }
    const cur_tempHigh = this.sub0.step(high);
    const cur_outReal = this.sub1.step(low);
    const cur_outReal_ = 0.5 * (cur_tempHigh + cur_outReal);
    this.cur_outReal = cur_outReal_;
    this.left = left - 1;
    return cur_outReal_;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low)) {
      throw nonFiniteBar('RVIR peek', !Number.isFinite(high) ? 'high' : 'low');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    let cur_tempHigh = 0;
    let cur_outReal = 0;
    cur_tempHigh = sp.sub0.peek(inHigh);
    cur_outReal = sp.sub1.peek(inLow);
    cur_outReal = 0.5 * (cur_tempHigh + cur_outReal);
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
  clone(): RvirStream {
    const c = new RvirStream();
    c.cur_outReal = this.cur_outReal;
    c.sub0 = this.sub0.clone();
    c.sub1 = this.sub1.clone();
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function rvirUpdateEvent(sp: RvirStream, high: number, low: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('RVIR update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(high) || !Number.isFinite(low)) {
    throw nonFiniteBar('RVIR update', !Number.isFinite(high) ? 'high' : 'low');
  }
  rvirStepImpl(sp, high, low);
  sp.left--;
  return sp.cur_outReal;
}

function rvirStepImpl(sp: RvirStream, inHigh: number, inLow: number): void {
  const cur_tempHigh = sp.sub0.step(inHigh);
  const cur_outReal = sp.sub1.step(inLow);
  sp.cur_outReal = 0.5 * (cur_tempHigh + cur_outReal);
}

function rvirOpenImpl(
  sp: RvirStream,
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let tempHigh!: Float64Array;
  let i = 0;
  let lookbackTotal = 0;
  const tempBegIdx = new MInteger();
  const tempNbElement = new MInteger();
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInStdDevPeriod === Core.INTEGER_DEFAULT) {
    optInStdDevPeriod = 10;
  } else if (optInStdDevPeriod < 2 || optInStdDevPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < rvirLookbackPositional(optInTimePeriod, optInStdDevPeriod, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outReal = outStride === 1 ? outReal : new Float64Array(historyLen);
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = rvirLookbackPositional(optInTimePeriod, optInStdDevPeriod, core);
  /* Nothing is allocated and no input is read when the range cannot produce a
   * value, so a caller-supplied input that stops short of endIdx is never
   * read past its end (kc.c).
   */
  if (lookbackTotal > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Each leg is the shipped TA_RVI over this range, entered at the same
   * startIdx: same function, same parameters, same lookback, so the two
   * outputs are aligned bar for bar with no anchor to reconcile.
   *
   * Two calls rather than one fused loop. The fused body is expressible --
   * two copies of TA_RVI's state driven by one bar cursor -- but it carries
   * two window-start cursors, and the streaming analyzer accepts exactly one
   * ("extrema automaton: expected exactly one window-start variable"), so
   * fusing would cost this function the streaming tier. Composing keeps it,
   * for the reason KC's legs do: each leg streams as itself.
   */
  tempHigh = new Float64Array(endIdx - startIdx + 1);
  /* Either input may be aliased onto outReal. Both legs are safe against that
   * for TA_RVI's own reason -- its write index trails its read index by the
   * lookback and never overtakes it -- so the order of the two calls is an
   * implementation detail, not what makes the aliasing safe. Swapping them
   * leaves every value identical, which is why the aliasing test earns its
   * keep against the scratch buffer's extent rather than against this order.
   */
  const sub0 = rviOpenAndFillInternal(core, inHigh, startIdx, optInTimePeriod, optInStdDevPeriod, tempBegIdx, tempNbElement, tempHigh);
  const sub1 = rviOpenAndFillInternal(core, inLow, startIdx, optInTimePeriod, optInStdDevPeriod, outBegIdx, outNBElement, sc_outReal);
  /* Each leg has already resolved its own zero-total case to TA_RVI's neutral
   * 50 before the average is taken, so a tie in one series never drags the
   * other. Scaling by one half is exact, so the spelling of the average is
   * not a variant: 0.5*(a+b) is one rounding of a+b, as are (a+b)/2 and
   * 0.5*a + 0.5*b.
   */
  for (i = 0; i < outNBElement.value; i += 1) {
    sc_outReal[i] = 0.5 * (tempHigh[i] + sc_outReal[i]);
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.sub0 = sub0;
  sp.sub1 = sub1;
  sp.cur_outReal = sc_outReal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function rvirOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RvirStream {
  const sp = RvirStream.of();
  const retCode = rvirOpenImpl(sp, core, inHigh, inLow, startIdx, optInTimePeriod, optInStdDevPeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RVIR openAndFill', inHigh.length, startIdx, rvirLookbackPositional(optInTimePeriod, optInStdDevPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rvirLookbackPositional(optInTimePeriod, optInStdDevPeriod, core) < 0) {
    throw rejectedParams('RVIR openAndFill', PARAM_RANGES, optInTimePeriod, optInStdDevPeriod);
  }
  throw streamFailure('RVIR openAndFill', retCode);
}

/** @internal */
export function rvirOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
): RvirStream {
  const sp = RvirStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = rvirOpenImpl(sp, core, inHigh, inLow, startIdx, optInTimePeriod, optInStdDevPeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RVIR open', inHigh.length, startIdx, rvirLookbackPositional(optInTimePeriod, optInStdDevPeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rvirLookbackPositional(optInTimePeriod, optInStdDevPeriod, core) < 0) {
    throw rejectedParams('RVIR open', PARAM_RANGES, optInTimePeriod, optInStdDevPeriod);
  }
  throw streamFailure('RVIR open', retCode);
}

/** @internal */
export function rvirOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
  core: Core = Core.DEFAULT,
): RvirStream {
  optInTimePeriod = requireInt32('RVIR open', 'timePeriod', optInTimePeriod);
  optInStdDevPeriod = requireInt32('RVIR open', 'stdDevPeriod', optInStdDevPeriod);
  requireArgument('RVIR open', 'prices.high', inHigh);
  requireHistory('RVIR open', 'prices.high', inHigh.length);
  requireArgument('RVIR open', 'prices.low', inLow);
  requireHistoryLength('RVIR open', 'prices.low', inLow.length, inHigh.length);
  return rvirOpenInternal(core, float64(inHigh), float64(inLow), 0, optInTimePeriod, optInStdDevPeriod);
}

/** @internal */
export function rvirOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  optInStdDevPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): RvirStream {
  optInTimePeriod = requireInt32('RVIR openAndFill', 'timePeriod', optInTimePeriod);
  optInStdDevPeriod = requireInt32('RVIR openAndFill', 'stdDevPeriod', optInStdDevPeriod);
  requireArgument('RVIR openAndFill', 'prices.high', inHigh);
  requireHistory('RVIR openAndFill', 'prices.high', inHigh.length);
  requireArgument('RVIR openAndFill', 'prices.low', inLow);
  const guardLookback = rvirLookbackPositional(optInTimePeriod, optInStdDevPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('RVIR openAndFill', PARAM_RANGES, optInTimePeriod, optInStdDevPeriod);
  }
  const guardOutLen = openFillCount('RVIR openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('RVIR openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireOutput('RVIR openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('RVIR openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('RVIR openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('RVIR openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('RVIR openAndFill', 'outReal', 'prices.low');
  }
  return rvirOpenAndFillInternal(core, inHighF64, inLowF64, 0, optInTimePeriod, optInStdDevPeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live RVIR stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link rvir} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RvirOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rvirLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { rvirOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const stream = rvirOpen({ high, low }, { timePeriod: 14, stdDevPeriod: 10 });
 * const peeked = stream.peek(101.4, 99.1); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1); // the bar closes
 * ```
 */
export function rvirOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: RvirOptions): RvirStream {
  requireArgument('RVIR open', 'prices', prices);
  const o = rvirOptionsOf('RVIR open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInStdDevPeriod = orDefault(o.stdDevPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RVIR open', o.core);
  return rvirOpenPositional(prices.high, prices.low, optInTimePeriod, optInStdDevPeriod, core);
}

/**
 * {@link rvirOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link rvir}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link RvirOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link rvir} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rvirLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { rvirOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const { stream, begIdx, values } = rvirOpenAndFill({ high, low }, {
 *   timePeriod: 14,
 *   stdDevPeriod: 10,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function rvirOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: RvirOptions): RvirResult & { stream: RvirStream } {
  requireArgument('RVIR openAndFill', 'prices', prices);
  const o = rvirOptionsOf('RVIR openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInStdDevPeriod = orDefault(o.stdDevPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RVIR openAndFill', o.core);
  const capacity = fillCapacity(rvirLookbackPositional(optInTimePeriod, optInStdDevPeriod, core), prices.high, prices.low);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = rvirOpenAndFillPositional(prices.high, prices.low, optInTimePeriod, optInStdDevPeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
