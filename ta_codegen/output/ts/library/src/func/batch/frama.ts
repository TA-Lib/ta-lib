// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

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
 *  092826 MF,CC  First version (issue #464).
 *  100226 MF,CC  #497. An odd period is refused before the range is written.
 *  100726 MF,CC  #492. The Auto rule grows with the period and stops at the
 *                slowest alpha's bound.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, framaLookbackPositional, framaOptionsOf } from '../shared/frama.ts';
import type { FramaOptions, FramaResult, framaLookback } from '../shared/frama.ts';

let frama_slot_sufHigh_slot: Float64Array | null = null;
let frama_slot_sufLow_slot: Float64Array | null = null;
let frama_slot_oldHigh_slot: Float64Array | null = null;
let frama_slot_oldLow_slot: Float64Array | null = null;

/** @internal */
export function framaImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let expScale = 0;
  let slot_sufHigh!: Float64Array;
  let slot_sufLow!: Float64Array;
  let slot_oldHigh!: Float64Array;
  let slot_oldLow!: Float64Array;
  let slot_Idx = 0;
  let maxIdx_slot = 0;
  let tmpHigh = 0;
  let tmpLow = 0;
  let preHigh = 0;
  let preLow = 0;
  let hi1 = 0;
  let lo1 = 0;
  let hi2 = 0;
  let lo2 = 0;
  let r1 = 0;
  let r2 = 0;
  let r = 0;
  let price = 0;
  let alpha = 0;
  let prevFRAMA = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let half = 0;
  let lastSlot = 0;
  let seedIdx = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 16;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  expScale = -4.6 / 0.6931471805599453;
  /* -4.6/ln(2): alpha = exp(-4.6*(D-1)) with D-1 = log2((R1+R2)/R). */
  /* Id, Type, Static Size */
  if (((optInTimePeriod % 2) | 0) !== 0) {
    return RetCode.BAD_PARAM;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  lookbackTotal = framaLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.SUCCESS;
  }
  half = ((optInTimePeriod / 2) | 0);
  lastSlot = half - 1;
  /* van Herk / Gil-Werman over blocks of `half` bars. Slot j holds the current
   * block's bar j (or, past the running position, the previous block's suffix
   * extremes), and in oldHigh/oldLow the newer half's extremes from `half` bars
   * ago, which are the older half's extremes now: R2[t] = R1[t-half].
   *
   * Every slot store must stay below the output store: that is what keeps the
   * stream's Peek read-only and O(1). The slots hold copies, so outReal may
   * alias an input.
   */
  if (half < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (half <= 256) {
    slot_sufHigh = frama_slot_sufHigh_slot ?? new Float64Array(256);
    frama_slot_sufHigh_slot = null;
  } else {
    slot_sufHigh = new Float64Array(half);
  }
  if (slot_sufHigh.length < half) {
    return RetCode.INTERNAL_ERROR;
  }
  if (half <= 256) {
    slot_sufLow = frama_slot_sufLow_slot ?? new Float64Array(256);
    frama_slot_sufLow_slot = null;
  } else {
    slot_sufLow = new Float64Array(half);
  }
  if (slot_sufLow.length < half) {
    return RetCode.INTERNAL_ERROR;
  }
  if (half <= 256) {
    slot_oldHigh = frama_slot_oldHigh_slot ?? new Float64Array(256);
    frama_slot_oldHigh_slot = null;
  } else {
    slot_oldHigh = new Float64Array(half);
  }
  if (slot_oldHigh.length < half) {
    return RetCode.INTERNAL_ERROR;
  }
  if (half <= 256) {
    slot_oldLow = frama_slot_oldLow_slot ?? new Float64Array(256);
    frama_slot_oldLow_slot = null;
  } else {
    slot_oldLow = new Float64Array(half);
  }
  if (slot_oldLow.length < half) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_slot = half - 1;
  slot_Idx = 0;
  today = startIdx - lookbackTotal + 1;
  seedIdx = startIdx - (lookbackTotal - optInTimePeriod) - 1;
  /* The first block's suffix reads must see a bar inside the window. */
  i = 0;
  while (i < half) {
    slot_sufHigh[i] = inHigh[today];
    slot_sufLow[i] = inLow[today];
    slot_oldHigh[i] = inHigh[today];
    slot_oldLow[i] = inLow[today];
    i += 1;
  }
  preHigh = 0.0;
  preLow = 0.0;
  /* Through seedIdx only the blocks are built: the seed discards every value
   * before it, so no alpha is computed there.
   */
  while (today <= seedIdx) {
    tmpHigh = inHigh[today];
    tmpLow = inLow[today];
    if (slot_Idx === 0) {
      preHigh = tmpHigh;
      preLow = tmpLow;
    } else {
      if (tmpHigh > preHigh) {
        preHigh = tmpHigh;
      }
      if (tmpLow < preLow) {
        preLow = tmpLow;
      }
    }
    if (slot_Idx === lastSlot) {
      hi1 = preHigh;
      lo1 = preLow;
    } else {
      hi1 = slot_sufHigh[slot_Idx + 1];
      if (preHigh > hi1) {
        hi1 = preHigh;
      }
      lo1 = slot_sufLow[slot_Idx + 1];
      if (preLow < lo1) {
        lo1 = preLow;
      }
    }
    slot_oldHigh[slot_Idx] = hi1;
    slot_oldLow[slot_Idx] = lo1;
    slot_sufHigh[slot_Idx] = tmpHigh;
    slot_sufLow[slot_Idx] = tmpLow;
    if (slot_Idx === lastSlot) {
      i = lastSlot;
      while (i > 0) {
        i -= 1;
        if (slot_sufHigh[i + 1] > slot_sufHigh[i]) {
          slot_sufHigh[i] = slot_sufHigh[i + 1];
        }
        if (slot_sufLow[i + 1] < slot_sufLow[i]) {
          slot_sufLow[i] = slot_sufLow[i + 1];
        }
      }
    }
    slot_Idx++;
    if (slot_Idx > maxIdx_slot) {
      slot_Idx = 0;
    }
    today += 1;
  }
  prevFRAMA = (inHigh[seedIdx] + inLow[seedIdx]) / 2.0;
  outIdx = 0;
  while (today <= endIdx) {
    tmpHigh = inHigh[today];
    tmpLow = inLow[today];
    price = (tmpHigh + tmpLow) / 2.0;
    if (slot_Idx === 0) {
      preHigh = tmpHigh;
      preLow = tmpLow;
    } else {
      if (tmpHigh > preHigh) {
        preHigh = tmpHigh;
      }
      if (tmpLow < preLow) {
        preLow = tmpLow;
      }
    }
    if (slot_Idx === lastSlot) {
      hi1 = preHigh;
      lo1 = preLow;
    } else {
      hi1 = slot_sufHigh[slot_Idx + 1];
      if (preHigh > hi1) {
        hi1 = preHigh;
      }
      lo1 = slot_sufLow[slot_Idx + 1];
      if (preLow < lo1) {
        lo1 = preLow;
      }
    }
    hi2 = slot_oldHigh[slot_Idx];
    lo2 = slot_oldLow[slot_Idx];
    r1 = hi1 - lo1;
    r2 = hi2 - lo2;
    r = ((hi1 > hi2) ? hi1 : hi2) - ((lo1 < lo2) ? lo1 : lo2);
    /* R >= max(R1,R2) makes R1+R2 <= R exactly the alpha >= 1 clamp, so a
     * clamped or flat bar returns the price with no transcendental. Keep the
     * recursion as alpha*P + (1-alpha)*prev: a computed alpha of 1.0 then
     * returns the price exactly too.
     */
    if (r1 > 0.0 && r2 > 0.0 && r1 + r2 > r) {
      alpha = Math.exp(expScale * Math.log((r1 + r2) / r));
      prevFRAMA = fma(1.0 - alpha, prevFRAMA, alpha * price);
    } else {
      prevFRAMA = price;
    }
    if (today >= startIdx) {
      outReal[outIdx++] = prevFRAMA;
    }
    slot_oldHigh[slot_Idx] = hi1;
    slot_oldLow[slot_Idx] = lo1;
    slot_sufHigh[slot_Idx] = tmpHigh;
    slot_sufLow[slot_Idx] = tmpLow;
    if (slot_Idx === lastSlot) {
      i = lastSlot;
      while (i > 0) {
        i -= 1;
        if (slot_sufHigh[i + 1] > slot_sufHigh[i]) {
          slot_sufHigh[i] = slot_sufHigh[i + 1];
        }
        if (slot_sufLow[i + 1] < slot_sufLow[i]) {
          slot_sufLow[i] = slot_sufLow[i + 1];
        }
      }
    }
    slot_Idx++;
    if (slot_Idx > maxIdx_slot) {
      slot_Idx = 0;
    }
    today += 1;
  }
  if (slot_sufHigh.length === 256) {
    frama_slot_sufHigh_slot = slot_sufHigh;
    frama_slot_sufLow_slot = slot_sufLow;
    frama_slot_oldHigh_slot = slot_oldHigh;
    frama_slot_oldLow_slot = slot_oldLow;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function framaPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('FRAMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('FRAMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('FRAMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('FRAMA', startIdx, endIdx);
  }
  const guardLookback = framaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('FRAMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('FRAMA', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('FRAMA', 'prices.low', inLow, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('FRAMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('FRAMA', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('FRAMA', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = framaImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('FRAMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Fractal Adaptive Moving Average (John Ehlers): an EMA whose smoothing factor
 * adapts each bar to the fractal dimension of the window, estimated from the
 * high-low ranges of the window and of its two halves. A straight run gives
 * dimension 1 and the output follows the price; dense congestion gives dimension 2
 * and very slow smoothing.
 *
 * Formula and more info at
 * [ta-lib.org/functions/frama](https://ta-lib.org/functions/frama).
 *
 * **Notes**
 * - Where either half of the window is flat, alpha is 1 and the output is the
 *   price; Ehlers' listing keeps the previous bar's dimension there instead.
 * - The period must be even; an odd period is rejected.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link framaLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link FramaOptions}.
 * @returns `begIdx` and the values; see {@link FramaResult}. Each output is a view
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
 * import { frama } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = frama({ high, low }, { timePeriod: 16 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`kama`](https://ta-lib.org/functions/kama)
 * @see [`mama`](https://ta-lib.org/functions/mama)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 */
export function frama(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: FramaOptions): FramaResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('FRAMA', 'prices', prices);
  }
  const o = framaOptionsOf('FRAMA', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('FRAMA', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('FRAMA', 'prices.low', prices.low);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('FRAMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('FRAMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('FRAMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('FRAMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('FRAMA', startIdx, endIdx);
  }
  const guardLookback = framaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('FRAMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('FRAMA', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('FRAMA', 'prices.low', inLow, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('FRAMA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('FRAMA', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('FRAMA', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = framaImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('FRAMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
