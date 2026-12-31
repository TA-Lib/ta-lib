// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { VarStream, varOpenAndFillInternal } from '../stream/var.ts';
import { PARAM_RANGES, stddevLookbackPositional, stddevOptionsOf } from '../shared/stddev.ts';
import type { StddevOptions, StddevResult } from '../shared/stddev.ts';
import type { stddev } from '../batch/stddev.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live STDDEV stream: one value per closed bar, bit-identical to {@link stddev}
 * over the same series. Open it with {@link stddevOpen} or
 * {@link stddevOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/stddev](https://ta-lib.org/functions/stddev).
 */
export class StddevStream {
  /** @internal */
  optInNbDev: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  sub0!: VarStream;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): StddevStream {
    return new StddevStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link stddev} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('STDDEV advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Series to measure dispersion of.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +stddevUpdateEvent(this, real);
    }
    let cur_outReal = this.sub0.step(real);
    const optInNbDev = this.optInNbDev;
    if (optInNbDev !== 1.0) {
      cur_outReal = Math.sqrt(cur_outReal) * optInNbDev;
    } else {
      cur_outReal = Math.sqrt(cur_outReal);
    }
    this.cur_outReal = cur_outReal;
    this.left = (left - 1) | 0;
    return cur_outReal;
  }

  /** @internal */
  step(real: number): number {
    let cur_outReal = this.sub0.step(real);
    const optInNbDev = this.optInNbDev;
    if (optInNbDev !== 1.0) {
      cur_outReal = Math.sqrt(cur_outReal) * optInNbDev;
    } else {
      cur_outReal = Math.sqrt(cur_outReal);
    }
    this.cur_outReal = cur_outReal;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Series to measure dispersion of.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('STDDEV peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let cur_outReal = 0;
    cur_outReal = sp.sub0.peek(inReal);
    if (sp.optInNbDev !== 1.0) {
      cur_outReal = Math.sqrt(cur_outReal) * sp.optInNbDev;
    } else {
      cur_outReal = Math.sqrt(cur_outReal);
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
  clone(): StddevStream {
    const c = new StddevStream();
    c.optInNbDev = this.optInNbDev;
    c.cur_outReal = this.cur_outReal;
    c.sub0 = this.sub0.clone();
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function stddevUpdateEvent(sp: StddevStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('STDDEV update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('STDDEV update', 'real');
  }
  stddevStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function stddevStepImpl(sp: StddevStream, inReal: number): void {
  let cur_outReal = sp.sub0.step(inReal);
  const optInNbDev = sp.optInNbDev;
  if (optInNbDev !== 1.0) {
    cur_outReal = Math.sqrt(cur_outReal) * optInNbDev;
  } else {
    cur_outReal = Math.sqrt(cur_outReal);
  }
  sp.cur_outReal = cur_outReal;
}

function stddevOpenImpl(
  sp: StddevStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDev: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 5;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 100000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDev === Core.REAL_DEFAULT) {
    optInNbDev = 1.0;
  } else if (!(optInNbDev >= Core.REAL_MIN && optInNbDev <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < stddevLookbackPositional(optInTimePeriod, optInNbDev, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outReal = outStride === 1 ? outReal : new Float64Array(historyLen);
  /* Nothing to produce: the range ends before the lookback. Return before
   * touching anything.
   *
   * Same shape as the guard in apo and bbands: the variance below runs on the
   * same range and its lookback IS stddev's, so it declines and yields 0,0
   * without reading. Observably identical, but it makes "a range that ends before
   * the lookback reads nothing" true of stddev itself rather than only of var.
   * Pinned by the zero-length no-I/O probe over every guarded core.
   */
  if (stddevLookbackPositional(optInTimePeriod, optInNbDev, core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* Calculate the variance. */
  const sub0 = varOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, 1.0, outBegIdx, outNBElement, sc_outReal);
  /* Calculate the square root of each variance, this
   * is the standard deviation.
   *
   * Multiply also by the ratio specified.
   *
   * Unconditional. var owns the sign: it returns a non-negative variance,
   * exactly 0 on a window of identical values (var.c). What used to
   * stand here instead - zero the output wherever the variance fell under
   * TA_EPSILON - compared a SQUARED quantity to a fixed 1e-14, which is a cliff
   * at a price level rather than a noise floor: a $100.00 instrument quoted in
   * 1e-8 ticks has a variance around 1e-16 and came back as exactly 0 on every
   * bar, with TA_SUCCESS and nothing to say it had been suppressed (#243).
   * Dropping it also leaves a pure map, which the branch had kept sqrt out of.
   */
  if (optInNbDev !== 1.0) {
    for (i = 0; i < outNBElement.value; i += 1) {
      sc_outReal[i] = Math.sqrt(sc_outReal[i]) * optInNbDev;
    }
  } else {
    for (i = 0; i < outNBElement.value; i += 1) {
      sc_outReal[i] = Math.sqrt(sc_outReal[i]);
    }
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInNbDev = optInNbDev;
  sp.sub0 = sub0;
  sp.cur_outReal = sc_outReal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function stddevOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDev: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): StddevStream {
  const sp = StddevStream.of();
  const retCode = stddevOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInNbDev, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('STDDEV openAndFill', inReal.length, startIdx, stddevLookbackPositional(optInTimePeriod, optInNbDev, core));
  }
  if (retCode === RetCode.BAD_PARAM && stddevLookbackPositional(optInTimePeriod, optInNbDev, core) < 0) {
    throw rejectedParams('STDDEV openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDev);
  }
  throw streamFailure('STDDEV openAndFill', retCode);
}

/** @internal */
export function stddevOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDev: number,
): StddevStream {
  const sp = StddevStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = stddevOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInNbDev, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('STDDEV open', inReal.length, startIdx, stddevLookbackPositional(optInTimePeriod, optInNbDev, core));
  }
  if (retCode === RetCode.BAD_PARAM && stddevLookbackPositional(optInTimePeriod, optInNbDev, core) < 0) {
    throw rejectedParams('STDDEV open', PARAM_RANGES, optInTimePeriod, optInNbDev);
  }
  throw streamFailure('STDDEV open', retCode);
}

/** @internal */
export function stddevOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDev: number,
  core: Core = Core.DEFAULT,
): StddevStream {
  optInTimePeriod = requireInt32('STDDEV open', 'timePeriod', optInTimePeriod);
  optInNbDev = requireReal('STDDEV open', 'nbDev', optInNbDev);
  requireArgument('STDDEV open', 'real', inReal);
  requireHistory('STDDEV open', 'real', inReal.length);
  return stddevOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInNbDev);
}

/** @internal */
export function stddevOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDev: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): StddevStream {
  optInTimePeriod = requireInt32('STDDEV openAndFill', 'timePeriod', optInTimePeriod);
  optInNbDev = requireReal('STDDEV openAndFill', 'nbDev', optInNbDev);
  requireArgument('STDDEV openAndFill', 'real', inReal);
  requireHistory('STDDEV openAndFill', 'real', inReal.length);
  const guardLookback = stddevLookbackPositional(optInTimePeriod, optInNbDev, core);
  if (guardLookback < 0) {
    throw rejectedParams('STDDEV openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDev);
  }
  const guardOutLen = openFillCount('STDDEV openAndFill', inReal.length, guardLookback);
  requireOutput('STDDEV openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('STDDEV openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('STDDEV openAndFill', 'outReal', 'real');
  }
  return stddevOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInNbDev, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live STDDEV stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link stddev} there.
 *
 * @param real - Warm-up history. Series to measure dispersion of.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link StddevOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `stddevLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number or a parameter outside
 *   its range.
 *
 * @example
 * ```ts
 * import { stddevOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = stddevOpen(series, { timePeriod: 5, nbDev: 1 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function stddevOpen(real: ArrayLike<number>, options?: StddevOptions): StddevStream {
  const o = stddevOptionsOf('STDDEV open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDev = orDefault(o.nbDev, Core.REAL_DEFAULT);
  const core = coreOf('STDDEV open', o.core);
  return stddevOpenPositional(real, optInTimePeriod, optInNbDev, core);
}

/**
 * {@link stddevOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link stddev}.
 *
 * @param real - Warm-up history. Series to measure dispersion of.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link StddevOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link stddev} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `stddevLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number, a parameter outside its
 *   range or a buffer too short, of the wrong type or starting where another buffer
 *   or a `Float64Array` input starts, or, on a history long enough to open, one
 *   sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { stddevOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = stddevOpenAndFill(series, {
 *   timePeriod: 5,
 *   nbDev: 1,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function stddevOpenAndFill(real: ArrayLike<number>, options?: StddevOptions): StddevResult & { stream: StddevStream } {
  const o = stddevOptionsOf('STDDEV openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDev = orDefault(o.nbDev, Core.REAL_DEFAULT);
  const core = coreOf('STDDEV openAndFill', o.core);
  const capacity = fillCapacity(stddevLookbackPositional(optInTimePeriod, optInNbDev, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = stddevOpenAndFillPositional(real, optInTimePeriod, optInNbDev, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
