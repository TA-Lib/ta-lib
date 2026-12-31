// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { EMAVariation } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, zlemaLookbackPositional, zlemaOptionsOf } from '../shared/zlema.ts';
import type { ZlemaOptions, ZlemaResult } from '../shared/zlema.ts';
import type { zlema } from '../batch/zlema.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live ZLEMA stream: one value per closed bar, bit-identical to {@link zlema}
 * over the same series. Open it with {@link zlemaOpen} or
 * {@link zlemaOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/zlema](https://ta-lib.org/functions/zlema).
 */
export class ZlemaStream {
  // The count `update` cannot take its fast path at, `left` bars from now: 0
  // where a period of 1 leaves the step, else the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  backMA: number = 0;
  /** @internal */
  emaBeta2: number = 0;
  /** @internal */
  held: number = 0;
  /** @internal */
  emaK: number = 0;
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
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): ZlemaStream {
    return new ZlemaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link zlema} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('ZLEMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price series, close by convention.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +zlemaUpdateEvent(this, real);
    }
    const ringCap_trailingIdx = this.ringCap_trailingIdx;
    if (ringCap_trailingIdx === 0) {
      this.ring_trailingIdx_inReal[0] = real;
    }
    const ring_trailingIdx_inReal = this.ring_trailingIdx_inReal;
    const tempReal = 2.0 * real - ring_trailingIdx_inReal[this.ringPos_trailingIdx];
    const emaK = this.emaK;
    const newMA = this.held + emaK * tempReal;
    const emaBeta2 = this.emaBeta2;
    this.held = (1.0 - emaBeta2 - emaK) * tempReal;
    const newMA2 = fma(emaBeta2, this.backMA, newMA);
    this.backMA = this.cur_outReal;
    this.cur_outReal = newMA2;
    const ringPosL_trailingIdx = this.ringPos_trailingIdx;
    ring_trailingIdx_inReal[ringPosL_trailingIdx] = real;
    const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
    this.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - ringCap_trailingIdx) >> 31);
    this.left = (left - 1) | 0;
    return newMA2;
  }

  /** @internal */
  step(real: number): number {
    let answer = this.cur_outReal;
    if (this.nextEvent === 0) {
      answer = real;
    } else {
      const ringCap_trailingIdx = this.ringCap_trailingIdx;
      if (ringCap_trailingIdx === 0) {
        this.ring_trailingIdx_inReal[0] = real;
      }
      const ring_trailingIdx_inReal = this.ring_trailingIdx_inReal;
      const tempReal = 2.0 * real - ring_trailingIdx_inReal[this.ringPos_trailingIdx];
      const emaK = this.emaK;
      const newMA = this.held + emaK * tempReal;
      const emaBeta2 = this.emaBeta2;
      this.held = (1.0 - emaBeta2 - emaK) * tempReal;
      const newMA2 = fma(emaBeta2, this.backMA, newMA);
      this.backMA = answer;
      answer = newMA2;
      const ringPosL_trailingIdx = this.ringPos_trailingIdx;
      ring_trailingIdx_inReal[ringPosL_trailingIdx] = real;
      const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
      this.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - ringCap_trailingIdx) >> 31);
    }
    this.cur_outReal = answer;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price series, close by convention.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ZLEMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let backMA = sp.backMA;
    let held = sp.held;
    if (sp.nextEvent === 0) {
      return inReal;
    }
    let tempReal = 2.0 * inReal - ((sp.ringCap_trailingIdx !== 0) ? sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx] : inReal);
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
  clone(): ZlemaStream {
    const c = new ZlemaStream();
    c.backMA = this.backMA;
    c.emaBeta2 = this.emaBeta2;
    c.held = this.held;
    c.emaK = this.emaK;
    c.ringPos_trailingIdx = this.ringPos_trailingIdx;
    c.ringCap_trailingIdx = this.ringCap_trailingIdx;
    c.ring_trailingIdx_inReal = this.ring_trailingIdx_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function zlemaUpdateEvent(sp: ZlemaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('ZLEMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('ZLEMA update', 'real');
  }
  zlemaStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function zlemaStepImpl(sp: ZlemaStream, inReal: number): void {
  if (sp.nextEvent === 0) {
    sp.cur_outReal = inReal;
  } else {
    const ringCap_trailingIdx = sp.ringCap_trailingIdx;
    if (ringCap_trailingIdx === 0) {
      sp.ring_trailingIdx_inReal[0] = inReal;
    }
    const ring_trailingIdx_inReal = sp.ring_trailingIdx_inReal;
    const tempReal = 2.0 * inReal - ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
    const emaK = sp.emaK;
    const newMA = sp.held + emaK * tempReal;
    const emaBeta2 = sp.emaBeta2;
    sp.held = (1.0 - emaBeta2 - emaK) * tempReal;
    const newMA2 = fma(emaBeta2, sp.backMA, newMA);
    sp.backMA = sp.cur_outReal;
    sp.cur_outReal = newMA2;
    const ringPosL_trailingIdx = sp.ringPos_trailingIdx;
    ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
    const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
    sp.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - ringCap_trailingIdx) >> 31);
  }
}

