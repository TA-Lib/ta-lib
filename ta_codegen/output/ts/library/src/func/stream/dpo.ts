// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, dpoLookbackPositional, dpoOptionsOf } from '../shared/dpo.ts';
import type { DpoOptions, DpoResult } from '../shared/dpo.ts';
import type { dpo } from '../batch/dpo.ts';

/**** Streaming API *****/

/* Using dpo_ALT1 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live DPO stream: one value per closed bar, bit-identical to {@link dpo} over
 * the same series. Open it with {@link dpoOpen} or {@link dpoOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/dpo](https://ta-lib.org/functions/dpo).
 */
export class DpoStream {
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  periodTotal: number = 0;
  /** @internal */
  smaLookback: number = 0;
  /** @internal */
  resumIntervalMask: number = 0;
  /** @internal */
  advancedCount: number = 0;
  /** @internal */
  ringPos_dispIdx: number = 0;
  /** @internal */
  ringCap_dispIdx: number = 0;
  /** @internal */
  ring_dispIdx_inReal: Float64Array = new Float64Array(1);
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
  static of(): DpoStream {
    return new DpoStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link dpo} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('DPO advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
   * @param real - The bar's `real` value: Source price/value series, canonically the
   *   close.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +dpoUpdateEvent(this, real);
    }
    const ring_trailingIdx_inReal = this.ring_trailingIdx_inReal;
    const sum = this.periodTotal + (real - ring_trailingIdx_inReal[this.ringPos_trailingIdx]);
    this.periodTotal = sum;
    const ring_dispIdx_inReal = this.ring_dispIdx_inReal;
    const cur_outReal = ring_dispIdx_inReal[this.ringPos_dispIdx] - sum / this.optInTimePeriod;
    this.cur_outReal = cur_outReal;
    const ringPosL_dispIdx = this.ringPos_dispIdx;
    ring_dispIdx_inReal[ringPosL_dispIdx] = real;
    const ringPosL_dispIdx2 = ringPosL_dispIdx + 1;
    this.ringPos_dispIdx = ringPosL_dispIdx2 & ((ringPosL_dispIdx2 - this.ringCap_dispIdx) >> 31);
    const ringPosL_trailingIdx = this.ringPos_trailingIdx;
    ring_trailingIdx_inReal[ringPosL_trailingIdx] = real;
    const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
    this.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - this.ringCap_trailingIdx) >> 31);
    this.left = (left - 1) | 0;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price/value series, canonically the
   *   close.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('DPO peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let sum = 0;
    let cur_outReal = 0;
    let periodTotal = sp.periodTotal;
    sum = periodTotal + (inReal - sp.ring_trailingIdx_inReal[sp.ringPos_trailingIdx]);
    cur_outReal = sp.ring_dispIdx_inReal[sp.ringPos_dispIdx] - sum / sp.optInTimePeriod;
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
  clone(): DpoStream {
    const c = new DpoStream();
    c.optInTimePeriod = this.optInTimePeriod;
    c.periodTotal = this.periodTotal;
    c.smaLookback = this.smaLookback;
    c.resumIntervalMask = this.resumIntervalMask;
    c.advancedCount = this.advancedCount;
    c.ringPos_dispIdx = this.ringPos_dispIdx;
    c.ringCap_dispIdx = this.ringCap_dispIdx;
    c.ring_dispIdx_inReal = this.ring_dispIdx_inReal.slice();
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

function dpoRunEvents(sp: DpoStream): void {
  const count = sp.nextEvent - sp.left;
  let nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  if (((count - sp.advancedCount) & sp.resumIntervalMask) === 0) {
    sp.periodTotal = dpoRefresh(sp);
  }
  const next = count + ((sp.advancedCount - count - 1) & sp.resumIntervalMask);
  if (next < nextEvent) {
    nextEvent = next;
  }
  sp.nextEvent = nextEvent;
  sp.left = nextEvent - count;
}

function dpoUpdateEvent(sp: DpoStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('DPO update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('DPO update', 'real');
  }
  dpoStepImpl(sp, real);
  sp.left--;
  dpoRunEvents(sp);
  return sp.cur_outReal;
}

function dpoRefresh(sp: DpoStream): number {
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
  for (j = sp.smaLookback; j >= 1; j -= 1) {
    tempReal = t0 + sp.ring_trailingIdx_inReal[(sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j >= sp.ringCap_trailingIdx) ? sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j - sp.ringCap_trailingIdx : sp.ringPos_trailingIdx + sp.ringCap_trailingIdx - j];
    t0 = t1;
    t1 = t2;
    t2 = t3;
    t3 = tempReal;
  }
  return t0 + t1 + (t2 + t3);
}

function dpoStepImpl(sp: DpoStream, inReal: number): void {
  const ring_trailingIdx_inReal = sp.ring_trailingIdx_inReal;
  const sum = sp.periodTotal + (inReal - ring_trailingIdx_inReal[sp.ringPos_trailingIdx]);
  sp.periodTotal = sum;
  const ring_dispIdx_inReal = sp.ring_dispIdx_inReal;
  const cur_outReal = ring_dispIdx_inReal[sp.ringPos_dispIdx] - sum / sp.optInTimePeriod;
  sp.cur_outReal = cur_outReal;
  const ringPosL_dispIdx = sp.ringPos_dispIdx;
  ring_dispIdx_inReal[ringPosL_dispIdx] = inReal;
  const ringPosL_dispIdx2 = ringPosL_dispIdx + 1;
  sp.ringPos_dispIdx = ringPosL_dispIdx2 & ((ringPosL_dispIdx2 - sp.ringCap_dispIdx) >> 31);
  const ringPosL_trailingIdx = sp.ringPos_trailingIdx;
  ring_trailingIdx_inReal[ringPosL_trailingIdx] = inReal;
  const ringPosL_trailingIdx2 = ringPosL_trailingIdx + 1;
  sp.ringPos_trailingIdx = ringPosL_trailingIdx2 & ((ringPosL_trailingIdx2 - sp.ringCap_trailingIdx) >> 31);
}

function dpoOpenImpl(
  sp: DpoStream,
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
  let outIdx = 0;
  let trailingIdx = 0;
  let dispIdx = 0;
  let lookbackTotal = 0;
  let smaLookback = 0;
  let resumInterval = 0;
  let barsUntilResum = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookbackTotal = dpoLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  smaLookback = optInTimePeriod - 1;
  resumInterval = 4096;
  while (resumInterval < ((32 * optInTimePeriod) | 0)) {
    resumInterval <<= 1;
  }
  periodTotal = 0.0;
  trailingIdx = startIdx - smaLookback;
  dispIdx = startIdx - (((optInTimePeriod / 2) | 0) + 1);
  i = trailingIdx;
  while (i <= startIdx) {
    periodTotal += inReal[i];
    i = i + 1;
  }
  outIdx = 0;
  outReal[((outIdx * outStride) | 0)] = inReal[dispIdx] - periodTotal / optInTimePeriod;
  dispIdx += 1;
  outIdx += 1;
  barsUntilResum = resumInterval;
  /* sma.c's stream: the leaving value read at its step, the re-sum from the
   * bars before i.
   */
  while (i <= endIdx) {
    barsUntilResum -= 1;
    if (barsUntilResum <= 0) {
      barsUntilResum = resumInterval;
      t0 = 0.0;
      t1 = 0.0;
      t2 = 0.0;
      t3 = inReal[trailingIdx];
      for (j = i - smaLookback; j < i; j += 1) {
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
    i = i + 1;
    trailingIdx = trailingIdx + 1;
    outReal[((outIdx * outStride) | 0)] = inReal[dispIdx] - sum / optInTimePeriod;
    dispIdx += 1;
    outIdx += 1;
  }
  outNBElement.value = outIdx;
  outBegIdx.value = startIdx;
  const cap_dispIdx = i - dispIdx;
  if (cap_dispIdx < 1 || cap_dispIdx > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_dispIdx = cap_dispIdx > 0 ? cap_dispIdx : 1;
  const capRing_dispIdx_inReal = new Float64Array(allocN_dispIdx);
  capRing_dispIdx_inReal.set(inReal.subarray(historyLen - cap_dispIdx, historyLen), 0);
  const cap_trailingIdx = i - trailingIdx;
  if (cap_trailingIdx < 1 || cap_trailingIdx > historyLen || cap_trailingIdx < smaLookback) {
    return RetCode.INTERNAL_ERROR;
  }
  const allocN_trailingIdx = cap_trailingIdx > 0 ? cap_trailingIdx : 1;
  const capRing_trailingIdx_inReal = new Float64Array(allocN_trailingIdx);
  capRing_trailingIdx_inReal.set(inReal.subarray(historyLen - cap_trailingIdx, historyLen), 0);
  sp.optInTimePeriod = optInTimePeriod;
  sp.periodTotal = periodTotal;
  sp.smaLookback = smaLookback;
  sp.resumIntervalMask = (resumInterval - 1) | 0;
  sp.advancedCount = 0;
  sp.ringPos_dispIdx = 0;
  sp.ringCap_dispIdx = cap_dispIdx;
  sp.ring_dispIdx_inReal = capRing_dispIdx_inReal;
  sp.ringPos_trailingIdx = 0;
  sp.ringCap_trailingIdx = cap_trailingIdx;
  sp.ring_trailingIdx_inReal = capRing_trailingIdx_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function dpoOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): DpoStream {
  const sp = DpoStream.of();
  const retCode = dpoOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    dpoRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DPO openAndFill', inReal.length, startIdx, dpoLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && dpoLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('DPO openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('DPO openAndFill', retCode);
}

/** @internal */
export function dpoOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): DpoStream {
  const sp = DpoStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = dpoOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    dpoRunEvents(sp);
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('DPO open', inReal.length, startIdx, dpoLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && dpoLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('DPO open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('DPO open', retCode);
}

/** @internal */
export function dpoOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): DpoStream {
  optInTimePeriod = requireInt32('DPO open', 'timePeriod', optInTimePeriod);
  requireArgument('DPO open', 'real', inReal);
  requireHistory('DPO open', 'real', inReal.length);
  return dpoOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function dpoOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): DpoStream {
  optInTimePeriod = requireInt32('DPO openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('DPO openAndFill', 'real', inReal);
  requireHistory('DPO openAndFill', 'real', inReal.length);
  const guardLookback = dpoLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('DPO openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('DPO openAndFill', inReal.length, guardLookback);
  requireOutput('DPO openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('DPO openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('DPO openAndFill', 'outReal', 'real');
  }
  return dpoOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live DPO stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link dpo} there.
 *
 * @param real - Warm-up history. Source price/value series, canonically the close.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link DpoOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `dpoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { dpoOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = dpoOpen(series, { timePeriod: 20 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function dpoOpen(real: ArrayLike<number>, options?: DpoOptions): DpoStream {
  const o = dpoOptionsOf('DPO open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DPO open', o.core);
  return dpoOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link dpoOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link dpo}.
 *
 * @param real - Warm-up history. Source price/value series, canonically the close.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link DpoOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link dpo} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `dpoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { dpoOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = dpoOpenAndFill(series, { timePeriod: 20 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function dpoOpenAndFill(real: ArrayLike<number>, options?: DpoOptions): DpoResult & { stream: DpoStream } {
  const o = dpoOptionsOf('DPO openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('DPO openAndFill', o.core);
  const capacity = fillCapacity(dpoLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = dpoOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
