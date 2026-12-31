// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { MaStream, maOpenAndFillInternal, maStepTarget } from '../stream/ma.ts';
import { SmaStream, smaPeekTape, smaStepTape, smaTapeDetach, smaTapeEvent } from '../stream/sma.ts';
import { VarStream, varOpenAndFillInternal } from '../stream/var.ts';
import { PARAM_RANGES, bbwLookbackPositional, bbwOptionsOf } from '../shared/bbw.ts';
import type { BbwOptions, BbwResult } from '../shared/bbw.ts';
import type { bbw } from '../batch/bbw.ts';

/**** Streaming API *****/

const finite = Number.isFinite;

/**
 * A live BBW stream: one value per closed bar, bit-identical to {@link bbw} over
 * the same series. Open it with {@link bbwOpen} or {@link bbwOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/bbw](https://ta-lib.org/functions/bbw).
 */
export class BbwStream {
  /** @internal */
  optInNbDevUp: number = 0;
  /** @internal */
  optInNbDevDn: number = 0;
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  sub0!: MaStream;
  /** @internal */
  sub1!: VarStream;
  // `sub0` where it averages over a window another sub keeps.
  /** @internal */
  tap: SmaStream | null = null;
  // The first count past the ceiling, `left` bars from now.
  /** @internal */
  nextEvent: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  left: number = 0;

  private constructor() {}

