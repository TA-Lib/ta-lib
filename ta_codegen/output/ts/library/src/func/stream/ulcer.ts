// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, ulcerLookbackPositional, ulcerOptionsOf } from '../shared/ulcer.ts';
import type { UlcerOptions, UlcerResult } from '../shared/ulcer.ts';
import type { ulcer } from '../batch/ulcer.ts';

/**** Streaming API *****/

/**
 * A live ULCER stream: one value per closed bar, bit-identical to {@link ulcer}
 * over the same series. Open it with {@link ulcerOpen} or
 * {@link ulcerOpenAndFill}; there is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/ulcer](https://ta-lib.org/functions/ulcer).
 */
export class UlcerStream {
  /** @internal */
  core: Core;
  /** @internal */
  optInTimePeriod: number = 0;
  /** @internal */
  winPos_i: number = 0;
  /** @internal */
  winCap_i: number = 1;
  /** @internal */
  win_i_inReal: Float64Array = new Float64Array(1);
  /** @internal */
  cur_outReal: number = 0;
  /** @internal */
  outRangeBegIdx: number = 0;
  /** @internal */
  outRangeCount: number = 0;

  private constructor(core: Core) {
    this.core = core;
  }

  /** @internal */
  static of(core: Core): UlcerStream {
    return new UlcerStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link ulcer} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('ULCER advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
  }