function zlemaOpenImpl(
  sp: ZlemaStream,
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
  let emaBeta = 0;
  let backMA = 0;
  let emaBeta2 = 0;
  let held = 0;
  let emaK = 0;
  let emaBackK = 0;
  let tempReal = 0;
  let tempK = 0;
  let newMA = 0;
  let i = 0;
  let today = 0;
  let trailingIdx = 0;
  let outIdx = 0;
  let lag = 0;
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
    let fillLb = zlemaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.backMA = 0;
    sp.emaBeta2 = 0;
    sp.held = 0;
    sp.emaK = 0;
    sp.ringPos_trailingIdx = 0;
    sp.ringCap_trailingIdx = 0;
    sp.ring_trailingIdx_inReal = new Float64Array(1);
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
  emaBeta = (optInTimePeriod - 1) / (optInTimePeriod + 1);
  emaBeta2 = emaBeta * emaBeta;
  emaBackK = 1.0 - emaBeta2;
  emaK = emaBackK / (1.0 + emaBeta);
  emaBackK = emaBackK - emaK;
  /* KEEP THIS ARITHMETIC EXACTLY AS WRITTEN -- the de-lag in one rounding
   * (2.0*c - l, not c + (c - l)), the seed sum accumulating from 0.0, and
   * ema.c's step. Together they make ZLEMA bit-for-bit equal to an EMA over a
   * materialised de-lagged series, which is the strongest gate this function
   * has. Reordering any one breaks that equality silently, and
   * the de-lag spelling is worth more than rounding noise: c + (c - l) rounds
   * twice, which is 5e-12 relative where 2c - l cancels.
   */
  lag = (((optInTimePeriod - 1) / 2) | 0);
  lookbackTotal = zlemaLookbackPositional(optInTimePeriod, core);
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
  /* In-place safe (outReal == inReal): both of a bar's reads precede its
   * write, and trailingIdx >= outIdx + optInTimePeriod - 1, so the trailing
   * read never reaches a slot already written.
   */
  if (core.emaVariationSetting === EMAVariation.FIRST_BAR_SEED) {
    trailingIdx = 0;
    today = lag;
    prevMA = 2.0 * inReal[today] - inReal[trailingIdx];
    today += 1;
    trailingIdx += 1;
  } else {
    trailingIdx = startIdx - lookbackTotal;
    today = trailingIdx + lag;
    i = optInTimePeriod;
    tempReal = 0.0;
    while (i-- > 0) {
      tempReal += 2.0 * inReal[today] - inReal[trailingIdx];
      today += 1;
      trailingIdx += 1;
    }
    prevMA = tempReal / optInTimePeriod;
  }
  held = emaBeta * prevMA;
  /* 0, taken from emaBeta: Go hands out registers by what is still in use
   * here, and a plain 0.0 has the paired loop swap its two sums every pass.
   */
  backMA = emaBeta * 0.0;
  while (today <= startIdx) {
    tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
    tempK = emaK * tempReal;
    newMA = held + tempK;
    held = emaBackK * tempReal;
    newMA = fma(emaBeta2, backMA, newMA);
    backMA = prevMA;
    prevMA = newMA;
    today += 1;
    trailingIdx += 1;
  }
  outReal[((0 * outStride) | 0)] = prevMA;
  outIdx = 1;
  while (today <= endIdx) {
    tempReal = 2.0 * inReal[today] - inReal[trailingIdx];
    tempK = emaK * tempReal;
    newMA = held + tempK;
    held = emaBackK * tempReal;
    newMA = fma(emaBeta2, backMA, newMA);
    backMA = prevMA;
    prevMA = newMA;
    today += 1;
    trailingIdx += 1;
    outReal[((outIdx++ * outStride) | 0)] = prevMA;
  }
  outNBElement.value = outIdx;
  const cap_trailingIdx = today - trailingIdx;
  if (cap_trailingIdx < 0 || cap_trailingIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inReal = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inReal.set(inReal.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  sp.backMA = backMA;
  sp.emaBeta2 = emaBeta2;
  sp.held = held;
  sp.emaK = emaK;
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function zlemaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): ZlemaStream {
  const sp = ZlemaStream.of();
  const retCode = zlemaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ZLEMA openAndFill', inReal.length, startIdx, zlemaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && zlemaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ZLEMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ZLEMA openAndFill', retCode);
}

/** @internal */
export function zlemaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): ZlemaStream {
  const sp = ZlemaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = zlemaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = optInTimePeriod === 1 ? 0 : Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ZLEMA open', inReal.length, startIdx, zlemaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && zlemaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ZLEMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ZLEMA open', retCode);
}

