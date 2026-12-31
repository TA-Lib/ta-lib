// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, imiLookbackPositional, imiOptionsOf } from '../shared/imi.ts';
import type { ImiOptions, ImiResult } from '../shared/imi.ts';
import type { imi } from '../batch/imi.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live IMI stream: one value per closed bar, bit-identical to {@link imi} over
 * the same series. Open it with {@link imiOpen} or {@link imiOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/imi](https://ta-lib.org/functions/imi).
 */
export class ImiStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inOpen: Float64Array = new Float64Array(1);
  /** @internal */
  win_i_inClose: Float64Array = new Float64Array(1);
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
  static of(): ImiStream {
    return new ImiStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link imi} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('IMI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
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
      return +imiUpdateEvent(this, open, close);
    }
    imiStepImpl(this, open, close);
    this.left = left - 1;
    return this.cur_outReal;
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
      throw nonFiniteBar('IMI peek', !Number.isFinite(open) ? 'open' : 'close');
    }
    const sp = this;
    const inOpen = open;
    const inClose = close;
    let upsum = 0;
    let downsum = 0;
    let i = 0;
    let diff = 0;
    let up = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkVal1 = 0;
    pkSlot0 = sp.winPos_i + sp.winCap_i;
    pkVal0 = inOpen;
    pkVal1 = inClose;
    upsum = 0.0;
    downsum = 0.0;
    for (i = sp.optInTimePeriod - 1; i >= 0; i -= 1) {
      diff = ((sp.winPos_i + sp.winCap_i - i !== pkSlot0) ? sp.win_i_inClose[sp.winPos_i + sp.winCap_i - i] : pkVal1) - ((sp.winPos_i + sp.winCap_i - i !== pkSlot0) ? sp.win_i_inOpen[sp.winPos_i + sp.winCap_i - i] : pkVal0);
      /* max(diff, 0) spelled with fabs is branch-free in every backend. Java
       * compiles a ternary to a branch and gcc an if/else; either mispredicts
       * on random data, though the if/else retires fewer instructions.
       */
      up = (diff + Math.abs(diff)) * 0.5;
      upsum += up;
      downsum += up - diff;
    }
    /* #112: an all-flat window (every close==open) leaves upsum==downsum==0.
     * Guard the 0/0 so a successful call never emits NaN; IMI is a 0..100
     * oscillator, so no up/down bias returns its neutral center, 50.0.
     */
    cur_outReal = (upsum + downsum === 0.0) ? 50.0 : 100.0 * (upsum / (upsum + downsum));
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
  clone(): ImiStream {
    const c = new ImiStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inOpen = this.win_i_inOpen.slice();
    c.win_i_inClose = this.win_i_inClose.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function imiUpdateEvent(sp: ImiStream, open: number, close: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('IMI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(open) || !Number.isFinite(close)) {
    throw nonFiniteBar('IMI update', !Number.isFinite(open) ? 'open' : 'close');
  }
  imiStepImpl(sp, open, close);
  sp.left--;
  return sp.cur_outReal;
}

function imiStepImpl(sp: ImiStream, inOpen: number, inClose: number): void {
  const winPos_i = sp.winPos_i;
  const term = winPos_i + sp.winCap_i;
  const win_i_inOpen = sp.win_i_inOpen;
  win_i_inOpen[term] = inOpen;
  const win_i_inClose = sp.win_i_inClose;
  win_i_inClose[term] = inClose;
  let upsum = 0.0;
  let downsum = 0.0;
  let i = 0;
  for (i = sp.optInTimePeriod - 1; i >= 0; i -= 1) {
    const diff = win_i_inClose[term - i] - win_i_inOpen[term - i];
    const up = (diff + Math.abs(diff)) * 0.5;
    upsum += up;
    downsum += up - diff;
  }
  const term2 = upsum + downsum;
  const cur_outReal: number = term2 === 0.0 ? 50.0 : 100.0 * (upsum / term2);
  sp.cur_outReal = cur_outReal;
  win_i_inOpen[winPos_i] = inOpen;
  win_i_inClose[winPos_i] = inClose;
  const winPos_i2 = winPos_i + 1;
  sp.winPos_i = winPos_i2;
  if (winPos_i2 >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function imiOpenImpl(
  sp: ImiStream,
  core: Core,
  inOpen: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let lookback = 0;
  let outIdx = 0;
  const historyLen = inOpen.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inClose.length !== inOpen.length) {
    return RetCode.BAD_PARAM;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outIdx = 0;
  lookback = imiLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = startIdx;
  while (startIdx <= endIdx) {
    let upsum = 0.0;
    let downsum = 0.0;
    let i = 0;
    for (i = startIdx - (optInTimePeriod - 1); i <= startIdx; i += 1) {
      let diff = inClose[i] - inOpen[i];
      /* max(diff, 0) spelled with fabs is branch-free in every backend. Java
       * compiles a ternary to a branch and gcc an if/else; either mispredicts
       * on random data, though the if/else retires fewer instructions.
       */
      let up = (diff + Math.abs(diff)) * 0.5;
      upsum += up;
      downsum += up - diff;
    }
    /* #112: an all-flat window (every close==open) leaves upsum==downsum==0.
     * Guard the 0/0 so a successful call never emits NaN; IMI is a 0..100
     * oscillator, so no up/down bias returns its neutral center, 50.0.
     */
    outReal[((outIdx * outStride) | 0)] = (upsum + downsum === 0.0) ? 50.0 : 100.0 * (upsum / (upsum + downsum));
    startIdx += 1;
    outIdx += 1;
  }
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod - 1 + 1;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inOpen = new Float64Array(2 * cap_i);
  capWin_i_inOpen.set(inOpen.subarray(historyLen - cap_i, historyLen), 0);
  const capWin_i_inClose = new Float64Array(2 * cap_i);
  capWin_i_inClose.set(inClose.subarray(historyLen - cap_i, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inOpen = capWin_i_inOpen;
  sp.win_i_inClose = capWin_i_inClose;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function imiOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): ImiStream {
  const sp = ImiStream.of();
  const retCode = imiOpenImpl(sp, core, inOpen, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('IMI openAndFill', inOpen.length, startIdx, imiLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && imiLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('IMI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('IMI openAndFill', retCode);
}

/** @internal */
export function imiOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): ImiStream {
  const sp = ImiStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = imiOpenImpl(sp, core, inOpen, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('IMI open', inOpen.length, startIdx, imiLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && imiLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('IMI open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('IMI open', retCode);
}

/** @internal */
export function imiOpenPositional(
  inOpen: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): ImiStream {
  optInTimePeriod = requireInt32('IMI open', 'timePeriod', optInTimePeriod);
  requireArgument('IMI open', 'prices.open', inOpen);
  requireHistory('IMI open', 'prices.open', inOpen.length);
  requireArgument('IMI open', 'prices.close', inClose);
  requireHistoryLength('IMI open', 'prices.close', inClose.length, inOpen.length);
  return imiOpenInternal(core, float64(inOpen), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function imiOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): ImiStream {
  optInTimePeriod = requireInt32('IMI openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('IMI openAndFill', 'prices.open', inOpen);
  requireHistory('IMI openAndFill', 'prices.open', inOpen.length);
  requireArgument('IMI openAndFill', 'prices.close', inClose);
  const guardLookback = imiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('IMI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('IMI openAndFill', inOpen.length, guardLookback);
  requireHistoryLength('IMI openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('IMI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inOpenF64 = float64(inOpen);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inOpenF64.buffer && outReal.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('IMI openAndFill', 'outReal', 'prices.open');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('IMI openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inOpenF64)) {
    throw sharedMemory('IMI openAndFill', 'outReal', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('IMI openAndFill', 'outReal', 'prices.close');
  }
  return imiOpenAndFillInternal(core, inOpenF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live IMI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link imi} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ImiOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `imiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { imiOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = imiOpen({ open, close }, { timePeriod: 14 });
 * const peeked = stream.peek(100.2, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 100.9); // the bar closes
 * ```
 */
export function imiOpen(prices: { open: ArrayLike<number>; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: ImiOptions): ImiStream {
  requireArgument('IMI open', 'prices', prices);
  const o = imiOptionsOf('IMI open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('IMI open', o.core);
  return imiOpenPositional(prices.open, prices.close, optInTimePeriod, core);
}

/**
 * {@link imiOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link imi}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link ImiOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link imi} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `imiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { imiOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = imiOpenAndFill({ open, close }, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function imiOpenAndFill(prices: { open: ArrayLike<number>; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: ImiOptions): ImiResult & { stream: ImiStream } {
  requireArgument('IMI openAndFill', 'prices', prices);
  const o = imiOptionsOf('IMI openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('IMI openAndFill', o.core);
  const capacity = fillCapacity(imiLookbackPositional(optInTimePeriod, core), prices.open, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = imiOpenAndFillPositional(prices.open, prices.close, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
