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
 *  112400 MF   Template creation.
 *  052603 MF   Adapt code to compile with .NET Managed C++
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, momLookbackPositional, momOptionsOf } from '../shared/mom.ts';
import type { MomOptions, MomResult, momLookback } from '../shared/mom.ts';

/** @internal */
export function momImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let inIdx = 0;
  let outIdx = 0;
  let trailingIdx = 0;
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
  /* The interpretation of the rate of change varies widely depending
   * which software and/or books you are refering to.
   *
   * The following is the table of Rate-Of-Change implemented in TA-LIB:
   *       MOM     = (price - prevPrice)         [Momentum]
   *       ROC     = ((price/prevPrice)-1)*100   [Rate of change]
   *       ROCP    = (price-prevPrice)/prevPrice [Rate of change Percentage]
   *       ROCR    = (price/prevPrice)           [Rate of change ratio]
   *       ROCR100 = (price/prevPrice)*100       [Rate of change ratio 100 Scale]
   *
   * Here are the equivalent function in other software:
   *       TA-Lib  |   Tradestation   |    Metastock
   *       =================================================
   *       MOM     |   Momentum       |    ROC (Point)
   *       ROC     |   ROC            |    ROC (Percent)
   *       ROCP    |   PercentChange  |    -
   *       ROCR    |   -              |    -
   *       ROCR100 |   -              |    MO
   *
   * The MOM function is the only one who is not normalized, and thus
   * should be avoided for comparing different time serie of prices.
   *
   * ROC and ROCP are centered at zero and can have positive and negative
   * value. Here are some equivalence:
   *    ROC = ROCP/100
   *        = ((price-prevPrice)/prevPrice)/100
   *        = ((price/prevPrice)-1)*100
   *
   * ROCR and ROCR100 are ratio respectively centered at 1 and 100 and are
   * always positive values.
   */
  /* Move up the start index if there is not
   * enough initial data.
   */
  if (startIdx < optInTimePeriod) {
    startIdx = optInTimePeriod;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Calculate Momentum:
   *    Just substract the value from 'period' ago from
   *    current value.
   */
  outIdx = 0;
  inIdx = startIdx;
  trailingIdx = startIdx - optInTimePeriod;
  if (inIdx <= endIdx) {
    const _wn = endIdx - inIdx + 1;
    const _w2_0 = outIdx;
    const _w0_0 = inIdx;
    const _w1_0 = trailingIdx;
    for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
      outReal[(_w2_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0] - inReal[(_w1_0 + _wk) | 0];
      outReal[(_w2_0 + _wk + 1) | 0] = inReal[(_w0_0 + _wk + 1) | 0] - inReal[(_w1_0 + _wk + 1) | 0];
      outReal[(_w2_0 + _wk + 2) | 0] = inReal[(_w0_0 + _wk + 2) | 0] - inReal[(_w1_0 + _wk + 2) | 0];
      outReal[(_w2_0 + _wk + 3) | 0] = inReal[(_w0_0 + _wk + 3) | 0] - inReal[(_w1_0 + _wk + 3) | 0];
    }
    for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
      outReal[(_w2_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0] - inReal[(_w1_0 + _wk) | 0];
    }
    inIdx += _wn;
    outIdx += _wn;
    trailingIdx += _wn;
  }
  /* Set output limits. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function momPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MOM', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MOM', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MOM', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MOM', startIdx, endIdx);
  }
  const guardLookback = momLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MOM', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MOM', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('MOM', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('MOM', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = momImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MOM', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Momentum: current price minus the price timePeriod bars ago. The absolute
 * (unnormalized) rate of change. Positive = price rose over the period, negative =
 * fell; centered at zero.
 *
 * Formula and more info at
 * [ta-lib.org/functions/mom](https://ta-lib.org/functions/mom).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link momLookback} is a success with empty outputs.
 *
 * @param real - Input price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MomOptions}.
 * @returns `begIdx` and the values; see {@link MomResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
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
 * import { mom } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = mom(series, { timePeriod: 10 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`roc`](https://ta-lib.org/functions/roc)
 * @see [`rocp`](https://ta-lib.org/functions/rocp)
 * @see [`rocr`](https://ta-lib.org/functions/rocr)
 * @see [`rocr100`](https://ta-lib.org/functions/rocr100)
 */
export function mom(real: ArrayLike<number>, options?: MomOptions): MomResult {
  const o = momOptionsOf('MOM', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('MOM', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MOM', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('MOM', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('MOM', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('MOM', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('MOM', startIdx, endIdx);
  }
  const guardLookback = momLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MOM', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('MOM', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('MOM', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealSlot = Array.isArray(inReal) ? inputSlot(0, inReal, endIdx + 1) : null;
  const inRealF64 = inRealSlot === null ? float64(inReal) : inRealSlot;
  if (inRealSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inRealSlot[i] = inReal[i];
    }
  }
  let inRealBody = inRealF64;
  if (outRealArg !== undefined && inRealF64 === inReal && outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('MOM', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = momImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MOM', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
