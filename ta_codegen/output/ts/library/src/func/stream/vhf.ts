// TA-LIB Copyright (c) 1999-2026, Mario Fortier
// SPDX-License-Identifier: BSD-3-Clause

import { coreOf, fillCapacity, float64, insufficientHistory, nonFiniteBar, openFillCount, orDefault, overlaps, rejectedParams, requireArgument, requireHistory, requireInt32, requireOutput, sharedMemory, streamFailure } from '../../runtime/checks.ts';
import { Core } from '../../runtime/core.ts';
import { RetCode } from '../../runtime/errors.ts';
import { MInteger } from '../../runtime/mInteger.ts';
import { OutRange } from '../../runtime/outRange.ts';
import { PARAM_RANGES, vhfLookbackPositional, vhfOptionsOf } from '../shared/vhf.ts';
import type { VhfOptions, VhfResult } from '../shared/vhf.ts';
import type { vhf } from '../batch/vhf.ts';

/**** Streaming API *****/

/**
 * A live VHF stream: one value per closed bar, bit-identical to {@link vhf} over
 * the same series. Open it with {@link vhfOpen} or {@link vhfOpenAndFill}; there
 * is nothing to close.
 *
 * Formula and more info at
 * [ta-lib.org/functions/vhf](https://ta-lib.org/functions/vhf).
 */
export class VhfStream {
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
  static of(core: Core): VhfStream {
    return new VhfStream(core);
  }