/** @internal */
export function zlemaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): ZlemaStream {
  optInTimePeriod = requireInt32('ZLEMA open', 'timePeriod', optInTimePeriod);
  requireArgument('ZLEMA open', 'real', inReal);
  requireHistory('ZLEMA open', 'real', inReal.length);
  return zlemaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function zlemaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): ZlemaStream {
  optInTimePeriod = requireInt32('ZLEMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ZLEMA openAndFill', 'real', inReal);
  requireHistory('ZLEMA openAndFill', 'real', inReal.length);
  const guardLookback = zlemaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ZLEMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ZLEMA openAndFill', inReal.length, guardLookback);
  requireOutput('ZLEMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ZLEMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ZLEMA openAndFill', 'outReal', 'real');
  }
  return zlemaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ZLEMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link zlema} there.
 *
 * @param real - Warm-up history. Source price series, close by convention.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link ZlemaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `zlemaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { zlemaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = zlemaOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function zlemaOpen(real: ArrayLike<number>, options?: ZlemaOptions): ZlemaStream {
  const o = zlemaOptionsOf('ZLEMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ZLEMA open', o.core);
  return zlemaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link zlemaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link zlema}.
 *
 * @param real - Warm-up history. Source price series, close by convention.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link ZlemaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link zlema} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `zlemaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { zlemaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = zlemaOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function zlemaOpenAndFill(real: ArrayLike<number>, options?: ZlemaOptions): ZlemaResult & { stream: ZlemaStream } {
  const o = zlemaOptionsOf('ZLEMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ZLEMA openAndFill', o.core);
  const capacity = fillCapacity(zlemaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = zlemaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function zlemaStepTape(sp: ZlemaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let tempReal = 2.0 * inReal - tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask];
  let tempK = sp.emaK * tempReal;
  let newMA = sp.held + tempK;
  sp.held = (1.0 - sp.emaBeta2 - sp.emaK) * tempReal;
  newMA = fma(sp.emaBeta2, sp.backMA, newMA);
  sp.backMA = sp.cur_outReal;
  sp.cur_outReal = newMA;
  sp.left--;
  return sp.cur_outReal;
}

/** @internal */
export function zlemaPeekTape(sp: ZlemaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let tempReal = 0;
  let tempK = 0;
  let newMA = 0;
  let backMA = sp.backMA;
  let cur_outReal = 0;
  let held = sp.held;
  let pkSlot0 = -1;
  let pkVal0 = 0;
  pkSlot0 = tapeBase & tapeMask;
  pkVal0 = inReal;
  tempReal = 2.0 * inReal - ((((tapeBase - sp.ringCap_trailingIdx) & tapeMask) !== pkSlot0) ? tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask] : pkVal0);
  tempK = sp.emaK * tempReal;
  newMA = held + tempK;
  newMA = fma(sp.emaBeta2, backMA, newMA);
  cur_outReal = newMA;
  return cur_outReal;
}

/** @internal */
export function zlemaTapeDetach(sp: ZlemaStream): number {
  let reach = 0;
  sp.ring_trailingIdx_inReal = new Float64Array(0);
  if (sp.ringCap_trailingIdx > reach) {
    reach = sp.ringCap_trailingIdx;
  }
  return reach;
}
