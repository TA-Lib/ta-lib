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
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  092826 KL,CC  First version (#465).
 *  122026 MF,CC  #742 carry the running sum's rounding error: a far
 *                larger bar no longer costs the later bars their digits.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireReal, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, emvLookbackPositional, emvOptionsOf } from '../shared/emv.ts';
import type { EmvOptions, EmvResult, emvLookback } from '../shared/emv.ts';

let emv_rawBuffer_slot: Float64Array | null = null;

/** @internal */
export function emvImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inVolume: Float64Array,
  optInTimePeriod: number,
  optInVolumeDivisor: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let periodTotal = 0;
  let periodError = 0;
  let prevMid = 0;
  let mid = 0;
  let range = 0;
  let boxRatio = 0;
  let raw = 0;
  let tempReal = 0;
  let virtualTerm = 0;
  let trailingRaw = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let i = 0;
  let rawBuffer!: Float64Array;
  let rawBuffer_Idx = 0;
  let maxIdx_rawBuffer = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInVolumeDivisor === Core.REAL_DEFAULT) {
    optInVolumeDivisor = 10000.0;
  } else if ((optInVolumeDivisor = +optInVolumeDivisor, !(optInVolumeDivisor >= 1e0 && optInVolumeDivisor <= Core.REAL_MAX))) {
    return RetCode.BAD_PARAM;
  }
  /* The one-bar values are kept in a ring rather than recomputed at the
   * trailing index: outReal may alias an input, and those bars may already
   * hold outputs.
   */
  lookbackTotal = emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    rawBuffer = emv_rawBuffer_slot ?? new Float64Array(256);
    emv_rawBuffer_slot = null;
  } else {
    rawBuffer = new Float64Array(optInTimePeriod);
  }
  if (rawBuffer.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_rawBuffer = optInTimePeriod - 1;
  rawBuffer_Idx = 0;
  /* Keep the operand order of the one-bar value: the composite gate rebuilds
   * it from MEDPRICE, MOM, SUB and DIV and compares bitwise.
   *
   * The one-bar value is a product of two price differences, so one bad tick
   * is squared in the sum. periodError accumulates the rounding error of
   * every add and subtract on periodTotal, each one exact, so what such a
   * bar leaves behind is the rounding of periodError alone. Each error term
   * is zero in real arithmetic: write it in another order, or build with a
   * flag that lets the compiler reorder it, and it becomes zero silently.
   *
   * The zero guards are exact != 0.0 tests, never TA_IS_ZERO: the output
   * scale follows the volume and the divisor, so no absolute band fits. A
   * nonzero range with a box ratio that underflows to 0 takes the guard too.
   */
  i = startIdx - lookbackTotal;
  prevMid = (inHigh[i] + inLow[i]) / 2.0;
  i = i + 1;
  periodTotal = 0.0;
  periodError = 0.0;
  while (i < startIdx) {
    mid = (inHigh[i] + inLow[i]) / 2.0;
    range = inHigh[i] - inLow[i];
    raw = 0.0;
    if (range !== 0.0) {
      boxRatio = inVolume[i] / optInVolumeDivisor / range;
      if (boxRatio !== 0.0) {
        raw = (mid - prevMid) / boxRatio;
      }
    }
    prevMid = mid;
    i = i + 1;
    rawBuffer[rawBuffer_Idx] = raw;
    tempReal = periodTotal + raw;
    virtualTerm = tempReal - periodTotal;
    periodError += periodTotal - (tempReal - virtualTerm) + (raw - virtualTerm);
    periodTotal = tempReal;
    rawBuffer_Idx++;
    if (rawBuffer_Idx > maxIdx_rawBuffer) {
      rawBuffer_Idx = 0;
    }
  }
  outIdx = 0;
  while (i <= endIdx) {
    mid = (inHigh[i] + inLow[i]) / 2.0;
    range = inHigh[i] - inLow[i];
    raw = 0.0;
    if (range !== 0.0) {
      boxRatio = inVolume[i] / optInVolumeDivisor / range;
      if (boxRatio !== 0.0) {
        raw = (mid - prevMid) / boxRatio;
      }
    }
    prevMid = mid;
    i = i + 1;
    rawBuffer[rawBuffer_Idx] = raw;
    tempReal = periodTotal + raw;
    virtualTerm = tempReal - periodTotal;
    periodError += periodTotal - (tempReal - virtualTerm) + (raw - virtualTerm);
    periodTotal = tempReal;
    outReal[outIdx] = (periodTotal + periodError) / optInTimePeriod;
    rawBuffer_Idx++;
    if (rawBuffer_Idx > maxIdx_rawBuffer) {
      rawBuffer_Idx = 0;
    }
    trailingRaw = rawBuffer[rawBuffer_Idx];
    tempReal = periodTotal - trailingRaw;
    virtualTerm = tempReal - periodTotal;
    periodError += periodTotal - (tempReal - virtualTerm) - (trailingRaw + virtualTerm);
    periodTotal = tempReal;
    outIdx = outIdx + 1;
  }
  if (rawBuffer.length === 256) {
    emv_rawBuffer_slot = rawBuffer;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function emvPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inVolume: ArrayLike<number>,
  optInTimePeriod: number,
  optInVolumeDivisor: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('EMV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('EMV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('EMV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInVolumeDivisor !== 'number') {
    optInVolumeDivisor = requireReal('EMV', 'volumeDivisor', optInVolumeDivisor);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('EMV', startIdx, endIdx);
  }
  const guardLookback = emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core);
  if (guardLookback < 0) {
    throw rejectedParams('EMV', PARAM_RANGES, optInTimePeriod, optInVolumeDivisor);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('EMV', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('EMV', 'prices.low', inLow, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('EMV', 'prices.volume', inVolume, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('EMV', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inVolumeF64 = float64(inVolume);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inVolumeBody = inVolumeF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('EMV', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('EMV', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('EMV', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = emvImpl(core, startIdx, endIdx, inHighBody, inLowBody, inVolumeBody, optInTimePeriod, optInVolumeDivisor, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('EMV', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Ease of Movement: the bar-to-bar move of the high-low midpoint divided by a box
 * ratio of volume to range, averaged over a trailing window. It is the numeric
 * form of Richard W. Arms, Jr.'s Equivolume box. The box ratio is positive
 * whenever the bar traded and has a range, so the sign follows the midpoint move.
 * A large positive value means price rose easily, on light volume relative to its
 * range; a large negative value means it fell easily. Values near zero mean volume
 * was heavy for the distance travelled, or price hardly moved. The output scales
 * with the instrument's volume and with the volume divisor, so its level is
 * comparable only within one instrument at one divisor. Traders mostly watch its
 * sign and its zero crossings.
 *
 * Formula and more info at
 * [ta-lib.org/functions/emv](https://ta-lib.org/functions/emv).
 *
 * **Notes**
 * - The range is in price points. Achelis's text gives it in eighths of a point,
 *   the pre-decimal US quote unit; that reading is reached by multiplying the
 *   divisor by 8.
 * - The divisor is a pure output scale: doubling it doubles every value. Pick one
 *   that suits the instrument's volume.
 * - A period of 1 returns the unsmoothed one-bar values. Smoothing is a simple
 *   moving average; for an exponential one, apply `EMA` to this function's output
 *   at a period of 1.
 * - A one-bar value multiplies two price differences, so a bad tick is squared in
 *   the window's sum. The sum is carried together with its rounding error, so such
 *   a bar does not cost the bars after it their digits. The result can differ in
 *   the last digits from `SMA` applied to the period-1 output.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link emvLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `volume`: Volume of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link EmvOptions}.
 * @returns `begIdx` and the values; see {@link EmvResult}. Each output is a view
 *   of its buffer, the caller's or a new one.
 * @throws `TALibError` with code `TA_OUT_OF_RANGE_START_INDEX` or
 *   `TA_OUT_OF_RANGE_END_INDEX` for a range outside `0..Core.INDEX_MAX` or ending
 *   before it starts, and `TA_BAD_PARAM` for options that are not a plain object, an
 *   option key the function does not have, a `core` that is not a `Core`, an absent
 *   or empty input, a range bound that is not an int32, an integer parameter that is
 *   not an int32, a real parameter that is not a number, a parameter outside its
 *   range, an input too short for the range, a buffer that is empty, too short or of
 *   the wrong type or a buffer sharing memory with a `Float64Array` input it is not.
 *   Checked before anything is written.
 *
 * @example
 * ```ts
 * import { emv } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const volume = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = emv({ high, low, volume }, {
 *   timePeriod: 14,
 *   volumeDivisor: 10000,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`marketfi`](https://ta-lib.org/functions/marketfi)
 * @see [`efi`](https://ta-lib.org/functions/efi)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 */
export function emv(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume: ArrayLike<number>; openInterest?: ArrayLike<number> | undefined }, options?: EmvOptions): EmvResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('EMV', 'prices', prices);
  }
  const o = emvOptionsOf('EMV', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('EMV', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('EMV', 'prices.low', prices.low);
    }
    if (prices.volume == null || typeof prices.volume !== 'object' || !(prices.volume.length >= 1) || !Number.isInteger(prices.volume.length)) {
      requireSeries('EMV', 'prices.volume', prices.volume);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInVolumeDivisor = orDefault(o.volumeDivisor, Core.REAL_DEFAULT);
  const core = coreOf('EMV', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inVolume = prices.volume;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('EMV', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('EMV', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('EMV', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (typeof optInVolumeDivisor !== 'number') {
    optInVolumeDivisor = requireReal('EMV', 'volumeDivisor', optInVolumeDivisor);
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('EMV', startIdx, endIdx);
  }
  const guardLookback = emvLookbackPositional(optInTimePeriod, optInVolumeDivisor, core);
  if (guardLookback < 0) {
    throw rejectedParams('EMV', PARAM_RANGES, optInTimePeriod, optInVolumeDivisor);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('EMV', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('EMV', 'prices.low', inLow, guardInLen);
  }
  if (inVolume == null || typeof inVolume !== 'object' || !(inVolume.length >= guardInLen) || !Number.isInteger(inVolume.length)) {
    requireLength('EMV', 'prices.volume', inVolume, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('EMV', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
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
  const inVolumeSlot = Array.isArray(inVolume) ? inputSlot(2, inVolume, endIdx + 1) : null;
  const inVolumeF64 = inVolumeSlot === null ? float64(inVolume) : inVolumeSlot;
  if (inVolumeSlot !== null && endIdx < INPUT_LOOP_BARS) {
    for (let i = 0; i <= endIdx; i++) {
      inVolumeSlot[i] = inVolume[i];
    }
  }
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inVolumeBody = inVolumeF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('EMV', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('EMV', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inVolumeF64 === inVolume && outReal !== inVolumeF64 && overlaps(outReal, inVolumeF64)) {
    if (overlapsPartly(outReal, inVolumeF64)) {
      throw sharedMemory('EMV', 'outReal', 'prices.volume');
    }
    inVolumeBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = emvImpl(core, startIdx, endIdx, inHighBody, inLowBody, inVolumeBody, optInTimePeriod, optInVolumeDivisor, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inVolumeSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('EMV', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
