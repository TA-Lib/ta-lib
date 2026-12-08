/*! TA-LIB Copyright (c) 1999-2026, Mario Fortier
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or
 * without modification, are permitted provided that the following
 * conditions are met:
 *
 * - Redistributions of source code must retain the above copyright
 *   notice, this list of conditions and the following disclaimer.
 *
 * - Redistributions in binary form must reproduce the above copyright
 *   notice, this list of conditions and the following disclaimer in
 *   the documentation and/or other materials provided with the
 *   distribution.
 *
 * - Neither name of author nor the names of its contributors
 *   may be used to endorse or promote products derived from this
 *   software without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * ``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS
 * FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE
 * REGENTS OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
 * (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
 * INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY,
 * WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE
 * OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */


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
 */

import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireHistory, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';

/** @internal */
export function trimaLookbackPositional(optInTimePeriod: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return -1;
  }
  return optInTimePeriod - 1;
}

/** @internal */
export function trimaDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (trimaLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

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
      /* Step (1) */
      numerator -= numeratorSub;
      numeratorSub -= tempReal;
      tempReal = inReal[middleIdx++];
      numeratorSub += tempReal;
      /* Step (2) */
      numerator += numeratorAdd;
      numeratorAdd -= tempReal;
      tempReal = inReal[todayIdx++];
      numeratorAdd += tempReal;
      /* Step (3) */
      numerator += tempReal;
      /* Step (4) */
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
     *  - Adjustment of numeratorAdd is different. See Step (2).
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
      /* Step (1) */
      numerator -= numeratorSub;
      numeratorSub -= tempReal;
      tempReal = inReal[middleIdx++];
      numeratorSub += tempReal;
      /* Step (2) */
      numeratorAdd -= tempReal;
      numerator += numeratorAdd;
      tempReal = inReal[todayIdx++];
      numeratorAdd += tempReal;
      /* Step (3) */
      numerator += tempReal;
      /* Step (4) */
      tempReal = inReal[trailingIdx++];
      outReal[outIdx++] = numerator * factor;
    }
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  return RetCode.SUCCESS;
}

const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 1, 100000, 'in 1..100000']] as const;