  /** @internal */
  static of(): BbwStream {
    return new BbwStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link bbw} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('BBW advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.left--;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input data series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    const left = this.left;
    if (left <= 0 || !finite(real)) {
      return +bbwUpdateEvent(this, real);
    }
    const win = this.sub1;
    const tap = this.tap;
    const cur_tempBuffer = tap !== null ? smaStepTape(tap, win.x_inReal, win.i, win.xMask, real) : this.sub0.step(real);
    let cur_outReal = win.step(real);
    if (tap !== null && tap.left < 0) {
      bbwWindowEvent(tap, win);
    }
    const optInNbDevUp = this.optInNbDevUp;
    if (optInNbDevUp === this.optInNbDevDn) {
      const tempReal = Math.sqrt(cur_outReal) * optInNbDevUp;
      cur_outReal = (cur_tempBuffer + tempReal - (cur_tempBuffer - tempReal)) / cur_tempBuffer * 100.0;
      if (cur_tempBuffer === 0.0) {
        cur_outReal = 0.0;
      }
    } else {
      const deviation = Math.sqrt(cur_outReal);
      cur_outReal = (cur_tempBuffer + deviation * optInNbDevUp - (cur_tempBuffer - deviation * this.optInNbDevDn)) / cur_tempBuffer * 100.0;
      if (cur_tempBuffer === 0.0) {
        cur_outReal = 0.0;
      }
    }
    this.cur_outReal = cur_outReal;
    this.left = (left - 1) | 0;
    return cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input data series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('BBW peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let deviation = 0;
    let lower = 0;
    let middle = 0;
    let tempReal = 0;
    let upper = 0;
    let cur_tempBuffer = 0;
    let cur_outReal = 0;
    const win = sp.sub1;
    const tap = sp.tap;
    if (tap !== null) {
      cur_tempBuffer = smaPeekTape(tap, win.x_inReal, win.i, win.xMask, inReal);
    } else {
      cur_tempBuffer = sp.sub0.peek(inReal);
    }
    cur_outReal = sp.sub1.peek(inReal);
    if (sp.optInNbDevUp === sp.optInNbDevDn) {
      middle = cur_tempBuffer;
      tempReal = Math.sqrt(cur_outReal) * sp.optInNbDevUp;
      upper = middle + tempReal;
      lower = middle - tempReal;
      cur_outReal = (upper - lower) / middle * 100.0;
      if (middle === 0.0) {
        cur_outReal = 0.0;
      }
    } else {
      middle = cur_tempBuffer;
      deviation = Math.sqrt(cur_outReal);
      upper = middle + deviation * sp.optInNbDevUp;
      lower = middle - deviation * sp.optInNbDevDn;
      cur_outReal = (upper - lower) / middle * 100.0;
      if (middle === 0.0) {
        cur_outReal = 0.0;
      }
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
  clone(): BbwStream {
    const c = new BbwStream();
    c.optInNbDevUp = this.optInNbDevUp;
    c.optInNbDevDn = this.optInNbDevDn;
    c.cur_outReal = this.cur_outReal;
    c.sub0 = this.sub0.clone();
    c.sub1 = this.sub1.clone();
    c.tap = this.tap === null ? null : c.sub0 as unknown as SmaStream;
    c.nextEvent = this.nextEvent;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.left = this.left;
    return c;
  }
}

function bbwUpdateEvent(sp: BbwStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('BBW update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('BBW update', 'real');
  }
  bbwStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function bbwWindowEvent(tap: SmaStream, win: VarStream): void {
  const count = tap.nextEvent - tap.left;
  const left = smaTapeEvent(tap, win.x_inReal, win.i, win.xMask);
  tap.nextEvent = count + left;
  tap.left = left;
}

function bbwStepImpl(sp: BbwStream, inReal: number): void {
  const win = sp.sub1;
  const tap = sp.tap;
  const cur_tempBuffer = tap !== null ? smaStepTape(tap, win.x_inReal, win.i, win.xMask, inReal) : sp.sub0.step(inReal);
  let cur_outReal = win.step(inReal);
  if (tap !== null && tap.left < 0) {
    bbwWindowEvent(tap, win);
  }
  const optInNbDevUp = sp.optInNbDevUp;
  if (optInNbDevUp === sp.optInNbDevDn) {
    const tempReal = Math.sqrt(cur_outReal) * optInNbDevUp;
    cur_outReal = (cur_tempBuffer + tempReal - (cur_tempBuffer - tempReal)) / cur_tempBuffer * 100.0;
    if (cur_tempBuffer === 0.0) {
      cur_outReal = 0.0;
    }
  } else {
    const deviation = Math.sqrt(cur_outReal);
    cur_outReal = (cur_tempBuffer + deviation * optInNbDevUp - (cur_tempBuffer - deviation * sp.optInNbDevDn)) / cur_tempBuffer * 100.0;
    if (cur_tempBuffer === 0.0) {
      cur_outReal = 0.0;
    }
  }
  sp.cur_outReal = cur_outReal;
}

function bbwOpenImpl(
  sp: BbwStream,
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let i = 0;
  const maBegIdx = new MInteger();
  const maNbElement = new MInteger();
  let offset = 0;
  let middle = 0;
  let deviation = 0;
  let tempReal = 0;
  let upper = 0;
  let lower = 0;
  let tempBuffer!: Float64Array;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDevUp === Core.REAL_DEFAULT) {
    optInNbDevUp = 2.0;
  } else if (!(optInNbDevUp >= Core.REAL_MIN && optInNbDevUp <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInNbDevDn === Core.REAL_DEFAULT) {
    optInNbDevDn = 2.0;
  } else if (!(optInNbDevDn >= Core.REAL_MIN && optInNbDevDn <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInMAType === Core.INTEGER_DEFAULT || optInMAType === MAType.DEFAULT) {
    optInMAType = MAType.SMA;
  } else if (optInMAType < MATypes.Min || optInMAType > MATypes.Max) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  if (historyLen < bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outReal = outStride === 1 ? outReal : new Float64Array(historyLen);
  if (bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  tempBuffer = new Float64Array(endIdx - startIdx + 1);
  /* Before the variance: it may be written over inReal. */
  const sub0 = maOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, (optInMAType as MAType), maBegIdx, maNbElement, tempBuffer);
  /* From the moving average's begIdx, as TA_BBANDS enters its deviation:
   * the variance's shift and reseed schedule are anchored on its start.
   */
  const sub1 = varOpenAndFillInternal(core, inReal, maBegIdx.value, optInTimePeriod, 1.0, outBegIdx, outNBElement, sc_outReal);
  offset = maNbElement.value - outNBElement.value;
  if (optInNbDevUp === optInNbDevDn) {
    for (i = 0; i < outNBElement.value; i += 1) {
      middle = tempBuffer[i + offset];
      tempReal = Math.sqrt(sc_outReal[i]) * optInNbDevUp;
      upper = middle + tempReal;
      lower = middle - tempReal;
      sc_outReal[i] = (upper - lower) / middle * 100.0;
      if (middle === 0.0) {
        sc_outReal[i] = 0.0;
      }
    }
  } else {
    for (i = 0; i < outNBElement.value; i += 1) {
      middle = tempBuffer[i + offset];
      deviation = Math.sqrt(sc_outReal[i]);
      upper = middle + deviation * optInNbDevUp;
      lower = middle - deviation * optInNbDevDn;
      sc_outReal[i] = (upper - lower) / middle * 100.0;
      if (middle === 0.0) {
        sc_outReal[i] = 0.0;
      }
    }
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInNbDevUp = optInNbDevUp;
  sp.optInNbDevDn = optInNbDevDn;
  sp.sub0 = maStepTarget(sub0);
  sp.sub1 = sub1;
  const average: object = sp.sub0;
  if (average instanceof SmaStream) {
    if (smaTapeDetach(average) > sp.sub1.xMask + 1) {
      return RetCode.INTERNAL_ERROR;
    }
    sp.tap = average;
  }
  sp.cur_outReal = sc_outReal[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function bbwOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): BbwStream {
  const sp = BbwStream.of();
  const retCode = bbwOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BBW openAndFill', inReal.length, startIdx, bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('BBW openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  throw streamFailure('BBW openAndFill', retCode);
}

/** @internal */
export function bbwOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
): BbwStream {
  const sp = BbwStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = bbwOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('BBW open', inReal.length, startIdx, bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('BBW open', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  throw streamFailure('BBW open', retCode);
}

/** @internal */
export function bbwOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): BbwStream {
  optInTimePeriod = requireInt32('BBW open', 'timePeriod', optInTimePeriod);
  optInNbDevUp = requireReal('BBW open', 'nbDevUp', optInNbDevUp);
  optInNbDevDn = requireReal('BBW open', 'nbDevDn', optInNbDevDn);
  optInMAType = requireInt32('BBW open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('BBW open', 'real', inReal);
  requireHistory('BBW open', 'real', inReal.length);
  return bbwOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
}

/** @internal */
export function bbwOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): BbwStream {
  optInTimePeriod = requireInt32('BBW openAndFill', 'timePeriod', optInTimePeriod);
  optInNbDevUp = requireReal('BBW openAndFill', 'nbDevUp', optInNbDevUp);
  optInNbDevDn = requireReal('BBW openAndFill', 'nbDevDn', optInNbDevDn);
  optInMAType = requireInt32('BBW openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('BBW openAndFill', 'real', inReal);
  requireHistory('BBW openAndFill', 'real', inReal.length);
  const guardLookback = bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('BBW openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardOutLen = openFillCount('BBW openAndFill', inReal.length, guardLookback);
  requireOutput('BBW openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('BBW openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('BBW openAndFill', 'outReal', 'real');
  }
  return bbwOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live BBW stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link bbw} there.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link BbwOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `bbwLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number or a parameter outside its
 *   range.
 *
 * @example
 * ```ts
 * import { MAType, bbwOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = bbwOpen(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function bbwOpen(real: ArrayLike<number>, options?: BbwOptions): BbwStream {
  const o = bbwOptionsOf('BBW open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  const optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('BBW open', o.core);
  return bbwOpenPositional(real, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
}

/**
 * {@link bbwOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link bbw}.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link BbwOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link bbw} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `bbwLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a real parameter that is not a number, a parameter outside its range
 *   or a buffer too short, of the wrong type or starting where another buffer or a
 *   `Float64Array` input starts, or, on a history long enough to open, one sharing
 *   memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, bbwOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = bbwOpenAndFill(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function bbwOpenAndFill(real: ArrayLike<number>, options?: BbwOptions): BbwResult & { stream: BbwStream } {
  const o = bbwOptionsOf('BBW openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  const optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('BBW openAndFill', o.core);
  const capacity = fillCapacity(bbwLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = bbwOpenAndFillPositional(real, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
