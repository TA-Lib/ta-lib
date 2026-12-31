// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, cmoLookbackPositional, cmoOptionsOf } from '../shared/cmo.ts';
import type { CmoOptions, CmoResult } from '../shared/cmo.ts';
import type { cmo } from '../batch/cmo.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live CMO stream: one value per closed bar, bit-identical to {@link cmo} over
 * the same series. Open it with {@link cmoOpen} or {@link cmoOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/cmo](https://ta-lib.org/functions/cmo).
 */
export class CmoStream {
  /** @internal */
  prevGain: number = 0;
  /** @internal */
  prevLoss: number = 0;
  /** @internal */
  kept: number = 0;
  /** @internal */
  prevValue: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): CmoStream {
    return new CmoStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link cmo} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('CMO advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Source price/value series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +cmoUpdateEvent(this, real);
    }
    const tempValue2 = real - this.prevValue;
    this.prevValue = real;
    const gainDelta: number = tempValue2 > 0.0 ? tempValue2 : 0.0;
    const prevGain = this.prevGain * this.kept + gainDelta;
    this.prevGain = prevGain;
    const prevLoss = this.prevLoss * this.kept + (gainDelta - tempValue2);
    this.prevLoss = prevLoss;
    const tempValue1 = prevGain + prevLoss;
    const answer: number = tempValue1 >= 2.2250738585072014e-308 ? 100.0 * ((prevGain - prevLoss) / tempValue1) : 0.0;
    this.cur_outReal = answer;
    this.left = (left - 1) | 0;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Source price/value series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('CMO peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let gainDelta = 0;
    let price = 0;
    let tempValue1 = 0;
    let tempValue2 = 0;
    let heldGain = 0;
    let heldLoss = 0;
    let cur_outReal = 0;
    let prevGain = sp.prevGain;
    let prevLoss = sp.prevLoss;
    let prevValue = sp.prevValue;
    price = inReal;
    tempValue2 = price - prevValue;
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    heldLoss = prevLoss * sp.kept;
    heldGain = prevGain * sp.kept;
    prevGain = heldGain + gainDelta;
    prevLoss = heldLoss + (gainDelta - tempValue2);
    tempValue1 = prevGain + prevLoss;
    if (tempValue1 >= 2.2250738585072014e-308) {
      cur_outReal = 100.0 * ((prevGain - prevLoss) / tempValue1);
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
   * copied and sub-streams cloned.
   *
   * @returns A stream at the same bar.
   */
  clone(): CmoStream {
    const c = new CmoStream();
    c.prevGain = this.prevGain;
    c.prevLoss = this.prevLoss;
    c.kept = this.kept;
    c.prevValue = this.prevValue;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function cmoUpdateEvent(sp: CmoStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('CMO update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('CMO update', 'real');
  }
  cmoStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function cmoStepImpl(sp: CmoStream, inReal: number): void {
  const tempValue2 = inReal - sp.prevValue;
  sp.prevValue = inReal;
  const gainDelta: number = tempValue2 > 0.0 ? tempValue2 : 0.0;
  const prevGain = sp.prevGain * sp.kept + gainDelta;
  sp.prevGain = prevGain;
  const prevLoss = sp.prevLoss * sp.kept + (gainDelta - tempValue2);
  sp.prevLoss = prevLoss;
  const tempValue1 = prevGain + prevLoss;
  if (tempValue1 >= 2.2250738585072014e-308) {
    sp.cur_outReal = 100.0 * ((prevGain - prevLoss) / tempValue1);
  } else {
    sp.cur_outReal = 0.0;
  }
}

function cmoOpenImpl(
  sp: CmoStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let i = 0;
  let gainDelta = 0;
  let prevGain = 0;
  let prevLoss = 0;
  let kept = 0;
  let prevValue = 0;
  let price = 0;
  let tempValue1 = 0;
  let tempValue2 = 0;
  let heldGain = 0;
  let heldLoss = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackTotal = cmoLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outIdx = 0;
  /* Index into the output. */
  kept = (optInTimePeriod - 1) / optInTimePeriod;
  /* Accumulate the gains and the losses of the initial period. */
  today = startIdx - lookbackTotal;
  prevValue = inReal[today];
  prevGain = 0.0;
  prevLoss = 0.0;
  today += 1;
  for (i = optInTimePeriod; i > 0; i -= 1) {
    price = inReal[today++];
    tempValue2 = price - prevValue;
    prevValue = price;
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    prevGain += gainDelta;
    prevLoss += gainDelta - tempValue2;
  }
  /* Subsequent prevLoss and prevGain are smoothed
   * using the previous values (Wilder's approach):
   *    prev = prev * (period-1)/period + today
   * Both sums stay without his 1/period, which cancels in the ratio.
   * gainDelta - tempValue2 is the exact loss delta for every finite
   * tempValue2, so both accumulators step without a branch.
   */
  /* Often documentation present the RSI calculation as follow:
   *    RSI = 100 - (100 / 1 + (prevGain/prevLoss))
   *
   * The following is equivalent:
   *    RSI = 100 * (prevGain/(prevGain+prevLoss))
   *
   * The second equation is used here for speed optimization.
   *
   * prevGain+prevLoss is tested against the smallest normal double, never a
   * fixed band: a gain carries the quote unit, so a constant put against it
   * zeroes a healthy oscillator for an instrument quoted below it (issue
   * #253). Not against 0 either: in a flat run both only decay, and on their
   * subnormal floor the quotient is rounding noise.
   */
  if (today > startIdx) {
    tempValue1 = prevGain + prevLoss;
    if (tempValue1 >= 2.2250738585072014e-308) {
      outReal[((outIdx++ * outStride) | 0)] = 100.0 * ((prevGain - prevLoss) / tempValue1);
    } else {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    }
  } else {
    /* Skip the unstable period. Do the processing
     * but do not write it in the output.
     */
    while (today < startIdx) {
      price = inReal[today];
      tempValue2 = price - prevValue;
      prevValue = price;
      gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
      heldLoss = prevLoss * kept;
      heldGain = prevGain * kept;
      prevGain = heldGain + gainDelta;
      prevLoss = heldLoss + (gainDelta - tempValue2);
      today += 1;
    }
  }
  /* Unstable period skipped... now continue
   * processing if needed.
   */
  while (today <= endIdx) {
    price = inReal[today++];
    tempValue2 = price - prevValue;
    prevValue = price;
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    heldLoss = prevLoss * kept;
    heldGain = prevGain * kept;
    prevGain = heldGain + gainDelta;
    prevLoss = heldLoss + (gainDelta - tempValue2);
    tempValue1 = prevGain + prevLoss;
    if (tempValue1 >= 2.2250738585072014e-308) {
      outReal[((outIdx++ * outStride) | 0)] = 100.0 * ((prevGain - prevLoss) / tempValue1);
    } else {
      outReal[((outIdx++ * outStride) | 0)] = 0.0;
    }
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.prevGain = prevGain;
  sp.prevLoss = prevLoss;
  sp.kept = kept;
  sp.prevValue = prevValue;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function cmoOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): CmoStream {
  const sp = CmoStream.of();
  const retCode = cmoOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CMO openAndFill', inReal.length, startIdx, cmoLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && cmoLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('CMO openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('CMO openAndFill', retCode);
}

/** @internal */
export function cmoOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): CmoStream {
  const sp = CmoStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = cmoOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('CMO open', inReal.length, startIdx, cmoLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && cmoLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('CMO open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('CMO open', retCode);
}

/** @internal */
export function cmoOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): CmoStream {
  optInTimePeriod = requireInt32('CMO open', 'timePeriod', optInTimePeriod);
  requireArgument('CMO open', 'real', inReal);
  requireHistory('CMO open', 'real', inReal.length);
  return cmoOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function cmoOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): CmoStream {
  optInTimePeriod = requireInt32('CMO openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('CMO openAndFill', 'real', inReal);
  requireHistory('CMO openAndFill', 'real', inReal.length);
  const guardLookback = cmoLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('CMO openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('CMO openAndFill', inReal.length, guardLookback);
  requireOutput('CMO openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('CMO openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('CMO openAndFill', 'outReal', 'real');
  }
  return cmoOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live CMO stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link cmo} there.
 *
 * @param real - Warm-up history. Source price/value series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link CmoOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cmoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { cmoOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = cmoOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function cmoOpen(real: ArrayLike<number>, options?: CmoOptions): CmoStream {
  const o = cmoOptionsOf('CMO open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CMO open', o.core);
  return cmoOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link cmoOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link cmo}.
 *
 * @param real - Warm-up history. Source price/value series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link CmoOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link cmo} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `cmoLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { cmoOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = cmoOpenAndFill(series, { timePeriod: 14 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function cmoOpenAndFill(real: ArrayLike<number>, options?: CmoOptions): CmoResult & { stream: CmoStream } {
  const o = cmoOptionsOf('CMO openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('CMO openAndFill', o.core);
  const capacity = fillCapacity(cmoLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = cmoOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
