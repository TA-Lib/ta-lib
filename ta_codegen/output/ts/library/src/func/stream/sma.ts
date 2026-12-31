// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, smaLookbackPositional, smaOptionsOf } from '../shared/sma.ts';
import type { SmaOptions, SmaResult } from '../shared/sma.ts';
import type { sma } from '../batch/sma.ts';

/**** Streaming API *****/

/* Using sma_ALT2 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live SMA stream: one value per closed bar, bit-identical to {@link sma} over
 * the same series. Open it with {@link smaOpen} or {@link smaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/sma](https://ta-lib.org/functions/sma).
 */
export class SmaStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  periodTotal: number = 0;
  /** @internal */
  resumIntervalMask: number = 0;
  /** @internal */
  advancedCount: number = 0;
  /** @internal */
  ringPos_trailingIdx: number = 0;
  /** @internal */
  ringCap_trailingIdx: number = 0;
  /** @internal */
  ring_trailingIdx_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  // The count `update` cannot take its fast path at, `left` bars from now: the
  // step to it lands on a re-sum, or it is the ceiling.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): SmaStream {
    return new SmaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link sma} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('SMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.advancedCount++;
    if (this.outRangeBegIdx + this.nextEvent <= Core.INDEX_MAX) {
      this.nextEvent++;
    } else {
      this.left--;
    }
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source series to average.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +smaUpdateEvent(this, real);
    }
    const optInTimePeriod = this.optInTimePeriod;
    let answer = 0;
    if (optInTimePeriod === 1) {
      answer = real;
    } else {
      const ring_trailingIdx_inReal = this.ring_trailingIdx_inReal;
      const sum = this.periodTotal + (real - ring_trailingIdx_inReal[this.ringPos_trailingIdx]);
      this.periodTotal = sum;
      answer = sum / optInTimePeriod;
      const ringPosL_trailingIdx = this.ringPos_trailingIdx;
      ring_trailingIdx_inReal[ringPosL_trailingIdx] = real;
      const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
      this.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - this.ringCap_trailingIdx) >> 31);
    }
    this.cur_outReal = answer;
    this.left = (left - 1) | 0;
    return answer;
  }

  /** @internal */
  step(real: number): number {
    const left = this.left;
    if (left <= 0) {
      return +smaUpdateEvent(this, real);
    }
    const optInTimePeriod = this.optInTimePeriod;
    let answer = 0;
    if (optInTimePeriod === 1) {
      answer = real;
    } else {
      const ring_trailingIdx_inReal = this.ring_trailingIdx_inReal;
      const sum = this.periodTotal + (real - ring_trailingIdx_inReal[this.ringPos_trailingIdx]);
      this.periodTotal = sum;
      answer = sum / optInTimePeriod;
      const ringPosL_trailingIdx = this.ringPos_trailingIdx;
      ring_trailingIdx_inReal[ringPosL_trailingIdx] = real;
      const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
      this.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - this.ringCap_trailingIdx) >> 31);
    }
    this.cur_outReal = answer;
    this.left = (left - 1) | 0;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source series to average.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('SMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let sum = 0;
    let cur_outReal = 0;
    let periodTotal = sp.periodTotal;
    if (sp.optInTimePeriod === 1) {
      cur_outReal = inReal;
      return cur_outReal;
    }
    sum = periodTotal + (inReal - sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx]);
    cur_outReal = sum / sp.optInTimePeriod;
    return cur_outReal;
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
  clone(): SmaStream {
    const c = new SmaStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.periodTotal = this.periodTotal;
    c.resumIntervalMask = this.resumIntervalMask;
    c.advancedCount = this.advancedCount;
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

function smaRunEvents(sp: SmaStream): void {
  const count = sp.nextEvent - sp.left;
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (sp.optInTimePeriod !== 1) {
    if (((count - sp.advancedCount) & sp.resumIntervalMask) === 0) {
      sp.periodTotal = smaRefresh(sp);
    }
    const next = count + ((sp.advancedCount - count - 1) & sp.resumIntervalMask);
    if (next < nextEvent) {
      nextEvent = next;
    }
  }
  sp.nextEvent = nextEvent;
  sp.left = nextEvent - count;
}

function smaUpdateEvent(sp: SmaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('SMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('SMA update', 'real');
  }
  smaStepImpl(sp, real);
  sp.left--;
  smaRunEvents(sp);
  return sp.cur_outReal;
}

function smaRefresh(sp: SmaStream): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  t0 = 0.0;
  t1 = 0.0;
  t2 = 0.0;
  t3 = sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx];
  for (j = (sp.optInTimePeriod - 1); j >= 1; j -= 1) {
    tempReal = t0 + sp.ring_trailingIdx_inReal[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function smaStepImpl(sp: SmaStream, inReal: number): void {
  const optInTimePeriod = sp.optInTimePeriod;
  if (optInTimePeriod === 1) {
    sp.cur_outReal = inReal;
  } else {
    const ring_trailingIdx_inReal = sp.ring_trailingIdx_inReal;
    const sum = sp.periodTotal + (inReal - ring_trailingIdx_inReal[sp.ringPos_trailingIdx]);
    sp.periodTotal = sum;
    sp.cur_outReal = sum / optInTimePeriod;
    const ringPosL_trailingIdx = sp.ringPos_trailingIdx;
    ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
    const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
    sp.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - sp.ringCap_trailingIdx) >> 31);
  }
}

