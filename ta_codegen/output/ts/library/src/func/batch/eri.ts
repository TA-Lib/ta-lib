// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  KL       Kevin Lin
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  090626 KL     First version (issue #361).
 *  112726 MF,CC  Seed on the first bar under TA_EMAVariation_FIRST_BAR_SEED (#622).
 */

import { EMAVariation } from '../../enums.ts';
import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, eriLookbackPositional, eriOptionsOf } from '../shared/eri.ts';
import type { EriOptions, EriResult, eriLookback } from '../shared/eri.ts';

/** @internal */
export function eriImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outBullPower: Float64Array,
  outBearPower: Float64Array,
): RetCode {
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let i = 0;
  let prevMA = 0;
  let tempReal = 0;
  let k = 0;
  let beta = 0;
  let tempHT = 0;
  let tempLT = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 13;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if ((outBullPower === outBearPower)) {
    return RetCode.BAD_PARAM;
  }
  /* Elder Ray Index (Alexander Elder, Trading for a Living, 1993): how far
   * the bar's extremes sit from one shared EMA of close.
   *
   *   Bull Power = High - EMA(Close, n)
   *   Bear Power = Low  - EMA(Close, n)
   *
   * One fused loop, not ema() + a combine map: a composed form cannot
   * stream (raw bar inputs are outside check_map_step's provenance), which
   * is the same reason ACCBANDS is fused. The EMA is ema.c op for op --
   * sequential seed sum from 0.0 then one divide, the unstable-period
   * warm-up consumed bar by bar -- so the differential against shipped
   * TA_EMA holds bitwise.
   *
   * No division in the per-bar map: no 0/0, no NaN path (#112 by
   * construction). Bull >= Bear on every bar since high >= low.
   */
  lookbackTotal = eriLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* Period 1: ema.c's explicit copy arm, kept here for the same reason it
   * exists there. At n == 1 the recursion below does not keep the sign
   * of a -0.0 close, so without this arm `High - TA_EMA(Close, 1)` is not
   * what this function returns. The unstable period still delays the first
   * output, through the shared lookback above.
   */
  if (optInTimePeriod === 1) {
    outIdx = 0;
    today = startIdx;
    if (today <= endIdx) {
      const _wn = endIdx - today + 1;
      const _w1_0 = today;
      const _w2_0 = today;
      const _w0_0 = today;
      const _w4_0 = outIdx;
      const _w3_0 = outIdx;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        tempHT = inHigh[(_w1_0 + _wk) | 0];
        tempLT = inLow[(_w2_0 + _wk) | 0];
        tempReal = inClose[(_w0_0 + _wk) | 0];
        outBullPower[(_w4_0 + _wk) | 0] = tempHT - tempReal;
        outBearPower[(_w3_0 + _wk) | 0] = tempLT - tempReal;
        tempHT = inHigh[(_w1_0 + _wk + 1) | 0];
        tempLT = inLow[(_w2_0 + _wk + 1) | 0];
        tempReal = inClose[(_w0_0 + _wk + 1) | 0];
        outBullPower[(_w4_0 + _wk + 1) | 0] = tempHT - tempReal;
        outBearPower[(_w3_0 + _wk + 1) | 0] = tempLT - tempReal;
        tempHT = inHigh[(_w1_0 + _wk + 2) | 0];
        tempLT = inLow[(_w2_0 + _wk + 2) | 0];
        tempReal = inClose[(_w0_0 + _wk + 2) | 0];
        outBullPower[(_w4_0 + _wk + 2) | 0] = tempHT - tempReal;
        outBearPower[(_w3_0 + _wk + 2) | 0] = tempLT - tempReal;
        tempHT = inHigh[(_w1_0 + _wk + 3) | 0];
        tempLT = inLow[(_w2_0 + _wk + 3) | 0];
        tempReal = inClose[(_w0_0 + _wk + 3) | 0];
        outBullPower[(_w4_0 + _wk + 3) | 0] = tempHT - tempReal;
        outBearPower[(_w3_0 + _wk + 3) | 0] = tempLT - tempReal;
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        tempHT = inHigh[(_w1_0 + _wk) | 0];
        tempLT = inLow[(_w2_0 + _wk) | 0];
        tempReal = inClose[(_w0_0 + _wk) | 0];
        outBullPower[(_w4_0 + _wk) | 0] = tempHT - tempReal;
        outBearPower[(_w3_0 + _wk) | 0] = tempLT - tempReal;
      }
      outIdx += _wn;
      today += _wn;
    }
    outBegIdx.value = startIdx;
    outNBElement.value = outIdx;
    return RetCode.SUCCESS;
  }
  beta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  k = 1.0 - beta;
  if (beta < 0.5) {
    beta = 1.0 - k;
  }
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevMA = inClose[0];
    today = 1;
  } else {
    /* Seed: ema.c's DEFAULT arm, op for op. */
    today = startIdx - lookbackTotal;
    i = optInTimePeriod;
    tempReal = 0.0;
    while (i-- > 0) {
      tempReal += inClose[today++];
    }
    prevMA = tempReal / optInTimePeriod;
  }
  /* The warm-up also consumes the EMA unstable period. */
  while (today <= startIdx) {
    prevMA = fma(beta, prevMA, k * inClose[today++]);
  }
  /* prevMA is the EMA at bar startIdx; today == startIdx + 1. Load the
   * extremes into temps BEFORE writing either output: with two outputs
   * over three inputs the caller may alias any pair, and the second write
   * must not read a clobbered bar.
   */
  tempHT = inHigh[startIdx];
  tempLT = inLow[startIdx];
  outBullPower[0] = tempHT - prevMA;
  outBearPower[0] = tempLT - prevMA;
  outIdx = 1;
  while (today <= endIdx) {
    prevMA = fma(beta, prevMA, k * inClose[today]);
    tempHT = inHigh[today];
    tempLT = inLow[today];
    outBullPower[outIdx] = tempHT - prevMA;
    outBearPower[outIdx] = tempLT - prevMA;
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function eriPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outBullPower: Float64Array,
  outBearPower: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ERI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ERI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ERI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ERI', startIdx, endIdx);
  }
  const guardLookback = eriLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ERI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ERI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ERI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('ERI', 'prices.close', inClose, guardInLen);
  }
  if (!(outBullPower instanceof Float64Array && outBullPower.length >= guardOutLen && outBullPower.length > 0 && Number.isInteger(outBullPower.length))) {
    requireOutput('ERI', 'outBullPower', outBullPower, guardOutLen, Float64Array);
  }
  if (!(outBearPower instanceof Float64Array && outBearPower.length >= guardOutLen && outBearPower.length > 0 && Number.isInteger(outBearPower.length))) {
    requireOutput('ERI', 'outBearPower', outBearPower, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outBullPower !== inHighF64 && overlaps(outBullPower, inHighF64)) {
    if (overlapsPartly(outBullPower, inHighF64)) {
      throw sharedMemory('ERI', 'outBullPower', 'prices.high');
    }
    inHighBody = outBullPower;
  }
  if (outBullPower !== inLowF64 && overlaps(outBullPower, inLowF64)) {
    if (overlapsPartly(outBullPower, inLowF64)) {
      throw sharedMemory('ERI', 'outBullPower', 'prices.low');
    }
    inLowBody = outBullPower;
  }
  if (outBullPower !== inCloseF64 && overlaps(outBullPower, inCloseF64)) {
    if (overlapsPartly(outBullPower, inCloseF64)) {
      throw sharedMemory('ERI', 'outBullPower', 'prices.close');
    }
    inCloseBody = outBullPower;
  }
  if (outBearPower !== inHighF64 && overlaps(outBearPower, inHighF64)) {
    if (overlapsPartly(outBearPower, inHighF64)) {
      throw sharedMemory('ERI', 'outBearPower', 'prices.high');
    }
    inHighBody = outBearPower;
  }
  if (outBearPower !== inLowF64 && overlaps(outBearPower, inLowF64)) {
    if (overlapsPartly(outBearPower, inLowF64)) {
      throw sharedMemory('ERI', 'outBearPower', 'prices.low');
    }
    inLowBody = outBearPower;
  }
  if (outBearPower !== inCloseF64 && overlaps(outBearPower, inCloseF64)) {
    if (overlapsPartly(outBearPower, inCloseF64)) {
      throw sharedMemory('ERI', 'outBearPower', 'prices.close');
    }
    inCloseBody = outBearPower;
  }
  if (overlaps(outBullPower, outBearPower)) {
    throw sharedMemory('ERI', 'outBullPower', 'outBearPower');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = eriImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outBullPower, outBearPower);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ERI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * ERI measures bull and bear power as each bar's high and low relative to an EMA
 * of the close. Alexander Elder introduced this Bull Power / Bear Power pair as
 * the Elder Ray Index in *Trading for a Living* (1993). Bulls strong enough to
 * push the high above the average read as positive Bull Power; bears dragging the
 * low below it read as negative Bear Power.
 *
 * Formula and more info at
 * [ta-lib.org/functions/eri](https://ta-lib.org/functions/eri).
 *
 * **Notes**
 * - ERI is a cancelling difference: near the zero crossings that carry its signal,
 *   tiny EMA discrepancies are amplified without bound in relative terms. Compare
 *   against external values with an absolute tolerance.
 * - No MAType parameter: every canonical source fixes the EMA, and a selectable
 *   average would invent a variant nobody ships.
 *
 * `outBullPower[k]` is the value at input bar `begIdx + k`; every output is
 * exactly as long as the number of values written, and nothing is padded. A range
 * that ends before {@link eriLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price
 *   series. `low`: Low price series. `close`: Close price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link EriOptions}.
 * @returns `begIdx` and the values; see {@link EriResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a parameter outside its range, an input too short for the range, a
 *   buffer that is empty, too short or of the wrong type, two buffers sharing memory
 *   or a buffer sharing memory with a `Float64Array` input it is not. Checked before
 *   anything is written.
 *
 * @example
 * ```ts
 * import { eri } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, outBullPower, outBearPower } = eri({ high, low, close }, {
 *   timePeriod: 13,
 * });
 * console.log(outBullPower.length + ' values from bar ' + begIdx + ':');
 * console.log('outBullPower = [' + outBullPower[0]?.toFixed(4) + ', ..., ' + outBullPower[outBullPower.length - 1]?.toFixed(4) + ']');
 * console.log('outBearPower = [' + outBearPower[0]?.toFixed(4) + ', ..., ' + outBearPower[outBearPower.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`efi`](https://ta-lib.org/functions/efi)
 * @see [`macd`](https://ta-lib.org/functions/macd)
 */
export function eri(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: EriOptions): EriResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('ERI', 'prices', prices);
  }
  const o = eriOptionsOf('ERI', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('ERI', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('ERI', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('ERI', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ERI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outBullPowerArg = o.outBullPower;
  const outBearPowerArg = o.outBearPower;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('ERI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('ERI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('ERI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('ERI', startIdx, endIdx);
  }
  const guardLookback = eriLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ERI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('ERI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('ERI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('ERI', 'prices.close', inClose, guardInLen);
  }
  if (outBullPowerArg !== undefined && !(outBullPowerArg instanceof Float64Array && outBullPowerArg.length >= guardOutLen && outBullPowerArg.length > 0 && Number.isInteger(outBullPowerArg.length))) {
    requireOutput('ERI', 'outBullPower', outBullPowerArg, guardOutLen, Float64Array);
  }
  if (outBearPowerArg !== undefined && !(outBearPowerArg instanceof Float64Array && outBearPowerArg.length >= guardOutLen && outBearPowerArg.length > 0 && Number.isInteger(outBearPowerArg.length))) {
    requireOutput('ERI', 'outBearPower', outBearPowerArg, guardOutLen, Float64Array);
  }
  const outBullPower = outBullPowerArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outBullPowerArg;
  const outBearPower = outBearPowerArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outBearPowerArg;
  const inHighSlot = Array.isArray(inHigh) ? inputSlot(0, inHigh, endIdx + 1) : null;
  const inHighF64 = inHighSlot === null ? float64(inHigh) : inHighSlot;
  if (inHighSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inHighSlot[i] = inHigh[i];
    }
  }
  const inLowSlot = Array.isArray(inLow) ? inputSlot(1, inLow, endIdx + 1) : null;
  const inLowF64 = inLowSlot === null ? float64(inLow) : inLowSlot;
  if (inLowSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inLowSlot[i] = inLow[i];
    }
  }
  const inCloseSlot = Array.isArray(inClose) ? inputSlot(2, inClose, endIdx + 1) : null;
  const inCloseF64 = inCloseSlot === null ? float64(inClose) : inCloseSlot;
  if (inCloseSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inCloseSlot[i] = inClose[i];
    }
  }
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outBullPowerArg !== undefined && inHighF64 === inHigh && outBullPower !== inHighF64 && overlaps(outBullPower, inHighF64)) {
    if (overlapsPartly(outBullPower, inHighF64)) {
      throw sharedMemory('ERI', 'outBullPower', 'prices.high');
    }
    inHighBody = outBullPower;
  }
  if (outBullPowerArg !== undefined && inLowF64 === inLow && outBullPower !== inLowF64 && overlaps(outBullPower, inLowF64)) {
    if (overlapsPartly(outBullPower, inLowF64)) {
      throw sharedMemory('ERI', 'outBullPower', 'prices.low');
    }
    inLowBody = outBullPower;
  }
  if (outBullPowerArg !== undefined && inCloseF64 === inClose && outBullPower !== inCloseF64 && overlaps(outBullPower, inCloseF64)) {
    if (overlapsPartly(outBullPower, inCloseF64)) {
      throw sharedMemory('ERI', 'outBullPower', 'prices.close');
    }
    inCloseBody = outBullPower;
  }
  if (outBearPowerArg !== undefined && inHighF64 === inHigh && outBearPower !== inHighF64 && overlaps(outBearPower, inHighF64)) {
    if (overlapsPartly(outBearPower, inHighF64)) {
      throw sharedMemory('ERI', 'outBearPower', 'prices.high');
    }
    inHighBody = outBearPower;
  }
  if (outBearPowerArg !== undefined && inLowF64 === inLow && outBearPower !== inLowF64 && overlaps(outBearPower, inLowF64)) {
    if (overlapsPartly(outBearPower, inLowF64)) {
      throw sharedMemory('ERI', 'outBearPower', 'prices.low');
    }
    inLowBody = outBearPower;
  }
  if (outBearPowerArg !== undefined && inCloseF64 === inClose && outBearPower !== inCloseF64 && overlaps(outBearPower, inCloseF64)) {
    if (overlapsPartly(outBearPower, inCloseF64)) {
      throw sharedMemory('ERI', 'outBearPower', 'prices.close');
    }
    inCloseBody = outBearPower;
  }
  if (outBullPowerArg !== undefined && outBearPowerArg !== undefined && overlaps(outBullPower, outBearPower)) {
    throw sharedMemory('ERI', 'outBullPower', 'outBearPower');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = eriImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outBullPower, outBearPower);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('ERI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, outBullPower: count === outBullPower.length ? outBullPower : outBullPower.subarray(0, count), outBearPower: count === outBearPower.length ? outBearPower : outBearPower.subarray(0, count) };
}
