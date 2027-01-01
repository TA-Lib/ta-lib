// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  AF       Alexander Trufanov (github @trufanov-nok)
 *  CC       Claude Code (AI assistant)
 *
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  031202 MF     Template creation.
 *  052603 MF     Port to managed C++. Change to use CIRCBUF macros.
 *  061704 MF     Lower limit for period to 2, and correct algorithm
 *                to avoid cummulative error when value are close to
 *                the floating point epsilon.
 *  070626 AF,CC  Guard the final division with TA_IS_ZERO instead of an exact
 *                "!= 0.0" check: identical prices over the period leave
 *                sub-epsilon residue that the exact check divided into a
 *                spurious value (issue #7 / SF bug #107). Now returns 0.0.
 *  082326 MF,CC  Fix #253. Scale that flatness test to the window's own price
 *                level: the fixed band zeroed the whole output for any
 *                instrument quoted small enough to fall under it.
 *  090626 MF,CC  Fix #395. Test the divisor itself, not just the deviation it
 *                scales: `0.015*tempReal2` underflows to 0.0 on a denormal
 *                price the deviation's own band still calls "not flat", and
 *                the division returned +/-Inf under TA_SUCCESS.
 *  092826 MF,CC  Sum the window around the slot just stored, taking it from
 *                lastValue: a wide load over that slot waited for the store
 *                (#455). Same order, same values.
 *  102626 MF,CC  The window average is a running sum, rebuilt every period
 *                and whenever it falls well below its peak or an
 *                identical-price window holds a changed sum (#560).
 *  120126 MF,CC  A non-finite sum is rebuilt at once, so a NaN or Inf bar spoils
 *                no output after it leaves the window (#632).
 *  122026 MF,CC  Fix #747. An identical-price window's sum is its price times the
 *                period: a plain sum's residue grew with the period and passed
 *                the flatness band from a period of about 360.
 *  122126 MF,CC  A window where no typical price moved by more than rounding
 *                from the one before is 0: prices equal on paper but an ulp
 *                apart left a residue above the band at long periods.
 *  122926 MF,CC  #780 C and Rust batch sum the deviations of four bars a pass.
 *                Bit-identical.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, cciLookbackPositional, cciOptionsOf } from '../shared/cci.ts';
import type { CciOptions, CciResult, cciLookback } from '../shared/cci.ts';

let cci_circBuffer_slot: Float64Array | null = null;

/** @internal */
export function cciImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inHigh: Float64Array,
  inLow: Float64Array,
  inClose: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let tempReal = 0;
  let tempReal2 = 0;
  let tempReal3 = 0;
  let theAverage = 0;
  let lastValue = 0;
  let periodTotal = 0;
  let periodPeak = 0;
  let prevValue = 0;
  let periodReal = 0;
  let i = 0;
  let j = 0;
  let k = 0;
  let m = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let flatRun = 0;
  let circBuffer!: Float64Array;
  let circBuffer_Idx = 0;
  let maxIdx_circBuffer = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  /* This ptr will points on a circular buffer of
   * at least "optInTimePeriod" element.
   */
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = optInTimePeriod - 1;
  periodReal = optInTimePeriod;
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
  /* Allocate a circular buffer equal to the requested
   * period.
   */
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 256) {
    circBuffer = cci_circBuffer_slot ?? new Float64Array(256);
    cci_circBuffer_slot = null;
  } else {
    circBuffer = new Float64Array(optInTimePeriod);
  }
  if (circBuffer.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  maxIdx_circBuffer = optInTimePeriod - 1;
  circBuffer_Idx = 0;
  /* Do the MA calculation using tight loops. */
  /* Add-up the initial period, except for the last value.
   * Fill up the circular buffer at the same time.
   */
  i = startIdx - lookbackTotal;
  if (optInTimePeriod > 1) {
    while (i < startIdx) {
      circBuffer[circBuffer_Idx] = (inHigh[i] + inLow[i] + inClose[i]) / 3;
      i += 1;
      circBuffer_Idx++;
      if (circBuffer_Idx > maxIdx_circBuffer) {
        circBuffer_Idx = 0;
      }
    }
  }
  /* The run of bars equal to the one before them, ending on the last bar
   * filled above.
   */
  prevValue = (inHigh[startIdx - 1] + inLow[startIdx - 1] + inClose[startIdx - 1]) / 3;
  flatRun = 0;
  k = startIdx - 1;
  while (k > startIdx - lookbackTotal && (inHigh[k - 1] + inLow[k - 1] + inClose[k - 1]) / 3 === prevValue) {
    flatRun += 1;
    k -= 1;
  }
  /* Proceed with the calculation for the requested range.
   * Note that this algorithm allows the inReal and
   * outReal to be the same buffer.
   */
  outIdx = 0;
  periodTotal = 0.0;
  periodPeak = 0.0;
  do {
    lastValue = (inHigh[i] + inLow[i] + inClose[i]) / 3;
    if (lastValue === prevValue) {
      flatRun += +(flatRun < optInTimePeriod);
    } else {
      flatRun = 0;
    }
    /* A running sum carries the rounding of every bar it took and gave
     * back, at the scale of the sum when it did. The full pass on the bar
     * that stores into the last slot, and whenever the sum falls below 2/3
     * of the largest it held since the last pass, keeps that rounding at the
     * scale of the current window. An identical-price window's sum is its
     * price times the period instead: the residue of a plain sum of N equal
     * prices grows with N, and from about N = 360 the flatness band applied
     * to the deviation below no longer absorbs it. That sum takes the price of
     * the bar before, equal on a flat bar, so the average does not wait on
     * this bar's price.
     * Keep the peak test negated: a NaN sum must take the full pass too.
     */
    if (circBuffer_Idx !== optInTimePeriod - 1 && lastValue !== circBuffer[circBuffer_Idx]) {
      periodTotal += lastValue - circBuffer[circBuffer_Idx];
    }
    circBuffer[circBuffer_Idx] = lastValue;
    tempReal = Math.abs(periodTotal);
    periodPeak = (tempReal > periodPeak) ? tempReal : periodPeak;
    if (flatRun >= optInTimePeriod - 1) {
      periodTotal = prevValue * periodReal;
      periodPeak = Math.abs(periodTotal);
      theAverage = periodTotal / periodReal;
    } else if (circBuffer_Idx === optInTimePeriod - 1 || !(periodPeak <= 1.5 * tempReal)) {
      tempReal = 0;
      for (j = 0; j < circBuffer_Idx; j += 1) {
        tempReal += circBuffer[j];
      }
      tempReal += lastValue;
      for (j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1) {
        tempReal += circBuffer[j];
      }
      periodTotal = tempReal;
      periodPeak = Math.abs(tempReal);
      theAverage = tempReal / periodReal;
    } else {
      theAverage = periodTotal / periodReal;
    }
    prevValue = lastValue;
    /* Do the summation of the ABS(TypePrice-average)
     * for the whole period, then its mean.
     */
    tempReal2 = 0;
    for (j = 0; j < circBuffer_Idx; j += 1) {
      tempReal2 += Math.abs(circBuffer[j] - theAverage);
    }
    tempReal2 += Math.abs(lastValue - theAverage);
    for (j = circBuffer_Idx + 1; j < optInTimePeriod; j += 1) {
      tempReal2 += Math.abs(circBuffer[j] - theAverage);
    }
    tempReal2 /= periodReal;
    /* And finally, the CCI... */
    tempReal = lastValue - theAverage;
    /* The third test is the divisor itself, and it is not implied by the
     * second: the deviation's band is RELATIVE and the product's underflow is
     * ABSOLUTE, so below ~1.6e-308 the band admits a deviation whose scaled
     * copy is exactly 0.0 (issue #395). An exact test, not a band -- the
     * flatness question is already answered above, and this one is only
     * asking whether the value the division uses exists.
     *
     * The first two tests are relative to the window's own price level (#253).
     * They ask "is this window flat?", and flatness is a property of the
     * prices relative to each other -- but a deviation carries the quote
     * unit, so the fixed TA_IS_ZERO band these used to be answered "flat" for
     * every window of an instrument quoted below it and zeroed the whole
     * output. The band is still wide enough (~90 ulp of the average) to
     * absorb the sub-epsilon residue an identical-price window leaves in the
     * average, which is what it was widened for in the first place (#7).
     * That residue grows with the period and the band does not, so a window
     * of bars within the band of each other is answered by the scan below.
     */
    tempReal3 = Math.abs(theAverage);
    /* Test this bar's own deviation first: on a flat window it settles the
     * output without waiting on the mean deviation.
     * The gate on the mean deviation must hold that of every window whose
     * bars are each within the band of the one before, or such a window
     * keeps its residue as its value. Keep it wider than the band: a window
     * inside the band but above the gate would divide instead of returning 0.
     */
    if (!(Math.abs(tempReal) <= 0.00000000000001 * (tempReal3))) {
      k = 1;
      if (tempReal2 <= 2e-14 * periodReal * tempReal3) {
        k = 0;
        if (!(Math.abs(tempReal2) <= 0.00000000000001 * (tempReal3))) {
          for (m = 1; m < optInTimePeriod; m += 1) {
            k += +(m !== circBuffer_Idx + 1 && !(Math.abs(circBuffer[m] - circBuffer[m - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[m]))));
          }
          k += +(circBuffer_Idx + 1 !== optInTimePeriod && !(Math.abs(circBuffer[0] - circBuffer[optInTimePeriod - 1]) <= 0.00000000000001 * (Math.abs(circBuffer[0]))));
        }
      }
      if (k !== 0 && 0.015 * tempReal2 !== 0.0) {
        outReal[outIdx++] = tempReal / (0.015 * tempReal2);
      } else {
        outReal[outIdx++] = 0.0;
      }
    } else {
      outReal[outIdx++] = 0.0;
    }
    /* Move forward the circular buffer indexes. */
    circBuffer_Idx++;
    if (circBuffer_Idx > maxIdx_circBuffer) {
      circBuffer_Idx = 0;
    }
    i += 1;
  } while (i <= endIdx);
  /* All done. Indicate the output limits and return. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  /* Free the circular buffer if it was dynamically allocated. */
  if (circBuffer.length === 256) {
    cci_circBuffer_slot = circBuffer;
  }
  return RetCode.SUCCESS;
}

/** @internal */
export function cciPositional(
  startIdx: number,
  endIdx: number,
  inHigh: ArrayLike<number>,
  inLow: ArrayLike<number>,
  inClose: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CCI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CCI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CCI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CCI', startIdx, endIdx);
  }
  const guardLookback = cciLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CCI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CCI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CCI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CCI', 'prices.close', inClose, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('CCI', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inHighF64 = float64(inHigh);
  const inLowF64 = float64(inLow);
  const inCloseF64 = float64(inClose);
  let inHighBody = inHighF64;
  let inLowBody = inLowF64;
  let inCloseBody = inCloseF64;
  if (outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('CCI', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('CCI', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('CCI', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cciImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CCI', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Commodity Channel Index: measures the current typical price relative to its
 * simple moving average, scaled by mean absolute deviation. Momentum oscillator
 * flagging overbought/oversold extremes. CCI > +100 overbought; CCI \< -100
 * oversold.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cci](https://ta-lib.org/functions/cci).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link cciLookback} is a success with empty outputs.
 *
 * @param prices - One series per price component this function reads, all of one
 *   length; other components may be present and are ignored. `high`: High price of
 *   each bar. `low`: Low price of each bar. `close`: Close price of each bar.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link CciOptions}.
 * @returns `begIdx` and the values; see {@link CciResult}. Each output is a view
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
 * import { cci } from 'ta-lib';
 *
 * const high = new Float64Array(252); // your data, oldest first
 * const low = new Float64Array(252); // your data, oldest first
 * const close = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = cci({ high, low, close }, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`typprice`](https://ta-lib.org/functions/typprice)
 * @see [`sma`](https://ta-lib.org/functions/sma)
 */
export function cci(prices: { open?: ArrayLike<number> | undefined; high: ArrayLike<number>; low: ArrayLike<number>; close: ArrayLike<number>; volume?: ArrayLike<number> | undefined; openInterest?: ArrayLike<number> | undefined }, options?: CciOptions): CciResult {
  if (prices == null || typeof prices !== 'object') {
    requireArgument('CCI', 'prices', prices);
  }
  const o = cciOptionsOf('CCI', options);
  if (o.endIdx === undefined) {
    if (prices.high == null || typeof prices.high !== 'object' || !(prices.high.length >= 1) || !Number.isInteger(prices.high.length)) {
      requireSeries('CCI', 'prices.high', prices.high);
    }
    if (prices.low == null || typeof prices.low !== 'object' || !(prices.low.length >= 1) || !Number.isInteger(prices.low.length)) {
      requireSeries('CCI', 'prices.low', prices.low);
    }
    if (prices.close == null || typeof prices.close !== 'object' || !(prices.close.length >= 1) || !Number.isInteger(prices.close.length)) {
      requireSeries('CCI', 'prices.close', prices.close);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CCI', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? prices.high.length - 1 : o.endIdx;
  const inHigh = prices.high;
  const inLow = prices.low;
  const inClose = prices.close;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('CCI', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('CCI', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('CCI', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('CCI', startIdx, endIdx);
  }
  const guardLookback = cciLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CCI', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inHigh == null || typeof inHigh !== 'object' || !(inHigh.length >= guardInLen) || !Number.isInteger(inHigh.length)) {
    requireLength('CCI', 'prices.high', inHigh, guardInLen);
  }
  if (inLow == null || typeof inLow !== 'object' || !(inLow.length >= guardInLen) || !Number.isInteger(inLow.length)) {
    requireLength('CCI', 'prices.low', inLow, guardInLen);
  }
  if (inClose == null || typeof inClose !== 'object' || !(inClose.length >= guardInLen) || !Number.isInteger(inClose.length)) {
    requireLength('CCI', 'prices.close', inClose, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('CCI', 'outReal', outRealArg, guardOutLen, Float64Array);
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
  if (outRealArg !== undefined && inHighF64 === inHigh && outReal !== inHighF64 && overlaps(outReal, inHighF64)) {
    if (overlapsPartly(outReal, inHighF64)) {
      throw sharedMemory('CCI', 'outReal', 'prices.high');
    }
    inHighBody = outReal;
  }
  if (outRealArg !== undefined && inLowF64 === inLow && outReal !== inLowF64 && overlaps(outReal, inLowF64)) {
    if (overlapsPartly(outReal, inLowF64)) {
      throw sharedMemory('CCI', 'outReal', 'prices.low');
    }
    inLowBody = outReal;
  }
  if (outRealArg !== undefined && inCloseF64 === inClose && outReal !== inCloseF64 && overlaps(outReal, inCloseF64)) {
    if (overlapsPartly(outReal, inCloseF64)) {
      throw sharedMemory('CCI', 'outReal', 'prices.close');
    }
    inCloseBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = cciImpl(core, startIdx, endIdx, inHighBody, inLowBody, inCloseBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inHighSlot);
  returnInput(1, inLowSlot);
  returnInput(2, inCloseSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('CCI', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