  /**
   * The bars this stream has an output for, `[begIdx, begIdx + count)`, as
   * {@link vhf} reports them over the same bars. Each accepted `update` and each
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
      throw streamFailure('VHF advance', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    this.outRangeCount++;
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
    if (this.outRangeBegIdx + this.outRangeCount > Core.INDEX_MAX) {
      throw streamFailure('VHF update', RetCode.OUT_OF_RANGE_END_INDEX);
    }
    if (!Number.isFinite(real)) {
      throw nonFiniteBar('VHF update', 'real');
    }
    vhfStepImpl(this, real);
    this.outRangeCount++;
    return this.cur_outReal;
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
      throw nonFiniteBar('VHF peek', 'real');
    }
    const sp = this;
    const inReal = real;
    let i = 0;
    let highest = 0;
    let lowest = 0;
    let sumChange = 0;
    let prev = 0;
    let tempReal = 0;
    let cur_outReal = 0;
    let pkSlot0 = -1;
    let pkVal0 = 0;
    let pkIdx0 = 0;
    pkSlot0 = sp.winPos_i;
    pkVal0 = inReal;
    /* The two windows are NOT co-terminal: the extrema span the
     * optInTimePeriod newest closes, while the optInTimePeriod changes reach
     * one bar further back. That is what makes the lookback optInTimePeriod
     * rather than optInTimePeriod-1.
     */
    highest = inReal;
    lowest = highest;
    prev = highest;
    sumChange = 0.0;
    for (i = sp.optInTimePeriod; i >= 0; i -= 1) {
      pkIdx0 = (sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i;
      tempReal = (pkIdx0 !== pkSlot0) ? sp.win_i_inReal[pkIdx0] : pkVal0;
      if (i < sp.optInTimePeriod) {
        sumChange += Math.abs(tempReal - prev);
        if (tempReal > highest) {
          highest = tempReal;
        }
        if (tempReal < lowest) {
          lowest = tempReal;
        }
      }
      prev = tempReal;
    }
    /* A fresh sum of non-negative magnitudes is exactly zero only on an
     * exactly flat window, which forces highest-lowest to zero too. Guard on
     * exact zero, never an epsilon band: a band carries the quote unit and
     * zeroes the filter for anything priced under it (issue #253).
     */
    if (sumChange > 0.0) {
      cur_outReal = (highest - lowest) / sumChange;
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
   * copied and sub-streams cloned; the `Core` is shared.
   *
   * @returns A stream at the same bar.
   */
  clone(): VhfStream {
    const c = new VhfStream(this.core);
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

function vhfStepImpl(sp: VhfStream, inReal: number): void {
  let i = 0;
  let highest = 0;
  let lowest = 0;
  let sumChange = 0;
  let prev = 0;
  let tempReal = 0;
  sp.win_i_inReal[sp.winPos_i] = inReal;
  /* The two windows are NOT co-terminal: the extrema span the
   * optInTimePeriod newest closes, while the optInTimePeriod changes reach
   * one bar further back. That is what makes the lookback optInTimePeriod
   * rather than optInTimePeriod-1.
   */
  highest = inReal;
  lowest = highest;
  prev = highest;
  sumChange = 0.0;
  for (i = sp.optInTimePeriod; i >= 0; i -= 1) {
    tempReal = sp.win_i_inReal[(sp.winPos_i + sp.winCap_i - i >= sp.winCap_i) ? sp.winPos_i + sp.winCap_i - i - sp.winCap_i : sp.winPos_i + sp.winCap_i - i];
    if (i < sp.optInTimePeriod) {
      sumChange += Math.abs(tempReal - prev);
      if (tempReal > highest) {
        highest = tempReal;
      }
      if (tempReal < lowest) {
        lowest = tempReal;
      }
    }
    prev = tempReal;
  }
  /* A fresh sum of non-negative magnitudes is exactly zero only on an
   * exactly flat window, which forces highest-lowest to zero too. Guard on
   * exact zero, never an epsilon band: a band carries the quote unit and
   * zeroes the filter for anything priced under it (issue #253).
   */
  if (sumChange > 0.0) {
    sp.cur_outReal = (highest - lowest) / sumChange;
  } else {
    sp.cur_outReal = 0.0;
  }
  sp.winPos_i = sp.winPos_i + 1;
  if (sp.winPos_i >= sp.winCap_i) {
    sp.winPos_i = 0;
  }
}

function vhfOpenImpl(
  sp: VhfStream,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
  outStride: number,
): RetCode {
  const core = sp.core;
  let today = 0;
  let outIdx = 0;
  let lookbackTotal = 0;
  let i = 0;
  let highest = 0;
  let lowest = 0;
  let sumChange = 0;
  let prev = 0;
  let tempReal = 0;
  const historyLen = inReal.length;
  let endIdx = historyLen - 1;
  if (historyLen > Core.INDEX_MAX + 1) {
    return RetCode.OUT_OF_RANGE_END_INDEX;
  }
  if (optInTimePeriod === Core.INTEGER_DEFAULT) {
    optInTimePeriod = 28;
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
  lookbackTotal = vhfLookbackPositional(optInTimePeriod, core);
  if (startIdx < lookbackTotal) {
    startIdx = lookbackTotal;
  }
  /* Make sure there is still something to evaluate. */
  if (startIdx > endIdx) {
    return RetCode.INSUFFICIENT_HISTORY;
  }
  outIdx = 0;
  today = startIdx;
  while (today <= endIdx) {
    /* The two windows are NOT co-terminal: the extrema span the
     * optInTimePeriod newest closes, while the optInTimePeriod changes reach
     * one bar further back. That is what makes the lookback optInTimePeriod
     * rather than optInTimePeriod-1.
     */
    highest = inReal[today];
    lowest = highest;
    prev = highest;
    sumChange = 0.0;
    for (i = optInTimePeriod; i >= 0; i -= 1) {
      tempReal = inReal[today - i];
      if (i < optInTimePeriod) {
        sumChange += Math.abs(tempReal - prev);
        if (tempReal > highest) {
          highest = tempReal;
        }
        if (tempReal < lowest) {
          lowest = tempReal;
        }
      }
      prev = tempReal;
    }
    /* A fresh sum of non-negative magnitudes is exactly zero only on an
     * exactly flat window, which forces highest-lowest to zero too. Guard on
     * exact zero, never an epsilon band: a band carries the quote unit and
     * zeroes the filter for anything priced under it (issue #253).
     */
    if (sumChange > 0.0) {
      outReal[((outIdx * outStride) | 0)] = (highest - lowest) / sumChange;
    } else {
      outReal[((outIdx * outStride) | 0)] = 0.0;
    }
    outIdx += 1;
    today += 1;
  }
  outBegIdx.value = startIdx;
  outNBElement.value = outIdx;
  const cap_i = optInTimePeriod + 1;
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
export function vhfOpenAndFillInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
  outBegIdx: MInteger,
  outNBElement: MInteger,
  outReal: Float64Array,
): VhfStream {
  const sp = VhfStream.of(core);
  const retCode = vhfOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, outReal, 1);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VHF openAndFill', inReal.length, startIdx, vhfLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && vhfLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('VHF openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('VHF openAndFill', retCode);
}

/** @internal */
export function vhfOpenInternal(
  core: Core,
  inReal: Float64Array,
  startIdx: number,
  optInTimePeriod: number,
): VhfStream {
  const sp = VhfStream.of(core);
  const outBegIdx = new MInteger();
  const outNBElement = new MInteger();
  const sink_outReal = new Float64Array(1);
  const retCode = vhfOpenImpl(sp, inReal, startIdx, optInTimePeriod, outBegIdx, outNBElement, sink_outReal, 0);
  sp.outRangeBegIdx = outBegIdx.value;
  sp.outRangeCount = outNBElement.value;
  if (retCode === RetCode.SUCCESS) {
    return sp;
  }
  if (retCode === RetCode.INSUFFICIENT_HISTORY) {
    throw insufficientHistory('VHF open', inReal.length, startIdx, vhfLookbackPositional(optInTimePeriod, core));
  }
  if (retCode === RetCode.BAD_PARAM && vhfLookbackPositional(optInTimePeriod, core) < 0) {
    throw rejectedParams('VHF open', PARAM_RANGES, optInTimePeriod);
  }
  throw streamFailure('VHF open', retCode);
}

/** @internal */
export function vhfOpenPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  core: Core = Core.DEFAULT,
): VhfStream {
  optInTimePeriod = requireInt32('VHF open', 'timePeriod', optInTimePeriod);
  requireArgument('VHF open', 'real', inReal);
  requireHistory('VHF open', 'real', inReal.length);
  return vhfOpenInternal(core, float64(inReal), 0, optInTimePeriod);
}

/** @internal */
export function vhfOpenAndFillPositional(
  inReal: ArrayLike<number>,
  optInTimePeriod: number,
  outReal: Float64Array,
  core: Core = Core.DEFAULT,
): VhfStream {
  optInTimePeriod = requireInt32('VHF openAndFill', 'timePeriod', optInTimePeriod);
  requireArgument('VHF openAndFill', 'real', inReal);
  requireHistory('VHF openAndFill', 'real', inReal.length);
  const guardLookback = vhfLookbackPositional(optInTimePeriod, core);
  if (guardLookback < 0) {
    throw rejectedParams('VHF openAndFill', PARAM_RANGES, optInTimePeriod);
  }
  const guardOutLen = openFillCount('VHF openAndFill', inReal.length, guardLookback);
  requireOutput('VHF openAndFill', 'outReal', outReal, guardOutLen, Float64Array);
  const inRealF64 = float64(inReal);
  if (outReal.buffer === inRealF64.buffer && outReal.byteOffset === inRealF64.byteOffset) {
    throw sharedMemory('VHF openAndFill', 'outReal', 'real');
  }
  if (guardOutLen > 0 && overlaps(outReal, inRealF64)) {
    throw sharedMemory('VHF openAndFill', 'outReal', 'real');
  }
  return vhfOpenAndFillInternal(core, inRealF64, 0, optInTimePeriod, new MInteger(), new MInteger(), outReal);
}

/**
 * Opens a live VHF stream over the warm-up history: `value()` starts at the last
 * history bar, bit-identical to {@link vhf} there.
 *
 * @param real - Warm-up history. Source price/value series, canonically the close.
 * @param options - The parameters and `core`; the function's other option keys are
 *   ignored. See {@link VhfOptions}.
 * @returns The stream, positioned on the last history bar.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vhfLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32 or a parameter outside its range.
 *
 * @example
 * ```ts
 * import { vhfOpen } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const stream = vhfOpen(series, { timePeriod: 28 });
 * const peeked = stream.peek(100.9); // a forming bar: commits nothing
 * const updated = stream.update(100.9); // the bar closes
 * ```
 */
export function vhfOpen(real: ArrayLike<number>, options?: VhfOptions): VhfStream {
  const o = vhfOptionsOf('VHF open', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VHF open', o.core);
  return vhfOpenPositional(real, optInTimePeriod, core);
}

/**
 * {@link vhfOpen} that also computes the outputs over the whole history in the
 * same pass, bit-identically to {@link vhf}.
 *
 * @param real - Warm-up history. Source price/value series, canonically the close.
 * @param options - The parameters, `core` and output buffers; the function's other
 *   option keys are ignored. See {@link VhfOptions}.
 * @returns The stream, positioned on the last history bar, with `begIdx` and the
 *   values over the history as {@link vhf} returns them; the range is the stream's
 *   `outRange()`.
 * @throws `TALibError` with code `TA_INSUFFICIENT_HISTORY` for a history shorter
 *   than `vhfLookback(...) + 1` bars, an empty one included, and `TA_BAD_PARAM` for
 *   options that are not a plain object, an option key the function does not have, a
 *   `core` that is not a `Core`, an absent input, an integer parameter that is not
 *   an int32, a parameter outside its range or a buffer too short, of the wrong type
 *   or starting where another buffer or a `Float64Array` input starts, or, on a
 *   history long enough to open, one sharing memory with another buffer or a
 *   `Float64Array` input.
 *
 * @example
 * ```ts
 * import { vhfOpenAndFill } from 'ta-lib';
 *
 * const series = Float64Array.from({ length: 252 }, (_, i) =>
 *   90 + (i % 40 - 20) * (i % 40 - 20) / 20.0);
 * const { stream, begIdx, values } = vhfOpenAndFill(series, { timePeriod: 28 });
 * // values[k] is the value at bar begIdx + k
 * ```
 */
export function vhfOpenAndFill(real: ArrayLike<number>, options?: VhfOptions): VhfResult & { stream: VhfStream } {
  const o = vhfOptionsOf('VHF openAndFill', options);
  const optInTimePeriod = orDefault(o.timePeriod, Core.INTEGER_DEFAULT);
  const core = coreOf('VHF openAndFill', o.core);
  const capacity = fillCapacity(vhfLookbackPositional(optInTimePeriod, core), real);
  const outReal = o.outReal === undefined ? new Float64Array(capacity) : o.outReal;
  const stream = vhfOpenAndFillPositional(real, optInTimePeriod, outReal, core);
  const range = stream.outRange();
  return { stream, begIdx: range.begIdx, values: range.count === outReal.length ? outReal : outReal.subarray(0, range.count) };
}
