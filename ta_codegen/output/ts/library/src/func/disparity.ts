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
 *  BK       Bharat Kaurav
 *  CC       Claude Code (AI assistant)
 *
 * Change history:
 *
 *  MMDDYY BY     Description
 *  -------------------------------------------------------------------
 *  121126 BK,CC  First version (issue #698).
 */

import { MAType, MATypes } from '../enums.ts';
import { NO_OPTIONS, clampedStart, coreOf, failure, fillCapacity, float64, insufficientHistory, isPlainOptions, nonFiniteBar, notPlainOptions, openFillCount, orDefault, overlaps, overlapsPartly, rejectedParams, requireArgument, requireHistory, requireIndexRange, requireInt32, requireLength, requireOutput, requireSeries, sharedMemory, streamFailure, unknownOption } from '../runtime/checks.ts';
import { Core } from '../runtime/core.ts';
import { RetCode } from '../runtime/errors.ts';
import { MInteger } from '../runtime/mInteger.ts';
import { OutRange } from '../runtime/outRange.ts';
import { keepScratch, scratchF64 } from '../runtime/scratch.ts';
import { MaStream, maLookbackPositional, maOpenAndFillInternal, maPositional } from './ma.ts';

/** @internal */
export function disparityLookbackPositional(optInTimePeriod: number, optInMAType: MAType | typeof Core.INTEGER_DEFAULT, core: Core = Core.DEFAULT): number {
  if ((optInTimePeriod | 0) !== optInTimePeriod) {
    return -1;
  }
  if ((optInMAType | 0) !== optInMAType) {
    return -1;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return -1;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return -1;
  }
  return maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core);
}

/** @internal */
export function disparityDisplayShiftPositional(optInTimePeriod: number, optInMAType: MAType | typeof Core.INTEGER_DEFAULT, outputIdx: number, core: Core = Core.DEFAULT): number {
  if (disparityLookbackPositional(optInTimePeriod, optInMAType, core) < 0) {
    return -2147483648;
  }
  if ((outputIdx | 0) !== outputIdx || outputIdx < 0 || outputIdx >= 1) {
    return -2147483648;
  }
  return 0;
}

let disparity_tempBuffer_slot: Float64Array | null = null;

/** @internal */
export function disparityImpl(
  core: Core,
  startIdx: number,
  endIdx: number,
  inReal: Float64Array,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RetCode {
  let tempBuffer!: Float64Array;
  let x = 0;
  let average = 0;
  let lookback = 0;
  let windowed = 0;
  let zeroRun = 0;
  let i = 0;
  if (startIdx < 0 || startIdx > Core.INDEX_MAX) {
    return RetCode.OUT_OF_RANGE_START_INDEX;
  }
  if (endIdx < 0 || endIdx > Core.INDEX_MAX || endIdx < startIdx) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.SUCCESS;
  }
  /* The average goes to scratch so outReal may alias inReal. */
  tempBuffer = scratchF64(disparity_tempBuffer_slot, endIdx - startIdx + 1);
  disparity_tempBuffer_slot = null;
  const _xr0 = maPositional(startIdx, endIdx, inReal, optInTimePeriod, (optInMAType as MAType), tempBuffer, core);
  outBegIdx.value = _xr0.begIdx;
  outNBElement.value = _xr0.count;
  lookback = maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core);
  /* The windowed types leave a rounding residue, not 0, over a window of
   * zero bars; zeroRun answers those bars with 0 as the spec does.
   */
  windowed = +(optInMAType === MAType.SMA || optInMAType === MAType.WMA || optInMAType === MAType.TRIMA || optInMAType === MAType.HMA);
  zeroRun = 0;
  for (i = outBegIdx.value - lookback; i < outBegIdx.value; i += 1) {
    zeroRun = (Math.abs(inReal[i]) <= 0.0) ? zeroRun + 1 : 0;
  }
  for (i = 0; i < outNBElement.value; i += 1) {
    x = inReal[outBegIdx.value + i];
    average = tempBuffer[i];
    zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
    if (windowed !== 0 && zeroRun > lookback) {
      zeroRun = lookback;
      outReal[i] = 0.0;
    } else if (average !== 0.0) {
      outReal[i] = (x - average) / average * 100.0;
    } else {
      outReal[i] = 0.0;
    }
  }
  disparity_tempBuffer_slot = keepScratch(disparity_tempBuffer_slot, tempBuffer);
  return RetCode.SUCCESS;
}

