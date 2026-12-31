// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, rmaLookbackPositional, rmaOptionsOf } from '../shared/rma.ts';
import type { RmaOptions, RmaResult } from '../shared/rma.ts';
import type { rma } from '../batch/rma.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live RMA stream: one value per closed bar, bit-identical to {@link rma} over
 * the same series. Open it with {@link rmaOpen} or {@link rmaOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/rma](https://ta-lib.org/functions/rma).
 */
export class RmaStream {
  /** @internal */
  prevRMA: number = 0;
  /** @internal */
  wAlpha: number = 0;
  /** @internal */
  wBeta: number = 0;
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
  static of(): RmaStream {
    return new RmaStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link rma} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('RMA advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +rmaUpdateEvent(this, real);
    }
    const prevRMA = fma(this.wBeta, this.prevRMA, this.wAlpha * real);
    this.prevRMA = prevRMA;
    this.cur_outReal = prevRMA;
    this.left = (left - 1) | 0;
    return prevRMA;
  }

  /** @internal */
  step(real: number): number {
    const prevRMA = fma(this.wBeta, this.prevRMA, this.wAlpha * real);
    this.prevRMA = prevRMA;
    this.cur_outReal = prevRMA;
    return prevRMA;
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
      throw nonFiniteBar('RMA peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let cur_outReal = 0;
    let prevRMA = sp.prevRMA;
    prevRMA = fma(sp.wBeta, prevRMA, sp.wAlpha * inReal);
    cur_outReal = prevRMA;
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
  clone(): RmaStream {
    const c = new RmaStream();
    c.prevRMA = this.prevRMA;
    c.wAlpha = this.wAlpha;
    c.wBeta = this.wBeta;
    c.cur_outReal = this.cur_outReal;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function rmaUpdateEvent(sp: RmaStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('RMA update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('RMA update', 'real');
  }
  rmaStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function rmaStepImpl(sp: RmaStream, inReal: number): void {
  const prevRMA = fma(sp.wBeta, sp.prevRMA, sp.wAlpha * inReal);
  sp.prevRMA = prevRMA;
  sp.cur_outReal = prevRMA;
}

function rmaOpenImpl(
  sp: RmaStream,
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
  let nbRMA = 0;
  let prevRMA = 0;
  let periodTotal = 0;
  let wAlpha = 0;
  let wBeta = 0;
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
  outBegIdx.value = 0;
  outNBElement.value = 0;
  /* Adjust startIdx to account for the lookback period. */
  lookbackTotal = rmaLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  /* wAlpha is derived FROM wBeta, never the reverse: only that order makes
   * wAlpha + wBeta exactly 1 (Sterbenz -- wBeta lands in [0.5, 1)), and it
   * measures closer to the exact recursion than the 1/period-first spelling
   * at nearly every period. The order is a gated contract, not a preference:
   * TA_RMA(TA_TRANGE(h,l,c),n) must equal TA_ATR(n) bit for bit.
   * The pair is exactly (1, 0) at period 1 -- hence no period-1 arm.
   */
  wBeta = (optInTimePeriod - 1) / optInTimePeriod;
  wAlpha = 1.0 - wBeta;
  /* The arithmetic order is the rest of that contract: the seed accumulates
   * from 0.0 in input order, and the smoothing step stays ONE statement --
   * splitting it unfuses the multiply-add and puts a second latency on the
   * recurrence's dependency chain.
   *
   * In-place (outReal being inReal) is supported: the output index never
   * passes the bar index of any remaining read.
   */
  today = startIdx - lookbackTotal;
  /* Seed with a simple average of the first 'period' values. */
  periodTotal = 0.0;
  i = optInTimePeriod;
  while (i-- > 0) {
    periodTotal += inReal[today];
    today += 1;
  }
  prevRMA = periodTotal / optInTimePeriod;
  /* Skip the unstable period. */
  i = lookbackTotal - (optInTimePeriod - 1);
  while (i !== 0) {
    prevRMA = fma(wBeta, prevRMA, wAlpha * inReal[today]);
    today += 1;
    i -= 1;
  }
  /* Now start to write the final RMA in the caller
   * provided outReal.
   */
  outIdx = 1;
  outReal[((0 * outStride) | 0)] = prevRMA;
  /* Now do the number of requested RMA. */
  nbRMA = endIdx - startIdx;
  while (nbRMA !== 0) {
    prevRMA = fma(wBeta, prevRMA, wAlpha * inReal[today]);
    outReal[((outIdx++ * outStride) | 0)] = prevRMA;
    today += 1;
    nbRMA -= 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  sp.prevRMA = prevRMA;
  sp.wAlpha = wAlpha;
  sp.wBeta = wBeta;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function rmaOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): RmaStream {
  const sp = RmaStream.of();
  const retCode = rmaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RMA openAndFill', inReal.length, startIdx, rmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('RMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('RMA openAndFill', retCode);
}

/** @internal */
export function rmaOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): RmaStream {
  const sp = RmaStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = rmaOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('RMA open', inReal.length, startIdx, rmaLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && rmaLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('RMA open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('RMA open', retCode);
}

/** @internal */
export function rmaOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): RmaStream {
  optInTimePeriod = requireInt32('RMA open', 'timePeriod', optInTimePeriod);
  requireArgument('RMA open', 'real', inReal);
  requireHistory('RMA open', 'real', inReal.length);
  return rmaOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function rmaOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): RmaStream {
  optInTimePeriod = requireInt32('RMA openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('RMA openAndFill', 'real', inReal);
  requireHistory('RMA openAndFill', 'real', inReal.length);
  const guardLookback = rmaLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('RMA openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('RMA openAndFill', inReal.length, guardLookback);
  requireOutput('RMA openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('RMA openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('RMA openAndFill', 'outReal', 'real');
  }
  return rmaOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live RMA stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link rma} there.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link RmaOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { rmaOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = rmaOpen(series, { timePeriod: 30 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function rmaOpen(real: ArrayLike<number>, options?: RmaOptions): RmaStream {
  const o = rmaOptionsOf('RMA open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RMA open', o.core);
  return rmaOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link rmaOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link rma}.
 *
 * @param real - Warm-up history. Data on which to compute the average.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link RmaOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link rma} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `rmaLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { rmaOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = rmaOpenAndFill(series, { timePeriod: 30 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function rmaOpenAndFill(real: ArrayLike<number>, options?: RmaOptions): RmaResult & { stream: RmaStream } {
  const o = rmaOptionsOf('RMA openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('RMA openAndFill', o.core);
  const capacity = fillCapacity(rmaLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = rmaOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}

/** @internal */
export function rmaStepTape(sp: RmaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  rmaStepImpl(sp, inReal);
  sp.left--;
  return sp.cur_outReal;
}

/** @internal */
export function rmaPeekTape(sp: RmaStream, _tape: Float64Array, _tapeBase: number, _tapeMask: number, inReal: number): number {
  return sp.peek(inReal);
}

/** @internal */
export function rmaTapeDetach(_sp: RmaStream): number {
  return 0;
}
