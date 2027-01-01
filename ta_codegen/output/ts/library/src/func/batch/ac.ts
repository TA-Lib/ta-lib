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
 *  081726 MF,CC  Initial version (#228).
 *  121426 MF,CC  Fix #690. TA_SMA's new running-sum order.
 *  121726 MF,CC  TA_SMA's periodic re-sum (#690).
 *  122026 MF,CC  Stream divides a local copy of each total (#690).
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, acLookbackPositional, acOptionsOf } from '../shared/ac.ts';
import type { AcOptions, AcResult, acLookback } from '../shared/ac.ts';

let ac_oscBuffer_slot: Float64Array | null = null;

/** @internal */
export function acImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let sumFast = 0;
  let sumSlow = 0;
  let sumSignal = 0;
  let medianPrice = 0;
  let trailingFast = 0;
  let trailingSlow = 0;
  let trailingOsc = 0;
  let osc = 0;
  let tempReal = 0;
  let i = 0;
  let outIdx = 0;
  let trailingFastIdx = 0;
  let trailingSlowIdx = 0;
  let oscStartIdx = 0;
  let lookbackTotal = 0;
  let j = 0;
  let runEndIdx = 0;
  let fastInterval = 0;
  let slowInterval = 0;
  let signalInterval = 0;
  let fastNext = 0;
  let slowNext = 0;
  let signalNext = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let oscBuffer!: Float64Array;
  let oscBuffer_Idx = 0;
  let maxIdx_oscBuffer = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInFastPeriod === Core.INTEGER_DEFAULT) {
    optInFastPeriod = 5;
  } else if (optInFastPeriod < 2 || optInFastPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSlowPeriod === Core.INTEGER_DEFAULT) {
    optInSlowPeriod = 34;
  } else if (optInSlowPeriod < 2 || optInSlowPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSignalPeriod === Core.INTEGER_DEFAULT) {
    optInSignalPeriod = 5;
  } else if (optInSignalPeriod < 2 || optInSignalPeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* Bill Williams' Accelerator/Decelerator Oscillator (New Trading
   * Dimensions, 1998): how fast the Awesome Oscillator is itself
   * accelerating, drawn as a zero-centred histogram.
   *
   *    AO_t = SMA(median, fast)_t - SMA(median, slow)_t
   *    AC_t = AO_t - SMA(AO, signal)_t
   *
   * Every leg is a plain SMA, so there is no seeding convention to get wrong
   * and no cross-library divergence of the kind an EMA brings.
   *
   * This is ta_codegen/input/ao/ao.c walking one derived series with a third
   * running sum layered on top: the oscillator is never materialised into an
   * array, it goes straight into a ring of the last `signal` values. The
   * order is the one ta_codegen/input/sma/sma.c uses -- the seed added in
   * index order, then one add of (new value - leaving value) per bar, then
   * the divide by the period -- for all three sums. Each leaving value starts
   * at 0.0, so the first step is the exact add that ends sma.c's seed. That
   * is what makes the composed reference in test_composite.c (TA_AO, TA_SMA
   * and TA_SUB) bit-exact rather than merely close. Any future drift in
   * either path is then a hard failure instead of a tolerance argument.
   *
   * Each total is DIVIDED by its period; it is not multiplied by a
   * precomputed 1/period, for the reason spelled out in ao.c and #117/#118.
   */
  /* This ptr will point on a circular buffer of at least
   * "optInSignalPeriod" element.
   */
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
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
  /* Allocate a circular buffer equal to the requested signal period. */
  if (optInSignalPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInSignalPeriod <= 256) {
    oscBuffer = ac_oscBuffer_slot ?? new Float64Array(256);
    ac_oscBuffer_slot = null;
  } else {
    oscBuffer = new Float64Array(optInSignalPeriod);
  }
  if (oscBuffer.length < optInSignalPeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_oscBuffer = optInSignalPeriod - 1;
  oscBuffer_Idx = 0;
  /* The first bar the oscillator is evaluated on for this call. It trails
   * the first output by the signal window, because that many oscillator
   * values have to exist before their average does.
   */
  oscStartIdx = startIdx - (optInSignalPeriod - 1);
  sumFast = 0.0;
  sumSlow = 0.0;
  sumSignal = 0.0;
  trailingFastIdx = oscStartIdx - (optInFastPeriod - 1);
  trailingSlowIdx = oscStartIdx - (optInSlowPeriod - 1);
  /* Add-up both initial periods, except for the last value.
   *
   * One pass over the longer warm-up window replaces two overlapping passes.
   * A bar inside the shorter window is added to that total as it is reached,
   * so each total still accumulates exactly the same bars in exactly the same
   * ascending order two separate loops would have given it -- which is what
   * keeps each leg bit-identical to the TA_SMA that TA_AO would have called
   * had it been started at oscStartIdx.
   */
  i = startIdx - lookbackTotal;
  while (i < oscStartIdx) {
    medianPrice = (inHigh[i] + inLow[i]) / 2.0;
    if (i >= trailingFastIdx) {
      sumFast += medianPrice;
    }
    if (i >= trailingSlowIdx) {
      sumSlow += medianPrice;
    }
    i = i + 1;
  }
  trailingFast = 0.0;
  trailingSlow = 0.0;
  trailingOsc = 0.0;
  outIdx = 0;
  fastInterval = 4096;
  while (fastInterval < ((32 * optInFastPeriod) | 0)) {
    fastInterval <<= 1;
  }
  slowInterval = 4096;
  while (slowInterval < ((32 * optInSlowPeriod) | 0)) {
    slowInterval <<= 1;
  }
  signalInterval = 4096;
  while (signalInterval < ((32 * optInSignalPeriod) | 0)) {
    signalInterval <<= 1;
  }
  fastNext = oscStartIdx + fastInterval;
  slowNext = oscStartIdx + slowInterval;
  signalNext = startIdx + signalInterval;
  while (i <= endIdx) {
    runEndIdx = endIdx;
    if (fastNext <= runEndIdx) {
      runEndIdx = fastNext - 1;
    }
    if (slowNext <= runEndIdx) {
      runEndIdx = slowNext - 1;
    }
    if (signalNext <= runEndIdx) {
      runEndIdx = signalNext - 1;
    }
    if (i < startIdx) {
      /* Fill the signal ring with the oscillator values that precede the first
       * output. This is the same body as the main loop below minus the store --
       * the window is not full yet, so there is nothing to emit.
       */
      if (startIdx <= runEndIdx) {
        runEndIdx = startIdx - 1;
      }
      while (i <= runEndIdx) {
        medianPrice = (inHigh[i] + inLow[i]) / 2.0;
        sumFast += medianPrice - trailingFast;
        sumSlow += medianPrice - trailingSlow;
        osc = sumFast / optInFastPeriod - sumSlow / optInSlowPeriod;
        trailingFast = (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0;
        trailingSlow = (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0;
        trailingFastIdx = trailingFastIdx + 1;
        trailingSlowIdx = trailingSlowIdx + 1;
        i = i + 1;
        oscBuffer[oscBuffer_Idx] = osc;
        sumSignal += osc;
        oscBuffer_Idx++;
        if (oscBuffer_Idx > maxIdx_oscBuffer) {
          oscBuffer_Idx = 0;
        }
      }
    } else {
      /* Proceed with the calculation for the requested range.
       * Note that this algorithm allows outReal to be the same
       * buffer as either input.
       */
      while (i <= runEndIdx) {
        medianPrice = (inHigh[i] + inLow[i]) / 2.0;
        sumFast += medianPrice - trailingFast;
        sumSlow += medianPrice - trailingSlow;
        osc = sumFast / optInFastPeriod - sumSlow / optInSlowPeriod;
        trailingFast = (inHigh[trailingFastIdx] + inLow[trailingFastIdx]) / 2.0;
        trailingSlow = (inHigh[trailingSlowIdx] + inLow[trailingSlowIdx]) / 2.0;
        trailingFastIdx = trailingFastIdx + 1;
        trailingSlowIdx = trailingSlowIdx + 1;
        i = i + 1;
        /* Today's oscillator enters the signal window at its own slot, and the
         * value leaving that window on the next bar is read only after the ring
         * has advanced onto it.
         */
        oscBuffer[oscBuffer_Idx] = osc;
        sumSignal += osc - trailingOsc;
        tempReal = osc - sumSignal / optInSignalPeriod;
        oscBuffer_Idx++;
        if (oscBuffer_Idx > maxIdx_oscBuffer) {
          oscBuffer_Idx = 0;
        }
        trailingOsc = oscBuffer[oscBuffer_Idx];
        /* Every input read for this bar is done above, so the store is safe
         * when the caller aliases outReal over inHigh or inLow. Unlike ao.c
         * there is slack here -- the signal window puts both trailing indices
         * at least optInSignalPeriod-1 bars ahead of outIdx, so no reachable
         * parameter makes them collide -- but the order is kept anyway, so
         * that admitting a signal period of 1 would not silently reintroduce
         * the collision ao.c has to guard against.
         */
        outReal[outIdx] = tempReal;
        outIdx = outIdx + 1;
      }
    }
    /* sma.c's re-sum of the previous window, in its order, on each
     * sum's own bars: the oscillator's from oscStartIdx, the signal's from
     * startIdx.
     */
    if (i <= endIdx && i === fastNext) {
      t0 = trailingFast;
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = i - (optInFastPeriod - 1);
      while (j + 3 < i) {
        t1 += (inHigh[j] + inLow[j]) / 2.0;
        t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
        t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
        t0 += (inHigh[j + 3] + inLow[j + 3]) / 2.0;
        j += 4;
      }
      if (j < i) {
        t1 += (inHigh[j] + inLow[j]) / 2.0;
      }
      if (j + 1 < i) {
        t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
      }
      if (j + 2 < i) {
        t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
      }
      for (j = optInFastPeriod & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumFast = t0 + t1 + (t2 + t3);
      fastNext += fastInterval;
    }
    if (i <= endIdx && i === slowNext) {
      t0 = trailingSlow;
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = i - (optInSlowPeriod - 1);
      while (j + 3 < i) {
        t1 += (inHigh[j] + inLow[j]) / 2.0;
        t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
        t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
        t0 += (inHigh[j + 3] + inLow[j + 3]) / 2.0;
        j += 4;
      }
      if (j < i) {
        t1 += (inHigh[j] + inLow[j]) / 2.0;
      }
      if (j + 1 < i) {
        t2 += (inHigh[j + 1] + inLow[j + 1]) / 2.0;
      }
      if (j + 2 < i) {
        t3 += (inHigh[j + 2] + inLow[j + 2]) / 2.0;
      }
      for (j = optInSlowPeriod & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumSlow = t0 + t1 + (t2 + t3);
      slowNext += slowInterval;
    }
    if (i <= endIdx && i === signalNext) {
      t0 = oscBuffer[oscBuffer_Idx];
      t1 = 0.0;
      t2 = 0.0;
      t3 = 0.0;
      j = oscBuffer_Idx + 1;
      while (j + 3 < optInSignalPeriod) {
        t1 += oscBuffer[j];
        t2 += oscBuffer[j + 1];
        t3 += oscBuffer[j + 2];
        t0 += oscBuffer[j + 3];
        j += 4;
      }
      if (j < optInSignalPeriod) {
        t1 += oscBuffer[j];
      }
      if (j + 1 < optInSignalPeriod) {
        t2 += oscBuffer[j + 1];
      }
      if (j + 2 < optInSignalPeriod) {
        t3 += oscBuffer[j + 2];
      }
      for (j = (optInSignalPeriod - oscBuffer_Idx) & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      j = 0;
      while (j + 3 < oscBuffer_Idx) {
        t0 += oscBuffer[j];
        t1 += oscBuffer[j + 1];
        t2 += oscBuffer[j + 2];
        t3 += oscBuffer[j + 3];
        j += 4;
      }
      if (j < oscBuffer_Idx) {
        t0 += oscBuffer[j];
      }
      if (j + 1 < oscBuffer_Idx) {
        t1 += oscBuffer[j + 1];
      }
      if (j + 2 < oscBuffer_Idx) {
        t2 += oscBuffer[j + 2];
      }
      for (j = oscBuffer_Idx & 3; j > 0; j -= 1) {
        tempReal = t0;
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      sumSignal = t0 + t1 + (t2 + t3);
      signalNext += signalInterval;
    }
  }
  if (oscBuffer.length === 256) {
    ac_oscBuffer_slot = oscBuffer;
  }
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function acPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  optInFastPeriod: number,
  optInSlowPeriod: number,
  optInSignalPeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('AC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('AC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('AC', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('AC', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('AC', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('AC', startIdx, endIdx);
  }
  const guardLookback = acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AC', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('AC', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('AC', 'prices.low', inLow, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('AC', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('AC', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('AC', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = acImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AC', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Bill Williams' Accelerator/Decelerator Oscillator (*New Trading Dimensions*,
 * 1998): the rate at which market momentum is itself speeding up or slowing down.
 * Where the Awesome Oscillator ([`AO`](https://ta-lib.org/functions/ao)) measures
 * momentum, this measures the change in that momentum, by taking the oscillator's
 * distance above or below its own moving average. Because acceleration turns
 * before speed does, the reading changes sign ahead of the oscillator it is built
 * from — it is meant as the early half of a pair, not as a signal on its own.
 * Above zero acceleration is with the bulls, below zero with the bears, and it is
 * drawn as a zero-centred histogram whose colour convention is the bar-to-bar
 * change: rising bars accelerating, falling bars decelerating. Williams' rule of
 * thumb is that two same-coloured bars are what confirms the turn, which is why
 * the sign and the direction matter more than the level. The oscillator is one leg
 * of Williams' Profitunity system, alongside the Awesome Oscillator
 * ([`AO`](https://ta-lib.org/functions/ao)) and the Alligator.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ac](https://ta-lib.org/functions/ac).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link acLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link AcOptions}.
 * @returns `begIdx` and the values; see {@link AcResult}. Each output is a view of
 *   its buffer, the caller's or a new one.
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
 * import { ac } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = ac({ high, low }, {
 *   fastPeriod: 5,
 *   slowPeriod: 34,
 *   signalPeriod: 5,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ao`](https://ta-lib.org/functions/ao)
 * @see [`macd`](https://ta-lib.org/functions/macd)
 * @see [`medprice`](https://ta-lib.org/functions/medprice)
 * @see [`ppo`](https://ta-lib.org/functions/ppo)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 */
export function ac(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close?: ArrayLike<number> | undefined; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: AcOptions): AcResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('AC', 'prices', prices);
  }
  const o = acOptionsOf('AC', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('AC', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('AC', 'prices.low', prices.low);
    }
  }
  let optInFastPeriod = orDefault(o.fastPeriod, Core.INTEGER_DEFAULT);
  let optInSlowPeriod = orDefault(o.slowPeriod, Core.INTEGER_DEFAULT);
  let optInSignalPeriod = orDefault(o.signalPeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('AC', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('AC', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('AC', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInFastPeriod !== 'number' || (optInFastPeriod | 0) !== optInFastPeriod) {
    optInFastPeriod = requireInt32('AC', 'fastPeriod', optInFastPeriod);
  }
  if (optInFastPeriod === 0) {
    optInFastPeriod = 0;
  }
  if (typeof optInSlowPeriod !== 'number' || (optInSlowPeriod | 0) !== optInSlowPeriod) {
    optInSlowPeriod = requireInt32('AC', 'slowPeriod', optInSlowPeriod);
  }
  if (optInSlowPeriod === 0) {
    optInSlowPeriod = 0;
  }
  if (typeof optInSignalPeriod !== 'number' || (optInSignalPeriod | 0) !== optInSignalPeriod) {
    optInSignalPeriod = requireInt32('AC', 'signalPeriod', optInSignalPeriod);
  }
  if (optInSignalPeriod === 0) {
    optInSignalPeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('AC', startIdx, endIdx);
  }
  const guardLookback = acLookbackPositional(optInFastPeriod, optInSlowPeriod, optInSignalPeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('AC', PARAM_RANGES, optInFastPeriod, optInSlowPeriod, optInSignalPeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('AC', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('AC', 'prices.low', inLow, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('AC', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('AC', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('AC', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = acImpl(core, startIdx, endIdx, inHighBody, inLowBody, optInFastPeriod, optInSlowPeriod, optInSignalPeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('AC', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