  /**
   * Commits one closed bar and returns the new value.
   *
   * @param real - The bar's `real` value: Input price series.
   * @returns The new value.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite, before anything moves. `TALibError` with code
   *   `TA_OUT_OF_RANGE_END_INDEX` once `outRange()` has reached bar `Core.INDEX_MAX`.
   */
  update(real: number): number {
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('ULCER update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ULCER update', 'real');
    }
    ulcerStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
  }

  /**
   * What the next `update` with the same bar would return, committing nothing.
   *
   * @param real - The bar's `real` value: Input price series.
   * @returns The value `update` would return.
   * @throws `TALibError` with code `TA_BAD_PARAM` for a bar value that is not
   *   finite.
   */
  peek(real: number): number {
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('ULCER peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let peak = 0;
    let scale = 0;
    let up = 0;
    let value = 0;
    let drawdown = 0;
    let sumSq = 0;
    let i = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkIdx0 = 0;
    let pkIdx1 = 0;
    pkSlot0 = sp.winPos_i;
    pkVal0 = inReal;
    peak = 0.0;
    scale = 0.0;
    sumSq = 0.0;
    for (i = sp.optInTimePeriod; i-- !== 0; ) {
      pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
      value = (pkIdx0 !== pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
      if (i === sp.optInTimePeriod - 1 || value > peak) {
        peak = value;
        scale = 0.0;
        if (peak !== 0.0) {
          scale = 100.0 / peak;
        }
      }
      drawdown = (value - peak) * scale;
      sumSq += drawdown * drawdown;
    }
    if (!(Number.isFinite(sumSq))) {
      /* 100/peak overflows on a peak under 100/DBL_MAX. Sum the window
       * again with each such peak and its differences scaled by 2^64,
       * which is exact: every term keeps the bits it has on the series
       * scaled up into range by a power of two.
       */
      peak = 0.0;
      scale = 0.0;
      up = 1.0;
      sumSq = 0.0;
      for (i = sp.optInTimePeriod; i-- !== 0; ) {
        pkIdx1 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
        value = (pkIdx1 !== pkSlot0) ? sp.win_i_inReal[pkIdx1] : pkVal0;
        if (i === sp.optInTimePeriod - 1 || value > peak) {
          peak = value;
          up = 1.0;
          scale = 0.0;
          if (peak !== 0.0) {
            scale = 100.0 / peak;
          }
          if (!(Number.isFinite(scale))) {
            up = 1.8446744073709552e19;
            scale = 100.0 / (peak * up);
          }
        }
        drawdown = (value - peak) * up * scale;
        sumSq += drawdown * drawdown;
      }
    }
    cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
    return cur_outReal;
  }

  /** The value at the last bar this stream counted; `peek` does not change it. */
  value(): number {
    return this.cur_outReal;
  }

  /**
   * An independent fork: both streams evolve separately from here. Buffers are
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): UlcerStream {
    const c = new UlcerStream(this.core);
    c.optInTimePeriod = this.optInTimePeriod;
    c.winPos_i = this.winPos_i;
    c.winCap_i = this.winCap_i;
    c.win_i_inReal = this.win_i_inReal.slice();
    c.cur_outReal = this.cur_outReal;
    c.outRangeBegIdx = this.outRangeBegIdx;
    c.outRangeCount = this.outRangeCount;
    return c;
  }
}

function ulcerStepImpl(sp: UlcerStream, inReal: number): void {
  let peak = 0;
  let scale = 0;
  let up = 0;
  let value = 0;
  let drawdown = 0;
  let sumSq = 0;
  let i = 0;
  sp.win_i_inReal[sp.winPos_i] = inReal;
  peak = 0.0;
  scale = 0.0;
  sumSq = 0.0;
  for (i = sp.optInTimePeriod; i-- !== 0; ) {
    value = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
    if (i === sp.optInTimePeriod - 1 || value > peak) {
      peak = value;
      scale = 0.0;
      if (peak !== 0.0) {
        scale = 100.0 / peak;
      }
    }
    drawdown = (value - peak) * scale;
    sumSq += drawdown * drawdown;
  }
  if (!(Number.isFinite(sumSq))) {
    /* 100/peak overflows on a peak under 100/DBL_MAX. Sum the window
     * again with each such peak and its differences scaled by 2^64,
     * which is exact: every term keeps the bits it has on the series
     * scaled up into range by a power of two.
     */
    peak = 0.0;
    scale = 0.0;
    up = 1.0;
    sumSq = 0.0;
    for (i = sp.optInTimePeriod; i-- !== 0; ) {
      value = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
      if (i === sp.optInTimePeriod - 1 || value > peak) {
        peak = value;
        up = 1.0;
        scale = 0.0;
        if (peak !== 0.0) {
          scale = 100.0 / peak;
        }
        if (!(Number.isFinite(scale))) {
          up = 1.8446744073709552e19;
          scale = 100.0 / (peak * up);
        }
      }
      drawdown = (value - peak) * up * scale;
      sumSq += drawdown * drawdown;
    }
  }
  sp.cur_outReal = Math.sqrt(sumSq / sp.optInTimePeriod);
  sp.winPos_i = sp.winPos_i + 1;
  if (sp.winPos_i >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function ulcerOpenImpl(
  sp: UlcerStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  let lookback = 0;
  let today = 0;
  let outIdx = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 14;
  } else if (optInTimePeriod < 2 || optInTimePeriod > 10000) {
    return RetCode.BAD_PARAM;
  }
  if (startIdx >= historyLen) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  lookback = optInTimePeriod - 1;
  if (startIdx < lookback) {
    startIdx = lookback;
  }
  if (startIdx > endIdx) {
    outBegIdx.value = 0;
    outNBElement.value = 0;
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outBegIdx.value = startIdx;
  outIdx = 0;
  today = startIdx;
  /* Each window is summed afresh, oldest bar first, so a value does not
   * depend on startIdx. Keep the term unconditional: at a new peak or a tie
   * it is +0.0, a zero peak gives a zero scale, and a test around it is a
   * second branch per bar.
   */
  while (today <= endIdx) {
    let peak = 0;
    let scale = 0;
    let up = 0;
    let value = 0;
    let drawdown = 0;
    let sumSq = 0;
    let i = 0;
    peak = 0.0;
    scale = 0.0;
    sumSq = 0.0;
    for (i = optInTimePeriod; i-- !== 0; ) {
      value = inReal[today - i];
      if (i === optInTimePeriod - 1 || value > peak) {
        peak = value;
        scale = 0.0;
        if (peak !== 0.0) {
          scale = 100.0 / peak;
        }
      }
      drawdown = (value - peak) * scale;
      sumSq += drawdown * drawdown;
    }
    if (!(Number.isFinite(sumSq))) {
      /* 100/peak overflows on a peak under 100/DBL_MAX. Sum the window
       * again with each such peak and its differences scaled by 2^64,
       * which is exact: every term keeps the bits it has on the series
       * scaled up into range by a power of two.
       */
      peak = 0.0;
      scale = 0.0;
      up = 1.0;
      sumSq = 0.0;
      for (i = optInTimePeriod; i-- !== 0; ) {
        value = inReal[today - i];
        if (i === optInTimePeriod - 1 || value > peak) {
          peak = value;
          up = 1.0;
          scale = 0.0;
          if (peak !== 0.0) {
            scale = 100.0 / peak;
          }
          if (!(Number.isFinite(scale))) {
            up = 1.8446744073709552e19;
            scale = 100.0 / (peak * up);
          }
        }
        drawdown = (value - peak) * up * scale;
        sumSq += drawdown * drawdown;
      }
    }
    outReal[((outIdx++ * outStride) | 0)] = Math.sqrt(sumSq / optInTimePeriod);
    today += 1;
  }
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod;
  if (cap_i < 1 || cap_i > historyLen) {
    return RetCode.INTERNAL_ERROR;
  }
  const capWin_i_inReal = inReal.slice(historyLen - cap_i, historyLen);
  sp.optInTimePeriod = optInTimePeriod;
  sp.winPos_i = 0;
  sp.winCap_i = cap_i;
  sp.win_i_inReal = capWin_i_inReal;
  sp.cur_outReal = outReal[(outNBElement.value - 1) * outStride];
  return RetCode.SUCCESS;
}

/** @internal */
export function ulcerOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): UlcerStream {
  const sp = UlcerStream.of(core);
  const retCode = ulcerOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ULCER openAndFill', inReal.length, startIdx, ulcerLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ulcerLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ULCER openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ULCER openAndFill', retCode);
}

