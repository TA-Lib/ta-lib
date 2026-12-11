// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireHistoryLength, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, chopLookbackPositional, chopOptionsOf } from '../shared/chop.ts';
import type { ChopOptions, ChopResult } from '../shared/chop.ts';
import type { chop } from '../batch/chop.ts';

/**** Streaming API *****/

/**
 * A live CHOP stream: one value per closed bar, bit-identical to {@link chop} over
 * the same series. Open it with {@link chopOpen} or {@link chopOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/chop](https://ta-lib.org/functions/chop).
 */
export class ChopStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  logPeriod: number = 0;
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inHigh: Float64Array = new Float64Array(1);
  /** @internal */
  win_i_inLow: Float64Array = new Float64Array(1);
  /** @internal */
  win_i_inClose: Float64Array = new Float64Array(1);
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
  static of(core: Core): ChopStream {
    return new ChopStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link chop} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('CHOP advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('CHOP update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('CHOP update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    chopStepImpl(this, high, low, close);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(high: number, low: number, close: number): number {
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('CHOP peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inHigh = high;
    const inLow = low;
    const inClose = close;
    let i = 0;
    let highest = 0;
    let lowest = 0;
    let sumTR = 0;
    let tempHT = 0;
    let tempLT = 0;
    let prevClose = 0;
    let trueHigh = 0;
    let trueLow = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkVal1 = 0;
    let pkVal2 = 0;
    let pkIdx0 = 0;
    let pkIdx1 = 0;
    pkSlot0 = sp.winPos_i;
    pkVal0 = inHigh;
    pkVal1 = inLow;
    pkVal2 = inClose;
    /* Re-summed oldest to newest every bar, never a running total: a
     * running total leaves a residue on a window of zero true ranges, which
     * the exact guard below would then read as a trend.
     */
    highest = inHigh;
    lowest = inLow;
    sumTR = 0.0;
    prevClose = 0.0;
    for (i = sp.optInTimePeriod; i >= 0; i -= 1) {
      if (i < sp.optInTimePeriod) {
        pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
        tempHT = (pkIdx0 !== pkSlot0) ? sp.win_i_inHigh[pkIdx0] : pkVal0;
        tempLT = (pkIdx0 !== pkSlot0) ? sp.win_i_inLow[pkIdx0] : pkVal1;
        trueHigh = tempHT;
        if (prevClose > trueHigh) {
          trueHigh = prevClose;
        }
        trueLow = tempLT;
        if (prevClose < trueLow) {
          trueLow = prevClose;
        }
        sumTR += trueHigh - trueLow;
        if (tempHT > highest) {
          highest = tempHT;
        }
        if (tempLT < lowest) {
          lowest = tempLT;
        }
      }
      pkIdx1 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
      prevClose = (pkIdx1 !== pkSlot0) ? sp.win_i_inClose[pkIdx1] : pkVal2;
    }
    /* Exact tests, never an epsilon band (issue #253). Keep the "<=" form:
     * a NaN box, or a NaN sum over a non-empty box, must reach the log
     * rather than read as 100.
     * Keep the parenthesised quotient: it returns exactly 100 whenever the
     * computed ratio is exactly the period.
     */
    if (highest - lowest <= 0.0 || sumTR <= 0.0) {
      cur_outReal = 100.0;
    } else {
      cur_outReal = 100.0 * (Math.log10(sumTR / (highest - lowest)) / sp.logPeriod);
    }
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
  clone(): ChopStream {
    const c = new ChopStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.logPeriod = this.logPeriod;
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inHigh = this.win_i_inHigh.slice();
    c.win_i_inLow = this.win_i_inLow.slice();
    c.win_i_inClose = this.win_i_inClose.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function chopStepImpl(sp: ChopStream, inHigh: number, inLow: number, inClose: number): void {
  let i = 0;
  let highest = 0;
  let lowest = 0;
  let sumTR = 0;
  let tempHT = 0;
  let tempLT = 0;
  let prevClose = 0;
  let trueHigh = 0;
  let trueLow = 0;
  sp.win_i_inHigh[sp.winPos_i] = inHigh;
  sp.win_i_inLow[sp.winPos_i] = inLow;
  sp.win_i_inClose[sp.winPos_i] = inClose;
  /* Re-summed oldest to newest every bar, never a running total: a
   * running total leaves a residue on a window of zero true ranges, which
   * the exact guard below would then read as a trend.
   */
  highest = inHigh;
  lowest = inLow;
  sumTR = 0.0;
  prevClose = 0.0;
  for (i = sp.optInTimePeriod; i >= 0; i -= 1) {
    if (i < sp.optInTimePeriod) {
      tempHT = sp.win_i_inHigh[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
      tempLT = sp.win_i_inLow[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
      trueHigh = tempHT;
      if (prevClose > trueHigh) {
        trueHigh = prevClose;
      }
      trueLow = tempLT;
      if (prevClose < trueLow) {
        trueLow = prevClose;
      }
      sumTR += trueHigh - trueLow;
      if (tempHT > highest) {
        highest = tempHT;
      }
      if (tempLT < lowest) {
        lowest = tempLT;
      }
    }
    prevClose = sp.win_i_inClose[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
  }
  /* Exact tests, never an epsilon band (issue #253). Keep the "<=" form:
   * a NaN box, or a NaN sum over a non-empty box, must reach the log
   * rather than read as 100.
   * Keep the parenthesised quotient: it returns exactly 100 whenever the
   * computed ratio is exactly the period.
   */
  if (highest - lowest <= 0.0 || sumTR <= 0.0) {
    sp.cur_outReal = 100.0;
  } else {
    sp.cur_outReal = 100.0 * (Math.log10(sumTR / (highest - lowest)) / sp.logPeriod);
  }
  sp.winPos_i = sp.winPos_i + 1;
  if (sp.winPos_i >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function chopOpenImpl(
  sp: ChopStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let highest = 0;
  let lowest = 0;
  let sumTR = 0;
  let logPeriod = 0;
  let tempHT = 0;
  let tempLT = 0;
  let prevClose = 0;
  let trueHigh = 0;
  let trueLow = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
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
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = chopLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  logPeriod = Math.log10(optInTimePeriod);
  outIdx = 0;
  today = startIdx;
  while (today <= endIdx) {
    /* Re-summed oldest to newest every bar, never a running total: a
     * running total leaves a residue on a window of zero true ranges, which
     * the exact guard below would then read as a trend.
     */
    highest = inHigh[today];
    lowest = inLow[today];
    sumTR = 0.0;
    prevClose = 0.0;
    for (i = optInTimePeriod; i >= 0; i -= 1) {
      if (i < optInTimePeriod) {
        tempHT = inHigh[today - i];
        tempLT = inLow[today - i];
        trueHigh = tempHT;
        if (prevClose > trueHigh) {
          trueHigh = prevClose;
        }
        trueLow = tempLT;
        if (prevClose < trueLow) {
          trueLow = prevClose;
        }
        sumTR += trueHigh - trueLow;
        if (tempHT > highest) {
          highest = tempHT;
        }
        if (tempLT < lowest) {
          lowest = tempLT;
        }
      }
      prevClose = inClose[today - i];
    }
    /* Exact tests, never an epsilon band (issue #253). Keep the "<=" form:
     * a NaN box, or a NaN sum over a non-empty box, must reach the log
     * rather than read as 100.
     * Keep the parenthesised quotient: it returns exactly 100 whenever the
     * computed ratio is exactly the period.
     */
    if (highest - lowest <= 0.0 || sumTR <= 0.0) {
      outReal[((outIdx * outStride) | 0)] = 100.0;
    } else {
      outReal[((outIdx * outStride) | 0)] = 100.0 * (Math.log10(sumTR / (highest - lowest)) / logPeriod);
    }
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod + 1;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inHigh = inHigh.slice(historyLen - cap_i, historyLen);
  const capWin_i_inLow = inLow.slice(historyLen - cap_i, historyLen);
  const capWin_i_inClose = inClose.slice(historyLen - cap_i, historyLen);
  sp.optInTimePeriod = optInTimePeriod;
  sp.logPeriod = logPeriod;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inHigh = capWin_i_inHigh;
  sp.win_i_inLow = capWin_i_inLow;
  sp.win_i_inClose = capWin_i_inClose;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function chopOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): ChopStream {
  const sp = ChopStream.of(core);
  const retCode = chopOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CHOP openAndFill', inHigh.length, startIdx, chopLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && chopLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('CHOP openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('CHOP openAndFill', retCode);
}

/** @internal */
export function chopOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): ChopStream {
  const sp = ChopStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = chopOpenImpl(sp, inHigh, inLow, inClose, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CHOP open', inHigh.length, startIdx, chopLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && chopLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('CHOP open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('CHOP open', retCode);
}

/** @internal */
export function chopOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): ChopStream {
  optInTimePeriod = requireInt32('CHOP open', 'timePeriod', optInTimePeriod);
  requireArgument('CHOP open', 'prices.high', inHigh);
  requireHistory('CHOP open', 'prices.high', inHigh.length);
  requireArgument('CHOP open', 'prices.low', inLow);
  requireArgument('CHOP open', 'prices.close', inClose);
  requireHistoryLength('CHOP open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('CHOP open', 'prices.close', inClose.length, inHigh.length);
  return chopOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0, optInTimePeriod);
}

/** @internal */
export function chopOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): ChopStream {
  optInTimePeriod = requireInt32('CHOP openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('CHOP openAndFill', 'prices.high', inHigh);
  requireHistory('CHOP openAndFill', 'prices.high', inHigh.length);
  requireArgument('CHOP openAndFill', 'prices.low', inLow);
  requireArgument('CHOP openAndFill', 'prices.close', inClose);
  const guardLookback = chopLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CHOP openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('CHOP openAndFill', inHigh.length, guardLookback);
  requireHistoryLength('CHOP openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('CHOP openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('CHOP openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outReal.buffer === inHighF64.buffer && outReal.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CHOP openAndFill', 'outReal', 'prices.high');
  }
  if (outReal.buffer === inLowF64.buffer && outReal.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CHOP openAndFill', 'outReal', 'prices.low');
  }
  if (outReal.buffer === inCloseF64.buffer && outReal.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CHOP openAndFill', 'outReal', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outReal, inHighF64)) {
    throw sharedMemory('CHOP openAndFill', 'outReal', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outReal, inLowF64)) {
    throw sharedMemory('CHOP openAndFill', 'outReal', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outReal, inCloseF64)) {
    throw sharedMemory('CHOP openAndFill', 'outReal', 'prices.close');
  }
  return chopOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live CHOP stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link chop} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ChopOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `chopLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or histories of different lengths.
 *
 * @example
 * ```ts
 * import { chopOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = chopOpen({ high, low, close }, { timePeriod: 14 });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function chopOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: ChopOptions): ChopStream {
  requireArgument('CHOP open', 'prices', prices);
  const o = chopOptionsOf('CHOP open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CHOP open', o.core);
  return chopOpenPositional(prices.high, prices.low, prices.close, optInTimePeriod, core);
}

/**
 * {@link chopOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link chop}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link ChopOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link chop} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `chopLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range, histories of different lengths or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { chopOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = chopOpenAndFill({ high, low, close }, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function chopOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: ChopOptions): ChopResult & { stream: ChopStream } {
  requireArgument('CHOP openAndFill', 'prices', prices);
  const o = chopOptionsOf('CHOP openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CHOP openAndFill', o.core);
  const capacity = fillCapacity(chopLookbackPositional(optInTimePeriod, core), prices.high, prices.low, prices.close);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = chopOpenAndFillPositional(prices.high, prices.low, prices.close, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
