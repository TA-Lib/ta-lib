// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, mcgdLookbackPositional, mcgdOptionsOf } from '../shared/mcgd.ts';
import type { McgdOptions, McgdResult } from '../shared/mcgd.ts';
import type { mcgd } from '../batch/mcgd.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live MCGD stream: one value per closed bar, bit-identical to {@link mcgd} over
 * the same series. Open it with {@link mcgdOpen} or {@link mcgdOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/mcgd](https://ta-lib.org/functions/mcgd).
 */
export class McgdStream {
  /** @internal */
  prevMD: number = 0;
  /** @internal */
  period: number = 0;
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
  static of(): McgdStream {
    return new McgdStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link mcgd} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('MCGD advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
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
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +mcgdUpdateEvent(this, real);
    }
    const prevMD = this.prevMD;
    const ratio = real / prevMD;
    const term = ratio * ratio;
    const tempMD = prevMD + (real - prevMD) / (this.period * (term * term));
    if (Number.isFinite(tempMD)) {
      this.prevMD = tempMD;
    }
    const cur_outReal = this.prevMD;
    this.cur_outReal = cur_outReal;
    this.left = (left - 1) | 0;
    return cur_outReal;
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
      throw nonFiniteBar('MCGD peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let tempMD = 0;
    let tempReal = 0;
    let ratio = 0;
    let cur_outReal = 0;
    let prevMD = sp.prevMD;
    tempReal = inReal;
    ratio = tempReal / prevMD;
    tempMD = prevMD + (tempReal - prevMD) / (sp.period * (ratio * ratio * (ratio * ratio)));
    if ((Number.isFinite(tempMD))) {
      prevMD = tempMD;
    }
    cur_outReal = prevMD;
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
  clone(): McgdStream {
    const c = new McgdStream();
    c.prevMD = this.prevMD;
    c.period = this.period;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function mcgdUpdateEvent(sp: McgdStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('MCGD update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('MCGD update', 'real');
  }
  mcgdStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function mcgdStepImpl(sp: McgdStream, inReal: number): void {
  const prevMD = sp.prevMD;
  const ratio = inReal / prevMD;
  const term = ratio * ratio;
  const tempMD = prevMD + (inReal - prevMD) / (sp.period * (term * term));
  if (Number.isFinite(tempMD)) {
    sp.prevMD = tempMD;
  }
  sp.cur_outReal = sp.prevMD;
}

function mcgdOpenImpl(
  sp: McgdStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  let outIdx = 0;
  let today = 0;
  let lookbackTotal = 0;
  let nbMCGD = 0;
  let prevMD = 0;
  let tempMD = 0;
  let tempReal = 0;
  let ratio = 0;
  let period = 0;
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
  lookbackTotal = mcgdLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  period = optInTimePeriod;
  /* Keep the denominator free of pow(): a transcendental would break the
   * four languages' bit-identity.
   *
   * A step whose value is not finite (a zero price, a zero line meeting a
   * zero price, or a price so small against the line that the step
   * overflows) holds the previous value, since every later bar reads it.
   */
  today = startIdx - lookbackTotal;
  prevMD = inReal[today];
  today += 1;
  i = lookbackTotal;
  while (i !== 0) {
    tempReal = inReal[today];
    ratio = tempReal / prevMD;
    tempMD = prevMD + (tempReal - prevMD) / (period * (ratio * ratio * (ratio * ratio)));
    if ((Number.isFinite(tempMD))) {
      prevMD = tempMD;
    }
    today += 1;
    i -= 1;
  }
  outIdx = 1;
  outReal[((0 * outStride) | 0)] = prevMD;
  nbMCGD = endIdx - startIdx;
  while (nbMCGD !== 0) {
    tempReal = inReal[today];
    ratio = tempReal / prevMD;
    tempMD = prevMD + (tempReal - prevMD) / (period * (ratio * ratio * (ratio * ratio)));
    if ((Number.isFinite(tempMD))) {
      prevMD = tempMD;
    }
    outReal[((outIdx++ * outStride) | 0)] = prevMD;
    today += 1;
    nbMCGD -= 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.prevMD = prevMD;
  sp.period = period;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function mcgdOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): McgdStream {
  const sp = McgdStream.of();
  const retCode = mcgdOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MCGD openAndFill', inReal.length, startIdx, mcgdLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && mcgdLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MCGD openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MCGD openAndFill', retCode);
}

/** @internal */
export function mcgdOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): McgdStream {
  const sp = McgdStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = mcgdOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MCGD open', inReal.length, startIdx, mcgdLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && mcgdLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('MCGD open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('MCGD open', retCode);
}

/** @internal */
export function mcgdOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): McgdStream {
  optInTimePeriod = requireInt32('MCGD open', 'timePeriod', optInTimePeriod);
  requireArgument('MCGD open', 'real', inReal);
  requireHistory('MCGD open', 'real', inReal.length);
  return mcgdOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function mcgdOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): McgdStream {
  optInTimePeriod = requireInt32('MCGD openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('MCGD openAndFill', 'real', inReal);
  requireHistory('MCGD openAndFill', 'real', inReal.length);
  const guardLookback = mcgdLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('MCGD openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('MCGD openAndFill', inReal.length, guardLookback);
  requireOutput('MCGD openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MCGD openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('MCGD openAndFill', 'outReal', 'real');
  }
  return mcgdOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live MCGD stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link mcgd} there.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link McgdOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `mcgdLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { mcgdOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = mcgdOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function mcgdOpen(real: ArrayLike<number>, options?: McgdOptions): McgdStream {
  const o = mcgdOptionsOf('MCGD open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MCGD open', o.core);
  return mcgdOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link mcgdOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link mcgd}.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link McgdOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link mcgd} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `mcgdLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { mcgdOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = mcgdOpenAndFill(series, { timePeriod: 14 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function mcgdOpenAndFill(real: ArrayLike<number>, options?: McgdOptions): McgdResult & { stream: McgdStream } {
  const o = mcgdOptionsOf('MCGD openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('MCGD openAndFill', o.core);
  const capacity = fillCapacity(mcgdLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = mcgdOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
