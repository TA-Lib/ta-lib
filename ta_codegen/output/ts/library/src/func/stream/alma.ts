// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, almaLookbackPositional, almaOptionsOf } from '../shared/alma.ts';
import type { AlmaOptions, AlmaResult } from '../shared/alma.ts';
import type { alma } from '../batch/alma.ts';

/**** Streaming API *****/

/**
 * A live ALMA stream: one value per closed bar, bit-identical to {@link alma} over
 * the same series. Open it with {@link almaOpen} or {@link almaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/alma](https://ta-lib.org/functions/alma).
 */
export class AlmaStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInSigma: number = 0;
  /** @internal */
  optInOffset: number = 0;
  /** @internal */
  lookbackTotal: number = 0;
  /** @internal */
  weights_Idx: number = 0;
  /** @internal */
  maxIdx_weights: number = 0;
  /** @internal */
  winPos_j: number = 0;
  /** @internal */
  winCap_j: number = 1;
  /** @internal */
  win_j_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cb_weights: Float64Array = new Float64Array(1);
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
  static of(core: Core): AlmaStream {
    return new AlmaStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link alma} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('ALMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +almaUpdateEvent(this, real);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ALMA update', 'real');
    }
    almaFastStepImpl(this, real);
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
      throw nonFiniteBar('ALMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let sum = 0;
    let j = 0;
    let w = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkIdx0 = 0;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    pkSlot0 = sp.winPos_j;
    pkVal0 = inReal;
    sum = 0.0;
    w = 0;
    for (j = sp.lookbackTotal; j >= 0; j -= 1) {
      pkIdx0 = (sp.winPos_j + sp.winCap_j - j >= sp.winCap_j) ? sp.winPos_j + sp.winCap_j - j - sp.winCap_j : sp.winPos_j + sp.winCap_j - j;
      sum += sp.cb_weights[w] * ((pkIdx0 !== pkSlot0) ? sp.win_j_inReal[pkIdx0] : pkVal0);
      w += 1;
    }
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
  clone(): AlmaStream {
    const c = new AlmaStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInSigma = this.optInSigma;
    c.optInOffset = this.optInOffset;
    c.lookbackTotal = this.lookbackTotal;
    c.weights_Idx = this.weights_Idx;
    c.maxIdx_weights = this.maxIdx_weights;
    c.winPos_j = this.winPos_j;
    c.winCap_j = this.winCap_j;
    c.win_j_inReal = this.win_j_inReal.slice();
    c.cb_weights = this.cb_weights.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function almaUpdateEvent(sp: AlmaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.outRangeCount > Core.INDEX_MAX) {
    throw streamFailure('ALMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('ALMA update', 'real');
  }
  almaStepImpl(sp, real);
  sp.outRangeCount++;
  return sp.cur_outReal;
}

function almaFastStepImpl(sp: AlmaStream, inReal: number): void {
  let sum = 0;
  let j = 0;
  let w = 0;
  sp.win_j_inReal[sp.winPos_j] = inReal;
  sum = 0.0;
  w = 0;
  for (j = sp.lookbackTotal; j >= 0; j -= 1) {
    sum += sp.cb_weights[w] * sp.win_j_inReal[(sp.winPos_j + sp.winCap_j - j >= sp.winCap_j) ? sp.winPos_j + sp.winCap_j - j - sp.winCap_j : sp.winPos_j + sp.winCap_j - j];
    w += 1;
  }
  sp.cur_outReal = sum;
  sp.winPos_j = sp.winPos_j + 1;
  if (sp.winPos_j >= sp.winCap_j) {
    sp.winPos_j = 0;
  }
}

function almaStepImpl(sp: AlmaStream, inReal: number): void {
  let sum = 0;
  let j = 0;
  let w = 0;
  if (sp.optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
    return;
  }
  sp.win_j_inReal[sp.winPos_j] = inReal;
  sum = 0.0;
  w = 0;
  for (j = sp.lookbackTotal; j >= 0; j -= 1) {
    sum += sp.cb_weights[w] * sp.win_j_inReal[(sp.winPos_j + sp.winCap_j - j >= sp.winCap_j) ? sp.winPos_j + sp.winCap_j - j - sp.winCap_j : sp.winPos_j + sp.winCap_j - j];
    w += 1;
  }
  sp.cur_outReal = sum;
  sp.winPos_j = sp.winPos_j + 1;
  if (sp.winPos_j >= sp.winCap_j) {
    sp.winPos_j = 0;
  }
}

function almaOpenImpl(
  sp: AlmaStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInSigma: number,
  optInOffset: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let sum = 0;
  let s = 0;
  let twoSSq = 0;
  let d = 0;
  let norm = 0;
  let lookbackTotal = 0;
  let outIdx = 0;
  let i = 0;
  let j = 0;
  let w = 0;
  let m = 0;
  let weights!: Float64Array;
  let weights_Idx = 0;
  let maxIdx_weights = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 9;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInSigma === Core.REAL_DEFAULT) {
    optInSigma = 6.0;
  } else if (!(optInSigma >= 1e-2 && optInSigma <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInOffset === Core.REAL_DEFAULT) {
    optInOffset = 0.85;
  } else if (!(optInOffset >= 0e0 && optInOffset <= 1e0)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1) {
    let fillLb = almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.optInSigma = optInSigma;
    sp.optInOffset = optInOffset;
    sp.lookbackTotal = 0;
    sp.weights_Idx = 0;
    sp.maxIdx_weights = 0;
    sp.winPos_j = 0;
    sp.winCap_j = 1;
    sp.win_j_inReal = new Float64Array(1);
    sp.cb_weights = new Float64Array(1);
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
  /* Filled once and read as a plain array. */
  lookbackTotal = optInTimePeriod - 1;
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod < 1) {
    return RetCode.INTERNAL_ERROR;
  }
  weights = new Float64Array(optInTimePeriod);
  maxIdx_weights = optInTimePeriod - 1;
  weights_Idx = 0;
  /* The expression order is the spec: it is what makes the output bitwise
   * equal to Tulip's beta/alma.c. Keep the floor in binary64 and (j-m) squared
   * in double (an int square overflows at large periods).
   */
  m = (Math.floor(optInOffset * lookbackTotal) | 0);
  s = optInTimePeriod / optInSigma;
  twoSSq = 2.0 * s * s;
  norm = 0.0;
  for (j = 0; j < optInTimePeriod; j += 1) {
    d = (j - m);
    weights[j] = Math.exp(-(d * d) / twoSSq);
    norm += weights[j];
  }
  for (j = 0; j < optInTimePeriod; j += 1) {
    weights[j] = weights[j] / norm;
  }
  /* Weight 0 is the oldest bar. Each output is written after its window is
   * read, and the next window starts past it, so outReal may alias inReal.
   */
  outIdx = 0;
  i = startIdx;
  while (i <= endIdx) {
    sum = 0.0;
    w = 0;
    for (j = i - lookbackTotal; j <= i; j += 1) {
      sum += weights[w] * inReal[j];
      w += 1;
    }
    outReal[((outIdx * outStride) | 0)] = sum;
    outIdx += 1;
    i += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const cap_j = lookbackTotal + 1;
  if (cap_j < 1 || cap_j > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_j_inReal = inReal.slice(historyLen - cap_j, historyLen);
  const capCb_weights = maxIdx_weights + 1;
  if (capCb_weights > historyLen + 1) {
    return RetCode.INTERNAL_ERROR;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInSigma = optInSigma;
  sp.optInOffset = optInOffset;
  sp.lookbackTotal = lookbackTotal;
  sp.weights_Idx = weights_Idx;
  sp.maxIdx_weights = maxIdx_weights;
  sp.winPos_j = 0;
  sp.winCap_j = cap_j;
  sp.win_j_inReal = capWin_j_inReal;
  sp.cb_weights = weights;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function almaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInSigma: number,
  optInOffset: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): AlmaStream {
  const sp = AlmaStream.of(core);
  const retCode = almaOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInSigma, optInOffset, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ALMA openAndFill', inReal.length, startIdx, almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core));
  }
  if (retCode === RetCode.BAD_PARAM && almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core) < 0) {
    throw rejectedParams('ALMA openAndFill', PARAM_RANGES, optInTimePeriod, optInSigma, optInOffset);
  }
  throw streamFailure('ALMA openAndFill', retCode);
}

/** @internal */
export function almaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInSigma: number,
  optInOffset: number,
): AlmaStream {
  const sp = AlmaStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = almaOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInSigma, optInOffset, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  sp.nextEvent = sp.optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ALMA open', inReal.length, startIdx, almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core));
  }
  if (retCode === RetCode.BAD_PARAM && almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core) < 0) {
    throw rejectedParams('ALMA open', PARAM_RANGES, optInTimePeriod, optInSigma, optInOffset);
  }
  throw streamFailure('ALMA open', retCode);
}

