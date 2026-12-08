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
 *  JK       John Kingola
 *  MF       Mario Fortier
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  120526 JK     Initial Version (#666).
 *  120626 MF,CC  Speed optimization: batch in amortized constant time
 *                per bar, one division per peak run (#666).
 */

import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireHistory, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';

/* Using maxdd_ALT1 for TA_ALT={BATCH,ALL_LANGUAGES} */

/** @internal */
export function maxddLookbackPositional(optInTimePeriod: number, _core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return -1;
  }
  return optInTimePeriod - 1;
}

/** @internal */
export function maxddDisplayShiftPositional(optInTimePeriod: number, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (maxddLookbackPositional(optInTimePeriod, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

let maxdd_win_slot: Float64Array | null = null;
let maxdd_sufDrawdown_slot: Float64Array | null = null;
let maxdd_sufPeak_slot: Float64Array | null = null;
let maxdd_recPeak_slot: Float64Array | null = null;
let maxdd_recLow_slot: Float64Array | null = null;
let maxdd_recDrawdown_slot: Float64Array | null = null;

/** @internal */
export function maxddImpl(
  _core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let win!: Float64Array;
  let sufDrawdown!: Float64Array;
  let sufPeak!: Float64Array;
  let recPeak!: Float64Array;
  let recLow!: Float64Array;
  let recDrawdown!: Float64Array;
  let lookback = 0;
  let today = 0;
  let outIdx = 0;
  let i = 0;
  let k = 0;
  let blockStart = 0;
  let haveFront = 0;
  let frontLeft = 0;
  let nRec = 0;
  let nLow = 0;
  let sp = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  outBegIdx.value = startIdx;
  outIdx = 0;
  today = startIdx;
  /* Below this period the rescan of the base is faster. */
  if (optInTimePeriod < 10) {
    while (today <= endIdx) {
      let peak = 0;
      let value = 0;
      let drawdown = 0;
      let maxDrawdown = 0;
      peak = 0.0;
      maxDrawdown = 0.0;
      for (i = optInTimePeriod; i-- !== 0; ) {
        value = inReal[today - i];
        if (i === optInTimePeriod - 1 || value > peak) {
          peak = value;
        } else if (peak !== 0.0) {
          drawdown = (peak - value) / peak;
          if (drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        }
      }
      outReal[outIdx++] = 100.0 * maxDrawdown;
      today += 1;
    }
    outNBElement.value = outIdx;
    return RetCode.SUCCESS;
  }
  /* A window is a suffix of the previous block of optInTimePeriod bars and
   * a prefix of the current one. Every term combined below is a drawdown
   * the rescan computes from the same two doubles, so the bits match. Every
   * input read precedes the writes that could reach it and the previous
   * block is read from a copy, so outReal may alias inReal.
   */
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 30) {
    win = maxdd_win_slot ?? new Float64Array(30);
    maxdd_win_slot = null;
  } else {
    win = new Float64Array(optInTimePeriod);
  }
  if (win.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 30) {
    sufDrawdown = maxdd_sufDrawdown_slot ?? new Float64Array(30);
    maxdd_sufDrawdown_slot = null;
  } else {
    sufDrawdown = new Float64Array(optInTimePeriod);
  }
  if (sufDrawdown.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 30) {
    sufPeak = maxdd_sufPeak_slot ?? new Float64Array(30);
    maxdd_sufPeak_slot = null;
  } else {
    sufPeak = new Float64Array(optInTimePeriod);
  }
  if (sufPeak.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 30) {
    recPeak = maxdd_recPeak_slot ?? new Float64Array(30);
    maxdd_recPeak_slot = null;
  } else {
    recPeak = new Float64Array(optInTimePeriod);
  }
  if (recPeak.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 30) {
    recLow = maxdd_recLow_slot ?? new Float64Array(30);
    maxdd_recLow_slot = null;
  } else {
    recLow = new Float64Array(optInTimePeriod);
  }
  if (recLow.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  if (optInTimePeriod <= 30) {
    recDrawdown = maxdd_recDrawdown_slot ?? new Float64Array(30);
    maxdd_recDrawdown_slot = null;
  } else {
    recDrawdown = new Float64Array(optInTimePeriod);
  }
  if (recDrawdown.length < optInTimePeriod) {
    return RetCode.INTERNAL_ERROR;
  }
  blockStart = startIdx - lookback;
  haveFront = 0;
  while (blockStart <= endIdx) {
    let peak = 0;
    let trough = 0;
    let value = 0;
    let drawdown = 0;
    let maxDrawdown = 0;
    let frontPeak = 0;
    let lowBefore = 0;
    let backLow = 0;
    let allDrawdown = 0;
    let newDrawdown = 0;
    frontPeak = 0.0;
    if (haveFront !== 0) {
      /* The peaks seen from bar i on, each with its run's lowest value
       * and the largest drawdown of it and every later peak.
       */
      sp = 0;
      peak = win[lookback];
      for (i = lookback; i >= 0; i -= 1) {
        value = win[i];
        trough = value;
        while (sp > 0 && recPeak[sp - 1] <= value) {
          if (recLow[sp - 1] < trough) {
            trough = recLow[sp - 1];
          }
          sp -= 1;
        }
        drawdown = 0.0;
        if (value > 0.0) {
          drawdown = (value - trough) / value;
        }
        if (sp > 0 && recDrawdown[sp - 1] > drawdown) {
          drawdown = recDrawdown[sp - 1];
        }
        recPeak[sp] = value;
        recLow[sp] = trough;
        recDrawdown[sp] = drawdown;
        sp += 1;
        sufDrawdown[i] = drawdown;
        if (value > peak) {
          peak = value;
        }
        sufPeak[i] = peak;
      }
    }
    /* frontPeak only falls as the window moves and the back's peaks only
     * rise, so nLow, the count of back peaks <= frontPeak, moves one way.
     */
    nRec = 0;
    nLow = 0;
    trough = 0.0;
    backLow = 0.0;
    allDrawdown = 0.0;
    newDrawdown = 0.0;
    k = 0;
    while (k < optInTimePeriod && blockStart + k <= endIdx) {
      value = inReal[blockStart + k];
      win[k] = value;
      frontLeft = 0;
      if (haveFront !== 0 && k !== lookback) {
        frontLeft = 1;
        frontPeak = sufPeak[k + 1];
        while (nLow > 0 && recPeak[nLow - 1] > frontPeak) {
          nLow -= 1;
          if (nLow < nRec - 1 && recDrawdown[nLow] > newDrawdown) {
            newDrawdown = recDrawdown[nLow];
          }
        }
      }
      if (nRec === 0 || value > recPeak[nRec - 1]) {
        if (nRec > 0) {
          peak = recPeak[nRec - 1];
          drawdown = 0.0;
          if (peak > 0.0) {
            drawdown = (peak - trough) / peak;
          }
          recDrawdown[nRec - 1] = drawdown;
          if (drawdown > allDrawdown) {
            allDrawdown = drawdown;
          }
          if (nRec - 1 >= nLow && drawdown > newDrawdown) {
            newDrawdown = drawdown;
          }
        }
        recPeak[nRec] = value;
        recLow[nRec] = backLow;
        nRec += 1;
        trough = value;
        nLow += +(frontLeft !== 0 && value <= frontPeak);
      } else if (value < trough) {
        trough = value;
      }
      if (k === 0 || value < backLow) {
        backLow = value;
      }
      if (blockStart + k >= startIdx) {
        peak = recPeak[nRec - 1];
        drawdown = 0.0;
        if (peak > 0.0) {
          drawdown = (peak - trough) / peak;
        }
        if (frontLeft === 0) {
          maxDrawdown = allDrawdown;
          if (drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        } else {
          maxDrawdown = sufDrawdown[k + 1];
          if (nLow > 0 && frontPeak > 0.0) {
            lowBefore = backLow;
            if (nLow < nRec) {
              lowBefore = recLow[nLow];
            }
            value = (frontPeak - lowBefore) / frontPeak;
            if (value > maxDrawdown) {
              maxDrawdown = value;
            }
          }
          if (newDrawdown > maxDrawdown) {
            maxDrawdown = newDrawdown;
          }
          if (nLow < nRec && drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        }
        outReal[outIdx++] = 100.0 * maxDrawdown;
      }
      k += 1;
    }
    haveFront = 1;
    blockStart = blockStart + optInTimePeriod;
  }
  if (win.length === 30) {
    maxdd_win_slot = win;
  }
  if (sufDrawdown.length === 30) {
    maxdd_sufDrawdown_slot = sufDrawdown;
  }
  if (sufPeak.length === 30) {
    maxdd_sufPeak_slot = sufPeak;
  }
  if (recPeak.length === 30) {
    maxdd_recPeak_slot = recPeak;
  }
  if (recLow.length === 30) {
    maxdd_recLow_slot = recLow;
  }
  if (recDrawdown.length === 30) {
    maxdd_recDrawdown_slot = recDrawdown;
  }
  outNBElement.value = outIdx;
  return RetCode.SUCCESS;
}

const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 10000, 'in 2..10000']] as const;

/** @internal */
export function maxddPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('MAXDD', 'startIdx', startIdx);
  endIdx = requireInt32('MAXDD', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('MAXDD', 'timePeriod', optInTimePeriod);
  requireIndexRange('MAXDD', startIdx, endIdx);
  const guardLookback = maxddLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAXDD', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('MAXDD', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('MAXDD', 'real', inReal, guardInLen);
  requireOutput('MAXDD', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('MAXDD', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = maxddImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MAXDD', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link maxdd}, {@link maxddLookback}, {@link maxddDisplayShift},
 * {@link maxddOpen} and {@link maxddOpenAndFill}. Every key is optional: an
 * omitted or `undefined` key takes its default, and a call ignores the keys it has
 * no use for. A key that is not one of these is `TA_BAD_PARAM`.
 */
export interface MaxddOptions {
  /**
   * Bars in each window (default 14; range 2 to 10000; `Core.INTEGER_DEFAULT`
   * selects the default).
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
export function maxddOptionsOf(funcName: string, options: MaxddOptions | undefined): MaxddOptions {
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

/** What {@link maxdd} returns, and {@link maxddOpenAndFill} with its stream. */
export interface MaxddResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Largest percent drawdown from the window's running peak. `values[k]` is the
   * value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link maxdd} consumes before its first value: the
 * index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaxddOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function maxddLookback(options?: MaxddOptions): number {
  const o = maxddOptionsOf('MAXDD lookback', options);
  return maxddLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), coreOf('MAXDD lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link maxdd}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaxddOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function maxddDisplayShift(outputIdx: number, options?: MaxddOptions): number {
  const o = maxddOptionsOf('MAXDD displayShift', options);
  return maxddDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), outputIdx, coreOf('MAXDD displayShift', o.core));
}

/**
 * The largest percent decline from a running peak to a later value within each
 * N-bar window. It reads the worst loss an investor holding through the window
 * would have sat on: 0 while every bar is a new high, and larger as the deepest
 * fall grows; recoveries after the trough do not reduce it. A standard risk
 * statistic of fund and strategy reporting, and the denominator of the Calmar
 * ratio.
 *
 * Formula and more info at
 * [ta-lib.org/functions/maxdd](https://ta-lib.org/functions/maxdd).
 *
 * **Notes**
 * - **The input is assumed positive.** The highest earlier value in the window is
 *   the divisor. Where it is exactly 0 the bar counts as no drawdown. A series
 *   that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here: a peak near zero is a small divisor and the output can
 *   be very large; no error is returned.
 * - The peak starts over at the first bar of each window, so the first value needs
 *   N bars and a fall from a high before the window does not count.
 * - A period equal to the series length gives, at the last bar, the whole-sample
 *   maximum drawdown other libraries report.
 * - The result is a percent, from 0 to 100 on positive input: 25 is a fall of a
 *   quarter from the peak.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link maxddLookback} is a success with empty outputs.
 *
 * @param real - Input price or equity series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link MaxddOptions}.
 * @returns `begIdx` and the values; see {@link MaxddResult}. Each output is a view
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
 * import { maxdd } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = maxdd(series, { timePeriod: 14 });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ulcer`](https://ta-lib.org/functions/ulcer)
 * @see [`max`](https://ta-lib.org/functions/max)
 * @see [`stddev`](https://ta-lib.org/functions/stddev)
 */
export function maxdd(real: ArrayLike<number>, options?: MaxddOptions): MaxddResult {
  const o = maxddOptionsOf('MAXDD', options);
  if (o.endIdx === undefined) {
    requireSeries('MAXDD', 'real', real);
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MAXDD', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  startIdx = requireInt32('MAXDD', 'startIdx', startIdx);
  endIdx = requireInt32('MAXDD', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('MAXDD', 'timePeriod', optInTimePeriod);
  requireIndexRange('MAXDD', startIdx, endIdx);
  const guardLookback = maxddLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAXDD', PARAM_RANGES, optInTimePeriod);
  }
  const guardStart = clampedStart('MAXDD', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('MAXDD', 'real', inReal, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('MAXDD', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealF64 = float64(inReal);
  if (outRealArg !== undefined && overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('MAXDD', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = maxddImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('MAXDD', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live MAXDD stream: one value per closed bar, bit-identical to {@link maxdd}
 * over the same series. Open it with {@link maxddOpen} or
 * {@link maxddOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/maxdd](https://ta-lib.org/functions/maxdd).
 */
export class MaxddStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inReal: Float64Array = new Float64Array(1);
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
  static of(core: Core): MaxddStream {
    return new MaxddStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link maxdd} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MAXDD advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input price or equity series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('MAXDD update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MAXDD update', 'real');
    }
    maxddStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input price or equity series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MAXDD peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let peak = 0;
    let trough = 0;
    let value = 0;
    let drawdown = 0;
    let maxDrawdown = 0;
    let i = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkIdx0 = 0;
    pkSlot0 = sp.winPos_i;
    pkVal0 = inReal;
    peak = 0.0;
    trough = 0.0;
    maxDrawdown = 0.0;
    for (i = sp.optInTimePeriod; i-- !== 0; ) {
      pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
      value = (pkIdx0 !== pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
      if (i === sp.optInTimePeriod - 1 || value > peak) {
        if (peak > 0.0) {
          drawdown = (peak - trough) / peak;
          if (drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        }
        peak = value;
        trough = value;
      } else if (value < trough) {
        trough = value;
      }
    }
    if (peak > 0.0) {
      drawdown = (peak - trough) / peak;
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
      }
    }
    cur_outReal = 100.0 * maxDrawdown;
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
  clone(): MaxddStream {
    const c = new MaxddStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inReal = this.win_i_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function maxddStepImpl(sp: MaxddStream, inReal: number): void {
  let peak = 0;
  let trough = 0;
  let value = 0;
  let drawdown = 0;
  let maxDrawdown = 0;
  let i = 0;
  sp.win_i_inReal[sp.winPos_i] = inReal;
  peak = 0.0;
  trough = 0.0;
  maxDrawdown = 0.0;
  for (i = sp.optInTimePeriod; i-- !== 0; ) {
    value = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
    if (i === sp.optInTimePeriod - 1 || value > peak) {
      if (peak > 0.0) {
        drawdown = (peak - trough) / peak;
        if (drawdown > maxDrawdown) {
          maxDrawdown = drawdown;
        }
      }
      peak = value;
      trough = value;
    } else if (value < trough) {
      trough = value;
    }
  }
  if (peak > 0.0) {
    drawdown = (peak - trough) / peak;
    if (drawdown > maxDrawdown) {
      maxDrawdown = drawdown;
    }
  }
  sp.cur_outReal = 100.0 * maxDrawdown;
  sp.winPos_i = sp.winPos_i + 1;
  if (sp.winPos_i >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function maxddOpenImpl(
  sp: MaxddStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let lookback = 0;
  let today = 0;
  let outIdx = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = startIdx;
  outIdx = 0;
  today = startIdx;
  /* Each window is scanned afresh, oldest bar first, so a value does not
   * depend on startIdx. For a fixed positive peak the rounded drawdown
   * only grows as the value falls, so the lowest value of each peak's run
   * gives the run's largest drawdown, bit for bit. A peak <= 0 gives no
   * drawdown above the 0 every window starts from.
   */
  while (today <= endIdx) {
    let peak = 0;
    let trough = 0;
    let value = 0;
    let drawdown = 0;
    let maxDrawdown = 0;
    let i = 0;
    peak = 0.0;
    trough = 0.0;
    maxDrawdown = 0.0;
    for (i = optInTimePeriod; i-- !== 0; ) {
      value = inReal[today - i];
      if (i === optInTimePeriod - 1 || value > peak) {
        if (peak > 0.0) {
          drawdown = (peak - trough) / peak;
          if (drawdown > maxDrawdown) {
            maxDrawdown = drawdown;
          }
        }
        peak = value;
        trough = value;
      } else if (value < trough) {
        trough = value;
      }
    }
    if (peak > 0.0) {
      drawdown = (peak - trough) / peak;
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
      }
    }
    outReal[((outIdx++ * outStride) | 0)] = 100.0 * maxDrawdown;
    today += 1;
  }
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inReal = inReal.slice(historyLen - cap_i, historyLen);
  sp.optInTimePeriod = optInTimePeriod;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inReal = capWin_i_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function maxddOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): MaxddStream {
  const sp = MaxddStream.of(core);
  const retCode = maxddOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAXDD openAndFill', inReal.length, startIdx, maxddLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && maxddLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MAXDD openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MAXDD openAndFill', retCode);
}

/** @internal */
export function maxddOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): MaxddStream {
  const sp = MaxddStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = maxddOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAXDD open', inReal.length, startIdx, maxddLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && maxddLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MAXDD open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MAXDD open', retCode);
}

/** @internal */
export function maxddOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): MaxddStream {
  optInTimePeriod = requireInt32('MAXDD open', 'timePeriod', optInTimePeriod);
  requireArgument('MAXDD open', 'real', inReal);
  requireHistory('MAXDD open', 'real', inReal.length);
  return maxddOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function maxddOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): MaxddStream {
  optInTimePeriod = requireInt32('MAXDD openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('MAXDD openAndFill', 'real', inReal);
  requireHistory('MAXDD openAndFill', 'real', inReal.length);
  const guardLookback = maxddLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAXDD openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('MAXDD openAndFill', inReal.length, guardLookback);
  requireOutput('MAXDD openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MAXDD openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('MAXDD openAndFill', 'outReal', 'real');
  }
  return maxddOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live MAXDD stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link maxdd} there.
 *
 * @param real - Warm-up history. Input price or equity series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaxddOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maxddLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { maxddOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = maxddOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function maxddOpen(real: ArrayLike<number>, options?: MaxddOptions): MaxddStream {
  const o = maxddOptionsOf('MAXDD open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MAXDD open', o.core);
  return maxddOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link maxddOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link maxdd}.
 *
 * @param real - Warm-up history. Input price or equity series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MaxddOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link maxdd} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maxddLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { maxddOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = maxddOpenAndFill(series, { timePeriod: 14 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function maxddOpenAndFill(real: ArrayLike<number>, options?: MaxddOptions): MaxddResult & { stream: MaxddStream } {
  const o = maxddOptionsOf('MAXDD openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MAXDD openAndFill', o.core);
  const capacity = fillCapacity(maxddLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = maxddOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
