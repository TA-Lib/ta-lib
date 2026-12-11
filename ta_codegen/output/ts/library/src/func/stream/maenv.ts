// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { MAType, MATypes } from '../../enums.ts';
import { badSink, coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, requireReal, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { maLookbackPositional } from '../shared/ma.ts';
import { MaStream, maOpenAndFillInternal } from '../stream/ma.ts';
import { PARAM_RANGES, maenvLookbackPositional, maenvOptionsOf } from '../shared/maenv.ts';
import type { MaenvOptions, MaenvResult } from '../shared/maenv.ts';
import type { maenv } from '../batch/maenv.ts';

/**** Streaming API *****/

/**
 * A live MAENV stream: one value per closed bar, bit-identical to {@link maenv}
 * over the same series. Open it with {@link maenvOpen} or
 * {@link maenvOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/maenv](https://ta-lib.org/functions/maenv).
 */
export class MaenvStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  optInPercentUp: number = 0;
  /** @internal */
  optInPercentDn: number = 0;
  /** @internal */
  optInMAType: number = 0;
  /** @internal */
  cur_outRealUpperBand: number = 0;
  /** @internal */
  cur_outRealMiddleBand: number = 0;
  /** @internal */
  cur_outRealLowerBand: number = 0;
  /** @internal */
  dnFactor: number = 0;
  /** @internal */
  upFactor: number = 0;
  /** @internal */
  sub0!: MaStream;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): MaenvStream {
    return new MaenvStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link maenv} reports them over the same bars. Each accepted `update` and each
   * `advance` adds one to `count`.
   */
  outRange(): OutRange {
    return new OutRange(this.outRangeBegIdx, this.outRangeCount);
  }

  /**
   * Counts one bar this stream was not fed: `outRange()` advances by one and
   * `value()` keeps answering the previous output.
   *
   * @throws `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has
   *   reached bar `Core.INDEX_MAX`.
   */
  advance(): void {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('MAENV advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns its outputs.
   *
   * @param real - The bar's `real` value: Input data series.
   * @param out - Receives the outputs and is returned; a new {@link MaenvOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included, before anything moves.
   *   `TALibError` with code `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached
   *   bar `Core.INDEX_MAX`.
   */
  update(real: number, out?: MaenvOut): MaenvOut {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('MAENV update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MAENV update', 'MaenvOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MAENV update', 'real');
    }
    maenvStepImpl(this, real);
    this.outRangeCount++;
    if (out === undefined) {
      out = new MaenvOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input data series.
   * @param out - Receives the outputs and is returned; a new {@link MaenvOut} when
   *   omitted.
   * @returns `out`, or the new sink, as `update` would fill it.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, or a sink that is not an object, `null` included.
   */
  peek(real: number, out?: MaenvOut): MaenvOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MAENV peek', 'MaenvOut');
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('MAENV peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let middle = 0;
    let cur_outRealMiddleBand = 0;
    let cur_outRealUpperBand = 0;
    let cur_outRealLowerBand = 0;
    cur_outRealMiddleBand = sp.sub0.peek(inReal);
    let dnFactor = sp.dnFactor;
    let upFactor = sp.upFactor;
    middle = cur_outRealMiddleBand;
    cur_outRealUpperBand = middle * upFactor;
    cur_outRealLowerBand = middle * dnFactor;
    if (out === undefined) {
      out = new MaenvOut();
    }
    out.outUpperBand = cur_outRealUpperBand;
    out.outMiddleBand = cur_outRealMiddleBand;
    out.outLowerBand = cur_outRealLowerBand;
    return out;
  }

  /**
   * The outputs at the last bar this stream counted; `peek` does not change them.
   *
   * @param out - Receives the outputs and is returned; a new {@link MaenvOut} when
   *   omitted.
   * @returns `out`, or the new sink.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a sink that is not an object,
   *   `null` included.
   */
  value(out?: MaenvOut): MaenvOut {
    if (out !== undefined && (typeof out !== 'object' || out === null)) {
      throw badSink('MAENV value', 'MaenvOut');
    }
    if (out === undefined) {
      out = new MaenvOut();
    }
    out.outUpperBand = this.cur_outRealUpperBand;
    out.outMiddleBand = this.cur_outRealMiddleBand;
    out.outLowerBand = this.cur_outRealLowerBand;
    return out;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): MaenvStream {
    const c = new MaenvStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.optInPercentUp = this.optInPercentUp;
    c.optInPercentDn = this.optInPercentDn;
    c.optInMAType = this.optInMAType;
    c.cur_outRealUpperBand = this.cur_outRealUpperBand;
    c.cur_outRealMiddleBand = this.cur_outRealMiddleBand;
    c.cur_outRealLowerBand = this.cur_outRealLowerBand;
    c.dnFactor = this.dnFactor;
    c.upFactor = this.upFactor;
    c.sub0 = this.sub0.clone();
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

/**
 * The outputs of one MAENV bar, as `update`, `peek` and `value` return them.
 * Passed back to one of them, it is filled and returned again, so no result object
 * is created; it holds its values until the next call that writes it. A new one
 * holds `NaN`.
 */
export class MaenvOut {
  /** The moving average plus the upper percentage of it. */
  outUpperBand: number = NaN;
  /** The moving average. */
  outMiddleBand: number = NaN;
  /** The moving average minus the lower percentage of it. */
  outLowerBand: number = NaN;
}

function maenvStepImpl(sp: MaenvStream, inReal: number): void {
  let middle = 0;
  let cur_outRealMiddleBand = 0;
  let cur_outRealUpperBand = 0;
  let cur_outRealLowerBand = 0;
  cur_outRealMiddleBand = sp.sub0.update(inReal);
  let dnFactor = sp.dnFactor;
  let upFactor = sp.upFactor;
  middle = cur_outRealMiddleBand;
  cur_outRealUpperBand = middle * upFactor;
  cur_outRealLowerBand = middle * dnFactor;
  sp.cur_outRealUpperBand = cur_outRealUpperBand;
  sp.cur_outRealMiddleBand = cur_outRealMiddleBand;
  sp.cur_outRealLowerBand = cur_outRealLowerBand;
}

function maenvOpenImpl(
  sp: MaenvStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInPercentUp: number,
  optInPercentDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let i = 0;
  let upFactor = 0;
  let dnFactor = 0;
  let middle = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 20;
  } else if (optInTimePeriod < 1 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (optInPercentUp === Core.REAL_DEFAULT) {
    optInPercentUp = 10.0;
  } else if (!(optInPercentUp >= Core.REAL_MIN && optInPercentUp <= Core.REAL_MAX)) {
    return RetCode.BAD_PARAM;
  }
  if (optInPercentDn === Core.REAL_DEFAULT) {
    optInPercentDn = 10.0;
  } else if (!(optInPercentDn >= Core.REAL_MIN && optInPercentDn <= Core.REAL_MAX)) {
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
  if (historyLen < maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType as MAType, core) + 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sc_outRealUpperBand = outStride === 1 ? outRealUpperBand : new Float64Array(historyLen);
  const sc_outRealMiddleBand = outStride === 1 ? outRealMiddleBand : new Float64Array(historyLen);
  const sc_outRealLowerBand = outStride === 1 ? outRealLowerBand : new Float64Array(historyLen);
  if (maLookbackPositional(optInTimePeriod, (optInMAType as MAType), core) > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  const sub0 = maOpenAndFillInternal(core, inReal, startIdx, optInTimePeriod, (optInMAType as MAType), outBegIdx, outNBElement, sc_outRealMiddleBand);
  upFactor = 1.0 + optInPercentUp / 100.0;
  dnFactor = 1.0 - optInPercentDn / 100.0;
  for (i = 0; i < outNBElement.value; i += 1) {
    middle = sc_outRealMiddleBand[i];
    sc_outRealUpperBand[i] = middle * upFactor;
    sc_outRealLowerBand[i] = middle * dnFactor;
  }
  if (outNBElement.value < 1) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  sp.optInTimePeriod = optInTimePeriod;
  sp.optInPercentUp = optInPercentUp;
  sp.optInPercentDn = optInPercentDn;
  sp.optInMAType = optInMAType;
  sp.sub0 = sub0;
  sp.dnFactor = dnFactor;
  sp.upFactor = upFactor;
  sp.cur_outRealUpperBand = sc_outRealUpperBand[outNBElement.value - 1];
  sp.cur_outRealMiddleBand = sc_outRealMiddleBand[outNBElement.value - 1];
  sp.cur_outRealLowerBand = sc_outRealLowerBand[outNBElement.value - 1];
  return RetCode.SUCCESS;
}

/** @internal */
export function maenvOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInPercentUp: number,
  optInPercentDn: number,
  optInMAType: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
): MaenvStream {
  const sp = MaenvStream.of(core);
  const retCode = maenvOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, outBegIdx, outNBElement, outRealUpperBand, outRealMiddleBand, outRealLowerBand, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAENV openAndFill', inReal.length, startIdx, maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('MAENV openAndFill', PARAM_RANGES, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType);
  }
  throw streamFailure('MAENV openAndFill', retCode);
}

/** @internal */
export function maenvOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  optInPercentUp: number,
  optInPercentDn: number,
  optInMAType: number,
): MaenvStream {
  const sp = MaenvStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outRealUpperBand = new Float64Array(1);
  const sink_outRealMiddleBand = new Float64Array(1);
  const sink_outRealLowerBand = new Float64Array(1);
  const retCode = maenvOpenImpl(sp, inReal, startIdx, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, outBegIdx, outNBElement, sink_outRealUpperBand, sink_outRealMiddleBand, sink_outRealLowerBand, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('MAENV open', inReal.length, startIdx, maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType as MAType, core));
  }
  if (retCode === RetCode.BAD_PARAM && maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType as MAType, core) < 0) {
    throw rejectedParams('MAENV open', PARAM_RANGES, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType);
  }
  throw streamFailure('MAENV open', retCode);
}

/** @internal */
export function maenvOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInPercentUp: number,
  optInPercentDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  core: Core = Core.DEFAULT,
): MaenvStream {
  optInTimePeriod = requireInt32('MAENV open', 'timePeriod', optInTimePeriod);
  optInPercentUp = requireReal('MAENV open', 'percentUp', optInPercentUp);
  optInPercentDn = requireReal('MAENV open', 'percentDn', optInPercentDn);
  optInMAType = requireInt32('MAENV open', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('MAENV open', 'real', inReal);
  requireHistory('MAENV open', 'real', inReal.length);
  return maenvOpenInternal(core, float64(inReal), 0, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType);
}

/** @internal */
export function maenvOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  optInPercentUp: number,
  optInPercentDn: number,
  optInMAType: MAType | typeof Core.INTEGER_DEFAULT,
  outRealUpperBand: Float64Array,
  outRealMiddleBand: Float64Array,
  outRealLowerBand: Float64Array,
  core: Core = Core.DEFAULT,
): MaenvStream {
  optInTimePeriod = requireInt32('MAENV openAndFill', 'timePeriod', optInTimePeriod);
  optInPercentUp = requireReal('MAENV openAndFill', 'percentUp', optInPercentUp);
  optInPercentDn = requireReal('MAENV openAndFill', 'percentDn', optInPercentDn);
  optInMAType = requireInt32('MAENV openAndFill', 'maType', optInMAType) as MAType | typeof Core.INTEGER_DEFAULT;
  requireArgument('MAENV openAndFill', 'real', inReal);
  requireHistory('MAENV openAndFill', 'real', inReal.length);
  const guardLookback = maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType as MAType, core);
  if (guardLookback < 0) {
    throw rejectedParams('MAENV openAndFill', PARAM_RANGES, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType);
  }
  const guardOutLen = openFillCount('MAENV openAndFill', inReal.length, guardLookback);
  requireOutput('MAENV openAndFill', 'outUpperBand', outRealUpperBand, guardOutLen, Float64Array);
  requireOutput('MAENV openAndFill', 'outMiddleBand', outRealMiddleBand, guardOutLen, Float64Array);
  requireOutput('MAENV openAndFill', 'outLowerBand', outRealLowerBand, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outRealUpperBand.buffer === inRealF64.buffer && outRealUpperBand.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MAENV openAndFill', 'outUpperBand', 'real');
  }
  if (outRealMiddleBand.buffer === inRealF64.buffer && outRealMiddleBand.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MAENV openAndFill', 'outMiddleBand', 'real');
  }
  if (outRealLowerBand.buffer === inRealF64.buffer && outRealLowerBand.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('MAENV openAndFill', 'outLowerBand', 'real');
  }
  if (outRealUpperBand.buffer === outRealMiddleBand.buffer && outRealUpperBand.byteOffset === outRealMiddleBand.byteOffset) {
    throw sharedMemory('MAENV openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (outRealUpperBand.buffer === outRealLowerBand.buffer && outRealUpperBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('MAENV openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (outRealMiddleBand.buffer === outRealLowerBand.buffer && outRealMiddleBand.byteOffset === outRealLowerBand.byteOffset) {
    throw sharedMemory('MAENV openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, inRealF64)) {
    throw sharedMemory('MAENV openAndFill', 'outUpperBand', 'real');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, inRealF64)) {
    throw sharedMemory('MAENV openAndFill', 'outMiddleBand', 'real');
  }
  if (guardOutLen > 0 && overlaps(outRealLowerBand, inRealF64)) {
    throw sharedMemory('MAENV openAndFill', 'outLowerBand', 'real');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealMiddleBand)) {
    throw sharedMemory('MAENV openAndFill', 'outUpperBand', 'outMiddleBand');
  }
  if (guardOutLen > 0 && overlaps(outRealUpperBand, outRealLowerBand)) {
    throw sharedMemory('MAENV openAndFill', 'outUpperBand', 'outLowerBand');
  }
  if (guardOutLen > 0 && overlaps(outRealMiddleBand, outRealLowerBand)) {
    throw sharedMemory('MAENV openAndFill', 'outMiddleBand', 'outLowerBand');
  }
  return maenvOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, new MInteger(), new MInteger(), outRealUpperBand, outRealMiddleBand, outRealLowerBand);
}

/**
 * Opens a live MAENV stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link maenv} there.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link MaenvOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maenvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number or a parameter outside
 *   its range.
 *
 * @example
 * ```ts
 * import { MAType, maenvOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = maenvOpen(series, {
 *   timePeriod: 20,
 *   percentUp: 10,
 *   percentDn: 10,
 *   maType: MAType.SMA,
 * });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function maenvOpen(real: ArrayLike<number>, options?: MaenvOptions): MaenvStream {
  const o = maenvOptionsOf('MAENV open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInPercentUp = orDefault(o.percentUp, Core.REAL_DEFAULT);
  const optInPercentDn = orDefault(o.percentDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('MAENV open', o.core);
  return maenvOpenPositional(real, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, core);
}

/**
 * {@link maenvOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link maenv}.
 *
 * @param real - Warm-up history. Input data series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link MaenvOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link maenv} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `maenvLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a real parameter that is not a number, a parameter outside its
 *   range or a buffer too short, of the wrong type or starting where another buffer
 *   or a `Float64Array` input starts, or, on a history long enough to open, one
 *   sharing memory with another buffer or a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { MAType, maenvOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const {
 *   stream,
 *   begIdx,
 *   outUpperBand,
 *   outMiddleBand,
 *   outLowerBand,
 * } = maenvOpenAndFill(series, {
 *   timePeriod: 20,
 *   percentUp: 10,
 *   percentDn: 10,
 *   maType: MAType.SMA,
 * });
 * // outUpperBand[k] is the value at bar begIdx + k
 * ```
 */
export function maenvOpenAndFill(real: ArrayLike<number>, options?: MaenvOptions): MaenvResult & { stream: MaenvStream } {
  const o = maenvOptionsOf('MAENV openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const optInPercentUp = orDefault(o.percentUp, Core.REAL_DEFAULT);
  const optInPercentDn = orDefault(o.percentDn, Core.REAL_DEFAULT);
  const optInMAType = orDefault(o.maType, Core.INTEGER_DEFAULT);
  const core = coreOf('MAENV openAndFill', o.core);
  const capacity = fillCapacity(maenvLookbackPositional(optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, core), real);
  const outRealUpperBand = o.outUpperBand === undefined ? new Float64Array(capacity) : o.outUpperBand;
  const outRealMiddleBand = o.outMiddleBand === undefined ? new Float64Array(capacity) : o.outMiddleBand;
  const outRealLowerBand = o.outLowerBand === undefined ? new Float64Array(capacity) : o.outLowerBand;
  const stream = maenvOpenAndFillPositional(real, optInTimePeriod, optInPercentUp, optInPercentDn, optInMAType, outRealUpperBand, outRealMiddleBand, outRealLowerBand, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, outUpperBand: range.count === outRealUpperBand.length ? outRealUpperBand : outRealUpperBand.subarray(0, range.count), outMiddleBand: range.count === outRealMiddleBand.length ? outRealMiddleBand : outRealMiddleBand.subarray(0, range.count), outLowerBand: range.count === outRealLowerBand.length ? outRealLowerBand : outRealLowerBand.subarray(0, range.count) };
}