/** @internal */
export function almaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInSigma: number,
  optInOffset: number,
  core: Core = Core.DEFAULT,
): AlmaStream {
  optInTimePeriod = requireInt32('ALMA open', 'timePeriod', optInTimePeriod);
  optInSigma = requireReal('ALMA open', 'sigma', optInSigma);
  optInOffset = requireReal('ALMA open', 'offset', optInOffset);
  requireArgument('ALMA open', 'real', inReal);
  requireHistory('ALMA open', 'real', inReal.length);
  return almaOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInSigma, optInOffset);
}

/** @internal */
export function almaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInSigma: number,
  optInOffset: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): AlmaStream {
  optInTimePeriod = requireInt32('ALMA openAndFill', 'timePeriod', optInTimePeriod);
  optInSigma = requireReal('ALMA openAndFill', 'sigma', optInSigma);
  optInOffset = requireReal('ALMA openAndFill', 'offset', optInOffset);
  requireArgument('ALMA openAndFill', 'real', inReal);
  requireHistory('ALMA openAndFill', 'real', inReal.length);
  const guardLookback = almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core);
  if (guardLookback < 0) {
    throw rejectedParams('ALMA openAndFill', PARAM_RANGES, optInTimePeriod, optInSigma, optInOffset);
  }
  const guardOutLen = openFillCount('ALMA openAndFill', inReal.length, guardLookback);
  requireOutput('ALMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ALMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ALMA openAndFill', 'outReal', 'real');
  }
  return almaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInSigma, optInOffset, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ALMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link alma} there.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link AlmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `almaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number or a parameter outside its
 *   range.
 *
 * @example
 * ```ts
 * import { almaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = almaOpen(series, { timePeriod: 9, sigma: 6, offset: 0.85 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function almaOpen(real: ArrayLike<number>, options?: AlmaOptions): AlmaStream {
  const o = almaOptionsOf('ALMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInSigma = orDefault(o.sigma, Core.REAL_DEFAULT);
  const optInOffset = orDefault(o.offset, Core.REAL_DEFAULT);
  const core = coreOf('ALMA open', o.core);
  return almaOpenPositional(real, optInTimePeriod, optInSigma, optInOffset, core);
}

/**
 * {@link almaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link alma}.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link AlmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link alma} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `almaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number, a parameter outside its range
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { almaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = almaOpenAndFill(series, {
 *   timePeriod: 9,
 *   sigma: 6,
 *   offset: 0.85,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function almaOpenAndFill(real: ArrayLike<number>, options?: AlmaOptions): AlmaResult & { stream: AlmaStream } {
  const o = almaOptionsOf('ALMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInSigma = orDefault(o.sigma, Core.REAL_DEFAULT);
  const optInOffset = orDefault(o.offset, Core.REAL_DEFAULT);
  const core = coreOf('ALMA openAndFill', o.core);
  const capacity = fillCapacity(almaLookbackPositional(optInTimePeriod, optInSigma, optInOffset, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = almaOpenAndFillPositional(real, optInTimePeriod, optInSigma, optInOffset, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function almaStepTape(sp: AlmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, _inReal: number): number {
  let sum = 0;
  let j = 0;
  let w = 0;
  sum = 0.0;
  w = 0;
  for (j = sp.lookbackTotal; j >= 0; j -= 1) {
    sum += sp.cb_weights[w] * tape[(tapeBase - j) & tapeMask];
    w += 1;
  }
  sp.cur_outReal = sum;
  sp.outRangeCount++;
  return sp.cur_outReal;
}

/** @internal */
export function almaPeekTape(sp: AlmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let sum = 0;
  let j = 0;
  let w = 0;
  let cur_outReal = 0;
  let pkSlot0 = -1;
  let pkVal0 = 0;
  pkSlot0 = tapeBase & tapeMask;
  pkVal0 = inReal;
  sum = 0.0;
  w = 0;
  for (j = sp.lookbackTotal; j >= 0; j -= 1) {
    sum += sp.cb_weights[w] * ((((tapeBase - j) & tapeMask) !== pkSlot0) ? tape[(tapeBase - j) & tapeMask] : pkVal0);
    w += 1;
  }
  cur_outReal = sum;
  return cur_outReal;
}

/** @internal */
export function almaTapeDetach(sp: AlmaStream): number {
  let reach = 0;
  sp.win_j_inReal = new Float64Array(0);
  if (sp.winCap_j - 1 > reach) {
    reach = sp.winCap_j - 1;
  }
  return reach;
}