/** @internal */
export function ulcerOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): UlcerStream {
  const sp = UlcerStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = ulcerOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('ULCER open', inReal.length, startIdx, ulcerLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && ulcerLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('ULCER open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('ULCER open', retCode);
}

/** @internal */
export function ulcerOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): UlcerStream {
  optInTimePeriod = requireInt32('ULCER open', 'timePeriod', optInTimePeriod);
  requireArgument('ULCER open', 'real', inReal);
  requireHistory('ULCER open', 'real', inReal.length);
  return ulcerOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function ulcerOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): UlcerStream {
  optInTimePeriod = requireInt32('ULCER openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('ULCER openAndFill', 'real', inReal);
  requireHistory('ULCER openAndFill', 'real', inReal.length);
  const guardLookback = ulcerLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('ULCER openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('ULCER openAndFill', inReal.length, guardLookback);
  requireOutput('ULCER openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('ULCER openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('ULCER openAndFill', 'outReal', 'real');
  }
  return ulcerOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live ULCER stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link ulcer} there.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link UlcerOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ulcerLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { ulcerOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = ulcerOpen(series, { timePeriod: 14 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function ulcerOpen(real: ArrayLike<number>, options?: UlcerOptions): UlcerStream {
  const o = ulcerOptionsOf('ULCER open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER open', o.core);
  return ulcerOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link ulcerOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link ulcer}.
 *
 * @param real - Warm-up history. Input price series.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link UlcerOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link ulcer} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `ulcerLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM`
 *   for options that are not a plain object, an option key the function does not
 *   have, a `core` that is not a `Core`, an absent input, an integer parameter that
 *   is not an int32, a parameter outside its range or a buffer too short, of the
 *   wrong type or starting where another buffer or a `Float64Array` input starts,
 *   or, on a history long enough to open, one sharing memory with another buffer or
 *   a `Float64Array` input.
 *
 * @example
 * ```ts
 * import { ulcerOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = ulcerOpenAndFill(series, { timePeriod: 14 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function ulcerOpenAndFill(real: ArrayLike<number>, options?: UlcerOptions): UlcerResult & { stream: UlcerStream } {
  const o = ulcerOptionsOf('ULCER openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('ULCER openAndFill', o.core);
  const capacity = fillCapacity(ulcerLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = ulcerOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
