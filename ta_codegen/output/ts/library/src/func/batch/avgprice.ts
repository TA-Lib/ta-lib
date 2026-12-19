// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  010802 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 *  112605 MF   Fix outBegIdx when startIdx != 0
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlapsPartly, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { batchInput, returnInput } from '../../runtime/scratch.ts';
import { avgpriceLookbackPositional, avgpriceOptionsOf } from '../shared/avgprice.ts';
import type { AvgpriceOptions, AvgpriceResult, avgpriceLookback } from '../shared/avgprice.ts';

/** @internal */
export function avgpriceImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inOpen: Float64Array,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let outIdx = 0;
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  /* Average price = (High + Low + Open + Close) / 4 */
  outIdx = 0;
  i = startIdx;
  if (i <= endIdx) {
    const _wn = endIdx - i + 1;
    const _w4_0 = outIdx;
    const _w1_0 = i;
    const _w2_0 = i;
    const _w0_0 = i;
    const _w3_0 = i;
    for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
      outReal[(_w4_0 + _wk) | 0] = (inHigh[(_w1_0 + _wk) | 0] + inLow[(_w2_0 + _wk) | 0] + inClose[(_w0_0 + _wk) | 0] + inOpen[(_w3_0 + _wk) | 0]) / 4;
      outReal[(_w4_0 + _wk + 1) | 0] = (inHigh[(_w1_0 + _wk + 1) | 0] + inLow[(_w2_0 + _wk + 1) | 0] + inClose[(_w0_0 + _wk + 1) | 0] + inOpen[(_w3_0 + _wk + 1) | 0]) / 4;
      outReal[(_w4_0 + _wk + 2) | 0] = (inHigh[(_w1_0 + _wk + 2) | 0] + inLow[(_w2_0 + _wk + 2) | 0] + inClose[(_w0_0 + _wk + 2) | 0] + inOpen[(_w3_0 + _wk + 2) | 0]) / 4;
      outReal[(_w4_0 + _wk + 3) | 0] = (inHigh[(_w1_0 + _wk + 3) | 0] + inLow[(_w2_0 + _wk + 3) | 0] + inClose[(_w0_0 + _wk + 3) | 0] + inOpen[(_w3_0 + _wk + 3) | 0]) / 4;
    }
    for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
      outReal[(_w4_0 + _wk) | 0] = (inHigh[(_w1_0 + _wk) | 0] + inLow[(_w2_0 + _wk) | 0] + inClose[(_w0_0 + _wk) | 0] + inOpen[(_w3_0 + _wk) | 0]) / 4;
    }
    i += _wn;
    outIdx += _wn;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function avgpricePositional(
  startIdx: number,
  endIdx: number,
  inOpen: ArrayLike<number>,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('AVGPRICE', 'startIdx', startIdx);
  endIdx = requireInt32('AVGPRICE', 'endIdx', endIdx);
  requireIndexRange('AVGPRICE', startIdx, endIdx);
  const guardStart = clampedStart('AVGPRICE', startIdx, avgpriceLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('AVGPRICE', 'prices.open', inOpen, guardInLen);
  requireLength('AVGPRICE', 'prices.high', inHigh, guardInLen);
  requireLength('AVGPRICE', 'prices.low', inLow, guardInLen);
  requireLength('AVGPRICE', 'prices.close', inClose, guardInLen);
  requireOutput('AVGPRICE', 'outReal', outReal, guardOutLen, Float64Array);
  const inOpenF64 = float64(inOpen);
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  if (overlapsPartly(outReal, inOpenF64)) {
    throw sharedMemory('AVGPRICE', 'outReal', 'prices.open');
  }
  if (overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('AVGPRICE', 'outReal', 'prices.high');
  }
  if (overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('AVGPRICE', 'outReal', 'prices.low');
  }
  if (overlapsPartly(outReal, inCloseF64)) {
    throw sharedMemory('AVGPRICE', 'outReal', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = avgpriceImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AVGPRICE', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Average Price: the arithmetic mean of each bar's open, high, low, and close. A
 * price-transform overlap condensing OHLC into a single representative price.
 *
 * Formula and more info at
 * [ta-lib.org/functions/avgprice](https://ta-lib.org/functions/avgprice).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link avgpriceLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `open`: Open price of
 *   each bar. `high`: High price of each bar. `low`: Low price of each bar. `close`:
 *   Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AvgpriceOptions}.
 * @returns `begIdx` and the values; see {@link AvgpriceResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { avgprice } from 'ta-lib';
 *
 * const open = new Float64Array(252); // your data, oldest first
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = avgprice({ open, high, low, close });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`typprice`](https://ta-lib.org/functions/typprice)
 * @see [`wclprice`](https://ta-lib.org/functions/wclprice)
 */
export function avgprice(prices: { open: ArrayLike<number>; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AvgpriceOptions): AvgpriceResult {
  requireArgument('AVGPRICE', 'prices', prices);
  const o = avgpriceOptionsOf('AVGPRICE', options);
  if (o.endIdx === undefined) {
    requireSeries('AVGPRICE', 'prices.open', prices.open);
    requireSeries('AVGPRICE', 'prices.high', prices.high);
    requireSeries('AVGPRICE', 'prices.low', prices.low);
    requireSeries('AVGPRICE', 'prices.close', prices.close);
  }
  const core = coreOf('AVGPRICE', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.open.length - 1 : o.endIdx;
  const inOpen = prices.open;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  startIdx = requireInt32('AVGPRICE', 'startIdx', startIdx);
  endIdx = requireInt32('AVGPRICE', 'endIdx', endIdx);
  requireIndexRange('AVGPRICE', startIdx, endIdx);
  const guardStart = clampedStart('AVGPRICE', startIdx, avgpriceLookbackPositional(core));
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('AVGPRICE', 'prices.open', inOpen, guardInLen);
  requireLength('AVGPRICE', 'prices.high', inHigh, guardInLen);
  requireLength('AVGPRICE', 'prices.low', inLow, guardInLen);
  requireLength('AVGPRICE', 'prices.close', inClose, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('AVGPRICE', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inOpenF64 = batchInput(0, inOpen);
  const inHighF64 = batchInput(1, inHigh);
  const inLowF64 = batchInput(2, inLow);
  const inCloseF64 = batchInput(3, inClose);
  if (outRealArg !== undefined && inOpenF64 === inOpen && overlapsPartly(outReal, inOpenF64)) {
    throw sharedMemory('AVGPRICE', 'outReal', 'prices.open');
  }
  if (outRealArg !== undefined && inHighF64 === inHigh && overlapsPartly(outReal, inHighF64)) {
    throw sharedMemory('AVGPRICE', 'outReal', 'prices.high');
  }
  if (outRealArg !== undefined && inLowF64 === inLow && overlapsPartly(outReal, inLowF64)) {
    throw sharedMemory('AVGPRICE', 'outReal', 'prices.low');
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && overlapsPartly(outReal, inCloseF64)) {
    throw sharedMemory('AVGPRICE', 'outReal', 'prices.close');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = avgpriceImpl(core, startIdx, endIdx, inOpenF64, inHighF64, inLowF64, inCloseF64, outBegIdx, outNBElement, outReal);
  returnInput(0, inOpenF64, inOpen);
  returnInput(1, inHighF64, inHigh);
  returnInput(2, inLowF64, inLow);
  returnInput(3, inCloseF64, inClose);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AVGPRICE', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
