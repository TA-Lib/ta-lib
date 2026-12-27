// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, sinwmaLookbackPositional, sinwmaOptionsOf } from '../shared/sinwma.ts';
import type { SinwmaOptions, SinwmaResult } from '../shared/sinwma.ts';
import type { sinwma } from '../batch/sinwma.ts';

/**** Streaming API *****/

/**
 * A live SINWMA stream: one value per closed bar, bit-identical to {@link sinwma}
 * over the same series. Open it with {@link sinwmaOpen} or
 * {@link sinwmaOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/sinwma](https://ta-lib.org/functions/sinwma).
 */
export class SinwmaStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  midWeight: number = 0;
  /** @internal */
  lookbackTotal: number = 0;
  /** @internal */
  halfPeriod: number = 0;
  /** @internal */
  midOffset: number = 0;
  /** @internal */
  oldest: number = 0;
  /** @internal */
  weights_Idx: number = 0;
  /** @internal */
  maxIdx_weights: number = 0;
  /** @internal */
  window_Idx: number = 0;
  /** @internal */
  maxIdx_window: number = 0;
  /** @internal */
  cb_weights: Float64Array = new Float64Array(1);
  /** @internal */
  cb_window: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  // The first outRangeCount `update` cannot take its fast path at: 0 where a
  // period of 1 leaves the step, else the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): SinwmaStream {
    return new SinwmaStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link sinwma} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('SINWMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Data on which to compute the average.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeCount >= this.nextEvent) {
      return +sinwmaUpdateEvent(this, real);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SINWMA update', 'real');
    }
    sinwmaFastStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Data on which to compute the average.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SINWMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let sum = 0;
    let newest = 0;
    let j = 0;
    let cur_outReal = 0;
    let oldest = sp.oldest;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    newest = inReal;
    sum = sp.midWeight * sp.cb_window[oldest + sp.midOffset];
    for (j = 0; j < sp.halfPeriod - 1; j += 1) {
      sum += sp.cb_weights[j] * (sp.cb_window[oldest + sp.halfPeriod - 1 - j] + sp.cb_window[oldest + sp.midOffset + 1 + j]);
    }
    sum += sp.cb_weights[sp.halfPeriod - 1] * (sp.cb_window[oldest] + newest);
    if (sp.cb_window[oldest] === newest) {
      j = 1;
      while (j < sp.lookbackTotal && sp.cb_window[oldest + j] === newest) {
        j += 1;
      }
      if (j === sp.lookbackTotal) {
        sum = newest;
      }
    }
    oldest += 1;
    cur_outReal = sum;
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
  clone(): SinwmaStream {
    const c = new SinwmaStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.midWeight = this.midWeight;
    c.lookbackTotal = this.lookbackTotal;
    c.halfPeriod = this.halfPeriod;
    c.midOffset = this.midOffset;
    c.oldest = this.oldest;
    c.weights_Idx = this.weights_Idx;
    c.maxIdx_weights = this.maxIdx_weights;
    c.window_Idx = this.window_Idx;
    c.maxIdx_window = this.maxIdx_window;
    c.cb_weights = this.cb_weights.slice();
    c.cb_window = this.cb_window.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function sinwmaUpdateEvent(sp: SinwmaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('SINWMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('SINWMA update', 'real');
  }
  sinwmaStepImpl(sp, real);
  sp.outRangeCount++;
  return sp.cur_outReal;
}

function sinwmaFastStepImpl(sp: SinwmaStream, inReal: number): void {
  let sum = 0;
  let newest = 0;
  let j = 0;
  newest = inReal;
  sum = sp.midWeight * sp.cb_window[sp.oldest + sp.midOffset];
  for (j = 0; j < sp.halfPeriod - 1; j += 1) {
    sum += sp.cb_weights[j] * (sp.cb_window[sp.oldest + sp.halfPeriod - 1 - j] + sp.cb_window[sp.oldest + sp.midOffset + 1 + j]);
  }
  sum += sp.cb_weights[sp.halfPeriod - 1] * (sp.cb_window[sp.oldest] + newest);
  if (sp.cb_window[sp.oldest] === newest) {
    j = 1;
    while (j < sp.lookbackTotal && sp.cb_window[sp.oldest + j] === newest) {
      j += 1;
    }
    if (j === sp.lookbackTotal) {
      sum = newest;
    }
  }
  sp.cb_window[sp.oldest] = newest;
  sp.cb_window[sp.oldest + sp.lookbackTotal] = newest;
  sp.oldest += 1;
  if (sp.oldest >= sp.lookbackTotal) {
    sp.oldest = 0;
  }
  sp.cur_outReal = sum;
}

function sinwmaStepImpl(sp: SinwmaStream, inReal: number): void {
  let sum = 0;
  let newest = 0;
  let j = 0;
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
    return;
  }
  newest = inReal;
  sum = sp.midWeight * sp.cb_window[sp.oldest + sp.midOffset];
  for (j = 0; j < sp.halfPeriod - 1; j += 1) {
    sum += sp.cb_weights[j] * (sp.cb_window[sp.oldest + sp.halfPeriod - 1 - j] + sp.cb_window[sp.oldest + sp.midOffset + 1 + j]);
  }
  sum += sp.cb_weights[sp.halfPeriod - 1] * (sp.cb_window[sp.oldest] + newest);
  if (sp.cb_window[sp.oldest] === newest) {
    j = 1;
    while (j < sp.lookbackTotal && sp.cb_window[sp.oldest + j] === newest) {
      j += 1;
    }
    if (j === sp.lookbackTotal) {
      sum = newest;
    }
  }
  sp.cb_window[sp.oldest] = newest;
  sp.cb_window[sp.oldest + sp.lookbackTotal] = newest;
  sp.oldest += 1;
  if (sp.oldest >= sp.lookbackTotal) {
    sp.oldest = 0;
  }
  sp.cur_outReal = sum;
}