/** @internal */
export function trimaPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('TRIMA', 'startIdx', startIdx);
  endIdx = requireInt32('TRIMA', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('TRIMA', 'timePeriod', optInTimePeriod);
  requireIndexRange('TRIMA', startIdx, endIdx);
  const guardLookback = trimaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('TRIMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('TRIMA', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('TRIMA', 'real', inReal, guardInLen);
  requireOutput('TRIMA', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('TRIMA', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = trimaImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('TRIMA', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link trima}, {@link trimaLookback}, {@link trimaDisplayShift},
 * {@link trimaOpen} and {@link trimaOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface TrimaOptions {
  /**
   * Number of bars in the averaging window (default 30; range 1 to 100000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * First bar of the requested range (default 0). The lookback's bars before it are
   * still read. Batch calls only.
   */
  startIdx?: number | undefined;
  /**
   * Last bar of the requested range, inclusive (default the last bar of the first
   * input). Batch calls only.
   */
  endIdx?: number | undefined;
  /**
   * Unstable periods and candle settings to compute with; `Core.DEFAULT` when
   * omitted.
   */
  core?: Core | undefined;
  /**
   * Buffer for `values`, written from index 0 and allocated when omitted. It must
   * hold the values produced (for a batch call the input length always suffices, for
   * an `OpenAndFill` `historyLen - lookback`), and share no memory with another
   * buffer or with an input; a batch call may compute in place over a `Float64Array`
   * input of the same length.
   */
  outReal?: Float64Array<ArrayBuffer> | undefined;
}

/** @internal */
export function trimaOptionsOf(funcName: string, options: TrimaOptions | undefined): TrimaOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod startIdx endIdx core outReal');
    }
  }
  return options;
}

/** What {@link trima} returns, and {@link trimaOpenAndFill} with its stream. */
export interface TrimaResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /** Triangular moving average. `values[k]` is the value at input bar `begIdx + k`. */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link trima} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link TrimaOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function trimaLookback(options?: TrimaOptions): number {
  const o = trimaOptionsOf('TRIMA lookback', options);
  return trimaLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('TRIMA lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link trima}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link TrimaOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function trimaDisplayShift(outputIdx: number, options?: TrimaOptions): number {
  const o = trimaOptionsOf('TRIMA displayShift', options);
  return trimaDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('TRIMA displayShift', o.core));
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
    requireSeries('TRIMA', 'real', real);
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('TRIMA', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  startIdx = requireInt32('TRIMA', 'startIdx', startIdx);
  endIdx = requireInt32('TRIMA', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('TRIMA', 'timePeriod', optInTimePeriod);
  requireIndexRange('TRIMA', startIdx, endIdx);
  const guardLookback = trimaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('TRIMA', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('TRIMA', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('TRIMA', 'real', inReal, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('TRIMA', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealF64 = float64(inReal);
  if (outRealArg !== undefined && overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('TRIMA', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = trimaImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('TRIMA', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live TRIMA stream: one value per closed bar, bit-identical to {@link trima}
 * over the same series. Open it with {@link trimaOpen} or
 * {@link trimaOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/trima](https://ta-lib.org/functions/trima).
 */
export class TrimaStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  numerator: number = 0;
  /** @internal */
  numeratorSub: number = 0;
  /** @internal */
  numeratorAdd: number = 0;
  /** @internal */
  factor: number = 0;
  /** @internal */
  tempReal: number = 0;
  /** @internal */
  ringPos_middleIdx: number = 0;
  /** @internal */
  ringCap_middleIdx: number = 0;
  /** @internal */
  ring_middleIdx_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): TrimaStream {
    return new TrimaStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link trima} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.outRangeCount);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('TRIMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('TRIMA update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('TRIMA update', 'real');
    }
    trimaStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('TRIMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let cur_outReal = 0;
    if (((sp.optInTimePeriod % 2) | 0) === 1) {
      let numerator = sp.numerator;
      let numeratorAdd = sp.numeratorAdd;
      let numeratorSub = sp.numeratorSub;
      let tempReal = sp.tempReal;
      let pkSlot0 = -1;
      let pkVal0 = 0;
      if (sp.ringCap_middleIdx === 0) {
        pkSlot0 = 0;
        pkVal0 = inReal;
      }
      /* Step (1) */
      numerator -= numeratorSub;
      numeratorSub -= tempReal;
      tempReal = (sp.ringPos_middleIdx !== pkSlot0) ? sp.ring_middleIdx_inReal[sp.ringPos_middleIdx] : pkVal0;
      numeratorSub += tempReal;
      /* Step (2) */
      numerator += numeratorAdd;
      numeratorAdd -= tempReal;
      tempReal = inReal;
      numeratorAdd += tempReal;
      /* Step (3) */
      numerator += tempReal;
      /* Step (4) */
      cur_outReal = numerator * sp.factor;
    } else {
      let numerator = sp.numerator;
      let numeratorAdd = sp.numeratorAdd;
      let numeratorSub = sp.numeratorSub;
      let tempReal = sp.tempReal;
      /* Step (1) */
      numerator -= numeratorSub;
      numeratorSub -= tempReal;
      tempReal = sp.ring_middleIdx_inReal[sp.ringPos_middleIdx];
      numeratorSub += tempReal;
      /* Step (2) */
      numeratorAdd -= tempReal;
      numerator += numeratorAdd;
      tempReal = inReal;
      numeratorAdd += tempReal;
      /* Step (3) */
      numerator += tempReal;
      /* Step (4) */
      cur_outReal = numerator * sp.factor;
    }
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): TrimaStream {
    const c = new TrimaStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.numerator = this.numerator;
    c.numeratorSub = this.numeratorSub;
    c.numeratorAdd = this.numeratorAdd;
    c.factor = this.factor;
    c.tempReal = this.tempReal;
    c.ringPos_middleIdx = this.ringPos_middleIdx;
    c.ringCap_middleIdx = this.ringCap_middleIdx;
    c.ring_middleIdx_inReal = this.ring_middleIdx_inReal.slice();
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_inReal = this.ring_trailingIdx_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function trimaStepImpl(sp: TrimaStream, inReal: number): void {
  if (((sp.optInTimePeriod % 2) | 0) === 1) {
    let ringPosL_middleIdx = 0;
    let ringPosL_trailingIdx = 0;
    if (sp.ringCap_middleIdx === 0) {
      sp.ring_middleIdx_inReal[0] = inReal;
    }
    if (sp.ringCap_trailingIdx === 0) {
      sp.ring_trailingIdx_inReal[0] = inReal;
    }
    /* Step (1) */
    sp.numerator -= sp.numeratorSub;
    sp.numeratorSub -= sp.tempReal;
    sp.tempReal = sp.ring_middleIdx_inReal[sp.ringPos_middleIdx];
    sp.numeratorSub += sp.tempReal;
    /* Step (2) */
    sp.numerator += sp.numeratorAdd;
    sp.numeratorAdd -= sp.tempReal;
    sp.tempReal = inReal;
    sp.numeratorAdd += sp.tempReal;
    /* Step (3) */
    sp.numerator += sp.tempReal;
    /* Step (4) */
    sp.tempReal = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
    sp.cur_outReal = sp.numerator * sp.factor;
    ringPosL_middleIdx = sp.ringPos_middleIdx;
    sp.ring_middleIdx_inReal[ringPosL_middleIdx] = inReal;
    ringPosL_middleIdx = ringPosL_middleIdx + 1;
    ringPosL_middleIdx = ringPosL_middleIdx & (ringPosL_middleIdx - sp.ringCap_middleIdx >> 31);
    sp.ringPos_middleIdx = ringPosL_middleIdx;
    ringPosL_trailingIdx = sp.ringPos_trailingIdx;
    sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
    ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
    ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - sp.ringCap_trailingIdx >> 31);
    sp.ringPos_trailingIdx = ringPosL_trailingIdx;
  } else {
    let ringPosL_middleIdx = 0;
    let ringPosL_trailingIdx = 0;
    let ringCapL_middleIdx = 0;
    let ringCapL_trailingIdx = 0;
    /* Step (1) */
    sp.numerator -= sp.numeratorSub;
    sp.numeratorSub -= sp.tempReal;
    sp.tempReal = sp.ring_middleIdx_inReal[sp.ringPos_middleIdx];
    sp.numeratorSub += sp.tempReal;
    /* Step (2) */
    sp.numeratorAdd -= sp.tempReal;
    sp.numerator += sp.numeratorAdd;
    sp.tempReal = inReal;
    sp.numeratorAdd += sp.tempReal;
    /* Step (3) */
    sp.numerator += sp.tempReal;
    /* Step (4) */
    sp.tempReal = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
    sp.cur_outReal = sp.numerator * sp.factor;
    ringCapL_middleIdx = sp.ringCap_middleIdx;
    ringPosL_middleIdx = sp.ringPos_middleIdx;
    sp.ring_middleIdx_inReal[ringPosL_middleIdx] = inReal;
    ringPosL_middleIdx = ringPosL_middleIdx + 1;
    ringPosL_middleIdx = ringPosL_middleIdx & (ringPosL_middleIdx - ringCapL_middleIdx >> 31);
    sp.ringPos_middleIdx = ringPosL_middleIdx;
    ringCapL_trailingIdx = sp.ringCap_trailingIdx;
    ringPosL_trailingIdx = sp.ringPos_trailingIdx;
    sp.ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
    ringPosL_trailingIdx = ringPosL_trailingIdx + 1;
    ringPosL_trailingIdx = ringPosL_trailingIdx & (ringPosL_trailingIdx - ringCapL_trailingIdx >> 31);
    sp.ringPos_trailingIdx = ringPosL_trailingIdx;
  }
}

function trimaOpenImpl(
  sp: TrimaStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 30;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (((optInTimePeriod % 2) | 0) === 1) {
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
      return RetCode.INSUFFICIENT_HISTORY;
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
    outReal[((outIdx++ * outStride) | 0)] = numerator * factor;
    todayIdx += 1;
    /* Note: The value at the trailingIdx was saved
     *       in tempReal to account for the case where
     *       outReal and inReal are ptr on the same
     *       buffer.
     */
    /* Iterate for remaining output */
    while (todayIdx <= endIdx) {
      /* Step (1) */
      numerator -= numeratorSub;
      numeratorSub -= tempReal;
      tempReal = inReal[middleIdx++];
      numeratorSub += tempReal;
      /* Step (2) */
      numerator += numeratorAdd;
      numeratorAdd -= tempReal;
      tempReal = inReal[todayIdx++];
      numeratorAdd += tempReal;
      /* Step (3) */
      numerator += tempReal;
      /* Step (4) */
      tempReal = inReal[trailingIdx++];
      outReal[((outIdx++ * outStride) | 0)] = numerator * factor;
    }
    outNBElement.value = outIdx;
    outBegIdx.value = startIdx;
    const cap_middleIdx = todayIdx - middleIdx;
    if (cap_middleIdx < 0 || cap_middleIdx > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_middleIdx = cap_middleIdx > 0 ? cap_middleIdx : 1;
    const capRing_middleIdx_inReal = new Float64Array(allocN_middleIdx);
    capRing_middleIdx_inReal.set(inReal.subarray(historyLen - cap_middleIdx, historyLen), 0);
    const cap_trailingIdx = todayIdx - trailingIdx;
    if (cap_trailingIdx < 0 || cap_trailingIdx > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
    const capRing_trailingIdx_inReal = new Float64Array(allocN_trailingIdx);
    capRing_trailingIdx_inReal.set(inReal.subarray(historyLen - cap_trailingIdx, historyLen), 0);
    sp.optInTimePeriod = optInTimePeriod;
    sp.numerator = numerator;
    sp.numeratorSub = numeratorSub;
    sp.numeratorAdd = numeratorAdd;
    sp.factor = factor;
    sp.tempReal = tempReal;
    sp.ringPos_middleIdx = 0;
    sp.ringCap_middleIdx = cap_middleIdx;
    sp.ring_middleIdx_inReal = capRing_middleIdx_inReal;
    sp.ringPos_trailingIdx = 0;
    sp.ringCap_trailingIdx = cap_trailingIdx;
    sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  } else {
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
      return RetCode.INSUFFICIENT_HISTORY;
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
    /* Even logic.
     *
     * Very similar to the odd logic, except:
     *  - calculation of the factor is different.
     *  - the coverage of the numeratorSub and numeratorAdd is
     *    slightly different.
     *  - Adjustment of numeratorAdd is different. See Step (2).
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
    outReal[((outIdx++ * outStride) | 0)] = numerator * factor;
    todayIdx += 1;
    /* Note: The value at the trailingIdx was saved
     *       in tempReal to account for the case where
     *       outReal and inReal are ptr on the same
     *       buffer.
     */
    /* Iterate for remaining output */
    while (todayIdx <= endIdx) {
      /* Step (1) */
      numerator -= numeratorSub;
      numeratorSub -= tempReal;
      tempReal = inReal[middleIdx++];
      numeratorSub += tempReal;
      /* Step (2) */
      numeratorAdd -= tempReal;
      numerator += numeratorAdd;
      tempReal = inReal[todayIdx++];
      numeratorAdd += tempReal;
      /* Step (3) */
      numerator += tempReal;
      /* Step (4) */
      tempReal = inReal[trailingIdx++];
      outReal[((outIdx++ * outStride) | 0)] = numerator * factor;
    }
    outNBElement.value = outIdx;
    outBegIdx.value = startIdx;
    const cap_middleIdx = todayIdx - middleIdx;
    if (cap_middleIdx < 1 || cap_middleIdx > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_middleIdx = cap_middleIdx > 0 ? cap_middleIdx : 1;
    const capRing_middleIdx_inReal = new Float64Array(allocN_middleIdx);
    capRing_middleIdx_inReal.set(inReal.subarray(historyLen - cap_middleIdx, historyLen), 0);
    const cap_trailingIdx = todayIdx - trailingIdx;
    if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen) {
      return RetCode.INTERNAL_ERROR;
    }
    const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
    const capRing_trailingIdx_inReal = new Float64Array(allocN_trailingIdx);
    capRing_trailingIdx_inReal.set(inReal.subarray(historyLen - cap_trailingIdx, historyLen), 0);
    sp.optInTimePeriod = optInTimePeriod;
    sp.numerator = numerator;
    sp.numeratorSub = numeratorSub;
    sp.numeratorAdd = numeratorAdd;
    sp.factor = factor;
    sp.tempReal = tempReal;
    sp.ringPos_middleIdx = 0;
    sp.ringCap_middleIdx = cap_middleIdx;
    sp.ring_middleIdx_inReal = capRing_middleIdx_inReal;
    sp.ringPos_trailingIdx = 0;
    sp.ringCap_trailingIdx = cap_trailingIdx;
    sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
}

/** @internal */
export function trimaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): TrimaStream {
  const sp = TrimaStream.of(core);
  const retCode = trimaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('TRIMA openAndFill', inReal.length, startIdx, trimaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && trimaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('TRIMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('TRIMA openAndFill', retCode);
}

/** @internal */
export function trimaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): TrimaStream {
  const sp = TrimaStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = trimaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('TRIMA open', inReal.length, startIdx, trimaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && trimaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('TRIMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('TRIMA open', retCode);
}

/** @internal */
export function trimaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): TrimaStream {
  optInTimePeriod = requireInt32('TRIMA open', 'timePeriod', optInTimePeriod);
  requireArgument('TRIMA open', 'real', inReal);
  requireHistory('TRIMA open', 'real', inReal.length);
  return trimaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function trimaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): TrimaStream {
  optInTimePeriod = requireInt32('TRIMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('TRIMA openAndFill', 'real', inReal);
  requireHistory('TRIMA openAndFill', 'real', inReal.length);
  const guardLookback = trimaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('TRIMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('TRIMA openAndFill', inReal.length, guardLookback);
  requireOutput('TRIMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('TRIMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('TRIMA openAndFill', 'outReal', 'real');
  }
  return trimaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live TRIMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link trima} there.
 *
 * @param real - Warm-up history. Source price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link TrimaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `trimaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { trimaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = trimaOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function trimaOpen(real: ArrayLike<number>, options?: TrimaOptions): TrimaStream {
  const o = trimaOptionsOf('TRIMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('TRIMA open', o.core);
  return trimaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link trimaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link trima}.
 *
 * @param real - Warm-up history. Source price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link TrimaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link trima} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `trimaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { trimaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = trimaOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function trimaOpenAndFill(real: ArrayLike<number>, options?: TrimaOptions): TrimaResult & { stream: TrimaStream } {
  const o = trimaOptionsOf('TRIMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('TRIMA openAndFill', o.core);
  const capacity = fillCapacity(trimaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = trimaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function trimaStepTape(sp: TrimaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  if (((sp.optInTimePeriod % 2) | 0) === 1) {
    /* Step (1) */
    sp.numerator -= sp.numeratorSub;
    sp.numeratorSub -= sp.tempReal;
    sp.tempReal = tape[(tapeBase - sp.ringCap_middleIdx) & tapeMask];
    sp.numeratorSub += sp.tempReal;
    /* Step (2) */
    sp.numerator += sp.numeratorAdd;
    sp.numeratorAdd -= sp.tempReal;
    sp.tempReal = inReal;
    sp.numeratorAdd += sp.tempReal;
    /* Step (3) */
    sp.numerator += sp.tempReal;
    /* Step (4) */
    sp.tempReal = tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask];
    sp.cur_outReal = sp.numerator * sp.factor;
  } else {
    /* Step (1) */
    sp.numerator -= sp.numeratorSub;
    sp.numeratorSub -= sp.tempReal;
    sp.tempReal = tape[(tapeBase - sp.ringCap_middleIdx) & tapeMask];
    sp.numeratorSub += sp.tempReal;
    /* Step (2) */
    sp.numeratorAdd -= sp.tempReal;
    sp.numerator += sp.numeratorAdd;
    sp.tempReal = inReal;
    sp.numeratorAdd += sp.tempReal;
    /* Step (3) */
    sp.numerator += sp.tempReal;
    /* Step (4) */
    sp.tempReal = tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask];
    sp.cur_outReal = sp.numerator * sp.factor;
  }
  sp.outRangeCount++;
  return sp.cur_outReal;
}

/** @internal */
export function trimaPeekTape(sp: TrimaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let cur_outReal = 0;
  if (((sp.optInTimePeriod % 2) | 0) === 1) {
    let numerator = sp.numerator;
    let numeratorAdd = sp.numeratorAdd;
    let numeratorSub = sp.numeratorSub;
    let tempReal = sp.tempReal;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    pkSlot0 = tapeBase & tapeMask;
    pkVal0 = inReal;
    /* Step (1) */
    numerator -= numeratorSub;
    numeratorSub -= tempReal;
    tempReal = (((tapeBase - sp.ringCap_middleIdx) & tapeMask) !== pkSlot0) ? tape[(tapeBase - sp.ringCap_middleIdx) & tapeMask] : pkVal0;
    numeratorSub += tempReal;
    /* Step (2) */
    numerator += numeratorAdd;
    numeratorAdd -= tempReal;
    tempReal = inReal;
    numeratorAdd += tempReal;
    /* Step (3) */
    numerator += tempReal;
    /* Step (4) */
    cur_outReal = numerator * sp.factor;
  } else {
    let numerator = sp.numerator;
    let numeratorAdd = sp.numeratorAdd;
    let numeratorSub = sp.numeratorSub;
    let tempReal = sp.tempReal;
    /* Step (1) */
    numerator -= numeratorSub;
    numeratorSub -= tempReal;
    tempReal = tape[(tapeBase - sp.ringCap_middleIdx) & tapeMask];
    numeratorSub += tempReal;
    /* Step (2) */
    numeratorAdd -= tempReal;
    numerator += numeratorAdd;
    tempReal = inReal;
    numeratorAdd += tempReal;
    /* Step (3) */
    numerator += tempReal;
    /* Step (4) */
    cur_outReal = numerator * sp.factor;
  }
  return cur_outReal;
}

/** @internal */
export function trimaTapeDetach(sp: TrimaStream): number {
  let reach = 0;
  sp.ring_middleIdx_inReal = new Float64Array(0);
  if (sp.ringCap_middleIdx > reach) {
    reach = sp.ringCap_middleIdx;
  }
  sp.ring_trailingIdx_inReal = new Float64Array(0);
  if (sp.ringCap_trailingIdx > reach) {
    reach = sp.ringCap_trailingIdx;
  }
  return reach;
}