function smaOpenImpl(
  sp: SmaStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let periodTotal = 0;
  let sum = 0;
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let i = 0;
  let j = 0;
  let resumInterval = 0;
  let barsUntilResum = 0;
  let outIdx = 0;
  let trailingIdx = 0;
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
    let fillLb = smaLookbackPositional(optInTimePeriod, core);
    if (startIdx > fillLb) {
      fillLb = startIdx;
    }
    if (historyLen < fillLb + 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    sp.optInTimePeriod = optInTimePeriod;
    sp.periodTotal = 0;
    sp.resumIntervalMask = 0;
    sp.advancedCount = 0;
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
  lookbackTotal = (optInTimePeriod - 1);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  resumInterval = 4096;
  while (resumInterval < ((32 * optInTimePeriod) | 0)) {
    resumInterval <<= 1;
  }
  periodTotal = 0.0;
  trailingIdx = startIdx - lookbackTotal;
  i = trailingIdx;
  while (i <= startIdx) {
    periodTotal += inReal[i];
    i += 1;
  }
  outIdx = 0;
  outReal[((outIdx * outStride) | 0)] = periodTotal / optInTimePeriod;
  outIdx += 1;
  barsUntilResum = resumInterval;
  /* A stream never runs in place: read the leaving value at its step. The
   * re-sum reads only bars before i, which the ring of leaving values
   * already holds: a window that includes i costs the stream a second ring.
   */
  while (i <= endIdx) {
    barsUntilResum -= 1;
    if (barsUntilResum <= 0) {
      barsUntilResum = resumInterval;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = inReal[trailingIdx];
      for (j = i - (optInTimePeriod - 1); j < i; j += 1) {
        tempReal = t0 + inReal[j];
        t0 = t1;
        t1 = t2;
        t2 = t3;
        t3 = tempReal;
      }
      periodTotal = t0 + t1 + (t2 + t3);
    }
    sum = periodTotal + (inReal[i] - inReal[trailingIdx]);
    periodTotal = sum;
    i += 1;
    trailingIdx += 1;
    outReal[((outIdx * outStride) | 0)] = sum / optInTimePeriod;
    outIdx += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const cap_trailingIdx = i - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen || cap_trailingIdx < (optInTimePeriod - 1)) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inReal = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inReal.set(inReal.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.periodTotal = periodTotal;
  sp.resumIntervalMask = (resumInterval - 1) | 0;
  sp.advancedCount = 0;
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function smaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): SmaStream {
  const sp = SmaStream.of();
  const retCode = smaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    smaRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SMA openAndFill', inReal.length, startIdx, smaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && smaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('SMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('SMA openAndFill', retCode);
}

/** @internal */
export function smaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): SmaStream {
  const sp = SmaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = smaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    smaRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('SMA open', inReal.length, startIdx, smaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && smaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('SMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('SMA open', retCode);
}

/** @internal */
export function smaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): SmaStream {
  optInTimePeriod = requireInt32('SMA open', 'timePeriod', optInTimePeriod);
  requireArgument('SMA open', 'real', inReal);
  requireHistory('SMA open', 'real', inReal.length);
  return smaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function smaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): SmaStream {
  optInTimePeriod = requireInt32('SMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('SMA openAndFill', 'real', inReal);
  requireHistory('SMA openAndFill', 'real', inReal.length);
  const guardLookback = smaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('SMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('SMA openAndFill', inReal.length, guardLookback);
  requireOutput('SMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('SMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('SMA openAndFill', 'outReal', 'real');
  }
  return smaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live SMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link sma} there.
 *
 * @param real - Warm-up history. Source series to average.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link SmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `smaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { smaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = smaOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function smaOpen(real: ArrayLike<number>, options?: SmaOptions): SmaStream {
  const o = smaOptionsOf('SMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SMA open', o.core);
  return smaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link smaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link sma}.
 *
 * @param real - Warm-up history. Source series to average.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link SmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link sma} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `smaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { smaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = smaOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function smaOpenAndFill(real: ArrayLike<number>, options?: SmaOptions): SmaResult & { stream: SmaStream } {
  const o = smaOptionsOf('SMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('SMA openAndFill', o.core);
  const capacity = fillCapacity(smaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = smaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function smaStepTape(sp: SmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let sum = sp.periodTotal + (inReal - tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask]);
  sp.periodTotal = sum;
  sp.cur_outReal = sum / sp.optInTimePeriod;
  sp.left--;
  return sp.cur_outReal;
}

/** @internal */
export function smaTapeEvent(sp: SmaStream, tape: Float64Array, tapeBase: number, tapeMask: number): number {
  let tempReal = 0;
  let t0 = 0;
  let t1 = 0;
  let t2 = 0;
  let t3 = 0;
  let j = 0;
  if ((((sp.nextEvent - sp.left) - sp.advancedCount) & sp.resumIntervalMask) === 0) {
    t0 = 0.0;
    t1 = 0.0;
    t2 = 0.0;
    t3 = tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask];
    for (j = (sp.optInTimePeriod - 1); j >= 1; j -= 1) {
      tempReal = t0 + tape[(tapeBase - j) & tapeMask];
      t0 = t1;
      t1 = t2;
      t2 = t3;
      t3 = tempReal;
    }
    sp.periodTotal = t0 + t1 + (t2 + t3);
  }
  const next = (sp.nextEvent - sp.left) + 1;
  return (sp.advancedCount - next) & sp.resumIntervalMask;
}

/** @internal */
export function smaPeekTape(sp: SmaStream, tape: Float64Array, tapeBase: number, tapeMask: number, inReal: number): number {
  let sum = 0;
  let cur_outReal = 0;
  let periodTotal = sp.periodTotal;
  sum = periodTotal + (inReal - tape[(tapeBase - sp.ringCap_trailingIdx) & tapeMask]);
  cur_outReal = sum / sp.optInTimePeriod;
  return cur_outReal;
}

/** @internal */
export function smaTapeDetach(sp: SmaStream): number {
  let reach = 0;
  sp.ring_trailingIdx_inReal = new Float64Array(0);
  if (sp.ringCap_trailingIdx > reach) {
    reach = sp.ringCap_trailingIdx;
  }
  return reach;
}