function sinwmaOpenImpl(
  sp: SinwmaStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let sum = 0;
  let norm = 0;
  let midWeight = 0;
  let newest = 0;
  let lookbackTotal = 0;
  let halfPeriod = 0;
  let midOffset = 0;
  let outIdx = 0;
  let i = 0;
  let j = 0;
  let oldest = 0;
  let weights!: Float64Array;
  let weights_Idx = 0;
  let maxIdx_weights = 0;
  let window!: Float64Array;
  let window_Idx = 0;
  let maxIdx_window = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1) {
    let fillLb = sinwmaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.midWeight = 0;
    sp.lookbackTotal = 0;
    sp.halfPeriod = 0;
    sp.midOffset = 0;
    sp.oldest = 0;
    sp.weights_Idx = 0;
    sp.maxIdx_weights = 0;
    sp.window_Idx = 0;
    sp.maxIdx_window = 0;
    sp.cb_weights = new Float64Array(1);
    sp.cb_window = new Float64Array(1);
    outBegIdx.value = fillLb;
    outNBElement.value = historyLen - fillLb;
    if (outStride === 0) {
      outReal[0] = inReal[historyLen - 1];
    } else {
      for (let fillIdx = 0; fillIdx < historyLen - fillLb; fillIdx++) {
        outReal[fillIdx] = inReal[fillLb + fillIdx];
      }
    }
    sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
    return RetCode.SUCCESS;
  }
  /* Half of the symmetric kernel, the weight nearest the middle first. */
  /* The bars before the current one, each stored twice, lookbackTotal apart:
   * from `oldest` on they are contiguous, oldest first.
   */
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  halfPeriod = ((optInTimePeriod / 2) | 0);
  if (halfPeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  weights = new Float64Array(halfPeriod);
  maxIdx_weights = halfPeriod - 1;
  weights_Idx = 0;
  if (((2 * lookbackTotal) | 0) < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  window = new Float64Array(((2 * lookbackTotal) | 0));
  maxIdx_window = ((2 * lookbackTotal) | 0) - 1;
  window_Idx = 0;
  norm = 0.0;
  for (j = 0; j < halfPeriod; j += 1) {
    weights[j] = Math.sin((halfPeriod - j) * 3.141592653589793 / (optInTimePeriod + 1));
    norm += weights[j];
  }
  norm = norm + norm;
  if (((optInTimePeriod % 2) | 0) === 1) {
    norm += 1.0;
  }
  for (j = 0; j < halfPeriod; j += 1) {
    weights[j] = weights[j] / norm;
  }
  midWeight = 0.0;
  if (((optInTimePeriod % 2) | 0) === 1) {
    midWeight = 1.0 / norm;
  }
  /* The pairs go from the middle out: a stream then reads the bar it stored
   * last at the end of the sum, where the wait for that store costs nothing.
   * A window of one price outputs that price, which the rounded sum can miss
   * by a last digit; only a window that starts and ends on one price is
   * checked for it.
   */
  midOffset = ((lookbackTotal / 2) | 0);
  for (j = 0; j < lookbackTotal; j += 1) {
    window[j] = inReal[startIdx - lookbackTotal + j];
    window[j + lookbackTotal] = inReal[startIdx - lookbackTotal + j];
  }
  oldest = 0;
  outIdx = 0;
  i = startIdx;
  while (i <= endIdx) {
    newest = inReal[i];
    sum = midWeight * window[oldest + midOffset];
    for (j = 0; j < halfPeriod - 1; j += 1) {
      sum += weights[j] * (window[oldest + halfPeriod - 1 - j] + window[oldest + midOffset + 1 + j]);
    }
    sum += weights[halfPeriod - 1] * (window[oldest] + newest);
    if (window[oldest] === newest) {
      j = 1;
      while (j < lookbackTotal && window[oldest + j] === newest) {
        j += 1;
      }
      if (j === lookbackTotal) {
        sum = newest;
      }
    }
    window[oldest] = newest;
    window[oldest + lookbackTotal] = newest;
    oldest += 1;
    if (oldest >= lookbackTotal) {
      oldest = 0;
    }
    outReal[((outIdx * outStride) | 0)] = sum;
    outIdx += 1;
    i += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const capCb_weights = maxIdx_weights + 1;
  if (capCb_weights > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  const capCb_window = maxIdx_window + 1;
  if (capCb_window / 2 > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.midWeight = midWeight;
  sp.lookbackTotal = lookbackTotal;
  sp.halfPeriod = halfPeriod;
  sp.midOffset = midOffset;
  sp.oldest = oldest;
  sp.weights_Idx = weights_Idx;
  sp.maxIdx_weights = maxIdx_weights;
  sp.window_Idx = window_Idx;
  sp.maxIdx_window = maxIdx_window;
  sp.cb_weights = weights;
  sp.cb_window = window;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function sinwmaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): SinwmaStream {
  const sp = SinwmaStream.of(core);
  const retCode = sinwmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SINWMA openAndFill', inReal.length, startIdx, sinwmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && sinwmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('SINWMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('SINWMA openAndFill', retCode);
}

/** @internal */
export function sinwmaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): SinwmaStream {
  const sp = SinwmaStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = sinwmaOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SINWMA open', inReal.length, startIdx, sinwmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && sinwmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('SINWMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('SINWMA open', retCode);
}

/** @internal */
export function sinwmaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): SinwmaStream {
  optInTimePeriod = requireInt32('SINWMA open', 'timePeriod', optInTimePeriod);
  requireArgument('SINWMA open', 'real', inReal);
  requireHistory('SINWMA open', 'real', inReal.length);
  return sinwmaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function sinwmaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): SinwmaStream {
  optInTimePeriod = requireInt32('SINWMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('SINWMA openAndFill', 'real', inReal);
  requireHistory('SINWMA openAndFill', 'real', inReal.length);
  const guardLookback = sinwmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SINWMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('SINWMA openAndFill', inReal.length, guardLookback);
  requireOutput('SINWMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('SINWMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('SINWMA openAndFill', 'outReal', 'real');
  }
  return sinwmaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live SINWMA stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link sinwma} there.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SinwmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `sinwmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { sinwmaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = sinwmaOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function sinwmaOpen(real: ArrayLike<number>, options?: SinwmaOptions): SinwmaStream {
  const o = sinwmaOptionsOf('SINWMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SINWMA open', o.core);
  return sinwmaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link sinwmaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link sinwma}.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link SinwmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link sinwma} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `sinwmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { sinwmaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = sinwmaOpenAndFill(series, {
 *   timePeriod: 14,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function sinwmaOpenAndFill(real: ArrayLike<number>, options?: SinwmaOptions): SinwmaResult & { stream: SinwmaStream } {
  const o = sinwmaOptionsOf('SINWMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SINWMA openAndFill', o.core);
  const capacity = fillCapacity(sinwmaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = sinwmaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
