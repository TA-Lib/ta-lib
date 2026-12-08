/*! TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */


/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  AC       Angelo Ciceri
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  011605 AC     Creation
 *  100426 MF,CC  Remove the outInteger comment, which misstated the values
 */

import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, requireArgument, requireHistory, requireHistoryLength, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';

/** @internal */
export function cdlxsidegap3methodsLookbackPositional(_core: Core = Core.DEFAULT): number {
  return 2;
}

/** @internal */
export function cdlxsidegap3methodsDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export function cdlxsidegap3methodsImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inOpen: Float64Array,
  _inHigh: Float64Array,
  _inLow: Float64Array,
  inClose: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = cdlxsidegap3methodsLookbackPositional(core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Do the calculation using tight loops. */
  /* Add-up the initial period, except for the last value. */
  i = startIdx;
  /* Proceed with the calculation for the requested range.
   * Must have:
   * - first candle: white (black) candle
   * - second candle: white (black) candle
   * - upside (downside) gap between the first and the second real bodies
   * - third candle: black (white) candle that opens within the second real body and closes within the first real body
   */
  outIdx = 0;
  do {
    if (((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) && /* 1st and 2nd of same color */
        ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === (-((inClose[i] >= inOpen[i]) ? 1 : -1) | 0) && /* 3rd opposite color */
        inOpen[i] < (inClose[i - 1] > inOpen[i - 1] ? inClose[i - 1] : inOpen[i - 1]) && /* 3rd opens within 2nd rb */
        inOpen[i] > (inClose[i - 1] < inOpen[i - 1] ? inClose[i - 1] : inOpen[i - 1]) &&
        inClose[i] < (inClose[i - 2] > inOpen[i - 2] ? inClose[i - 2] : inOpen[i - 2]) && /* 3rd closes within 1st rb */
        inClose[i] > (inClose[i - 2] < inOpen[i - 2] ? inClose[i - 2] : inOpen[i - 2]) &&
        (((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === 1 &&  /* when 1st is white */
          ((inOpen[i - 1] < inClose[i - 1] ? inOpen[i - 1] : inClose[i - 1]) > (inOpen[i - 2] > inClose[i - 2] ? inOpen[i - 2] : inClose[i - 2])) || /* upside gap */
         ((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === -1 && /* when 1st is black */
          ((inOpen[i - 1] > inClose[i - 1] ? inOpen[i - 1] : inClose[i - 1]) < (inOpen[i - 2] < inClose[i - 2] ? inOpen[i - 2] : inClose[i - 2])))) /* downside gap */
    {
      outInteger[outIdx++] = ((((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) * 100) | 0);
    } else {
      outInteger[outIdx++] = 0;
    }
    /* add the current range and subtract the first range: this is done after the pattern recognition
     * when avgPeriod is not 0, that means "compare with the previous candles" (it excludes the current candle)
     */
    i += 1;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function cdlxsidegap3methodsPositional(
  startIdx: number,
  endIdx: number,
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('CDLXSIDEGAP3METHODS', 'startIdx', startIdx);
  endIdx = requireInt32('CDLXSIDEGAP3METHODS', 'endIdx', endIdx);
  requireIndexRange('CDLXSIDEGAP3METHODS', startIdx, endIdx);
  const guardStart = clampedStart('CDLXSIDEGAP3METHODS', startIdx, cdlxsidegap3methodsLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('CDLXSIDEGAP3METHODS', 'prices.open', inOpen, guardInLen);
  requireLength('CDLXSIDEGAP3METHODS', 'prices.high', inHigh, guardInLen);
  requireLength('CDLXSIDEGAP3METHODS', 'prices.low', inLow, guardInLen);
  requireLength('CDLXSIDEGAP3METHODS', 'prices.close', inClose, guardInLen);
  requireOutput('CDLXSIDEGAP3METHODS', 'outInteger', outInteger, guardOutLen, Int32Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS', 'outInteger', 'prices.open');
  }
  if (overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS', 'outInteger', 'prices.high');
  }
  if (overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS', 'outInteger', 'prices.low');
  }
  if (overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS', 'outInteger', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cdlxsidegap3methodsImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outInteger);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CDLXSIDEGAP3METHODS', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link cdlxsidegap3methods}, {@link cdlxsidegap3methodsLookback},
 * {@link cdlxsidegap3methodsDisplayShift}, {@link cdlxsidegap3methodsOpen} and
 * {@link cdlxsidegap3methodsOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface Cdlxsidegap3methodsOptions {
  /**
   * First bar of the requested range (default 0). The lookback's bars before it are
   * still read. Batch calls only.
   */
  startIdx?: number | undefined;
  /**
   * Last bar of the requested range, inclusive (default the last bar of the first
   * input). Batch calls only.
   */
  endIdx?: number | undefined;
  /**
   * Unstable periods and candle settings to compute with; `Core.DEFAULT` when
   * omitted.
   */
  core?: Core | undefined;
  /**
   * Buffer for `values`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input.
   */
  outInteger?: Int32Array<ArrayBuffer> | undefined;
}

/** @internal */
export function cdlxsidegap3methodsOptionsOf(funcName: string, options: Cdlxsidegap3methodsOptions | undefined): Cdlxsidegap3methodsOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outInteger') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outInteger');
    }
  }
  return options;
}

/**
 * What {@link cdlxsidegap3methods} returns, and
 * {@link cdlxsidegap3methodsOpenAndFill} with its stream.
 */
export interface Cdlxsidegap3methodsResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * +100 when the two same-color candles are white (bullish/upside continuation),
   * -100 when black (bearish/downside continuation), 0 otherwise. Equals
   * candlecolor(1st candle) * 100. `values[k]` is the value at input bar
   * `begIdx + k`.
   */
  values: Int32Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cdlxsidegap3methods} consumes before its
 * first value: the index of the first bar with a value when the whole series is
 * requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link Cdlxsidegap3methodsOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlxsidegap3methodsLookback(options?: Cdlxsidegap3methodsOptions): number {
  const o = cdlxsidegap3methodsOptionsOf('CDLXSIDEGAP3METHODS lookback', options);
  return cdlxsidegap3methodsLookbackPositional(coreOf('CDLXSIDEGAP3METHODS lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cdlxsidegap3methods}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link Cdlxsidegap3methodsOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cdlxsidegap3methodsDisplayShift(outputIdx: number, options?: Cdlxsidegap3methodsOptions): number {
  const o = cdlxsidegap3methodsOptionsOf('CDLXSIDEGAP3METHODS displayShift', options);
  return cdlxsidegap3methodsDisplayShiftPositional(outputIdx, coreOf('CDLXSIDEGAP3METHODS displayShift', o.core));
}

/**
 * A three-candle continuation pattern: two same-color candles separated by a
 * real-body gap, followed by an opposite-color candle that fills into the gap.
 * Bullish (upside) when the first two candles are white, bearish (downside) when
 * they are black.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cdlxsidegap3methods](https://ta-lib.org/functions/cdlxsidegap3methods).
 *
 * **Notes**
 * - This continuation pattern does not verify the prior trend it classically
 *   assumes; the caller must confirm the trend.
 * - Bulkowski's testing found BOTH directions of this pattern actually act as
 *   reversals more often than not, opposite the classic continuation label: the
 *   upside variant reverses bearish 59% of the time, the downside variant reverses
 *   bullish 62% of the time.
 *   ([thepatternsite.com](https://thepatternsite.com/UpGap3Methods.html))
 * - Rare in Bulkowski's tests: he ranks the upside form 85th and the downside 84th
 *   of 103 patterns by how often they occur
 *   ([upside](https://thepatternsite.com/UpGap3Methods.html),
 *   [downside](https://thepatternsite.com/DownGap3Methods.html)). It fires more
 *   often in crypto: 204 times in [about 16,000 daily
 *   bars](https://ta-lib.org/api/candlestick-outputs/#how-often-patterns-fire).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link cdlxsidegap3methodsLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `open`: Open price of
 *   each bar. `high`: High price of each bar. `low`: Low price of each bar. `close`:
 *   Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see
 *   {@link Cdlxsidegap3methodsOptions}.
 * @returns `begIdx` and the values; see {@link Cdlxsidegap3methodsResult}. Each
 *   output is a view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an input too short for the
 *   range, a buffer that is empty, too short or of the wrong type or a buffer
 *   sharing memory with a `Float64Array` input it is not. Checked before anything is
 *   written.
 *
 * @example
 * ```ts
 * import { cdlxsidegap3methods } from 'ta-lib';
 *
 * const open = new Float64Array(252); // your data, oldest first
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = cdlxsidegap3methods({ open, high, low, close });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0] + ', ..., ' + values[values.length - 1] + ']');
 * ```
 * @see [`cdlgapsidesidewhite`](https://ta-lib.org/functions/cdlgapsidesidewhite)
 * @see [`cdltasukigap`](https://ta-lib.org/functions/cdltasukigap)
 * @see [`cdlrisefall3methods`](https://ta-lib.org/functions/cdlrisefall3methods)
 */
export function cdlxsidegap3methods(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: Cdlxsidegap3methodsOptions): Cdlxsidegap3methodsResult {
  requireArgument('CDLXSIDEGAP3METHODS', 'prices', prices);
  const o = cdlxsidegap3methodsOptionsOf('CDLXSIDEGAP3METHODS', options);
  if (o.endIdx === undefined) {
    requireSeries('CDLXSIDEGAP3METHODS', 'prices.open', prices.open);
    requireSeries('CDLXSIDEGAP3METHODS', 'prices.high', prices.high);
    requireSeries('CDLXSIDEGAP3METHODS', 'prices.low', prices.low);
    requireSeries('CDLXSIDEGAP3METHODS', 'prices.close', prices.close);
  }
  const core = coreOf('CDLXSIDEGAP3METHODS', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.open.length - 1 : o.endIdx;
  const inOpen = prices.open;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outIntegerArg = o.outInteger;
  startIdx = requireInt32('CDLXSIDEGAP3METHODS', 'startIdx', startIdx);
  endIdx = requireInt32('CDLXSIDEGAP3METHODS', 'endIdx', endIdx);
  requireIndexRange('CDLXSIDEGAP3METHODS', startIdx, endIdx);
  const guardStart = clampedStart('CDLXSIDEGAP3METHODS', startIdx, cdlxsidegap3methodsLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('CDLXSIDEGAP3METHODS', 'prices.open', inOpen, guardInLen);
  requireLength('CDLXSIDEGAP3METHODS', 'prices.high', inHigh, guardInLen);
  requireLength('CDLXSIDEGAP3METHODS', 'prices.low', inLow, guardInLen);
  requireLength('CDLXSIDEGAP3METHODS', 'prices.close', inClose, guardInLen);
  if (outIntegerArg !== undefined) {
    requireOutput('CDLXSIDEGAP3METHODS', 'outInteger', outIntegerArg, guardOutLen, Int32Array);
  }
  const outInteger = outIntegerArg === undefined ? new Int32Array(guardOutLen === 0 ? 1 : guardOutLen) : outIntegerArg;
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outIntegerArg !== undefined && overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS', 'outInteger', 'prices.open');
  }
  if (outIntegerArg !== undefined && overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS', 'outInteger', 'prices.high');
  }
  if (outIntegerArg !== undefined && overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS', 'outInteger', 'prices.low');
  }
  if (outIntegerArg !== undefined && overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS', 'outInteger', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cdlxsidegap3methodsImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outInteger);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CDLXSIDEGAP3METHODS', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outInteger.length ? outInteger : outInteger.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live CDLXSIDEGAP3METHODS stream: one value per closed bar, bit-identical to
 * {@link cdlxsidegap3methods} over the same series. Open it with
 * {@link cdlxsidegap3methodsOpen} or {@link cdlxsidegap3methodsOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cdlxsidegap3methods](https://ta-lib.org/functions/cdlxsidegap3methods).
 */
export class Cdlxsidegap3methodsStream {
  /** @internal */
  core: Core;
  /** @internal */
  lag1_inOpen: number = 0;
  /** @internal */
  lag2_inOpen: number = 0;
  /** @internal */
  lag1_inClose: number = 0;
  /** @internal */
  lag2_inClose: number = 0;
  /** @internal */
  cur_outInteger: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): Cdlxsidegap3methodsStream {
    return new Cdlxsidegap3methodsStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link cdlxsidegap3methods} reports them over the same bars. Each accepted
   * `update` and each `advance` adds one to `count`.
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
      throw streamFailure('CDLXSIDEGAP3METHODS advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      throw streamFailure('CDLXSIDEGAP3METHODS update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('CDLXSIDEGAP3METHODS update', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    cdlxsidegap3methodsStepImpl(this, open, high, low, close);
    this.outRangeCount++;
    return this.cur_outInteger;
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
      throw nonFiniteBar('CDLXSIDEGAP3METHODS peek', !Number.isFinite(open) ? 'open' : !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    const inOpen = open;
    const inClose = close;
    let cur_outInteger = 0;
    if (((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) === ((sp.lag1_inClose >= sp.lag1_inOpen) ? 1 : -1) && /* 1st and 2nd of same color */
        ((sp.lag1_inClose >= sp.lag1_inOpen) ? 1 : -1) === (-((inClose >= inOpen) ? 1 : -1) | 0) && /* 3rd opposite color */
        inOpen < (sp.lag1_inClose > sp.lag1_inOpen ? sp.lag1_inClose : sp.lag1_inOpen) && /* 3rd opens within 2nd rb */
        inOpen > (sp.lag1_inClose < sp.lag1_inOpen ? sp.lag1_inClose : sp.lag1_inOpen) &&
        inClose < (sp.lag2_inClose > sp.lag2_inOpen ? sp.lag2_inClose : sp.lag2_inOpen) && /* 3rd closes within 1st rb */
        inClose > (sp.lag2_inClose < sp.lag2_inOpen ? sp.lag2_inClose : sp.lag2_inOpen) &&
        (((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) === 1 &&  /* when 1st is white */
          ((sp.lag1_inOpen < sp.lag1_inClose ? sp.lag1_inOpen : sp.lag1_inClose) > (sp.lag2_inOpen > sp.lag2_inClose ? sp.lag2_inOpen : sp.lag2_inClose)) || /* upside gap */
         ((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) === -1 && /* when 1st is black */
          ((sp.lag1_inOpen > sp.lag1_inClose ? sp.lag1_inOpen : sp.lag1_inClose) < (sp.lag2_inOpen < sp.lag2_inClose ? sp.lag2_inOpen : sp.lag2_inClose)))) /* downside gap */
    {
      cur_outInteger = ((((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) * 100) | 0);
    } else {
      cur_outInteger = 0;
    }
    return cur_outInteger;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outInteger;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): Cdlxsidegap3methodsStream {
    const c = new Cdlxsidegap3methodsStream(this.core);
    c.lag1_inOpen = this.lag1_inOpen;
    c.lag2_inOpen = this.lag2_inOpen;
    c.lag1_inClose = this.lag1_inClose;
    c.lag2_inClose = this.lag2_inClose;
    c.cur_outInteger = this.cur_outInteger;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function cdlxsidegap3methodsStepImpl(sp: Cdlxsidegap3methodsStream, inOpen: number, _inHigh: number, _inLow: number, inClose: number): void {
  if (((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) === ((sp.lag1_inClose >= sp.lag1_inOpen) ? 1 : -1) && /* 1st and 2nd of same color */
      ((sp.lag1_inClose >= sp.lag1_inOpen) ? 1 : -1) === (-((inClose >= inOpen) ? 1 : -1) | 0) && /* 3rd opposite color */
      inOpen < (sp.lag1_inClose > sp.lag1_inOpen ? sp.lag1_inClose : sp.lag1_inOpen) && /* 3rd opens within 2nd rb */
      inOpen > (sp.lag1_inClose < sp.lag1_inOpen ? sp.lag1_inClose : sp.lag1_inOpen) &&
      inClose < (sp.lag2_inClose > sp.lag2_inOpen ? sp.lag2_inClose : sp.lag2_inOpen) && /* 3rd closes within 1st rb */
      inClose > (sp.lag2_inClose < sp.lag2_inOpen ? sp.lag2_inClose : sp.lag2_inOpen) &&
      (((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) === 1 &&  /* when 1st is white */
        ((sp.lag1_inOpen < sp.lag1_inClose ? sp.lag1_inOpen : sp.lag1_inClose) > (sp.lag2_inOpen > sp.lag2_inClose ? sp.lag2_inOpen : sp.lag2_inClose)) || /* upside gap */
       ((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) === -1 && /* when 1st is black */
        ((sp.lag1_inOpen > sp.lag1_inClose ? sp.lag1_inOpen : sp.lag1_inClose) < (sp.lag2_inOpen < sp.lag2_inClose ? sp.lag2_inOpen : sp.lag2_inClose)))) /* downside gap */
  {
    sp.cur_outInteger = ((((sp.lag2_inClose >= sp.lag2_inOpen) ? 1 : -1) * 100) | 0);
  } else {
    sp.cur_outInteger = 0;
  }
  /* add the current range and subtract the first range: this is done after the pattern recognition
   * when avgPeriod is not 0, that means "compare with the previous candles" (it excludes the current candle)
   */
  sp.lag2_inOpen = sp.lag1_inOpen;
  sp.lag1_inOpen = inOpen;
  sp.lag2_inClose = sp.lag1_inClose;
  sp.lag1_inClose = inClose;
}

function cdlxsidegap3methodsOpenImpl(
  sp: Cdlxsidegap3methodsStream,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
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
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = cdlxsidegap3methodsLookbackPositional(core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Do the calculation using tight loops. */
  /* Add-up the initial period, except for the last value. */
  i = startIdx;
  /* Proceed with the calculation for the requested range.
   * Must have:
   * - first candle: white (black) candle
   * - second candle: white (black) candle
   * - upside (downside) gap between the first and the second real bodies
   * - third candle: black (white) candle that opens within the second real body and closes within the first real body
   */
  outIdx = 0;
  do {
    if (((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) && /* 1st and 2nd of same color */
        ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === (-((inClose[i] >= inOpen[i]) ? 1 : -1) | 0) && /* 3rd opposite color */
        inOpen[i] < (inClose[i - 1] > inOpen[i - 1] ? inClose[i - 1] : inOpen[i - 1]) && /* 3rd opens within 2nd rb */
        inOpen[i] > (inClose[i - 1] < inOpen[i - 1] ? inClose[i - 1] : inOpen[i - 1]) &&
        inClose[i] < (inClose[i - 2] > inOpen[i - 2] ? inClose[i - 2] : inOpen[i - 2]) && /* 3rd closes within 1st rb */
        inClose[i] > (inClose[i - 2] < inOpen[i - 2] ? inClose[i - 2] : inOpen[i - 2]) &&
        (((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === 1 &&  /* when 1st is white */
          ((inOpen[i - 1] < inClose[i - 1] ? inOpen[i - 1] : inClose[i - 1]) > (inOpen[i - 2] > inClose[i - 2] ? inOpen[i - 2] : inClose[i - 2])) || /* upside gap */
         ((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === -1 && /* when 1st is black */
          ((inOpen[i - 1] > inClose[i - 1] ? inOpen[i - 1] : inClose[i - 1]) < (inOpen[i - 2] < inClose[i - 2] ? inOpen[i - 2] : inClose[i - 2])))) /* downside gap */
    {
      outInteger[((outIdx++ * outStride) | 0)] = ((((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) * 100) | 0);
    } else {
      outInteger[((outIdx++ * outStride) | 0)] = 0;
    }
    /* add the current range and subtract the first range: this is done after the pattern recognition
     * when avgPeriod is not 0, that means "compare with the previous candles" (it excludes the current candle)
     */
    i += 1;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.lag1_inOpen = inOpen[historyLen - 1];
  sp.lag2_inOpen = inOpen[historyLen - 2];
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.lag2_inClose = inClose[historyLen - 2];
  sp.cur_outInteger = outInteger[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

function cdlxsidegap3methodsOpenSinkFrame(
  sp: Cdlxsidegap3methodsStream,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): RetCode {
  const core = sp.core;
  let i = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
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
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = cdlxsidegap3methodsLookbackPositional(core);
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Do the calculation using tight loops. */
  /* Add-up the initial period, except for the last value. */
  i = startIdx;
  /* Proceed with the calculation for the requested range.
   * Must have:
   * - first candle: white (black) candle
   * - second candle: white (black) candle
   * - upside (downside) gap between the first and the second real bodies
   * - third candle: black (white) candle that opens within the second real body and closes within the first real body
   */
  outIdx = 0;
  while (i < endIdx) {
    outIdx += 1;
    /* add the current range and subtract the first range: this is done after the pattern recognition
     * when avgPeriod is not 0, that means "compare with the previous candles" (it excludes the current candle)
     */
    i += 1;
  }
  if (((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) && /* 1st and 2nd of same color */
      ((inClose[i - 1] >= inOpen[i - 1]) ? 1 : -1) === (-((inClose[i] >= inOpen[i]) ? 1 : -1) | 0) && /* 3rd opposite color */
      inOpen[i] < (inClose[i - 1] > inOpen[i - 1] ? inClose[i - 1] : inOpen[i - 1]) && /* 3rd opens within 2nd rb */
      inOpen[i] > (inClose[i - 1] < inOpen[i - 1] ? inClose[i - 1] : inOpen[i - 1]) &&
      inClose[i] < (inClose[i - 2] > inOpen[i - 2] ? inClose[i - 2] : inOpen[i - 2]) && /* 3rd closes within 1st rb */
      inClose[i] > (inClose[i - 2] < inOpen[i - 2] ? inClose[i - 2] : inOpen[i - 2]) &&
      (((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === 1 &&  /* when 1st is white */
        ((inOpen[i - 1] < inClose[i - 1] ? inOpen[i - 1] : inClose[i - 1]) > (inOpen[i - 2] > inClose[i - 2] ? inOpen[i - 2] : inClose[i - 2])) || /* upside gap */
       ((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) === -1 && /* when 1st is black */
        ((inOpen[i - 1] > inClose[i - 1] ? inOpen[i - 1] : inClose[i - 1]) < (inOpen[i - 2] < inClose[i - 2] ? inOpen[i - 2] : inClose[i - 2])))) /* downside gap */
  {
    outInteger[0] = ((((inClose[i - 2] >= inOpen[i - 2]) ? 1 : -1) * 100) | 0);
    outIdx += 1;
  } else {
    outInteger[0] = 0;
    outIdx += 1;
  }
  /* add the current range and subtract the first range: this is done after the pattern recognition
   * when avgPeriod is not 0, that means "compare with the previous candles" (it excludes the current candle)
   */
  i += 1;
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.lag1_inOpen = inOpen[historyLen - 1];
  sp.lag2_inOpen = inOpen[historyLen - 2];
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.lag2_inClose = inClose[historyLen - 2];
  sp.cur_outInteger = outInteger[0];
  return RetCode.SUCCESS;
}

/** @internal */
export function cdlxsidegap3methodsOpenAndFillInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outInteger: Int32Array,
): Cdlxsidegap3methodsStream {
  const sp = Cdlxsidegap3methodsStream.of(core);
  const retCode = cdlxsidegap3methodsOpenImpl(sp, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outInteger, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CDLXSIDEGAP3METHODS openAndFill', inOpen.length, startIdx, cdlxsidegap3methodsLookbackPositional(core));
  }
  throw streamFailure('CDLXSIDEGAP3METHODS openAndFill', retCode);
}

/** @internal */
export function cdlxsidegap3methodsOpenInternal(
  core: Core,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
): Cdlxsidegap3methodsStream {
  const sp = Cdlxsidegap3methodsStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outInteger = new Int32Array(1);
  const retCode = cdlxsidegap3methodsOpenSinkFrame(sp, inOpen, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, sink_outInteger);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CDLXSIDEGAP3METHODS open', inOpen.length, startIdx, cdlxsidegap3methodsLookbackPositional(core));
  }
  throw streamFailure('CDLXSIDEGAP3METHODS open', retCode);
}

/** @internal */
export function cdlxsidegap3methodsOpenPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): Cdlxsidegap3methodsStream {
  requireArgument('CDLXSIDEGAP3METHODS open', 'prices.open', inOpen);
  requireHistory('CDLXSIDEGAP3METHODS open', 'prices.open', inOpen.length);
  requireArgument('CDLXSIDEGAP3METHODS open', 'prices.high', inHigh);
  requireArgument('CDLXSIDEGAP3METHODS open', 'prices.low', inLow);
  requireArgument('CDLXSIDEGAP3METHODS open', 'prices.close', inClose);
  requireHistoryLength('CDLXSIDEGAP3METHODS open', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('CDLXSIDEGAP3METHODS open', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('CDLXSIDEGAP3METHODS open', 'prices.close', inClose.length, inOpen.length);
  return cdlxsidegap3methodsOpenInternal(core, float64(inOpen), float64(inHigh), float64(inLow), float64(inClose), 0);
}

/** @internal */
export function cdlxsidegap3methodsOpenAndFillPositional(
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outInteger: Int32Array,
  core: Core = Core.DEFAULT,
): Cdlxsidegap3methodsStream {
  requireArgument('CDLXSIDEGAP3METHODS openAndFill', 'prices.open', inOpen);
  requireHistory('CDLXSIDEGAP3METHODS openAndFill', 'prices.open', inOpen.length);
  requireArgument('CDLXSIDEGAP3METHODS openAndFill', 'prices.high', inHigh);
  requireArgument('CDLXSIDEGAP3METHODS openAndFill', 'prices.low', inLow);
  requireArgument('CDLXSIDEGAP3METHODS openAndFill', 'prices.close', inClose);
  const guardOutLen = openFillCount('CDLXSIDEGAP3METHODS openAndFill', inOpen.length, cdlxsidegap3methodsLookbackPositional(core));
  requireHistoryLength('CDLXSIDEGAP3METHODS openAndFill', 'prices.high', inHigh.length, inOpen.length);
  requireHistoryLength('CDLXSIDEGAP3METHODS openAndFill', 'prices.low', inLow.length, inOpen.length);
  requireHistoryLength('CDLXSIDEGAP3METHODS openAndFill', 'prices.close', inClose.length, inOpen.length);
  requireOutput('CDLXSIDEGAP3METHODS openAndFill', 'outInteger', outInteger, guardOutLen, Int32Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outInteger.buffer === inOpenF64.buffer && outInteger.byteOffset === inOpenF64.byteOffset) {
    throw sharedMemory('CDLXSIDEGAP3METHODS openAndFill', 'outInteger', 'prices.open');
  }
  if (outInteger.buffer === inHighF64.buffer && outInteger.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CDLXSIDEGAP3METHODS openAndFill', 'outInteger', 'prices.high');
  }
  if (outInteger.buffer === inLowF64.buffer && outInteger.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CDLXSIDEGAP3METHODS openAndFill', 'outInteger', 'prices.low');
  }
  if (outInteger.buffer === inCloseF64.buffer && outInteger.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CDLXSIDEGAP3METHODS openAndFill', 'outInteger', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inOpenF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS openAndFill', 'outInteger', 'prices.open');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inHighF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS openAndFill', 'outInteger', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inLowF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS openAndFill', 'outInteger', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outInteger, inCloseF64)) {
    throw sharedMemory('CDLXSIDEGAP3METHODS openAndFill', 'outInteger', 'prices.close');
  }
  return cdlxsidegap3methodsOpenAndFillInternal(core, inOpenF64, inHighF64, inLowF64, inCloseF64, 0, new MInteger(), new MInteger(), outInteger);
}

/**
 * Opens a live CDLXSIDEGAP3METHODS stream over the warm-up history: `value()`
 * starts at the last history bar, bit-identical to {@link cdlxsidegap3methods}
 * there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link Cdlxsidegap3methodsOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cdlxsidegap3methodsLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input or
 *   histories of different lengths.
 *
 * @example
 * ```ts
 * import { cdlxsidegap3methodsOpen } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = cdlxsidegap3methodsOpen({ open, high, low, close });
 * const peeked = stream.peek(100.2, 101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.2, 101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function cdlxsidegap3methodsOpen(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: Cdlxsidegap3methodsOptions): Cdlxsidegap3methodsStream {
  requireArgument('CDLXSIDEGAP3METHODS open', 'prices', prices);
  const o = cdlxsidegap3methodsOptionsOf('CDLXSIDEGAP3METHODS open', options);
  const core = coreOf('CDLXSIDEGAP3METHODS open', o.core);
  return cdlxsidegap3methodsOpenPositional(prices.open, prices.high, prices.low, prices.close, core);
}

/**
 * {@link cdlxsidegap3methodsOpen} that also computes the outputs over the whole
 * history in the same pass, bit-identically to {@link cdlxsidegap3methods}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `open`: Open price of each bar. `high`: High price of each bar. `low`: Low price
 *   of each bar. `close`: Close price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link Cdlxsidegap3methodsOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link cdlxsidegap3methods} returns them; the range
 *   is the stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cdlxsidegap3methodsLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input,
 *   histories of different lengths or a buffer too short, of the wrong type or
 *   starting where another buffer or a `Float64Array` input starts, or, on a history
 *   long enough to open, one sharing memory with another buffer or a `Float64Array`
 *   input.
 *
 * @example
 * ```ts
 * import { cdlxsidegap3methodsOpenAndFill } from 'ta-lib';
 *
 * const open = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + ((i + 39) % 40 - 20) * ((i + 39) % 40 - 20) / 20.0);
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const { stream, begIdx, values } = cdlxsidegap3methodsOpenAndFill({ open, high, low, close });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function cdlxsidegap3methodsOpenAndFill(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: Cdlxsidegap3methodsOptions): Cdlxsidegap3methodsResult & { stream: Cdlxsidegap3methodsStream } {
  requireArgument('CDLXSIDEGAP3METHODS openAndFill', 'prices', prices);
  const o = cdlxsidegap3methodsOptionsOf('CDLXSIDEGAP3METHODS openAndFill', options);
  const core = coreOf('CDLXSIDEGAP3METHODS openAndFill', o.core);
  const capacity = fillCapacity(cdlxsidegap3methodsLookbackPositional(core), prices.open, prices.high, prices.low, prices.close);
  const outInteger = o.outInteger === undefined ? new Int32Array(capacity) : o.outInteger;
  const stream = cdlxsidegap3methodsOpenAndFillPositional(prices.open, prices.high, prices.low, prices.close, outInteger, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outInteger.length ? outInteger : outInteger.subarray(0, range.count) };
}
