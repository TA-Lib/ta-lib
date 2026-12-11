// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, siLookbackPositional, siOptionsOf } from '../shared/si.ts';
import type { SiOptions, SiResult } from '../shared/si.ts';
import type { si } from '../batch/si.ts';

/**** Streaming API *****/

/**
 * A live SI stream: one value per closed bar, bit-identical to {@link si} over the
 * same series. Open it with {@link siOpen} or {@link siOpenAndFill}; there is
 * nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/si](https://ta-lib.org/functions/si).
 */
export class SiStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInLimitMove: number = 0;
  /** @internal */
  prevClose: number = 0;
  /** @internal */
  prevBody: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): SiStream {
    return new SiStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link si} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('SI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(open: number, high: number, low: number, close: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('SI update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('SI update', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    siStepImpl(this, open, high, low, close);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param open - The bar's `open` value: Open price of each bar.
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(open: number, high: number, low: number, close: number): number {
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('SI peek', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inOpen = open;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let tempOpen = 0;
    let tempHigh = 0;
    let tempLow = 0;
    let tempClose = 0;
    let body = 0;
    let n = 0;
    let up = 0;
    let dn = 0;
    let rg = 0;
    let k = 0;
    let r = 0;
    let swing = 0;
    let cur_outReal = 0;
    tempOpen = inOpen;
    tempHigh = inHigh;
    tempLow = inLow;
    tempClose = inClose;
    body = tempClose - tempOpen;
    n = tempClose - sp.prevClose;
    n += 0.5 * body;
    n += 0.25 * sp.prevBody;
    up = Math.abs(tempHigh - sp.prevClose);
    dn = Math.abs(tempLow - sp.prevClose);
    rg = Math.abs(tempHigh - tempLow);
    k = (up > dn ? up : dn);
    /* Wilder's three cases of R are this one max, since rg is up + dn or
     * |up - dn|. Keep it branch-free: the case chain mispredicts on most
     * bars of real data. The four backends' max builtins agree only while
     * no operand is -0.0 or NaN, which holds while up and dn are finite.
     */
    r = ((up - 0.5 * dn) > (dn - 0.5 * up) ? (up - 0.5 * dn) : (dn - 0.5 * up));
    r = (r > rg ? r : rg);
    r += 0.25 * Math.abs(sp.prevBody);
    if (r === 0.0) {
      swing = 0.0;
    } else {
      swing = 50.0 * (n / r) * (k / sp.optInLimitMove);
    }
    cur_outReal = swing;
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): SiStream {
    const c = new SiStream(this.core);
    c.optInLimitMove = this.optInLimitMove;
    c.prevClose = this.prevClose;
    c.prevBody = this.prevBody;
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function siStepImpl(sp: SiStream, inOpen: number, inHigh: number, inLow: number, inClose: number): void {
  let tempOpen = 0;
  let tempHigh = 0;
  let tempLow = 0;
  let tempClose = 0;
  let body = 0;
  let n = 0;
  let up = 0;
  let dn = 0;
  let rg = 0;
  let k = 0;
  let r = 0;
  let swing = 0;
  tempOpen = inOpen;
  tempHigh = inHigh;
  tempLow = inLow;
  tempClose = inClose;
  body = tempClose - tempOpen;
  n = tempClose - sp.prevClose;
  n += 0.5 * body;
  n += 0.25 * sp.prevBody;
  up = Math.abs(tempHigh - sp.prevClose);
  dn = Math.abs(tempLow - sp.prevClose);
  rg = Math.abs(tempHigh - tempLow);
  k = (up > dn ? up : dn);
  /* Wilder's three cases of R are this one max, since rg is up + dn or
   * |up - dn|. Keep it branch-free: the case chain mispredicts on most
   * bars of real data. The four backends' max builtins agree only while
   * no operand is -0.0 or NaN, which holds while up and dn are finite.
   */
  r = ((up - 0.5 * dn) > (dn - 0.5 * up) ? (up - 0.5 * dn) : (dn - 0.5 * up));
  r = (r > rg ? r : rg);
  r += 0.25 * Math.abs(sp.prevBody);
  if (r === 0.0) {
    swing = 0.0;
  } else {
    swing = 50.0 * (n / r) * (k / sp.optInLimitMove);
  }
  sp.cur_outReal = swing;
  sp.prevClose = tempClose;
  sp.prevBody = body;
}

function siOpenImpl(
  sp: SiStream,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInLimitMove: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let prevClose = 0;
  let prevBody = 0;
  let tempOpen = 0;
  let tempHigh = 0;
  let tempLow = 0;
  let tempClose = 0;
  let body = 0;
  let n = 0;
  let up = 0;
  let dn = 0;
  let rg = 0;
  let k = 0;
  let r = 0;
  let swing = 0;
  const historyLen = inOpen.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inHigh.length !== inOpen.length || inLow.length !== inOpen.length || inClose.length !== inOpen.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInLimitMove === Core.REAL_DEFAULT) {
    optInLimitMove = 3.0;
  } else if (!(optInLimitMove >= 1e-8 && optInLimitMove <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = siLookbackPositional(optInLimitMove, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  prevClose = inClose[startIdx - 1];
  prevBody = prevClose - inOpen[startIdx - 1];
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    tempOpen = inOpen[i];
    tempHigh = inHigh[i];
    tempLow = inLow[i];
    tempClose = inClose[i];
    body = tempClose - tempOpen;
    n = tempClose - prevClose;
    n += 0.5 * body;
    n += 0.25 * prevBody;
    up = Math.abs(tempHigh - prevClose);
    dn = Math.abs(tempLow - prevClose);
    rg = Math.abs(tempHigh - tempLow);
    k = (up > dn ? up : dn);
    /* Wilder's three cases of R are this one max, since rg is up + dn or
     * |up - dn|. Keep it branch-free: the case chain mispredicts on most
     * bars of real data. The four backends' max builtins agree only while
     * no operand is -0.0 or NaN, which holds while up and dn are finite.
     */
    r = ((up - 0.5 * dn) > (dn - 0.5 * up) ? (up - 0.5 * dn) : (dn - 0.5 * up));
    r = (r > rg ? r : rg);
    r += 0.25 * Math.abs(prevBody);
    if (r === 0.0) {
      swing = 0.0;
    } else {
      swing = 50.0 * (n / r) * (k / optInLimitMove);
    }
    outReal[((outIdx * outStride) | 0)] = swing;
    outIdx += 1;
    prevClose = tempClose;
    prevBody = body;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.optInLimitMove = optInLimitMove;
  sp.prevClose = prevClose;
  sp.prevBody = prevBody;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function siOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInLimitMove: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): SiStream {
  const sp = SiStream.of(core);
  const retCode = siOpenImpl(sp, inOpen, inHigh, inLow, inClose, startIdx, optInLimitMove, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SI openAndFill', inOpen.length, startIdx, siLookbackPositional(optInLimitMove, core));
  }
  if (retCode === RetCode.BAD_PARAM && siLookbackPositional(optInLimitMove, core) < 0) {
    throw rejectedParams('SI openAndFill', PARAM_RANGES, optInLimitMove);
  }
  throw streamFailure('SI openAndFill', retCode);
}

/** @internal */
export function siOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInLimitMove: number,
): SiStream {
  const sp = SiStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = siOpenImpl(sp, inOpen, inHigh, inLow, inClose, startIdx, optInLimitMove, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SI open', inOpen.length, startIdx, siLookbackPositional(optInLimitMove, core));
  }
  if (retCode === RetCode.BAD_PARAM && siLookbackPositional(optInLimitMove, core) < 0) {
    throw rejectedParams('SI open', PARAM_RANGES, optInLimitMove);
  }
  throw streamFailure('SI open', retCode);
}

/** @internal */
export function siOpenPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInLimitMove: number,
  core: Core = Core.DEFAULT,
): SiStream {
  optInLimitMove = requireReal('SI open', 'limitMove', optInLimitMove);
  requireArgument('SI open', 'prices.open', inOpen);
  requireHistory('SI open', 'prices.open', inOpen.length);
  requireArgument('SI open', 'prices.high', inHigh);
  requireArgument('SI open', 'prices.low', inLow);
  requireArgument('SI open', 'prices.close', inClose);
  requireHistoryLength('SI open', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('SI open', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('SI open', 'prices.close', inClose.length, inOpen.length);
  return siOpenInternal(core, float64(inOpen), float64(inHigh), float64(inLow), float64(inClose), 0, optInLimitMove);
}

/** @internal */
export function siOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInLimitMove: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): SiStream {
  optInLimitMove = requireReal('SI openAndFill', 'limitMove', optInLimitMove);
  requireArgument('SI openAndFill', 'prices.open', inOpen);
  requireHistory('SI openAndFill', 'prices.open', inOpen.length);
  requireArgument('SI openAndFill', 'prices.high', inHigh);
  requireArgument('SI openAndFill', 'prices.low', inLow);
  requireArgument('SI openAndFill', 'prices.close', inClose);
  const guardLookback = siLookbackPositional(optInLimitMove, core);
  if (guardLookback < 0) {
    throw rejectedParams('SI openAndFill', PARAM_RANGES, optInLimitMove);
  }
  const guardOutLen = openFillCount('SI openAndFill', inOpen.length, guardLookback);
  requireHistoryLength('SI openAndFill', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('SI openAndFill', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('SI openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('SI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inOpenF64.buffer && outReal.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('SI openAndFill', 'outReal', 'prices.open');
  }
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('SI openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('SI openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('SI openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inOpenF64)) {
    throw sharedMemory('SI openAndFill', 'outReal', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('SI openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('SI openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('SI openAndFill', 'outReal', 'prices.close');
  }
  return siOpenAndFillInternal(core, inOpenF64, inHighF64, inLowF64, inCloseF64, 0, optInLimitMove, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live SI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link si} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SiOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `siLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, a real parameter that is not a
 *   number, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { siOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = siOpen({ open, high, low, close }, { limitMove: 3 });
 * const peeked = stream.peek(100.2, 101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function siOpen(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: SiOptions): SiStream {
  requireArgument('SI open', 'prices', prices);
  const o = siOptionsOf('SI open', options);
  const optInLimitMove = orDefault(o.limitMove, Core.REAL_DEFAULT);
  const core = coreOf('SI open', o.core);
  return siOpenPositional(prices.open, prices.high, prices.low, prices.close, optInLimitMove, core);
}

/**
 * {@link siOpen} that also computes the outputs over the whole history in the same
 * pass, bit-identically to {@link si}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link SiOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link si} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `siLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, a real parameter that is not a
 *   number, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { siOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = siOpenAndFill({ open, high, low, close }, {
 *   limitMove: 3,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function siOpenAndFill(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: SiOptions): SiResult & { stream: SiStream } {
  requireArgument('SI openAndFill', 'prices', prices);
  const o = siOptionsOf('SI openAndFill', options);
  const optInLimitMove = orDefault(o.limitMove, Core.REAL_DEFAULT);
  const core = coreOf('SI openAndFill', o.core);
  const capacity = fillCapacity(siLookbackPositional(optInLimitMove, core), prices.open, prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = siOpenAndFillPositional(prices.open, prices.high, prices.low, prices.close, optInLimitMove, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
