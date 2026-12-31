// TA-LIB Copyright (c) 1999-2027, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { fma } from '../../runtime/fma.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { MaStream, maOpenAndFillInternal, maStepTarget } from '../stream/ma.ts';
import { SmaStream, smaPeekTape, smaStepTape, smaTapeDetach, smaTapeEvent } from '../stream/sma.ts';
import { VarStream, varOpenAndFillInternal } from '../stream/var.ts';
import { PARAM_RANGES, percentbLookbackPositional, percentbOptionsOf } from '../shared/percentb.ts';
import type { PercentbOptions, PercentbResult } from '../shared/percentb.ts';
import type { percentb } from '../batch/percentb.ts';

/**** Streaming API *****/

/* Using percentb_ALT2 for TA_ALT={STREAM,ALL_LANGUAGES} */

const finite = Number.isFinite;

/**
 * A live PERCENTB stream: one value per closed bar, bit-identical to
 * {@link percentb} over the same series. Open it with {@link percentbOpen} or
 * {@link percentbOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/percentb](https://ta-lib.org/functions/percentb).
 */
export class PercentbStream {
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
  static of(): PercentbStream {
    return new PercentbStream();
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link percentb} reports them over the same bars. Each accepted `update` and
   * each `advance` adds one to `count`.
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
      throw streamFailure('PERCENTB advance', RetCode.OUT_OF_RANGE_END_INDEX);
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
      return +percentbUpdateEvent(this, real);
    }
    percentbStepImpl(this, real);
    this.left = (left - 1) | 0;
    return this.cur_outReal;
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
      throw nonFiniteBar('PERCENTB peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let den = 0;
    let deviation = 0;
    let lower = 0;
    let middle = 0;
    let tempReal = 0;
    let upper = 0;
    let cur_tempX = 0;
    let cur_tempMA = 0;
    let cur_outReal = 0;
    cur_tempX = inReal;
    const win = sp.sub1;
    const tap = sp.tap;
    if (tap !== null) {
      cur_tempMA = smaPeekTape(tap, win.x_inReal, win.i, win.xMask, inReal);
    } else {
      cur_tempMA = sp.sub0.peek(inReal);
    }
    cur_outReal = sp.sub1.peek(inReal);
    if (sp.optInNbDevUp === sp.optInNbDevDn) {
      middle = cur_tempMA;
      tempReal = Math.sqrt(cur_outReal) * sp.optInNbDevUp;
      upper = middle + tempReal;
      lower = middle - tempReal;
      den = upper - lower;
      cur_outReal = (cur_tempX - lower) / den;
      if (den === 0.0) {
        cur_outReal = 0.5;
      }
    } else {
      middle = cur_tempMA;
      deviation = Math.sqrt(cur_outReal);
      upper = fma(deviation, sp.optInNbDevUp, middle);
      lower = middle - deviation * sp.optInNbDevDn;
      den = upper - lower;
      cur_outReal = (cur_tempX - lower) / den;
      if (den === 0.0) {
        cur_outReal = 0.5;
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
  clone(): PercentbStream {
    const c = new PercentbStream();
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

function percentbUpdateEvent(sp: PercentbStream, real: number): number {
  if (sp.outRangeBegIdx + sp.nextEvent - sp.left > Core.INDEX_MAX) {
    throw streamFailure('PERCENTB update', RetCode.OUT_OF_RANGE_END_INDEX);
  }
  if (!Number.isFinite(real)) {
    throw nonFiniteBar('PERCENTB update', 'real');
  }
  percentbStepImpl(sp, real);
  sp.left--;
  return sp.cur_outReal;
}

function percentbWindowEvent(tap: SmaStream, win: VarStream): void {
  const count = tap.nextEvent - tap.left;
  const left = smaTapeEvent(tap, win.x_inReal, win.i, win.xMask);
  tap.nextEvent = count + left;
  tap.left = left;
}

function percentbStepImpl(sp: PercentbStream, inReal: number): void {
  const win = sp.sub1;
  const tap = sp.tap;
  const cur_tempMA = tap !== null ? smaStepTape(tap, win.x_inReal, win.i, win.xMask, inReal) : sp.sub0.step(inReal);
  let cur_outReal = win.step(inReal);
  if (tap !== null && tap.left < 0) {
    percentbWindowEvent(tap, win);
  }
  const optInNbDevUp = sp.optInNbDevUp;
  if (optInNbDevUp === sp.optInNbDevDn) {
    const tempReal = Math.sqrt(cur_outReal) * optInNbDevUp;
    const lower = cur_tempMA - tempReal;
    const den = cur_tempMA + tempReal - lower;
    cur_outReal = (inReal - lower) / den;
    if (den === 0.0) {
      cur_outReal = 0.5;
    }
  } else {
    const deviation = Math.sqrt(cur_outReal);
    const lower = cur_tempMA - deviation * sp.optInNbDevDn;
    const den = fma(deviation, optInNbDevUp, cur_tempMA) - lower;
    cur_outReal = (inReal - lower) / den;
    if (den === 0.0) {
      cur_outReal = 0.5;
    }
  }
  sp.cur_outReal = cur_outReal;
}

function percentbOpenImpl(
  sp: PercentbStream,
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
  let lookbackTotal = 0;
  let firstIdx = 0;
  let today = 0;
  let outIdx = 0;
  const maBegIdx = new MInteger();
  const maNbElement = new MInteger();
  let offset = 0;
  let middle = 0;
  let deviation = 0;
  let tempReal = 0;
  let upper = 0;
  let lower = 0;
  let den = 0;
  let tempMA!: Float64Array;
  let tempX!: Float64Array;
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
  if (historyLen < percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outReal = outStride === 1 ? outReal : new Float64Array(historyLen);
  let lagNb0 = 0;
  lookbackTotal = percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, (optInMAType as MAType), core);
  firstIdx = startIdx;
  if (firstIdx < lookbackTotal) {
    firstIdx = lookbackTotal;
  }
  if (firstIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  tempX = new Float64Array(endIdx - firstIdx + 1);
  tempMA = new Float64Array(endIdx - startIdx + 1);
  outIdx = 0;
  today = firstIdx;
  while (today <= endIdx) {
    tempX[outIdx++] = inReal[today];
    today += 1;
  }
  lagNb0 = outIdx;
  const sub0 = maOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, (optInMAType as MAType), maBegIdx, maNbElement, tempMA);
  const sub1 = varOpenAndFillInternal(core, inReal, maBegIdx.value, optInTimePeriod, 1.0, outBegIdx, outNBElement, sc_outReal);
  offset = maNbElement.value - outNBElement.value;
  if (optInNbDevUp === optInNbDevDn) {
    if (outNBElement.value < 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    if (lagNb0 - outNBElement.value !== 0) {
      return RetCode.INTERNAL_ERROR;
    }
  } else {
    if (outNBElement.value < 1) {
      return RetCode.INSUFFICIENT_HISTORY;
    }
    if (lagNb0 - outNBElement.value !== 0) {
      return RetCode.INTERNAL_ERROR;
    }
  }
  if (optInNbDevUp === optInNbDevDn) {
    for (i = 0; i < outNBElement.value; i += 1) {
      middle = tempMA[i + offset];
      tempReal = Math.sqrt(sc_outReal[i]) * optInNbDevUp;
      upper = middle + tempReal;
      lower = middle - tempReal;
      den = upper - lower;
      sc_outReal[i] = (tempX[i] - lower) / den;
      if (den === 0.0) {
        sc_outReal[i] = 0.5;
      }
    }
  } else {
    for (i = 0; i < outNBElement.value; i += 1) {
      middle = tempMA[i + offset];
      deviation = Math.sqrt(sc_outReal[i]);
      upper = fma(deviation, optInNbDevUp, middle);
      lower = middle - deviation * optInNbDevDn;
      den = upper - lower;
      sc_outReal[i] = (tempX[i] - lower) / den;
      if (den === 0.0) {
        sc_outReal[i] = 0.5;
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
export function percentbOpenAndFillInternal(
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
): PercentbStream {
  const sp = PercentbStream.of();
  const retCode = percentbOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PERCENTB openAndFill', inReal.length, startIdx, percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('PERCENTB openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  throw streamFailure('PERCENTB openAndFill', retCode);
}

/** @internal */
export function percentbOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: number,
): PercentbStream {
  const sp = PercentbStream.of();
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = percentbOpenImpl(sp, core, inReal, startIdx, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.nextEvent = Core.INDEX_MAX + 1 - sp.outRangeBegIdx;
  sp.left = sp.nextEvent - outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('PERCENTB open', inReal.length, startIdx, percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('PERCENTB open', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  throw streamFailure('PERCENTB open', retCode);
}

/** @internal */
export function percentbOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): PercentbStream {
  optInTimePeriod = requireInt32('PERCENTB open', 'timePeriod', optInTimePeriod);
  optInNbDevUp = requireReal('PERCENTB open', 'nbDevUp', optInNbDevUp);
  optInNbDevDn = requireReal('PERCENTB open', 'nbDevDn', optInNbDevDn);
  optInMAType = requireInt32('PERCENTB open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('PERCENTB open', 'real', inReal);
  requireHistory('PERCENTB open', 'real', inReal.length);
  return percentbOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
}

/** @internal */
export function percentbOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInNbDevUp: number,
  optInNbDevDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): PercentbStream {
  optInTimePeriod = requireInt32('PERCENTB openAndFill', 'timePeriod', optInTimePeriod);
  optInNbDevUp = requireReal('PERCENTB openAndFill', 'nbDevUp', optInNbDevUp);
  optInNbDevDn = requireReal('PERCENTB openAndFill', 'nbDevDn', optInNbDevDn);
  optInMAType = requireInt32('PERCENTB openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('PERCENTB openAndFill', 'real', inReal);
  requireHistory('PERCENTB openAndFill', 'real', inReal.length);
  const guardLookback = percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('PERCENTB openAndFill', PARAM_RANGES, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType);
  }
  const guardOutLen = openFillCount('PERCENTB openAndFill', inReal.length, guardLookback);
  requireOutput('PERCENTB openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('PERCENTB openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('PERCENTB openAndFill', 'outReal', 'real');
  }
  return percentbOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live PERCENTB stream over the warm-up history: `value()` starts at the
 * last history bar, bit-identical to {@link percentb} there.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link PercentbOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `percentbLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number or a parameter outside
 *   its range.
 *
 * @example
 * ```ts
 * import { MAType, percentbOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = percentbOpen(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function percentbOpen(real: ArrayLike<number>, options?: PercentbOptions): PercentbStream {
  const o = percentbOptionsOf('PERCENTB open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  const optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('PERCENTB open', o.core);
  return percentbOpenPositional(real, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core);
}

/**
 * {@link percentbOpen} that also computes the outputs over the whole history in
 * the same pass, bit-identically to {@link percentb}.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link PercentbOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link percentb} returns them; the range is the
 *   stream's `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `percentbLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number, a parameter outside its
 *   range or a buffer too short, of the wrong type or starting where another buffer
 *   or a `Float64Array` input starts, or, on a history long enough to open, one
 *   sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, percentbOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = percentbOpenAndFill(series, {
 *   timePeriod: 20,
 *   nbDevUp: 2,
 *   nbDevDn: 2,
 *   maType: MAType.SMA,
 * });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function percentbOpenAndFill(real: ArrayLike<number>, options?: PercentbOptions): PercentbResult & { stream: PercentbStream } {
  const o = percentbOptionsOf('PERCENTB openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInNbDevUp = orDefault(o.nbDevUp, Core.REAL_DEFAULT);
  const optInNbDevDn = orDefault(o.nbDevDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('PERCENTB openAndFill', o.core);
  const capacity = fillCapacity(percentbLookbackPositional(optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = percentbOpenAndFillPositional(real, optInTimePeriod, optInNbDevUp, optInNbDevDn, optInMAType, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