const PARAM_RANGES = [['timePeriod', Core.INTEGER_DEFAULT, 2, 10000, 'in 2..10000'], ['maType', Core.INTEGER_DEFAULT, MATypes.Min, MATypes.Max, 'a MAType']] as const;

/** @internal */
export function disparityPositional(
  startIdx: number,
  endIdx: number,
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): OutRange {
  startIdx = requireInt32('DISPARITY', 'startIdx', startIdx);
  endIdx = requireInt32('DISPARITY', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('DISPARITY', 'timePeriod', optInTimePeriod);
  optInMAType = requireInt32('DISPARITY', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireIndexRange('DISPARITY', startIdx, endIdx);
  const guardLookback = disparityLookbackPositional(optInTimePeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('DISPARITY', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  const guardStart = clampedStart('DISPARITY', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('DISPARITY', 'real', inReal, guardInLen);
  requireOutput('DISPARITY', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('DISPARITY', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = disparityImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DISPARITY', retCode);
  }
  return new OutRange(outBegIdx.value, outNBElement.value);
}

/**
 * Options of {@link disparity}, {@link disparityLookback},
 * {@link disparityDisplayShift}, {@link disparityOpen} and
 * {@link disparityOpenAndFill}. Every key is optional: an omitted or `undefined`
 * key takes its default, and a call ignores the keys it has no use for. A key that
 * is not one of these is `TA_BAD_PARAM`.
 */
export interface DisparityOptions {
  /**
   * Period of the moving average (default 20; range 2 to 10000;
   * `Core.INTEGER_DEFAULT` selects the default).
   */
  timePeriod?: number | undefined;
  /**
   * Moving-average type (default `MAType.SMA`; values: 0=SMA, 1=EMA, 2=WMA, 3=DEMA,
   * 4=TEMA, 5=TRIMA, 6=KAMA, 7=MAMA, 8=T3, 9=HMA, 10=DISABLED, 11=DEFAULT, 12=ZLEMA,
   * 13=RMA, 14=VIDYA, 15=ALMA, 16=SSF; `Core.INTEGER_DEFAULT` or `MAType.DEFAULT`
   * selects the default).
   */
  maType?: MAType | typeof Core.INTEGER_DEFAULT | undefined;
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
export function disparityOptionsOf(funcName: string, options: DisparityOptions | undefined): DisparityOptions {
  if (options === undefined) {
    return NO_OPTIONS;
  }
  if (!isPlainOptions(options)) {
    throw notPlainOptions(funcName, options);
  }
  for (const k in options) {
    if (k !== 'timePeriod' && k !== 'maType' && k !== 'startIdx' && k !== 'endIdx' && k !== 'core' && k !== 'outReal') {
      unknownOption(funcName, options, k, 'timePeriod maType startIdx endIdx core outReal');
    }
  }
  return options;
}

/**
 * What {@link disparity} returns, and {@link disparityOpenAndFill} with its
 * stream.
 */
export interface DisparityResult {
  /** Input bar of the first value; 0 when there is none. */
  begIdx: number;
  /**
   * Distance of the input from its moving average, in percent of the average.
   * `values[k]` is the value at input bar `begIdx + k`.
   */
  values: Float64Array<ArrayBuffer>;
}

/**
 * Number of leading input bars {@link disparity} consumes before its first value:
 * the index of the first bar with a value when the whole series is requested.
 *
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DisparityOptions}.
 * @returns The lookback, or `Core.LOOKBACK_INVALID` (-1) if a parameter is out of
 *   range.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function disparityLookback(options?: DisparityOptions): number {
  const o = disparityOptionsOf('DISPARITY lookback', options);
  return disparityLookbackPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.maType, Core.INTEGER_DEFAULT), coreOf('DISPARITY lookback', o.core));
}

/**
 * How many bars ahead (positive) or behind (negative) of the bar that computed it
 * a chart draws one output of {@link disparity}.
 *
 * Every output of this function is drawn at its own bar, so the answer is 0.
 *
 * @param outputIdx - Position of the output among the result's outputs, from 0.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DisparityOptions}.
 * @returns The display shift, or `Core.DISPLAY_SHIFT_INVALID` (-2147483648) if a
 *   parameter is out of range or the index names no output.
 * @throws `TALibError` with code `TA_BAD_PARAM` for options that are not a plain
 *   object, an option key the function does not have or a `core` that is not a
 *   `Core`.
 */
export function disparityDisplayShift(outputIdx: number, options?: DisparityOptions): number {
  const o = disparityOptionsOf('DISPARITY displayShift', options);
  return disparityDisplayShiftPositional(orDefault(o.timePeriod, Core.INTEGER_DEFAULT), orDefault(o.maType, Core.INTEGER_DEFAULT), outputIdx, coreOf('DISPARITY displayShift', o.core));
}

/**
 * Disparity Index: how far the input stands from its moving average, in percent of
 * that average. 0 on the average, +12 when the input is 12% above it and -25 when
 * it is 25% below. A large reading marks a price stretched from its recent mean; a
 * cross of 0 is a cross of the average.
 *
 * Formula and more info at
 * [ta-lib.org/functions/disparity](https://ta-lib.org/functions/disparity).
 *
 * **Notes**
 * - **The input is assumed positive.** The moving average is the divisor. Near
 *   zero the divisor is small and the output very large; no error is returned. A
 *   series that reaches or crosses zero, such as an oscillator or a spread, has no
 *   meaningful result here.
 * - A window of bars that are all exactly zero gives 0.
 * - An average that overshoots the input (DEMA, TEMA, T3, HMA, ZLEMA) can turn
 *   negative after a sharp drop in a positive series, which flips the sign of the
 *   output.
 * - `MAType.MAMA` ignores the period.
 *
 * `values[k]` is the value at input bar `begIdx + k`; every output is exactly as
 * long as the number of values written, and nothing is padded. A range that ends
 * before {@link disparityLookback} is a success with empty outputs.
 *
 * @param real - Input data series.
 * @param options - Parameters, the range `startIdx` to `endIdx` (inclusive),
 *   `core` and output buffers, each optional; see {@link DisparityOptions}.
 * @returns `begIdx` and the values; see {@link DisparityResult}. Each output is a
 *   view of its buffer, the caller's or a new one.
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
 * import { MAType, disparity } from 'ta-lib';
 *
 * const series = new Float64Array(252); // your data, oldest first
 *
 * const { begIdx, values } = disparity(series, {
 *   timePeriod: 20,
 *   maType: MAType.SMA,
 * });
 * console.log(values.length + ' values from bar ' + begIdx + ': [' + values[0]?.toFixed(4) + ', ..., ' + values[values.length - 1]?.toFixed(4) + ']');
 * ```
 * @see [`ppo`](https://ta-lib.org/functions/ppo)
 * @see [`maenv`](https://ta-lib.org/functions/maenv)
 * @see [`rocp`](https://ta-lib.org/functions/rocp)
 */
export function disparity(real: ArrayLike<number>, options?: DisparityOptions): DisparityResult {
  const o = disparityOptionsOf('DISPARITY', options);
  if (o.endIdx === undefined) {
    requireSeries('DISPARITY', 'real', real);
  }
  let optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  let optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('DISPARITY', o.core);
  let startIdx = orDefault(o.startIdx, 0);
  let endIdx = o.endIdx === undefined ? real.length - 1 : o.endIdx;
  const inReal = real;
  const outRealArg = o.outReal;
  startIdx = requireInt32('DISPARITY', 'startIdx', startIdx);
  endIdx = requireInt32('DISPARITY', 'endIdx', endIdx);
  optInTimePeriod = requireInt32('DISPARITY', 'timePeriod', optInTimePeriod);
  optInMAType = requireInt32('DISPARITY', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireIndexRange('DISPARITY', startIdx, endIdx);
  const guardLookback = disparityLookbackPositional(optInTimePeriod, optInMAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('DISPARITY', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  const guardStart = clampedStart('DISPARITY', startIdx, guardLookback);
  const guardInLen = endIdx + 1;
  const guardOutLen = guardStart > endIdx ? 0 : endIdx - guardStart + 1;
  requireLength('DISPARITY', 'real', inReal, guardInLen);
  if (outRealArg !== undefined) {
    requireOutput('DISPARITY', 'outReal', outRealArg, guardOutLen, Float64Array);
  }
  const outReal = outRealArg === undefined ? new Float64Array(guardOutLen === 0 ? 1 : guardOutLen) : outRealArg;
  const inRealF64 = float64(inReal);
  if (outRealArg !== undefined && overlapsPartly(outReal, inRealF64)) {
    throw sharedMemory('DISPARITY', 'outReal', 'real');
  }
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const retCode = disparityImpl(core, startIdx, endIdx, inRealF64, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal);
  if (retCode !== RetCode.SUCCESS) {
    throw failure('DISPARITY', retCode);
  }
  const count = outNBElement.value;
  return { begIdx: outBegIdx.value, values: count === outReal.length ? outReal : outReal.subarray(0, count) };
}

/**** Streaming API *****/

/**
 * A live DISPARITY stream: one value per closed bar, bit-identical to
 * {@link disparity} over the same series. Open it with {@link disparityOpen} or
 * {@link disparityOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/disparity](https://ta-lib.org/functions/disparity).
 */
export class DisparityStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInMAType: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  lookback: number = 0;
  /** @internal */
  windowed: number = 0;
  /** @internal */
  zeroRun: number = 0;
  /** @internal */
  sub0!: MaStream;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): DisparityStream {
    return new DisparityStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link disparity} reports them over the same bars. Each accepted `update` and
   * each `advance` adds one to `count`.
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
      throw streamFailure('DISPARITY advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input data series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('DISPARITY update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('DISPARITY update', 'real');
    }
    disparityStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input data series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('DISPARITY peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let average = 0;
    let x = 0;
    let cur_tempBuffer = 0;
    let cur_outReal = 0;
    cur_tempBuffer = sp.sub0.peek(inReal);
    let lookback = sp.lookback;
    let windowed = sp.windowed;
    let zeroRun = sp.zeroRun;
    x = inReal;
    average = cur_tempBuffer;
    zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
    if (windowed !== 0 && zeroRun > lookback) {
      zeroRun = lookback;
      cur_outReal = 0.0;
    } else if (average !== 0.0) {
      cur_outReal = (x - average) / average * 100.0;
    } else {
      cur_outReal = 0.0;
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
  clone(): DisparityStream {
    const c = new DisparityStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInMAType = this.optInMAType;
    c.cur_outReal = this.cur_outReal;
    c.lookback = this.lookback;
    c.windowed = this.windowed;
    c.zeroRun = this.zeroRun;
    c.sub0 = this.sub0.clone();
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function disparityStepImpl(sp: DisparityStream, inReal: number): void {
  let average = 0;
  let x = 0;
  let cur_tempBuffer = 0;
  let cur_outReal = 0;
  cur_tempBuffer = sp.sub0.update(inReal);
  let lookback = sp.lookback;
  let windowed = sp.windowed;
  let zeroRun = sp.zeroRun;
  x = inReal;
  average = cur_tempBuffer;
  zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
  if (windowed !== 0 && zeroRun > lookback) {
    zeroRun = lookback;
    cur_outReal = 0.0;
  } else if (average !== 0.0) {
    cur_outReal = (x - average) / average * 100.0;
  } else {
    cur_outReal = 0.0;
  }
  sp.zeroRun = zeroRun;
  sp.cur_outReal = cur_outReal;
}

function disparityOpenImpl(
  sp: DisparityStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let tempBuffer!: Float64Array;
  let x = 0;
  let average = 0;
  let lookback = 0;
  let windowed = 0;
  let zeroRun = 0;
  let i = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outReal = outStride === 1 ? outReal : new Float64Array(historyLen);
  if (maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* The average goes to scratch so outReal may alias inReal. */
  tempBuffer = new Float64Array(endIdx - startIdx + 1);
  const sub0 = maOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, (optInMAType as MAType), outBegIdx, outNBElement, tempBuffer);
  lookback = maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core);
  /* The windowed types leave a rounding residue, not 0, over a window of
   * zero bars; zeroRun answers those bars with 0 as the spec does.
   */
  windowed = +(optInMAType === MAType.SMA || optInMAType === MAType.WMA || optInMAType === MAType.TRIMA || optInMAType === MAType.HMA);
  zeroRun = 0;
  for (i = outBegIdx.value - lookback; i < outBegIdx.value; i += 1) {
    zeroRun = (Math.abs(inReal[i]) <= 0.0) ? zeroRun + 1 : 0;
  }
  for (i = 0; i < outNBElement.value; i += 1) {
    x = inReal[outBegIdx.value + i];
    average = tempBuffer[i];
    zeroRun = (Math.abs(x) <= 0.0) ? zeroRun + 1 : 0;
    if (windowed !== 0 && zeroRun > lookback) {
      zeroRun = lookback;
      sc_outReal[i] = 0.0;
    } else if (average !== 0.0) {
      sc_outReal[i] = (x - average) / average * 100.0;
    } else {
      sc_outReal[i] = 0.0;
    }
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInMAType = optInMAType;
  sp.sub0 = sub0;
  sp.lookback = lookback;
  sp.windowed = windowed;
  sp.zeroRun = zeroRun;
  sp.cur_outReal = sc_outReal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function disparityOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): DisparityStream {
  const sp = DisparityStream.of(core);
  const retCode = disparityOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInMAType, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DISPARITY openAndFill', inReal.length, startIdx, disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('DISPARITY openAndFill', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  throw streamFailure('DISPARITY openAndFill', retCode);
}

/** @internal */
export function disparityOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInMAType: number,
): DisparityStream {
  const sp = DisparityStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = disparityOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInMAType, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DISPARITY open', inReal.length, startIdx, disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core) < 0) {
    throw rejectedParams('DISPARITY open', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  throw streamFailure('DISPARITY open', retCode);
}

/** @internal */
export function disparityOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): DisparityStream {
  optInTimePeriod = requireInt32('DISPARITY open', 'timePeriod', optInTimePeriod);
  optInMAType = requireInt32('DISPARITY open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('DISPARITY open', 'real', inReal);
  requireHistory('DISPARITY open', 'real', inReal.length);
  return disparityOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInMAType);
}

/** @internal */
export function disparityOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): DisparityStream {
  optInTimePeriod = requireInt32('DISPARITY openAndFill', 'timePeriod', optInTimePeriod);
  optInMAType = requireInt32('DISPARITY openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('DISPARITY openAndFill', 'real', inReal);
  requireHistory('DISPARITY openAndFill', 'real', inReal.length);
  const guardLookback = disparityLookbackPositional(optInTimePeriod, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('DISPARITY openAndFill', PARAM_RANGES, optInTimePeriod, optInMAType);
  }
  const guardOutLen = openFillCount('DISPARITY openAndFill', inReal.length, guardLookback);
  requireOutput('DISPARITY openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('DISPARITY openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('DISPARITY openAndFill', 'outReal', 'real');
  }
  return disparityOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInMAType, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live DISPARITY stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link disparity} there.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DisparityOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `disparityLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { MAType, disparityOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = disparityOpen(series, { timePeriod: 20, maType: MAType.SMA });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function disparityOpen(real: ArrayLike<number>, options?: DisparityOptions): DisparityStream {
  const o = disparityOptionsOf('DISPARITY open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('DISPARITY open', o.core);
  return disparityOpenPositional(real, optInTimePeriod, optInMAType, core);
}

/**
 * {@link disparityOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link disparity}.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link DisparityOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link disparity} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `disparityLookback(...) + 1` bars, an empty one included, and
 *   `TA_BAD_PARAM` for options that are not a plain object, an option key the
 *   function does not have, a `core` that is not a `Core`, an absent input, an
 *   integer parameter that is not an int32, a parameter outside its range or a
 *   buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, disparityOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = disparityOpenAndFill(series, {
 *   timePeriod: 20,
 *   maType: MAType.SMA,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function disparityOpenAndFill(real: ArrayLike<number>, options?: DisparityOptions): DisparityResult & { stream: DisparityStream } {
  const o = disparityOptionsOf('DISPARITY openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('DISPARITY openAndFill', o.core);
  const capacity = fillCapacity(disparityLookbackPositional(optInTimePeriod, optInMAType, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = disparityOpenAndFillPositional(real, optInTimePeriod, optInMAType, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
