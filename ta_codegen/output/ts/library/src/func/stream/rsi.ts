// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, rsiLookbackPositional, rsiOptionsOf } from '../shared/rsi.ts';
import type { RsiOptions, RsiResult } from '../shared/rsi.ts';
import type { rsi } from '../batch/rsi.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live RSI stream: one value per closed bar, bit-identical to {@link rsi} over
 * the same series. Open it with {@link rsiOpen} or {@link rsiOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/rsi](https://ta-lib.org/functions/rsi).
 */
export class RsiStream {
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
  static of(): RsiStream {
    return new RsiStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link rsi} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('RSI advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Price series (typically close)
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +rsiUpdateEvent(this, real);
    }
    const tempValue2 = real - this.prevValue;
    const gainDelta: number = tempValue2 > 0.0 ? tempValue2 : 0.0;
    this.prevValue = real;
    const prevGain = this.prevGain * this.kept + gainDelta;
    this.prevGain = prevGain;
    const prevLoss = this.prevLoss * this.kept + (gainDelta - tempValue2);
    this.prevLoss = prevLoss;
    const tempValue1 = prevGain + prevLoss;
    const answer: number = tempValue1 >= 2.2250738585072014e-308 ? 100.0 * (prevGain / tempValue1) : 50.0;
    this.cur_outReal = answer;
    this.left = (left - 1) | 0;
    return answer;
  }

  /** @internal */
  step(real: number): number {
    const tempValue2 = real - this.prevValue;
    const gainDelta: number = tempValue2 > 0.0 ? tempValue2 : 0.0;
    this.prevValue = real;
    const prevGain = this.prevGain * this.kept + gainDelta;
    this.prevGain = prevGain;
    const prevLoss = this.prevLoss * this.kept + (gainDelta - tempValue2);
    this.prevLoss = prevLoss;
    const tempValue1 = prevGain + prevLoss;
    const answer: number = tempValue1 >= 2.2250738585072014e-308 ? 100.0 * (prevGain / tempValue1) : 50.0;
    this.cur_outReal = answer;
    return answer;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Price series (typically close)
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('RSI peek', 'real');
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
      cur_outReal = 100.0 * (prevGain / tempValue1);
    } else {
      cur_outReal = 50.0;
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
  clone(): RsiStream {
    const c = new RsiStream();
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

function rsiUpdateEvent(sp: RsiStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('RSI update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('RSI update', 'real');
  }
  rsiStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function rsiStepImpl(sp: RsiStream, inReal: number): void {
  const tempValue2 = inReal - sp.prevValue;
  const gainDelta: number = tempValue2 > 0.0 ? tempValue2 : 0.0;
  sp.prevValue = inReal;
  const prevGain = sp.prevGain * sp.kept + gainDelta;
  sp.prevGain = prevGain;
  const prevLoss = sp.prevLoss * sp.kept + (gainDelta - tempValue2);
  sp.prevLoss = prevLoss;
  const tempValue1 = prevGain + prevLoss;
  if (tempValue1 >= 2.2250738585072014e-308) {
    sp.cur_outReal = 100.0 * (prevGain / tempValue1);
  } else {
    sp.cur_outReal = 50.0;
  }
}

function rsiOpenImpl(
  sp: RsiStream,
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
  /* The following algorithm is base on the original
   * work from Wilder's and shall represent the
   * original idea behind the classic RSI.
   */
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackTotal = rsiLookbackPositional(optInTimePeriod, core);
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
  today = today + 1;
  for (i = optInTimePeriod; i > 0; i -= 1) {
    price = inReal[today];
    today = today + 1;
    tempValue2 = price - prevValue;
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    prevValue = price;
    prevGain += gainDelta;
    prevLoss += gainDelta - tempValue2;
  }
  /* Subsequent prevLoss and prevGain are smoothed
   * using the previous values (Wilder's approach).
   *  1) Multiply the previous by (period-1)/period.
   *  2) Add today's gain to one accumulator and today's loss to the other,
   *     both unconditionally: gainDelta - tempValue2 is the exact loss delta
   *     for every finite tempValue2, so no branch on a 50/50 predicate.
   * Both sums stay without Wilder's 1/period, which cancels in the ratio.
   * Keep the gain select ahead of every store to the carried state: a stream
   * step that reads a sum back after the select pays a store-to-load round
   * trip per bar.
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
   *
   * A zero total is 0/0, no gain against no loss, so it answers the neutral
   * 50 (issue #480). Keep it apart from the one-sided cases, which are 0 and
   * 100 and reach the division.
   */
  if (today > startIdx) {
    tempValue1 = prevGain + prevLoss;
    if (tempValue1 >= 2.2250738585072014e-308) {
      outReal[((outIdx * outStride) | 0)] = 100.0 * (prevGain / tempValue1);
      outIdx = outIdx + 1;
    } else {
      outReal[((outIdx * outStride) | 0)] = 50.0;
      outIdx = outIdx + 1;
    }
  } else {
    /* Skip the unstable period. Do the processing
     * but do not write it in the output.
     */
    while (today < startIdx) {
      price = inReal[today];
      tempValue2 = price - prevValue;
      gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
      prevValue = price;
      heldLoss = prevLoss * kept;
      heldGain = prevGain * kept;
      prevGain = heldGain + gainDelta;
      prevLoss = heldLoss + (gainDelta - tempValue2);
      today = today + 1;
    }
  }
  /* Unstable period skipped... now continue
   * processing if needed.
   */
  while (today <= endIdx) {
    price = inReal[today];
    today = today + 1;
    tempValue2 = price - prevValue;
    gainDelta = (tempValue2 > 0.0) ? tempValue2 : 0.0;
    prevValue = price;
    heldLoss = prevLoss * kept;
    heldGain = prevGain * kept;
    prevGain = heldGain + gainDelta;
    prevLoss = heldLoss + (gainDelta - tempValue2);
    tempValue1 = prevGain + prevLoss;
    if (tempValue1 >= 2.2250738585072014e-308) {
      outReal[((outIdx * outStride) | 0)] = 100.0 * (prevGain / tempValue1);
      outIdx = outIdx + 1;
    } else {
      outReal[((outIdx * outStride) | 0)] = 50.0;
      outIdx = outIdx + 1;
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
export function rsiOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RsiStream {
  const sp = RsiStream.of();
  const retCode = rsiOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RSI openAndFill', inReal.length, startIdx, rsiLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rsiLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('RSI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('RSI openAndFill', retCode);
}

/** @internal */
export function rsiOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): RsiStream {
  const sp = RsiStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = rsiOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RSI open', inReal.length, startIdx, rsiLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rsiLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('RSI open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('RSI open', retCode);
}

/** @internal */
export function rsiOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): RsiStream {
  optInTimePeriod = requireInt32('RSI open', 'timePeriod', optInTimePeriod);
  requireArgument('RSI open', 'real', inReal);
  requireHistory('RSI open', 'real', inReal.length);
  return rsiOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function rsiOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): RsiStream {
  optInTimePeriod = requireInt32('RSI openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('RSI openAndFill', 'real', inReal);
  requireHistory('RSI openAndFill', 'real', inReal.length);
  const guardLookback = rsiLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('RSI openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('RSI openAndFill', inReal.length, guardLookback);
  requireOutput('RSI openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('RSI openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('RSI openAndFill', 'outReal', 'real');
  }
  return rsiOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live RSI stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link rsi} there.
 *
 * @param real - Warm-up history. Price series (typically close)
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RsiOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rsiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { rsiOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = rsiOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function rsiOpen(real: ArrayLike<number>, options?: RsiOptions): RsiStream {
  const o = rsiOptionsOf('RSI open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RSI open', o.core);
  return rsiOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link rsiOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link rsi}.
 *
 * @param real - Warm-up history. Price series (typically close)
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link RsiOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link rsi} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rsiLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { rsiOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = rsiOpenAndFill(series, { timePeriod: 14 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function rsiOpenAndFill(real: ArrayLike<number>, options?: RsiOptions): RsiResult & { stream: RsiStream } {
  const o = rsiOptionsOf('RSI openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RSI openAndFill', o.core);
  const capacity = fillCapacity(rsiLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = rsiOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
