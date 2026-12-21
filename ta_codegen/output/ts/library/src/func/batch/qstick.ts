// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin (@kevinlincg)
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY   Description
 *  -------------------------------------------------------------------
 *  081226 KL   Initial version.
 *  121426 MF,CC Fix #690. TA_SMA's new running-sum order.
 *  121526 MF,CC Stream alternate reads the leaving value at its step (#690).
 *  121726 MF,CC TA_SMA's periodic re-sum (#690).
 *  121926 MF,CC Stream divides by the period converted once (#690).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, qstickLookbackPositional, qstickOptionsOf } from '../shared/qstick.ts';
import type { QstickOptions, QstickResult, qstickLookback } from '../shared/qstick.ts';

/** @internal */
export function qstickImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inOpen: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let periodTotal = 0;
  let trailingValue = 0;
  let i = 0;
  let outIdx = 0;
  let trailingIdx = 0;
  let lookbackTotal = 0;
  let j = 0;
  let runEndIdx = 0;
  let resumInterval = 0;
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 10;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Qstick (Chande & Kroll, The New Technical Trader, 1994): a simple moving
   * average of the candle body, close minus open. Above zero means bodies
   * were predominantly bullish over the window; the zero crossings are the
   * signal.
   *
   * This is the arithmetic of ta_codegen/input/sma/sma.c with inReal[x]
   * replaced by (inClose[x] - inOpen[x]): the same running-sum order, the
   * same read-before-write of the trailing term, the same copy at period 1,
   * and the same divide by the period. The leaving value starts at 0.0, so
   * the first step is the exact add that ends sma.c's seed. Keeping the
   * arithmetic identical is what makes the composed reference in
   * test_composite.c -- TA_SUB followed by TA_SMA -- bit-exact rather than
   * merely close, so any future drift in either path is a hard failure
   * instead of a tolerance argument.
   *
   * In particular the last statement divides; it does NOT multiply by a
   * precomputed 1/period. Tulip's qstick.c multiplies, which costs it up to
   * one ULP against TA_SMA. Dividing buys the memcmp differential, which is
   * the stronger of the two gates.
   */
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = (optInTimePeriod - 1);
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
  /* The running total below is not a bit copy of the body at period 1. */
  if (optInTimePeriod === 1) {
    i = startIdx;
    outIdx = 0;
    if (i <= endIdx) {
      const _wn = endIdx - i + 1;
      const _w2_0 = outIdx;
      const _w0_0 = i;
      const _w1_0 = i;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        outReal[(_w2_0 + _wk) | 0] = inClose[(_w0_0 + _wk) | 0] - inOpen[(_w1_0 + _wk) | 0];
        outReal[(_w2_0 + _wk + 1) | 0] = inClose[(_w0_0 + _wk + 1) | 0] - inOpen[(_w1_0 + _wk + 1) | 0];
        outReal[(_w2_0 + _wk + 2) | 0] = inClose[(_w0_0 + _wk + 2) | 0] - inOpen[(_w1_0 + _wk + 2) | 0];
        outReal[(_w2_0 + _wk + 3) | 0] = inClose[(_w0_0 + _wk + 3) | 0] - inOpen[(_w1_0 + _wk + 3) | 0];
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        outReal[(_w2_0 + _wk) | 0] = inClose[(_w0_0 + _wk) | 0] - inOpen[(_w1_0 + _wk) | 0];
      }
      i += _wn;
      outIdx += _wn;
    }
  } else {
    /* Add-up the initial period, except for the last value. */
    periodTotal = 0.0;
    trailingIdx = startIdx - lookbackTotal;
    i = trailingIdx;
    while (i < startIdx) {
      periodTotal += (inClose[i] - inOpen[i]);
      i = i + 1;
    }
    /* Proceed with the calculation for the requested range.
     * Note that this algorithm allows outReal to be the same
     * buffer as either input.
     */
    trailingValue = 0.0;
    outIdx = 0;
    resumInterval = 4096;
    while (resumInterval < ((32 * optInTimePeriod) | 0)) {
      resumInterval <<= 1;
    }
    runEndIdx = startIdx + resumInterval - 1;
    while (i <= endIdx) {
      if (runEndIdx > endIdx) {
        runEndIdx = endIdx;
      }
      while (i <= runEndIdx) {
        periodTotal += (inClose[i] - inOpen[i]) - trailingValue;
        i = i + 1;
        trailingValue = (inClose[trailingIdx] - inOpen[trailingIdx]);
        trailingIdx = trailingIdx + 1;
        outReal[outIdx] = periodTotal / optInTimePeriod;
        outIdx = outIdx + 1;
      }
      /* sma.c's re-sum of the previous window, in its order. */
      if (i <= endIdx) {
        t0 = trailingValue;
        t1 = 0.0;
        t2 = 0.0;
        t3 = 0.0;
        j = i - lookbackTotal;
        while (j + 3 < i) {
          t1 += (inClose[j] - inOpen[j]);
          t2 += (inClose[j + 1] - inOpen[j + 1]);
          t3 += (inClose[j + 2] - inOpen[j + 2]);
          t0 += (inClose[j + 3] - inOpen[j + 3]);
          j += 4;
        }
        if (j < i) {
          t1 += (inClose[j] - inOpen[j]);
        }
        if (j + 1 < i) {
          t2 += (inClose[j + 1] - inOpen[j + 1]);
        }
        if (j + 2 < i) {
          t3 += (inClose[j + 2] - inOpen[j + 2]);
        }
        for (j = optInTimePeriod & 3; j > 0; j -= 1) {
          tempReal = t0;
          t0 = t1;
          t1 = t2;
          t2 = t3;
          t3 = tempReal;
        }
        periodTotal = t0 + t1 + (t2 + t3);
        runEndIdx = i + resumInterval - 1;
      }
    }
  }
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function qstickPositional(
  startIdx: number,
  endIdx: number,
  inOpen: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('QSTICK', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('QSTICK', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('QSTICK', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('QSTICK', startIdx, endIdx);
  }
  const guardLookback = qstickLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('QSTICK', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('QSTICK', 'prices.open', inOpen, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('QSTICK', 'prices.close', inClose, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('QSTICK', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inOpenF64 = float64(inOpen);
  const inCloseF64 = float64(inClose);
  let inOpenBody = inOpenF64;
  let inCloseBody = inCloseF64;
  if (outReal !== inOpenF64 && overlaps(outReal, inOpenF64)) {
    if (overlapsPartly(outReal, inOpenF64)) {
      throw sharedMemory('QSTICK', 'outReal', 'prices.open');
    }
    inOpenBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('QSTICK', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = qstickImpl(core, startIdx, endIdx, inOpenBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('QSTICK', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Tushar Chande and Stanley Kroll's Qstick (*The New Technical Trader*, 1994): a
 * simple moving average of the candle body, close minus open. It measures how
 * bullish or bearish the bodies have been over the window, independently of the
 * wicks — above zero the bodies closed up on balance, below zero they closed down,
 * and the zero-line crossings are the signal.
 *
 * Formula and more info at
 * [ta-lib.org/functions/qstick](https://ta-lib.org/functions/qstick).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link qstickLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `open`: Open price of
 *   each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link QstickOptions}.
 * @returns `begIdx` and the values; see {@link QstickResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type or a buffer sharing memory
 *   with a `Float64Array` input it is not. Checked before anything is written.
 *
 * @example
 * ```ts
 * import { qstick } from 'ta-lib';
 *
 * const open = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = qstick({ open, close }, { timePeriod: 10 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`cmo`](https://ta-lib.org/functions/cmo)
 * @see [`imi`](https://ta-lib.org/functions/imi)
 * @see [`mom`](https://ta-lib.org/functions/mom)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 */
export function qstick(prices: { open: ArrayLike<number>; high?: ArrayLike<number> | undefined; low?: ArrayLike<number> | undefined; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: QstickOptions): QstickResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('QSTICK', 'prices', prices);
  }
  const o = qstickOptionsOf('QSTICK', options);
  if (o.endIdx === undefined) {
    if (prices.open == null || typeof prices.open !== 'object' || !(prices.open.length >= 1) || !Number.isInteger(prices.open.length)) {
      requireSeries('QSTICK', 'prices.open', prices.open);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('QSTICK', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('QSTICK', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.open.length - 1 : o.endIdx;
  const inOpen = prices.open;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('QSTICK', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('QSTICK', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('QSTICK', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('QSTICK', startIdx, endIdx);
  }
  const guardLookback = qstickLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('QSTICK', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inOpen == null || typeof inOpen !== 'object' || !(inOpen.length >= guardInLen) || !Number.isInteger(inOpen.length)) {
    requireLength('QSTICK', 'prices.open', inOpen, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('QSTICK', 'prices.close', inClose, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('QSTICK', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inOpenSlot = Array.isArray(inOpen) ? inputSlot(0, inOpen, endIdx + 1) : null;
  const inOpenF64 = inOpenSlot === null ? float64(inOpen) : inOpenSlot;
  if (inOpenSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inOpenSlot[i] = inOpen[i];
    }
  }
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(1, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  let inOpenBody = inOpenF64;
  let inCloseBody = inCloseF64;
  if (outRealArg !== undefined && inOpenF64 === inOpen && outReal !== inOpenF64 && overlaps(outReal, inOpenF64)) {
    if (overlapsPartly(outReal, inOpenF64)) {
      throw sharedMemory('QSTICK', 'outReal', 'prices.open');
    }
    inOpenBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('QSTICK', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = qstickImpl(core, startIdx, endIdx, inOpenBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inOpenSlot);
  returnInput(1, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('QSTICK', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
