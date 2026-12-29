// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

/* List of contributors:
 *
 *  Initial  Name/description
 *  -------------------------------------------------------------------
 *  MF       Mario Fortier
 *  CR       Chris (crokusek@hotmail.com)
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  010503 MF     Initial Coding
 *  031703 MF     Fix #701060. Correct logic when using a range with
 *                startIdx/endIdx. Thanks to Chris for reporting this.
 *  052603 MF     Adapt code to compile with .NET Managed C++
 *  071226 MF,CC  Widen the triangular-weight factor to double: (i+1)*(i+1)
 *                and i*(i+1) overflowed a 32-bit int at extreme periods
 *                (past ~92682), silently returning garbage. Bit-identical
 *                for every period where the int product fits.
 *  122926 MF,CC  #780 One step per running total and bar, one dependent add on
 *                the numerator instead of three. Last digits move.
 */

import { coreOf, failure, float64, orDefault, overlaps, overlapsPartly, rejectedParams, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { INPUT_LOOP_BARS, inputSlot, returnInput } from '../../runtime/scratch.ts';
import { PARAM_RANGES, trimaLookbackPositional, trimaOptionsOf } from '../shared/trima.ts';
import type { TrimaOptions, TrimaResult, trimaLookback } from '../shared/trima.ts';

/** @internal */
export function trimaImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let lookbackTotal = 0;
  let numerator = 0;
  let numeratorSub = 0;
  let numeratorAdd = 0;
  let i = 0;
  let outIdx = 0;
  let todayIdx = 0;
  let trailingIdx = 0;
  let middleIdx = 0;
  let factor = 0;
  let tempReal = 0;
  let priceMid = 0;
  let priceNew = 0;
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
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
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
  /* The running update rounds, so a one-bar window is copied. */
  if (optInTimePeriod === 1) {
    outBegIdx.value = startIdx;
    outNBElement.value = endIdx - startIdx + 1;
    i = startIdx;
    outIdx = 0;
    if (outIdx < outNBElement.value) {
      const _wn = outNBElement.value - outIdx;
      const _w1_0 = outIdx;
      const _w0_0 = i;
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
      outIdx += _wn;
    }
    return RetCode.SUCCESS;
  }
  /* TRIMA Description
   * =================
   * The triangular MA is a weighted moving average. Instead of the
   * TA_WMA who put more weigth on the latest price bar, the triangular
   * put more weigth on the data in the middle of the specified period.
   *
   * Examples:
   *   For TimeSerie={a,b,c,d,e,f...} ('a' is the older price)
   *
   *   1st value for TRIMA 4-Period is:  ((1*a)+(2*b)+(2*c)+(1*d)) / 6
   *   2nd value for TRIMA 4-Period is:  ((1*b)+(2*c)+(2*d)+(1*e)) / 6
   *
   *   1st value for TRIMA 5-Period is:  ((1*a)+(2*b)+(3*c)+(2*d)+(1*e)) / 9
   *   2nd value for TRIMA 5-Period is:  ((1*b)+(2*c)+(3*d)+(2*e)+(1*f)) / 9
   *
   * Generally Accepted Implementation
   * ==================================
   * Using algebra, it can be demonstrated that the TRIMA is equivalent to
   * doing a SMA of a SMA. The following explain the rules:
   *
   *  (1) When the period is even, TRIMA(x,period)=SMA(SMA(x,period/2),(period/2)+1)
   *  (2) When the period is odd,  TRIMA(x,period)=SMA(SMA(x,(period+1)/2),(period+1)/2)
   *
   * In other word:
   *  (1) A period of 4 becomes TRIMA(x,4) = SMA( SMA( x, 2), 3 )
   *  (2) A period of 5 becomes TRIMA(x,5) = SMA( SMA( x, 3), 3 )
   *
   * The SMA of a SMA is the algorithm generaly found in books.
   *
   * Tradestation Implementation
   * ===========================
   * Tradestation deviate from the generally accepted implementation by
   * making the TRIMA to be as follow:
   *    TRIMA(x,period) = SMA( SMA( x, (int)(period/2)+1), (int)(period/2)+1 );
   * This formula is done regardless if the period is even or odd.
   *
   * In other word:
   *  (1) A period of 4 becomes TRIMA(x,4) = SMA( SMA( x, 3), 3 )
   *  (2) A period of 5 becomes TRIMA(x,5) = SMA( SMA( x, 3), 3 )
   *  (3) A period of 6 becomes TRIMA(x,5) = SMA( SMA( x, 4), 4 )
   *  (4) A period of 7 becomes TRIMA(x,5) = SMA( SMA( x, 4), 4 )
   *
   * It is not clear to me if the Tradestation approach is a bug or a deliberate
   * decision to do things differently.
   *
   * Metastock Implementation
   * ========================
   * Output is the same as the generally accepted implementation.
   *
   * TA-Lib Implementation
   * =====================
   * Output is also the same as the generally accepted implementation.
   *
   * For speed optimization and avoid memory allocation, TA-Lib use
   * a better algorithm than the usual SMA of a SMA.
   *
   * The calculation from one TRIMA value to the next is done by doing 4
   * little adjustment (the following show a TRIMA 4-period):
   *
   * TRIMA at time 'd': ((1*a)+(2*b)+(2*c)+(1*d)) / 6
   * TRIMA at time 'e': ((1*b)+(2*c)+(2*d)+(1*e)) / 6
   *
   * To go from TRIMA 'd' to 'e', the following is done:
   *       1) 'a' and 'b' are substract from the numerator.
   *       2) 'd' is added to the numerator.
   *       3) 'e' is added to the numerator.
   *       4) Calculate TRIMA by doing numerator / 6
   *       5) Repeat sequence for next output
   *
   * These operations are the same steps done by TA-LIB:
   *       1) is done by numeratorSub
   *       2) is done by numeratorAdd.
   *       3) is obtain from the latest input
   *       4) Calculate and write TRIMA in the output
   *       5) Repeat for next output.
   *
   * Of course, numerotrAdd and numeratorSub needs to be
   * adjusted for each iteration.
   *
   * The update of numeratorSub needs values from the input at
   * the trailingIdx and middleIdx position.
   *
   * The update of numeratorAdd needs values from the input at
   * the middleIdx and todayIdx.
   */
  outIdx = 0;
  if (((optInTimePeriod % 2) | 0) === 1) {
    /* Logic for Odd period */
    /* Calculate the factor which is 1 divided by the
     * sumation of the weight.
     *
     * The sum of the weight is calculated as follow:
     *
     * The simple sumation serie 1+2+3... n can be
     * express as n(n+1)/2
     *
     * From this logic, a "triangular" sumation formula
     * can be found depending if the period is odd or even.
     *
     * Odd Period Formula:
     *  period = 5 and with n=(int)(period/2)
     *  the formula for a "triangular" serie is:
     *    1+2+3+2+1 = (n*(n+1))+n+1
     *              = (n+1)*(n+1)
     *              = 3 * 3 = 9
     *
     * Even period Formula:
     *   period = 6 and with n=(int)(period/2)
     *   the formula for a "triangular" serie is:
     *    1+2+3+3+2+1 = n*(n+1)
     *                = 3 * 4 = 12
     */
    /* Note: the (i+1) factors are widened to double so the product
     *       cannot overflow a 32-bit int at extreme periods (i+1 reaches
     *       ~50000 near the API maximum, and (i+1)*(i+1) exceeds INT_MAX
     *       past period ~92682). For every period where the int product
     *       fits, the widened value is identical.
     */
    i = optInTimePeriod >> 1;
    factor = (i + 1) * (i + 1);
    factor = 1.0 / factor;
    /* Initialize all the variable before
     * starting to iterate for each output.
     */
    trailingIdx = startIdx - lookbackTotal;
    middleIdx = trailingIdx + i;
    todayIdx = middleIdx + i;
    numerator = 0.0;
    numeratorSub = 0.0;
    for (i = middleIdx; i >= trailingIdx; i -= 1) {
      tempReal = inReal[i];
      numeratorSub += tempReal;
      numerator += numeratorSub;
    }
    numeratorAdd = 0.0;
    middleIdx += 1;
    for (i = middleIdx; i <= todayIdx; i += 1) {
      tempReal = inReal[i];
      numeratorAdd += tempReal;
      numerator += numeratorAdd;
    }
    /* Write the first output */
    outIdx = 0;
    tempReal = inReal[trailingIdx++];
    outReal[outIdx++] = numerator * factor;
    todayIdx += 1;
    /* Note: The value at the trailingIdx was saved
     *       in tempReal to account for the case where
     *       outReal and inReal are ptr on the same
     *       buffer.
     */
    /* Iterate for remaining output */
    while (todayIdx <= endIdx) {
      priceMid = inReal[middleIdx++];
      priceNew = inReal[todayIdx++];
      numerator += numeratorAdd - numeratorSub + priceNew;
      numeratorSub += priceMid - tempReal;
      numeratorAdd += priceNew - priceMid;
      tempReal = inReal[trailingIdx++];
      outReal[outIdx++] = numerator * factor;
    }
  } else {
    /* Even logic.
     *
     * Very similar to the odd logic, except:
     *  - calculation of the factor is different.
     *  - the coverage of the numeratorSub and numeratorAdd is
     *    slightly different.
     *  - the middle value leaves the numerator as well.
     */
    i = optInTimePeriod >> 1;
    factor = i * (i + 1);
    /* widen: i*(i+1) overflows int past period ~92682 */
    factor = 1.0 / factor;
    /* Initialize all the variable before
     * starting to iterate for each output.
     */
    trailingIdx = startIdx - lookbackTotal;
    middleIdx = trailingIdx + i - 1;
    todayIdx = middleIdx + i;
    numerator = 0.0;
    numeratorSub = 0.0;
    for (i = middleIdx; i >= trailingIdx; i -= 1) {
      tempReal = inReal[i];
      numeratorSub += tempReal;
      numerator += numeratorSub;
    }
    numeratorAdd = 0.0;
    middleIdx += 1;
    for (i = middleIdx; i <= todayIdx; i += 1) {
      tempReal = inReal[i];
      numeratorAdd += tempReal;
      numerator += numeratorAdd;
    }
    /* Write the first output */
    outIdx = 0;
    tempReal = inReal[trailingIdx++];
    outReal[outIdx++] = numerator * factor;
    todayIdx += 1;
    /* Note: The value at the trailingIdx was saved
     *       in tempReal to account for the case where
     *       outReal and inReal are ptr on the same
     *       buffer.
     */
    /* Iterate for remaining output */
    while (todayIdx <= endIdx) {
      priceMid = inReal[middleIdx++];
      priceNew = inReal[todayIdx++];
      numerator += numeratorAdd - numeratorSub + (priceNew - priceMid);
      numeratorSub += priceMid - tempReal;
      numeratorAdd += priceNew - priceMid;
      tempReal = inReal[trailingIdx++];
      outReal[outIdx++] = numerator * factor;
    }
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

/** @internal */
export function trimaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('TRIMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('TRIMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('TRIMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('TRIMA', startIdx, endIdx);
  }
  const guardLookback = trimaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('TRIMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('TRIMA', 'real', inReal, guardInLen);
  }
  if (!(outReal instanceof Float64Array && outReal.length >= guardOutLen && outReal.length > 0 && Number.isInteger(outReal.length))) {
    requireOutput('TRIMA', 'outReal', outReal, guardOutLen, Float64Array);
  }
  const inRealF64 = float64(inReal);
  let inRealBody = inRealF64;
  if (outReal !== inRealF64 && overlaps(outReal, inRealF64)) {
    if (overlapsPartly(outReal, inRealF64)) {
      throw sharedMemory('TRIMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = trimaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('TRIMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Triangular Moving Average: a double-smoothed moving average that weights prices
 * toward the middle of the window most heavily. Equivalent to an SMA of an SMA,
 * computed here via an incremental triangular-weighted running numerator.
 *
 * Formula and more info at
 * [ta-lib.org/functions/trima](https://ta-lib.org/functions/trima).
 *
 * **Notes**
 * - Follows the generally accepted (Metastock) definition rather than the
 *   TradeStation variant.
 * - A period of 1 performs no smoothing: the output is a copy of the input.
 *   Allowed since 0.6.5 (issues #48/#59).
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link trimaLookback} is a success with empty outputs.
 *
 * @param real - Source price series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link TrimaOptions}.
 * @returns `begIdx` and the values; see {@link TrimaResult}. Each output is a view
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
 * import { trima } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = trima(series, { timePeriod: 30 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`sma`](https://ta-lib.org/functions/sma)
 * @see [`wma`](https://ta-lib.org/functions/wma)
 * @see [`ma`](https://ta-lib.org/functions/ma)
 */
export function trima(real: ArrayLike<number>, options?: TrimaOptions): TrimaResult {
  const o = trimaOptionsOf('TRIMA', options);
  if (o.endIdx === undefined) {
    if (real == null || typeof real !== 'object' || !(real.length >= 1) || !Number.isInteger(real.length)) {
      requireSeries('TRIMA', 'real', real);
    }
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('TRIMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  if (typeof startIdx !== 'number' || (startIdx | 0) !== startIdx) {
    startIdx = requireInt32('TRIMA', 'startIdx', startIdx);
  }
  if (startIdx === 0) {
    startIdx = 0;
  }
  if (typeof endIdx !== 'number' || (endIdx | 0) !== endIdx) {
    endIdx = requireInt32('TRIMA', 'endIdx', endIdx);
  }
  if (endIdx === 0) {
    endIdx = 0;
  }
  if (typeof optInTimePeriod !== 'number' || (optInTimePeriod | 0) !== optInTimePeriod) {
    optInTimePeriod = requireInt32('TRIMA', 'timePeriod', optInTimePeriod);
  }
  if (optInTimePeriod === 0) {
    optInTimePeriod = 0;
  }
  if (startIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    requireIndexRange('TRIMA', startIdx, endIdx);
  }
  const guardLookback = trimaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('TRIMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = startIdx > guardLookback ? startIdx : guardLookback;
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  if (inReal == null || typeof inReal !== 'object' || !(inReal.length >= guardInLen) || !Number.isInteger(inReal.length)) {
    requireLength('TRIMA', 'real', inReal, guardInLen);
  }
  if (outRealArg !== undefined && !(outRealArg instanceof Float64Array && outRealArg.length >= guardOutLen && outRealArg.length > 0 && Number.isInteger(outRealArg.length))) {
    requireOutput('TRIMA', 'outReal', outRealArg, guardOutLen, Float64Array);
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
      throw sharedMemory('TRIMA', 'outReal', 'real');
    }
    inRealBody = outReal;
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = trimaImpl(core, startIdx, endIdx, inRealBody, optInTimePeriod, outBegIdx, outNBElement, outReal);
  returnInput(0, inRealSlot);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('TRIMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}
