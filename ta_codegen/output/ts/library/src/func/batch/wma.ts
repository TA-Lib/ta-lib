// TA-LIB Copyright (c) 1999-2026, Mario Fortier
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
 *  082426 MF,CC Fix #255. Re-anchor the running sums: every 32*period bars,
 *               and on the bar a large value leaves the window.
 */

import { clampedStart, coreOf, failure, float64, orDefault, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, wmaLookbackPositional, wmaOptionsOf } from '../shared/wma.ts';
import type { WmaOptions, WmaResult, wmaLookback } from '../shared/wma.ts';

/** @internal */
export function wmaImpl(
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
  let i = 0;
  let trailingIdx = 0;
  let j = 0;
  let rw = 0;
  let lookbackWin = 0;
  let barsSinceReseed = 0;
  let periodSum = 0;
  let periodSub = 0;
  let tempReal = 0;
  let trailingValue = 0;
  let divider = 0;
  let lookbackTotal = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  lookbackTotal = optInTimePeriod - 1;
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
  /* To make the rest more efficient, handle exception
   * case where the user is asking for a period of '1'.
   * In that case outputs equals inputs for the requested
   * range.
   */
  if (optInTimePeriod === 1) {
    outBegIdx.value = startIdx;
    outNBElement.value = endIdx - startIdx + 1;
    /* Element loop, not a block copy: the C single-precision variant reads a
     * float array, so a double-sized byte copy would reinterpret and
     * over-read it (#137). Forward order keeps the in-place case correct (#94).
     */
    inIdx = startIdx;
    i = 0;
    if (i < outNBElement.value) {
      const _wn = outNBElement.value - i;
      const _w1_0 = i;
      const _w0_0 = inIdx;
      for (let _wk = 0; _wk < (_wn & ~3); _wk = (_wk + 4) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
        outReal[(_w1_0 + _wk + 1) | 0] = inReal[(_w0_0 + _wk + 1) | 0];
        outReal[(_w1_0 + _wk + 2) | 0] = inReal[(_w0_0 + _wk + 2) | 0];
        outReal[(_w1_0 + _wk + 3) | 0] = inReal[(_w0_0 + _wk + 3) | 0];
      }
      for (let _wk = _wn & ~3; _wk < _wn; _wk = (_wk + 1) | 0) {
        outReal[(_w1_0 + _wk) | 0] = inReal[(_w0_0 + _wk) | 0];
      }
      i += _wn;
      inIdx += _wn;
    }
    return RetCode.SUCCESS;
  }
  /* Weighted denominator 1+2+...+n = n(n+1)/2. Computed in double: the
   * int product n*(n+1) overflows int32 at n>=46341 (#142).
   */
  divider = optInTimePeriod * (optInTimePeriod + 1) / 2.0;
  /* The algo used here use a very basic property of
   * multiplication/addition: (x*2) = x+x
   *
   * As an example, a 3 period weighted can be
   * interpreted in two way:
   *  (x1*1)+(x2*2)+(x3*3)
   *      OR
   *  x1+x2+x2+x3+x3+x3 (this is the periodSum)
   *
   * When you move forward in the time serie
   * you can quickly adjust the periodSum for the
   * period by substracting:
   *   x1+x2+x3 (This is the periodSub)
   * Making the new periodSum equals to:
   *   x2+x3+x3
   *
   * You can then add the new price bar
   * which is x4+x4+x4 giving:
   *   x2+x3+x3+x4+x4+x4
   *
   * At this point one iteration is completed and you can
   * see that we are back to the step 1 of this example.
   *
   * Why making it so un-intuitive? The number of memory
   * access and floating point operations are kept to a
   * minimum with this algo.
   */
  outIdx = 0;
  trailingIdx = startIdx - lookbackTotal;
  /* Evaluate the initial periodSum/periodSub and trailingValue. */
  lookbackWin = optInTimePeriod - 1;
  periodSub = 0.0;
  periodSum = periodSub;
  inIdx = trailingIdx;
  i = 1;
  while (inIdx < startIdx) {
    tempReal = inReal[inIdx];
    inIdx += 1;
    periodSub += tempReal;
    periodSum += tempReal * i;
    i += 1;
  }
  barsSinceReseed = ((8 * optInTimePeriod) | 0);
  trailingValue = 0.0;
  /* Tight loop for the requested range. */
  while (inIdx <= endIdx) {
    /* Add the current price bar to the sum
     * who are carried through the iterations.
     */
    tempReal = inReal[inIdx];
    periodSub += tempReal;
    periodSub -= trailingValue;
    periodSum += tempReal * optInTimePeriod;
    /* Re-anchor: rebuild both totals from the window itself.
     *
     * periodSum and periodSub were running totals that were never
     * recomputed, so each bar's rounding joined a residue no later bar
     * could subtract, and its size was set by the largest value the totals
     * had ever held rather than by the current window. That is the defect
     * #254 fixed in the LINEARREG family, and `periodSum -= periodSub`
     * below is the same weight-shifting identity as that family's
     * `SumXY = SumXY + SumY - period*trailingValue` -- which is why WMA has
     * it and TA_SMA, whose output lives at its own sum's scale, does not.
     * Measured before the fix: worst range disagreement 1.41e-08 at 200000
     * bars against a 1e-10 tier, over the tier from ~10000 bars on ordinary
     * closes or ~1000 with one large print. After: 1.79e-12, flat in call
     * length.
     *
     * ONE TRIGGER, NOT TWO, AND THE INTERVAL IS 8*period NOT 32. The
     * LINEARREG family also carries an OUTLIER trigger (rebuild when the
     * departing value outweighs the window) because for a slope the
     * interval alone FAILS the tier outright, at 2.38e-10. WMA is not in
     * that position: its weights are bounded by `period` and its divider is
     * period*(period+1)/2, which dilutes the residue enough that the
     * interval alone holds. Swept over periods 2, 3, 4, 14, 50, 200, 1000,
     * 5000 and 20000 on 60000 bars, clean and with a 1000x print, the worst
     * is 2.2e-11 -- 4.6x inside the band, and the margin does not thin at
     * either end of the period range. Measured, the trigger bought 1.4e-11 -> 7e-12 and cost 1.17x
     * here and 1.65x in TA_HMA, whose three fused stages each pay it. The
     * shorter interval buys most of the accuracy for ~1.1x instead.
     *
     * The rebuild walks the window OLDEST FIRST with the weight counting UP
     * from 1 -- the priming scan's own order and weighting -- so a
     * re-anchored bar is bit-identical to the same bar computed by a call
     * that started there. That identity is what the range-stability
     * contract measures, and what test_wma.c W2/W3 assert.
     *
     * The loop start is written INLINE rather than through a `windowStart`
     * local: only that form is recognised as a rescan window, which is what
     * keeps this on the stream classifier's primary path. See
     * docs/ta_codegen_input_code.md.
     *
     * Reading the window is safe when outReal aliases inReal: the outputs
     * written so far occupy [0, outIdx-1], and the window starts at
     * startIdx-lookbackTotal+outIdx, which is >= outIdx.
     */
    barsSinceReseed -= 1;
    if (barsSinceReseed <= 0) {
      barsSinceReseed = ((8 * optInTimePeriod) | 0);
      periodSub = 0.0;
      periodSum = 0.0;
      rw = 1;
      for (j = inIdx - lookbackWin; j <= inIdx; j += 1) {
        tempReal = inReal[j];
        periodSub += tempReal;
        periodSum += tempReal * rw;
        rw += 1;
      }
    }
    /* Save the trailing value for being substract at
     * the next iteration.
     * (must be saved here just in case outReal and
     *  inReal are the same buffer).
     */
    trailingValue = inReal[trailingIdx];
    trailingIdx += 1;
    /* Calculate the WMA for this price bar. */
    outReal[outIdx++] = periodSum / divider;
    /* Prepare the periodSum for the next iteration. */
    periodSum -= periodSub;
    inIdx += 1;
  }
  /* Set output limits. */
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function wmaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('WMA', 'startIdx', startIdx);
  endIdx = requireInt32('WMA', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('WMA', 'timePeriod', optInTimePeriod);
  requireIndexRange('WMA', startIdx, endIdx);
  const guardLookback = wmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('WMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('WMA', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('WMA', 'real', inReal, guardInLen);
  requireOutput('WMA', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('WMA', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = wmaImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('WMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Linearly weighted moving average: each of the last N prices is weighted by its
 * position, oldest getting weight 1 and newest weight N. Smooths price while
 * emphasizing recent bars.
 *
 * Formula and more info at
 * [ta-lib.org/functions/wma](https://ta-lib.org/functions/wma).
 *
 * **Notes**
 * - A period of 1 performs no smoothing: the output is a copy of the input.
 *   Allowed since 0.6.5 (issues #48/#59).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link wmaLookback} is a success with empty outputs.
 *
 * @param real - Source price/data series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link WmaOptions}.
 * @returns `begIdx` and the values; see {@link WmaResult}. Each output is a view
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
 * import { wma } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = wma(series, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`ema`](https://ta-lib.org/functions/ema)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 * @see [`dema`](https://ta-lib.org/functions/dema)
 * @see [`tema`](https://ta-lib.org/functions/tema)
 */
export function wma(real: ArrayLike<number>, options?: WmaOptions): WmaResult {
  const o = wmaOptionsOf('WMA', options);
  if (o.endIdx === undefined) {
    requireSeries('WMA', 'real', real);
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('WMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  startIdx = requireInt32('WMA', 'startIdx', startIdx);
  endIdx = requireInt32('WMA', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('WMA', 'timePeriod', optInTimePeriod);
  requireIndexRange('WMA', startIdx, endIdx);
  const guardLookback = wmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('WMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('WMA', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('WMA', 'real', inReal, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('WMA', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealF64 = float64(inReal);
  if (outRealArg !== undefined && overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('WMA', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = wmaImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('WMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
