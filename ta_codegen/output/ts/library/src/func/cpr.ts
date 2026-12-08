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
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  112826 MF,CC  First version (#626).
 */

import { NO_OPTIONS, badSink, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, requireArgument, requireHistory, requireHistoryLength, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';

/** @internal */
export function cprLookbackPositional(_core: Core = Core.DEFAULT): number {
  return 1;
}

/** @internal */
export function cprDisplayShiftPositional(outputIdx: number, _core: Core = Core.DEFAULT): number {
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 3) {
    return -2147483648;
  }
  return 0;
}

/** @internal */
export function cprImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let h = 0;
  let l = 0;
  let c = 0;
  let p = 0;
  let bc = 0;
  let tc = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if ((outRealUpperBand.buffer === outRealMiddleBand.buffer && outRealUpperBand.byteOffset === outRealMiddleBand.byteOffset) || (outRealUpperBand.buffer === outRealLowerBand.buffer && outRealUpperBand.byteOffset === outRealLowerBand.byteOffset) || (outRealMiddleBand.buffer === outRealLowerBand.buffer && outRealMiddleBand.byteOffset === outRealLowerBand.byteOffset)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx < 1) {
    startIdx = 1;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outIdx = 0;
  i = startIdx;
  if (i <= endIdx) {
    const _wn = endIdx - i + 1;
    const _w1_0 = i - 1;
    const _w2_0 = i - 1;
    const _w0_0 = i - 1;
    const _w4_0 = outIdx;
    const _w5_0 = outIdx;
    const _w3_0 = outIdx;
    for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
      /* Read all three inputs before any store: an output may alias an input,
       * and at startIdx 1 the slot written is the slot read.
       */
      h = inHigh[(_w1_0 + _wk) | 0];
      l = inLow[(_w2_0 + _wk) | 0];
      c = inClose[(_w0_0 + _wk) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk) | 0] = (tc < bc) ? tc : bc;
      h = inHigh[(_w1_0 + _wk + 1) | 0];
      l = inLow[(_w2_0 + _wk + 1) | 0];
      c = inClose[(_w0_0 + _wk + 1) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk + 1) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk + 1) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk + 1) | 0] = (tc < bc) ? tc : bc;
      h = inHigh[(_w1_0 + _wk + 2) | 0];
      l = inLow[(_w2_0 + _wk + 2) | 0];
      c = inClose[(_w0_0 + _wk + 2) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk + 2) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk + 2) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk + 2) | 0] = (tc < bc) ? tc : bc;
      h = inHigh[(_w1_0 + _wk + 3) | 0];
      l = inLow[(_w2_0 + _wk + 3) | 0];
      c = inClose[(_w0_0 + _wk + 3) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk + 3) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk + 3) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk + 3) | 0] = (tc < bc) ? tc : bc;
    }
    for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
      /* Read all three inputs before any store: an output may alias an input,
       * and at startIdx 1 the slot written is the slot read.
       */
      h = inHigh[(_w1_0 + _wk) | 0];
      l = inLow[(_w2_0 + _wk) | 0];
      c = inClose[(_w0_0 + _wk) | 0];
      p = (h + l + c) / 3.0;
      bc = (h + l) / 2.0;
      tc = p - bc + p;
      outRealMiddleBand[(_w4_0 + _wk) | 0] = p;
      outRealUpperBand[(_w5_0 + _wk) | 0] = (tc < bc) ? bc : tc;
      outRealLowerBand[(_w3_0 + _wk) | 0] = (tc < bc) ? tc : bc;
    }
    i += _wn;
    outIdx += _wn;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function cprPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('CPR', 'startIdx', startIdx);
  endIdx = requireInt32('CPR', 'endIdx', endIdx);
  requireIndexRange('CPR', startIdx, endIdx);
  const guardStart = clampedStart('CPR', startIdx, cprLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('CPR', 'prices.high', inHigh, guardInLen);
  requireLength('CPR', 'prices.low', inLow, guardInLen);
  requireLength('CPR', 'prices.close', inClose, guardInLen);
  requireOutput('CPR', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  requireOutput('CPR', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  requireOutput('CPR', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (overlapsPartly(outRealUpperBand, inHighF64)) {
    throw sharedMemory('CPR', 'outUpperBand', 'prices.high');
  }
  if (overlapsPartly(outRealUpperBand, inLowF64)) {
    throw sharedMemory('CPR', 'outUpperBand', 'prices.low');
  }
  if (overlapsPartly(outRealUpperBand, inCloseF64)) {
    throw sharedMemory('CPR', 'outUpperBand', 'prices.close');
  }
  if (overlapsPartly(outRealMiddleBand, inHighF64)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'prices.high');
  }
  if (overlapsPartly(outRealMiddleBand, inLowF64)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'prices.low');
  }
  if (overlapsPartly(outRealMiddleBand, inCloseF64)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'prices.close');
  }
  if (overlapsPartly(outRealLowerBand, inHighF64)) {
    throw sharedMemory('CPR', 'outLowerBand', 'prices.high');
  }
  if (overlapsPartly(outRealLowerBand, inLowF64)) {
    throw sharedMemory('CPR', 'outLowerBand', 'prices.low');
  }
  if (overlapsPartly(outRealLowerBand, inCloseF64)) {
    throw sharedMemory('CPR', 'outLowerBand', 'prices.close');
  }
  if (overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('CPR', 'outUpperBand', 'outMiddleBand');
  }
  if (overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('CPR', 'outUpperBand', 'outLowerBand');
  }
  if (overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cprImpl(core, startIdx, endIdx, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CPR', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link cpr}, {@link cprLookback}, {@link cprDisplayShift},
 * {@link cprOpen} and {@link cprOpenAndFill}. Every key is optional: an omitted or
 * `undefined` key takes its default, and a call ignores the keys it has no use
 * for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface CprOptions {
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
   * Buffer for `outUpperBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outUpperBand?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outMiddleBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outMiddleBand?: Float64Array<ArrayBuffer> | undefined;
  /**
   * Buffer for `outLowerBand`, written from index 0 and allocated when omitted. It
   * must hold the values produced (for a batch call the input length always
   * suffices, for an `OpenAndFill` `historyLen - lookback`), and share no memory
   * with another buffer or with an input; a batch call may compute in place over a
   * `Float64Array` input of the same length.
   */
  outLowerBand?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function cprOptionsOf(funcName: string, options: CprOptions | undefined): CprOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outUpperBand' && k !== 'outMiddleBand' && k !== 'outLowerBand') {
      unknownOption(funcName, options, k, 'startIdx endIdx core outUpperBand outMiddleBand outLowerBand');
    }
  }
  return options;
}

/** What {@link cpr} returns, and {@link cprOpenAndFill} with its stream. */
export interface CprResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * The higher of the two outer lines. `outUpperBand[k]` is the value at input bar
   * `begIdx + k`.
   */
  outUpperBand: Float64Array<ArrayBuffer>;
  /** The central pivot. `outMiddleBand[k]` is the value at input bar `begIdx + k`. */
  outMiddleBand: Float64Array<ArrayBuffer>;
  /**
   * The lower of the two outer lines. `outLowerBand[k]` is the value at input bar
   * `begIdx + k`.
   */
  outLowerBand: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link cpr} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CprOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cprLookback(options?: CprOptions): number {
  const o = cprOptionsOf('CPR lookback', options);
  return cprLookbackPositional(coreOf('CPR lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link cpr}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CprOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function cprDisplayShift(outputIdx: number, options?: CprOptions): number {
  const o = cprOptionsOf('CPR displayShift', options);
  return cprDisplayShiftPositional(outputIdx, coreOf('CPR displayShift', o.core));
}

/**
 * Central Pivot Range: a central pivot and two lines straddling it, computed from
 * the previous bar's high, low and close and held for the current bar. The
 * distance between the outer lines is the reading: an unusually narrow range tends
 * to precede a trending bar, an unusually wide one a rangebound bar.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cpr](https://ta-lib.org/functions/cpr).
 *
 * **Notes**
 * - The levels come from the previous bar, so the bars fed in set the period of
 *   the range: daily bars give the daily range drawn over an intraday session,
 *   weekly bars the weekly one.
 * - The two outer lines are the midpoint of the previous bar's high and low, and
 *   that midpoint mirrored across the pivot. The mirrored line is the higher one
 *   when the previous close is above the midpoint and the lower one when it is
 *   below, so the outputs are ordered at every bar: the upper output is always the
 *   higher line. Ochoa labels the levels the same way.
 * - The first bar produces no value because it has no previous bar.
 *
 * `outUpperBand[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link cprLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CprOptions}.
 * @returns `begIdx` and the values; see {@link CprResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an input too short for the
 *   range, a buffer that is empty, too short or of the wrong type, two buffers
 *   sharing memory or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { cpr } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const {
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = cpr({ high, low, close });
 * console.log(outUpperBand.length + ' values from bar ' + begIdx + ':');
 * console.log('outUpperBand = [' + outUpperBand[0]?.toFixed(4) + ', ..., ' + outUpperBand[outUpperBand.length - 1]?.toFixed(4) + ']');
 * console.log('outMiddleBand = [' + outMiddleBand[0]?.toFixed(4) + ', ..., ' + outMiddleBand[outMiddleBand.length - 1]?.toFixed(4) + ']');
 * console.log('outLowerBand = [' + outLowerBand[0]?.toFixed(4) + ', ..., ' + outLowerBand[outLowerBand.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`typprice`](https://ta-lib.org/functions/typprice)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`donchian`](https://ta-lib.org/functions/donchian)
 */
export function cpr(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CprOptions): CprResult {
  requireArgument('CPR', 'prices', prices);
  const o = cprOptionsOf('CPR', options);
  if (o.endIdx === undefined) {
    requireSeries('CPR', 'prices.high', prices.high);
    requireSeries('CPR', 'prices.low', prices.low);
    requireSeries('CPR', 'prices.close', prices.close);
  }
  const core = coreOf('CPR', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealUpperBandArg = o.outUpperBand;
  const outRealMiddleBandArg = o.outMiddleBand;
  const outRealLowerBandArg = o.outLowerBand;
  startIdx = requireInt32('CPR', 'startIdx', startIdx);
  endIdx = requireInt32('CPR', 'endIdx', endIdx);
  requireIndexRange('CPR', startIdx, endIdx);
  const guardStart = clampedStart('CPR', startIdx, cprLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('CPR', 'prices.high', inHigh, guardInLen);
  requireLength('CPR', 'prices.low', inLow, guardInLen);
  requireLength('CPR', 'prices.close', inClose, guardInLen);
  if (outRealUpperBandArg !== undefined) {
    requireOutput('CPR', 'outUpperBand', outRealUpperBandArg, guardOutLen, Float64Array);
  }
  if (outRealMiddleBandArg !== undefined) {
    requireOutput('CPR', 'outMiddleBand', outRealMiddleBandArg, guardOutLen, Float64Array);
  }
  if (outRealLowerBandArg !== undefined) {
    requireOutput('CPR', 'outLowerBand', outRealLowerBandArg, guardOutLen, Float64Array);
  }
  const outRealUpperBand = outRealUpperBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealUpperBandArg;
  const outRealMiddleBand = outRealMiddleBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealMiddleBandArg;
  const outRealLowerBand = outRealLowerBandArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealLowerBandArg;
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outRealUpperBandArg !== undefined && overlapsPartly(outRealUpperBand, inHighF64)) {
    throw sharedMemory('CPR', 'outUpperBand', 'prices.high');
  }
  if (outRealUpperBandArg !== undefined && overlapsPartly(outRealUpperBand, inLowF64)) {
    throw sharedMemory('CPR', 'outUpperBand', 'prices.low');
  }
  if (outRealUpperBandArg !== undefined && overlapsPartly(outRealUpperBand, inCloseF64)) {
    throw sharedMemory('CPR', 'outUpperBand', 'prices.close');
  }
  if (outRealMiddleBandArg !== undefined && overlapsPartly(outRealMiddleBand, inHighF64)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'prices.high');
  }
  if (outRealMiddleBandArg !== undefined && overlapsPartly(outRealMiddleBand, inLowF64)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'prices.low');
  }
  if (outRealMiddleBandArg !== undefined && overlapsPartly(outRealMiddleBand, inCloseF64)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'prices.close');
  }
  if (outRealLowerBandArg !== undefined && overlapsPartly(outRealLowerBand, inHighF64)) {
    throw sharedMemory('CPR', 'outLowerBand', 'prices.high');
  }
  if (outRealLowerBandArg !== undefined && overlapsPartly(outRealLowerBand, inLowF64)) {
    throw sharedMemory('CPR', 'outLowerBand', 'prices.low');
  }
  if (outRealLowerBandArg !== undefined && overlapsPartly(outRealLowerBand, inCloseF64)) {
    throw sharedMemory('CPR', 'outLowerBand', 'prices.close');
  }
  if (outRealUpperBandArg !== undefined && outRealMiddleBandArg !== undefined && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('CPR', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('CPR', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBandArg !== undefined && outRealLowerBandArg !== undefined && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('CPR', 'outMiddleBand', 'outLowerBand');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cprImpl(core, startIdx, endIdx, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CPR', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outUpperBand: count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, count), outMiddleBand: count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, count), outLowerBand: count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live CPR stream: one value per closed bar, bit-identical to {@link cpr} over
 * the same series. Open it with {@link cprOpen} or {@link cprOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cpr](https://ta-lib.org/functions/cpr).
 */
export class CprStream {
  /** @internal */
  core: Core;
  /** @internal */
  lag1_inHigh: number = 0;
  /** @internal */
  lag1_inLow: number = 0;
  /** @internal */
  lag1_inClose: number = 0;
  /** @internal */
  cur_outRealUpperBand: number = 0;
  /** @internal */
  cur_outRealMiddleBand: number = 0;
  /** @internal */
  cur_outRealLowerBand: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): CprStream {
    return new CprStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link cpr} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('CPR advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link CprOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(high: number, low: number, close: number, out?: CprOut): CprOut {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('CPR update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('CPR update', 'CprOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('CPR update', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    cprStepImpl(this, high, low, close);
    this.outRangeCount++;
    if (out === undefined) {
      out = new CprOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param high - The bar's `high` value: High price of each bar.
   * @param low - The bar's `low` value: Low price of each bar.
   * @param close - The bar's `close` value: Close price of each bar.
   * @param out - Receives the outputs and is returned; a new {@link CprOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(high: number, low: number, close: number, out?: CprOut): CprOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('CPR peek', 'CprOut');
    }
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      throw nonFiniteBar('CPR peek', !Number.isFinite(high) ? 'high' : !Number.isFinite(low) ? 'low' : 'close');
    }
    const sp = this;
    let h = 0;
    let l = 0;
    let c = 0;
    let p = 0;
    let bc = 0;
    let tc = 0;
    let cur_outRealLowerBand = 0;
    let cur_outRealMiddleBand = 0;
    let cur_outRealUpperBand = 0;
    /* Read all three inputs before any store: an output may alias an input,
     * and at startIdx 1 the slot written is the slot read.
     */
    h = sp.lag1_inHigh;
    l = sp.lag1_inLow;
    c = sp.lag1_inClose;
    p = (h + l + c) / 3.0;
    bc = (h + l) / 2.0;
    tc = p - bc + p;
    cur_outRealMiddleBand = p;
    cur_outRealUpperBand = (tc < bc) ? bc : tc;
    cur_outRealLowerBand = (tc < bc) ? tc : bc;
    if (out === undefined) {
      out = new CprOut();
    }
    out.outUpperBand = cur_outRealUpperBand;
    out.outMiddleBand = cur_outRealMiddleBand;
    out.outLowerBand = cur_outRealLowerBand;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link CprOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: CprOut): CprOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('CPR value', 'CprOut');
    }
    if (out === undefined) {
      out = new CprOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): CprStream {
    const c = new CprStream(this.core);
    c.lag1_inHigh = this.lag1_inHigh;
    c.lag1_inLow = this.lag1_inLow;
    c.lag1_inClose = this.lag1_inClose;
    c.cur_outRealUpperBand = this.cur_outRealUpperBand;
    c.cur_outRealMiddleBand = this.cur_outRealMiddleBand;
    c.cur_outRealLowerBand = this.cur_outRealLowerBand;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one CPR bar, as `update`, `peek` and `value` return them. Passed
 * back to one of them, it is filled and returned again, so no result object is
 * created; it holds its values until the next call that writes it. A new one holds
 * `NaN`.
 */
export class CprOut {
  /** The higher of the two outer lines. */
  outUpperBand: number = NaN;
  /** The central pivot. */
  outMiddleBand: number = NaN;
  /** The lower of the two outer lines. */
  outLowerBand: number = NaN;
}

function cprStepImpl(sp: CprStream, inHigh: number, inLow: number, inClose: number): void {
  let h = 0;
  let l = 0;
  let c = 0;
  let p = 0;
  let bc = 0;
  let tc = 0;
  /* Read all three inputs before any store: an output may alias an input,
   * and at startIdx 1 the slot written is the slot read.
   */
  h = sp.lag1_inHigh;
  l = sp.lag1_inLow;
  c = sp.lag1_inClose;
  p = (h + l + c) / 3.0;
  bc = (h + l) / 2.0;
  tc = p - bc + p;
  sp.cur_outRealMiddleBand = p;
  sp.cur_outRealUpperBand = (tc < bc) ? bc : tc;
  sp.cur_outRealLowerBand = (tc < bc) ? tc : bc;
  sp.lag1_inHigh = inHigh;
  sp.lag1_inLow = inLow;
  sp.lag1_inClose = inClose;
}

function cprOpenImpl(
  sp: CprStream,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let h = 0;
  let l = 0;
  let c = 0;
  let p = 0;
  let bc = 0;
  let tc = 0;
  const historyLen = inHigh.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (inLow.length !== inHigh.length || inClose.length !== inHigh.length) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (startIdx < 1) {
    startIdx = 1;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outIdx = 0;
  for (i = startIdx; i <= endIdx; i += 1) {
    /* Read all three inputs before any store: an output may alias an input,
     * and at startIdx 1 the slot written is the slot read.
     */
    h = inHigh[i - 1];
    l = inLow[i - 1];
    c = inClose[i - 1];
    p = (h + l + c) / 3.0;
    bc = (h + l) / 2.0;
    tc = p - bc + p;
    outRealMiddleBand[((outIdx * outStride) | 0)] = p;
    outRealUpperBand[((outIdx * outStride) | 0)] = (tc < bc) ? bc : tc;
    outRealLowerBand[((outIdx * outStride) | 0)] = (tc < bc) ? tc : bc;
    outIdx += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  sp.lag1_inHigh = inHigh[historyLen - 1];
  sp.lag1_inLow = inLow[historyLen - 1];
  sp.lag1_inClose = inClose[historyLen - 1];
  sp.cur_outRealUpperBand = outRealUpperBand[(outNBElement.value - 1) * outStride];
  sp.cur_outRealMiddleBand = outRealMiddleBand[(outNBElement.value - 1) * outStride];
  sp.cur_outRealLowerBand = outRealLowerBand[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function cprOpenAndFillInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): CprStream {
  const sp = CprStream.of(core);
  const retCode = cprOpenImpl(sp, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CPR openAndFill', inHigh.length, startIdx, cprLookbackPositional(core));
  }
  throw streamFailure('CPR openAndFill', retCode);
}

/** @internal */
export function cprOpenInternal(
  core: Core,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  startIdx: number,
): CprStream {
  const sp = CprStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outRealUpperBand = new Float64Array(1);
  const sink_outRealMiddleBand = new Float64Array(1);
  const sink_outRealLowerBand = new Float64Array(1);
  const retCode = cprOpenImpl(sp, inHigh, inLow, inClose, startIdx, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CPR open', inHigh.length, startIdx, cprLookbackPositional(core));
  }
  throw streamFailure('CPR open', retCode);
}

/** @internal */
export function cprOpenPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  core: Core = Core.DEFAULT,
): CprStream {
  requireArgument('CPR open', 'prices.high', inHigh);
  requireHistory('CPR open', 'prices.high', inHigh.length);
  requireArgument('CPR open', 'prices.low', inLow);
  requireArgument('CPR open', 'prices.close', inClose);
  requireHistoryLength('CPR open', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('CPR open', 'prices.close', inClose.length, inHigh.length);
  return cprOpenInternal(core, float64(inHigh), float64(inLow), float64(inClose), 0);
}

/** @internal */
export function cprOpenAndFillPositional(
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): CprStream {
  requireArgument('CPR openAndFill', 'prices.high', inHigh);
  requireHistory('CPR openAndFill', 'prices.high', inHigh.length);
  requireArgument('CPR openAndFill', 'prices.low', inLow);
  requireArgument('CPR openAndFill', 'prices.close', inClose);
  const guardOutLen = openFillCount('CPR openAndFill', inHigh.length, cprLookbackPositional(core));
  requireHistoryLength('CPR openAndFill', 'prices.low', inLow.length, inHigh.length);
  requireHistoryLength('CPR openAndFill', 'prices.close', inClose.length, inHigh.length);
  requireOutput('CPR openAndFill', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  requireOutput('CPR openAndFill', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  requireOutput('CPR openAndFill', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (outRealUpperBand.buffer === inHighF64.buffer && outRealUpperBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'prices.high');
  }
  if (outRealUpperBand.buffer === inLowF64.buffer && outRealUpperBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'prices.low');
  }
  if (outRealUpperBand.buffer === inCloseF64.buffer && outRealUpperBand.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'prices.close');
  }
  if (outRealMiddleBand.buffer === inHighF64.buffer && outRealMiddleBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outMiddleBand', 'prices.high');
  }
  if (outRealMiddleBand.buffer === inLowF64.buffer && outRealMiddleBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outMiddleBand', 'prices.low');
  }
  if (outRealMiddleBand.buffer === inCloseF64.buffer && outRealMiddleBand.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outMiddleBand', 'prices.close');
  }
  if (outRealLowerBand.buffer === inHighF64.buffer && outRealLowerBand.byteOffset === inHighF64.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outLowerBand', 'prices.high');
  }
  if (outRealLowerBand.buffer === inLowF64.buffer && outRealLowerBand.byteOffset === inLowF64.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outLowerBand', 'prices.low');
  }
  if (outRealLowerBand.buffer === inCloseF64.buffer && outRealLowerBand.byteOffset === inCloseF64.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outLowerBand', 'prices.close');
  }
  if (outRealUpperBand.buffer === outRealMiddleBand.buffer && outRealUpperBand.byteOffset === outRealMiddleBand.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBand.buffer === outRealLowerBand.buffer && outRealUpperBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBand.buffer === outRealLowerBand.buffer && outRealMiddleBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('CPR openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inHighF64)) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inLowF64)) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inCloseF64)) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inHighF64)) {
    throw sharedMemory('CPR openAndFill', 'outMiddleBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inLowF64)) {
    throw sharedMemory('CPR openAndFill', 'outMiddleBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inCloseF64)) {
    throw sharedMemory('CPR openAndFill', 'outMiddleBand', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inHighF64)) {
    throw sharedMemory('CPR openAndFill', 'outLowerBand', 'prices.high');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inLowF64)) {
    throw sharedMemory('CPR openAndFill', 'outLowerBand', 'prices.low');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inCloseF64)) {
    throw sharedMemory('CPR openAndFill', 'outLowerBand', 'prices.close');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('CPR openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('CPR openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  return cprOpenAndFillInternal(core, inHighF64, inLowF64, inCloseF64, 0, new MInteger(), new MInteger(), outRealUpperBand, outRealMiddleBand, outRealLowerBand);
}

/**
 * Opens a live CPR stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link cpr} there.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CprOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cprLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input or histories of different lengths.
 *
 * @example
 * ```ts
 * import { cprOpen } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const stream = cprOpen({ high, low, close });
 * const peeked = stream.peek(101.4, 99.1, 100.9); // a forming bar: commits nothing
 * const updated = stream.update(101.4, 99.1, 100.9); // the bar closes
 * ```
 */
export function cprOpen(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CprOptions): CprStream {
  requireArgument('CPR open', 'prices', prices);
  const o = cprOptionsOf('CPR open', options);
  const core = coreOf('CPR open', o.core);
  return cprOpenPositional(prices.high, prices.low, prices.close, core);
}

/**
 * {@link cprOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link cpr}.
 *
 * @param prices - Warm-up history. One series per price component this function
 *   reads, all of one length; other components may be present and are ignored.
 *   `high`: High price of each bar. `low`: Low price of each bar. `close`: Close
 *   price of each bar.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link CprOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link cpr} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cprLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, histories of different lengths or
 *   a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { cprOpenAndFill } from 'ta-lib';
 *
 * const high = Float64Array.from({ length: 252 }, (_, i) =>
 *   92 + ((i % 40 - 20) * (i % 40 - 20) + (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const low = Float64Array.from({ length: 252 }, (_, i) =>
 *   88 + ((i % 40 - 20) * (i % 40 - 20) - (i % 13 - 6) * (i % 13 - 6)) / 20.0);
 * const close = Float64Array.from({ length: 252 }, (_, i) =>
 *   88.4 + ((i % 40 - 20) * (i % 40 - 20) + 4 * (i % 9 - 4) * (i % 9 - 4)) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = cprOpenAndFill({ high, low, close });
 * // outUpperBand[k] is the value at bar begIdx + k
 * ```
 */
export function cprOpenAndFill(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CprOptions): CprResult & { stream: CprStream } {
  requireArgument('CPR openAndFill', 'prices', prices);
  const o = cprOptionsOf('CPR openAndFill', options);
  const core = coreOf('CPR openAndFill', o.core);
  const capacity = fillCapacity(cprLookbackPositional(core), prices.high, prices.low, prices.close);
  const outRealUpperBand = o.outUpperBand === undefined ? new Float64Array(capacity) : o.outUpperBand;
  const outRealMiddleBand = o.outMiddleBand === undefined ? new Float64Array(capacity) : o.outMiddleBand;
  const outRealLowerBand = o.outLowerBand === undefined ? new Float64Array(capacity) : o.outLowerBand;
  const stream = cprOpenAndFillPositional(prices.high, prices.low, prices.close, outRealUpperBand, outRealMiddleBand, outRealLowerBand, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outUpperBand: range.count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, range.count), outMiddleBand: range.count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, range.count), outLowerBand: range.count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, range.count) };
}
