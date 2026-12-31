// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, emaLookbackPositional, emaOptionsOf } from '../shared/ema.ts';
import type { EmaOptions, EmaResult } from '../shared/ema.ts';
import type { ema } from '../batch/ema.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live EMA stream: one value per closed bar, bit-identical to {@link ema} over
 * the same series. Open it with {@link emaOpen} or {@link emaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ema](https://ta-lib.org/functions/ema).
 */
export class EmaStream {
  // The count `update` cannot take its fast path at, `left` bars from now: 0
  // where a period of 1 leaves the step, else the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  emaBeta2: number = 0;
  /** @internal */
  backMA: number = 0;
  /** @internal */
  emaK: number = 0;
  /** @internal */
  held: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): EmaStream {
    return new EmaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ema} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.nextEvent - this.left);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.nextEvent - this.left > Core.INDEX_MAX) {
      throw streamFailure('EMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: price/data series to smooth.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +emaUpdateEvent(this, real);
    }
    const emaK = this.emaK;
    const newMA = this.held + emaK * real;
    const emaBeta2 = this.emaBeta2;
    this.held = (1.0 - emaBeta2 - emaK) * real;
    const newMA2 = fma(emaBeta2, this.backMA, newMA);
    this.backMA = this.cur_outReal;
    this.cur_outReal = newMA2;
    this.left = (left - 1) | 0;
    return newMA2;
  }

  /** @internal */
  step(real: number): number {
    let answer = this.cur_outReal;
    if (this.nextEvent === 0) {
      answer = real;
    } else {
      const emaK = this.emaK;
      const newMA = this.held + emaK * real;
      const emaBeta2 = this.emaBeta2;
      this.held = (1.0 - emaBeta2 - emaK) * real;
      const newMA2 = fma(emaBeta2, this.backMA, newMA);
      this.backMA = answer;
      answer = newMA2;
    }
    this.cur_outReal = answer;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: price/data series to smooth.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('EMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let backMA = sp.backMA;
    let held = sp.held;
    if (sp.nextEvent === 0) {
      return inReal;
    }
    let tempReal = inReal;
    let tempK = sp.emaK * tempReal;
    let newMA = held + tempK;
    newMA = fma(sp.emaBeta2, backMA, newMA);
    return newMA;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): EmaStream {
    const c = new EmaStream();
    c.emaBeta2 = this.emaBeta2;
    c.backMA = this.backMA;
    c.emaK = this.emaK;
    c.held = this.held;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function emaUpdateEvent(sp: EmaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('EMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('EMA update', 'real');
  }
  emaStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function emaStepImpl(sp: EmaStream, inReal: number): void {
  if (sp.nextEvent === 0) {
    sp.cur_outReal = inReal;
  } else {
    const emaK = sp.emaK;
    const newMA = sp.held + emaK * inReal;
    const emaBeta2 = sp.emaBeta2;
    sp.held = (1.0 - emaBeta2 - emaK) * inReal;
    const newMA2 = fma(emaBeta2, sp.backMA, newMA);
    sp.backMA = sp.cur_outReal;
    sp.cur_outReal = newMA2;
  }
}

function emaOpenImpl(
  sp: EmaStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let prevMA = 0;
  let emaBeta2 = 0;
  let backMA = 0;
  let emaK = 0;
  let held = 0;
  let emaBackK = 0;
  let emaBeta = 0;
  let tempReal = 0;
  let tempK = 0;
  let newMA = 0;
  let i = 0;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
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
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (optInTimePeriod === 1) {
    let fillLb = emaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.emaBeta2 = 0;
    sp.backMA = 0;
    sp.emaK = 0;
    sp.held = 0;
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
  /* Identify the minimum number of price bar needed
   * to calculate at least one output.
   */
  lookbackTotal = emaLookbackPositional(optInTimePeriod, core);
  /* After the lookback call: a double live across a call is saved and
   * restored around every fma call of the loops below, one more instruction
   * per bar.
   *
   * The EMA taken two bars back: beta^2 times the output before last, plus
   * the last two inputs at weights emaBackK and emaK. Split 1 - beta^2 as
   * rounded between them, one to beta: a flat input shows a sum that is off 1,
   * and an input that alternates in sign a ratio that is off beta, many times
   * over.
   *
   * Keep tempK in a statement of its own: inside the sum it is one more fused
   * operation a bar. Write held ahead of the fused step: where that is a
   * library call, nothing then has to survive it.
   */
  emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  emaBeta2 = emaBeta * emaBeta;
  emaBackK = 1.0 - emaBeta2;
  emaK = emaBackK / (1.0 + emaBeta);
  emaBackK = emaBackK - emaK;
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
  outBegIdx.value = startIdx;
  /* The first-bar seed does not move with startIdx. */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    prevMA = inReal[0];
    today = 1;
  } else {
    today = startIdx - lookbackTotal;
    i = optInTimePeriod;
    tempReal = 0.0;
    while (i-- > 0) {
      tempReal += inReal[today++];
    }
    prevMA = tempReal / optInTimePeriod;
  }
  /* Makes the first step the one-bar form, emaBeta*prevMA + emaK*x. */
  held = emaBeta * prevMA;
  /* 0, taken from emaBeta: Go hands out registers by what is still in use
   * here, and a plain 0.0 has the paired loop swap its two sums every pass.
   */
  backMA = emaBeta * 0.0;
  while (today <= startIdx) {
    tempReal = inReal[today++];
    tempK = emaK * tempReal;
    newMA = held + tempK;
    held = emaBackK * tempReal;
    newMA = fma(emaBeta2, backMA, newMA);
    backMA = prevMA;
    prevMA = newMA;
  }
  outReal[((0 * outStride) | 0)] = prevMA;
  outIdx = 1;
  while (today <= endIdx) {
    tempReal = inReal[today++];
    tempK = emaK * tempReal;
    newMA = held + tempK;
    held = emaBackK * tempReal;
    newMA = fma(emaBeta2, backMA, newMA);
    backMA = prevMA;
    prevMA = newMA;
    outReal[((outIdx++ * outStride) | 0)] = prevMA;
  }
  outNBElement.value = outIdx;
  sp.emaBeta2 = emaBeta2;
  sp.backMA = backMA;
  sp.emaK = emaK;
  sp.held = held;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function emaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): EmaStream {
  const sp = EmaStream.of();
  const retCode = emaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('EMA openAndFill', inReal.length, startIdx, emaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && emaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('EMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('EMA openAndFill', retCode);
}

/** @internal */
export function emaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): EmaStream {
  const sp = EmaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = emaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('EMA open', inReal.length, startIdx, emaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && emaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('EMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('EMA open', retCode);
}

/** @internal */
export function emaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): EmaStream {
  optInTimePeriod = requireInt32('EMA open', 'timePeriod', optInTimePeriod);
  requireArgument('EMA open', 'real', inReal);
  requireHistory('EMA open', 'real', inReal.length);
  return emaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function emaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): EmaStream {
  optInTimePeriod = requireInt32('EMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('EMA openAndFill', 'real', inReal);
  requireHistory('EMA openAndFill', 'real', inReal.length);
  const guardLookback = emaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('EMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('EMA openAndFill', inReal.length, guardLookback);
  requireOutput('EMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('EMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('EMA openAndFill', 'outReal', 'real');
  }
  return emaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live EMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link ema} there.
 *
 * @param real - Warm-up history. price/data series to smooth.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link EmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `emaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { emaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = emaOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function emaOpen(real: ArrayLike<number>, options?: EmaOptions): EmaStream {
  const o = emaOptionsOf('EMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('EMA open', o.core);
  return emaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link emaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link ema}.
 *
 * @param real - Warm-up history. price/data series to smooth.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link EmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ema} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `emaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { emaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = emaOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function emaOpenAndFill(real: ArrayLike<number>, options?: EmaOptions): EmaResult & { stream: EmaStream } {
  const o = emaOptionsOf('EMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('EMA openAndFill', o.core);
  const capacity = fillCapacity(emaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = emaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function emaStepTape(sp: EmaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  emaStepImpl(sp, inReal);
  sp.left--;
  return sp.cur_outReal;
}

/** @internal */
export function emaPeekTape(sp: EmaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  return sp.peek(inReal);
}

/** @internal */
export function emaTapeDetach(_sp: EmaStream): number {
  return 0;
}
